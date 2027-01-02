/**
 * AI Assistant built-in plugin.
 *
 * Brings LLM assistance into the editor with multi-provider support:
 *   - OpenAI / Anthropic (cloud, API key required)
 *   - Ollama / LM Studio (local, no key)
 *   - Any OpenAI-compatible or Anthropic-compatible endpoint (custom base
 *     URL; Anthropic-compatible gateways like LiteLLM proxies work with or
 *     without a key)
 *
 * All provider traffic is proxied through the main process
 * (ai-assistant:complete / ai-assistant:status IPC) so API keys never enter
 * the renderer and the renderer CSP stays closed to AI endpoints.
 *
 * Extension points:
 *   - Sidebar "AI Chat" panel (session-scoped conversation, insert replies)
 *   - Commands: Summarize / Improve / Explain / Translate selection
 *   - EventBus `ai:analyze` handler — powers the writing-studio Proofread
 *     panel, which was built waiting for exactly this plugin
 *
 * @module ai-assistant
 */

const { PluginAPI } = require('../../../plugins/plugin-api');
const { renderChatPanel } = require('./chat-panel');
const { buildTaskPrompt, buildProofreadPrompt, parseProofreadIssues } = require('./prompts');

// Mirrors src/main/AiProviders.js PROVIDER_DEFAULTS + UI hints. The modal uses
// this to show provider-appropriate placeholders and validation; the main
// process still resolves defaults at request time when fields are left blank.
const PROVIDER_ORDER = [
  'openai',
  'anthropic',
  'ollama',
  'lmstudio',
  'local-gguf',
  'openai-compatible',
  'anthropic-compatible',
];
const PROVIDER_META = {
  openai: {
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    requiresKey: true,
    requiresBaseUrl: false,
  },
  anthropic: {
    label: 'Anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-5-6',
    requiresKey: true,
    requiresBaseUrl: false,
  },
  ollama: {
    label: 'Ollama (local)',
    defaultBaseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.1',
    requiresKey: false,
    requiresBaseUrl: false,
  },
  lmstudio: {
    label: 'LM Studio (local)',
    defaultBaseUrl: 'http://localhost:1234/v1',
    defaultModel: 'local-model',
    requiresKey: false,
    requiresBaseUrl: false,
  },
  'local-gguf': {
    label: 'Local GGUF (built-in, GPU accelerated)',
    defaultBaseUrl: '',
    defaultModel: '',
    requiresKey: false,
    requiresBaseUrl: false,
    localBuiltin: true,
  },
  'openai-compatible': {
    label: 'OpenAI-compatible…',
    defaultBaseUrl: 'http://localhost:4000/v1',
    defaultModel: '',
    requiresKey: false,
    requiresBaseUrl: true,
  },
  'anthropic-compatible': {
    label: 'Anthropic-compatible…',
    defaultBaseUrl: 'http://localhost:4000',
    defaultModel: 'claude-sonnet-5-6',
    requiresKey: false,
    requiresBaseUrl: true,
  },
};

class AiAssistantPlugin extends PluginAPI {
  init(context) {
    this.context = context;

    // Cached provider status; refreshed from main whenever settings change
    this._statusInfo = { provider: '', model: '', configured: false };
    this._statusSeq = 0;
    this._settingsModalOpen = false;
    this._chatPanel = null;

    // Main broadcasts this whenever AI provider/model settings or the local
    // GGUF engine state change from any surface (Preferences dialogs, local
    // models dialog, settings modal, model load/unload).
    if (this.context.ipc && typeof this.context.ipc.on === 'function') {
      this.context.ipc.on('ai-assistant:settings-changed', () => {
        this._refreshStatus();
      });
    }

    this._refreshStatus();

    this._registerSidebar(context);
    this._registerCommands(context);
    this._registerAnalyzeHandler(context);
  }

  /** Fetch provider/model/configured from the main process (no key material). */
  async _refreshStatus() {
    const seq = ++this._statusSeq;
    let next;
    try {
      const status = await this.context.ipc.invoke('ai-assistant:status', null);
      next = {
        provider: status.provider || '',
        model: status.model || '',
        configured: Boolean(status.configured),
      };
    } catch {
      next = { provider: '', model: '', configured: false };
    }
    // Ignore a stale response when a newer refresh was requested meanwhile.
    if (seq !== this._statusSeq) return this._statusInfo;
    this._statusInfo = next;
    if (this._chatPanel && typeof this._chatPanel.updateStatus === 'function') {
      this._chatPanel.updateStatus(this._statusInfo);
    }
    return this._statusInfo;
  }

  _registerSidebar(context) {
    // Panel body + rail icon: PluginContext namespaces the panel id to
    // "ai-assistant:chat"; SidebarManager creates the rail icon from the
    // inline SVG so the plugin needs no app-shell edits.
    context.sidebar.registerPanel('chat', {
      title: 'AI Chat',
      icon: '<i data-lucide="bot" aria-hidden="true"></i>',
      render: (container) => {
        if (this._chatPanel && typeof this._chatPanel.destroy === 'function') {
          try {
            this._chatPanel.destroy();
          } catch {
            // Old panel teardown is best-effort.
          }
        }
        this._refreshStatus();
        this._chatPanel = renderChatPanel(container, {
          complete: (request) => this._complete(request),
          streamStart: (payload) => this.context.ipc.invoke('ai-assistant:stream-start', payload),
          streamCancel: (payload) => this.context.ipc.invoke('ai-assistant:stream-cancel', payload),
          onStreamEvent: (channel, handler) => this.context.ipc.on(channel, handler),
          insertAtCursor: (text) => context.editor.insertAtCursor(text),
          getSelection: () => context.editor.getSelection() || '',
          statusInfo: this._statusInfo,
          onOpenSettings: () => this._openSettingsModal(),
          loadConversations: () => this.context.settings.get('conversations'),
          saveConversations: (conversations) =>
            this.context.settings.set('conversations', conversations),
          copyText: (text) => {
            try {
              require('electron').clipboard.writeText(String(text ?? ''));
              return Promise.resolve();
            } catch (error) {
              return Promise.reject(error);
            }
          },
          pickFolder: async () => {
            try {
              // Reuse the validated folder-picker channel (main-window sender
              // checked in main) so chat can attach a folder independently of
              // whichever document is active.
              const result = await this.context.ipc.invoke('batch-jobs:pick-folder', {
                title: 'Choose Folder for AI Context',
              });
              if (!result || result.canceled || typeof result.path !== 'string') return '';
              return result.path.trim();
            } catch {
              return '';
            }
          },
          ragQuery: (payload) => this.context.ipc.invoke('rag:query', payload),
          confirmRemoteContext: (payload) =>
            this.context.ipc.invoke('security:confirm-remote-context', payload),
          getContextSettings: async () => {
            try {
              const [budget, maxBlocks, topK] = await Promise.all([
                this.context.settings.get('contextBudget'),
                this.context.settings.get('contextMaxBlocks'),
                this.context.settings.get('contextTopK'),
              ]);
              const clampInt = (value, fallback, min, max) => {
                const n = Number(value);
                if (!Number.isFinite(n)) return fallback;
                return Math.max(min, Math.min(max, Math.floor(n)));
              };
              return {
                maxChars: clampInt(budget, 8000, 1000, 200000),
                maxChunks: clampInt(maxBlocks, 8, 1, 20),
                topK: clampInt(topK, 8, 1, 20),
              };
            } catch {
              return { maxChars: 8000, maxChunks: 8, topK: 8 };
            }
          },
          getActiveDocument: () => {
            const pathUtil = require('path');
            const text = this.context.editor.getContent() || '';
            const filePath =
              typeof this.context.editor.getCurrentFilePath === 'function'
                ? this.context.editor.getCurrentFilePath() || ''
                : '';
            return {
              path: filePath,
              dir: filePath ? pathUtil.dirname(filePath) : '',
              title: filePath ? pathUtil.basename(filePath) : 'Current Document',
              text,
            };
          },
          getDocuments: async (options = {}) => {
            const documents = [];
            const seenPaths = new Set();
            const pathUtil = require('path');
            const folder =
              options && typeof options.folder === 'string' ? options.folder.trim() : '';
            const activeContent = this.context.editor.getContent() || '';
            const activePath =
              typeof this.context.editor.getCurrentFilePath === 'function'
                ? this.context.editor.getCurrentFilePath()
                : '';
            if (activeContent.trim()) {
              documents.push({
                path: activePath || 'current-document.md',
                title: activePath ? pathUtil.basename(activePath) : 'Current Document',
                text: activeContent,
              });
              if (activePath) seenPaths.add(activePath);
            }
            const targetDir = folder || (activePath ? pathUtil.dirname(activePath) : '');
            if (targetDir) {
              try {
                const listed = await this.context.ipc.invoke('quick-switcher:list-files', {
                  dir: targetDir,
                  extensions: folder
                    ? [
                        '.md',
                        '.markdown',
                        '.mdx',
                        '.txt',
                        '.rst',
                        '.org',
                        '.adoc',
                        '.html',
                        '.htm',
                        '.csv',
                        '.json',
                        '.yml',
                        '.yaml',
                        '.xml',
                      ]
                    : ['.md', '.markdown', '.txt'],
                });
                const entries = Array.isArray(listed) ? listed.slice(0, 80) : [];
                for (const item of entries) {
                  const filePath = typeof item === 'string' ? item : item && item.path;
                  if (!filePath || seenPaths.has(filePath)) continue;
                  seenPaths.add(filePath);
                  try {
                    const raw = await this.context.ipc.invoke('read-file', filePath);
                    if (typeof raw === 'string' && raw.trim()) {
                      documents.push({
                        path: filePath,
                        title: (item && item.name) || pathUtil.basename(filePath),
                        // Cap very large files before chunking/ranking.
                        text: raw.length > 80000 ? raw.slice(0, 80000) : raw,
                      });
                    }
                  } catch {
                    // unreadable workspace file — skip
                  }
                }
              } catch {
                // workspace listing unavailable — active document only
              }
            }
            return documents;
          },
        });
      },
    });
  }

  _registerCommands(context) {
    const runOnSelection = async (action, extra) => {
      const selection = context.editor.getSelection();
      const text = selection && selection.trim() ? selection : context.editor.getContent() || '';
      if (!text.trim()) return;
      try {
        const { system, user } = buildTaskPrompt(action, text, extra);
        const { content } = await this._complete({
          system,
          messages: [{ role: 'user', content: user }],
        });
        if (action === 'improve' && selection && selection.trim()) {
          // Improving an explicit selection replaces it at the cursor
          context.editor.insertAtCursor(content);
        } else {
          context.editor.insertAtCursor(`\n\n${content}`);
        }
      } catch (error) {
        console.warn('[ai-assistant] task failed:', error.message);
      }
    };

    context.commands.register('summarize-selection', 'AI: Summarize Selection', () =>
      runOnSelection('summarize')
    );
    context.commands.register('improve-selection', 'AI: Improve Writing', () =>
      runOnSelection('improve')
    );
    context.commands.register('explain-selection', 'AI: Explain Selection', () =>
      runOnSelection('explain')
    );
    context.commands.register(
      'paraphrase-selection',
      'AI: Paraphrase Selection (watermark mitigation)',
      async () => {
        const ok = await this._confirmBox(
          'Paraphrase selection?',
          'This rewrites the text. It can reduce some watermark signals but cannot guarantee removal of a statistical AI watermark, and it may change meaning.'
        );
        if (ok) runOnSelection('paraphrase');
      }
    );
    context.commands.register('translate-selection', 'AI: Translate Selection', () => {
      // window.prompt() is not supported in Electron renderers — use a small
      // inline dialog instead. Cancelling leaves everything untouched.
      this._inputBox('Translate to which language?', 'e.g. French, Japanese').then((target) => {
        if (target) runOnSelection('translate', target);
      });
    });
    context.commands.register('open-chat', 'AI: Open Chat', () => {
      this._openSettingsModalRefresh();
      // Ask the host to expand our sidebar panel (wired via the event bus)
      this.context.events.emit('sidebar:open-panel', { panel: 'ai-assistant:chat' });
    });
  }

  /**
   * Minimal promise-based text input dialog (Electron has no window.prompt).
   * Resolves with the text, or null when cancelled.
   * @returns {Promise<string|null>}
   */
  _inputBox(label, placeholder) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'ai-settings-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.innerHTML = `
        <div class="ai-settings-dialog">
          <h3>${label}</h3>
          <input type="text" data-role="input" placeholder="${placeholder || ''}" />
          <div class="ai-settings-actions">
            <button data-role="cancel" type="button" class="btn btn-secondary">Cancel</button>
            <button data-role="ok" type="button" class="btn btn-primary">OK</button>
          </div>
        </div>`;
      const input = overlay.querySelector('[data-role="input"]');
      const done = (value) => {
        overlay.remove();
        resolve(value);
      };
      overlay
        .querySelector('[data-role="ok"]')
        .addEventListener('click', () => done(input.value.trim() || null));
      overlay.querySelector('[data-role="cancel"]').addEventListener('click', () => done(null));
      overlay.addEventListener('click', (event) => {
        if (event.target === overlay) done(null);
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') done(input.value.trim() || null);
        if (event.key === 'Escape') done(null);
      });
      document.body.appendChild(overlay);
      input.focus();
    });
  }

  /**
   * Minimal confirmation dialog for actions that carry a caveat (e.g. the
   * paraphrase/watermark mitigation). Resolves true only on explicit OK.
   * @returns {Promise<boolean>}
   */
  _confirmBox(title, message) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'ai-settings-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.innerHTML = `
        <div class="ai-settings-dialog">
          <h3 data-role="title"></h3>
          <p data-role="message"></p>
          <div class="ai-settings-actions">
            <button data-role="cancel" type="button" class="btn btn-secondary">Cancel</button>
            <button data-role="ok" type="button" class="btn btn-primary">Continue</button>
          </div>
        </div>`;
      overlay.querySelector('[data-role="title"]').textContent = title;
      overlay.querySelector('[data-role="message"]').textContent = message;
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey);
        overlay.remove();
        resolve(value);
      };
      function onKey(event) {
        if (event.key === 'Escape') {
          event.preventDefault();
          done(false);
        }
      }
      overlay.querySelector('[data-role="ok"]').addEventListener('click', () => done(true));
      overlay.querySelector('[data-role="cancel"]').addEventListener('click', () => done(false));
      overlay.addEventListener('click', (event) => {
        if (event.target === overlay) done(false);
      });
      document.addEventListener('keydown', onKey);
      document.body.appendChild(overlay);
      overlay.querySelector('[data-role="ok"]').focus();
    });
  }

  /**
   * Fulfill the writing-studio proofread contract: listen for `ai:analyze`
   * events ({text, type, callback}) and answer with {issues: [...]} parsed
   * from the model's JSON reply.
   */
  _registerAnalyzeHandler(context) {
    context.events.on('ai:analyze', async (payload) => {
      if (!payload || typeof payload.callback !== 'function') return;
      if (!this._statusInfo.configured) {
        payload.callback({
          issues: [
            {
              type: 'setup',
              message: 'AI Assistant is not configured. Set a provider via AI: Open Chat → Setup.',
              suggestion: '',
            },
          ],
        });
        return;
      }
      try {
        const { system, user } = buildProofreadPrompt(String(payload.text || ''));
        const { content } = await this._complete({
          system,
          messages: [{ role: 'user', content: user }],
        });
        payload.callback({ issues: parseProofreadIssues(content) });
      } catch (error) {
        payload.callback({ issues: [{ type: 'error', message: error.message, suggestion: '' }] });
      }
    });
  }

  /**
   * Shared completion helper: main process owns provider settings, so the
   * plugin only sends the prompt payload.
   */
  async _complete(request) {
    await this._refreshStatus();
    if (!this._statusInfo.configured) {
      throw new Error('AI Assistant is not configured (see AI Chat → Setup)');
    }
    const response = await this.context.ipc.invoke('ai-assistant:complete', request);
    if (response && response.error) {
      throw new Error(response.error);
    }
    return response;
  }

  /**
   * Tiny settings modal rendered by the plugin itself (plugin settings have
   * no host-provided UI yet). Persists through the plugin settings store,
   * which lands in settings.json main-side.
   */
  _openSettingsModalRefresh() {
    this._refreshStatus();
  }

  _openSettingsModal() {
    if (this._settingsModalOpen) return;
    this._settingsModalOpen = true;

    const overlay = document.createElement('div');
    overlay.className = 'ai-settings-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'ai-settings-title');
    const optionsHtml = [
      '<option value="" disabled>Choose a provider…</option>',
      ...PROVIDER_ORDER.map((id) => `<option value="${id}">${PROVIDER_META[id].label}</option>`),
    ].join('');
    overlay.innerHTML = `
      <div class="ai-settings-dialog">
        <h3 id="ai-settings-title">AI Assistant Settings</h3>
        <label>Provider
          <select data-role="provider">${optionsHtml}</select>
        </label>
        <label>Model
          <div class="ai-settings-model-row">
            <input data-role="model" type="text" list="ai-settings-models" placeholder="e.g. llama3.1, gpt-4o-mini" />
            <button data-role="browse-model" type="button" class="btn btn-secondary ai-settings-browse hidden" hidden
              title="Choose a local .gguf model file">
              Select model…
            </button>
          </div>
          <datalist id="ai-settings-models" data-role="modelList"></datalist>
          <span class="ai-settings-local-hint hidden" data-role="local-hint" hidden>
            Local GGUF runs in-process with GPU acceleration. Pick a .gguf file, then click Save.
          </span>
        </label>
        <label>Base URL
          <input data-role="baseUrl" type="text" placeholder="Optional provider override" />
        </label>
        <label>API Key <input data-role="apiKey" type="password" placeholder="Not required for local providers" /></label>
        <label>Temperature <input data-role="temperature" type="number" min="0" max="2" step="0.1" /></label>
        <div class="ai-settings-subhead">Context &amp; usage</div>
        <div class="ai-settings-context-grid">
          <label>Context budget (chars)
            <input data-role="context-budget" type="number" min="1000" max="200000" step="1000" />
          </label>
          <label>Max context blocks
            <input data-role="context-max-blocks" type="number" min="1" max="20" step="1" />
          </label>
          <label>Max retrieved passages
            <input data-role="context-top-k" type="number" min="1" max="20" step="1" />
          </label>
          <label>Local GGUF context size
            <input data-role="local-context-size" type="number" min="512" max="131072" step="512"
              title="Context window used when the Local GGUF model loads" />
          </label>
          <label>Local max output tokens
            <input data-role="local-max-tokens" type="number" min="64" max="131072" step="64"
              title="Maximum tokens generated per local GGUF reply" />
          </label>
        </div>
        <p class="ai-settings-usage" data-role="usage-summary" role="status"></p>
        <div class="ai-settings-tools">
          <button data-role="test" type="button" class="btn btn-secondary">Test connection</button>
          <button data-role="load-models" type="button" class="btn btn-secondary">Load models</button>
          <button data-role="local-models" type="button" class="btn btn-secondary">Local GGUF &amp; local servers…</button>
          <button data-role="unload-model" type="button" class="btn btn-secondary hidden" hidden
            title="Unload the currently loaded local GGUF model and free memory">
            Unload model
          </button>
        </div>
        <p class="ai-settings-status" data-role="status" role="status"></p>
        <p class="ai-settings-error hidden" data-role="error" role="alert"></p>
        <p class="ai-settings-note" data-role="security-note">Settings are stored locally in settings.json. API keys never leave this machine.</p>
        <div class="ai-settings-actions">
          <button data-role="cancel" type="button" class="btn btn-secondary">Cancel</button>
          <button data-role="save" type="button" class="btn btn-primary">Save</button>
        </div>
      </div>`;

    const close = () => {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      this._settingsModalOpen = false;
    };
    function onKey(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    }
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close();
    });

    const $ = (role) => overlay.querySelector(`[data-role="${role}"]`);
    const providerSelect = $('provider');
    const modelInput = $('model');
    const browseModelBtn = $('browse-model');
    const localHintEl = $('local-hint');
    const baseUrlInput = $('baseUrl');
    const apiKeyInput = $('apiKey');
    const temperatureInput = $('temperature');
    const contextBudgetInput = $('context-budget');
    const contextMaxBlocksInput = $('context-max-blocks');
    const contextTopKInput = $('context-top-k');
    const localContextSizeInput = $('local-context-size');
    const localMaxTokensInput = $('local-max-tokens');
    const usageSummaryEl = $('usage-summary');
    const securityNoteEl = $('security-note');
    const errorEl = $('error');
    const statusEl = $('status');
    const modelListEl = $('modelList');
    const saveBtn = $('save');
    const cancelBtn = $('cancel');
    const testBtn = $('test');
    const loadModelsBtn = $('load-models');
    const localModelsBtn = $('local-models');
    const unloadModelBtn = $('unload-model');
    const fields = [
      providerSelect,
      modelInput,
      baseUrlInput,
      apiKeyInput,
      temperatureInput,
      contextBudgetInput,
      contextMaxBlocksInput,
      contextTopKInput,
      localContextSizeInput,
      localMaxTokensInput,
    ];
    const toolButtons = [testBtn, loadModelsBtn, localModelsBtn, unloadModelBtn];

    const showError = (message) => {
      errorEl.textContent = message || '';
      errorEl.classList.toggle('hidden', !message);
    };
    const clearError = () => showError('');
    const setStatus = (message) => {
      if (statusEl) statusEl.textContent = message || '';
    };
    const clampIntField = (value, fallback, min, max) => {
      const n = Number(value);
      if (!Number.isFinite(n)) return fallback;
      return Math.max(min, Math.min(max, Math.floor(n)));
    };
    let localStatusCache = null;
    let conversationsCache = [];

    const updateUsageSummary = () => {
      if (!usageSummaryEl) return;
      const budget = clampIntField(contextBudgetInput.value, 8000, 1000, 200000);
      const blocks = clampIntField(contextMaxBlocksInput.value, 8, 1, 20);
      const topK = clampIntField(contextTopKInput.value, 8, 1, 20);
      const ctxSize = clampIntField(localContextSizeInput.value, 4096, 512, 131072);
      const maxTokens = clampIntField(localMaxTokensInput.value, 1024, 64, 131072);
      let latest = null;
      for (const conv of conversationsCache) {
        if (!conv || typeof conv !== 'object') continue;
        if (!latest || (Number(conv.updatedAt) || 0) > (Number(latest.updatedAt) || 0))
          latest = conv;
      }
      const messages = latest && Array.isArray(latest.messages) ? latest.messages : [];
      const chars = messages.reduce(
        (n, m) => n + (m && typeof m.content === 'string' ? m.content.length : 0),
        0
      );
      const summaryChars = latest && typeof latest.summary === 'string' ? latest.summary.length : 0;
      const estTokens = Math.ceil((chars + summaryChars) / 4);
      const loaded = Boolean(localStatusCache && localStatusCache.loaded);
      const gpu =
        localStatusCache && localStatusCache.gpuBackend ? ` (${localStatusCache.gpuBackend})` : '';
      usageSummaryEl.textContent =
        `Usage estimate: latest chat ${messages.length} message${messages.length === 1 ? '' : 's'}` +
        `${summaryChars ? ' + compacted summary' : ''} · ~${estTokens} tokens (chars ÷ 4 estimate). ` +
        `Context budget ${budget} chars (~${Math.ceil(budget / 4)} tokens) in up to ${blocks} blocks; ` +
        `top ${topK} passages retrieved per ask. Local GGUF: ${loaded ? `loaded${gpu}` : 'not loaded'} · ` +
        `window ${ctxSize} tokens · output limit ${maxTokens} tokens.`;
    };

    let profiles = {};
    let activeProvider = '';

    const captureCurrentProfile = () => {
      if (!activeProvider || !PROVIDER_META[activeProvider]) return;
      profiles[activeProvider] = {
        model: modelInput.value.trim(),
        baseUrl: baseUrlInput.value.trim(),
        apiKey: apiKeyInput.value.trim(),
      };
    };

    const updateProviderFields = () => {
      const meta = PROVIDER_META[providerSelect.value];
      if (!meta) {
        modelInput.placeholder = 'e.g. llama3.1, gpt-4o-mini';
        baseUrlInput.placeholder = 'Optional provider override';
        apiKeyInput.placeholder = 'Not required for local providers';
        baseUrlInput.disabled = false;
        apiKeyInput.disabled = false;
        browseModelBtn.hidden = true;
        browseModelBtn.classList.add('hidden');
        localHintEl.hidden = true;
        localHintEl.classList.add('hidden');
        unloadModelBtn.hidden = true;
        unloadModelBtn.classList.add('hidden');
        return;
      }
      const isLocalBuiltin = meta.localBuiltin === true;
      modelInput.placeholder = isLocalBuiltin
        ? 'Path to a .gguf model — use Select model…'
        : meta.defaultModel
          ? `Default: ${meta.defaultModel}`
          : 'Required, e.g. llama3.1';
      baseUrlInput.placeholder = isLocalBuiltin
        ? 'Not used by the built-in local engine'
        : meta.requiresBaseUrl
          ? `Required, e.g. ${meta.defaultBaseUrl}`
          : `Optional override (default: ${meta.defaultBaseUrl})`;
      apiKeyInput.placeholder = isLocalBuiltin
        ? 'Not required for local models'
        : meta.requiresKey
          ? 'Required for this provider'
          : 'Not required for this provider';
      baseUrlInput.disabled = isLocalBuiltin || !loaded;
      apiKeyInput.disabled = isLocalBuiltin || !loaded;
      modelInput.disabled = !loaded;
      providerSelect.disabled = !loaded;
      temperatureInput.disabled = !loaded;
      browseModelBtn.hidden = !isLocalBuiltin;
      browseModelBtn.classList.toggle('hidden', !isLocalBuiltin);
      browseModelBtn.disabled = !loaded || !isLocalBuiltin;
      unloadModelBtn.disabled = !loaded || !isLocalBuiltin;
      localHintEl.hidden = !isLocalBuiltin;
      localHintEl.classList.toggle('hidden', !isLocalBuiltin);
      unloadModelBtn.hidden = !isLocalBuiltin;
      unloadModelBtn.classList.toggle('hidden', !isLocalBuiltin);
    };

    providerSelect.addEventListener('change', () => {
      clearError();
      setStatus('');
      // Preserve the leaving provider's config in memory (and persist on
      // Save) so switching back restores it; a provider never inherits the
      // previous provider's base URL/model/key.
      captureCurrentProfile();
      activeProvider = providerSelect.value;
      const saved = profiles[activeProvider];
      updateProviderFields();
      if (saved && typeof saved === 'object') {
        modelInput.value = typeof saved.model === 'string' ? saved.model : '';
        baseUrlInput.value = typeof saved.baseUrl === 'string' ? saved.baseUrl : '';
        apiKeyInput.value = typeof saved.apiKey === 'string' ? saved.apiKey : '';
      } else {
        modelInput.value = '';
        baseUrlInput.value = '';
        apiKeyInput.value = '';
      }
      modelListEl.replaceChildren();
      providerSelect.focus();
    });
    fields.forEach((field) =>
      field.addEventListener('input', () => {
        clearError();
        setStatus('');
      })
    );

    const collectConnection = () => ({
      provider: providerSelect.value,
      baseUrl: baseUrlInput.value.trim(),
      apiKey: apiKeyInput.value.trim(),
      model: modelInput.value.trim(),
    });

    const discoverModels = async ({ testOnly = false } = {}) => {
      if (!loaded || saving || discovering) return;
      const meta = PROVIDER_META[providerSelect.value];
      if (!meta) {
        showError('Choose a provider first.');
        return;
      }
      const baseUrl = baseUrlInput.value.trim();
      const apiKey = apiKeyInput.value.trim();
      if (meta.requiresKey && !apiKey) {
        showError(`${meta.label} needs an API key.`);
        return;
      }
      if (meta.requiresBaseUrl && !baseUrl) {
        showError(`${meta.label} needs a base URL.`);
        return;
      }
      if (meta.localBuiltin) {
        const modelPath = modelInput.value.trim();
        if (!modelPath || !/\.gguf$/i.test(modelPath)) {
          showError(`${meta.label} needs a local .gguf model file path.`);
          return;
        }
      }
      if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
        showError('Base URL must start with http:// or https://.');
        return;
      }
      clearError();
      discovering = true;
      toolButtons.forEach((btn) => {
        btn.disabled = true;
      });
      setStatus('Contacting provider…');
      try {
        const result = await this.context.ipc.invoke(
          'ai-assistant:list-models',
          collectConnection()
        );
        if (!overlay.isConnected) return;
        if (!result || result.ok !== true) {
          setStatus('');
          showError((result && result.error) || 'Could not list models.');
          return;
        }
        const models = Array.isArray(result.models) ? result.models : [];
        if (!testOnly || models.length) {
          modelListEl.replaceChildren();
          models.forEach((id) => {
            const option = document.createElement('option');
            option.value = String(id);
            modelListEl.appendChild(option);
          });
        }
        if (models.length > 0) {
          setStatus(
            result && typeof result.message === 'string' && result.message
              ? result.message
              : testOnly
                ? `Connection OK — ${models.length} model(s) available.`
                : `Found ${models.length} model(s).`
          );
          if (!testOnly && !modelInput.value.trim()) {
            modelInput.value = String(models[0]);
          }
        } else {
          setStatus(
            testOnly
              ? 'Connection OK, but the provider returned no models.'
              : 'Connected, but the provider returned no models.'
          );
        }
      } catch (error) {
        if (overlay.isConnected) {
          setStatus('');
          showError(
            `Could not contact provider: ${error && error.message ? error.message : 'unknown error'}`
          );
        }
      } finally {
        discovering = false;
        if (overlay.isConnected) {
          toolButtons.forEach((btn) => {
            btn.disabled = false;
          });
        }
      }
    };

    const collectSettings = () => {
      const provider = providerSelect.value;
      const meta = PROVIDER_META[provider];
      if (!meta) return { error: 'Choose a provider.' };
      const model = modelInput.value.trim();
      const baseUrl = baseUrlInput.value.trim();
      const apiKey = apiKeyInput.value.trim();
      if (meta.requiresKey && !apiKey) {
        return { error: `${meta.label} needs an API key.` };
      }
      if (meta.requiresBaseUrl && !baseUrl) {
        return { error: `${meta.label} needs a base URL.` };
      }
      if (meta.localBuiltin && (!model || !/\.gguf$/i.test(model))) {
        return { error: `${meta.label} needs a local .gguf model file path.` };
      }
      if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
        return { error: 'Base URL must start with http:// or https://.' };
      }
      if (!model && !meta.defaultModel) {
        return { error: `${meta.label} needs a model name.` };
      }
      let temperature = 0.7;
      const rawTemp = temperatureInput.value.trim();
      if (rawTemp !== '') {
        const parsed = Number(rawTemp);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) {
          return { error: 'Temperature must be between 0 and 2.' };
        }
        temperature = parsed;
      }
      const readInt = (input, label, min, max) => {
        const raw = input.value.trim();
        if (raw === '') return { value: clampIntField('', min === 0 ? 0 : min, min, max) };
        const parsed = Number(raw);
        if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
          return {
            error: `${label} must be between ${min.toLocaleString('en-IN')} and ${max.toLocaleString('en-IN')}.`,
          };
        }
        return { value: Math.floor(parsed) };
      };
      const contextBudgetRes = readInt(contextBudgetInput, 'Context budget', 1000, 200000);
      if (contextBudgetRes.error) return { error: contextBudgetRes.error };
      const contextBlocksRes = readInt(contextMaxBlocksInput, 'Max context blocks', 1, 20);
      if (contextBlocksRes.error) return { error: contextBlocksRes.error };
      const contextTopKRes = readInt(contextTopKInput, 'Max retrieved passages', 1, 20);
      if (contextTopKRes.error) return { error: contextTopKRes.error };
      const localCtxRes = readInt(localContextSizeInput, 'Local GGUF context size', 512, 131072);
      if (localCtxRes.error) return { error: localCtxRes.error };
      const localTokRes = readInt(localMaxTokensInput, 'Local max output tokens', 64, 131072);
      if (localTokRes.error) return { error: localTokRes.error };
      return {
        values: {
          provider,
          model,
          baseUrl,
          apiKey,
          temperature,
          contextBudget: contextBudgetRes.value,
          contextMaxBlocks: contextBlocksRes.value,
          contextTopK: contextTopKRes.value,
          localContextSize: localCtxRes.value,
          localMaxTokens: localTokRes.value,
        },
      };
    };

    // Disable editing/saving until the async prefill finishes so a fast click
    // cannot race the prefill and snap the provider back to the old value.
    let loaded = false;
    let saving = false;
    let discovering = false;
    fields.forEach((field) => {
      field.disabled = true;
    });
    toolButtons.forEach((btn) => {
      btn.disabled = true;
    });
    saveBtn.disabled = true;
    updateProviderFields();

    Promise.all([
      this.context.settings.get('provider'),
      this.context.settings.get('model'),
      this.context.settings.get('baseUrl'),
      this.context.settings.get('apiKey'),
      this.context.settings.get('temperature'),
      this.context.settings.get('profiles'),
      this.context.settings.get('contextBudget'),
      this.context.settings.get('contextMaxBlocks'),
      this.context.settings.get('contextTopK'),
      this.context.settings.get('conversations'),
      Promise.resolve(this.context.ipc.invoke('local-llama:status')).catch(() => null),
    ])
      .then(
        ([
          provider,
          model,
          baseUrl,
          apiKey,
          temperature,
          storedProfiles,
          storedBudget,
          storedBlocks,
          storedTopK,
          storedConversations,
          localStatus,
        ]) => {
          if (!overlay.isConnected) return;
          profiles =
            storedProfiles && typeof storedProfiles === 'object' && !Array.isArray(storedProfiles)
              ? { ...storedProfiles }
              : {};
          if (provider && PROVIDER_META[provider]) {
            providerSelect.value = provider;
          }
          activeProvider = providerSelect.value;
          if (model) modelInput.value = model;
          if (baseUrl) baseUrlInput.value = baseUrl;
          if (apiKey) apiKeyInput.value = apiKey;
          if (temperature !== undefined && temperature !== null && temperature !== '') {
            temperatureInput.value = temperature;
          }
          contextBudgetInput.value = String(clampIntField(storedBudget, 8000, 1000, 200000));
          contextMaxBlocksInput.value = String(clampIntField(storedBlocks, 8, 1, 20));
          contextTopKInput.value = String(clampIntField(storedTopK, 8, 1, 20));
          localStatusCache = localStatus && typeof localStatus === 'object' ? localStatus : null;
          const localCfg =
            localStatusCache && localStatusCache.config ? localStatusCache.config : {};
          localContextSizeInput.value = String(
            clampIntField(localCfg.contextSize, 4096, 512, 131072)
          );
          localMaxTokensInput.value = String(clampIntField(localCfg.maxTokens, 1024, 64, 131072));
          conversationsCache = Array.isArray(storedConversations) ? storedConversations : [];
          updateUsageSummary();
          updateProviderFields();
        }
      )
      .catch(() => {})
      .finally(() => {
        if (!overlay.isConnected) return;
        loaded = true;
        fields.forEach((field) => {
          field.disabled = false;
        });
        updateProviderFields();
        toolButtons.forEach((btn) => {
          btn.disabled = false;
        });
        saveBtn.disabled = false;
        providerSelect.focus();
        Promise.resolve(this.context.ipc.invoke('security:storage-status'))
          .then((info) => {
            if (!overlay.isConnected || !info || !securityNoteEl) return;
            const note = typeof info.note === 'string' ? info.note : '';
            const counts =
              info.plaintextKeyCount > 0
                ? ` ${info.plaintextKeyCount} stored key(s) are still plaintext.`
                : '';
            if (note)
              securityNoteEl.textContent = `Settings are stored locally in settings.json. ${note}${counts} API keys never leave this machine.`;
          })
          .catch(() => {});
      });

    for (const input of [
      contextBudgetInput,
      contextMaxBlocksInput,
      contextTopKInput,
      localContextSizeInput,
      localMaxTokensInput,
    ]) {
      input.addEventListener('input', updateUsageSummary);
    }

    localModelsBtn.addEventListener('click', () => {
      try {
        const { showLocalModelsDialog } = require('../../../renderer/local-models-dialog');
        showLocalModelsDialog({
          invoke: (channel, payload) => this.context.ipc.invoke(channel, payload),
          onUse: (selection) => {
            if (!selection || typeof selection !== 'object') return;
            const nextProvider =
              typeof selection.provider === 'string' && PROVIDER_META[selection.provider]
                ? selection.provider
                : providerSelect.value;
            if (nextProvider && PROVIDER_META[nextProvider]) {
              providerSelect.value = nextProvider;
              activeProvider = nextProvider;
            }
            modelInput.value = typeof selection.model === 'string' ? selection.model : '';
            baseUrlInput.value = typeof selection.baseUrl === 'string' ? selection.baseUrl : '';
            if (selection.provider === 'local-gguf') apiKeyInput.value = '';
            updateProviderFields();
            clearError();
            setStatus('Selection applied — click Save to use it.');
          },
        });
      } catch (error) {
        showError(
          `Local models dialog failed: ${error && error.message ? error.message : 'unknown error'}`
        );
      }
    });
    unloadModelBtn.addEventListener('click', async () => {
      if (!loaded || saving || discovering) return;
      clearError();
      setStatus('Unloading local model…');
      unloadModelBtn.disabled = true;
      try {
        const result = await this.context.ipc.invoke('local-llama:unload');
        if (!overlay.isConnected) return;
        if (result && result.error) {
          setStatus('');
          showError(result.error);
        } else {
          if (result && result.status && typeof result.status === 'object') {
            localStatusCache = result.status;
          } else if (localStatusCache) {
            localStatusCache = { ...localStatusCache, loaded: false, gpuBackend: null };
          } else {
            localStatusCache = { loaded: false, gpuBackend: null };
          }
          updateUsageSummary();
          setStatus('Local model unloaded.');
        }
      } catch (error) {
        if (overlay.isConnected) {
          setStatus('');
          showError(
            `Could not unload the local model: ${error && error.message ? error.message : 'unknown error'}`
          );
        }
      } finally {
        if (overlay.isConnected) {
          unloadModelBtn.disabled = !loaded || providerSelect.value !== 'local-gguf';
        }
      }
    });
    browseModelBtn.addEventListener('click', async () => {
      if (!loaded || saving || discovering) return;
      clearError();
      setStatus('Opening model picker…');
      browseModelBtn.disabled = true;
      try {
        const result = await this.context.ipc.invoke('local-llama:browse-model');
        if (!overlay.isConnected) return;
        if (!result || result.canceled) {
          setStatus('');
          return;
        }
        const chosen = typeof result.path === 'string' ? result.path.trim() : '';
        if (!chosen) {
          setStatus('');
          return;
        }
        if (providerSelect.value !== 'local-gguf') {
          captureCurrentProfile();
          providerSelect.value = 'local-gguf';
          activeProvider = 'local-gguf';
          baseUrlInput.value = '';
          apiKeyInput.value = '';
        }
        modelInput.value = chosen;
        updateProviderFields();
        setStatus('Model selected — click Save to use it.');
        modelInput.focus();
      } catch (error) {
        if (overlay.isConnected) {
          setStatus('');
          showError(
            `Could not open the model picker: ${error && error.message ? error.message : 'unknown error'}`
          );
        }
      } finally {
        if (overlay.isConnected) {
          browseModelBtn.disabled = !loaded || providerSelect.value !== 'local-gguf';
        }
      }
    });
    testBtn.addEventListener('click', () => discoverModels({ testOnly: true }));
    loadModelsBtn.addEventListener('click', () => discoverModels({ testOnly: false }));
    cancelBtn.addEventListener('click', close);
    saveBtn.addEventListener('click', async () => {
      if (!loaded || saving) return;
      const collected = collectSettings();
      if (collected.error) {
        showError(collected.error);
        return;
      }
      saving = true;
      saveBtn.disabled = true;
      clearError();
      try {
        const {
          provider,
          model,
          baseUrl,
          apiKey,
          temperature,
          contextBudget,
          contextMaxBlocks,
          contextTopK,
          localContextSize,
          localMaxTokens,
        } = collected.values;
        profiles[provider] = { model, baseUrl, apiKey };
        // Sequential writes: the main store is a read-modify-write JSON file.
        await this.context.settings.set('provider', provider);
        await this.context.settings.set('model', model);
        await this.context.settings.set('baseUrl', baseUrl);
        await this.context.settings.set('apiKey', apiKey);
        await this.context.settings.set('temperature', temperature);
        await this.context.settings.set('profiles', profiles);
        await this.context.settings.set('contextBudget', contextBudget);
        await this.context.settings.set('contextMaxBlocks', contextMaxBlocks);
        await this.context.settings.set('contextTopK', contextTopK);
        const localSave = await this.context.ipc.invoke('local-llama:save-config', {
          contextSize: localContextSize,
          maxTokens: localMaxTokens,
        });
        if (localSave && localSave.success === false) {
          throw new Error(localSave.error || 'Could not save Local GGUF context settings.');
        }
        await this._refreshStatus();
        close();
      } catch (error) {
        saving = false;
        saveBtn.disabled = false;
        showError(
          `Could not save settings: ${error && error.message ? error.message : 'unknown error'}`
        );
      }
    });

    document.body.appendChild(overlay);
  }

  /** Public entry point used by Preferences → AI Assistant Settings… */
  openSettings() {
    this._refreshStatus();
    this._openSettingsModal();
  }

  deactivate() {
    if (this._chatPanel && typeof this._chatPanel.destroy === 'function') {
      try {
        this._chatPanel.destroy();
      } catch {
        // Panel teardown is best-effort.
      }
    }
    this._chatPanel = null;
  }
}

module.exports = { Plugin: AiAssistantPlugin };

/**
 * AI Assistant chat sidebar panel.
 *
 * Renders a compact chat interface (conversation switcher, message list,
 * composer, status badge) and wires it to the plugin's IPC-backed completion
 * helper. All network work happens in the main process; this file only manages
 * conversation state.
 *
 * Conversations are kept in memory by default (a single in-session chat).
 * When the host supplies `loadConversations` / `saveConversations` adapters the
 * panel restores saved chats on mount and persists every change.
 *
 * @module AiChatPanel
 */

const {
  DEFAULT_TITLE,
  createConversation,
  deriveTitle,
  normalizeConversations,
  searchConversations,
  upsertConversation,
  deleteConversation,
  renameConversation,
  serializeConversations,
} = require('./conversations');
const {
  buildContext: defaultBuildContext,
  formatContextBlocks,
  truncateToBudget,
} = require('../../../ai-assist/context-builder');
const {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  createAttachment,
  normalizeAttachments,
  attachmentTotalBytes,
  validateImageFile,
  formatAttachmentSize,
  buildRequestMessages,
} = require('./attachments');

const NEW_CHAT_OPTION = '__new_chat__';
const SETUP_NOTICE =
  'Set up a provider first (OpenAI, Anthropic, or a local Ollama/LM Studio server) via the Setup button.';
const STREAM_CHUNK_CHANNEL = 'ai-assistant:stream-chunk';
const STREAM_DONE_CHANNEL = 'ai-assistant:stream-done';
const STREAM_ERROR_CHANNEL = 'ai-assistant:stream-error';
const STREAM_FALLBACK_CODES = new Set(['unsupported', 'no_handler']);
const GENERATING_PLACEHOLDER = 'Generating…';

let requestIdCounter = 0;

/** Unique id for one streaming request (time + counter + random suffix). */
function makeRequestId() {
  requestIdCounter += 1;
  const suffix = Math.random().toString(36).slice(2, 8);
  return `chat-${Date.now()}-${requestIdCounter.toString(36)}${suffix}`;
}

/** Project-convention display date (DD/MM/YYYY), or '' for invalid stamps. */
function formatConversationDate(timestamp) {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB');
}

/** Select-option label: title plus an optional DD/MM/YYYY date. */
function conversationLabel(conversation) {
  const title = conversation.title || deriveTitle(conversation.messages, DEFAULT_TITLE);
  const date = formatConversationDate(conversation.updatedAt);
  return date ? `${title} · ${date}` : title;
}

/**
 * Render the chat panel into its sidebar container.
 *
 * @param {HTMLElement} container Sidebar panel content element
 * @param {object} deps
 * @param {Function} deps.complete async ({system, messages}) => {content}
 * @param {Function} [deps.streamStart] async ({requestId, request}) => {ok, error?, code?}
 * @param {Function} [deps.streamCancel] async ({requestId}) => {ok}
 * @param {Function} [deps.onStreamEvent] (channel, handler) => cleanup
 * @param {Function} deps.insertAtCursor (text) => void — insert reply in doc
 * @param {Function} deps.getSelection () => string — for "use selection"
 * @param {{provider:string, model:string, configured:boolean}} deps.statusInfo
 * @param {Function} deps.onOpenSettings () => void — jump to provider config
 * @param {Function} [deps.loadConversations] () => Promise<Array>|Array
 * @param {Function} [deps.saveConversations] (conversations) => Promise<void>|void
 * @param {Function} [deps.getDocuments] () => Promise<Array<{path,title?,text}>>|Array
 * @param {Function} [deps.buildContext] (query, documents) => context result
 * @param {Function} [deps.copyText] (text) => Promise<void> — clipboard adapter
 */
function renderChatPanel(container, deps) {
  container.replaceChildren();

  const panel = document.createElement('div');
  panel.className = 'ws-panel ai-chat-panel';
  panel.innerHTML = `
    <div class="ws-section ai-chat-shell">
      <div class="ai-chat-hero">
        <div class="ai-chat-status">
          <span class="ai-chat-badge" data-role="badge"></span>
          <button
            class="ws-btn ws-btn-sm ai-chat-settings"
            data-role="settings"
            type="button"
            title="AI provider settings"
          >
            <i data-lucide="settings" aria-hidden="true"></i><span>Setup…</span>
          </button>
        </div>
      </div>
      <div class="ai-chat-conversation-bar">
        <div class="ai-chat-conversation-header">
          <select data-role="conversation-select" aria-label="Conversation"></select>
          <button
            class="ws-btn ws-btn-sm ai-chat-mini-btn"
            data-role="new-chat"
            type="button"
            title="New chat"
            aria-label="New chat"
          >
            <i data-lucide="plus" aria-hidden="true"></i>
          </button>
          <button
            class="ws-btn ws-btn-sm ai-chat-mini-btn"
            data-role="rename-chat"
            type="button"
            title="Rename conversation"
            aria-label="Rename conversation"
          >
            <i data-lucide="pencil" aria-hidden="true"></i>
          </button>
          <button
            class="ws-btn ws-btn-sm ai-chat-mini-btn ai-chat-delete-btn"
            data-role="delete-chat"
            type="button"
            title="Delete conversation"
            aria-label="Delete conversation"
          >
            <i data-lucide="trash-2" aria-hidden="true"></i>
          </button>
        </div>
        <div class="ai-chat-search">
          <i data-lucide="search" class="ai-chat-search-icon" aria-hidden="true"></i>
          <input
            data-role="conversation-search"
            type="search"
            placeholder="Search chats…"
            aria-label="Search conversations"
          />
        </div>
        <div class="ai-chat-rename-row hidden" data-role="rename-row" hidden>
          <input data-role="rename-input" type="text" aria-label="Conversation name" />
          <button class="ws-btn ws-btn-sm ws-btn-primary" data-role="rename-save" type="button">
            Save
          </button>
          <button class="ws-btn ws-btn-sm" data-role="rename-cancel" type="button">Cancel</button>
        </div>
      </div>
      <div class="ai-chat-welcome hidden" data-role="welcome" hidden>
        <div class="ai-chat-welcome-head">
          <span class="ai-chat-welcome-icon" aria-hidden="true"><i data-lucide="sparkles"></i></span>
          <p class="ai-chat-welcome-title">Start a conversation</p>
        </div>
        <p class="ai-chat-welcome-sub">Ask about your document or pick a quick prompt.</p>
        <div class="ai-chat-suggestions">
          <button
            class="ai-chat-suggestion"
            type="button"
            data-role="suggestion"
            data-prompt="Summarize this document"
          >
            Summarize this document
          </button>
          <button
            class="ai-chat-suggestion"
            type="button"
            data-role="suggestion"
            data-prompt="Improve the writing of this document"
          >
            Improve writing
          </button>
          <button
            class="ai-chat-suggestion"
            type="button"
            data-role="suggestion"
            data-prompt="Explain the selected text"
          >
            Explain selection
          </button>
          <button
            class="ai-chat-suggestion"
            type="button"
            data-role="suggestion"
            data-prompt="Brainstorm next steps for this document"
          >
            Brainstorm ideas
          </button>
        </div>
      </div>
      <div
        class="ai-chat-messages"
        data-role="messages"
        role="log"
        aria-label="Chat messages"
        aria-live="polite"
        tabindex="0"
      ></div>
      <div class="ai-chat-composer">
        <textarea
          data-role="input"
          rows="3"
          aria-label="Message"
          aria-keyshortcuts="Enter"
          enterkeyhint="send"
          placeholder="Ask about your document…
(Shift+Enter for newline)"
        ></textarea>
        <div class="ai-chat-attachments hidden" data-role="attachments" aria-live="polite" hidden></div>
        <div class="ai-chat-context-row">
          <label class="ai-chat-context-toggle hidden" data-role="context-toggle" hidden>
            <input type="checkbox" data-role="use-context" /> Use document context
          </label>
          <button
            class="ws-btn ws-btn-sm ai-chat-folder-btn hidden"
            data-role="attach-folder"
            type="button"
            title="Attach a folder for context"
            aria-label="Add folder for context"
            hidden
          >
            <i data-lucide="folder-open" aria-hidden="true"></i><span>Add folder</span>
          </button>
          <div class="ai-chat-folder-chip hidden" data-role="folder-chip" hidden>
            <i data-lucide="folder-open" aria-hidden="true"></i>
            <span class="ai-chat-folder-name" data-role="folder-name"></span>
            <button
              class="ai-chat-folder-remove"
              data-role="clear-folder"
              type="button"
              title="Remove folder"
              aria-label="Remove folder"
            >
              <i data-lucide="x" aria-hidden="true"></i>
            </button>
          </div>
        </div>
        <p class="ai-chat-vision-hint hidden" data-role="vision-hint" hidden>
          Local GGUF is text-only — switch provider for image attachments.
        </p>
        <div class="ai-chat-actions">
          <button
            class="ws-btn ws-btn-sm ai-chat-attach-image"
            data-role="attach-image"
            type="button"
            title="Attach image"
            aria-label="Attach image"
          >
            <i data-lucide="image-plus" aria-hidden="true"></i><span>Image</span>
          </button>
          <input
            class="ai-chat-file-input"
            data-role="image-input"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            hidden
          />
          <div class="ai-chat-action-group">
            <button
              class="ws-btn ws-btn-sm"
              data-role="use-selection"
              type="button"
              title="Insert the current editor selection into the composer"
            >
              <i data-lucide="clipboard-paste" aria-hidden="true"></i><span>Use selection</span>
            </button>
            <button
              class="ws-btn ws-btn-sm ai-chat-stop"
              data-role="stop"
              type="button"
              aria-label="Stop generating"
              title="Stop generating"
              hidden
            >
              <i data-lucide="square" aria-hidden="true"></i><span>Stop</span>
            </button>
            <button
              class="ws-btn ws-btn-primary ai-chat-send"
              data-role="send"
              type="button"
            >
              <i data-lucide="send" aria-hidden="true"></i><span>Send</span>
            </button>
          </div>
        </div>
        <div class="ai-chat-context-status" data-role="context-status" aria-live="polite"></div>
        <div class="ai-chat-context-inspector hidden" data-role="context-inspector" hidden>
          <button
            class="ws-btn ws-btn-sm"
            data-role="context-inspector-toggle"
            type="button"
            aria-expanded="false"
            title="Show the passages included in the last context request"
          >
            Inspect context
          </button>
          <div class="ai-chat-context-blocks hidden" data-role="context-blocks" hidden></div>
        </div>
        <div class="ai-chat-footer">
          <button
            class="ws-btn ws-btn-sm"
            data-role="insert-last"
            type="button"
            title="Insert the last assistant reply at the cursor"
          >
            <i data-lucide="arrow-down-to-line" aria-hidden="true"></i
            ><span>Insert last reply</span>
          </button>
          <button class="ws-btn ws-btn-sm" data-role="clear" type="button">
            <i data-lucide="eraser" aria-hidden="true"></i><span>Clear chat</span>
          </button>
        </div>
        <div class="ai-chat-chat-status" data-role="chat-status" aria-live="polite"></div>
      </div>
    </div>`;
  container.appendChild(panel);

  // --- Element handles -----------------------------------------------------
  const badge = panel.querySelector('[data-role="badge"]');
  const messagesEl = panel.querySelector('[data-role="messages"]');
  const inputEl = panel.querySelector('[data-role="input"]');
  const sendBtn = panel.querySelector('[data-role="send"]');
  const stopBtn = panel.querySelector('[data-role="stop"]');
  const insertLastBtn = panel.querySelector('[data-role="insert-last"]');
  const useSelectionBtn = panel.querySelector('[data-role="use-selection"]');
  const contextToggle = panel.querySelector('[data-role="context-toggle"]');
  const useContextCheckbox = panel.querySelector('[data-role="use-context"]');
  const contextStatusEl = panel.querySelector('[data-role="context-status"]');
  const contextInspectorEl = panel.querySelector('[data-role="context-inspector"]');
  const contextInspectorToggle = panel.querySelector('[data-role="context-inspector-toggle"]');
  const contextBlocksEl = panel.querySelector('[data-role="context-blocks"]');
  let lastContextBlocks = [];
  let lastContextRemote = null;
  const chatStatusEl = panel.querySelector('[data-role="chat-status"]');
  const clearBtn = panel.querySelector('[data-role="clear"]');
  const settingsBtn = panel.querySelector('[data-role="settings"]');
  const conversationSelect = panel.querySelector('[data-role="conversation-select"]');
  const newChatBtn = panel.querySelector('[data-role="new-chat"]');
  const renameChatBtn = panel.querySelector('[data-role="rename-chat"]');
  const deleteChatBtn = panel.querySelector('[data-role="delete-chat"]');
  const searchInput = panel.querySelector('[data-role="conversation-search"]');
  const renameRow = panel.querySelector('[data-role="rename-row"]');
  const renameInput = panel.querySelector('[data-role="rename-input"]');
  const renameSaveBtn = panel.querySelector('[data-role="rename-save"]');
  const renameCancelBtn = panel.querySelector('[data-role="rename-cancel"]');
  const welcomeEl = panel.querySelector('[data-role="welcome"]');
  const suggestionButtons = Array.from(panel.querySelectorAll('[data-role="suggestion"]'));
  const attachmentsEl = panel.querySelector('[data-role="attachments"]');
  const imageInput = panel.querySelector('[data-role="image-input"]');
  const attachImageBtn = panel.querySelector('[data-role="attach-image"]');
  const attachFolderBtn = panel.querySelector('[data-role="attach-folder"]');
  const folderChip = panel.querySelector('[data-role="folder-chip"]');
  const folderNameEl = panel.querySelector('[data-role="folder-name"]');
  const clearFolderBtn = panel.querySelector('[data-role="clear-folder"]');
  const visionHint = panel.querySelector('[data-role="vision-hint"]');

  // --- Conversation state --------------------------------------------------
  const initialConversation = createConversation();
  let conversations = [initialConversation];
  let activeId = initialConversation.id;
  let searchQuery = '';
  let stateVersion = 0;
  let busy = false;
  let pendingConversationId = null;
  let busyEl = null;
  let busyLabel = 'Thinking…';
  let regenerateToken = 0;
  let requestSeq = 0;
  let activeRequestSeq = 0;
  let activeStream = null;
  let statusInfo = deps.statusInfo || { provider: '', model: '', configured: false };
  let pendingAttachments = [];
  const DEFAULT_CONTEXT_SETTINGS = { maxChars: 8000, maxChunks: 8, topK: 8 };

  if (typeof deps.getDocuments === 'function') {
    contextToggle.hidden = false;
    contextToggle.classList.remove('hidden');
  }
  if (typeof deps.pickFolder === 'function') {
    attachFolderBtn.hidden = false;
    attachFolderBtn.classList.remove('hidden');
  }

  function clearContextStatus() {
    contextStatusEl.textContent = '';
    contextStatusEl.classList.remove('ai-chat-context-status-error');
  }

  function setContextStatus(message, isError) {
    contextStatusEl.textContent = message;
    contextStatusEl.classList.toggle('ai-chat-context-status-error', Boolean(isError));
  }

  function clearContextInspector() {
    lastContextBlocks = [];
    lastContextRemote = null;
    if (contextBlocksEl) {
      contextBlocksEl.textContent = '';
      contextBlocksEl.hidden = true;
      contextBlocksEl.classList.add('hidden');
    }
    if (contextInspectorEl) {
      contextInspectorEl.hidden = true;
      contextInspectorEl.classList.add('hidden');
    }
    if (contextInspectorToggle) {
      contextInspectorToggle.textContent = 'Inspect context';
      contextInspectorToggle.setAttribute('aria-expanded', 'false');
    }
  }

  function renderContextInspector(blocks, { remote = null, provider = '' } = {}) {
    if (!contextInspectorEl || !contextInspectorToggle || !contextBlocksEl) return;
    const list = Array.isArray(blocks)
      ? blocks.filter((block) => block && typeof block.text === 'string')
      : [];
    if (!list.length) {
      clearContextInspector();
      return;
    }
    lastContextBlocks = list.map((block) => ({
      path: typeof block.path === 'string' ? block.path : '',
      startLine: Number.isFinite(block.startLine) ? block.startLine : 1,
      heading: typeof block.heading === 'string' ? block.heading : '',
      text: block.text,
    }));
    lastContextRemote = typeof remote === 'boolean' ? remote : null;
    const fileCount = new Set(lastContextBlocks.map((block) => block.path).filter(Boolean)).size;
    const scopeLabel =
      lastContextRemote === true
        ? ` · remote${provider ? ` (${provider})` : ''}`
        : lastContextRemote === false
          ? ` · local${provider ? ` (${provider})` : ''}`
          : '';
    contextInspectorEl.hidden = false;
    contextInspectorEl.classList.remove('hidden');
    contextInspectorToggle.textContent =
      `Inspect context (${lastContextBlocks.length} block${lastContextBlocks.length === 1 ? '' : 's'}, ` +
      `${fileCount} file${fileCount === 1 ? '' : 's'}${scopeLabel})`;
    contextInspectorToggle.setAttribute('aria-expanded', 'false');
    contextBlocksEl.hidden = true;
    contextBlocksEl.classList.add('hidden');
    contextBlocksEl.textContent = '';
    for (const block of lastContextBlocks) {
      const item = document.createElement('div');
      item.className = 'ai-chat-context-block';
      const header = document.createElement('div');
      header.className = 'ai-chat-context-block-header';
      header.textContent =
        `${block.path || '(no path)'}:${block.startLine}` +
        (block.heading ? ` — ${block.heading}` : '') +
        (lastContextRemote === true ? ' · sent to remote provider' : '');
      const body = document.createElement('div');
      body.className = 'ai-chat-context-block-text';
      const trimmed =
        block.text.length > 320 ? `${block.text.slice(0, 320).replace(/\s+$/, '')}…` : block.text;
      body.textContent = trimmed;
      item.appendChild(header);
      item.appendChild(body);
      contextBlocksEl.appendChild(item);
    }
  }

  function clearChatStatus() {
    chatStatusEl.textContent = '';
    chatStatusEl.classList.remove('ai-chat-chat-status-error');
  }

  function setChatStatus(message, isError) {
    chatStatusEl.textContent = message;
    chatStatusEl.classList.toggle('ai-chat-chat-status-error', Boolean(isError));
  }

  /** Invalidate an in-flight regenerate so its late result is ignored. */
  function invalidateRegenerate() {
    regenerateToken += 1;
  }

  function activeConversation() {
    return conversations.find((conversation) => conversation.id === activeId) || null;
  }

  /** Mark a user-driven mutation (guards the async load against races). */
  function touchState() {
    stateVersion += 1;
  }

  /** Persist a normalized snapshot; failures never break the chat. */
  function persist() {
    if (typeof deps.saveConversations !== 'function') return;
    try {
      const result = deps.saveConversations(serializeConversations(conversations));
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    } catch {
      // Persistence is best-effort: the chat stays usable in memory.
    }
  }

  /** Bump updatedAt and derive a title while the conversation is still untitled. */
  function syncConversationMeta(conversation) {
    conversation.updatedAt = Date.now();
    if (!conversation.title || conversation.title === DEFAULT_TITLE) {
      conversation.title = deriveTitle(conversation.messages, DEFAULT_TITLE);
    }
  }

  /** Create a Lucide placeholder icon for dynamically built controls. */
  function createIcon(name) {
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', name);
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  /** Build a role header (avatar icon + You/AI label) for a message bubble. */
  function buildRoleHeader(role) {
    const roleEl = document.createElement('div');
    roleEl.className = 'ai-chat-msg-role';
    const avatar = document.createElement('span');
    avatar.className = 'ai-chat-msg-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.appendChild(createIcon(role === 'user' ? 'user' : 'sparkles'));
    const label = document.createElement('span');
    label.className = 'ai-chat-msg-role-label';
    label.textContent = role === 'user' ? 'You' : 'AI';
    roleEl.appendChild(avatar);
    roleEl.appendChild(label);
    return roleEl;
  }

  /** Show the quick-start card only for a configured, empty conversation. */
  function updateWelcome() {
    if (!welcomeEl) return;
    const conversation = activeConversation();
    const show = Boolean(
      conversation &&
        conversation.messages.length === 0 &&
        !conversation.summary &&
        statusInfo.configured &&
        !busy
    );
    welcomeEl.hidden = !show;
    welcomeEl.classList.toggle('hidden', !show);
  }

  function isVisionSupported() {
    return statusInfo.provider !== 'local-gguf';
  }

  /** Update attach controls, the text-only hint and the send gate. */
  function updateAttachmentControls() {
    const textOnly = statusInfo.provider === 'local-gguf';
    visionHint.hidden = !textOnly;
    visionHint.classList.toggle('hidden', !textOnly);
    attachImageBtn.disabled = textOnly;
    const imageTitle = textOnly
      ? 'Local GGUF is text-only — switch provider for image attachments'
      : 'Attach image';
    attachImageBtn.title = imageTitle;
    attachImageBtn.setAttribute('aria-label', imageTitle);
    sendBtn.disabled =
      !statusInfo.configured ||
      busy ||
      (pendingAttachments.length > 0 && !isVisionSupported());
  }

  function folderBasename(folder) {
    const normalized = String(folder || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const parts = normalized.split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : normalized;
  }

  function renderFolderChip() {
    const conversation = activeConversation();
    const folder = conversation && typeof conversation.folder === 'string' ? conversation.folder : '';
    if (!folder) {
      folderChip.hidden = true;
      folderChip.classList.add('hidden');
      folderNameEl.textContent = '';
      folderChip.removeAttribute('title');
      return;
    }
    folderNameEl.textContent = folderBasename(folder);
    folderChip.title = folder;
    folderChip.hidden = false;
    folderChip.classList.remove('hidden');
  }

  /** Render the pending-attachment tray (thumbnails + remove buttons). */
  function renderPendingAttachments() {
    attachmentsEl.replaceChildren();
    if (!pendingAttachments.length) {
      attachmentsEl.hidden = true;
      attachmentsEl.classList.add('hidden');
      updateAttachmentControls();
      return;
    }
    attachmentsEl.hidden = false;
    attachmentsEl.classList.remove('hidden');
    attachmentsEl.setAttribute('aria-label', 'Attached images');
    for (const attachment of pendingAttachments) {
      const chip = document.createElement('figure');
      chip.className = 'ai-chat-pending-item';
      chip.dataset.attachmentId = attachment.id;
      const img = document.createElement('img');
      img.src = attachment.dataUrl;
      img.alt = attachment.name;
      img.className = 'ai-chat-pending-thumb';
      img.loading = 'lazy';
      const meta = document.createElement('figcaption');
      meta.className = 'ai-chat-pending-name';
      meta.textContent = attachment.name;
      meta.title = `${attachment.name} · ${formatAttachmentSize(attachment.size)}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ai-chat-pending-remove';
      remove.dataset.role = 'remove-attachment';
      remove.dataset.attachmentId = attachment.id;
      remove.title = `Remove ${attachment.name}`;
      remove.setAttribute('aria-label', `Remove ${attachment.name}`);
      remove.appendChild(createIcon('x'));
      chip.appendChild(img);
      chip.appendChild(meta);
      chip.appendChild(remove);
      attachmentsEl.appendChild(chip);
    }
    updateAttachmentControls();
  }

  /** Read a browser File as a data URL (overridable for tests/hosts). */
  function readFileAsDataUrl(file) {
    if (typeof deps.readFileAsDataUrl === 'function') {
      return Promise.resolve(deps.readFileAsDataUrl(file));
    }
    return new Promise((resolve, reject) => {
      if (typeof FileReader === 'undefined') {
        reject(new Error('FileReader unavailable'));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('File read failed'));
      reader.readAsDataURL(file);
    });
  }

  /** Optionally downscale/recompress large photos in the browser (canvas). */
  function optimizeImageDataUrl(dataUrl, mime) {
    if (mime === 'image/gif') return Promise.resolve(dataUrl);
    if (
      typeof window === 'undefined' ||
      typeof window.createImageBitmap !== 'function' ||
      typeof document === 'undefined' ||
      typeof Image === 'undefined'
    ) {
      return Promise.resolve(dataUrl);
    }
    return new Promise((resolve) => {
      const img = new Image();
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      img.onload = () => {
        try {
          const width = img.naturalWidth || img.width || 0;
          const height = img.naturalHeight || img.height || 0;
          if (!width || !height) {
            finish(dataUrl);
            return;
          }
          const scale = Math.min(1, 1600 / Math.max(width, height));
          const needsResize = scale < 1;
          const needsRecompress = dataUrl.length > 1.5 * 1024 * 1024;
          if (!needsResize && !needsRecompress) {
            finish(dataUrl);
            return;
          }
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(width * scale));
          canvas.height = Math.max(1, Math.round(height * scale));
          const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
          if (!ctx) {
            finish(dataUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          let optimized = '';
          try {
            optimized = canvas.toDataURL('image/webp', 0.85);
          } catch {
            optimized = '';
          }
          if (!/^data:image\/webp;base64,/.test(optimized || '')) {
            try {
              optimized = canvas.toDataURL('image/jpeg', 0.85);
            } catch {
              optimized = '';
            }
          }
          finish(optimized && optimized.length < dataUrl.length ? optimized : dataUrl);
        } catch {
          finish(dataUrl);
        }
      };
      img.onerror = () => finish(dataUrl);
      img.src = dataUrl;
    });
  }

  async function addAttachmentFromFile(file) {
    const check = validateImageFile(file);
    if (!check.ok) {
      setChatStatus(check.message, true);
      return null;
    }
    if (pendingAttachments.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
      setChatStatus(`Too many images (maximum ${MAX_ATTACHMENTS_PER_MESSAGE} per message).`, true);
      return null;
    }
    if (attachmentTotalBytes(pendingAttachments) + file.size > MAX_MESSAGE_ATTACHMENT_BYTES) {
      setChatStatus('Images in this message exceed the 12 MB total limit.', true);
      return null;
    }
    let dataUrl;
    try {
      dataUrl = await readFileAsDataUrl(file);
    } catch {
      setChatStatus('Could not read image file.', true);
      return null;
    }
    const optimized = await optimizeImageDataUrl(dataUrl, file.type);
    const attachment = createAttachment({ name: file.name, dataUrl: optimized });
    if (!attachment) {
      setChatStatus('Image attachment is invalid or too large (maximum 5 MB).', true);
      return null;
    }
    pendingAttachments.push(attachment);
    renderPendingAttachments();
    clearChatStatus();
    return attachment;
  }

  /** Add one or more image files to the composer tray. */
  async function addImageFiles(files) {
    if (!isVisionSupported()) {
      setChatStatus(
        'Local GGUF is text-only — switch provider for image attachments.',
        true
      );
      return [];
    }
    const list = Array.isArray(files) ? files : Array.from(files || []);
    const added = [];
    for (const file of list) {
      const attachment = await addAttachmentFromFile(file);
      if (attachment) added.push(attachment);
    }
    return added;
  }

  function clearPendingAttachments() {
    if (!pendingAttachments.length) return;
    pendingAttachments = [];
    renderPendingAttachments();
  }

  function renderBadge() {
    const { provider, model, configured } = statusInfo;
    badge.textContent = configured ? `${provider} · ${model}` : 'Not configured';
    badge.classList.toggle('ai-chat-badge-ok', Boolean(configured));
    badge.classList.toggle('ai-chat-badge-off', !configured);
    updateAttachmentControls();
    updateStopButton();
    updateWelcome();
  }

  /** Show/enable the Stop control only while a stream is active. */
  function updateStopButton() {
    const streaming = Boolean(activeStream && !activeStream.settled);
    stopBtn.hidden = !streaming;
    stopBtn.classList.toggle('hidden', !streaming);
    stopBtn.disabled =
      !streaming ||
      Boolean(activeStream && (activeStream.cancelRequested || activeStream.cancelledByNavigation));
  }

  /** Replace the cached provider status and repaint the badge/send gate. */
  function updateStatus(next) {
    statusInfo =
      next && typeof next === 'object' ? next : { provider: '', model: '', configured: false };
    renderBadge();
    renderMessages();
  }

  function renderConversationOptions() {
    const active = activeConversation();
    const listed = searchConversations(conversations, searchQuery);
    // Keep the active chat visible even when it does not match the filter.
    if (active && !listed.some((conversation) => conversation.id === active.id)) {
      listed.unshift(active);
    }

    conversationSelect.replaceChildren();
    const newOption = document.createElement('option');
    newOption.value = NEW_CHAT_OPTION;
    newOption.textContent = DEFAULT_TITLE;
    conversationSelect.appendChild(newOption);
    listed.forEach((conversation) => {
      const option = document.createElement('option');
      option.value = conversation.id;
      option.textContent = conversationLabel(conversation);
      conversationSelect.appendChild(option);
    });
    if (active) conversationSelect.value = active.id;
  }

  function createActionButton(action, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ws-btn ws-btn-sm ai-chat-msg-action';
    button.dataset.action = action;
    const iconName = action === 'copy' ? 'copy' : action === 'regenerate' ? 'refresh-cw' : 'pencil';
    button.appendChild(createIcon(iconName));
    const text = document.createElement('span');
    text.textContent = label;
    button.appendChild(text);
    return button;
  }

  /**
   * Append one chat message. Conversation messages carry their index and
   * action buttons; setup/error notices omit `index` and stay read-only.
   */
  function appendMessage(role, text, index, attachments) {
    const item = document.createElement('div');
    item.className = `ai-chat-msg ai-chat-msg-${role}`;
    const isConversationMessage = Number.isInteger(index);
    if (isConversationMessage) {
      item.dataset.role = 'message';
      item.dataset.index = String(index);
    }
    const roleEl = buildRoleHeader(role);
    const bodyEl = document.createElement('div');
    bodyEl.className = 'ai-chat-msg-body';
    bodyEl.textContent = text;
    item.appendChild(roleEl);
    item.appendChild(bodyEl);
    const images = normalizeAttachments(attachments);
    if (images.length) {
      const gallery = document.createElement('div');
      gallery.className = 'ai-chat-msg-attachments';
      gallery.setAttribute('role', 'group');
      gallery.setAttribute('aria-label', 'Attached images');
      for (const attachment of images) {
        const img = document.createElement('img');
        img.src = attachment.dataUrl;
        img.alt = attachment.name;
        img.title = `${attachment.name} · ${formatAttachmentSize(attachment.size)}`;
        img.loading = 'lazy';
        img.className = 'ai-chat-msg-image';
        gallery.appendChild(img);
      }
      item.appendChild(gallery);
    }
    if (isConversationMessage) {
      const actions = document.createElement('div');
      actions.className = 'ai-chat-msg-actions';
      if (role === 'assistant') {
        actions.appendChild(createActionButton('copy', 'Copy'));
        actions.appendChild(createActionButton('regenerate', 'Regenerate'));
      } else if (role === 'user') {
        actions.appendChild(createActionButton('edit', 'Edit'));
      }
      if (actions.childNodes.length) item.appendChild(actions);
    }
    messagesEl.appendChild(item);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function appendBusy(label = busyLabel) {
    const item = document.createElement('div');
    item.className = 'ai-chat-msg ai-chat-msg-assistant ai-chat-msg-busy';
    item.dataset.role = 'busy';
    item.setAttribute('aria-busy', 'true');
    item.textContent = label;
    messagesEl.appendChild(item);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return item;
  }

  function removeBusy() {
    if (busyEl && busyEl.parentNode) busyEl.remove();
    busyEl = null;
  }

  /** Remove the live streaming bubble from the message list. */
  function removeStreamBubble(stream) {
    if (!stream) return;
    const bubble = stream.bubble;
    if (bubble && bubble.item && bubble.item.parentNode) bubble.item.remove();
    stream.bubble = null;
  }

  /** Detach every stream listener registered for a request. */
  function cleanupStream(stream) {
    if (!stream) return;
    const offs = stream.offs || [];
    stream.offs = [];
    offs.forEach((off) => {
      try {
        if (typeof off === 'function') off();
      } catch {
        // Listener teardown is best-effort.
      }
    });
  }

  /**
   * Create (or reuse) the live assistant bubble for an in-flight stream.
   * Chunks update its body directly so the rest of the chat is not repainted.
   */
  function ensureStreamBubble(stream) {
    if (!stream || activeId !== stream.convId) return null;
    if (stream.bubble && stream.bubble.item && stream.bubble.item.isConnected) {
      return stream.bubble;
    }
    removeBusy();
    const item = document.createElement('div');
    item.className = 'ai-chat-msg ai-chat-msg-assistant ai-chat-msg-streaming';
    item.dataset.role = 'streaming';
    item.dataset.state = 'generating';
    item.setAttribute('aria-busy', 'true');
    const roleEl = buildRoleHeader('assistant');
    const bodyEl = document.createElement('div');
    bodyEl.className = 'ai-chat-msg-body';
    bodyEl.textContent = stream.content || GENERATING_PLACEHOLDER;
    item.appendChild(roleEl);
    item.appendChild(bodyEl);
    messagesEl.appendChild(item);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    stream.bubble = { item, bodyEl };
    return stream.bubble;
  }

  function streamAvailable() {
    return typeof deps.streamStart === 'function' && typeof deps.onStreamEvent === 'function';
  }

  /** Non-streaming completion path (also the fallback when streaming fails). */
  async function completeRequest(request) {
    try {
      const result = await deps.complete(request);
      if (result && result.error) {
        return { type: 'error', message: String(result.error) };
      }
      const content = result && typeof result.content === 'string' ? result.content : '';
      if (!content.trim()) {
        return { type: 'error', message: 'AI provider returned an empty response.' };
      }
      return { type: 'done', content };
    } catch (error) {
      return { type: 'error', message: (error && error.message) || 'request failed' };
    }
  }

  /**
   * Run one completion. Uses streaming when the host supplies stream deps,
   * transparently falling back to `deps.complete` when streaming is missing,
   * rejected, or reports `{ok:false, code:'unsupported'|'no_handler'}`.
   * Resolves with `{type:'done'|'aborted', content}`, `{type:'error', message,
   * content?}`, or `{type:'cancelled'}` — never rejects.
   */
  function runAIRequest({ convId, request }) {
    if (!streamAvailable()) return completeRequest(request);

    return new Promise((resolve) => {
      const requestId = makeRequestId();
      const stream = {
        requestId,
        convId,
        content: '',
        bubble: null,
        offs: [],
        settled: false,
        cancelRequested: false,
        cancelledByNavigation: false,
      };

      const settle = (outcome) => {
        if (stream.settled) return;
        stream.settled = true;
        cleanupStream(stream);
        removeStreamBubble(stream);
        if (activeStream === stream) activeStream = null;
        updateStopButton();
        resolve(outcome);
      };
      stream.settle = settle;
      stream.resolveRaw = resolve;

      const handleChunk = (payload) => {
        if (stream.cancelRequested || stream.cancelledByNavigation) return;
        const chunk =
          typeof payload.chunk === 'string' ? payload.chunk : String(payload.chunk ?? '');
        if (!chunk) return;
        stream.content += chunk;
        const bubble = ensureStreamBubble(stream);
        if (bubble) {
          bubble.bodyEl.textContent = stream.content || GENERATING_PLACEHOLDER;
          messagesEl.scrollTop = messagesEl.scrollHeight;
        }
      };

      const handleDone = (payload) => {
        if (stream.cancelRequested || stream.cancelledByNavigation) {
          settle({ type: 'aborted', content: stream.content });
          return;
        }
        let content = stream.content;
        if (!content && payload && typeof payload.content === 'string') {
          content = payload.content;
        }
        if (!content.trim()) {
          settle({ type: 'error', message: 'AI returned an empty response.' });
          return;
        }
        settle({ type: 'done', content });
      };

      const handleError = (payload) => {
        const code = payload && payload.code;
        if (stream.cancelRequested || stream.cancelledByNavigation || code === 'aborted') {
          settle({ type: 'aborted', content: stream.content });
          return;
        }
        const message = (payload && payload.message) || 'request failed';
        if (stream.content.trim()) {
          settle({ type: 'error', message, content: stream.content });
        } else {
          settle({ type: 'error', message });
        }
      };

      const wrap = (handler) => (first, second) => {
        if (stream.settled) return;
        const payload = second !== undefined ? second : first;
        if (!payload || payload.requestId !== requestId) return;
        handler(payload);
      };

      const fallback = () => {
        if (stream.settled) return;
        if (stream.cancelRequested || stream.cancelledByNavigation) {
          settle({ type: 'aborted', content: stream.content });
          return;
        }
        // Tear down stream listeners/placeholder, then complete non-streaming.
        stream.settled = true;
        cleanupStream(stream);
        removeStreamBubble(stream);
        if (activeStream === stream) activeStream = null;
        updateStopButton();
        if (activeId === convId && pendingConversationId === convId) {
          removeBusy();
          busyEl = appendBusy();
        }
        completeRequest(request).then((outcome) => resolve(outcome));
      };

      activeStream = stream;
      updateStopButton();

      let subscribed = true;
      try {
        const register = (channel, handler) => {
          const off = deps.onStreamEvent(channel, wrap(handler));
          if (typeof off === 'function') stream.offs.push(off);
        };
        register(STREAM_CHUNK_CHANNEL, handleChunk);
        register(STREAM_DONE_CHANNEL, handleDone);
        register(STREAM_ERROR_CHANNEL, handleError);
      } catch {
        subscribed = false;
      }
      if (!subscribed) {
        fallback();
        return;
      }

      ensureStreamBubble(stream);

      (async () => {
        let startResult;
        try {
          startResult = await deps.streamStart({ requestId, request });
        } catch {
          fallback();
          return;
        }
        if (stream.settled) return;
        if (startResult === null || startResult === undefined) {
          fallback();
          return;
        }
        if (startResult && startResult.ok === false) {
          if (STREAM_FALLBACK_CODES.has(startResult.code)) {
            fallback();
            return;
          }
          settle({ type: 'error', message: startResult.error || 'AI request failed.' });
        }
      })();
    });
  }

  /** Append an assistant reply to its conversation and render it if active. */
  function pushAssistantMessage(convId, content) {
    const target = conversations.find((entry) => entry.id === convId);
    if (!target) return null;
    target.messages.push({ role: 'assistant', content });
    target.updatedAt = Date.now();
    conversations = upsertConversation(conversations, target);
    persist();
    if (activeId === convId) {
      removeBusy();
      appendMessage('assistant', content, target.messages.length - 1);
    }
    renderConversationOptions();
    return target;
  }

  /** Turn a completion outcome into conversation/DOM state. */
  function applyOutcome(convId, outcome) {
    if (!outcome || outcome.type === 'cancelled') return;
    if (outcome.type === 'done') {
      const content = typeof outcome.content === 'string' ? outcome.content : '';
      if (content.trim()) {
        pushAssistantMessage(convId, content);
      } else if (activeId === convId) {
        removeBusy();
        appendMessage('assistant', 'Error: AI returned an empty response.');
      }
      return;
    }
    if (outcome.type === 'aborted') {
      if (activeId === convId) clearChatStatus();
      const content = typeof outcome.content === 'string' ? outcome.content : '';
      if (content.trim()) {
        pushAssistantMessage(convId, content);
      } else {
        if (activeId === convId) removeBusy();
        persist();
      }
      return;
    }
    if (outcome.type === 'error') {
      const partial = typeof outcome.content === 'string' ? outcome.content : '';
      if (partial.trim()) pushAssistantMessage(convId, partial);
      if (activeId === convId) {
        const message = `Error: ${outcome.message || 'request failed'}`;
        removeBusy();
        appendMessage('assistant', message);
        setChatStatus(message, true);
      }
    }
  }

  /** Cancel an active stream without creating a conversation message. */
  function cancelActiveStream() {
    const stream = activeStream;
    if (!stream || stream.settled) return false;
    stream.cancelledByNavigation = true;
    cleanupStream(stream);
    removeStreamBubble(stream);
    stream.settled = true;
    if (activeStream === stream) activeStream = null;
    updateStopButton();
    if (typeof deps.streamCancel === 'function') {
      try {
        const result = deps.streamCancel({ requestId: stream.requestId });
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch {
        // Cancellation is best-effort; late events are already ignored.
      }
    }
    if (typeof stream.resolveRaw === 'function') stream.resolveRaw({ type: 'cancelled' });
    return true;
  }

  /** Reset busy state immediately after cancelling a stream for navigation. */
  function resetBusyState() {
    activeRequestSeq = 0;
    busy = false;
    pendingConversationId = null;
    busyLabel = 'Thinking…';
    removeBusy();
    updateStopButton();
    renderBadge();
  }

  function cancelStreamOnNavigation() {
    if (activeStream && !activeStream.settled) {
      cancelActiveStream();
      resetBusyState();
    }
  }

  async function stopGenerating() {
    const stream = activeStream;
    if (!stream || stream.settled || stream.cancelRequested) return;
    stream.cancelRequested = true;
    setChatStatus('Cancelling…');
    updateStopButton();
    if (typeof deps.streamCancel !== 'function') {
      if (!stream.settled) stream.settle({ type: 'aborted', content: stream.content });
      return;
    }
    try {
      await deps.streamCancel({ requestId: stream.requestId });
    } catch {
      if (activeStream === stream && !stream.settled) {
        stream.settle({ type: 'aborted', content: stream.content });
      }
    }
  }

  function appendSummaryCard(summary) {
    const item = document.createElement('div');
    item.className = 'ai-chat-msg ai-chat-summary-card';
    item.dataset.role = 'summary';
    const header = document.createElement('div');
    header.className = 'ai-chat-msg-role ai-chat-summary-header';
    header.textContent = 'Compacted context summary';
    const bodyEl = document.createElement('div');
    bodyEl.className = 'ai-chat-msg-body';
    bodyEl.textContent = summary;
    const note = document.createElement('div');
    note.className = 'ai-chat-summary-note';
    note.textContent = 'Earlier messages were condensed with /compact. New messages use this summary as context.';
    item.appendChild(header);
    item.appendChild(bodyEl);
    item.appendChild(note);
    messagesEl.appendChild(item);
  }

  /** Repaint the active conversation; setup notices are display-only. */
  function renderMessages() {
    messagesEl.replaceChildren();
    busyEl = null;
    const conversation = activeConversation();
    if (!conversation) {
      updateWelcome();
      return;
    }
    if (conversation.summary) appendSummaryCard(conversation.summary);
    if (conversation.messages.length === 0) {
      if (!statusInfo.configured && !conversation.summary) {
        appendMessage('assistant', SETUP_NOTICE);
      }
    } else {
      conversation.messages.forEach((message, index) =>
        appendMessage(message.role, message.content, index, message.attachments)
      );
    }
    if (busy && pendingConversationId === conversation.id) {
      if (activeStream && activeStream.convId === conversation.id && !activeStream.settled) {
        activeStream.bubble = null;
        ensureStreamBubble(activeStream);
      } else {
        busyEl = appendBusy();
      }
    }
    updateWelcome();
  }

  function closeRenameRow() {
    renameRow.hidden = true;
    renameRow.classList.add('hidden');
  }

  function openRenameRow() {
    const conversation = activeConversation();
    if (!conversation) return;
    renameInput.value = conversation.title || DEFAULT_TITLE;
    renameRow.hidden = false;
    renameRow.classList.remove('hidden');
    renameInput.focus();
    if (typeof renameInput.select === 'function') renameInput.select();
  }

  function saveRename() {
    const conversation = activeConversation();
    if (!conversation) {
      closeRenameRow();
      return;
    }
    const title = renameInput.value.trim();
    if (!title) {
      closeRenameRow();
      return;
    }
    conversations = renameConversation(conversations, conversation.id, title);
    touchState();
    persist();
    closeRenameRow();
    renderConversationOptions();
  }

  function createNewChat() {
    const conversation = createConversation();
    cancelStreamOnNavigation();
    invalidateRegenerate();
    conversations = upsertConversation(conversations, conversation);
    activeId = conversation.id;
    closeRenameRow();
    clearContextStatus();
    clearChatStatus();
    clearPendingAttachments();
    touchState();
    persist();
    renderConversationOptions();
    renderMessages();
    renderFolderChip();
    inputEl.focus();
  }

  function deleteActiveChat() {
    if (!activeId) return;
    cancelStreamOnNavigation();
    invalidateRegenerate();
    conversations = deleteConversation(conversations, activeId);
    if (conversations.length === 0) {
      const fresh = createConversation();
      conversations = [fresh];
      activeId = fresh.id;
    } else {
      activeId = conversations[0].id;
    }
    closeRenameRow();
    clearContextStatus();
    clearChatStatus();
    clearPendingAttachments();
    touchState();
    persist();
    renderConversationOptions();
    renderMessages();
    renderFolderChip();
  }

  function switchConversation(id) {
    if (!id || id === activeId) {
      renderConversationOptions();
      return;
    }
    if (!conversations.some((conversation) => conversation.id === id)) {
      renderConversationOptions();
      return;
    }
    // Conversation objects are the single source of truth: the outgoing chat's
    // messages are already stored and persisted, so switching only repaints.
    cancelStreamOnNavigation();
    activeId = id;
    invalidateRegenerate();
    closeRenameRow();
    clearContextStatus();
    clearChatStatus();
    clearPendingAttachments();
    renderConversationOptions();
    renderMessages();
    renderFolderChip();
    inputEl.focus();
  }

  function isContextEnabled() {
    return Boolean(useContextCheckbox.checked) && typeof deps.getDocuments === 'function';
  }

  /** Build the optional document-context system prompt for a query. */
  async function readContextSettings() {
    if (typeof deps.getContextSettings !== 'function') return { ...DEFAULT_CONTEXT_SETTINGS };
    try {
      const raw = await deps.getContextSettings();
      const clamp = (value, fallback, min, max) => {
        const n = Number(value);
        if (!Number.isFinite(n)) return fallback;
        return Math.max(min, Math.min(max, Math.floor(n)));
      };
      return {
        maxChars: clamp(raw && raw.maxChars, DEFAULT_CONTEXT_SETTINGS.maxChars, 1000, 200000),
        maxChunks: clamp(raw && raw.maxChunks, DEFAULT_CONTEXT_SETTINGS.maxChunks, 1, 20),
        topK: clamp(raw && raw.topK, DEFAULT_CONTEXT_SETTINGS.topK, 1, 20),
      };
    } catch {
      return { ...DEFAULT_CONTEXT_SETTINGS };
    }
  }

  async function buildContextSystem(convId, query) {
    if (!isContextEnabled()) {
      clearContextInspector();
      return '';
    }
    clearContextInspector();
    try {
      const contextSettings = await readContextSettings();
      const conversation = activeConversation();
      const folder =
        conversation && typeof conversation.folder === 'string' ? conversation.folder.trim() : '';
      let contextResult = null;
      let ragHandled = false;

      // v5: folder/active documents go through the persistent hybrid index
      // (main process). The unsaved active editor buffer is passed as an
      // extra document so edits are searchable before the file is saved.
      if (typeof deps.ragQuery === 'function') {
        const active =
          typeof deps.getActiveDocument === 'function' ? deps.getActiveDocument() : null;
        const targetDir = folder || (active && typeof active.dir === 'string' ? active.dir : '');
        if (targetDir) {
          const extraDocuments =
            active && typeof active.text === 'string' && active.text.trim()
              ? [
                  {
                    path: active.path || 'current-document.md',
                    title: active.title || 'Current Document',
                    text: active.text,
                  },
                ]
              : [];
          try {
            const ragResult = await deps.ragQuery({
              query,
              dir: targetDir,
              topK: contextSettings.topK,
              engine: 'hybrid',
              extraDocuments,
            });
            if (ragResult && !ragResult.error && Array.isArray(ragResult.chunks)) {
              ragHandled = true;
              if (ragResult.chunks.length) {
                const blocks = ragResult.chunks
                  .filter((chunk) => chunk && typeof chunk.text === 'string' && chunk.text)
                  .map((chunk) => ({
                    path: chunk.path || chunk.filePath || '',
                    title: chunk.title || '',
                    startLine: Number.isFinite(chunk.startLine) ? chunk.startLine : 1,
                    heading: chunk.heading || '',
                    text: chunk.text,
                  }));
                const budget = truncateToBudget(blocks, contextSettings.maxChars);
                if (budget.text.trim()) {
                  contextResult = {
                    blocks: budget.blocks,
                    text: budget.text,
                    truncated: budget.truncated,
                  };
                }
              }
              if (!contextResult) {
                if (activeId === convId) setContextStatus('No relevant document context found.');
                return '';
              }
            }
          } catch {
            // Persistent index unavailable — fall through to the local builder.
          }
        }
      }

      if (!ragHandled) {
        const documents = folder ? await deps.getDocuments({ folder }) : await deps.getDocuments();
        const builder =
          typeof deps.buildContext === 'function' ? deps.buildContext : defaultBuildContext;
        contextResult =
          typeof deps.getContextSettings === 'function'
            ? builder(query, documents, {
                maxChars: contextSettings.maxChars,
                maxChunks: contextSettings.maxChunks,
              })
            : builder(query, documents);
        if (contextResult && typeof contextResult.then === 'function') {
          contextResult = await contextResult;
        }
      }
      const blocks =
        contextResult && Array.isArray(contextResult.blocks) ? contextResult.blocks : [];
      let contextText =
        contextResult && typeof contextResult.text === 'string' ? contextResult.text.trim() : '';
      if (!contextText && blocks.length) contextText = formatContextBlocks(blocks).trim();

      if (contextText) {
        const blockCount = blocks.length || 1;
        const docCount =
          new Set(
            blocks
              .map((block) => (block && typeof block.path === 'string' ? block.path : ''))
              .filter(Boolean)
          ).size || 1;
        const truncated = Boolean(contextResult && contextResult.truncated);
        const truncationNote = truncated
          ? '\n\n(Some document context was truncated to fit the context budget.)'
          : '';
        let consentInfo = null;
        if (typeof deps.confirmRemoteContext === 'function') {
          try {
            consentInfo = await deps.confirmRemoteContext({
              folder: folder || '',
              documentCount: docCount,
              blockCount,
              action: 'AI chat document context',
            });
          } catch {
            consentInfo = { approved: false, error: 'Could not verify remote context consent.' };
          }
          if (!consentInfo || consentInfo.approved !== true) {
            if (activeId === convId) {
              setContextStatus(
                consentInfo && consentInfo.localOnly
                  ? 'Context not sent: local-only mode blocks remote providers.'
                  : (consentInfo && consentInfo.error) || 'Context was not sent — cancelled.',
                true
              );
            }
            return '';
          }
        }
        if (activeId === convId) {
          renderContextInspector(blocks, {
            remote: consentInfo ? Boolean(consentInfo.isRemote) : null,
            provider: statusInfo.provider || '',
          });
          setContextStatus(
            `Used ${blockCount} context block(s) from ${docCount} document(s)` +
              (truncated ? ' (truncated)' : '')
          );
        }
        return (
          'Use the following document context when answering. ' +
          'Cite sources like [path:line] when relevant.\n\n' +
          `${contextText}${truncationNote}`
        );
      }
      if (activeId === convId) {
        clearContextInspector();
        setContextStatus('No relevant document context found.');
      }
    } catch (error) {
      if (activeId === convId) {
        clearContextInspector();
        setContextStatus(`Context unavailable: ${(error && error.message) || 'failed'}`, true);
      }
    }
    return '';
  }

  function summarySystemPrefix(conversation) {
    if (!conversation || typeof conversation.summary !== 'string' || !conversation.summary.trim()) {
      return '';
    }
    return (
      'Summary of earlier conversation (compacted with /compact):\n' +
      `${conversation.summary.trim()}\n\n`
    );
  }

  function buildCompactTranscript(conversation) {
    const parts = [];
    if (conversation.summary) {
      parts.push(`Existing compacted summary:\n${conversation.summary}`);
    }
    for (const message of conversation.messages || []) {
      const roleLabel = message.role === 'assistant' ? 'Assistant' : 'User';
      const attachmentNote =
        Array.isArray(message.attachments) && message.attachments.length
          ? ` [${message.attachments.length} image attachment(s) omitted]`
          : '';
      parts.push(`${roleLabel}: ${message.content || ''}${attachmentNote}`);
    }
    let transcript = parts.join('\n\n').trim();
    const MAX_TRANSCRIPT_CHARS = 14000;
    if (transcript.length > MAX_TRANSCRIPT_CHARS) {
      const omitted = transcript.length - MAX_TRANSCRIPT_CHARS;
      transcript =
        `(Earlier transcript truncated: ${omitted} characters omitted.)\n\n` +
        transcript.slice(-MAX_TRANSCRIPT_CHARS);
    }
    return transcript;
  }

  async function compactConversation(convId, instructions = '') {
    const conversation = activeConversation();
    if (!conversation || conversation.id !== convId) return;
    const messageCount = conversation.messages.length;
    if (!messageCount && !conversation.summary) {
      inputEl.value = '';
      setChatStatus('Nothing to compact yet — send a few messages first.', true);
      return;
    }
    const mySeq = ++requestSeq;
    activeRequestSeq = mySeq;
    busy = true;
    pendingConversationId = convId;
    busyLabel = 'Compacting…';
    inputEl.value = '';
    renderBadge();
    setChatStatus('Compacting conversation history…');
    try {
      const transcript = buildCompactTranscript(conversation);
      const extraInstruction =
        typeof instructions === 'string' && instructions.trim()
          ? `\nAdditional focus requested by the user: ${instructions.trim()}`
          : '';
      const system =
        'You compact an ongoing conversation into a concise handover summary for the next turn. ' +
        'Preserve the user goals, decisions, concrete facts, names, file paths, commands, code identifiers, ' +
        'constraints, open questions and next steps. Do not invent anything. Use short bullet points. ' +
        'Reply with the summary only, without preamble.' +
        extraInstruction;
      const result = await deps.complete({
        system,
        messages: [{ role: 'user', content: `Conversation to compact:\n\n${transcript}` }],
      });
      if (mySeq !== activeRequestSeq) return;
      if (result && result.error) {
        throw new Error(String(result.error));
      }
      const summary = result && typeof result.content === 'string' ? result.content.trim() : '';
      if (!summary) throw new Error('AI provider returned an empty summary.');
      conversation.summary = summary;
      if (conversation.messages.length > 0) {
        conversation.messages = [];
      }
      conversation.updatedAt = Date.now();
      conversations = upsertConversation(conversations, conversation);
      touchState();
      persist();
      renderConversationOptions();
      renderMessages();
      clearContextStatus();
      clearContextInspector();
      setChatStatus(
        `Compacted ${messageCount} message${messageCount === 1 ? '' : 's'} into a summary.` +
          (messageCount === 0 ? ' Summary refreshed.' : '')
      );
    } catch (error) {
      if (mySeq === activeRequestSeq && activeId === convId) {
        inputEl.value = instructions ? `/compact ${instructions}` : '/compact';
        setChatStatus(
          `Compact failed: ${(error && error.message) || 'request failed'}`,
          true
        );
      }
    } finally {
      if (mySeq === activeRequestSeq) {
        busy = false;
        pendingConversationId = null;
        busyLabel = 'Thinking…';
        removeBusy();
        renderBadge();
        updateAttachmentControls();
        inputEl.focus();
      }
    }
  }

  async function send() {
    const text = inputEl.value.trim();
    if ((!text && pendingAttachments.length === 0) || busy || !statusInfo.configured) return;
    if (pendingAttachments.length > 0 && !isVisionSupported()) {
      setChatStatus('Local GGUF is text-only — switch provider for image attachments.', true);
      return;
    }
    const conversation = activeConversation();
    if (!conversation) return;

    const compactMatch = /^\/compact(?:\s+([\s\S]*))?$/i.exec(text);
    if (compactMatch && pendingAttachments.length === 0) {
      await compactConversation(conversation.id, (compactMatch[1] || '').trim());
      return;
    }

    const convId = conversation.id;
    const mySeq = ++requestSeq;
    activeRequestSeq = mySeq;
    busy = true;
    pendingConversationId = convId;
    busyLabel = 'Thinking…';
    renderBadge();
    inputEl.value = '';
    const sentAttachments = pendingAttachments.slice();
    pendingAttachments = [];
    renderPendingAttachments();
    const userMessage = { role: 'user', content: text };
    if (sentAttachments.length) userMessage.attachments = sentAttachments;
    conversation.messages.push(userMessage);
    syncConversationMeta(conversation);
    conversations = upsertConversation(conversations, conversation);
    touchState();
    persist();
    renderConversationOptions();
    renderMessages();
    clearContextStatus();
    clearChatStatus();

    // Keep a rolling window of the last 12 turns and budget image attachments
    // so long chats don't grow request payloads unboundedly.
    const windowMessages = buildRequestMessages(conversation.messages);
    let systemPrompt = summarySystemPrefix(conversation);
    if (isContextEnabled()) {
      const contextPrompt = await buildContextSystem(convId, text);
      if (contextPrompt) systemPrompt += contextPrompt;
    }
    if (activeRequestSeq !== mySeq) return;

    try {
      const request = { messages: windowMessages };
      if (systemPrompt) request.system = systemPrompt;
      const outcome = await runAIRequest({ convId, request });
      if (activeRequestSeq !== mySeq) return;
      applyOutcome(convId, outcome);
    } catch (error) {
      if (activeRequestSeq === mySeq && activeId === convId) {
        removeBusy();
        appendMessage('assistant', `Error: ${(error && error.message) || 'request failed'}`);
      }
    } finally {
      if (activeRequestSeq === mySeq) {
        busy = false;
        pendingConversationId = null;
        busyLabel = 'Thinking…';
        removeBusy();
        renderBadge();
        inputEl.focus();
      }
    }
  }

  async function copyAssistantMessage(text) {
    const raw = typeof text === 'string' ? text : '';
    try {
      if (typeof deps.copyText === 'function') {
        await deps.copyText(raw);
      } else if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(raw);
      } else {
        setChatStatus('Copy unavailable.', true);
        return;
      }
      setChatStatus('Copied response.');
    } catch (error) {
      setChatStatus(`Copy failed: ${(error && error.message) || 'unknown error'}`, true);
    }
  }

  function editMessageAt(index) {
    if (busy) return;
    const conversation = activeConversation();
    const message = conversation && conversation.messages[index];
    if (!message || message.role !== 'user') return;
    inputEl.value = message.content;
    pendingAttachments = normalizeAttachments(message.attachments);
    renderPendingAttachments();
    conversation.messages = conversation.messages.slice(0, index);
    syncConversationMeta(conversation);
    conversations = upsertConversation(conversations, conversation);
    touchState();
    persist();
    renderConversationOptions();
    renderMessages();
    setChatStatus('Editing message — Send to resend.');
    inputEl.focus();
  }

  async function regenerateAt(index) {
    if (busy || !statusInfo.configured) return;
    const conversation = activeConversation();
    if (!conversation) return;
    const targetMessage = conversation.messages[index];
    if (!targetMessage || targetMessage.role !== 'assistant') return;

    // Locate the user prompt this reply answers.
    let userIndex = -1;
    for (let i = Math.min(index, conversation.messages.length - 1); i >= 0; i -= 1) {
      if (conversation.messages[i] && conversation.messages[i].role === 'user') {
        userIndex = i;
        break;
      }
    }
    if (userIndex === -1) return;
    const query = conversation.messages[userIndex].content;

    const convId = conversation.id;
    const token = ++regenerateToken;
    const mySeq = ++requestSeq;
    activeRequestSeq = mySeq;
    const history = conversation.messages.slice(0, index);
    const windowMessages = buildRequestMessages(history);

    conversation.messages = history;
    syncConversationMeta(conversation);
    conversations = upsertConversation(conversations, conversation);
    busy = true;
    pendingConversationId = convId;
    busyLabel = 'Regenerating…';
    touchState();
    persist();
    renderBadge();
    renderConversationOptions();
    renderMessages();
    clearContextStatus();
    clearChatStatus();

    try {
      let systemPrompt = summarySystemPrefix(conversation);
      if (isContextEnabled()) {
        const contextPrompt = await buildContextSystem(convId, query);
        if (token !== regenerateToken || activeRequestSeq !== mySeq) return;
        if (contextPrompt) systemPrompt += contextPrompt;
      }

      const request = { messages: windowMessages };
      if (systemPrompt) request.system = systemPrompt;
      const outcome = await runAIRequest({ convId, request });
      if (token !== regenerateToken || activeRequestSeq !== mySeq) return;
      applyOutcome(convId, outcome);
    } catch (error) {
      if (token !== regenerateToken || activeRequestSeq !== mySeq) return;
      if (activeId === convId) {
        removeBusy();
        appendMessage('assistant', `Error: ${(error && error.message) || 'request failed'}`);
      }
    } finally {
      if (activeRequestSeq === mySeq) {
        busy = false;
        pendingConversationId = null;
        busyLabel = 'Thinking…';
        removeBusy();
        renderBadge();
        inputEl.focus();
      }
    }
  }

  /** Attach a folder to the active conversation for context retrieval. */
  async function attachFolder() {
    if (typeof deps.pickFolder !== 'function') return;
    let picked;
    try {
      picked = await deps.pickFolder();
    } catch {
      setChatStatus('Could not open folder picker.', true);
      return;
    }
    const folder =
      typeof picked === 'string'
        ? picked.trim()
        : picked && typeof picked.path === 'string'
          ? picked.path.trim()
          : '';
    if (!folder) return;
    const conversation = activeConversation();
    if (!conversation) return;
    conversation.folder = folder;
    syncConversationMeta(conversation);
    conversations = upsertConversation(conversations, conversation);
    touchState();
    persist();
    renderConversationOptions();
    renderFolderChip();
    if (typeof deps.getDocuments === 'function') {
      useContextCheckbox.checked = true;
      clearContextStatus();
      setContextStatus('Folder attached — document context is on.');
    }
  }

  function detachFolder() {
    const conversation = activeConversation();
    if (!conversation || !conversation.folder) return;
    delete conversation.folder;
    touchState();
    persist();
    renderFolderChip();
    clearContextStatus();
  }

  // --- Wire events ----------------------------------------------------------
  sendBtn.addEventListener('click', send);
  attachFolderBtn.addEventListener('click', () => {
    attachFolder();
  });
  clearFolderBtn.addEventListener('click', () => {
    detachFolder();
  });
  attachImageBtn.addEventListener('click', () => {
    if (!isVisionSupported()) {
      setChatStatus('Local GGUF is text-only — switch provider for image attachments.', true);
      return;
    }
    if (typeof imageInput.click === 'function') imageInput.click();
  });
  imageInput.addEventListener('change', async () => {
    const files = imageInput.files ? Array.from(imageInput.files) : [];
    try {
      await addImageFiles(files);
    } finally {
      imageInput.value = '';
    }
  });
  attachmentsEl.addEventListener('click', (event) => {
    const button =
      event.target && event.target.closest
        ? event.target.closest('[data-role="remove-attachment"]')
        : null;
    if (!button) return;
    const id = button.dataset.attachmentId;
    pendingAttachments = pendingAttachments.filter((attachment) => attachment.id !== id);
    renderPendingAttachments();
  });
  inputEl.addEventListener('paste', (event) => {
    const items =
      event.clipboardData && event.clipboardData.items
        ? Array.from(event.clipboardData.items)
        : [];
    const files = [];
    for (const item of items) {
      if (
        item &&
        item.kind === 'file' &&
        typeof item.type === 'string' &&
        item.type.startsWith('image/')
      ) {
        const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
        if (file) files.push(file);
      }
    }
    if (files.length) {
      event.preventDefault();
      addImageFiles(files);
    }
  });
  inputEl.addEventListener('dragover', (event) => {
    const types =
      event.dataTransfer && event.dataTransfer.types
        ? Array.from(event.dataTransfer.types)
        : [];
    if (types.includes('Files')) event.preventDefault();
  });
  inputEl.addEventListener('drop', (event) => {
    const files =
      event.dataTransfer && event.dataTransfer.files
        ? Array.from(event.dataTransfer.files)
        : [];
    const images = files.filter(
      (file) => file && typeof file.type === 'string' && file.type.startsWith('image/')
    );
    if (images.length) {
      event.preventDefault();
      addImageFiles(images);
    }
  });
  stopBtn.addEventListener('click', () => {
    stopGenerating();
  });
  messagesEl.addEventListener('click', (event) => {
    const button =
      event.target && event.target.closest ? event.target.closest('[data-action]') : null;
    if (!button || !messagesEl.contains(button)) return;
    const item = button.closest('[data-role="message"]');
    if (!item) return;
    const index = Number(item.dataset.index);
    if (!Number.isInteger(index)) return;
    const conversation = activeConversation();
    if (!conversation) return;
    const message = conversation.messages[index];
    if (!message) return;
    const action = button.dataset.action;
    if (action === 'copy' && message.role === 'assistant') {
      copyAssistantMessage(message.content);
    } else if (action === 'regenerate' && message.role === 'assistant') {
      regenerateAt(index);
    } else if (action === 'edit' && message.role === 'user') {
      editMessageAt(index);
    }
  });
  inputEl.addEventListener('keydown', (event) => {
    // Respect IME composition (Enter commits the candidate, then sends next).
    const composing = Boolean(event.isComposing) || event.keyCode === 229;
    const isEnter = event.key === 'Enter' || event.key === 'NumpadEnter' || event.keyCode === 13;
    if (isEnter && !event.shiftKey && !composing) {
      event.preventDefault();
      void send();
    }
  });
  if (contextInspectorToggle) {
    contextInspectorToggle.addEventListener('click', () => {
      const expanded = contextInspectorToggle.getAttribute('aria-expanded') === 'true';
      contextInspectorToggle.setAttribute('aria-expanded', expanded ? 'false' : 'true');
      contextBlocksEl.hidden = expanded;
      contextBlocksEl.classList.toggle('hidden', expanded);
    });
  }
  useSelectionBtn.addEventListener('click', () => {
    const sel = deps.getSelection();
    if (sel) inputEl.value += (inputEl.value ? '\n\n' : '') + sel;
    inputEl.focus();
  });
  insertLastBtn.addEventListener('click', () => {
    const conversation = activeConversation();
    if (!conversation) return;
    const lastReply = [...conversation.messages]
      .reverse()
      .find((message) => message.role === 'assistant');
    if (lastReply && lastReply.content) deps.insertAtCursor(lastReply.content);
  });
  clearBtn.addEventListener('click', () => {
    const conversation = activeConversation();
    if (!conversation) return;
    cancelStreamOnNavigation();
    invalidateRegenerate();
    conversation.messages = [];
    delete conversation.summary;
    conversation.title = DEFAULT_TITLE;
    conversation.updatedAt = Date.now();
    conversations = upsertConversation(conversations, conversation);
    touchState();
    persist();
    closeRenameRow();
    clearContextStatus();
    clearContextInspector();
    clearChatStatus();
    clearPendingAttachments();
    renderConversationOptions();
    renderMessages();
  });
  settingsBtn.addEventListener('click', () => deps.onOpenSettings());

  conversationSelect.addEventListener('change', () => {
    const value = conversationSelect.value;
    if (value === NEW_CHAT_OPTION) {
      createNewChat();
      return;
    }
    switchConversation(value);
  });
  newChatBtn.addEventListener('click', createNewChat);
  renameChatBtn.addEventListener('click', openRenameRow);
  deleteChatBtn.addEventListener('click', deleteActiveChat);
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value || '';
    renderConversationOptions();
  });
  renameSaveBtn.addEventListener('click', saveRename);
  renameCancelBtn.addEventListener('click', closeRenameRow);
  renameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveRename();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeRenameRow();
    }
  });
  suggestionButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const prompt = button.dataset.prompt || button.textContent.trim();
      if (!prompt) return;
      const current = inputEl.value.trim();
      inputEl.value = current ? `${current} ${prompt}` : prompt;
      inputEl.focus();
    });
  });

  renderBadge();
  renderConversationOptions();
  renderMessages();
  renderFolderChip();
  renderPendingAttachments();

  if (typeof deps.loadConversations === 'function') {
    const startVersion = stateVersion;
    try {
      Promise.resolve(deps.loadConversations())
        .then((saved) => {
          if (stateVersion !== startVersion) return;
          const loaded = normalizeConversations(saved);
          if (!loaded.length) return;
          conversations = loaded;
          activeId = conversations[0].id;
          closeRenameRow();
          renderConversationOptions();
          renderMessages();
          renderFolderChip();
        })
        .catch(() => {
          // Keep the fresh in-memory conversation when loading fails.
        });
    } catch {
      // Keep the fresh in-memory conversation when loading throws synchronously.
    }
  }

  /** Tear down listeners and abort any in-flight stream. */
  function destroy() {
    const stream = activeStream;
    if (stream && !stream.settled) {
      stream.cancelledByNavigation = true;
      cleanupStream(stream);
      removeStreamBubble(stream);
      stream.settled = true;
      activeStream = null;
      if (typeof deps.streamCancel === 'function') {
        try {
          const result = deps.streamCancel({ requestId: stream.requestId });
          if (result && typeof result.catch === 'function') result.catch(() => {});
        } catch {
          // Teardown cancellation is best-effort.
        }
      }
      if (typeof stream.resolveRaw === 'function') stream.resolveRaw({ type: 'cancelled' });
    } else if (activeStream) {
      cleanupStream(activeStream);
      activeStream = null;
    }
    activeRequestSeq = 0;
    busy = false;
    pendingConversationId = null;
    removeBusy();
    updateStopButton();
    if (panel.parentNode) panel.remove();
  }

  return {
    updateStatus,
    renderBadge,
    destroy,
    addImageFiles,
    getPendingAttachments: () => pendingAttachments.slice(),
  };
}

module.exports = { renderChatPanel, NEW_CHAT_OPTION };

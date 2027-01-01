/**
 * PageWeaver Renderer Process
 * @version 4.5.0
 */

const { ipcRenderer, webUtils } = require('electron');
const { installDomTranslator } = require('./renderer/i18n-dom');
const ShortcutMap = require('./utils/shortcut-map');
const { AutosaveController } = require('./renderer/autosave-client');
const writingStats = require('./utils/writing-stats');
const { mountFootnotePreview } = require('./renderer/footnote-preview');
const {
  richExtensions,
  richImageRenderer,
  DOMPURIFY_CONFIG,
  installRichSanitizerHooks,
  COLOR_PALETTE,
  isValidHexColor,
} = require('./markdown/rich-extensions');
const {
  CALLOUT_TYPES,
  getTaskToggleEdit,
  buildMarkdownTable,
  buildCallout,
} = require('./markdown/rich-blocks');

// Renderer-side autosave controller. The TabManager calls into this when a
// tab becomes dirty so the current buffer is periodically persisted under
// <userData>/autosave/ — recoverable on next launch after a crash. A
// successful explicit save clears the entry (the buffer is now on disk at
// its real path); closing a tab without saving leaves it in place so the
// user can recover later.
const autosaveController = new AutosaveController();
const domTranslator = installDomTranslator({ locale: 'en' });

// Customisable shortcut state (v5 M2.5). Seeded from defaults until the main
// process returns persisted overrides; kept in sync via `shortcuts-changed`.
let shortcutSnapshot = { overrides: {}, shortcuts: {}, conflicts: [] };

function normalizeShortcutSnapshot(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const overrides =
    data.overrides && typeof data.overrides === 'object' && !Array.isArray(data.overrides)
      ? data.overrides
      : {};
  const shortcuts =
    data.shortcuts && typeof data.shortcuts === 'object' && !Array.isArray(data.shortcuts)
      ? data.shortcuts
      : ShortcutMap.resolveShortcuts(overrides);
  return {
    overrides,
    shortcuts,
    conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
  };
}

function resolvedShortcut(id) {
  const entry = shortcutSnapshot.shortcuts && shortcutSnapshot.shortcuts[id];
  if (entry && typeof entry.shortcut === 'string') return entry.shortcut;
  const def = ShortcutMap.DEFAULT_SHORTCUTS[id];
  return def ? def.shortcut : '';
}

// Opt-in diagnostics capture (v5 M7.5): only forwards errors when the user
// has explicitly enabled diagnostics in the Diagnostics dialog.
let diagnosticsEnabled = false;
function refreshDiagnosticsEnabled() {
  ipcRenderer
    .invoke('diagnostics:status')
    .then((status) => {
      diagnosticsEnabled = Boolean(status && status.enabled);
    })
    .catch(() => {});
}
ipcRenderer.on('diagnostics-changed', (_event, enabled) => {
  diagnosticsEnabled = enabled === true;
});
ipcRenderer.on('locale-changed', (_event, locale) => {
  try {
    const i18n = require('./i18n');
    i18n.setLocale(locale);
  } catch {
    // i18n module unavailable — keep current UI language
  }
  domTranslator.setLocale(locale);
  document.documentElement.lang = locale === 'hi' ? 'hi' : 'en';
});
refreshDiagnosticsEnabled();
ipcRenderer
  .invoke('preferences:get')
  .then((prefs) => {
    const locale = prefs && prefs.locale === 'hi' ? 'hi' : 'en';
    document.documentElement.lang = locale;
    try {
      require('./i18n').setLocale(locale);
    } catch {
      // keep default
    }
    domTranslator.setLocale(locale);
  })
  .catch(() => {});
window.addEventListener('error', (event) => {
  if (!diagnosticsEnabled) return;
  const filename =
    typeof event.filename === 'string' ? event.filename.split(/[\\/]/).pop() : '';
  ipcRenderer
    .invoke('diagnostics:capture', {
      message: event.message || 'Renderer error',
      stack: event.error && typeof event.error.stack === 'string' ? event.error.stack : '',
      context: { source: 'window.error', filename, lineno: event.lineno || 0 },
    })
    .catch(() => {});
});
window.addEventListener('unhandledrejection', (event) => {
  if (!diagnosticsEnabled) return;
  const reason = event && event.reason;
  const message =
    reason && typeof reason.message === 'string'
      ? reason.message
      : typeof reason === 'string'
        ? reason
        : 'Unhandled promise rejection';
  ipcRenderer
    .invoke('diagnostics:capture', {
      message,
      stack: reason && typeof reason.stack === 'string' ? reason.stack : '',
      context: { source: 'unhandledrejection' },
    })
    .catch(() => {});
});
const marked = require('marked');
const { markedHighlight } = require('marked-highlight');
const createDOMPurify = require('dompurify');
const DOMPurify = createDOMPurify(window);
installRichSanitizerHooks(DOMPurify);
const hljs = require('highlight.js');
const { createEditor } = require('./editor/codemirror-setup');
const { undo, redo } = require('@codemirror/commands');
const { EditorView } = require('@codemirror/view');
const { showMediaOperationsDialog } = require('./renderer/media-operations-dialog');
const { showPdfBatchDialog } = require('./renderer/pdf-batch-dialog');
const { showDocumentCompareDialog } = require('./renderer/document-compare-dialog');
const { showAiSlopDialog } = require('./renderer/ai-slop-dialog');
const { initExportPresets, refreshExportPresets } = require('./renderer/export-presets');
const { initBatchRecipes, refreshBatchRecipes } = require('./renderer/batch-recipes');
const { csvToMarkdownTable } = require('./utils/csv-to-markdown-table');
const { getFilePath } = require('./utils/file-path');
const SessionStore = require('./utils/session-store');
const { renderWikiLinksInHtml, resolveTargetPath } = require('./utils/wiki-links');

// ================================
// Snippet Tab-expansion registry
// ================================
// A lowercase-name → content map rebuilt whenever snippets change; queried
// synchronously by every editor's Tab keymap (see snippetTabKeymap).
const snippetExpansions = new Map();
async function refreshSnippetExpansions() {
  try {
    const snippets = await ipcRenderer.invoke('get-snippets');
    snippetExpansions.clear();
    for (const snippet of Array.isArray(snippets) ? snippets : []) {
      const body =
        typeof snippet?.content === 'string'
          ? snippet.content
          : typeof snippet?.code === 'string'
            ? snippet.code
            : null;
      if (snippet?.name && body !== null) {
        snippetExpansions.set(snippet.name.toLowerCase(), body);
      }
    }
  } catch {
    /* snippets unavailable — Tab keeps its default indent behavior */
  }
}
refreshSnippetExpansions();

// ================================
// Vim keybinding mode
// ================================
// Mirrors the monospace-setting flow: main menu checkbox → persisted setting
// → renderer applies setVimMode to every live editor. window.__vimModeEnabled
// seeds newly created editors with the right mode.
function applyVimMode(enabled) {
  window.__vimModeEnabled = enabled === true;
  const { setVimMode } = require('./editor/codemirror-setup');
  if (tabManager) {
    for (const tab of tabManager.tabs.values()) {
      if (tab.editorView) setVimMode(tab.editorView, window.__vimModeEnabled);
    }
  }
}

/**
 * Toggle body classes that drive the monospace font + ligatures CSS tokens.
 * Single source of truth for the live preview/editor font behaviour.
 * Also pushes the settings into the renderer-wide cache so PrintPreview can read them.
 * @param {{monospaceFont?: string, monospaceLigatures?: boolean} | null | undefined} settings
 */
function applyMonospaceClasses(settings) {
  const s = settings || {};
  // Cache for downstream consumers (PrintPreview, future settings UI, etc.)
  if (typeof window !== 'undefined') {
    window.__monospaceSettings = {
      monospaceFont: s.monospaceFont || 'jetbrains-mono',
      monospaceLigatures: s.monospaceLigatures === true,
    };
    if (window.__printPreview && typeof window.__printPreview.setMonospaceSettings === 'function') {
      window.__printPreview.setMonospaceSettings(window.__monospaceSettings);
    }
  }
  const body = document.body;
  if (!body) return;
  const isFira = s.monospaceFont === 'fira-code';
  body.classList.toggle('mono-fira', isFira);
  body.classList.toggle('mono-jetbrains', !isFira);
  const ligOn = s.monospaceLigatures === true;
  body.classList.toggle('mono-ligatures-on', ligOn);
  body.classList.toggle('mono-ligatures-off', !ligOn);
}

// Define a fallback window.electronAPI object for when contextIsolation is disabled
// and the preload script is not loaded in the main window context.
if (typeof window !== 'undefined' && !window.electronAPI) {
  window.electronAPI = {
    send: (channel, data) => {
      ipcRenderer.send(channel, data);
    },
    invoke: async (channel, data) => {
      return await ipcRenderer.invoke(channel, data);
    },
    on: (channel, callback) => {
      const subscription = (event, ...args) => callback(...args);
      ipcRenderer.on(channel, subscription);
      return () => {
        ipcRenderer.removeListener(channel, subscription);
      };
    },
    once: (channel, callback) => {
      ipcRenderer.once(channel, (event, ...args) => callback(...args));
    },
    removeAllListeners: (channel) => {
      ipcRenderer.removeAllListeners(channel);
    },
    getAppVersion: () => ipcRenderer.invoke('get-app-version'),
    // File.path was removed in Electron 32 — resolve picker paths via webUtils.
    getFilePath: (file) => {
      if (webUtils && typeof webUtils.getPathForFile === 'function') {
        return webUtils.getPathForFile(file);
      }
      return file && file.path;
    },
    file: {
      read: (filePath) => ipcRenderer.invoke('read-file', filePath),
      write: (filePath, content) =>
        ipcRenderer.invoke('write-file', {
          path: filePath,
          content,
        }),
      delete: (filePath) => ipcRenderer.invoke('delete-file', filePath),
      ensureDir: (dirPath) => ipcRenderer.invoke('ensure-directory', dirPath),
      exists: (filePath) => ipcRenderer.invoke('path-exists', filePath),
      isDirectory: (filePath) => ipcRenderer.invoke('is-directory', filePath),
      copy: (source, destination) =>
        ipcRenderer.invoke('copy-path', {
          source,
          destination,
        }),
      move: (source, destination) =>
        ipcRenderer.invoke('move-path', {
          source,
          destination,
        }),
    },
    quickSwitcher: {
      listFiles: (dir, options) =>
        ipcRenderer.invoke('quick-switcher:list-files', { dir, options }),
      getRecentFiles: () => ipcRenderer.invoke('recent-files:get'),
    },
    aiAssist: {
      start: (requestId, request) =>
        ipcRenderer.send('ai-assist-stream:start', { requestId, request }),
      cancel: (requestId) => ipcRenderer.send('ai-assist-stream:cancel', { requestId }),
      onChunk: (cb) => {
        const subscription = (_event, payload) => cb(payload);
        ipcRenderer.on('ai-assist-stream:chunk', subscription);
        return () => ipcRenderer.removeListener('ai-assist-stream:chunk', subscription);
      },
      onDone: (cb) => {
        const subscription = (_event, payload) => cb(payload);
        ipcRenderer.on('ai-assist-stream:done', subscription);
        return () => ipcRenderer.removeListener('ai-assist-stream:done', subscription);
      },
      onError: (cb) => {
        const subscription = (_event, payload) => cb(payload);
        ipcRenderer.on('ai-assist-stream:error', subscription);
        return () => ipcRenderer.removeListener('ai-assist-stream:error', subscription);
      },
    },
    aiAssistant: {
      confirmInfo: () => ipcRenderer.invoke('ai-assistant:confirm-info'),
      status: () => ipcRenderer.invoke('ai-assistant:status'),
      complete: (request) => ipcRenderer.invoke('ai-assistant:complete', request),
    },
  };
}

// Flowchart editing lives in the standalone maxGraph window
// (src/flowchart-generator.html + src/flowchart-editor/), which uses
// window.electronAPI.flowchart.* from src/preload.js.

// Use window.ModalManager if already set by script tag, otherwise require it.
// This prevents "Identifier 'ModalManager' has already been declared" when
// both the script tag in index.html and CommonJS require() declare it.
let _ModalManager;
if (typeof window !== 'undefined' && window.ModalManager) {
  _ModalManager = window.ModalManager;
} else {
  const result = require('./utils/ModalManager');
  _ModalManager = result.ModalManager || result;
}
// Lazy-loaded modules — defer heavy imports until first use
let _SidebarManager,
  _renderTemplatesPanel,
  _renderExplorerPanel,
  _renderGitPanel,
  _renderSnippetsPanel;
let _ReplPanel, _CommandPalette, _PrintPreview, _createWelcomeContent;
let _createQuickSwitcherOverlay;
function getSidebarManager() {
  if (!_SidebarManager) _SidebarManager = require('./sidebar/sidebar-manager').SidebarManager;
  return _SidebarManager;
}
function getRenderTemplatesPanel() {
  if (!_renderTemplatesPanel)
    _renderTemplatesPanel = require('./sidebar/templates-panel').renderTemplatesPanel;
  return _renderTemplatesPanel;
}
function getRenderExplorerPanel() {
  if (!_renderExplorerPanel)
    _renderExplorerPanel = require('./sidebar/explorer-panel').renderExplorerPanel;
  return _renderExplorerPanel;
}
function getRenderGitPanel() {
  if (!_renderGitPanel) _renderGitPanel = require('./sidebar/git-panel').renderGitPanel;
  return _renderGitPanel;
}
function getRenderSnippetsPanel() {
  if (!_renderSnippetsPanel)
    _renderSnippetsPanel = require('./sidebar/snippets-panel').renderSnippetsPanel;
  return _renderSnippetsPanel;
}
let _renderOutlinePanel;
function getRenderOutlinePanel() {
  if (!_renderOutlinePanel)
    _renderOutlinePanel = require('./sidebar/outline-panel').renderOutlinePanel;
  return _renderOutlinePanel;
}
function getReplPanel() {
  if (!_ReplPanel) _ReplPanel = require('./repl/repl-panel').ReplPanel;
  return _ReplPanel;
}
function getCommandPalette() {
  if (!_CommandPalette) _CommandPalette = require('./command-palette').CommandPalette;
  return _CommandPalette;
}
function getCreateQuickSwitcherOverlay() {
  if (!_createQuickSwitcherOverlay)
    _createQuickSwitcherOverlay =
      require('./quick-switcher/quick-switcher-overlay').createQuickSwitcherOverlay;
  return _createQuickSwitcherOverlay;
}
let _createInlineAiController;
function getCreateInlineAiController() {
  if (!_createInlineAiController)
    _createInlineAiController = require('./renderer/inline-ai-controller').createInlineAiController;
  return _createInlineAiController;
}
let _deriveWorkspaceDir;
function getDeriveWorkspaceDir() {
  if (!_deriveWorkspaceDir)
    _deriveWorkspaceDir = require('./quick-switcher/workspace-dir-resolver').deriveWorkspaceDir;
  return _deriveWorkspaceDir;
}
function getPrintPreview() {
  if (!_PrintPreview) _PrintPreview = require('./print-preview').PrintPreview;
  return _PrintPreview;
}
function getCreateWelcomeContent() {
  if (!_createWelcomeContent) _createWelcomeContent = require('./welcome').createWelcomeContent;
  return _createWelcomeContent;
}
let _ZenMode;
function getZenMode() {
  if (!_ZenMode) _ZenMode = require('./zen-mode').ZenMode;
  return _ZenMode;
}
let _showAnalyticsModal;
function getShowAnalyticsModal() {
  if (!_showAnalyticsModal)
    _showAnalyticsModal = require('./analytics/analytics-panel').showAnalyticsModal;
  return _showAnalyticsModal;
}
function ensureToastContainer() {
  let container = document.getElementById('app-toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'app-toast-container';
    container.className = 'app-toast-container';
    document.body.appendChild(container);
  }
  return container;
}
function notifyUser(message, type = 'info', options = {}) {
  if (!message) return;
  const { duration = 3500 } = options;
  const container = ensureToastContainer();
  const toast = document.createElement('div');
  toast.className = `app-toast app-toast-${type}`;
  toast.setAttribute('role', type === 'warning' ? 'alert' : 'status');
  toast.textContent = message;
  container.appendChild(toast);
  requestAnimationFrame(() => {
    toast.classList.add('visible');
  });
  const dismiss = () => {
    toast.classList.remove('visible');
    setTimeout(() => toast.remove(), 180);
  };
  if (duration > 0) {
    setTimeout(dismiss, duration);
  }
  toast.addEventListener('click', dismiss);
  return toast;
}

// Configure marked with highlight extension
marked.use(
  markedHighlight({
    highlight: function (code, lang) {
      if (lang && hljs.getLanguage(lang)) {
        try {
          return hljs.highlight(code, {
            language: lang,
          }).value;
        } catch (err) {
          console.warn('Syntax highlighting failed for language:', lang, err.message);
        }
      }
      return hljs.highlightAuto(code).value;
    },
  })
);
marked.use({
  breaks: true,
  gfm: true,
});

// Footnotes support
const markedFootnote = require('marked-footnote');
marked.use(markedFootnote());

// Rich text inline syntax: ==highlight==, [text]{.red|color=#hex}, ~sub~, ^sup^, ++underline++,
// and image width/caption attributes. The renderer hook adds lazy loading and
// safe src handling to every preview image (plain markdown images included).
marked.use({ extensions: richExtensions, renderer: richImageRenderer });

// Admonitions support (:::note, :::warning, :::tip, :::danger, :::info)
marked.use({
  extensions: [
    {
      name: 'admonition',
      level: 'block',
      start(src) {
        return src.match(/^:::(note|warning|tip|danger|info)/m)?.index;
      },
      tokenizer(src) {
        const match = src.match(/^:::(note|warning|tip|danger|info)\s*\n([\s\S]*?)^:::\s*$/m);
        if (match && match.index === 0) {
          const admonitionType = match[1];
          const text = match[2].trim();
          const tokens = [];
          this.lexer.blockTokens(text, tokens);
          return {
            type: 'admonition',
            raw: match[0],
            admonitionType,
            text,
            tokens,
          };
        }
      },
      renderer(token) {
        const icons = {
          note: '\u2139',
          warning: '\u26A0',
          tip: '\uD83D\uDCA1',
          danger: '\uD83D\uDD34',
          info: '\u2139',
        };
        const icon = icons[token.admonitionType] || '\u2139';
        const inner = this.parser.parse(token.tokens || []);
        return `<div class="admonition admonition-${token.admonitionType}">
                <div class="admonition-title">${icon} ${token.admonitionType.charAt(0).toUpperCase() + token.admonitionType.slice(1)}</div>
                <div class="admonition-content">${inner}</div>
            </div>`;
      },
    },
  ],
});

// Session-scoped set of languages the user has approved for REPL execution
// (populated by the confirm dialog on first Run click per language).
const replExecutionConfirmed = new Set();

// ================================
// PlantUML rendering (local-first, remote opt-in)
// ================================
// A local `plantuml` CLI (if installed) renders via the main process, so
// diagram text never leaves the machine. Remote plantuml.com rendering is
// opt-in (Tools → Allow Remote PlantUML Rendering) and proxied through the
// main process so the renderer CSP stays closed. The availability probe is
// cached per session so each preview render costs at most one invoke.
let plantumlLocalAvailability = undefined; // undefined = not probed yet
let plantumlRemoteEnabled = false; // opt-in via Tools → Allow Remote PlantUML

/**
 * Replace PlantUML code blocks with rendered diagrams.
 * @param {NodeList} blocks `pre code.language-plantuml` elements
 */
async function renderPlantUmlBlocks(blocks) {
  if (plantumlLocalAvailability === undefined) {
    try {
      plantumlLocalAvailability = (await ipcRenderer.invoke('plantuml:available')) === true;
    } catch {
      plantumlLocalAvailability = false;
    }
  }

  for (const block of blocks) {
    const code = block.textContent;
    const pre = block.parentElement;

    if (plantumlLocalAvailability) {
      try {
        const result = await ipcRenderer.invoke('plantuml:render', { text: code });
        if (result?.dataUrl) {
          replacePreWithImage(pre, result.dataUrl);
          continue;
        }
      } catch {
        // fall through to remote (if enabled) or code-block notice
      }
    }

    if (plantumlRemoteEnabled) {
      try {
        const result = await ipcRenderer.invoke('plantuml:render-remote', { text: code });
        if (result?.dataUrl) {
          replacePreWithImage(pre, result.dataUrl);
          continue;
        }
      } catch {
        // fall through to the unavailable notice
      }
    }

    const note = document.createElement('div');
    note.className = 'plantuml-disabled-note';
    note.textContent = plantumlLocalAvailability
      ? 'PlantUML diagram could not be rendered. Check the diagram syntax or local PlantUML installation.'
      : 'PlantUML diagram not rendered: install local PlantUML, or enable Tools → Allow Remote PlantUML Rendering (sends diagram source to plantuml.com).';
    if (pre.parentElement) pre.parentElement.insertBefore(note, pre);
  }
}

/** Swap a <pre> for a rendered <img>, keeping a fallback on error. */
function replacePreWithImage(pre, dataUrl) {
  const img = document.createElement('img');
  img.src = dataUrl;
  img.alt = 'PlantUML diagram';
  img.style.maxWidth = '100%';
  img.onerror = () => {
    img.replaceWith(pre);
  };
  if (pre.parentElement) pre.parentElement.replaceChild(img, pre);
}

// ================================
// Synchronised editor ⇄ preview scrolling
// ================================
// Enabled by default (View → Sync Preview Scroll). Uses proportional scroll
// position with a short lock so the mirrored update from the other pane does
// not bounce back and forth.
let syncPreviewScrollEnabled = true;
let writingGoal = 0;

async function openWritingGoalDialog() {
  const { showPromptDialog } = require('./renderer/prompt-dialog');
  const answer = await showPromptDialog({
    title: 'Writing Goal',
    label: 'Target word count (0 to clear)',
    defaultValue: writingGoal > 0 ? String(writingGoal) : '',
    placeholder: 'e.g. 500',
    confirmLabel: 'Set goal',
  });
  if (answer === null) return;
  const value = Math.max(0, Math.floor(Number(answer.trim()) || 0));
  try {
    writingGoal = Number(await ipcRenderer.invoke('set-writing-goal', value)) || 0;
  } catch {
    writingGoal = value;
  }
  if (tabManager) tabManager.updateWordCount();
  notifyUser(
    writingGoal > 0
      ? `Writing goal set to ${writingGoal.toLocaleString('en-IN')} words.`
      : 'Writing goal cleared.',
    'success'
  );
}

function attachScrollSync(tab) {
  if (!tab || !tab.editorView || tab._scrollSyncAttached) return;
  const scroller = tab.editorView.scrollDOM;
  const previewPane = document.getElementById(`preview-pane-${tab.id}`);
  if (!scroller || !previewPane) return;
  let lockSource = null;
  let lockTimer = null;
  const makeHandler = (source, target) => () => {
    if (!syncPreviewScrollEnabled) return;
    if (lockSource && lockSource !== source) return;
    lockSource = source;
    if (lockTimer) clearTimeout(lockTimer);
    lockTimer = setTimeout(() => {
      lockSource = null;
      lockTimer = null;
    }, 60);
    const maxSource = source.scrollHeight - source.clientHeight;
    const maxTarget = target.scrollHeight - target.clientHeight;
    if (maxSource <= 0 || maxTarget <= 0) return;
    const ratio = Math.min(1, Math.max(0, source.scrollTop / maxSource));
    target.scrollTop = ratio * maxTarget;
  };
  const onEditorScroll = makeHandler(scroller, previewPane);
  const onPreviewScroll = makeHandler(previewPane, scroller);
  scroller.addEventListener('scroll', onEditorScroll, { passive: true });
  previewPane.addEventListener('scroll', onPreviewScroll, { passive: true });
  tab._scrollSyncAttached = true;
  tab._scrollSyncCleanup = () => {
    scroller.removeEventListener('scroll', onEditorScroll);
    previewPane.removeEventListener('scroll', onPreviewScroll);
    if (lockTimer) clearTimeout(lockTimer);
    tab._scrollSyncAttached = false;
    tab._scrollSyncCleanup = null;
  };
}

// Scopes user custom CSS by prefixing all selectors to protect application UI
function scopeCSS(cssText, scopeSelector) {
  if (!cssText) return '';
  return cssText.replace(/([^\r\n,{}]+)(,(?=[^}]*{)|(?=[^{]*{))/g, (match, selector, separator) => {
    const trimmed = selector.trim();
    if (
      !trimmed ||
      trimmed.startsWith('@') ||
      trimmed.startsWith(':root') ||
      trimmed.startsWith('from') ||
      trimmed.startsWith('to') ||
      /^\d+%$/.test(trimmed)
    ) {
      return match;
    }
    return scopeSelector + ' ' + trimmed + (separator || '');
  });
}

// Module-level reference set by DOMContentLoaded after sidebar registration
let outlinePanelContainer = null;

// Curated emoji set for the toolbar emoji picker (~100 common symbols).
const RICH_EMOJI = [
  '😀',
  '😃',
  '😄',
  '😁',
  '😆',
  '😅',
  '😂',
  '🤣',
  '😊',
  '😇',
  '🙂',
  '😉',
  '😍',
  '🥰',
  '😘',
  '😋',
  '😎',
  '🤩',
  '🥳',
  '😏',
  '😌',
  '😔',
  '😢',
  '😭',
  '😤',
  '😡',
  '🤔',
  '🤷',
  '🤦',
  '🤯',
  '👍',
  '👎',
  '👌',
  '✌️',
  '🤞',
  '🤟',
  '🤘',
  '👏',
  '🙌',
  '🙏',
  '💪',
  '👋',
  '🖐️',
  '✋',
  '👊',
  '🤝',
  '📌',
  '📎',
  '📝',
  '📖',
  '📚',
  '📅',
  '📆',
  '✅',
  '❌',
  '⚠️',
  '❗',
  '❓',
  '💡',
  '🔥',
  '⭐',
  '✨',
  '🎉',
  '🎯',
  '🚀',
  '💻',
  '🖥️',
  '📱',
  '🔧',
  '🔨',
  '⚙️',
  '📊',
  '📈',
  '📉',
  '💰',
  '📧',
  '📁',
  '📂',
  '🔒',
  '🔑',
  '🔍',
  '⏰',
  '⌛',
  '🧠',
  '❤️',
  '💯',
  '➡️',
  '⬅️',
  '⬆️',
  '⬇️',
  '✔️',
  '✖️',
  '➕',
  '➖',
  '➗',
  '🟢',
  '🟡',
  '🔴',
  '🔵',
  '⚪',
  '⚫',
  '🟠',
  '🟣',
  '💬',
];

// Enable GFM task list checkboxes in a rendered preview so clicks can toggle
// the matching source line. The stored sanitized HTML is left untouched.
function enableTaskListCheckboxes(root) {
  if (!root) return;
  root.querySelectorAll('li input[type="checkbox"]').forEach((box) => {
    box.disabled = false;
  });
}

const { tabAccentForId } = require('./utils/tab-accent');

// Tab Management
class TabManager {
  constructor() {
    this.tabs = new Map();
    this.activeTabId = 1;
    this.nextTabId = 2;
    this.isPreviewVisible = true;
    this.showLineNumbers = false;
    this.autoSaveInterval = null;
    this.autoSaveDelay = 30000; // 30 seconds
    this.recentFiles = JSON.parse(localStorage.getItem('recentFiles') || '[]');
    this.previewDebounceTimers = new Map(); // Debounce timers per tab
    this.previewDebounceDelay = 300; // 300ms debounce
    this.previewCache = new Map(); // Performance optimization render cache

    // Initialize first tab
    this.tabs.set(1, {
      id: 1,
      title: 'Untitled',
      content: '',
      filePath: null,
      isDirty: false,
      editorView: null,
      findMatches: [],
      currentMatchIndex: -1,
      type: 'markdown',
      pinned: false,
      // 'markdown' or 'pdf'
      // PDF-specific state
      pdfDoc: null,
      pdfCurrentPage: 1,
      pdfZoomLevel: 1.0,
      pdfRotation: 0,
    });
    this.setupEventListeners();
    this.updateUI();
  }
  setupEventListeners() {
    // Tab bar events
    document.getElementById('new-tab-btn').addEventListener('click', () => this.createNewTab());
    document.getElementById('tab-bar').addEventListener('click', (e) => {
      if (e.target.classList.contains('tab-close')) {
        e.stopPropagation();
        const tabId = parseInt(e.target.closest('.tab').dataset.tabId);
        this.closeTab(tabId);
      } else if (e.target.closest('.tab')) {
        const tabId = parseInt(e.target.closest('.tab').dataset.tabId);
        this.switchToTab(tabId);
      }
    });
    // Tab context menu (pin / close others) and drag-to-reorder (v5 M2.6).
    document.getElementById('tab-bar').addEventListener('contextmenu', (e) => {
      const tabEl = e.target.closest?.('.tab');
      if (!tabEl) return;
      e.preventDefault();
      this.openTabContextMenu(parseInt(tabEl.dataset.tabId), e.clientX, e.clientY);
    });
    let draggedTabId = null;
    const tabBar = document.getElementById('tab-bar');
    tabBar.addEventListener('dragstart', (e) => {
      const tabEl = e.target.closest?.('.tab');
      if (!tabEl) return;
      draggedTabId = parseInt(tabEl.dataset.tabId);
      tabEl.classList.add('tab--dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try {
          e.dataTransfer.setData('text/plain', String(draggedTabId));
        } catch {
          // Some environments disallow setData; the closure id still works.
        }
      }
    });
    tabBar.addEventListener('dragend', () => {
      draggedTabId = null;
      tabBar.querySelectorAll('.tab--dragging, .tab--drop-before, .tab--drop-after').forEach((el) => {
        el.classList.remove('tab--dragging', 'tab--drop-before', 'tab--drop-after');
      });
    });
    tabBar.addEventListener('dragover', (e) => {
      if (draggedTabId === null) return;
      const tabEl = e.target.closest?.('.tab');
      if (!tabEl) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      const rect = tabEl.getBoundingClientRect();
      const after = e.clientX > rect.left + rect.width / 2;
      tabBar.querySelectorAll('.tab--drop-before, .tab--drop-after').forEach((el) => {
        el.classList.remove('tab--drop-before', 'tab--drop-after');
      });
      tabEl.classList.add(after ? 'tab--drop-after' : 'tab--drop-before');
    });
    tabBar.addEventListener('drop', (e) => {
      if (draggedTabId === null) return;
      const tabEl = e.target.closest?.('.tab');
      if (!tabEl) return;
      e.preventDefault();
      const targetId = parseInt(tabEl.dataset.tabId);
      const rect = tabEl.getBoundingClientRect();
      const after = e.clientX > rect.left + rect.width / 2;
      this.reorderTab(draggedTabId, targetId, after);
      draggedTabId = null;
    });

    // Editor events for active tab
    this.setupEditorEvents();

    // Toolbar events
    this.setupToolbarEvents();

    // Find dialog events
    this.setupFindEvents();

    // Keyboard shortcuts — new-tab / close-tab are dispatched by the global
    // customisable-shortcut handler in the DOMContentLoaded setup below.
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.key === 'Tab' && this.tabs.size > 1) {
          e.preventDefault();
          this.switchToNextTab();
        }
      }
    });
  }
  createNewTab(type = 'markdown') {
    const newTabId = this.nextTabId++;
    const tab = {
      id: newTabId,
      title: type === 'pdf' ? 'PDF Document' : 'Untitled',
      content: '',
      filePath: null,
      isDirty: false,
      editorView: null,
      findMatches: [],
      currentMatchIndex: -1,
      type: type,
      pinned: false,
      // 'markdown' or 'pdf'
      // PDF-specific state
      pdfDoc: null,
      pdfCurrentPage: 1,
      pdfZoomLevel: 1.0,
      pdfRotation: 0,
    };
    this.tabs.set(newTabId, tab);
    this.createTabElements(tab);
    this.switchToTab(newTabId);
    this.startAutoSave();

    // Register with the crash-recovery autosave controller so unsaved
    // edits are persisted to <userData>/autosave/ as the user types.
    // The controller pulls docPath/content via the closures so it always
    // sees the latest values.
    autosaveController.registerTab(
      tab.id,
      () => tab.filePath || `untitled-tab-${tab.id}`,
      () => tab.content
    );

    this.updateTabBar();
  }
  createPdfTab(filePath) {
    const newTabId = this.nextTabId++;
    const fileName = require('path').basename(filePath);
    const tab = {
      id: newTabId,
      title: fileName,
      content: '',
      filePath: filePath,
      isDirty: false,
      editorView: null,
      findMatches: [],
      currentMatchIndex: -1,
      type: 'pdf',
      pinned: false,
      // PDF-specific state
      pdfDoc: null,
      pdfCurrentPage: 1,
      pdfZoomLevel: 1.0,
      pdfRotation: 0,
    };
    this.tabs.set(newTabId, tab);
    this.createPdfTabElements(tab);
    this.switchToTab(newTabId);
    this.loadPdfInTab(tab.id, filePath);
    this.updateTabBar();
    return tab.id;
  }
  createPdfTabElements(tab) {
    // Create PDF tab content container
    const tabContent = document.createElement('div');
    tabContent.className = 'tab-content';
    tabContent.id = `tab-content-${tab.id}`;
    tabContent.dataset.tabId = tab.id;
    tabContent.dataset.tabType = 'pdf';
    tabContent.innerHTML = `
            <div class="pdf-tab-container" id="pdf-container-${tab.id}">
                <div class="pdf-controls">
                    <button class="pdf-nav-btn" data-action="prev" title="Previous Page">◀</button>
                    <input type="number" class="pdf-page-input" id="pdf-page-${tab.id}" value="1" min="1">
                    <span class="pdf-page-info">/ <span id="pdf-total-${tab.id}">1</span></span>
                    <button class="pdf-nav-btn" data-action="next" title="Next Page">▶</button>
                    <button class="pdf-zoom-btn" data-action="zoom-out" title="Zoom Out">−</button>
                    <span class="pdf-zoom-level" id="pdf-zoom-${tab.id}">100%</span>
                    <button class="pdf-zoom-btn" data-action="zoom-in" title="Zoom In">+</button>
                    <button class="pdf-zoom-btn" data-action="fit-width" title="Fit Width">↔</button>
                    <button class="pdf-zoom-btn" data-action="fit-page" title="Fit Page">⤢</button>
                    <button class="pdf-rotate-btn" data-action="rotate-left" title="Rotate Left">↺</button>
                    <button class="pdf-rotate-btn" data-action="rotate-right" title="Rotate Right">↻</button>
                    <span class="pdf-controls-spacer"></span>
                    <input type="search" class="pdf-find-input" id="pdf-find-${tab.id}" placeholder="Find in PDF…" aria-label="Find in PDF">
                    <button class="pdf-zoom-btn" data-action="find" title="Find next match">🔍</button>
                    <button class="pdf-annotate-btn" data-action="annotate" title="Annotate, sign or redact this PDF">Annotate</button>
                    <select class="pdf-tools-select" id="pdf-tools-${tab.id}" aria-label="PDF tools">
                        <option value="">PDF Tools…</option>
                        <option value="watermark">Watermark</option>
                        <option value="pageNumbers">Page Numbers</option>
                        <option value="crop">Crop</option>
                        <option value="rotate">Rotate Pages</option>
                        <option value="delete">Delete Pages</option>
                        <option value="reorder">Reorder Pages</option>
                        <option value="split">Split</option>
                        <option value="merge">Merge</option>
                        <option value="compress">Compress</option>
                        <option value="encrypt">Password Protect</option>
                        <option value="decrypt">Remove Password</option>
                        <option value="extractText">Extract Text</option>
                        <option value="extractImages">Extract Images</option>
                        <option value="removeWatermark">Remove Watermark Annotations</option>
                        <option value="cover">Cover Area</option>
                        <option value="fillForm">Fill Form</option>
                    </select>
                </div>
                <div class="pdf-canvas-container">
                    <div class="pdf-canvas-wrap" id="pdf-canvas-wrap-${tab.id}">
                        <canvas id="pdf-canvas-${tab.id}"></canvas>
                        <div class="pdf-text-layer" id="pdf-text-layer-${tab.id}" aria-hidden="true"></div>
                    </div>
                </div>
            </div>
        `;
    document.querySelector('.editor-container').appendChild(tabContent);

    // Add event listeners for PDF controls
    this.setupPdfTabEvents(tab.id);
  }
  setupPdfTabEvents(tabId) {
    const container = document.getElementById(`pdf-container-${tabId}`);
    if (!container) return;
    container.addEventListener('click', async (e) => {
      const action = e.target.dataset.action;
      if (!action) return;
      const tab = this.tabs.get(tabId);
      if (!tab || !tab.pdfDoc) return;
      switch (action) {
        case 'prev':
          if (tab.pdfCurrentPage > 1) {
            tab.pdfCurrentPage--;
            await this.renderPdfPageInTab(tabId);
          }
          break;
        case 'next':
          if (tab.pdfCurrentPage < tab.pdfDoc.numPages) {
            tab.pdfCurrentPage++;
            await this.renderPdfPageInTab(tabId);
          }
          break;
        case 'zoom-out':
          if (tab.pdfZoomLevel > 0.25) {
            tab.pdfZoomLevel -= 0.25;
            await this.renderPdfPageInTab(tabId);
          }
          break;
        case 'zoom-in':
          if (tab.pdfZoomLevel < 4.0) {
            tab.pdfZoomLevel += 0.25;
            await this.renderPdfPageInTab(tabId);
          }
          break;
        case 'fit-width':
          const page = await tab.pdfDoc.getPage(tab.pdfCurrentPage);
          const viewport = page.getViewport({
            scale: 1,
            rotation: tab.pdfRotation,
          });
          const containerWidth = container.querySelector('.pdf-canvas-container').clientWidth - 40;
          tab.pdfZoomLevel = containerWidth / viewport.width;
          await this.renderPdfPageInTab(tabId);
          break;
        case 'rotate-left':
          tab.pdfRotation = (tab.pdfRotation - 90 + 360) % 360;
          await this.renderPdfPageInTab(tabId);
          break;
        case 'rotate-right':
          tab.pdfRotation = (tab.pdfRotation + 90) % 360;
          await this.renderPdfPageInTab(tabId);
          break;
        case 'fit-page': {
          const page = await tab.pdfDoc.getPage(tab.pdfCurrentPage);
          const viewport = page.getViewport({ scale: 1, rotation: tab.pdfRotation });
          const host = container.querySelector('.pdf-canvas-container');
          const availWidth = Math.max(100, host.clientWidth - 48);
          const availHeight = Math.max(100, host.clientHeight - 48);
          tab.pdfZoomLevel = Math.max(
            0.25,
            Math.min(availWidth / viewport.width, availHeight / viewport.height)
          );
          await this.renderPdfPageInTab(tabId);
          break;
        }
        case 'find': {
          const input = document.getElementById(`pdf-find-${tabId}`);
          await this.findInPdfTab(tabId, input ? input.value.trim() : '');
          break;
        }
        case 'annotate':
          openPdfAnnotationsDialog({ initialPath: tab.filePath || '' });
          break;
      }
    });
    // Enter inside the PDF search box searches; Escape clears it.
    const findInput = document.getElementById(`pdf-find-${tabId}`);
    if (findInput) {
      findInput.addEventListener('keydown', async (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          await this.findInPdfTab(tabId, findInput.value.trim());
        } else if (e.key === 'Escape') {
          findInput.value = '';
          const tab = this.tabs.get(tabId);
          if (tab) {
            tab.pdfFindQuery = '';
            await this.renderPdfPageInTab(tabId);
          }
        }
      });
    }
    const toolsSelect = document.getElementById(`pdf-tools-${tabId}`);
    if (toolsSelect) {
      toolsSelect.addEventListener('change', () => {
        const operation = toolsSelect.value;
        toolsSelect.value = '';
        if (!operation) return;
        const tab = this.tabs.get(tabId);
        ipcRenderer.send('show-pdf-editor-from-toolbar', {
          operation,
          filePath: tab && tab.filePath ? tab.filePath : null,
        });
      });
    }

    // Page input handler
    const pageInput = document.getElementById(`pdf-page-${tabId}`);
    if (pageInput) {
      pageInput.addEventListener('change', async (e) => {
        const tab = this.tabs.get(tabId);
        const pageNum = parseInt(e.target.value);
        if (tab && tab.pdfDoc && pageNum >= 1 && pageNum <= tab.pdfDoc.numPages) {
          tab.pdfCurrentPage = pageNum;
          await this.renderPdfPageInTab(tabId);
        }
      });
    }
  }
  async loadPdfInTab(tabId, filePath) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    try {
      document.getElementById('status-text').textContent = 'Loading PDF...';
      const loaded = await openPdfDocumentPrompted(filePath);
      tab.pdfDoc = loaded.document;
      tab.pdfPassword = loaded.password;
      tab.pdfCurrentPage = 1;
      tab.pdfZoomLevel = 1.0;
      tab.pdfRotation = 0;

      // Update UI
      document.getElementById(`pdf-total-${tabId}`).textContent = tab.pdfDoc.numPages;
      document.getElementById(`pdf-page-${tabId}`).value = 1;
      document.getElementById(`pdf-page-${tabId}`).max = tab.pdfDoc.numPages;
      document.getElementById(`pdf-zoom-${tabId}`).textContent = '100%';
      await this.renderPdfPageInTab(tabId);
      document.getElementById('status-text').textContent =
        `PDF: ${tab.title} (${tab.pdfDoc.numPages} pages)`;
    } catch (error) {
      if (error && error.code === 'PDF_PASSWORD_CANCELLED') {
        document.getElementById('status-text').textContent =
          'Password required to open this PDF';
        notifyUser('This PDF is password protected. Enter its password to open it.', 'warning');
        return;
      }
      console.error('Error loading PDF:', error);
      document.getElementById('status-text').textContent = 'Error loading PDF';
      notifyUser(`Error loading PDF: ${error.message}`, 'warning');
    }
  }
  async renderPdfPageInTab(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab || !tab.pdfDoc) return;
    try {
      const page = await tab.pdfDoc.getPage(tab.pdfCurrentPage);
      const canvas = document.getElementById(`pdf-canvas-${tabId}`);
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      const viewport = page.getViewport({
        scale: tab.pdfZoomLevel,
        rotation: tab.pdfRotation,
      });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({
        canvasContext: ctx,
        viewport: viewport,
      }).promise;

      await this.renderPdfTextLayer(tabId, page, viewport);
      // Update UI
      document.getElementById(`pdf-page-${tabId}`).value = tab.pdfCurrentPage;
      document.getElementById(`pdf-zoom-${tabId}`).textContent =
        Math.round(tab.pdfZoomLevel * 100) + '%';
    } catch (error) {
      console.error('Error rendering PDF page:', error);
    }
  }
  /**
   * Render a selectable/transparent pdf.js text layer over the canvas.
   * Text search highlights matching spans when tab.pdfFindQuery is set.
   */
  async renderPdfTextLayer(tabId, page, viewport) {
    const layer = document.getElementById(`pdf-text-layer-${tabId}`);
    if (!layer) return;
    layer.innerHTML = '';
    layer.style.width = `${viewport.width}px`;
    layer.style.height = `${viewport.height}px`;
    let textContent;
    try {
      textContent = await page.getTextContent();
    } catch {
      return;
    }
    const tab = this.tabs.get(tabId);
    const query = tab && typeof tab.pdfFindQuery === 'string' ? tab.pdfFindQuery.toLowerCase() : '';
    let Util = null;
    try {
      const pdfjs = getPdfjsLib();
      Util = pdfjs.Util || (pdfjs.default && pdfjs.default.Util) || null;
    } catch {
      Util = null;
    }
    if (!Util || typeof Util.transform !== 'function') return;
    for (const item of (textContent && textContent.items) || []) {
      if (!item || typeof item.str !== 'string' || !item.str.trim()) continue;
      const tx = Util.transform(viewport.transform, item.transform);
      const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(tx[3]) || 10;
      const span = document.createElement('span');
      span.textContent = item.str;
      span.style.left = `${tx[4]}px`;
      span.style.top = `${tx[5] - fontHeight}px`;
      span.style.fontSize = `${fontHeight}px`;
      span.style.fontFamily = 'sans-serif';
      if (typeof tx[0] === 'number' && Math.abs(tx[0]) > 0.01) {
        span.style.transform = `scaleX(${Math.max(0.2, Math.min(4, Math.abs(tx[0]) / fontHeight))})`;
      }
      if (query && item.str.toLowerCase().includes(query)) {
        span.classList.add('pdf-text-hit');
      }
      layer.appendChild(span);
    }
  }
  /** Search the open PDF for a query, starting on the current page. */
  async findInPdfTab(tabId, query) {
    const tab = this.tabs.get(tabId);
    const statusEl = document.getElementById('status-text');
    if (!tab || !tab.pdfDoc) return;
    if (!query) {
      tab.pdfFindQuery = '';
      await this.renderPdfPageInTab(tabId);
      return;
    }
    tab.pdfFindQuery = query;
    const lower = query.toLowerCase();
    const total = tab.pdfDoc.numPages;
    const start = tab.pdfCurrentPage;
    for (let offset = 0; offset < total; offset++) {
      const pageNum = ((start - 1 + offset) % total) + 1;
      try {
        const page = await tab.pdfDoc.getPage(pageNum);
        const content = await page.getTextContent();
        const text = (content.items || [])
          .map((item) => (item && typeof item.str === 'string' ? item.str : ''))
          .join(' ');
        if (text.toLowerCase().includes(lower)) {
          tab.pdfCurrentPage = pageNum;
          await this.renderPdfPageInTab(tabId);
          if (statusEl) statusEl.textContent = `Found "${query}" on page ${pageNum}.`;
          return;
        }
      } catch {
        // skip unreadable page
      }
    }
    if (statusEl) statusEl.textContent = `"${query}" was not found in this PDF.`;
  }
  createTabElements(tab) {
    // Create tab content container
    const tabContent = document.createElement('div');
    tabContent.className = 'tab-content';
    tabContent.id = `tab-content-${tab.id}`;
    tabContent.dataset.tabId = tab.id;
    tabContent.innerHTML = `
            <div id="editor-pane-${tab.id}" class="pane">
                <div class="editor-wrapper">
                    <div id="editor-cm-${tab.id}" class="codemirror-container"></div>
                </div>
            </div>
            <div class="pane-resizer" id="pane-resizer-${tab.id}" title="Drag to resize"></div>
            <div id="preview-pane-${tab.id}" class="pane">
                <div id="preview-${tab.id}" class="preview-content"></div>
            </div>
        `;
    document.querySelector('.editor-container').appendChild(tabContent);

    // Initialize CodeMirror editor
    const editorContainer = document.getElementById(`editor-cm-${tab.id}`);
    if (editorContainer) {
      const isDark = document.body.className.includes('dark');
      tab.editorView = createEditor(editorContainer, {
        content: tab.content,
        // Vim mode follows the persisted app setting for every new editor
        vimMode: window.__vimModeEnabled === true,
        // Tab expands a snippet when the word before the cursor matches one
        getTabExpansion: (prefix) => snippetExpansions.get(prefix) || null,
        // Smart-paste: URL-only pastes get rewritten to a markdown link
        // using the page's title. Wrapped in ipcRenderer.invoke so the
        // actual fetch happens in main.
        smartPasteFetcher: ({ url, timeoutMs }) =>
          ipcRenderer.invoke('url-title:fetch', { url, timeoutMs }),
        onChange: (newContent) => {
          tab.content = newContent;
          tab.isDirty = true;
          // Dynamically enable/disable Large File Mode on edit
          if (newContent.length > 1024 * 1024) {
            if (!tab.largeFileMode) {
              tab.largeFileMode = true;
              this.isPreviewVisible = false;
              this.updatePreviewVisibility();
              notifyUser(
                'Large content detected (>1MB). Large File Mode enabled to maintain peak responsiveness. Live preview auto-render is disabled.',
                'warning'
              );
            }
          } else {
            tab.largeFileMode = false;
          }
          this.updatePreview(tab.id);
          this.updateWordCount();
          this.updateTabBar();
          this.scheduleSessionPersist(); // crash-recovery snapshot (debounced)
          if (outlinePanelContainer?._refreshOutline) outlinePanelContainer._refreshOutline();
        },
        onUpdate: (view) => {
          this.updateCursorPosition(view);
          if (outlinePanelContainer?._setActiveHeading)
            outlinePanelContainer._setActiveHeading(
              view.state.doc.lineAt(view.state.selection.main.head).number
            );
        },
        isDark,
        showLineNumbers: this.showLineNumbers,
      });
      attachScrollSync(tab);
    }
  }
  switchToTab(tabId) {
    if (!this.tabs.has(tabId)) return;

    // Save current tab state before switching
    if (this.activeTabId && this.tabs.has(this.activeTabId)) {
      this.saveCurrentTabState();
    }
    this.activeTabId = tabId;
    this.updateUI();
    this.restoreTabState(tabId);
    this.focusActiveEditor();
    this.updateFilePath();
    this.updateBreadcrumb();

    // Update cursor position for the newly active tab
    const tabForCursor = this.tabs.get(tabId);
    if (tabForCursor?.editorView) {
      this.updateCursorPosition(tabForCursor.editorView);
    }

    // Notify main process about current file for exports
    const tab = this.tabs.get(tabId);
    ipcRenderer.send('set-current-file', tab?.filePath || null);

    // Refresh outline panel for new tab content
    if (outlinePanelContainer?._refreshOutline) outlinePanelContainer._refreshOutline();
    this.scheduleSessionPersist(); // crash-recovery snapshot
  }
  switchToNextTab() {
    const tabIds = Array.from(this.tabs.keys());
    const currentIndex = tabIds.indexOf(this.activeTabId);
    const nextIndex = (currentIndex + 1) % tabIds.length;
    this.switchToTab(tabIds[nextIndex]);
  }
  async closeTab(tabId) {
    if (this.tabs.size === 1) return; // Don't close the last tab

    const tab = this.tabs.get(tabId);
    if (!tab) return;
    if (tab.pinned) {
      notifyUser('This tab is pinned. Unpin it (right-click → Unpin tab) before closing.', 'info');
      return;
    }
    if (tab.isDirty && tab.type === 'markdown') {
      // Show confirmation dialog for unsaved changes (only for markdown)
      const { showConfirmDialog } = require('./renderer/prompt-dialog');
      const confirmed = await showConfirmDialog({
        title: 'Close unsaved tab?',
        message: 'You have unsaved changes. Close this tab without saving?',
        confirmLabel: 'Close without saving',
        cancelLabel: 'Keep editing',
        danger: true,
      });
      if (!confirmed) return;
      if (!this.tabs.has(tabId) || this.tabs.size === 1) return;
    }

    // Destroy CodeMirror view (for markdown tabs)
    if (tab?._scrollSyncCleanup) {
      tab._scrollSyncCleanup();
    }
    if (tab?.editorView) {
      tab.editorView.destroy();
    }

    // Destroy PDF document (for PDF tabs)
    if (tab?.pdfDoc) {
      try {
        tab.pdfDoc.destroy();
      } catch (e) {
        console.warn('Error destroying PDF:', e);
      }
    }

    // Remove tab elements
    const tabElement = document.querySelector(`.tab[data-tab-id="${tabId}"]`);
    const tabContent = document.getElementById(`tab-content-${tabId}`);
    if (tabElement?.classList.contains('tab')) {
      tabElement.remove();
    }
    if (tabContent) {
      tabContent.remove();
    }
    this.tabs.delete(tabId);

    // Stop tracking this tab with the autosave controller. The persisted
    // recovery blob is left in place; if the user reopens the file later,
    // the recovery banner will offer to restore it.
    autosaveController.unregisterTab(tabId);

    // Switch to another tab if this was active
    if (this.activeTabId === tabId) {
      const remainingTabs = Array.from(this.tabs.keys());
      this.switchToTab(remainingTabs[0]);
    }
    this.updateTabBar();
    this.scheduleSessionPersist(); // crash-recovery snapshot
  }
  /** Escape text for safe innerHTML interpolation (tab titles come from paths). */
  escapeTabText(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  updateTabBar() {
    const tabBar = document.getElementById('tab-bar');
    if (!tabBar) return;
    const existingTabs = tabBar.querySelectorAll('.tab');

    // Remove all existing tab elements except the new tab button
    existingTabs.forEach((tab) => tab.remove());

    // Add tabs in Map insertion order (drag-reorder rebuilds the Map so the
    // order survives session persistence as well).
    const sortedTabs = Array.from(this.tabs.values());
    const newTabBtn = document.getElementById('new-tab-btn');
    sortedTabs.forEach((tab) => {
      const tabElement = document.createElement('div');
      const typeClass = tab.type === 'pdf' ? 'pdf-tab' : 'markdown-tab';
      tabElement.className = `tab ${typeClass} ${tab.id === this.activeTabId ? 'active' : ''}${tab.pinned ? ' tab--pinned' : ''}`;
      tabElement.dataset.tabId = tab.id;
      tabElement.dataset.tabType = tab.type || 'markdown';
      tabElement.style.setProperty('--tab-accent', tabAccentForId(tab.id));
      tabElement.draggable = true;
      const rawTitle = tab.filePath ? tab.filePath.split(/[\\/]/).pop() : tab.title;
      const title = this.escapeTabText(rawTitle || 'Untitled');
      const dirtyIndicator = tab.isDirty ? ' •' : '';
      const typeIndicator = tab.type === 'pdf' ? '📄 ' : '';
      const pinIndicator = tab.pinned ? '📌 ' : '';
      const closeButton = tab.pinned
        ? ''
        : '<button class="tab-close" title="Close tab" aria-label="Close tab">×</button>';
      const pinBadge = tab.pinned
        ? '<span class="tab-pin-badge" title="Pinned" aria-label="Pinned">📌</span>'
        : '';
      tabElement.innerHTML = `
                <span class="tab-title">${pinIndicator}${typeIndicator}${title}${dirtyIndicator}</span>
                ${pinBadge}${closeButton}
            `;
      tabBar.insertBefore(tabElement, newTabBtn);
    });
    this.updateDocStatus();
    this.updateTabCount();
  }
  /** Update the status-bar Saved/Unsaved indicator from the active tab. */
  updateDocStatus() {
    const el = document.getElementById('doc-status');
    if (!el) return;
    const tab = this.tabs.get(this.activeTabId);
    if (!tab) {
      el.textContent = 'Saved';
      el.dataset.state = 'saved';
      return;
    }
    const dirty = Boolean(tab.isDirty);
    el.textContent = dirty ? 'Unsaved' : 'Saved';
    el.dataset.state = dirty ? 'dirty' : 'saved';
    el.title = dirty ? 'Unsaved changes — press Ctrl+S to save' : 'All changes saved';
  }
  /** Update the open-tab counter in the status bar. */
  updateTabCount() {
    const el = document.getElementById('tab-count');
    if (!el) return;
    const count = this.tabs.size;
    el.textContent = `Tabs: ${count}`;
    el.title = `${count} open tab${count === 1 ? '' : 's'}`;
  }
  /** Toggle the pinned state of a tab. Pinned tabs survive Close Others. */
  togglePinTab(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    tab.pinned = !tab.pinned;
    this.updateTabBar();
    this.scheduleSessionPersist();
  }
  /**
   * Reorder a tab before/after another tab by rebuilding the Map in the new
   * order. Persists immediately so session restore preserves the order.
   */
  reorderTab(draggedId, targetId, after = false) {
    if (!this.tabs.has(draggedId) || !this.tabs.has(targetId)) return;
    if (draggedId === targetId) return;
    const entries = Array.from(this.tabs.entries());
    const draggedIndex = entries.findIndex(([id]) => id === draggedId);
    const [dragged] = entries.splice(draggedIndex, 1);
    let targetIndex = entries.findIndex(([id]) => id === targetId);
    if (targetIndex < 0) {
      // Target vanished; restore and abort.
      this.updateTabBar();
      return;
    }
    if (after) targetIndex += 1;
    entries.splice(targetIndex, 0, dragged);
    this.tabs = new Map(entries);
    this.updateTabBar();
    this.persistSession();
  }
  /** Close every tab except the given one; pinned tabs are protected. */
  async closeOtherTabs(keepTabId) {
    const toClose = [];
    for (const [id, tab] of this.tabs.entries()) {
      if (id === keepTabId) continue;
      if (tab.pinned) continue;
      toClose.push(id);
    }
    for (const id of toClose) {
      if (this.tabs.has(id)) await this.closeTab(id);
    }
    if (this.tabs.has(keepTabId) && this.activeTabId !== keepTabId) {
      this.switchToTab(keepTabId);
    }
  }
  /** Show a small CAMS2 context menu for a tab. */
  openTabContextMenu(tabId, clientX, clientY) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    document.querySelectorAll('.tab-context-menu').forEach((el) => el.remove());
    const menu = document.createElement('div');
    menu.className = 'tab-context-menu';
    menu.setAttribute('role', 'menu');
    const items = [
      {
        label: tab.pinned ? 'Unpin tab' : 'Pin tab',
        action: () => this.togglePinTab(tabId),
      },
      {
        label: 'Close tab',
        action: () => this.closeTab(tabId),
        disabled: tab.pinned || this.tabs.size <= 1,
      },
      {
        label: 'Close other tabs',
        action: () => this.closeOtherTabs(tabId),
        disabled: this.tabs.size <= 1,
      },
    ];
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tab-context-menu-item';
      btn.setAttribute('role', 'menuitem');
      btn.textContent = item.label;
      if (item.disabled) btn.disabled = true;
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        menu.remove();
        item.action();
      });
      menu.appendChild(btn);
    }
    document.body.appendChild(menu);
    const maxX = Math.max(8, window.innerWidth - 190);
    const maxY = Math.max(8, window.innerHeight - 130);
    menu.style.left = `${Math.min(clientX, maxX)}px`;
    menu.style.top = `${Math.min(clientY, maxY)}px`;
    const dismiss = (event) => {
      if (!menu.isConnected) {
        document.removeEventListener('mousedown', dismiss, true);
        document.removeEventListener('keydown', onKey, true);
        return;
      }
      if (event.type === 'keydown' && event.key !== 'Escape') return;
      if (event.type === 'mousedown' && menu.contains(event.target)) return;
      menu.remove();
      document.removeEventListener('mousedown', dismiss, true);
      document.removeEventListener('keydown', onKey, true);
    };
    const onKey = (event) => dismiss(event);
    document.addEventListener('mousedown', dismiss, true);
    document.addEventListener('keydown', dismiss, true);
  }
  updateUI() {
    // Show/hide tab contents
    document.querySelectorAll('.tab-content').forEach((content) => {
      content.classList.remove('active');
    });
    const activeContent = document.getElementById(`tab-content-${this.activeTabId}`);
    if (activeContent) {
      activeContent.classList.add('active');
    }

    // Get active tab to check type
    const activeTab = this.tabs.get(this.activeTabId);

    // Show/hide toolbar based on tab type
    const toolbar = document.querySelector('.toolbar');
    if (toolbar) {
      if (activeTab?.type === 'pdf') {
        toolbar.classList.add('hidden');
      } else {
        toolbar.classList.remove('hidden');
      }
    }

    // Update preview visibility (only for markdown tabs)
    if (activeTab?.type !== 'pdf') {
      this.updatePreviewVisibility();
      this.updateLineNumbers();
    }
    this.updateTabBar();
  }
  saveCurrentTabState() {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab) return;
    if (tab.editorView) {
      tab.content = tab.editorView.state.doc.toString();
      tab.isDirty = tab.content !== (tab.originalContent || '');
    }
  }
  restoreTabState(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    if (tab.editorView) {
      this.setEditorContent(tabId, tab.content);
      this.updatePreview(tabId, true); // immediate=true for tab switches
      this.updateWordCount();
    }
  }
  focusActiveEditor() {
    const tab = this.tabs.get(this.activeTabId);
    if (tab?.editorView) {
      tab.editorView.focus();
    }
  }
  updatePreview(tabId = this.activeTabId, immediate = false) {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.type === 'pdf') return;

    // Guard against auto-renders in large file mode
    if (tab.largeFileMode && !immediate) {
      return;
    }

    // Clear existing debounce timer for this tab
    if (this.previewDebounceTimers.has(tabId)) {
      clearTimeout(this.previewDebounceTimers.get(tabId));
    }

    // If immediate, render right away (for tab switches, file loads)
    if (immediate) {
      this._renderPreview(tabId);
      return;
    }

    // Debounce preview rendering for typing performance
    this.previewDebounceTimers.set(
      tabId,
      setTimeout(() => {
        this._renderPreview(tabId);
        this.previewDebounceTimers.delete(tabId);
      }, this.previewDebounceDelay)
    );
  }
  _hash(str) {
    if (!str) return 0;
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = (hash << 5) - hash + str.charCodeAt(i);
      hash |= 0; // Convert to 32bit integer
    }
    return hash;
  }
  _renderPreview(tabId) {
    const tab = this.tabs.get(tabId);
    const preview = document.getElementById(`preview-${tabId}`);
    if (!tab || !preview) return;
    try {
      // Check if libraries are available
      if (!marked || !DOMPurify) {
        console.error('[_renderPreview] Libraries not available:', {
          marked: !!marked,
          DOMPurify: !!DOMPurify,
        });
        preview.innerHTML =
          '<div class="preview-error"><div class="preview-error-icon">⚠️</div><div class="preview-error-title">Libraries Not Loaded</div><div class="preview-error-message">Required libraries (marked/DOMPurify) could not be loaded. Please check your installation.</div></div>';
        return;
      }

      // Cache lookup
      const contentHash = this._hash(tab.content);
      let sanitizedHtml;
      if (this.previewCache.has(contentHash)) {
        sanitizedHtml = this.previewCache.get(contentHash);
      } else {
        const html = marked.parse(tab.content);
        if (html instanceof Promise) {
          console.error('[_renderPreview] marked.parse returned a Promise! Need to await it.');
          return;
        }
        sanitizedHtml = DOMPurify.sanitize(html, DOMPURIFY_CONFIG);
        // Add to cache and maintain cache size limit (100 entries)
        this.previewCache.set(contentHash, sanitizedHtml);
        if (this.previewCache.size > 100) {
          const oldestKey = this.previewCache.keys().next().value;
          this.previewCache.delete(oldestKey);
        }
      }

      // TOC generation
      if (sanitizedHtml.includes('[[toc]]') || sanitizedHtml.includes('[TOC]')) {
        const headingRegex = /<h([1-6])[^>]*>(.*?)<\/h[1-6]>/gi;
        let tocMatch;
        const toc = [];
        const tempHtml = sanitizedHtml;
        while ((tocMatch = headingRegex.exec(tempHtml)) !== null) {
          const level = parseInt(tocMatch[1]);
          const text = tocMatch[2].replace(/<[^>]+>/g, '');
          const id = text.toLowerCase().replace(/[^\w]+/g, '-');
          toc.push({
            level,
            text,
            id,
          });
        }
        if (toc.length > 0) {
          const tocHtml =
            '<nav class="toc"><h2>Table of Contents</h2><ul>' +
            toc
              .map((h) => `<li class="toc-h${h.level}"><a href="#${h.id}">${h.text}</a></li>`)
              .join('') +
            '</ul></nav>';
          sanitizedHtml = sanitizedHtml.replace(/\[\[toc\]\]|\[TOC\]/gi, tocHtml);

          // Add IDs to headings for anchor links
          toc.forEach((h) => {
            sanitizedHtml = sanitizedHtml.replace(
              new RegExp(`(<h${h.level}[^>]*)>`, 'i'),
              `$1 id="${h.id}">`
            );
          });
        }
      }
      preview.innerHTML = sanitizedHtml;

      // Turn [[wiki links]] into clickable links (knowledge-base mode).
      // Applied after sanitization; renderWikiLinksInHtml itself escapes the
      // target/label text, so no new HTML injection surface is opened.
      if (sanitizedHtml.indexOf('[[') !== -1) {
        preview.innerHTML = renderWikiLinksInHtml(sanitizedHtml);
      }

      // Enable interactive task-list checkboxes after the HTML is in the DOM.
      enableTaskListCheckboxes(preview);

      // Render math expressions if KaTeX is available
      if (window.katex && window.renderMathInElement) {
        try {
          window.renderMathInElement(preview, {
            delimiters: [
              {
                left: '$$',
                right: '$$',
                display: true,
              },
              {
                left: '$',
                right: '$',
                display: false,
              },
              {
                left: '\\[',
                right: '\\]',
                display: true,
              },
              {
                left: '\\(',
                right: '\\)',
                display: false,
              },
            ],
          });
        } catch (mathError) {
          console.warn('Math rendering error:', mathError);
        }
      }

      // Render Mermaid diagrams — lazy-load mermaid only when needed
      const mermaidBlocks = preview.querySelectorAll('pre code.language-mermaid');
      if (mermaidBlocks.length > 0) {
        try {
          // Lazy-load mermaid on first use
          if (!window.mermaid) {
            const mermaidModule = require('mermaid');
            window.mermaid = mermaidModule.default || mermaidModule;
          }
          mermaidBlocks.forEach((block) => {
            const code = block.textContent;
            const pre = block.parentElement;
            const mermaidDiv = document.createElement('div');
            mermaidDiv.className = 'mermaid';
            // Do NOT pre-set data-processed: Mermaid.run() skips elements that
            // already carry that attribute. data-rendered is set after run().
            mermaidDiv.textContent = code;
            pre.parentElement.replaceChild(mermaidDiv, pre);
          });
          const theme = document.body.className.includes('theme-dark') ? 'dark' : 'default';
          window.mermaid.initialize({
            startOnLoad: false,
            theme,
            // Mermaid 12 made ELK the default layout; keep the pre-v12 dagre
            // layout so existing documents render the same way.
            layout: 'dagre',
            securityLevel: 'strict',
          });
          window.mermaid
            .run({
              querySelector: '.mermaid:not([data-rendered])',
            })
            .then(() => {
              preview.querySelectorAll('.mermaid').forEach((el) => {
                el.setAttribute('data-rendered', 'true');
              });
            });
        } catch (mermaidError) {
          console.warn('Mermaid rendering error:', mermaidError);
        }
      }

      // Render PlantUML diagrams — locally when a plantuml CLI is installed
      // (keeps diagram sources on the machine), falling back to the public
      // server otherwise. Local availability is checked once per session.
      const plantumlBlocks = preview.querySelectorAll('pre code.language-plantuml');
      if (plantumlBlocks.length > 0) {
        renderPlantUmlBlocks(plantumlBlocks);
      }

      // Add Run buttons to executable code blocks (REPL)
      const codeBlocks = preview.querySelectorAll('pre code[class*="language-"]');
      codeBlocks.forEach((block) => {
        const lang = block.className.match(/language-(\w+)/)?.[1];
        if (['javascript', 'js', 'python', 'py', 'bash', 'sh'].includes(lang)) {
          const runBtn = document.createElement('button');
          runBtn.className = 'code-run-btn';
          runBtn.textContent = '\u25B6 Run';
          runBtn.addEventListener('click', async () => {
            if (replPanel) {
              // Code execution runs UNSANDBOXED on the user's machine
              // (node/python/shell child processes). Confirm once per session
              // per language so a crafted document can't silently run code
              // the first time its Run button is clicked.
              if (!replExecutionConfirmed.has(lang)) {
                const { showConfirmDialog } = require('./renderer/prompt-dialog');
                const ok = await showConfirmDialog({
                  title: `Run ${lang} code blocks?`,
                  message:
                    `Run ${lang} code blocks on this machine?\n\n` +
                    'Code from the document will execute as a child process with your user permissions (10s timeout).',
                  confirmLabel: 'Run',
                  danger: true,
                });
                if (!ok) return;
                replExecutionConfirmed.add(lang);
              }
              replPanel.show();
              const result = await ipcRenderer.invoke('execute-code', {
                code: block.textContent,
                language: lang,
              });
              replPanel.appendOutput(`[${lang}]`, result);
            }
          });
          block.parentElement.style.position = 'relative';
          block.parentElement.appendChild(runBtn);
        }
      });
    } catch (error) {
      console.error('Error rendering preview:', error);
      preview.innerHTML =
        '<p class="error">Error rendering preview. Please check your markdown syntax.</p>';
    }

    // Wire the footnote hover preview once per preview pane. mountFootnotePreview
    // is idempotent per element via the dataset marker; subsequent re-renders
    // don't accumulate listeners.
    if (!preview.dataset.footnotePreviewMounted) {
      mountFootnotePreview(preview);
      preview.dataset.footnotePreviewMounted = 'true';
    }
  }
  updatePreviewVisibility() {
    document.querySelectorAll('.tab-content').forEach((content) => {
      const previewPane = content.querySelector('.pane:last-child');
      const editorPane = content.querySelector('.pane:first-child');
      // PDF tabs have no editor/preview panes; skip them.
      if (!previewPane || !editorPane) return;
      if (this.isPreviewVisible) {
        previewPane.classList.remove('hidden');
        editorPane.classList.remove('full-width');
      } else {
        previewPane.classList.add('hidden');
        editorPane.classList.add('full-width');
      }
    });
  }
  updateLineNumbers() {
    // CodeMirror handles line numbers natively — this is now a no-op.
    // Line number visibility is controlled via the showLineNumbers option
    // passed to createEditor().
  }
  updateWordCount() {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab) return;
    const content = tab.content;
    // Words/chars used the raw buffer before — reading-time + grade level
    // need the markdown chrome (code fences, link URLs, image syntax) stripped
    // out, which writing-stats.stripMarkdown() does.
    const stats = writingStats.computeStats(content || '');
    const chars = content.length;
    const wordEl = document.getElementById('word-count');
    const charEl = document.getElementById('char-count');
    const timeEl = document.getElementById('reading-time');
    const gradeEl = document.getElementById('grade-level');
    const goalEl = document.getElementById('writing-goal');
    if (wordEl) wordEl.textContent = `Words: ${stats.wordCount}`;
    if (charEl) charEl.textContent = `Chars: ${chars}`;
    if (timeEl) {
      const mins = stats.readingTimeMinutes;
      timeEl.textContent = mins < 1 ? '<1 min read' : `~${Math.ceil(mins)} min read`;
    }
    if (gradeEl) {
      gradeEl.textContent =
        stats.fleschKincaidGrade === null ? 'Grade —' : `Grade ${stats.fleschKincaidGrade}`;
    }
    if (goalEl) {
      if (writingGoal > 0) {
        const reached = stats.wordCount >= writingGoal;
        goalEl.textContent = `Goal: ${stats.wordCount}/${writingGoal}${reached ? ' ✓' : ''}`;
        goalEl.classList.toggle('goal-reached', reached);
        goalEl.title = reached
          ? 'Writing goal reached — click to change'
          : 'Writing goal in progress — click to change';
      } else {
        goalEl.textContent = 'Goal: —';
        goalEl.classList.remove('goal-reached');
        goalEl.title = 'Writing goal — click to set a word target';
      }
    }
    this.updateDocStatus();
  }
  updateCursorPosition(view) {
    if (!view) return;
    const selection = view.state.selection.main;
    const pos = selection.head;
    const line = view.state.doc.lineAt(pos);
    const lineCol = document.getElementById('line-col');
    if (lineCol) lineCol.textContent = `Ln ${line.number}, Col ${pos - line.from + 1}`;
    const selected = Math.abs(selection.to - selection.from);
    const wrap = document.getElementById('selection-wrap');
    const selEl = document.getElementById('selection-count');
    if (wrap && selEl) {
      if (selected > 0) {
        selEl.textContent = `Sel: ${selected}`;
        wrap.hidden = false;
      } else {
        wrap.hidden = true;
        selEl.textContent = '';
      }
    }
  }
  updateFilePath() {
    const tab = this.tabs.get(this.activeTabId);
    const el = document.getElementById('status-file-path');
    if (el && tab) {
      el.textContent = tab.filePath || 'Untitled';
      el.title = tab.filePath || '';
    }
  }
  updateBreadcrumb() {
    const tab = this.tabs.get(this.activeTabId);
    const el = document.getElementById('breadcrumb-path');
    if (el && tab) {
      el.textContent = tab.filePath || 'Untitled';
      el.title = tab.filePath || '';
    }
  }
  setupEditorEvents() {
    // CodeMirror handles editor events via the onChange callback
    // passed to createEditor(). No additional event delegation needed.
  }
  handleEditorInput(tabId) {
    // CodeMirror's onChange callback handles content syncing.
    // This method is kept for any remaining callers but is largely a no-op now.
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    if (tab.editorView) {
      tab.content = tab.editorView.state.doc.toString();
    }
    tab.isDirty = true;
    this.updatePreview(tabId);
    this.updateWordCount();
    this.updateTabBar();
  }

  // Auto-save functionality
  startAutoSave() {
    if (this.autoSaveInterval) {
      clearInterval(this.autoSaveInterval);
    }
    this.autoSaveInterval = setInterval(() => {
      this.performAutoSave();
    }, this.autoSaveDelay);
  }
  stopAutoSave() {
    if (this.autoSaveInterval) {
      clearInterval(this.autoSaveInterval);
      this.autoSaveInterval = null;
    }
  }
  performAutoSave() {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab || !tab.filePath || !tab.content) return;

    // Only auto-save if content has changed since last save
    if (tab.lastSavedContent !== tab.content) {
      ipcRenderer.send('save-file', {
        path: tab.filePath,
        content: tab.content,
      });
      tab.lastSavedContent = tab.content;

      // Show brief auto-save indicator
      this.showAutoSaveIndicator();
    }

    // Crash-recovery autosave (independent of the on-disk save above): any
    // tab with a path that's dirty since its last flush gets persisted to
    // <userData>/autosave/. This survives crashes without polluting the
    // real file.
    autosaveController.notifyChange(tab.id);
  }
  showAutoSaveIndicator() {
    const indicator = document.createElement('div');
    indicator.textContent = 'Auto-saved';
    indicator.className = 'auto-save-indicator';
    document.body.appendChild(indicator);
    setTimeout(() => {
      indicator.classList.add('fade-out');
      setTimeout(() => {
        if (indicator.parentNode) {
          indicator.parentNode.removeChild(indicator);
        }
      }, 300);
    }, 1500);
  }

  // ================================
  // Session persistence (crash recovery)
  // ================================

  /**
   * Write a session snapshot (open tabs + unsaved content) to localStorage so
   * the next launch can offer to restore after a crash or force-quit.
   */
  persistSession() {
    const session = SessionStore.captureSession(this.tabs, this.activeTabId, (tabId) =>
      this.getEditorContent(tabId)
    );
    SessionStore.saveSession(localStorage, session);
  }

  /**
   * Debounced persistSession — called on every content keystroke, so writing
   * to localStorage synchronously each time would be wasteful.
   */
  scheduleSessionPersist() {
    if (this._sessionPersistTimer) clearTimeout(this._sessionPersistTimer);
    this._sessionPersistTimer = setTimeout(() => {
      this._sessionPersistTimer = null;
      this.persistSession();
    }, 2000);
  }

  /**
   * Restore tabs from a saved session snapshot. Returns the number of tabs
   * actually restored (missing files and empty tabs are skipped).
   *
   * @param {object} session Snapshot from SessionStore.loadSession()
   * @returns {number} restored tab count
   */
  restoreSession(session) {
    if (!session || !Array.isArray(session.tabs)) return 0;
    let restored = 0;

    for (const entry of session.tabs) {
      try {
        if (entry.type === 'pdf') {
          // PDF tabs are view-only; reopen from the original path when it
          // still exists, otherwise skip silently.
          if (
            entry.filePath &&
            window.electronAPI?.file?.existsSync?.(entry.filePath) === true
          ) {
            const pdfTabId = this.createPdfTab(entry.filePath);
            if (entry.pinned) {
              const pdfTab = this.tabs.get(pdfTabId);
              if (pdfTab) pdfTab.pinned = true;
            }
            restored++;
          }
          continue;
        }

        if (
          entry.filePath &&
          window.electronAPI?.file?.existsSync?.(entry.filePath) === true
        ) {
          // File-backed tab: reload the file from disk, then reapply the
          // unsaved buffer on top when the snapshot captured one.
          const onDisk = window.electronAPI?.file?.readTextSync?.(entry.filePath);
          if (typeof onDisk !== 'string') continue;
          this.openFile(entry.filePath, onDisk);
          const restoredTab = this.tabs.get(this.activeTabId);
          if (entry.isDirty && typeof entry.content === 'string' && restoredTab) {
            this.setEditorContent(restoredTab.id, entry.content);
            restoredTab.isDirty = true;
          }
          if (entry.pinned && restoredTab) {
            restoredTab.pinned = true;
          }
          this.updateTabBar();
          restored++;
        } else if (typeof entry.content === 'string' && entry.content.length > 0) {
          // Untitled dirty buffer — the only copy is the snapshot itself.
          this.createNewTab();
          const tab = this.tabs.get(this.activeTabId);
          if (tab) {
            this.setEditorContent(tab.id, entry.content);
            tab.title = entry.title || 'Untitled';
            tab.isDirty = true;
            if (entry.pinned) tab.pinned = true;
            this.updatePreview(tab.id);
            this.updateTabBar();
          }
          restored++;
        }
      } catch (error) {
        console.warn('Failed to restore tab from session:', error);
      }
    }

    // End on the tab that was active when the session was saved, if possible
    const lastEntry = [...session.tabs].reverse().find((t) => this._findTabIdForEntry(t) !== null);
    const targetId = lastEntry ? this._findTabIdForEntry(lastEntry) : null;
    if (targetId !== null && this.tabs.has(targetId)) {
      this.switchToTab(targetId);
    }
    if (restored > 0) this.scheduleSessionPersist();
    return restored;
  }

  /**
   * Best-effort mapping of a session entry back to a live tab id after a
   * restore pass (matches by filePath, falling back to title for untitled).
   */
  _findTabIdForEntry(entry) {
    if (!entry) return null;
    for (const tab of this.tabs.values()) {
      if (entry.filePath && tab.filePath === entry.filePath) return tab.id;
    }
    for (const tab of this.tabs.values()) {
      if (!entry.filePath && !tab.filePath && tab.title === (entry.title || 'Untitled')) {
        return tab.id;
      }
    }
    return null;
  }

  // Recent files functionality
  addToRecentFiles(filePath) {
    if (!filePath) return;

    // Remove if already exists
    this.recentFiles = this.recentFiles.filter((f) => f !== filePath);

    // Add to beginning
    this.recentFiles.unshift(filePath);

    // Keep only last 10 files
    this.recentFiles = this.recentFiles.slice(0, 10);

    // Save to localStorage and sync with main process
    localStorage.setItem('recentFiles', JSON.stringify(this.recentFiles));
    ipcRenderer.send('save-recent-files', this.recentFiles);
  }
  getRecentFiles() {
    return this.recentFiles.filter((file) => {
      // Check if file still exists (basic check by trying to access it)
      try {
        return file && file.length > 0;
      } catch {
        return false;
      }
    });
  }
  setupToolbarEvents() {
    // Bold
    document.getElementById('btn-bold').addEventListener('click', () => {
      this.wrapSelection('**', '**');
    });

    // Italic
    document.getElementById('btn-italic').addEventListener('click', () => {
      this.wrapSelection('*', '*');
    });

    // Heading
    document.getElementById('btn-heading').addEventListener('click', () => {
      this.insertAtLineStart('## ');
    });

    // Link
    document.getElementById('btn-link').addEventListener('click', () => {
      this.wrapSelection('[', '](url)');
    });

    // Code
    document.getElementById('btn-code').addEventListener('click', () => {
      this.wrapSelection('`', '`');
    });

    // List
    document.getElementById('btn-list').addEventListener('click', () => {
      this.insertAtLineStart('- ');
    });

    // Quote
    document.getElementById('btn-quote').addEventListener('click', () => {
      this.insertAtLineStart('> ');
    });

    // Table
    document.getElementById('btn-table').addEventListener('click', () => {
      this.insertTable();
    });

    // CSV to Table (converts the selected CSV text in place)
    document.getElementById('btn-csv-table').addEventListener('click', () => {
      this.convertSelectionToTable();
    });

    // Strikethrough
    document.getElementById('btn-strikethrough').addEventListener('click', () => {
      this.wrapSelection('~~', '~~');
    });

    // Code Block
    document.getElementById('btn-code-block').addEventListener('click', () => {
      this.insertCodeBlock();
    });

    // Horizontal Rule
    document.getElementById('btn-horizontal-rule').addEventListener('click', () => {
      this.insertHorizontalRule();
    });

    // Preview toggle
    document.getElementById('btn-preview-toggle').addEventListener('click', () => {
      this.isPreviewVisible = !this.isPreviewVisible;
      this.updatePreviewVisibility();
    });

    // Line numbers
    document.getElementById('btn-line-numbers').addEventListener('click', () => {
      this.showLineNumbers = !this.showLineNumbers;
      this.updateLineNumbers();
    });

    // Rich text: highlight, underline, subscript, superscript, inline kbd, task list
    document.getElementById('btn-highlight').addEventListener('click', () => {
      this.wrapSelection('==', '==');
    });
    document.getElementById('btn-underline').addEventListener('click', () => {
      this.wrapSelection('++', '++');
    });
    document.getElementById('btn-subscript').addEventListener('click', () => {
      this.wrapSelection('~', '~');
    });
    document.getElementById('btn-superscript').addEventListener('click', () => {
      this.wrapSelection('^', '^');
    });
    document.getElementById('btn-kbd').addEventListener('click', () => {
      this.wrapSelection('<kbd>', '</kbd>');
    });
    document.getElementById('btn-task-list').addEventListener('click', () => {
      this.insertAtLineStart('- [ ] ');
    });

    this.setupRichTextPopovers();
  }

  // Build and wire the colour and emoji toolbar popovers.
  setupRichTextPopovers() {
    const btnColor = document.getElementById('btn-color');
    const btnEmoji = document.getElementById('btn-emoji');
    const btnCallout = document.getElementById('btn-callout');
    if (!btnColor || !btnEmoji) return;

    this.colorButton = btnColor;
    this.emojiButton = btnEmoji;
    this.calloutButton = btnCallout;

    const colorPopover = document.createElement('div');
    colorPopover.id = 'mc-color-popover';
    colorPopover.className = 'mc-popover';
    colorPopover.setAttribute('role', 'dialog');
    colorPopover.setAttribute('aria-label', 'Text colour');
    colorPopover.hidden = true;

    const colorTitle = document.createElement('div');
    colorTitle.className = 'mc-popover-title';
    colorTitle.textContent = 'Text colour';
    colorPopover.appendChild(colorTitle);

    const swatchGrid = document.createElement('div');
    swatchGrid.className = 'mc-swatch-grid';
    swatchGrid.setAttribute('role', 'group');
    swatchGrid.setAttribute('aria-label', 'Palette colours');
    Object.entries(COLOR_PALETTE).forEach(([name, hex]) => {
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'mc-swatch';
      swatch.dataset.colorName = name;
      swatch.style.background = hex;
      swatch.title = `${name.charAt(0).toUpperCase()}${name.slice(1)} (${hex})`;
      swatch.setAttribute('aria-label', `Apply ${name} text colour`);
      swatch.addEventListener('click', () => {
        this.applyRichColor({ name });
        this.closeRichPopovers();
      });
      swatchGrid.appendChild(swatch);
    });
    colorPopover.appendChild(swatchGrid);

    const customRow = document.createElement('div');
    customRow.className = 'mc-color-custom-row';
    const customInput = document.createElement('input');
    customInput.type = 'color';
    customInput.id = 'mc-color-custom-input';
    customInput.value = '#e5461f';
    customInput.setAttribute('aria-label', 'Custom text colour');
    const applyButton = document.createElement('button');
    applyButton.type = 'button';
    applyButton.className = 'mc-apply-btn';
    applyButton.textContent = 'Apply custom colour';
    applyButton.addEventListener('click', () => {
      const hex = customInput.value;
      if (!isValidHexColor(hex)) return;
      this.applyRichColor({ hex: hex.toLowerCase() });
      this.closeRichPopovers();
    });
    customRow.appendChild(customInput);
    customRow.appendChild(applyButton);
    colorPopover.appendChild(customRow);

    const emojiPopover = document.createElement('div');
    emojiPopover.id = 'mc-emoji-popover';
    emojiPopover.className = 'mc-popover';
    emojiPopover.setAttribute('role', 'dialog');
    emojiPopover.setAttribute('aria-label', 'Insert emoji');
    emojiPopover.hidden = true;

    const emojiTitle = document.createElement('div');
    emojiTitle.className = 'mc-popover-title';
    emojiTitle.textContent = 'Insert emoji';
    emojiPopover.appendChild(emojiTitle);

    const emojiGrid = document.createElement('div');
    emojiGrid.className = 'mc-emoji-grid';
    emojiGrid.setAttribute('role', 'group');
    emojiGrid.setAttribute('aria-label', 'Emoji');
    RICH_EMOJI.forEach((emoji) => {
      const emojiButton = document.createElement('button');
      emojiButton.type = 'button';
      emojiButton.className = 'mc-emoji-btn';
      emojiButton.textContent = emoji;
      emojiButton.title = `Insert ${emoji}`;
      emojiButton.setAttribute('aria-label', `Insert emoji ${emoji}`);
      emojiButton.addEventListener('click', () => {
        this.insertAtCursor(emoji);
        this.closeRichPopovers();
      });
      emojiGrid.appendChild(emojiButton);
    });
    emojiPopover.appendChild(emojiGrid);

    const calloutPopover = document.createElement('div');
    calloutPopover.id = 'mc-callout-popover';
    calloutPopover.className = 'mc-popover';
    calloutPopover.setAttribute('role', 'dialog');
    calloutPopover.setAttribute('aria-label', 'Insert callout');
    calloutPopover.hidden = true;

    const calloutTitle = document.createElement('div');
    calloutTitle.className = 'mc-popover-title';
    calloutTitle.textContent = 'Insert callout';
    calloutPopover.appendChild(calloutTitle);

    const calloutList = document.createElement('div');
    calloutList.className = 'mc-callout-list';
    calloutList.setAttribute('role', 'group');
    calloutList.setAttribute('aria-label', 'Callout types');
    CALLOUT_TYPES.forEach((type) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = `mc-callout-option mc-callout-option-${type}`;
      option.dataset.calloutType = type;
      option.setAttribute('aria-label', `Insert ${type} callout`);
      const dot = document.createElement('span');
      dot.className = 'mc-callout-dot';
      dot.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = `${type.charAt(0).toUpperCase()}${type.slice(1)}`;
      option.appendChild(dot);
      option.appendChild(label);
      option.addEventListener('click', () => {
        this.applyRichCallout(type);
        this.closeRichPopovers();
      });
      calloutList.appendChild(option);
    });
    calloutPopover.appendChild(calloutList);

    document.body.appendChild(colorPopover);
    document.body.appendChild(emojiPopover);
    document.body.appendChild(calloutPopover);
    this.colorPopover = colorPopover;
    this.emojiPopover = emojiPopover;
    this.calloutPopover = calloutPopover;
    this.richOpenPopover = null;
    this.richPopoverButton = null;

    btnColor.addEventListener('click', () => {
      if (this.richOpenPopover === this.colorPopover) {
        this.closeRichPopovers();
      } else {
        this.openRichPopover('color');
      }
    });
    btnEmoji.addEventListener('click', () => {
      if (this.richOpenPopover === this.emojiPopover) {
        this.closeRichPopovers();
      } else {
        this.openRichPopover('emoji');
      }
    });
    if (btnCallout) {
      btnCallout.addEventListener('click', () => {
        if (this.richOpenPopover === this.calloutPopover) {
          this.closeRichPopovers();
        } else {
          this.openRichPopover('callout');
        }
      });
    }

    document.addEventListener('mousedown', (event) => {
      if (!this.richOpenPopover) return;
      if (
        this.richOpenPopover.contains(event.target) ||
        (this.richPopoverButton && this.richPopoverButton.contains(event.target))
      ) {
        return;
      }
      this.closeRichPopovers();
    });

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.richOpenPopover) return;
      const opener = this.richPopoverButton;
      this.closeRichPopovers();
      if (opener) opener.focus();
    });
  }

  openRichPopover(kind) {
    const targets = {
      color: { button: this.colorButton, popover: this.colorPopover },
      emoji: { button: this.emojiButton, popover: this.emojiPopover },
      callout: { button: this.calloutButton, popover: this.calloutPopover },
    };
    const target = targets[kind];
    if (!target || !target.button || !target.popover) return;
    const { button, popover } = target;
    this.closeRichPopovers();
    const rect = button.getBoundingClientRect();
    popover.hidden = false;
    const width = popover.offsetWidth || 240;
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    popover.style.left = `${left}px`;
    popover.style.top = `${rect.bottom + 6}px`;
    button.setAttribute('aria-expanded', 'true');
    this.richOpenPopover = popover;
    this.richPopoverButton = button;
    const firstControl = popover.querySelector('button');
    if (firstControl) firstControl.focus();
  }

  closeRichPopovers() {
    if (this.colorPopover) this.colorPopover.hidden = true;
    if (this.emojiPopover) this.emojiPopover.hidden = true;
    if (this.calloutPopover) this.calloutPopover.hidden = true;
    if (this.colorButton) this.colorButton.setAttribute('aria-expanded', 'false');
    if (this.emojiButton) this.emojiButton.setAttribute('aria-expanded', 'false');
    if (this.calloutButton) this.calloutButton.setAttribute('aria-expanded', 'false');
    this.richOpenPopover = null;
    this.richPopoverButton = null;
  }

  // Wrap the selection (or placeholder text) in a colour span.
  applyRichColor(spec) {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab?.editorView) return;
    const view = tab.editorView;
    const { from, to } = view.state.selection.main;
    const selectedText = view.state.sliceDoc(from, to);
    const inner = selectedText || 'text';
    const suffix = spec.name ? `{.${spec.name}}` : `{color=${spec.hex}}`;
    view.dispatch({
      changes: {
        from,
        to,
        insert: `[${inner}]${suffix}`,
      },
    });
    view.focus();
  }

  // Replace the selection (or fallback text) with an admonition block.
  applyRichCallout(type) {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab?.editorView) return;
    const view = tab.editorView;
    const { from, to } = view.state.selection.main;
    const selectedText = view.state.sliceDoc(from, to);
    const content = selectedText.trim() ? selectedText : 'Callout text';
    let block;
    try {
      block = buildCallout(type, content);
    } catch {
      return;
    }
    const doc = view.state.doc;
    const needsLeading = from > 0 && doc.sliceString(from - 1, from) !== '\n';
    const needsTrailing = to < doc.length && doc.sliceString(to, to + 1) !== '\n';
    const insert = `${needsLeading ? '\n' : ''}${block}${needsTrailing ? '\n' : ''}`;
    view.dispatch({
      changes: {
        from,
        to,
        insert,
      },
    });
    view.focus();
  }

  // Helper function to wrap selected text
  wrapSelection(before, after) {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab?.editorView) return;
    const view = tab.editorView;
    const { from, to } = view.state.selection.main;
    const selectedText = view.state.sliceDoc(from, to);
    const replacement = before + (selectedText || 'text') + after;
    view.dispatch({
      changes: {
        from,
        to,
        insert: replacement,
      },
    });
    view.focus();
  }

  // Helper function to insert text at the start of current line
  insertAtLineStart(prefix) {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab?.editorView) return;
    const view = tab.editorView;
    const pos = view.state.selection.main.head;
    const line = view.state.doc.lineAt(pos);
    view.dispatch({
      changes: {
        from: line.from,
        insert: prefix,
      },
    });
    view.focus();
  }

  // Insert a markdown table
  insertTable() {
    const table =
      '\n| Column 1 | Column 2 | Column 3 |\n' +
      '|----------|----------|----------|\n' +
      '| Cell 1   | Cell 2   | Cell 3   |\n' +
      '| Cell 4   | Cell 5   | Cell 6   |\n';
    this.insertAtCursor(table);
  }

  // Convert the selected CSV text into a markdown table in place
  convertSelectionToTable() {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab?.editorView) return;
    const view = tab.editorView;
    const { from, to } = view.state.selection.main;
    const selectedText = view.state.sliceDoc(from, to);
    if (!selectedText.trim()) return;
    const table = csvToMarkdownTable(selectedText);
    if (!table) return;
    view.dispatch({
      changes: {
        from,
        to,
        insert: table,
      },
    });
    view.focus();
  }

  // Insert a code block
  insertCodeBlock() {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab?.editorView) return;
    const view = tab.editorView;
    const { from, to } = view.state.selection.main;
    const selectedText = view.state.sliceDoc(from, to);
    const codeBlock = '\n```\n' + (selectedText || 'code here') + '\n```\n';
    view.dispatch({
      changes: {
        from,
        to,
        insert: codeBlock,
      },
    });
    view.focus();
  }

  // Insert a horizontal rule
  insertHorizontalRule() {
    this.insertAtCursor('\n\n---\n\n');
  }
  setupFindEvents() {
    const btnFind = document.getElementById('btn-find');
    const btnFindClose = document.getElementById('btn-find-close');
    const findInput = document.getElementById('find-input');
    const btnFindNext = document.getElementById('btn-find-next');
    const btnFindPrev = document.getElementById('btn-find-prev');
    const btnReplace = document.getElementById('btn-replace');
    const btnReplaceAll = document.getElementById('btn-replace-all');
    if (
      !btnFind ||
      !btnFindClose ||
      !findInput ||
      !btnFindNext ||
      !btnFindPrev ||
      !btnReplace ||
      !btnReplaceAll
    ) {
      console.error('Find dialog elements not found');
      return;
    }

    // Show find dialog
    btnFind.addEventListener('click', () => {
      window.modals.findModal.open();
      findInput.focus();
    });

    // Close find dialog (highlight cleanup runs on modal:close)
    btnFindClose.addEventListener('click', () => {
      window.modals.findModal.close();
    });

    // Find input change - update matches
    findInput.addEventListener('input', () => {
      this.performFind();
    });

    // Search option toggles re-run the search
    for (const id of ['find-regex', 'find-case', 'find-whole']) {
      const checkbox = document.getElementById(id);
      if (checkbox) checkbox.addEventListener('change', () => this.performFind());
    }

    // Find next
    btnFindNext.addEventListener('click', () => {
      this.findNext();
    });

    // Find previous
    btnFindPrev.addEventListener('click', () => {
      this.findPrevious();
    });

    // Replace
    btnReplace.addEventListener('click', () => {
      this.replaceOne();
    });

    // Replace all
    btnReplaceAll.addEventListener('click', () => {
      this.replaceAll();
    });

    // Enter key in find input - find next
    findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.shiftKey) {
          this.findPrevious();
        } else {
          this.findNext();
        }
      }
    });
  }
  /** Escape a plain search string for use inside a RegExp. */
  escapeFindRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  /** Expand $&, $$, $1..$99 in a regex replacement using match groups. */
  expandFindReplacement(template, groups) {
    return String(template).replace(/\$(\$|&|\d{1,2})/g, (full, token) => {
      if (token === '$') return '$';
      if (token === '&') return groups && groups[0] !== undefined ? groups[0] : '';
      const idx = Number(token);
      if (groups && groups[idx] !== undefined) return groups[idx];
      return full;
    });
  }
  /** True when a match occupies whole word(s) (no adjacent word characters). */
  isWholeWordMatch(content, from, to) {
    const wordChar = /[A-Za-z0-9_]/;
    const before = from > 0 ? content[from - 1] : '';
    const after = to < content.length ? content[to] : '';
    return !wordChar.test(before) && !wordChar.test(after);
  }
  /**
   * Compute all find matches as { from, to, groups }. Supports plain text,
   * regex, case-sensitive, and whole-word modes. Returns { error } for an
   * invalid regex.
   */
  computeFindMatches(content, query, { regex = false, caseSensitive = false, wholeWord = false } = {}) {
    if (!query) return [];
    const source = regex ? query : this.escapeFindRegExp(query);
    const flags = caseSensitive ? 'g' : 'gi';
    let pattern;
    try {
      pattern = new RegExp(source, flags);
    } catch (error) {
      return { error: error && error.message ? error.message : 'Invalid regular expression' };
    }
    const matches = [];
    let match;
    let guard = 0;
    while ((match = pattern.exec(content)) !== null) {
      guard += 1;
      if (guard > 100000) break;
      const from = match.index;
      const to = from + match[0].length;
      if (match[0].length === 0) {
        pattern.lastIndex = from + 1;
      }
      if (wholeWord && !this.isWholeWordMatch(content, from, to)) {
        continue;
      }
      matches.push({ from, to, groups: Array.from(match) });
    }
    return matches;
  }
  performFind() {
    const findText = document.getElementById('find-input').value;
    const tab = this.tabs.get(this.activeTabId);
    if (!findText || !tab) {
      this.clearFindHighlights();
      const findCount = document.getElementById('find-count');
      if (findCount) {
        findCount.textContent = '0 matches';
      }
      return;
    }
    const regexCheckbox = document.getElementById('find-regex');
    const caseCheckbox = document.getElementById('find-case');
    const wholeCheckbox = document.getElementById('find-whole');
    const content = this.getEditorContent();
    const matches = this.computeFindMatches(content, findText, {
      regex: Boolean(regexCheckbox && regexCheckbox.checked),
      caseSensitive: Boolean(caseCheckbox && caseCheckbox.checked),
      wholeWord: Boolean(wholeCheckbox && wholeCheckbox.checked),
    });
    const findCount = document.getElementById('find-count');
    if (matches && matches.error) {
      this.clearFindHighlights();
      if (findCount) findCount.textContent = `Invalid regex: ${matches.error}`;
      return;
    }
    tab.findMatches = matches;
    tab.currentMatchIndex = matches.length > 0 ? 0 : -1;

    // Update match count
    if (findCount) {
      findCount.textContent = `${matches.length} match${matches.length !== 1 ? 'es' : ''}`;
    }

    // Highlight first match
    if (matches.length > 0) {
      this.highlightMatch(0);
    }
  }
  findNext() {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab || tab.findMatches.length === 0) return;
    tab.currentMatchIndex = (tab.currentMatchIndex + 1) % tab.findMatches.length;
    this.highlightMatch(tab.currentMatchIndex);
  }
  findPrevious() {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab || tab.findMatches.length === 0) return;
    tab.currentMatchIndex = tab.currentMatchIndex - 1;
    if (tab.currentMatchIndex < 0) {
      tab.currentMatchIndex = tab.findMatches.length - 1;
    }
    this.highlightMatch(tab.currentMatchIndex);
  }
  highlightMatch(matchIndex) {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab || !tab.editorView || matchIndex < 0 || matchIndex >= tab.findMatches.length) return;
    const match = tab.findMatches[matchIndex];
    const view = tab.editorView;

    // Select the match in CodeMirror
    view.dispatch({
      selection: {
        anchor: match.from,
        head: match.to,
      },
      scrollIntoView: true,
    });

    // Restore focus to find input
    const findInput = document.getElementById('find-input');
    if (findInput) {
      setTimeout(() => {
        findInput.focus();
        findInput.setSelectionRange(findInput.value.length, findInput.value.length);
      }, 10);
    }

    // Update match counter
    const findCount = document.getElementById('find-count');
    if (findCount) {
      findCount.textContent = `Match ${matchIndex + 1} of ${tab.findMatches.length}`;
    }
  }
  replaceOne() {
    const tab = this.tabs.get(this.activeTabId);
    const replaceText = document.getElementById('replace-input').value;
    const regexCheckbox = document.getElementById('find-regex');
    if (!tab || !tab.editorView || tab.findMatches.length === 0 || tab.currentMatchIndex < 0)
      return;
    const match = tab.findMatches[tab.currentMatchIndex];
    const insertion = regexCheckbox && regexCheckbox.checked
      ? this.expandFindReplacement(replaceText, match.groups)
      : replaceText;
    const view = tab.editorView;
    view.dispatch({
      changes: {
        from: match.from,
        to: match.to,
        insert: insertion,
      },
    });
    tab.content = view.state.doc.toString();
    tab.isDirty = true;
    this.updatePreview(this.activeTabId);
    this.updateWordCount();
    this.updateTabBar();

    // Re-perform find to update matches
    this.performFind();
  }
  replaceAll() {
    const tab = this.tabs.get(this.activeTabId);
    const replaceText = document.getElementById('replace-input').value;
    if (!tab || !tab.editorView || tab.findMatches.length === 0) return;
    const regexCheckbox = document.getElementById('find-regex');
    const useRegex = Boolean(regexCheckbox && regexCheckbox.checked);
    const view = tab.editorView;
    const replacedCount = tab.findMatches.length;

    // Build all changes as a single transaction for proper undo support.
    // Changes must be provided in document order; findMatches is sorted.
    const changes = tab.findMatches.map((match) => ({
      from: match.from,
      to: match.to,
      insert: useRegex ? this.expandFindReplacement(replaceText, match.groups) : replaceText,
    }));
    view.dispatch({
      changes,
    });
    tab.content = view.state.doc.toString();
    tab.isDirty = true;
    this.updatePreview(this.activeTabId);
    this.updateWordCount();
    this.updateTabBar();

    // Update match count
    document.getElementById('find-count').textContent =
      `Replaced ${replacedCount} match${replacedCount !== 1 ? 'es' : ''}`;

    // Re-perform find
    this.performFind();
  }
  clearFindHighlights() {
    const tab = this.tabs.get(this.activeTabId);
    if (tab) {
      tab.findMatches = [];
      tab.currentMatchIndex = -1;
    }
  }
  checkForLargeFile(tab, content) {
    if (content && content.length > 1024 * 1024) {
      // >1MB
      tab.largeFileMode = true;
      this.isPreviewVisible = false;
      this.updatePreviewVisibility();
      notifyUser(
        'Large file detected (>1MB). Large File Mode enabled to maintain peak responsiveness. Live preview auto-render is disabled.',
        'warning'
      );
    } else {
      tab.largeFileMode = false;
    }
  }

  // File operations
  openFile(filePath, content) {
    let tab = this.tabs.get(this.activeTabId);
    // Handle both forward and back slashes for cross-platform compatibility
    const fileName = filePath.split(/[\\/]/).pop();

    // If current tab is empty and untitled, reuse it
    if (!tab.filePath && !tab.isDirty && tab.content === '') {
      tab.filePath = filePath;
      tab.title = fileName;
      tab.content = content;
      tab.originalContent = content;
      tab.isDirty = false;
      this.checkForLargeFile(tab, content);

      // Update the editor and preview
      this.setEditorContent(this.activeTabId, content);
      this.updatePreview(this.activeTabId, true); // immediate=true for initial load
      this.updateWordCount();
    } else {
      // Create new tab for the file

      this.createNewTab();
      tab = this.tabs.get(this.activeTabId);
      tab.filePath = filePath;
      tab.title = fileName;
      tab.content = content;
      tab.originalContent = content;
      tab.isDirty = false;
      this.checkForLargeFile(tab, content);

      // Set content in the CodeMirror editor
      this.setEditorContent(this.activeTabId, content);
      this.updatePreview(this.activeTabId, true); // immediate=true for initial load
      this.updateWordCount();
    }
    this.startAutoSave();
    this.addToRecentFiles(filePath);
    this.scheduleSessionPersist(); // crash-recovery snapshot
    this.updateTabBar();
    this.updateFilePath();
    this.updateBreadcrumb();
    this.updateUI(); // Ensure tab content is visible

    // Notify main process about current file for exports
    ipcRenderer.send('set-current-file', filePath);
  }

  // Get content from active editor
  getEditorContent(tabId = this.activeTabId) {
    const tab = this.tabs.get(tabId);
    if (tab?.editorView) {
      return tab.editorView.state.doc.toString();
    }
    return tab?.content || '';
  }

  // Set content in editor
  setEditorContent(tabId, content) {
    const tab = this.tabs.get(tabId);
    if (tab?.editorView) {
      tab.editorView.dispatch({
        changes: {
          from: 0,
          to: tab.editorView.state.doc.length,
          insert: content,
        },
      });
    }
    tab.content = content;
  }

  // Insert text at cursor position
  insertAtCursor(text) {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab?.editorView) return;
    const view = tab.editorView;
    const pos = view.state.selection.main.head;
    view.dispatch({
      changes: {
        from: pos,
        insert: text,
      },
    });
    view.focus();
  }

  // Get selected text
  getSelection() {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab?.editorView) return '';
    const state = tab.editorView.state;
    return state.sliceDoc(state.selection.main.from, state.selection.main.to);
  }

  // Replace selection
  replaceSelection(text) {
    const tab = this.tabs.get(this.activeTabId);
    if (!tab?.editorView) return;
    const view = tab.editorView;
    const { from, to } = view.state.selection.main;
    view.dispatch({
      changes: {
        from,
        to,
        insert: text,
      },
    });
    view.focus();
  }
  getCurrentContent() {
    const tab = this.tabs.get(this.activeTabId);
    return tab ? tab.content : '';
  }
  getCurrentFilePath() {
    const tab = this.tabs.get(this.activeTabId);
    return tab ? tab.filePath : null;
  }
}

// Initialize tab manager
let tabManager;
let replPanel;

// Shared by the sidebar Templates panel and the "New from Template" menu items:
// loads a template file's content into a brand-new tab, substituting {{DATE}}.
async function loadTemplateIntoNewTab(file) {
  const templateContent = await ipcRenderer.invoke('load-template', file);
  if (templateContent) {
    const content = templateContent.replace(
      /\{\{DATE\}\}/g,
      new Date().toISOString().split('T')[0]
    );
    tabManager.createNewTab();
    const tab = tabManager.tabs.get(tabManager.activeTabId);
    tabManager.setEditorContent(tab.id, content);
  }
}

/**
 * Crash recovery: build and show a lightweight "restore session?" prompt.
 * Rendered as a fixed overlay (not a ModalManager dialog) because modals are
 * initialized inside DOMContentLoaded and this must appear above everything on
 * the very first paint. Disappears on either choice; no opinion is recorded
 * for future launches (the prompt appears whenever a snapshot exists).
 *
 * @param {object} session Snapshot from SessionStore.loadSession()
 */
function showRestoreSessionPrompt(session) {
  const unsaved = session.tabs.filter((t) => t.isDirty && typeof t.content === 'string');
  const summary =
    `${session.tabs.length} tab${session.tabs.length === 1 ? '' : 's'}` +
    (unsaved.length > 0 ? `, ${unsaved.length} with unsaved changes` : '');

  const overlay = document.createElement('div');
  overlay.id = 'session-restore-prompt';
  overlay.className = 'session-restore-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'session-restore-title');
  overlay.innerHTML = `
    <div class="session-restore-dialog">
      <h3 id="session-restore-title">Restore previous session?</h3>
      <p>The app closed with ${summary}. Restore them now?</p>
      <div class="session-restore-actions">
        <button id="session-restore-no" type="button" class="btn btn-secondary">Start fresh</button>
        <button id="session-restore-yes" type="button" class="btn btn-primary">Restore session</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const dismiss = () => overlay.remove();
  overlay.querySelector('#session-restore-yes').addEventListener('click', () => {
    dismiss();
    const restored = tabManager ? tabManager.restoreSession(session) : 0;
    notifyUser(restored > 0 ? `Restored ${restored} tab(s)` : 'Nothing to restore', 'success');
  });
  overlay.querySelector('#session-restore-no').addEventListener('click', () => {
    dismiss();
    SessionStore.clearSession(localStorage);
  });
}

/**
 * Show a banner offering to restore unsaved buffers that were persisted by
 * AutosaveBuffer before an unexpected quit. Each entry is shown with its
 * savedAt timestamp and a byte-size hint; clicking "Restore" overwrites the
 * matching open tab (or creates one), "Dismiss" clears the autosave entry.
 *
 * The banner is intentionally lighter than the session-restore overlay —
 * recovery of buffer content is best-effort and shouldn't block startup.
 */
function showAutosaveRecoveryBanner(pending) {
  const overlay = document.createElement('div');
  overlay.className = 'autosave-recovery-banner';
  overlay.style.cssText =
    'position:fixed;top:0;left:0;right:0;z-index:10000;background:#fff8e1;border-bottom:2px solid #f6a623;padding:10px 16px;font-family:system-ui;font-size:13px;box-shadow:0 2px 6px rgba(0,0,0,0.08);display:flex;align-items:center;gap:12px;flex-wrap:wrap;';

  const summary = document.createElement('span');
  const fileList = pending
    .slice(0, 3)
    .map((p) => {
      const name =
        String(p.docPath || '')
          .split(/[/\\]/)
          .pop() || p.docPath;
      const when = new Date(p.savedAt || 0).toLocaleString();
      return `${name} (${when})`;
    })
    .join(' · ');
  const extra = pending.length > 3 ? ` · +${pending.length - 3} more` : '';
  summary.textContent = `Unsaved work from a previous session: ${fileList}${extra}`;
  overlay.appendChild(summary);

  const restoreBtn = document.createElement('button');
  restoreBtn.textContent = 'Restore';
  restoreBtn.style.cssText =
    'background:#f6a623;color:#fff;border:none;padding:4px 12px;border-radius:4px;cursor:pointer;font-weight:600;';
  restoreBtn.addEventListener('click', async () => {
    for (const entry of pending) {
      const rec = await autosaveController.readRecovery(entry.docPath);
      if (!rec || !rec.content) continue;
      const tab = tabManager?.tabs?.get(tabManager.activeTabId);
      if (tab && (tab.filePath === entry.docPath || !tab.filePath)) {
        // Overwrite the current untitled/same-path tab with the recovered buffer.
        if (tab.editorView) {
          tab.editorView.dispatch({
            changes: { from: 0, to: tab.editorView.state.doc.length, insert: rec.content },
          });
        }
        tab.content = rec.content;
        tab.isDirty = true;
        tabManager.updatePreview?.(tab.id, true);
        autosaveController.notifyChange(tab.id);
      }
      // Dismiss the entry either way — one-shot offer.
      autosaveController.dismissRecovery(entry.docPath).catch(() => {});
    }
    overlay.remove();
  });

  const dismissBtn = document.createElement('button');
  dismissBtn.textContent = 'Dismiss';
  dismissBtn.style.cssText =
    'background:transparent;color:#333;border:1px solid #ccc;padding:4px 12px;border-radius:4px;cursor:pointer;';
  dismissBtn.addEventListener('click', async () => {
    for (const entry of pending) {
      autosaveController.dismissRecovery(entry.docPath).catch(() => {});
    }
    overlay.remove();
  });

  overlay.appendChild(restoreBtn);
  overlay.appendChild(dismissBtn);
  document.body.appendChild(overlay);
}

function refreshLucideIcons(root = document) {
  if (window.Lucide && typeof window.Lucide.createIcons === 'function') {
    window.Lucide.createIcons({ root });
  }
}

function initLucide() {
  refreshLucideIcons();
  const observer = new MutationObserver((mutations) => {
    let needs = false;
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches?.('i[data-lucide]') || node.querySelector?.('i[data-lucide]')) {
          needs = true;
          break;
        }
      }
      if (needs) break;
    }
    if (needs) requestAnimationFrame(() => refreshLucideIcons());
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

document.addEventListener('DOMContentLoaded', async () => {
  initLucide();
  document.querySelectorAll('.status-bar .status-link').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      const url = link.getAttribute('href');
      if (url) {
        Promise.resolve(ipcRenderer.invoke('open-external', url)).catch(() => {});
      }
    });
  });
  ipcRenderer.send('get-app-theme');
  const ModalManager = _ModalManager;
  tabManager = new TabManager();

  // ================================
  // Crash recovery: offer to restore unsaved buffers from autosave
  // ================================
  // Independent of the session-restore prompt above: that restores the tab
  // list, this restores the BUFFER CONTENT of any tab whose autosave entry
  // was written before an unexpected quit. SessionStore covers tab metadata;
  // AutosaveBuffer covers what the user actually typed.
  try {
    const pending = await autosaveController.checkPendingRecoveries();
    if (Array.isArray(pending) && pending.length > 0) {
      showAutosaveRecoveryBanner(pending);
    }
  } catch (err) {
    console.warn('[autosave] recovery sweep failed:', err && err.message);
  }

  // ================================
  // Crash recovery: offer to restore the previous session
  // ================================
  // A snapshot is written on edits/tab changes (debounced), on unload, and
  // once a minute. It is kept only when it contains something restorable;
  // a clean single-empty-tab state clears it.
  const previousSession = SessionStore.loadSession(localStorage);
  if (previousSession) {
    showRestoreSessionPrompt(previousSession);
  }
  // Persist synchronously on unload — the debounced timer may not have fired
  window.addEventListener('beforeunload', () => {
    if (tabManager) tabManager.persistSession();
  });
  // Periodic safety net: guarantees a snapshot at most 60s old even when the
  // user steps away mid-edit (laptop sleep, SIGKILL, power loss, etc.)
  setInterval(() => {
    if (tabManager) tabManager.persistSession();
  }, 60000);

  // Load saved Custom Preview CSS if present
  const savedCSSContent = localStorage.getItem('customPreviewCSSContent');
  if (savedCSSContent) {
    applyCustomPreviewCSS(savedCSSContent);
  }
  const ReplPanel = getReplPanel();
  replPanel = new ReplPanel();

  // View menu: toggle the bottom REPL panel
  ipcRenderer.on('toggle-bottom-panel', () => {
    replPanel.toggle();
  });

  // Populate app version from main process
  window.electronAPI.getAppVersion().then((version) => {
    const el = document.getElementById('app-version-display');
    if (el) el.textContent = `v${version}`;
  });

  // Initialize ModalManager for all dialogs
  const findModal = new ModalManager('#find-dialog');
  const exportModal = new ModalManager('#export-dialog');
  const printPreviewModal = new ModalManager('#print-preview-overlay');
  const converterModal = new ModalManager('#universal-converter-dialog');
  const batchModal = new ModalManager('#batch-dialog');
  const pdfEditorModal = new ModalManager('#pdf-editor-dialog');
  const headerFooterModal = new ModalManager('#header-footer-dialog');
  const fieldPickerModal = new ModalManager('#field-picker-dialog');
  const wordTemplateModal = new ModalManager('#word-template-dialog');
  const imageInsertModal = new ModalManager('#image-insert-dialog');
  const tableEditorModal = new ModalManager('#table-editor-dialog');

  // Make modals globally accessible for functions outside this scope
  window.modals = {
    findModal,
    exportModal,
    printPreviewModal,
    converterModal,
    batchModal,
    pdfEditorModal,
    headerFooterModal,
    fieldPickerModal,
    wordTemplateModal,
    imageInsertModal,
    tableEditorModal,
  };

  // Clear find highlights on every close path (X, Cancel, backdrop, Escape,
  // command-palette toggle), not just the close button.
  document.getElementById('find-dialog')?.addEventListener('modal:close', () => {
    tabManager?.clearFindHighlights?.();
  });

  // PDF Editor cleanup on every close path, not just its close/cancel buttons.
  document.getElementById('pdf-editor-dialog')?.addEventListener('modal:close', () => {
    cleanupPDFEditorDialog();
  });

  // Insert Image toolbar button (wired here so it can open the modal created above).
  document.getElementById('btn-insert-image')?.addEventListener('click', () => {
    openImageInsertDialog();
  });

  // Table Editor toolbar button.
  document.getElementById('btn-table-editor')?.addEventListener('click', () => {
    openTableEditorDialog();
  });

  // Initialize sidebar
  const SidebarManager = getSidebarManager();
  const sidebarManager = new SidebarManager();
  const explorerCurrentDir = null;
  sidebarManager.registerPanel('explorer', {
    title: 'Explorer',
    render: (container) =>
      getRenderExplorerPanel()(container, {
        listDirectory: (dir) => ipcRenderer.invoke('list-directory', dir),
        onFileOpen: (filePath) => ipcRenderer.send('open-file-path', filePath),
        currentDir: explorerCurrentDir,
      }),
  });

  // Search + Q&A panel — wires the workspace-search:query / doc-qa:ask IPC
  // channels that the WorkspaceSearch + DocQA main-process modules back. The
  // panel defaults its folder to whatever folder the Explorer last loaded;
  // the user can override the input.
  sidebarManager.registerPanel('search', {
    title: 'Search',
    icon: '<i data-lucide="search" aria-hidden="true"></i>',
    render: (container) =>
      require('./sidebar/search-panel').renderSearchPanel(container, {
        search: ({ query, dir, limit }) =>
          ipcRenderer.invoke('workspace-search:query', { query, dir, limit }),
        ask: ({ question, dir, topK, engine }) =>
          ipcRenderer.invoke('doc-qa:ask', { question, dir, topK, engine }),
        answer: ({ question, dir, topK, engine }) =>
          ipcRenderer.invoke('doc-qa:answer', { question, dir, topK, engine }),
        getIndexStatus: ({ dir }) => ipcRenderer.invoke('rag:status', { dir }),
        clearIndex: ({ dir }) => ipcRenderer.invoke('rag:clear', { dir }),
        getCurrentDir: () => {
          // Re-read the explorer's path input each time the user opens the
          // search panel; survives the explorer being remounted.
          const el = document.getElementById('explorer-path');
          return el ? el.value.trim() || null : null;
        },
        onOpenFile: (filePath, offset) => {
          ipcRenderer.send('open-file-path', { path: filePath, offset });
        },
      }),
  });

  // Daily notes journal browser — lists existing YYYY-MM-DD.md files and
  // surfaces a "Today" button that creates/opens today's entry. Renders
  // paths as a placeholder string; main rewrites them on click (via the
  // file-opened IPC path, which already handles any daily-notes path).
  sidebarManager.registerPanel('daily-notes', {
    title: 'Daily Notes',
    icon: '<i data-lucide="calendar" aria-hidden="true"></i>',
    render: (container) =>
      require('./sidebar/daily-notes-panel').renderDailyNotesPanel(container, {
        openToday: ({ date } = {}) => ipcRenderer.invoke('daily-notes:open-today', { date }),
        listExisting: () => ipcRenderer.invoke('daily-notes:list'),
        onOpenFile: (filePath) => ipcRenderer.send('open-file-path', { path: filePath }),
      }),
  });

  // Daily-note template gallery — list / create / apply / delete the .md
  // templates in <userData>/notes/templates/. Picking one seeds today's
  // note via daily-templates:apply.
  sidebarManager.registerPanel('daily-templates', {
    title: 'Daily Templates',
    icon: '<i data-lucide="calendar-days" aria-hidden="true"></i>',
    render: (container) =>
      require('./sidebar/daily-templates-panel').renderDailyTemplatesPanel(container, {
        listTemplates: () => ipcRenderer.invoke('daily-templates:list'),
        saveTemplate: ({ name, content }) =>
          ipcRenderer.invoke('daily-templates:save', { name, content }),
        deleteTemplate: ({ name }) => ipcRenderer.invoke('daily-templates:delete', { name }),
        applyTemplate: ({ templateName }) =>
          ipcRenderer.invoke('daily-templates:apply', { templateName }),
        onOpenFile: (filePath) => ipcRenderer.send('open-file-path', { path: filePath }),
      }),
  });
  sidebarManager.registerPanel('git', {
    title: 'Git',
    render: (container) =>
      getRenderGitPanel()(container, {
        gitStatus: () => ipcRenderer.invoke('git-status'),
        gitDiff: (file) =>
          ipcRenderer.invoke('git-diff', {
            file,
          }),
        gitStage: (files) =>
          ipcRenderer.invoke('git-stage', {
            files,
          }),
        gitStageHunk: (patch) => ipcRenderer.invoke('git-stage-hunk', { patch }),
        gitDiscardHunk: (patch) => ipcRenderer.invoke('git-discard-hunk', { patch }),
        gitCommit: (message) =>
          ipcRenderer.invoke('git-commit', {
            message,
          }),
        gitLog: () => ipcRenderer.invoke('git-log'),
        gitBranches: () => ipcRenderer.invoke('git-branches'),
        gitCheckout: (name, isNew) =>
          ipcRenderer.invoke('git-checkout', {
            name,
            isNew,
          }),
        gitPush: () => ipcRenderer.invoke('git-push'),
        gitPull: () => ipcRenderer.invoke('git-pull'),
        gitConflicts: () => ipcRenderer.invoke('git-conflicts'),
        gitResolveConflict: (file, strategy) =>
          ipcRenderer.invoke('git-resolve-conflict', { file, strategy }),
        gitLogGraph: (maxCount) => ipcRenderer.invoke('git-log-graph', { maxCount }),
      }),
  });
  sidebarManager.registerPanel('snippets', {
    title: 'Snippets',
    render: (container) =>
      getRenderSnippetsPanel()(container, {
        getSnippets: () => ipcRenderer.invoke('get-snippets'),
        // Wrap save/delete so the Tab-expansion map stays in sync
        saveSnippet: async (s) => {
          const result = await ipcRenderer.invoke('save-snippet', s);
          refreshSnippetExpansions();
          return result;
        },
        deleteSnippet: async (id) => {
          const result = await ipcRenderer.invoke('delete-snippet', id);
          refreshSnippetExpansions();
          return result;
        },
        onInsert: (code) => tabManager.insertAtCursor(code),
      }),
  });
  sidebarManager.registerPanel('templates', {
    title: 'Templates',
    render: (container) => getRenderTemplatesPanel()(container, loadTemplateIntoNewTab),
  });
  sidebarManager.registerPanel('outline', {
    title: 'Outline',
    render: (container) => {
      outlinePanelContainer = container;
      getRenderOutlinePanel()(container, {
        getEditorContent: () => tabManager.getEditorContent(),
        getActiveLine: () => {
          const tab = tabManager.tabs.get(tabManager.activeTabId);
          if (tab?.editorView) {
            const pos = tab.editorView.state.selection.main.head;
            return tab.editorView.state.doc.lineAt(pos).number;
          }
          return 1;
        },
        onHeadingClick: (line) => {
          const tab = tabManager.tabs.get(tabManager.activeTabId);
          if (tab?.editorView) {
            const pos = tab.editorView.state.doc.line(line).from;
            tab.editorView.dispatch({
              selection: {
                anchor: pos,
              },
              scrollIntoView: true,
            });
            tab.editorView.focus();
          }
        },
      });
    },
  });

  // Backlinks panel — "what links here?" for [[wiki links]] (knowledge-base mode)
  const { renderBacklinksPanel } = require('./sidebar/backlinks-panel');
  sidebarManager.registerPanel('backlinks', {
    title: 'Backlinks',
    render: (container) =>
      renderBacklinksPanel(container, {
        getCurrentFilePath: () => {
          const tab = tabManager.tabs.get(tabManager.activeTabId);
          return tab?.filePath || null;
        },
        // Bounded folder scan through the same IPC helper the Explorer uses
        listDir: (dir) => ipcRenderer.invoke('list-directory', dir),
        readFile: (p) => ipcRenderer.invoke('read-file', p),
        onFileOpen: (p) => ipcRenderer.send('open-file-path', p),
        pathUtil: require('path'),
      }),
  });

  // History panel — local version history (snapshots captured before saves)
  const { renderHistoryPanel } = require('./sidebar/history-panel');
  sidebarManager.registerPanel('history', {
    title: 'History',
    render: (container) =>
      renderHistoryPanel(container, {
        getCurrentFilePath: () => {
          const tab = tabManager.tabs.get(tabManager.activeTabId);
          return tab?.filePath || null;
        },
        getCurrentContent: () => tabManager.getEditorContent(),
        replaceContent: (content) => {
          const tab = tabManager.tabs.get(tabManager.activeTabId);
          if (!tab) return;
          tabManager.setEditorContent(tab.id, content);
          tab.isDirty = true;
          tabManager.updatePreview(tab.id);
          tabManager.updateTabBar();
        },
        history: {
          list: (docPath) => ipcRenderer.invoke('version-history:list', docPath),
          read: (docPath, id) => ipcRenderer.invoke('version-history:read', { docPath, id }),
          save: (docPath, content, label) =>
            ipcRenderer.invoke('version-history:save', { docPath, content, label }),
          delete: (docPath, id) => ipcRenderer.invoke('version-history:delete', { docPath, id }),
          prune: (docPath, keep) =>
            ipcRenderer.invoke('version-history:prune', { docPath, keep }),
          usage: (docPath) => ipcRenderer.invoke('version-history:usage', { docPath }),
          export: (docPath, id) => ipcRenderer.invoke('version-history:export', { docPath, id }),
        },
        exportSnapshotFile: async (filename, content) => {
          const result = await ipcRenderer.invoke('save-text-file', {
            content,
            defaultName: filename,
            title: 'Export Version Snapshot',
            filters: [
              { name: 'Markdown', extensions: ['md', 'markdown'] },
              { name: 'All Files', extensions: ['*'] },
            ],
          });
          if (result && result.canceled) return false;
          return true;
        },
      }),
  });

  // Knowledge panels — workspace tags and wiki-link graph (v5 M5.1/M5.2)
  const loadKnowledgeWorkspaceFiles = async () => {
    try {
      const active = tabManager.tabs.get(tabManager.activeTabId);
      const dir = active?.filePath ? getDeriveWorkspaceDir()(active.filePath) : null;
      if (!dir) return [];
      const listed = await ipcRenderer.invoke('quick-switcher:list-files', {
        dir,
        extensions: ['.md', '.markdown', '.mdx', '.txt'],
      });
      const entries = Array.isArray(listed) ? listed.slice(0, 250) : [];
      const files = [];
      for (let i = 0; i < entries.length; i += 20) {
        const batch = await Promise.all(
          entries.slice(i, i + 20).map(async (entry) => {
            const filePath = typeof entry === 'string' ? entry : entry && entry.path;
            if (!filePath) return null;
            try {
              const text = await ipcRenderer.invoke('read-file', filePath);
              return typeof text === 'string' ? { path: filePath, text } : null;
            } catch {
              return null;
            }
          })
        );
        for (const file of batch) {
          if (file) files.push(file);
        }
      }
      return files;
    } catch (error) {
      console.warn('[workspace] knowledge file load failed:', error && error.message);
      return [];
    }
  };
  const renameActiveNote = async () => {
    const tab = tabManager?.tabs.get(tabManager.activeTabId);
    if (!tab || tab.type === 'pdf' || !tab.filePath || !tab.editorView) {
      notifyUser('Open a saved Markdown document first.', 'warning');
      return;
    }
    const pathUtil = require('path');
    const { showPromptDialog, showConfirmDialog } = require('./renderer/prompt-dialog');
    const { validateNewNoteName, computeRenamePlan } = require('./utils/rename-refactor');
    const oldPath = tab.filePath;
    const answer = await showPromptDialog({
      title: 'Rename Note',
      label: 'New file name',
      defaultValue: pathUtil.basename(oldPath),
      placeholder: 'new-name.md',
      confirmLabel: 'Next',
    });
    if (answer === null) return;
    const check = validateNewNoteName(answer);
    if (!check.valid) {
      notifyUser(check.error || 'Invalid file name.', 'warning');
      return;
    }
    const newPath = pathUtil.join(pathUtil.dirname(oldPath), check.fileName);
    if (pathUtil.resolve(newPath) === pathUtil.resolve(oldPath)) {
      notifyUser('The file name is unchanged.', 'info');
      return;
    }
    try {
      const exists = await ipcRenderer.invoke('path-exists', newPath);
      if (exists) {
        notifyUser(`"${check.fileName}" already exists.`, 'warning');
        return;
      }
    } catch {
      // existence probe failed; move-path below will still validate and report
    }

    const activeContent = tab.editorView.state.doc.toString();
    const normalizedOld = oldPath.replace(/\\/g, '/').toLowerCase();
    const listed = await loadKnowledgeWorkspaceFiles();
    const files = listed.some((file) => file.path.replace(/\\/g, '/').toLowerCase() === normalizedOld)
      ? listed.map((file) =>
          file.path.replace(/\\/g, '/').toLowerCase() === normalizedOld
            ? { ...file, text: activeContent }
            : file
        )
      : [...listed, { path: oldPath, text: activeContent }];
    const plan = computeRenamePlan(files, { oldPath, newPath });

    if (plan.totalReplacements > 0) {
      const proceed = await showConfirmDialog({
        title: 'Rename note and update links?',
        message:
          `Rename to "${check.fileName}" and update ${plan.totalReplacements} wiki-link(s) ` +
          `in ${plan.updates.length} file(s)?`,
        confirmLabel: 'Rename and update links',
      });
      if (!proceed) return;
    }

    try {
      await ipcRenderer.invoke('move-path', { source: oldPath, destination: newPath });
    } catch (error) {
      notifyUser(`Rename failed: ${error && error.message ? error.message : 'unknown error'}`, 'error');
      return;
    }

    const activeUpdate = plan.updates.find(
      (update) => update.path.replace(/\\/g, '/').toLowerCase() === normalizedOld
    );
    for (const update of plan.updates) {
      if (update === activeUpdate) continue;
      try {
        await ipcRenderer.invoke('write-file', { path: update.path, content: update.text });
      } catch (error) {
        console.warn(`[rename] could not update links in ${update.path}:`, error && error.message);
      }
    }
    if (activeUpdate) {
      tab.editorView.dispatch({
        changes: { from: 0, to: tab.editorView.state.doc.length, insert: activeUpdate.text },
      });
      tab.content = activeUpdate.text;
    }
    tab.filePath = newPath;
    tab.title = pathUtil.basename(newPath);
    tab.isDirty = true;
    tabManager.updateTabBar();
    tabManager.updateFilePath?.();
    tabManager.scheduleSessionPersist?.();
    ipcRenderer.send('set-current-file', newPath);
    // Refresh open panels that show workspace paths.
    const tagsContainer = sidebarManager.panelContent;
    if (tagsContainer?._refreshTagsPanel) tagsContainer._refreshTagsPanel();
    if (tagsContainer?._refreshGraphPanel) tagsContainer._refreshGraphPanel();
    notifyUser(
      `Renamed to "${check.fileName}"${
        plan.totalReplacements > 0 ? ` — updated ${plan.totalReplacements} link(s)` : ''
      }.`,
      'success'
    );
  };
  window.renameActiveNote = renameActiveNote;
  ipcRenderer.on('show-rename-note-dialog', () => renameActiveNote());

  const trashCurrentFile = async () => {
    const tab = tabManager?.tabs.get(tabManager.activeTabId);
    if (!tab || tab.type === 'pdf' || !tab.filePath) {
      notifyUser('Open a saved Markdown document first.', 'warning');
      return;
    }
    const pathUtil = require('path');
    const { showConfirmDialog } = require('./renderer/prompt-dialog');
    const confirmed = await showConfirmDialog({
      title: 'Move file to Trash?',
      message:
        `Move "${pathUtil.basename(tab.filePath)}" to Trash? ` +
        'You can restore it later from the Trash panel.',
      confirmLabel: 'Move to Trash',
    });
    if (!confirmed) return;
    try {
      await ipcRenderer.invoke('trash:move', { path: tab.filePath });
    } catch (error) {
      notifyUser(
        `Could not move file to Trash: ${error && error.message ? error.message : 'unknown error'}`,
        'error'
      );
      return;
    }
    tab.isDirty = false;
    await tabManager.closeTab(tab.id);
    if (sidebarManager.panelContent?._refreshTrashPanel) {
      sidebarManager.panelContent._refreshTrashPanel();
    }
    notifyUser(`Moved "${pathUtil.basename(tab.filePath)}" to Trash.`, 'success');
  };
  window.trashCurrentFile = trashCurrentFile;
  ipcRenderer.on('trash-current-file', () => trashCurrentFile());

  const { renderTagsPanel } = require('./sidebar/tags-panel');
  const { renderGraphPanel } = require('./sidebar/graph-panel');
  const { renderInsightsPanel } = require('./sidebar/insights-panel');
  const { renderTrashPanel } = require('./sidebar/trash-panel');
  sidebarManager.registerPanel('trash', {
    title: 'Trash',
    icon: '<i data-lucide="trash-2" aria-hidden="true"></i>',
    render: (container) => {
      renderTrashPanel(container, {
        listTrash: () => ipcRenderer.invoke('trash:list'),
        restoreTrash: (id) => ipcRenderer.invoke('trash:restore', { id }),
        purgeTrash: (id) => ipcRenderer.invoke('trash:purge', { id }),
        emptyTrash: () => ipcRenderer.invoke('trash:empty'),
        notify: notifyUser,
      });
    },
  });
  sidebarManager.registerPanel('insights', {
    title: 'Document Insights',
    icon: '<i data-lucide="file-search" aria-hidden="true"></i>',
    render: (container) => {
      renderInsightsPanel(container, {
        getActiveMarkdown: () => tabManager.getCurrentContent() || '',
        getActiveFilePath: () => tabManager.tabs.get(tabManager.activeTabId)?.filePath || null,
        listWorkspaceFiles: loadKnowledgeWorkspaceFiles,
        onOpenFile: (filePath) => ipcRenderer.send('open-file-path', filePath),
        onJump: (line) => {
          const tab = tabManager.tabs.get(tabManager.activeTabId);
          if (!tab || !tab.editorView) return;
          const doc = tab.editorView.state.doc;
          const lineNumber = Math.min(Math.max(Number(line) || 1, 1), doc.lines);
          const pos = doc.line(lineNumber).from;
          tab.editorView.dispatch({
            selection: { anchor: pos },
            effects: EditorView.scrollIntoView(pos, { y: 'center' }),
          });
          tab.editorView.focus();
        },
      });
    },
  });
  sidebarManager.registerPanel('tags', {
    title: 'Tags',
    icon: '<i data-lucide="tag" aria-hidden="true"></i>',
    render: (container) => {
      renderTagsPanel(container, {
        listWorkspaceFiles: loadKnowledgeWorkspaceFiles,
        getActiveFilePath: () => tabManager.tabs.get(tabManager.activeTabId)?.filePath || null,
        onOpenFile: (filePath) => ipcRenderer.send('open-file-path', filePath),
        onInsertTag: (tag) => tabManager.insertAtCursor(`#${tag} `),
      });
    },
  });
  sidebarManager.registerPanel('graph', {
    title: 'Link Graph',
    icon: '<i data-lucide="share-2" aria-hidden="true"></i>',
    render: (container) => {
      renderGraphPanel(container, {
        listWorkspaceFiles: loadKnowledgeWorkspaceFiles,
        getActiveFilePath: () => tabManager.tabs.get(tabManager.activeTabId)?.filePath || null,
        onOpenFile: (filePath) => ipcRenderer.send('open-file-path', filePath),
      });
    },
  });

  // Flowchart editing lives in the standalone window
  // (src/flowchart-generator.html + src/flowchart-editor/).

  // Wiki-link navigation: open the target note (creating it on demand after
  // confirmation). Delegated on document so it works in every tab's preview.
  document.addEventListener('click', async (event) => {
    const link = event.target.closest?.('.wiki-link');
    if (!link) return;
    event.preventDefault();
    const target = link.getAttribute('data-wiki-target');
    const tab = tabManager.tabs.get(tabManager.activeTabId);
    if (!target || !tab?.filePath) return;

    const pathUtil = require('path');
    const targetPath = resolveTargetPath(target, pathUtil.dirname(tab.filePath), pathUtil);
    if (!targetPath) return;

    if (window.electronAPI?.file?.existsSync?.(targetPath) === true) {
      ipcRenderer.send('open-file-path', targetPath);
    } else {
      const { showConfirmDialog } = require('./renderer/prompt-dialog');
      const create = await showConfirmDialog({
        title: 'Create missing note?',
        message: `"${target}" doesn't exist yet. Create it?`,
        confirmLabel: 'Create note',
      });
      if (!create) return;
      // Create then open — the note materializes with a title heading
      ipcRenderer
        .invoke('write-file', { path: targetPath, content: `# ${target}\n\n` })
        .then(() => {
          ipcRenderer.send('open-file-path', targetPath);
        });
    }
  });

  // External links in the Markdown preview open in the system browser.
  // Fragment-only links (#heading) keep their default in-page scroll behavior.
  document.addEventListener('click', (event) => {
    const link = event.target.closest?.('.preview-content a[href]');
    if (!link || link.classList.contains('wiki-link')) return;
    const href = link.getAttribute('href');
    if (!href) return;
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    event.preventDefault();
    ipcRenderer.invoke('open-external', trimmed).catch(() => {});
  });

  // Interactive task-list checkboxes in the preview toggle the source marker.
  document.addEventListener('click', (event) => {
    const checkbox = event.target.closest?.('.preview-content li input[type="checkbox"]');
    if (!checkbox) return;
    const preview = checkbox.closest('.preview-content');
    const tab = tabManager?.tabs?.get(tabManager.activeTabId);
    const view = tab?.editorView;
    if (!preview || !view) return;
    const checkboxes = Array.from(preview.querySelectorAll('li input[type="checkbox"]'));
    const ordinal = checkboxes.indexOf(checkbox);
    if (ordinal < 0) return;
    const edit = getTaskToggleEdit(view.state.doc.toString(), ordinal);
    if (!edit) return;
    event.preventDefault();
    view.dispatch({ changes: edit });
  });

  // View menu: toggle a sidebar panel by id (explorer/git/snippets/templates/outline)
  ipcRenderer.on('toggle-sidebar-panel', (event, panelId) => {
    sidebarManager.togglePanel(panelId);
  });

  // --- Plugin System ---
  // Built-ins are imported statically for the sandboxed renderer bundle;
  // Node-side PluginLoader remains available for filesystem discovery tests.
  const { builtInPlugins } = require('./plugins/built-in');
  const { PluginRegistry } = require('./plugins/plugin-registry');
  const { EventBus } = require('./plugins/event-bus');
  const { SettingsStore } = require('./plugins/settings-store');
  const { FormatRegistry } = require('./plugins/format-registry');
  const pluginEventBus = new EventBus();
  const pluginFormatRegistry = new FormatRegistry();
  const pluginSettings = new SettingsStore({
    get: (key) => window.electronAPI.invoke('plugin-settings:get', key),
    set: (key, value) =>
      window.electronAPI.invoke('plugin-settings:set', {
        key,
        value,
      }),
  });
  const statusBarRight = document.querySelector('.status-bar-right');

  // Initialize command palette
  const CommandPalette = getCommandPalette();
  const commandPalette = new CommandPalette();

  // Quick-switcher (Cmd+P) overlay — lazy-mounted on first trigger.
  // Workspace dir is sourced from the explorer panel when it has one open;
  // for the initial v4.13.0 release we ship without workspace tracking and
  // the "Search workspace" toggle silently stays off.
  let quickSwitcherOverlayInstance = null;
  function ensureQuickSwitcherOverlay() {
    if (quickSwitcherOverlayInstance) return quickSwitcherOverlayInstance;
    const create = getCreateQuickSwitcherOverlay();
    const host = document.createElement('div');
    host.id = 'quick-switcher-host';
    document.body.appendChild(host);
    quickSwitcherOverlayInstance = create(host, {
      getOpenTabPaths: () =>
        Array.from(tabManager.tabs.values())
          .map((t) => t.filePath)
          .filter(Boolean),
      listWorkspaceFiles: (dir, options) =>
        window.electronAPI.quickSwitcher.listFiles(dir, options),
      onOpenFile: (filePath) => ipcRenderer.send('open-file-path', filePath),
      // v4.13.0 — explorer-driven workspace dir is the next iteration;
      // for now the workspace toggle is a no-op and we surface only
      // recent files + open tabs.
      getWorkspaceDir: () => {
        // Derive workspace dir from the active tab's file (parent dir).
        // The explorer panel's currentDir is hardcoded to null, so this is
        // the most reliable source we have without restructuring that
        // panel. Returns null for untitled tabs, which makes the workspace
        // search toggle a no-op (recent + open tabs still surface).
        const derive = getDeriveWorkspaceDir();
        const active =
          tabManager.activeTab ||
          (tabManager.activeTabId && tabManager.tabs.get(tabManager.activeTabId));
        return active ? derive(active.filePath) : null;
      },
    });
    return quickSwitcherOverlayInstance;
  }

  // Inline AI assist controller (Cmd+K on selected text) — lazy-instantiated
  // so its dependency cost is paid only on first use. The active tab's
  // CodeMirror view is sourced via tabManager each time Cmd+K fires, so
  // tab switches automatically pick up the right editor.
  let inlineAiControllerInstance = null;
  function ensureInlineAiController() {
    if (inlineAiControllerInstance) return inlineAiControllerInstance;
    const create = getCreateInlineAiController();

    inlineAiControllerInstance = create({
      getEditorView: () => {
        const active =
          tabManager.activeTab ||
          (tabManager.activeTabId && tabManager.tabs.get(tabManager.activeTabId));
        return active ? active.editorView : null;
      },
      electronAPI: window.electronAPI,
      // Fresh provider/model label for the confirmation dialog — settings may
      // have changed since the controller was created.
      getProviderLabel: () =>
        Promise.resolve()
          .then(() => window.electronAPI.aiAssistant.confirmInfo())
          .then((info) => {
            if (info && info.provider) {
              return `${info.provider}${info.model ? ` (${info.model})` : ''}`;
            }
            return 'your AI provider';
          })
          .catch(() => 'your AI provider'),
      // CAMS2 confirmation dialog (native window.confirm is unavailable in
      // some Electron shell configurations and blocks the renderer).
      confirmFirstUse: ({ providerLabel, selectionLength, action }) => {
        const verb = action === 'rewrite' ? 'Rewrite' : action === 'shorten' ? 'Shorten' : 'Expand';
        const { showConfirmDialog } = require('./renderer/prompt-dialog');
        return showConfirmDialog({
          title: `${verb} selection with AI?`,
          message:
            `${verb} ${selectionLength} characters using ${providerLabel}? ` +
            'This sends your selected text to the AI provider. API charges may apply ' +
            'according to your provider plan. You will not be prompted again this session.',
          confirmLabel: verb,
        });
      },
    });
    return inlineAiControllerInstance;
  }
  const pluginRegistry = new PluginRegistry({
    sidebar: sidebarManager,
    commands: commandPalette,
    statusBar: {
      registerIndicator: (id, opts) => {
        const el = document.createElement('span');
        el.className = 'status-item';
        el.id = `plugin-status-${id}`;
        if (opts.tooltip) el.title = opts.tooltip;
        el.textContent = opts.text || '';
        const sep = document.createElement('span');
        sep.className = 'status-separator';
        sep.textContent = '|';
        if (statusBarRight) {
          statusBarRight.appendChild(sep);
          statusBarRight.appendChild(el);
        }
      },
    },
    eventBus: pluginEventBus,
    settings: pluginSettings,
    editor: {
      getContent: () => tabManager.getCurrentContent(),
      getSelection: () => tabManager.getSelection(),
      insertAtCursor: (text) => tabManager.insertAtCursor(text),
      onContentChanged: (cb) => pluginEventBus.on('document:changed', cb),
      // Current file path for plugins that store per-file sidecar data
      getCurrentFilePath: () => {
        const tab = tabManager.tabs.get(tabManager.activeTabId);
        return tab?.filePath || null;
      },
      // Jump the active editor to a 1-based line (used by comment navigation)
      jumpToLine: (line) => {
        const tab = tabManager.tabs.get(tabManager.activeTabId);
        if (!tab?.editorView || !Number.isFinite(line) || line < 1) return;
        const maxLine = tab.editorView.state.doc.lines;
        const target = Math.min(Math.floor(line), maxLine);
        tab.editorView.dispatch({
          selection: { anchor: tab.editorView.state.doc.line(target).from },
          scrollIntoView: true,
        });
        tab.editorView.focus();
      },
      getCurrentLine: () => {
        const tab = tabManager.tabs.get(tabManager.activeTabId);
        if (!tab?.editorView) return 1;
        return tab.editorView.state.doc.lineAt(tab.editorView.state.selection.main.head).number;
      },
    },
    ipc: {
      invoke: (ch, data) => window.electronAPI.invoke(ch, data),
      on: (ch, cb) => window.electronAPI.on(ch, cb),
    },
    formatRegistry: pluginFormatRegistry,
  });
  const discovered = builtInPlugins;
  discovered.forEach((p) => pluginRegistry.register(p));
  const aiPluginEntry = pluginRegistry.getPlugin('ai-assistant');
  if (aiPluginEntry?.instance && typeof aiPluginEntry.instance.openSettings === 'function') {
    window.openAISettingsModal = () => aiPluginEntry.instance.openSettings();
  }

  const openPluginManagerDialog = () => {
    const { showPluginManagerDialog } = require('./renderer/plugin-manager-dialog');
    showPluginManagerDialog({
      getPlugins: () =>
        pluginRegistry.getAll().map((plugin) => ({
          id: plugin.id,
          name: plugin.name,
          version: plugin.version,
          description: plugin.description,
          manifest: plugin.manifest,
          dir: plugin.dir,
          builtIn: plugin.builtIn !== false,
          active: true,
        })),
      getPluginSettings: async (pluginId) => {
        const plugin = pluginRegistry.getPlugin(pluginId);
        const defs =
          plugin && plugin.manifest && Array.isArray(plugin.manifest.settings)
            ? plugin.manifest.settings
            : [];
        const values = {};
        for (const def of defs) {
          if (!def || !def.key) continue;
          try {
            values[def.key] = await ipcRenderer.invoke(
              'plugin-settings:get',
              `plugins.${pluginId}.${def.key}`
            );
          } catch {
            // ignore unreadable setting
          }
        }
        return values;
      },
      savePluginSetting: (pluginId, key, value) =>
        ipcRenderer.invoke('plugin-settings:set', {
          key: `plugins.${pluginId}.${key}`,
          value,
        }),
      notify: notifyUser,
    });
  };
  window.openPluginManagerDialog = openPluginManagerDialog;
  ipcRenderer.on('show-plugin-manager', () => openPluginManagerDialog());

  // Plugin panels request programmatic opening via the shared event bus
  // (e.g. the AI Chat command). Expand the named sidebar panel in response.
  pluginEventBus.on('sidebar:open-panel', ({ panel } = {}) => {
    if (panel && typeof panel === 'string') sidebarManager.expand(panel);
  });

  // Wire the writing-studio plugin's sidebar panels (declared in its manifest
  // but rendered by these panel modules): registering through the registry's
  // context namespaces the ids to "writing-studio:<panel>" and adds rail icons.
  const studioPlugin = pluginRegistry.getPlugin('writing-studio');
  if (studioPlugin?.context) {
    const ctx = studioPlugin.context;
    const {
      renderManuscriptPanel,
    } = require('./plugins/built-in/writing-studio/panels/manuscript-panel');
    const { renderGoalsPanel } = require('./plugins/built-in/writing-studio/panels/goals-panel');
    const {
      renderSnapshotsPanel,
    } = require('./plugins/built-in/writing-studio/panels/snapshots-panel');
    const {
      renderProofreadPanel,
    } = require('./plugins/built-in/writing-studio/panels/proofread-panel');
    // Panels take {engines, settings, editor, events} — engines is the
    // writing-studio plugin's engine map (sprint/goals/snapshots/projects).
    const engines = studioPlugin.instance.getEngines ? studioPlugin.instance.getEngines() : {};
    const panelDeps = { engines, settings: ctx.settings, editor: ctx.editor, events: ctx.events };

    ctx.sidebar.registerPanel('manuscript', {
      title: 'Manuscript',
      icon: '<i data-lucide="book-open" aria-hidden="true"></i>',
      render: (container) => renderManuscriptPanel(container, panelDeps),
    });
    ctx.sidebar.registerPanel('goals', {
      title: 'Goals',
      icon: '<i data-lucide="target" aria-hidden="true"></i>',
      render: (container) => renderGoalsPanel(container, panelDeps),
    });
    ctx.sidebar.registerPanel('snapshots', {
      title: 'Snapshots',
      icon: '<i data-lucide="camera" aria-hidden="true"></i>',
      render: (container) => renderSnapshotsPanel(container, panelDeps),
    });
    ctx.sidebar.registerPanel('proofread', {
      title: 'Proofread',
      icon: '<i data-lucide="check-circle-2" aria-hidden="true"></i>',
      render: (container) => renderProofreadPanel(container, panelDeps),
    });
  }

  // Tell the main process which export formats plugins registered, so the
  // Export menu (built in main.js, a separate process from this one) can
  // grow entries for them. Only serializable metadata crosses the IPC
  // boundary — the handler functions stay here in the renderer, since
  // that's the only process that actually holds them.
  ipcRenderer.send(
    'plugin-export-formats-registered',
    pluginFormatRegistry.getAll().map(({ id, label, extension }) => ({ id, label, extension }))
  );

  // Main process resolved a save path (via the Export menu) for a
  // plugin-registered format; run the plugin's handler with the live
  // editor content and report back so main can show success/error UI.
  ipcRenderer.on('run-plugin-export-format', async (event, { id, outputPath } = {}) => {
    const entry = pluginFormatRegistry.get(id);
    if (!entry || typeof entry.handler !== 'function') {
      ipcRenderer.send('plugin-export-format-result', {
        id,
        outputPath,
        success: false,
        error: `Export format "${id}" is not registered.`,
      });
      return;
    }
    try {
      const content = tabManager.getCurrentContent();
      await entry.handler(content, outputPath, {});
      ipcRenderer.send('plugin-export-format-result', { id, outputPath, success: true });
    } catch (err) {
      ipcRenderer.send('plugin-export-format-result', {
        id,
        outputPath,
        success: false,
        error: err && err.message ? err.message : String(err),
      });
    }
  });

  // Initialize Zen Mode
  const ZenModeClass = getZenMode();
  const zenMode = new ZenModeClass(tabManager);

  // Apply initial monospace font + ligatures from settings
  // (Task 20 will add the dedicated IPC; until then we read defaults)
  if (window.electronAPI && typeof window.electronAPI.invoke === 'function') {
    window.electronAPI
      .invoke('get-monospace-settings')
      .then(applyMonospaceClasses)
      .catch(() => applyMonospaceClasses(null));
    ipcRenderer
      .invoke('plantuml:remote-enabled')
      .then((enabled) => {
        plantumlRemoteEnabled = enabled === true;
      })
      .catch(() => {});
    ipcRenderer.on('plantuml-remote-changed', (_event, enabled) => {
      plantumlRemoteEnabled = enabled === true;
      if (tabManager) tabManager.updatePreview();
    });
    ipcRenderer
      .invoke('get-sync-preview-scroll')
      .then((enabled) => {
        syncPreviewScrollEnabled = enabled !== false;
      })
      .catch(() => {});
    ipcRenderer.on('sync-preview-scroll-changed', (_event, enabled) => {
      syncPreviewScrollEnabled = enabled !== false;
    });
    ipcRenderer
      .invoke('get-writing-goal')
      .then((goal) => {
        writingGoal = Number(goal) || 0;
        if (tabManager) tabManager.updateWordCount();
      })
      .catch(() => {});
    ipcRenderer.on('writing-goal-changed', (_event, goal) => {
      writingGoal = Number(goal) || 0;
      if (tabManager) tabManager.updateWordCount();
    });
    const writingGoalEl = document.getElementById('writing-goal');
    if (writingGoalEl) {
      writingGoalEl.addEventListener('click', () => openWritingGoalDialog());
      writingGoalEl.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openWritingGoalDialog();
        }
      });
    }
  } else {
    applyMonospaceClasses(null);
  }

  // Reachable UI control: View > Monospace Font menu (main.js) sends the
  // requested change here; persist it via the existing setter and apply it
  // live the same way the initial load above does.
  ipcRenderer.on('monospace-setting-change', (event, partial) => {
    if (!window.electronAPI || typeof window.electronAPI.invoke !== 'function') return;
    window.electronAPI
      .invoke('set-monospace-settings', partial)
      .then(applyMonospaceClasses)
      .catch(() => {});
  });

  // Vim mode: initial value from settings, then live toggles from the View menu
  ipcRenderer
    .invoke('get-vim-mode')
    .then(applyVimMode)
    .catch(() => {});
  ipcRenderer.on('vim-setting-change', (event, enabled) => {
    ipcRenderer
      .invoke('set-vim-mode', enabled === true)
      .then(() => applyVimMode(enabled === true))
      .catch(() => {});
  });

  // Welcome tab on startup
  const hasLaunched = localStorage.getItem('hasLaunchedBefore');
  const showWelcome = localStorage.getItem('showWelcomeOnStartup') !== 'false';
  if (!hasLaunched || showWelcome) {
    localStorage.setItem('hasLaunchedBefore', 'true');

    // Set welcome content in the first tab's preview
    const recentFiles = JSON.parse(localStorage.getItem('recentFiles') || '[]');
    const appVersion = await window.electronAPI.getAppVersion().catch(() => '');
    const welcomeHtml = getCreateWelcomeContent()(recentFiles, appVersion);
    const tab = tabManager.tabs.get(tabManager.activeTabId);
    if (tab) {
      tab.title = 'Welcome';
      tab.content = '';
      const preview = document.getElementById(`preview-${tab.id}`);
      if (preview) {
        preview.innerHTML = welcomeHtml;
        // Wire up card actions
        preview.querySelectorAll('.welcome-card').forEach((card) => {
          card.addEventListener('click', () => {
            const action = card.dataset.action;
            if (action === 'new-file') tabManager.createNewTab();
            else if (action === 'open-file') ipcRenderer.send('menu-open');
            else if (action === 'open-template') sidebarManager.togglePanel('templates');
            else if (action === 'command-palette') {
              if (typeof commandPalette !== 'undefined') commandPalette.open();
            }
          });
        });
        // Wire up recent files
        preview.querySelectorAll('.welcome-recent-item').forEach((item) => {
          item.addEventListener('click', () =>
            ipcRenderer.send('open-file-path', item.dataset.path)
          );
        });
        // Wire up show-on-startup checkbox
        const checkbox = document.getElementById('show-welcome-startup');
        if (checkbox) {
          checkbox.addEventListener('change', () => {
            localStorage.setItem('showWelcomeOnStartup', checkbox.checked);
          });
        }
      }
      tabManager.updateTabBar();
    }
  }

  // ============================================
  // IMAGE INSERT DIALOG + PREVIEW LIGHTBOX
  // ============================================

  function focusActiveEditor() {
    const tab = tabManager?.tabs?.get(tabManager.activeTabId);
    if (tab?.editorView) tab.editorView.focus();
  }

  function basenameWithoutExtension(value) {
    const clean = String(value || '').split(/[?#]/)[0];
    const base = clean.split(/[/\\]/).pop() || '';
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(0, dot) : base;
  }

  function setImageInsertStatus(message) {
    const status = document.getElementById('image-insert-status');
    if (!status) return;
    if (message) {
      status.textContent = message;
      status.hidden = false;
    } else {
      status.textContent = '';
      status.hidden = true;
    }
  }

  function setImageInsertBusy(busy) {
    const confirmBtn = document.getElementById('image-insert-confirm');
    const cancelBtn = document.getElementById('image-insert-cancel');
    const chooseBtn = document.getElementById('image-choose-file');
    if (confirmBtn) {
      confirmBtn.disabled = busy;
      confirmBtn.textContent = busy ? 'Compressing…' : 'Insert Image';
    }
    if (cancelBtn) cancelBtn.disabled = busy;
    if (chooseBtn) chooseBtn.disabled = busy;
  }

  function resetImageInsertDialog() {
    const sourcePath = document.getElementById('image-source-path');
    if (sourcePath) sourcePath.value = '';
    const preview = document.getElementById('image-preview-img');
    if (preview) {
      preview.hidden = true;
      preview.removeAttribute('src');
    }
    const meta = document.getElementById('image-file-meta');
    if (meta) meta.textContent = '';
    const url = document.getElementById('image-url');
    if (url) url.value = '';
    const alt = document.getElementById('image-alt');
    if (alt) alt.value = '';
    const caption = document.getElementById('image-caption');
    if (caption) caption.value = '';
    const maxWidth = document.getElementById('image-max-width');
    if (maxWidth) maxWidth.value = '1200';
    const quality = document.getElementById('image-quality');
    if (quality) quality.value = '80';
    const qualityValue = document.getElementById('image-quality-value');
    if (qualityValue) qualityValue.textContent = '80';
    const format = document.getElementById('image-format');
    if (format) format.value = 'auto';
    setImageInsertStatus('');
    setImageInsertBusy(false);
  }

  function openImageInsertDialog() {
    const modal = window.modals?.imageInsertModal;
    if (!modal) return;
    resetImageInsertDialog();
    modal.open();
  }

  function closeImageInsertDialog() {
    window.modals?.imageInsertModal?.close();
  }

  function isSafeInsertImageUrl(value) {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
    const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
    if (!schemeMatch) return true;
    const scheme = schemeMatch[1].toLowerCase();
    return scheme === 'http' || scheme === 'https';
  }

  function buildImageMarkdown(alt, src, caption) {
    const safeAlt = String(alt || '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/\]/g, '')
      .trim();
    const safeCaption = String(caption || '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/"/g, '')
      .trim();
    return `![${safeAlt}](${src})${safeCaption ? `{caption="${safeCaption}"}` : ''}`;
  }

  async function chooseImageFile() {
    setImageInsertStatus('');
    try {
      const result = await ipcRenderer.invoke('select-image-file');
      if (result === null || result === undefined) return;
      if (!result.success) {
        setImageInsertStatus(result.error || 'Could not open image');
        return;
      }
      const sourcePath = document.getElementById('image-source-path');
      if (sourcePath) sourcePath.value = result.path || '';
      const preview = document.getElementById('image-preview-img');
      if (preview) {
        preview.src = result.previewDataUrl || '';
        preview.hidden = !result.previewDataUrl;
      }
      const meta = document.getElementById('image-file-meta');
      if (meta) {
        const hasDims = Number.isFinite(result.width) && Number.isFinite(result.height);
        meta.textContent = hasDims ? `${result.width} × ${result.height} px` : '';
      }
    } catch (error) {
      setImageInsertStatus((error && error.message) || 'Could not open image');
    }
  }

  async function insertImageFromDialog() {
    const urlInput = document.getElementById('image-url');
    const altInput = document.getElementById('image-alt');
    const captionInput = document.getElementById('image-caption');
    const sourceInput = document.getElementById('image-source-path');
    const url = (urlInput?.value || '').trim();
    const altValue = (altInput?.value || '').trim();
    const captionValue = captionInput?.value || '';

    if (url) {
      if (!isSafeInsertImageUrl(url)) {
        setImageInsertStatus('Enter an http(s) URL or a relative image path.');
        return;
      }
      const alt = altValue || basenameWithoutExtension(url) || 'image';
      tabManager.insertAtCursor(buildImageMarkdown(alt, url, captionValue));
      closeImageInsertDialog();
      focusActiveEditor();
      return;
    }

    const sourcePath = (sourceInput?.value || '').trim();
    if (!sourcePath) {
      setImageInsertStatus('Choose an image file or enter an image URL.');
      return;
    }

    const maxWidthInput = document.getElementById('image-max-width');
    const qualityInput = document.getElementById('image-quality');
    const formatInput = document.getElementById('image-format');
    const filename = basenameWithoutExtension(sourcePath) || 'image';
    const maxWidth =
      maxWidthInput && maxWidthInput.value !== '' ? maxWidthInput.value : undefined;
    const quality = qualityInput && qualityInput.value !== '' ? qualityInput.value : undefined;

    setImageInsertBusy(true);
    setImageInsertStatus('Compressing…');
    try {
      const result = await ipcRenderer.invoke('image:import', {
        sourcePath,
        filename,
        maxWidth,
        quality,
        format: formatInput?.value || 'auto',
      });
      if (!result?.success) {
        setImageInsertStatus((result && result.error) || 'Image import failed');
        return;
      }
      const alt = altValue || filename;
      tabManager.insertAtCursor(buildImageMarkdown(alt, result.relativePath, captionValue));
      setImageInsertStatus('');
      closeImageInsertDialog();
      focusActiveEditor();
    } catch (error) {
      setImageInsertStatus((error && error.message) || 'Image import failed');
    } finally {
      setImageInsertBusy(false);
    }
  }

  document.getElementById('image-choose-file')?.addEventListener('click', chooseImageFile);
  document.getElementById('image-insert-confirm')?.addEventListener('click', insertImageFromDialog);
  document.getElementById('image-insert-cancel')?.addEventListener('click', closeImageInsertDialog);
  document.getElementById('image-quality')?.addEventListener('input', (event) => {
    const valueEl = document.getElementById('image-quality-value');
    if (valueEl) valueEl.textContent = event.target.value;
  });

  // Click-to-zoom lightbox for preview images. Images wrapped in a link keep
  // their link behavior so external-link navigation still works.
  let imageLightboxCleanup = null;

  function closeImageLightbox() {
    if (!imageLightboxCleanup) return;
    const cleanup = imageLightboxCleanup;
    imageLightboxCleanup = null;
    cleanup();
  }

  function openImageLightbox(img) {
    if (!img) return;
    const src = img.currentSrc || img.getAttribute('src') || '';
    if (!src) return;
    closeImageLightbox();
    const overlay = document.createElement('div');
    overlay.className = 'mc-lightbox';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Image preview');

    const zoomed = document.createElement('img');
    zoomed.src = src;
    zoomed.alt = img.getAttribute('alt') || '';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'mc-lightbox-close';
    closeBtn.setAttribute('aria-label', 'Close image preview');
    closeBtn.textContent = '×';
    overlay.appendChild(zoomed);
    overlay.appendChild(closeBtn);

    const previousFocus = document.activeElement;
    const onKeydown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeImageLightbox();
      }
    };
    const cleanup = () => {
      document.removeEventListener('keydown', onKeydown);
      overlay.remove();
      imageLightboxCleanup = null;
      if (
        previousFocus &&
        previousFocus !== document.body &&
        typeof previousFocus.focus === 'function'
      ) {
        previousFocus.focus();
      } else {
        focusActiveEditor();
      }
    };
    overlay.addEventListener('click', cleanup);
    closeBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      cleanup();
    });
    document.addEventListener('keydown', onKeydown);
    document.body.appendChild(overlay);
    imageLightboxCleanup = cleanup;
    closeBtn.focus();
  }

  document.addEventListener('click', (event) => {
    const img = event.target.closest?.('.preview-content img');
    if (!img) return;
    if (img.closest('a')) return;
    event.preventDefault();
    openImageLightbox(img);
  });

  // Image paste handler
  document.addEventListener('paste', async (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const blob = item.getAsFile();
        const reader = new FileReader();
        reader.onload = async () => {
          const base64 = reader.result.split(',')[1];
          const ext = item.type.split('/')[1] === 'png' ? 'png' : 'jpg';
          const result = await ipcRenderer.invoke('save-pasted-image', {
            base64,
            ext,
          });
          if (result?.relativePath) {
            tabManager.insertAtCursor(`![image](${result.relativePath})\n`);
          }
        };
        reader.readAsDataURL(blob);
        break;
      }
    }
  });

  // Drag and drop images
  const editorContainer = document.querySelector('.editor-container');
  editorContainer?.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  editorContainer?.addEventListener('drop', async (e) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/'));
    for (const file of files) {
      const reader = new FileReader();
      reader.onload = async () => {
        const base64 = reader.result.split(',')[1];
        const ext = file.name.split('.').pop() || 'png';
        const result = await ipcRenderer.invoke('save-pasted-image', {
          base64,
          ext,
        });
        if (result?.relativePath) {
          const alt = basenameWithoutExtension(file.name) || 'image';
          tabManager.insertAtCursor(`![${alt}](${result.relativePath})\n`);
        }
      };
      reader.readAsDataURL(file);
    }
  });

  // ============================================
  // TABLE EDITOR DIALOG
  // ============================================

  function createBlankTableGrid(rows, cols) {
    return Array.from({ length: rows }, () => Array.from({ length: cols }, () => ''));
  }

  function clampTableEditorCount(value, min, max, fallback) {
    const parsed = parseInt(value, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  }

  const tableEditorState = {
    rows: 3,
    cols: 3,
    header: true,
    alignment: 'left',
    cells: createBlankTableGrid(3, 3),
  };

  function setTableEditorStatus(message) {
    const status = document.getElementById('table-editor-status');
    if (!status) return;
    if (message) {
      status.textContent = message;
      status.hidden = false;
    } else {
      status.textContent = '';
      status.hidden = true;
    }
  }

  function updateTableEditorPreview() {
    const preview = document.getElementById('table-editor-preview');
    if (!preview) return;
    try {
      preview.textContent = buildMarkdownTable(tableEditorState.cells, {
        hasHeader: tableEditorState.header,
        alignment: tableEditorState.alignment,
      });
      setTableEditorStatus('');
    } catch (error) {
      setTableEditorStatus((error && error.message) || 'Could not build table');
    }
  }

  function renderTableEditorGrid() {
    const container = document.getElementById('table-editor-grid');
    if (!container) return;
    container.textContent = '';
    const table = document.createElement('table');
    table.className = 'mc-table-editor-grid';

    const appendRow = (rowIndex, cellTag, parent) => {
      const tr = document.createElement('tr');
      for (let colIndex = 0; colIndex < tableEditorState.cols; colIndex++) {
        const cell = document.createElement(cellTag);
        if (cellTag === 'th') cell.setAttribute('scope', 'col');
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'mc-table-cell';
        input.value = tableEditorState.cells[rowIndex]?.[colIndex] ?? '';
        input.setAttribute('aria-label', `Cell row ${rowIndex + 1} column ${colIndex + 1}`);
        input.addEventListener('input', () => {
          if (!tableEditorState.cells[rowIndex]) tableEditorState.cells[rowIndex] = [];
          tableEditorState.cells[rowIndex][colIndex] = input.value;
          updateTableEditorPreview();
        });
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') event.preventDefault();
        });
        cell.appendChild(input);
        tr.appendChild(cell);
      }
      parent.appendChild(tr);
    };

    if (tableEditorState.header) {
      const thead = document.createElement('thead');
      appendRow(0, 'th', thead);
      table.appendChild(thead);
    }
    const tbody = document.createElement('tbody');
    const firstBodyRow = tableEditorState.header ? 1 : 0;
    for (let rowIndex = firstBodyRow; rowIndex < tableEditorState.rows; rowIndex++) {
      appendRow(rowIndex, 'td', tbody);
    }
    table.appendChild(tbody);
    container.appendChild(table);
  }

  function resetTableEditorDialog() {
    tableEditorState.rows = 3;
    tableEditorState.cols = 3;
    tableEditorState.header = true;
    tableEditorState.alignment = 'left';
    tableEditorState.cells = createBlankTableGrid(3, 3);
    const rowsInput = document.getElementById('table-editor-rows');
    const colsInput = document.getElementById('table-editor-cols');
    const headerInput = document.getElementById('table-editor-header');
    const alignmentSelect = document.getElementById('table-editor-alignment');
    if (rowsInput) rowsInput.value = '3';
    if (colsInput) colsInput.value = '3';
    if (headerInput) headerInput.checked = true;
    if (alignmentSelect) alignmentSelect.value = 'left';
    renderTableEditorGrid();
    updateTableEditorPreview();
    setTableEditorStatus('');
  }

  function openTableEditorDialog() {
    const modal = window.modals?.tableEditorModal;
    if (!modal) return;
    resetTableEditorDialog();
    modal.open();
  }

  function applyTableEditorResize() {
    const rowsInput = document.getElementById('table-editor-rows');
    const colsInput = document.getElementById('table-editor-cols');
    const rows = clampTableEditorCount(rowsInput?.value, 1, 30, tableEditorState.rows);
    const cols = clampTableEditorCount(colsInput?.value, 1, 12, tableEditorState.cols);
    const previousCells = tableEditorState.cells;
    tableEditorState.rows = rows;
    tableEditorState.cols = cols;
    tableEditorState.cells = createBlankTableGrid(rows, cols).map((row, rowIndex) =>
      row.map((_, colIndex) => previousCells[rowIndex]?.[colIndex] ?? '')
    );
    if (rowsInput) rowsInput.value = String(rows);
    if (colsInput) colsInput.value = String(cols);
    renderTableEditorGrid();
    updateTableEditorPreview();
  }

  function insertTableEditorTable() {
    let markdown;
    try {
      markdown = buildMarkdownTable(tableEditorState.cells, {
        hasHeader: tableEditorState.header,
        alignment: tableEditorState.alignment,
      });
    } catch (error) {
      setTableEditorStatus((error && error.message) || 'Could not build table');
      return;
    }
    tabManager.insertAtCursor(`\n${markdown}\n`);
    window.modals?.tableEditorModal?.close();
    focusActiveEditor();
  }

  document.getElementById('table-editor-resize')?.addEventListener('click', applyTableEditorResize);
  document.getElementById('table-editor-insert')?.addEventListener('click', insertTableEditorTable);
  document.getElementById('table-editor-header')?.addEventListener('change', (event) => {
    tableEditorState.header = Boolean(event.target.checked);
    renderTableEditorGrid();
    updateTableEditorPreview();
  });
  document.getElementById('table-editor-alignment')?.addEventListener('change', (event) => {
    tableEditorState.alignment = event.target.value;
    updateTableEditorPreview();
  });

  // Initialize print preview (reuse the singleton if it was already created)
  let printPreview = window.__printPreview;
  if (!printPreview) {
    const PrintPreview = getPrintPreview();
    printPreview = new PrintPreview(
      window.__monospaceSettings || { monospaceFont: 'jetbrains-mono', monospaceLigatures: false }
    );
    window.__printPreview = printPreview;
  }

  // Register commands
  commandPalette.register('New File', 'Ctrl+N', () => tabManager.createNewTab());
  commandPalette.register('Open File', 'Ctrl+O', () => ipcRenderer.send('menu-open'));
  commandPalette.register('Save', 'Ctrl+S', () => {
    const content = tabManager.getCurrentContent();
    ipcRenderer.send('save-current-file', content);
  });
  commandPalette.register('Toggle Preview', '', () => {
    tabManager.isPreviewVisible = !tabManager.isPreviewVisible;
    tabManager.updatePreviewVisibility();
  });
  commandPalette.register('Toggle Line Numbers', '', () => {
    tabManager.showLineNumbers = !tabManager.showLineNumbers;
    tabManager.updateLineNumbers();
  });
  commandPalette.register('Bold', 'Ctrl+B', () => tabManager.wrapSelection('**', '**'));
  commandPalette.register('Italic', 'Ctrl+I', () => tabManager.wrapSelection('*', '*'));
  commandPalette.register('Insert Table', '', () => tabManager.insertTable());
  commandPalette.register('Insert Code Block', '', () => tabManager.insertCodeBlock());
  commandPalette.register('Insert Horizontal Rule', '', () => tabManager.insertHorizontalRule());
  commandPalette.register('Find & Replace', 'Ctrl+F', () => {
    const findModal = window.modals?.findModal;
    if (!findModal) return;
    if (findModal.isOpen()) {
      findModal.close();
    } else {
      findModal.open();
      document.getElementById('find-input')?.focus();
    }
  });
  commandPalette.register('Toggle Sidebar: Explorer', 'Ctrl+Shift+E', () =>
    sidebarManager.togglePanel('explorer')
  );
  commandPalette.register('Toggle Sidebar: Git', 'Ctrl+Shift+G', () =>
    sidebarManager.togglePanel('git')
  );
  commandPalette.register('Toggle Sidebar: Snippets', '', () =>
    sidebarManager.togglePanel('snippets')
  );
  commandPalette.register('Toggle Sidebar: Templates', '', () =>
    sidebarManager.togglePanel('templates')
  );
  commandPalette.register('Toggle Sidebar: Outline', 'Ctrl+Shift+O', () =>
    sidebarManager.togglePanel('outline')
  );
  commandPalette.register('Print Preview', '', () => {
    const tab = tabManager.tabs.get(tabManager.activeTabId);
    const preview = document.getElementById(`preview-${tab.id}`);
    printPreview.open(preview?.innerHTML || '');
  });
  commandPalette.register('Export to PDF', '', () => ipcRenderer.send('export', 'pdf'));
  commandPalette.register('Export to DOCX', '', () => ipcRenderer.send('export', 'docx'));
  commandPalette.register('Export to HTML', '', () => ipcRenderer.send('export', 'html'));
  commandPalette.register('New Tab', 'Ctrl+T', () => tabManager.createNewTab());
  commandPalette.register('Close Tab', 'Ctrl+W', () => tabManager.closeTab(tabManager.activeTabId));
  commandPalette.register('Undo', 'Ctrl+Z', () => {
    const tab = tabManager.tabs.get(tabManager.activeTabId);
    if (tab?.editorView) undo(tab.editorView);
  });
  commandPalette.register('Redo', 'Ctrl+Shift+Z', () => {
    const tab = tabManager.tabs.get(tabManager.activeTabId);
    if (tab?.editorView) redo(tab.editorView);
  });
  commandPalette.register('Heading 1', '', () => tabManager.insertAtLineStart('# '));
  commandPalette.register('Heading 2', '', () => tabManager.insertAtLineStart('## '));
  commandPalette.register('Heading 3', '', () => tabManager.insertAtLineStart('### '));
  commandPalette.register('Insert Link', '', () => tabManager.wrapSelection('[', '](url)'));
  commandPalette.register('Insert Image', '', () => openImageInsertDialog());
  commandPalette.register('Toggle Zen Mode', 'F11', () => zenMode.toggle());
  commandPalette.register('Writing Analytics', '', () => getShowAnalyticsModal()(tabManager));
  commandPalette.register('AI Slop Checker', '', () => openAiSlopChecker());
  commandPalette.register('Markdown Lint', '', () => openLintDialog());
  commandPalette.register('AI Prompt Library…', '', () => openPromptLibraryDialog());
  commandPalette.register('Edit Front Matter', '', () => openFrontmatterDialog());
  commandPalette.register('Toggle Tags Panel', '', () => sidebarManager.togglePanel('tags'));
  commandPalette.register('Toggle Link Graph Panel', '', () => sidebarManager.togglePanel('graph'));
  commandPalette.register('Set Writing Goal', '', () => openWritingGoalDialog());
  commandPalette.register('Rename Note…', '', () => renameActiveNote());
  commandPalette.register('Toggle Document Insights Panel', '', () =>
    sidebarManager.togglePanel('insights')
  );
  commandPalette.register('Toggle Trash Panel', '', () => sidebarManager.togglePanel('trash'));
  commandPalette.register('Move Current File to Trash…', '', () => trashCurrentFile());
  commandPalette.register('Plugin Manager…', '', () => openPluginManagerDialog());
  commandPalette.register('Publish…', '', () => openPublishDialog());
  commandPalette.register('PDF Annotations, Signature & Redaction…', '', () =>
    openPdfAnnotationsDialog()
  );
  commandPalette.register('Preview Office Document…', '', () => openOfficePreviewDialog());
  commandPalette.register('Local GGUF Models…', '', () => openLocalModelsDialogStandalone());
  commandPalette.register('Diagnostics & Error Reports…', '', () => openDiagnosticsDialog());
  commandPalette.register('Template Manager…', '', () => openTemplateManagerDialog());
  commandPalette.register('Batch Jobs…', '', () => openBatchJobsDialog());
  commandPalette.register('Preferences…', 'Ctrl+,', () => openPreferencesDialog());
  commandPalette.register('Keyboard Shortcuts…', '', () => openShortcutsDialog());
  commandPalette.register('PDF to Markdown (.md)…', '', () => runPdfToMarkdown());
  commandPalette.register('OCR PDF to Markdown…', '', () => runPdfOcrToMarkdown());
  commandPalette.register('Load Custom Preview CSS', '', triggerLoadCustomCSS);
  commandPalette.register('Clear Custom Preview CSS', '', triggerClearCustomCSS);

  // View menu: toggle the Command Palette
  ipcRenderer.on('toggle-command-palette', () => {
    if (commandPalette.isOpen()) {
      commandPalette.close();
    } else {
      commandPalette.open();
    }
  });

  // File menu: Cmd+P opens the Quick Switcher overlay (v4.13.0).
  ipcRenderer.on('show-quick-switcher', async () => {
    const overlay = ensureQuickSwitcherOverlay();
    let recent = [];
    try {
      recent = (await window.electronAPI.quickSwitcher.getRecentFiles()) || [];
    } catch {
      recent = [];
    }
    overlay.show({ recent });
  });

  // Keep command-palette shortcut hints in sync with user overrides.
  function syncCommandPaletteShortcuts() {
    if (typeof commandPalette.updateShortcut !== 'function') return;
    const mapping = {
      'New File': 'new-file',
      'Open File': 'open-file',
      Save: 'save',
      'Toggle Preview': 'toggle-preview',
      'New Tab': 'new-tab',
      'Close Tab': 'close-tab',
      'Find & Replace': 'find',
      'Toggle Zen Mode': 'zen-mode',
      'Markdown Lint': 'lint-markdown',
      'AI Prompt Library…': 'prompt-library',
      'Set Writing Goal': 'writing-goal',
    };
    for (const [label, id] of Object.entries(mapping)) {
      commandPalette.updateShortcut(label, resolvedShortcut(id));
    }
  }

  function applyShortcutSnapshot(raw) {
    shortcutSnapshot = normalizeShortcutSnapshot(raw);
    syncCommandPaletteShortcuts();
  }
  window.__applyShortcutSnapshot = applyShortcutSnapshot;
  window.__syncCommandPaletteShortcuts = syncCommandPaletteShortcuts;

  async function refreshShortcuts() {
    try {
      applyShortcutSnapshot(await ipcRenderer.invoke('shortcuts:get'));
    } catch {
      // Main unavailable — defaults remain active.
    }
  }

  ipcRenderer.on('shortcuts-changed', (_event, snapshot) => {
    applyShortcutSnapshot(snapshot);
  });
  ipcRenderer.on('show-shortcuts-dialog', () => openShortcutsDialog());
  refreshShortcuts();

  // Renderer-owned shortcuts (no menu item): New Tab, Close Tab, Zen Mode,
  // Inline AI, Prompt Library, Markdown Lint, Writing Goal. Menu-owned
  // commands (Command Palette, Quick Switcher, Toggle Preview, Find, Files,
  // Preferences, Tools) are driven by the rebuilt application menu.
  function handleRendererShortcut(e) {
    const matches = (id) => {
      const chord = resolvedShortcut(id);
      return Boolean(chord) && ShortcutMap.matchesShortcut(e, chord);
    };
    if (matches('inline-ai')) {
      e.preventDefault();
      ensureInlineAiController().showForSelection();
      return true;
    }
    if (matches('zen-mode')) {
      e.preventDefault();
      zenMode.toggle();
      return true;
    }
    if (matches('new-tab')) {
      e.preventDefault();
      tabManager.createNewTab();
      return true;
    }
    if (matches('close-tab')) {
      if (tabManager.tabs.size > 1) {
        e.preventDefault();
        tabManager.closeTab(tabManager.activeTabId);
        return true;
      }
      return false;
    }
    if (matches('prompt-library')) {
      e.preventDefault();
      openPromptLibraryDialog();
      return true;
    }
    if (matches('lint-markdown')) {
      e.preventDefault();
      openLintDialog();
      return true;
    }
    if (matches('writing-goal')) {
      e.preventDefault();
      openWritingGoalDialog();
      return true;
    }
    return false;
  }

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && inlineAiControllerInstance) {
      inlineAiControllerInstance.handleKey(e);
    }
    if (handleRendererShortcut(e)) return;
    // Escape — Exit Zen Mode
    if (e.key === 'Escape' && zenMode.active) {
      zenMode.deactivate();
    }
  });

  // Initialize CodeMirror for the initial tab (tab 1)
  const initialEditorContainer = document.getElementById('editor-cm-1');
  if (initialEditorContainer) {
    const tab = tabManager.tabs.get(1);
    const isDark = document.body.className.includes('dark');
    tab.editorView = createEditor(initialEditorContainer, {
      content: tab.content,
      onChange: (newContent) => {
        tab.content = newContent;
        tab.isDirty = true;
        tabManager.updatePreview(tab.id);
        tabManager.updateWordCount();
        tabManager.updateTabBar();
        if (outlinePanelContainer?._refreshOutline) outlinePanelContainer._refreshOutline();
      },
      onUpdate: (view) => {
        tabManager.updateCursorPosition(view);
        if (outlinePanelContainer?._setActiveHeading)
          outlinePanelContainer._setActiveHeading(
            view.state.doc.lineAt(view.state.selection.main.head).number
          );
      },
      isDark,
      showLineNumbers: tabManager.showLineNumbers,
    });
    attachScrollSync(tab);
  }

  // Request current theme
  ipcRenderer.send('get-theme');

  // Also send renderer-ready immediately as backup
  // This ensures we don't get stuck waiting for theme-changed
  setTimeout(() => {
    ipcRenderer.send('renderer-ready');
  }, 100);
});

// IPC event listeners
// IPC event listeners
ipcRenderer.on('file-new', () => {
  tabManager.createNewTab();
});
ipcRenderer.on('load-template-menu', (event, file) => {
  loadTemplateIntoNewTab(file);
});
ipcRenderer.on('file-opened', (event, data) => {
  // Diagnostic: check library state

  if (tabManager) {
    tabManager.openFile(data.path, data.content);
    // Deep-link from search/Q&A: scroll the editor to the matching offset.
    // openFile() loads the doc into the active tab; once it returns the
    // CodeMirror view exists and we can dispatch a selection.
    if (data && typeof data.offset === 'number' && data.offset > 0) {
      const tab = tabManager.tabs.get(tabManager.activeTabId);
      const view = tab && tab.editorView;
      if (view) {
        const docLen = view.state.doc.length;
        const pos = Math.min(data.offset, docLen);
        view.dispatch({
          selection: { anchor: pos, head: pos },
          effects: EditorView.scrollIntoView(pos, { y: 'center' }),
        });
        view.focus();
      }
    }
  } else {
    console.error('[RENDERER] tabManager not initialized!');
  }
});
ipcRenderer.on('file-save', () => {
  const currentContent = tabManager.getCurrentContent();
  const currentFilePath = tabManager.getCurrentFilePath();
  // send to main process which will save or trigger save-as dialog
  ipcRenderer.send('save-current-file', {
    filePath: currentFilePath,
    content: currentContent,
  });
});
ipcRenderer.on('get-content-for-save', (event, filePath) => {
  const currentContent = tabManager.getCurrentContent();
  ipcRenderer.send('save-file', {
    path: filePath,
    content: currentContent,
  });
  // Update the active tab's file path and title after save-as
  const tab = tabManager.tabs.get(tabManager.activeTabId);
  if (tab) {
    tab.filePath = filePath;
    tab.originalContent = currentContent;
    tab.isDirty = false;
    tab.title = filePath.split(/[/\\]/).pop();
    tabManager.updateTabBar();
    tabManager.updateFilePath();
    tabManager.updateBreadcrumb();

    // Buffer is now on disk at its real path — clear the crash-recovery
    // autosave entry so we don't offer to "recover" what was just saved.
    autosaveController.clearForDocPath(filePath).catch(() => {});
  }
});
ipcRenderer.on('get-content-for-spreadsheet', (event, format) => {
  const currentContent = tabManager.getCurrentContent();
  ipcRenderer.send('export-spreadsheet', {
    content: currentContent,
    format,
  });
});
ipcRenderer.on('toggle-preview', () => {
  tabManager.isPreviewVisible = !tabManager.isPreviewVisible;
  tabManager.updatePreviewVisibility();
});
ipcRenderer.on('toggle-find', () => {
  if (window.modals.findModal.isOpen()) {
    window.modals.findModal.close();
  } else {
    window.modals.findModal.open();
    document.getElementById('find-input').focus();
  }
});
/**
 * Switch the active theme by toggling the `disabled` attribute on the
 * preloaded `<link id="theme-<id>">` tags injected by src/index.html.
 * Preloading all themes at startup avoids a network roundtrip on every
 * switch; toggling `disabled` is a sub-millisecond DOM mutation that the
 * browser applies on the next style-recalc. We keep `body.className` set
 * to `theme-<id>` so any legacy rule (and the `_base.css`-style helpers)
 * that depend on the body class still match.
 */
function applyThemeByLinkToggle(id) {
  const all = document.querySelectorAll('link[id^="theme-"]');
  let activeLinkId = null;
  // First pass: scan for a matching link
  for (const link of all) {
    if (link.id === `theme-${id}`) activeLinkId = link.id;
  }
  if (activeLinkId !== null) {
    // Target found: ensure exactly the target is enabled; all others disabled
    for (const link of all) {
      link.disabled = link.id !== activeLinkId;
    }
  }
  // No target found: short-circuit — leave all link disabled states untouched
  // Preserve non-theme body classes (mono-*, zen-mode, etc.).
  document.body.classList.forEach((cls) => {
    if (cls.startsWith('theme-')) document.body.classList.remove(cls);
  });
  document.body.classList.add(`theme-${id}`);
  return activeLinkId;
}

ipcRenderer.on('app-theme-changed', (_event, payload) => {
  const resolved =
    payload && typeof payload === 'object' ? payload.resolved : payload || 'light';
  document.body.dataset.appTheme = resolved === 'dark' ? 'dark' : 'light';
});

ipcRenderer.on('theme-changed', (event, theme) => {
  applyThemeByLinkToggle(theme);

  // After theme is applied, wait for next frame then signal renderer is ready
  // This ensures complete UI initialization before files are opened
  requestAnimationFrame(() => {
    ipcRenderer.send('renderer-ready');
  });
});

// Undo/Redo handlers — delegate to CodeMirror's built-in history
ipcRenderer.on('undo', () => {
  if (tabManager) {
    const tab = tabManager.tabs.get(tabManager.activeTabId);
    if (tab?.editorView) {
      undo(tab.editorView);
    }
  }
});
ipcRenderer.on('redo', () => {
  if (tabManager) {
    const tab = tabManager.tabs.get(tabManager.activeTabId);
    if (tab?.editorView) {
      redo(tab.editorView);
    }
  }
});

// Custom Preview CSS event handlers and trigger helpers
function applyCustomPreviewCSS(cssContent) {
  let styleTag = document.getElementById('custom-preview-style');
  if (!styleTag) {
    styleTag = document.createElement('style');
    styleTag.id = 'custom-preview-style';
    document.head.appendChild(styleTag);
  }
  const scopedCSS = scopeCSS(cssContent, '.preview-content');
  styleTag.textContent = scopedCSS;
}
async function triggerLoadCustomCSS() {
  try {
    const result = await window.electronAPI.invoke('select-custom-css');
    if (result) {
      localStorage.setItem('customPreviewCSSPath', result.path);
      localStorage.setItem('customPreviewCSSContent', result.content);
      applyCustomPreviewCSS(result.content);
      notifyUser('Custom preview stylesheet applied successfully.', 'success');
    }
  } catch (err) {
    console.error('[RENDERER] Error loading custom CSS:', err);
    notifyUser('Failed to load custom CSS stylesheet.', 'error');
  }
}
function triggerClearCustomCSS() {
  localStorage.removeItem('customPreviewCSSPath');
  localStorage.removeItem('customPreviewCSSContent');
  const styleTag = document.getElementById('custom-preview-style');
  if (styleTag) {
    styleTag.remove();
  }
  notifyUser('Custom preview stylesheet cleared.', 'info');
}
ipcRenderer.on('load-custom-css', triggerLoadCustomCSS);
ipcRenderer.on('clear-custom-css', triggerClearCustomCSS);

// Font size adjustment
let currentFontSize = parseInt(localStorage.getItem('fontSize')) || 15;
function updateFontSizes(size) {
  const editors = document.querySelectorAll('.cm-editor');
  const previews = document.querySelectorAll('#preview, .preview-content');
  editors.forEach((editor) => {
    editor.style.fontSize = `${size}px`;
  });
  previews.forEach((preview) => {
    preview.style.fontSize = `${size}px`;
  });
  localStorage.setItem('fontSize', size);
}

// Apply saved font size on load
updateFontSizes(currentFontSize);
ipcRenderer.on('adjust-font-size', (event, action) => {
  if (action === 'increase' && currentFontSize < 24) {
    currentFontSize++;
  } else if (action === 'decrease' && currentFontSize > 10) {
    currentFontSize--;
  } else if (action === 'reset') {
    currentFontSize = 15;
  }
  updateFontSizes(currentFontSize);
});

// Print preview request handlers - open print preview dialog
ipcRenderer.on('print-preview', () => {
  openPrintPreviewDialog();
});
ipcRenderer.on('print-preview-styled', () => {
  openPrintPreviewDialog();
});
function openPrintPreviewDialog() {
  const activeTabId = tabManager ? tabManager.activeTabId : 1;
  const previewContent = document.getElementById(`preview-${activeTabId}`);
  if (!previewContent || !previewContent.innerHTML.trim()) {
    notifyUser(
      'Nothing to print. Create or open a document and keep the preview visible.',
      'warning'
    );
    return;
  }
  let printPreviewInstance = window.__printPreview;
  if (!printPreviewInstance) {
    const PrintPreviewClass = getPrintPreview();
    printPreviewInstance = new PrintPreviewClass(
      window.__monospaceSettings || { monospaceFont: 'jetbrains-mono', monospaceLigatures: false }
    );
    window.__printPreview = printPreviewInstance;
  }
  printPreviewInstance.open(previewContent.innerHTML);
}

// Export Dialog functionality
let currentExportFormat = null;
ipcRenderer.on('show-export-dialog', (event, format) => {
  currentExportFormat = format;
  showExportDialog(format);
});
function showExportDialog(format, options = {}) {
  const dialog = document.getElementById('export-dialog');
  const title = document.getElementById('export-dialog-title');
  if (!dialog) {
    console.error('Export dialog element not found!');
    return;
  }
  title.textContent = `Export as ${format.toUpperCase()}`;
  dialog.setAttribute('data-format', format);
  dialog.dataset.mode = options.mode || 'export';
  window.modals.exportModal.open();

  // Initialize form values
  initializeExportForm(format);

  // Populate the preset dropdown from the main-process store
  refreshExportPresets();
}
function hideExportDialog() {
  window.modals.exportModal.close();
  currentExportFormat = null;
}
function initializeExportForm(format) {
  // Reset advanced export toggle to unchecked
  const advancedToggle = document.getElementById('advanced-export-toggle');
  const advancedOptions = document.getElementById('advanced-export-options');
  advancedToggle.checked = false;
  advancedOptions.classList.add('hidden');

  // Reset form to defaults
  document.getElementById('export-template').value = 'default';
  document.getElementById('custom-template-path').classList.add('hidden');
  document.getElementById('template-file-input').classList.add('hidden');

  // Clear metadata fields
  const metadataFields = document.querySelectorAll('.metadata-field');
  metadataFields.forEach((field, index) => {
    if (index < 4) {
      // Keep first 4 default fields
      field.querySelector('.metadata-key').value =
        ['title', 'author', 'date', 'subject'][index] || '';
      field.querySelector('.metadata-value').value = '';
    } else {
      field.remove(); // Remove additional fields
    }
  });

  // Reset checkboxes and other fields
  document.getElementById('export-toc').checked = false;
  document.getElementById('export-number-sections').checked = false;
  document.getElementById('export-citeproc').checked = false;
  document.getElementById('export-toc-depth').value = 3;

  // Toggle and reset PDF-specific fields
  const pdfOnly = document.querySelector('.pdf-only');
  if (pdfOnly) {
    pdfOnly.classList.toggle('hidden', format !== 'pdf');
  }
  if (format === 'pdf') {
    document.getElementById('pdf-engine').value = 'xelatex';
    document.getElementById('pdf-geometry').value = 'margin=1in';
    document.getElementById('custom-geometry').classList.add('hidden');
  }

  // Export theme picker: shown for the formats that support theming; options
  // come straight from the shared theme definitions (labels + descriptions)
  const themeRow = document.getElementById('export-theme-row');
  const themeSelect = document.getElementById('export-theme');
  if (themeRow && themeSelect) {
    const themeable = format === 'pdf' || format === 'docx' || format === 'html';
    themeRow.classList.toggle('hidden', !themeable);
    if (themeSelect.options.length === 0) {
      const { listThemes } = require('./main/ExportThemes');
      for (const theme of listThemes()) {
        const option = document.createElement('option');
        option.value = theme.id;
        option.textContent = theme.label;
        option.title = theme.description;
        themeSelect.appendChild(option);
      }
    }
    themeSelect.value = 'default';
  }

  // Toggle and reset Reveal.js-specific fields
  const revealjsOnly = document.querySelector('.revealjs-only');
  if (revealjsOnly) {
    revealjsOnly.classList.toggle('hidden', format !== 'revealjs');
  }
  const revealTheme = document.getElementById('reveal-theme');
  if (revealTheme) revealTheme.value = 'black';
  const revealTransition = document.getElementById('reveal-transition');
  if (revealTransition) revealTransition.value = 'slide';
  const revealSpeed = document.getElementById('reveal-speed');
  if (revealSpeed) revealSpeed.value = 'default';
  const revealSlideNumber = document.getElementById('reveal-slide-number');
  if (revealSlideNumber) revealSlideNumber.checked = false;
  const revealControls = document.getElementById('reveal-controls');
  if (revealControls) revealControls.checked = true;
  const revealProgress = document.getElementById('reveal-progress');
  if (revealProgress) revealProgress.checked = true;
  const revealHistory = document.getElementById('reveal-history');
  if (revealHistory) revealHistory.checked = true;
  const revealCenter = document.getElementById('reveal-center');
  if (revealCenter) revealCenter.checked = true;

  // Clear bibliography fields
  document.getElementById('bibliography-file').value = '';
  document.getElementById('csl-file').value = '';

  // Request current page settings from main process and apply them
  ipcRenderer.send('get-page-settings');
}
function collectExportOptions() {
  const advancedMode = document.getElementById('advanced-export-toggle').checked;
  const options = {};
  if (advancedMode) {
    // Collect advanced options
    options.template = document.getElementById('export-template').value;
    options.metadata = {};
    options.variables = {};
    options.toc = document.getElementById('export-toc').checked;
    options.tocDepth = document.getElementById('export-toc-depth').value;
    options.numberSections = document.getElementById('export-number-sections').checked;
    options.citeproc = document.getElementById('export-citeproc').checked;
  } else {
    // Collect basic options only
    options.template = 'default';
    options.metadata = {};
    options.variables = {};
    options.toc = document.getElementById('basic-toc').checked;
    options.tocDepth = 3;
    options.numberSections = document.getElementById('basic-number-sections').checked;
    options.citeproc = false;
  }
  if (advancedMode) {
    // Collect custom template path
    if (options.template === 'custom') {
      options.template = document.getElementById('custom-template-path').value.trim();
    }

    // Collect metadata
    const metadataFields = document.querySelectorAll('.metadata-field');
    metadataFields.forEach((field) => {
      const key = field.querySelector('.metadata-key').value.trim();
      const value = field.querySelector('.metadata-value').value.trim();
      if (key && value) {
        options.metadata[key] = value;
      }
    });

    // PDF-specific options
    if (currentExportFormat === 'pdf') {
      options.pdfEngine = document.getElementById('pdf-engine').value;
      const geometrySelect = document.getElementById('pdf-geometry');
      if (geometrySelect.value === 'custom') {
        options.geometry = document.getElementById('custom-geometry').value.trim() || 'margin=1in';
      } else {
        options.geometry = geometrySelect.value;
      }
    }

    // Reveal.js-specific options
    if (currentExportFormat === 'revealjs') {
      options.revealTheme = document.getElementById('reveal-theme').value;
      options.revealTransition = document.getElementById('reveal-transition').value;
      options.revealTransitionSpeed = document.getElementById('reveal-speed').value;
      options.revealSlideNumber = document.getElementById('reveal-slide-number').checked;
      options.revealControls = document.getElementById('reveal-controls').checked;
      options.revealProgress = document.getElementById('reveal-progress').checked;
      options.revealHistory = document.getElementById('reveal-history').checked;
      options.revealCenter = document.getElementById('reveal-center').checked;
    }

    // Bibliography
    const bibFile = document.getElementById('bibliography-file').value.trim();
    const cslFile = document.getElementById('csl-file').value.trim();
    if (bibFile) options.bibliography = bibFile;
    if (cslFile) options.csl = cslFile;
  } else {
    // Basic mode - set default PDF options if needed
    if (currentExportFormat === 'pdf') {
      options.pdfEngine = 'xelatex';
      options.geometry = 'margin=1in';
    } else if (currentExportFormat === 'revealjs') {
      options.revealTheme = 'black';
      options.revealTransition = 'slide';
      options.revealTransitionSpeed = 'default';
      options.revealSlideNumber = false;
      options.revealControls = true;
      options.revealProgress = true;
      options.revealHistory = true;
      options.revealCenter = true;
    }
  }

  // Export theme is available in basic mode too (PDF + DOCX + HTML)
  const themeSelect = document.getElementById('export-theme');
  if (
    themeSelect &&
    (currentExportFormat === 'pdf' || currentExportFormat === 'docx' || currentExportFormat === 'html')
  ) {
    options.theme = themeSelect.value || 'default';
  }

  // Collect page size and orientation (always collected, from basic options)
  const pageSize = document.getElementById('page-size').value;
  const pageOrientation = document.getElementById('page-orientation').value;
  const customWidth = document.getElementById('custom-width').value.trim();
  const customHeight = document.getElementById('custom-height').value.trim();

  // Send page settings to main process
  ipcRenderer.send('update-page-settings', {
    size: pageSize,
    orientation: pageOrientation,
    customWidth: customWidth || null,
    customHeight: customHeight || null,
  });
  return options;
}

// Export Presets — the preset dropdown / "Save as preset" logic lives in
// src/renderer/export-presets.js; presets are persisted by the main process
// in settings.json (get-export-presets / save-export-preset /
// delete-export-preset invoke channels), replacing the earlier
// localStorage-only export profiles.

// Event listeners for export dialog
document.addEventListener('DOMContentLoaded', () => {
  // Template selection
  document.getElementById('export-template').addEventListener('change', (e) => {
    const customPath = document.getElementById('custom-template-path');
    const fileInput = document.getElementById('template-file-input');
    const isCustom = e.target.value === 'custom';
    customPath.classList.toggle('hidden', !isCustom);
    fileInput.classList.toggle('hidden', !isCustom);
    if (!isCustom) {
      customPath.value = '';
    }
  });

  // Advanced export toggle
  document.getElementById('advanced-export-toggle').addEventListener('change', (e) => {
    const advancedOptions = document.getElementById('advanced-export-options');
    if (e.target.checked) {
      advancedOptions.classList.remove('hidden');
      // Scroll the advanced options into view after they become visible
      setTimeout(() => {
        advancedOptions.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
        });
      }, 100);
    } else {
      advancedOptions.classList.add('hidden');
    }
  });

  // Template file input
  document.getElementById('template-file-input').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) {
      document.getElementById('custom-template-path').value = getFilePath(file);
    }
  });

  // PDF geometry selection
  document.getElementById('pdf-geometry').addEventListener('change', (e) => {
    const customGeometry = document.getElementById('custom-geometry');
    customGeometry.classList.toggle('hidden', e.target.value !== 'custom');
  });

  // Page size selection - show/hide custom size inputs
  document.getElementById('page-size').addEventListener('change', (e) => {
    const customPageSize = document.getElementById('custom-page-size');
    customPageSize.classList.toggle('hidden', e.target.value !== 'custom');
  });

  // Load saved page settings on startup
  ipcRenderer.send('get-page-settings');

  // Handle page settings data (can be called multiple times)
  ipcRenderer.on('page-settings-data', (event, settings) => {
    if (settings) {
      const pageSizeEl = document.getElementById('page-size');
      const pageOrientationEl = document.getElementById('page-orientation');
      const customPageSizeEl = document.getElementById('custom-page-size');
      const customWidthEl = document.getElementById('custom-width');
      const customHeightEl = document.getElementById('custom-height');
      if (pageSizeEl) pageSizeEl.value = settings.size || 'a4';
      if (pageOrientationEl) pageOrientationEl.value = settings.orientation || 'portrait';
      if (customWidthEl && settings.customWidth) {
        customWidthEl.value = settings.customWidth;
      }
      if (customHeightEl && settings.customHeight) {
        customHeightEl.value = settings.customHeight;
      }

      // Show custom inputs if size is custom
      if (customPageSizeEl) {
        customPageSizeEl.classList.toggle('hidden', settings.size !== 'custom');
      }
    }
  });

  // Export Preset controls (dropdown, per-row delete, save-as-preset)
  initExportPresets({ notify: notifyUser });

  // Batch conversion recipe controls (dropdown, save, delete). Advanced
  // options live in `currentBatchOptions` (captured from the export dialog's
  // batch-options mode), so the recipe UI reads/writes through these hooks.
  initBatchRecipes({
    notify: notifyUser,
    getOptions: () => currentBatchOptions,
    setOptions: (options) => {
      currentBatchOptions = options;
    },
  });

  // Add metadata field
  document.getElementById('add-metadata-field').addEventListener('click', () => {
    const container = document.querySelector('.metadata-container');
    const newField = document.createElement('div');
    newField.className = 'metadata-field';
    newField.innerHTML = `
            <input type="text" placeholder="key" class="metadata-key">
            <input type="text" placeholder="value" class="metadata-value">
        `;
    container.appendChild(newField);
  });

  // Browse bibliography
  document.getElementById('browse-bibliography').addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.bib,.yaml,.yml,.json';
    input.onchange = (e) => {
      const file = e.target.files[0];
      if (file) {
        document.getElementById('bibliography-file').value = getFilePath(file);
      }
    };
    input.click();
  });

  // Browse CSL
  document.getElementById('browse-csl').addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csl';
    input.onchange = (e) => {
      const file = e.target.files[0];
      if (file) {
        document.getElementById('csl-file').value = getFilePath(file);
      }
    };
    input.click();
  });

  // Dialog close buttons
  document.getElementById('export-dialog-close').addEventListener('click', hideExportDialog);
  document.getElementById('export-cancel').addEventListener('click', hideExportDialog);

  // Export confirm
  document.getElementById('export-confirm').addEventListener('click', () => {
    const options = collectExportOptions();
    const dialog = document.getElementById('export-dialog');
    if (dialog && dialog.dataset.mode === 'batch-options') {
      // Opened from Batch → Advanced Export Options: capture options only.
      currentBatchOptions = options;
      hideExportDialog();
      return;
    }
    ipcRenderer.send('export-with-options', {
      format: currentExportFormat,
      options: options,
    });
    hideExportDialog();
  });
});

// Batch Conversion Dialog functionality
let currentBatchOptions = {};
ipcRenderer.on('show-batch-dialog', () => {
  showBatchDialog();
});

// Universal Converter dialog handlers
ipcRenderer.on('show-universal-converter-dialog', () => {
  showUniversalConverterDialog();
});

// Batch converter menu items - open universal converter with batch mode and correct tool
ipcRenderer.on('show-batch-converter', (event, type) => {
  if (type === 'pdf') {
    // Task 22: the PDF batch menu item now also offers bulk PDF operations
    // (watermark/compress/rotate/...). Format conversion stays the default and
    // is delegated to the pre-existing universal-converter batch flow.
    showPdfBatchDialog({ onConvertFormat: () => openUniversalConverterBatch('pdf') });
    return;
  }
  openUniversalConverterBatch(type);
});
function openUniversalConverterBatch(type) {
  showUniversalConverterDialog();
  // Map batch type to the appropriate tool
  const toolMap = {
    image: 'imagemagick',
    audio: 'ffmpeg',
    video: 'ffmpeg',
    pdf: 'libreoffice',
  };
  const tool = toolMap[type] || 'libreoffice';
  const toolSelect = document.getElementById('converter-tool');
  if (toolSelect) {
    toolSelect.value = tool;
    updateConverterFormats(tool);
  }
  // Enable batch mode
  const batchToggle = document.getElementById('converter-batch-mode');
  if (batchToggle) {
    batchToggle.checked = true;
    batchToggle.dispatchEvent(new Event('change'));
  }
}
ipcRenderer.on('conversion-status', (event, status) => {
  document.getElementById('converter-status').textContent = status;
});
ipcRenderer.on('conversion-complete', (event, result) => {
  document.getElementById('converter-progress').classList.add('hidden');
  if (result.success) {
    window.modals.converterModal.close();
  }
});
ipcRenderer.on('batch-progress', (event, progress) => {
  updateBatchProgress(progress);
});
ipcRenderer.on('folder-selected', (event, { type, path }) => {
  if (type === 'input') {
    document.getElementById('batch-input-folder').value = path;
    validateBatchForm();
  } else if (type === 'output') {
    document.getElementById('batch-output-folder').value = path;
    validateBatchForm();
  } else if (type === 'converter-batch-input') {
    document.getElementById('converter-batch-input-folder').value = path;
  } else if (type === 'converter-batch-output') {
    document.getElementById('converter-batch-output-folder').value = path;
  }
});
function showBatchDialog() {
  window.modals.batchModal.open();

  // Reset form
  document.getElementById('batch-input-folder').value = '';
  document.getElementById('batch-output-folder').value = '';
  document.getElementById('batch-format').value = 'html';
  document.getElementById('batch-include-subfolders').checked = true;
  document.getElementById('batch-progress').classList.add('hidden');
  document.getElementById('batch-start').disabled = true;
  currentBatchOptions = {
    template: 'default',
    metadata: {},
    variables: {},
    toc: false,
    tocDepth: 3,
    numberSections: false,
    citeproc: false,
  };

  // Reset the recipe dropdown to "Custom / no recipe" and reload recipes from
  // the main-process store so recipes saved in another dialog are visible.
  refreshBatchRecipes({ preserveSelection: false });
}
function hideBatchDialog() {
  window.modals.batchModal.close();
}
function updateBatchProgress(progress) {
  const progressSection = document.getElementById('batch-progress');
  const progressFill = document.getElementById('batch-progress-fill');
  const progressText = document.getElementById('batch-progress-text');
  const progressCount = document.getElementById('batch-progress-count');
  const startButton = document.getElementById('batch-start');
  progressSection.classList.remove('hidden');
  const percentage = Math.round((progress.completed / progress.total) * 100);
  progressFill.style.width = `${percentage}%`;
  if (progress.completed === progress.total) {
    progressText.textContent = 'Conversion complete!';
    if (startButton) startButton.disabled = false;
  } else {
    progressText.textContent = `Processing: ${progress.currentFile}`;
  }
  progressCount.textContent = `${progress.completed} / ${progress.total}`;
}
function validateBatchForm() {
  const inputFolder = document.getElementById('batch-input-folder').value.trim();
  const outputFolder = document.getElementById('batch-output-folder').value.trim();
  const startButton = document.getElementById('batch-start');
  startButton.disabled = !inputFolder || !outputFolder;
}

// Event listeners for batch dialog
document.addEventListener('DOMContentLoaded', () => {
  // Browse input folder
  document.getElementById('browse-input-folder').addEventListener('click', () => {
    ipcRenderer.send('select-folder', 'input');
  });

  // Browse output folder
  document.getElementById('browse-output-folder').addEventListener('click', () => {
    ipcRenderer.send('select-folder', 'output');
  });

  // Show advanced options
  document.getElementById('batch-show-options').addEventListener('click', () => {
    const format = document.getElementById('batch-format').value;
    currentExportFormat = format;
    showExportDialog(format, { mode: 'batch-options' });
  });

  // Dialog close buttons
  document.getElementById('batch-dialog-close').addEventListener('click', hideBatchDialog);
  document.getElementById('batch-cancel').addEventListener('click', hideBatchDialog);

  // Start batch conversion
  document.getElementById('batch-start').addEventListener('click', () => {
    const inputFolder = document.getElementById('batch-input-folder').value.trim();
    const outputFolder = document.getElementById('batch-output-folder').value.trim();
    const format = document.getElementById('batch-format').value;
    if (!inputFolder || !outputFolder) {
      return;
    }

    // Use current export options from advanced dialog if they were set
    const options = currentBatchOptions;
    const includeSubfolders = document.getElementById('batch-include-subfolders').checked;

    // Start batch conversion
    ipcRenderer.send('batch-convert', {
      inputFolder,
      outputFolder,
      format,
      options,
      includeSubfolders,
    });

    // Show progress
    document.getElementById('batch-progress').classList.remove('hidden');
    document.getElementById('batch-start').disabled = true;
  });

  // Input validation
  document.getElementById('batch-input-folder').addEventListener('input', validateBatchForm);
  document.getElementById('batch-output-folder').addEventListener('input', validateBatchForm);
});

// Universal File Converter Dialog Functions
let converterFilePath = '';

// Format definitions for each converter
const converterFormats = {
  libreoffice: {
    input: [
      {
        value: 'docx',
        label: 'Word Document (DOCX)',
      },
      {
        value: 'doc',
        label: 'Word 97-2003 (DOC)',
      },
      {
        value: 'odt',
        label: 'OpenDocument Text (ODT)',
      },
      {
        value: 'rtf',
        label: 'Rich Text Format (RTF)',
      },
      {
        value: 'txt',
        label: 'Plain Text (TXT)',
      },
      {
        value: 'html',
        label: 'HTML Document',
      },
      {
        value: 'htm',
        label: 'HTM Document',
      },
      {
        value: 'xlsx',
        label: 'Excel Spreadsheet (XLSX)',
      },
      {
        value: 'xls',
        label: 'Excel 97-2003 (XLS)',
      },
      {
        value: 'ods',
        label: 'OpenDocument Spreadsheet (ODS)',
      },
      {
        value: 'csv',
        label: 'Comma Separated Values (CSV)',
      },
      {
        value: 'pptx',
        label: 'PowerPoint (PPTX)',
      },
      {
        value: 'ppt',
        label: 'PowerPoint 97-2003 (PPT)',
      },
      {
        value: 'odp',
        label: 'OpenDocument Presentation (ODP)',
      },
    ],
    output: [
      {
        value: 'pdf',
        label: 'PDF Document',
      },
      {
        value: 'docx',
        label: 'Word Document (DOCX)',
      },
      {
        value: 'doc',
        label: 'Word 97-2003 (DOC)',
      },
      {
        value: 'odt',
        label: 'OpenDocument Text (ODT)',
      },
      {
        value: 'rtf',
        label: 'Rich Text Format (RTF)',
      },
      {
        value: 'txt',
        label: 'Plain Text (TXT)',
      },
      {
        value: 'html',
        label: 'HTML Document',
      },
      {
        value: 'xlsx',
        label: 'Excel Spreadsheet (XLSX)',
      },
      {
        value: 'xls',
        label: 'Excel 97-2003 (XLS)',
      },
      {
        value: 'ods',
        label: 'OpenDocument Spreadsheet (ODS)',
      },
      {
        value: 'csv',
        label: 'CSV',
      },
      {
        value: 'pptx',
        label: 'PowerPoint (PPTX)',
      },
      {
        value: 'ppt',
        label: 'PowerPoint 97-2003 (PPT)',
      },
      {
        value: 'odp',
        label: 'OpenDocument Presentation (ODP)',
      },
    ],
  },
  imagemagick: {
    input: [
      {
        value: 'jpg',
        label: 'JPEG Image (JPG)',
      },
      {
        value: 'jpeg',
        label: 'JPEG Image (JPEG)',
      },
      {
        value: 'png',
        label: 'PNG Image',
      },
      {
        value: 'gif',
        label: 'GIF Image',
      },
      {
        value: 'bmp',
        label: 'Bitmap Image (BMP)',
      },
      {
        value: 'tiff',
        label: 'TIFF Image',
      },
      {
        value: 'tif',
        label: 'TIF Image',
      },
      {
        value: 'webp',
        label: 'WebP Image',
      },
      {
        value: 'svg',
        label: 'SVG Vector Image',
      },
      {
        value: 'ico',
        label: 'Icon File (ICO)',
      },
      {
        value: 'psd',
        label: 'Photoshop (PSD)',
      },
      {
        value: 'raw',
        label: 'RAW Image',
      },
      {
        value: 'cr2',
        label: 'Canon RAW (CR2)',
      },
      {
        value: 'nef',
        label: 'Nikon RAW (NEF)',
      },
      {
        value: 'heic',
        label: 'HEIC Image',
      },
      {
        value: 'avif',
        label: 'AVIF Image',
      },
    ],
    output: [
      {
        value: 'jpg',
        label: 'JPEG Image (JPG)',
      },
      {
        value: 'png',
        label: 'PNG Image',
      },
      {
        value: 'gif',
        label: 'GIF Image',
      },
      {
        value: 'bmp',
        label: 'Bitmap Image (BMP)',
      },
      {
        value: 'tiff',
        label: 'TIFF Image',
      },
      {
        value: 'webp',
        label: 'WebP Image',
      },
      {
        value: 'svg',
        label: 'SVG Vector Image',
      },
      {
        value: 'ico',
        label: 'Icon File (ICO)',
      },
      {
        value: 'pdf',
        label: 'PDF Document',
      },
      {
        value: 'eps',
        label: 'EPS Vector',
      },
      {
        value: 'ps',
        label: 'PostScript',
      },
      {
        value: 'avif',
        label: 'AVIF Image',
      },
    ],
  },
  ffmpeg: {
    input: [
      {
        value: 'mp4',
        label: 'MP4 Video',
      },
      {
        value: 'avi',
        label: 'AVI Video',
      },
      {
        value: 'mov',
        label: 'MOV Video (QuickTime)',
      },
      {
        value: 'mkv',
        label: 'MKV Video (Matroska)',
      },
      {
        value: 'wmv',
        label: 'WMV Video (Windows Media)',
      },
      {
        value: 'flv',
        label: 'FLV Video (Flash)',
      },
      {
        value: 'webm',
        label: 'WebM Video',
      },
      {
        value: 'mpeg',
        label: 'MPEG Video',
      },
      {
        value: 'mpg',
        label: 'MPG Video',
      },
      {
        value: 'm4v',
        label: 'M4V Video',
      },
      {
        value: 'mp3',
        label: 'MP3 Audio',
      },
      {
        value: 'wav',
        label: 'WAV Audio',
      },
      {
        value: 'ogg',
        label: 'OGG Audio',
      },
      {
        value: 'flac',
        label: 'FLAC Audio',
      },
      {
        value: 'aac',
        label: 'AAC Audio',
      },
      {
        value: 'm4a',
        label: 'M4A Audio',
      },
      {
        value: 'wma',
        label: 'WMA Audio',
      },
    ],
    output: [
      {
        value: 'mp4',
        label: 'MP4 Video',
      },
      {
        value: 'avi',
        label: 'AVI Video',
      },
      {
        value: 'mov',
        label: 'MOV Video (QuickTime)',
      },
      {
        value: 'mkv',
        label: 'MKV Video (Matroska)',
      },
      {
        value: 'webm',
        label: 'WebM Video',
      },
      {
        value: 'mpeg',
        label: 'MPEG Video',
      },
      {
        value: 'gif',
        label: 'Animated GIF',
      },
      {
        value: 'mp3',
        label: 'MP3 Audio',
      },
      {
        value: 'wav',
        label: 'WAV Audio',
      },
      {
        value: 'ogg',
        label: 'OGG Audio',
      },
      {
        value: 'flac',
        label: 'FLAC Audio',
      },
      {
        value: 'aac',
        label: 'AAC Audio',
      },
      {
        value: 'm4a',
        label: 'M4A Audio',
      },
    ],
  },
  pandoc: {
    input: [
      {
        value: 'md',
        label: 'Markdown (MD)',
      },
      {
        value: 'markdown',
        label: 'Markdown',
      },
      {
        value: 'html',
        label: 'HTML Document',
      },
      {
        value: 'docx',
        label: 'Word Document (DOCX)',
      },
      {
        value: 'odt',
        label: 'OpenDocument Text (ODT)',
      },
      {
        value: 'rtf',
        label: 'Rich Text Format (RTF)',
      },
      {
        value: 'tex',
        label: 'LaTeX Document',
      },
      {
        value: 'latex',
        label: 'LaTeX',
      },
      {
        value: 'epub',
        label: 'EPUB eBook',
      },
      {
        value: 'rst',
        label: 'reStructuredText (RST)',
      },
      {
        value: 'textile',
        label: 'Textile',
      },
      {
        value: 'org',
        label: 'Org Mode',
      },
      {
        value: 'mediawiki',
        label: 'MediaWiki',
      },
      {
        value: 'docbook',
        label: 'DocBook XML',
      },
    ],
    output: [
      {
        value: 'html',
        label: 'HTML Document',
      },
      {
        value: 'pdf',
        label: 'PDF Document',
      },
      {
        value: 'docx',
        label: 'Word Document (DOCX)',
      },
      {
        value: 'odt',
        label: 'OpenDocument Text (ODT)',
      },
      {
        value: 'rtf',
        label: 'Rich Text Format (RTF)',
      },
      {
        value: 'epub',
        label: 'EPUB eBook',
      },
      {
        value: 'latex',
        label: 'LaTeX Document',
      },
      {
        value: 'md',
        label: 'Markdown (MD)',
      },
      {
        value: 'rst',
        label: 'reStructuredText (RST)',
      },
      {
        value: 'textile',
        label: 'Textile',
      },
      {
        value: 'org',
        label: 'Org Mode',
      },
      {
        value: 'mediawiki',
        label: 'MediaWiki',
      },
      {
        value: 'docbook',
        label: 'DocBook XML',
      },
      {
        value: 'pptx',
        label: 'PowerPoint (PPTX)',
      },
    ],
  },
};
function resetConverterDialog() {
  converterFilePath = '';
  const filePathInput = document.getElementById('converter-file-path');
  if (filePathInput) filePathInput.value = '';
  const toolSelect = document.getElementById('converter-tool');
  if (toolSelect) toolSelect.value = 'libreoffice';

  const batchToggle = document.getElementById('converter-batch-mode');
  if (batchToggle) {
    batchToggle.checked = false;
    batchToggle.dispatchEvent(new Event('change'));
  }
  document.getElementById('converter-batch-options')?.classList.add('hidden');
  const singleFileSection = document
    .getElementById('converter-file-path')
    ?.closest('.export-section');
  if (singleFileSection) singleFileSection.style.display = '';

  const advancedToggle = document.getElementById('converter-advanced-toggle');
  if (advancedToggle) {
    advancedToggle.checked = false;
    advancedToggle.dispatchEvent(new Event('change'));
  }
  document.getElementById('converter-advanced-options')?.classList.add('hidden');

  document.getElementById('converter-progress')?.classList.add('hidden');
  const statusText = document.getElementById('converter-status');
  if (statusText) statusText.textContent = '';

  updateConverterFormats('libreoffice');
}
function showUniversalConverterDialog() {
  resetConverterDialog();
  window.modals.converterModal.open();
}
function updateConverterFormats(tool) {
  const fromSelect = document.getElementById('converter-from');
  const toSelect = document.getElementById('converter-to');
  const helpText = document.getElementById('converter-tool-help');

  // Clear existing options
  fromSelect.innerHTML = '';
  toSelect.innerHTML = '';

  // Get formats for selected tool
  const formats = converterFormats[tool];
  if (formats) {
    // Populate input formats
    formats.input.forEach((format) => {
      const option = document.createElement('option');
      option.value = format.value;
      option.textContent = format.label;
      fromSelect.appendChild(option);
    });

    // Populate output formats
    formats.output.forEach((format) => {
      const option = document.createElement('option');
      option.value = format.value;
      option.textContent = format.label;
      toSelect.appendChild(option);
    });

    // Update help text
    if (tool === 'libreoffice') {
      helpText.textContent = 'Documents, Spreadsheets, Presentations - Office file conversions';
    } else if (tool === 'imagemagick') {
      helpText.textContent = 'Image format conversions - JPG, PNG, GIF, TIFF, WebP, SVG, and more';
    } else if (tool === 'ffmpeg') {
      helpText.textContent = 'Video and audio conversions - MP4, AVI, MOV, MP3, WAV, and more';
    } else if (tool === 'pandoc') {
      helpText.textContent = 'Document markup conversions - Markdown, HTML, LaTeX, EPUB, and more';
    }
  }
}
function updateConverterAdvancedOptions(tool) {
  // Hide all tool-specific options
  const allOptions = document.querySelectorAll('.converter-options');
  allOptions.forEach((opt) => opt.classList.add('hidden'));

  // Show options for selected tool
  const toolOptions = document.querySelector(`.${tool}-options`);
  if (toolOptions) {
    toolOptions.classList.remove('hidden');
  }
}
function collectConverterAdvancedOptions(tool) {
  const options = {};
  const advancedMode = document.getElementById('converter-advanced-toggle').checked;
  if (!advancedMode) {
    return options;
  }

  // Tool-specific options
  if (tool === 'imagemagick') {
    options.quality = document.getElementById('imagemagick-quality').value;
    options.dpi = document.getElementById('imagemagick-dpi').value || null;
    options.resize = document.getElementById('imagemagick-resize').value || null;
    options.compression = document.getElementById('imagemagick-compression').value || null;
  } else if (tool === 'ffmpeg') {
    options.videoCodec = document.getElementById('ffmpeg-video-codec').value || null;
    options.audioCodec = document.getElementById('ffmpeg-audio-codec').value || null;
    options.bitrate = document.getElementById('ffmpeg-bitrate').value || null;
    options.preset = document.getElementById('ffmpeg-preset').value || null;
    options.framerate = document.getElementById('ffmpeg-framerate').value || null;
  } else if (tool === 'libreoffice') {
    options.quality = document.getElementById('libreoffice-quality').value || null;
    options.pageRange = document.getElementById('libreoffice-page-range').value || null;
    options.exportBookmarks = document.getElementById('libreoffice-export-bookmarks').checked;
  }
  return options;
}
document.addEventListener('DOMContentLoaded', () => {
  // Universal Converter tool change
  const converterTool = document.getElementById('converter-tool');
  if (converterTool) {
    converterTool.addEventListener('change', (e) => {
      updateConverterFormats(e.target.value);
      updateConverterAdvancedOptions(e.target.value);
    });
  }

  // Batch mode toggle
  const converterBatchMode = document.getElementById('converter-batch-mode');
  if (converterBatchMode) {
    converterBatchMode.addEventListener('change', (e) => {
      const batchOptions = document.getElementById('converter-batch-options');
      const singleFileSection = document
        .getElementById('converter-file-path')
        .closest('.export-section');
      if (e.target.checked) {
        batchOptions.classList.remove('hidden');
        singleFileSection.style.display = 'none';
      } else {
        batchOptions.classList.add('hidden');
        singleFileSection.style.display = 'block';
      }
    });
  }

  // Advanced options toggle
  const converterAdvancedToggle = document.getElementById('converter-advanced-toggle');
  if (converterAdvancedToggle) {
    converterAdvancedToggle.addEventListener('change', (e) => {
      const advancedOptions = document.getElementById('converter-advanced-options');
      if (e.target.checked) {
        advancedOptions.classList.remove('hidden');
        // Update which tool-specific options to show
        updateConverterAdvancedOptions(document.getElementById('converter-tool').value);
      } else {
        advancedOptions.classList.add('hidden');
      }
    });
  }

  // ImageMagick quality slider
  const imagemagickQuality = document.getElementById('imagemagick-quality');
  if (imagemagickQuality) {
    imagemagickQuality.addEventListener('input', (e) => {
      document.getElementById('imagemagick-quality-value').textContent = e.target.value;
    });
  }

  // Browse batch input folder
  const browseBatchInput = document.getElementById('browse-converter-batch-input');
  if (browseBatchInput) {
    browseBatchInput.addEventListener('click', () => {
      ipcRenderer.send('select-folder', 'converter-batch-input');
    });
  }

  // Browse batch output folder
  const browseBatchOutput = document.getElementById('browse-converter-batch-output');
  if (browseBatchOutput) {
    browseBatchOutput.addEventListener('click', () => {
      ipcRenderer.send('select-folder', 'converter-batch-output');
    });
  }

  // Browse for file to convert
  const browseConverterFile = document.getElementById('browse-converter-file');
  if (browseConverterFile) {
    browseConverterFile.addEventListener('click', () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '*';
      input.onchange = (e) => {
        const file = e.target.files[0];
        if (file) {
          const filePath = getFilePath(file);
          converterFilePath = filePath;
          document.getElementById('converter-file-path').value = filePath;
        }
      };
      input.click();
    });
  }

  // Universal Converter dialog close
  const converterDialogClose = document.getElementById('converter-dialog-close');
  if (converterDialogClose) {
    converterDialogClose.addEventListener('click', () => {
      window.modals.converterModal.close();
    });
  }

  // Universal Converter cancel
  const converterCancel = document.getElementById('converter-cancel');
  if (converterCancel) {
    converterCancel.addEventListener('click', () => {
      window.modals.converterModal.close();
    });
  }

  // Universal Converter convert
  const converterConvert = document.getElementById('converter-convert');
  if (converterConvert) {
    converterConvert.addEventListener('click', () => {
      const tool = document.getElementById('converter-tool').value;
      const fromFormat = document.getElementById('converter-from').value;
      const toFormat = document.getElementById('converter-to').value;
      const batchMode = document.getElementById('converter-batch-mode').checked;
      const advancedOptions = collectConverterAdvancedOptions(tool);
      if (batchMode) {
        // Batch conversion
        const inputFolder = document.getElementById('converter-batch-input-folder').value.trim();
        const outputFolder = document.getElementById('converter-batch-output-folder').value.trim();
        const includeSubfolders = document.getElementById('converter-batch-subfolders').checked;
        if (!inputFolder || !outputFolder) {
          document.getElementById('converter-progress').classList.remove('hidden');
          document.getElementById('converter-status').textContent =
            'Select both input and output folders for batch conversion.';
          return;
        }

        // Show progress
        document.getElementById('converter-progress').classList.remove('hidden');

        // Send batch conversion request
        ipcRenderer.send('universal-convert-batch', {
          tool,
          fromFormat,
          toFormat,
          inputFolder,
          outputFolder,
          includeSubfolders,
          advancedOptions,
        });
      } else {
        // Single file conversion
        const filePath = converterFilePath;
        if (!filePath) {
          document.getElementById('converter-progress').classList.remove('hidden');
          document.getElementById('converter-status').textContent = 'Select a file to convert.';
          return;
        }

        // Show progress
        document.getElementById('converter-progress').classList.remove('hidden');

        // Send single file conversion request
        ipcRenderer.send('universal-convert', {
          tool,
          fromFormat,
          toFormat,
          filePath,
          advancedOptions,
        });
      }
    });
  }
});

// IPC event listeners for recent files functionality
ipcRenderer.on('recent-files-cleared', () => {
  if (tabManager) {
    tabManager.recentFiles = [];
    localStorage.setItem('recentFiles', JSON.stringify([]));
  }
});

// ========================================
// PDF Editor Dialog Functionality
// ========================================

let currentPDFOperation = null;
let mergeFilePaths = [];

// Show PDF Editor Dialog
ipcRenderer.on('show-pdf-editor-dialog', (event, operation, openedFilePath) => {
  if (!operation) {
    // File > Open PDF sends null — legit, but log unexpected variants so
    // stray senders are traceable in the console.
    console.info('[pdf-editor] opening with default section; operation =', operation);
  }
  currentPDFOperation = operation || 'merge';
  showPDFEditorDialog(operation, openedFilePath);
});

// Show Media Operations Dialogs (Tools > Image/Audio/Video Tools...)
ipcRenderer.on('show-image-converter', () => {
  showMediaOperationsDialog('image');
});
ipcRenderer.on('show-audio-converter', () => {
  showMediaOperationsDialog('audio');
});
ipcRenderer.on('show-video-converter', () => {
  showMediaOperationsDialog('video');
});

// Show Document Compare Dialog (Tools > Document Compare)
ipcRenderer.on('show-document-compare', () => {
  const tab = tabManager?.tabs.get(tabManager.activeTabId);
  showDocumentCompareDialog({ filePath: tab?.filePath || null });
});

// Show AI Slop Checker Dialog (Tools > AI Slop Checker…)
ipcRenderer.on('show-ai-slop-checker', () => {
  openAiSlopChecker();
});

// PDF → Markdown / OCR → Markdown (PDF Editor menu)
ipcRenderer.on('pdf-to-markdown', () => runPdfToMarkdown());
ipcRenderer.on('pdf-ocr-to-markdown', () => runPdfOcrToMarkdown());

function activePdfFilePath() {
  const tab = tabManager?.tabs.get(tabManager.activeTabId);
  if (!tab || !tab.filePath) return null;
  const isPdfType = tab.type === 'pdf' || /\.pdf$/i.test(tab.filePath);
  return isPdfType ? tab.filePath : null;
}

async function savePdfMarkdown(markdown, sourcePath) {
  const pathUtil = require('path');
  const base = pathUtil.basename(sourcePath).replace(/\.pdf$/i, '') || 'document';
  const result = await ipcRenderer.invoke('save-text-file', {
    content: markdown,
    defaultName: `${base}.md`,
    title: 'Save PDF as Markdown',
    filters: [
      { name: 'Markdown', extensions: ['md', 'markdown'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  return Boolean(result && !result.canceled);
}

async function runPdfToMarkdown() {
  const pdfPath = activePdfFilePath();
  if (!pdfPath) {
    notifyUser('Open a PDF document first.', 'warning');
    return;
  }
  notifyUser('Extracting PDF text…', 'info');
  let result;
  try {
    result = await ipcRenderer.invoke('pdf:to-markdown', { inputPath: pdfPath });
  } catch (error) {
    notifyUser(`PDF extraction failed: ${error && error.message ? error.message : 'unknown error'}`, 'error');
    return;
  }
  if (!result || result.success !== true) {
    notifyUser((result && result.error) || 'PDF text extraction failed.', 'error');
    return;
  }
  const saved = await savePdfMarkdown(result.markdown || '', pdfPath);
  if (saved) notifyUser('PDF exported to Markdown.', 'success');
}

async function runPdfOcrToMarkdown() {
  const pdfPath = activePdfFilePath();
  if (!pdfPath) {
    notifyUser('Open a PDF document first.', 'warning');
    return;
  }
  const { showPromptDialog } = require('./renderer/prompt-dialog');
  const language = await showPromptDialog({
    title: 'OCR PDF to Markdown',
    label: 'Tesseract language code (e.g. eng, hin, eng+hin)',
    defaultValue: 'eng',
    placeholder: 'eng',
    confirmLabel: 'Run OCR',
  });
  if (language === null) return;
  notifyUser('Running OCR on PDF… this can take a while.', 'info');
  let result;
  try {
    result = await ipcRenderer.invoke('pdf:ocr-to-markdown', {
      inputPath: pdfPath,
      language: language.trim() || 'eng',
    });
  } catch (error) {
    notifyUser(`OCR failed: ${error && error.message ? error.message : 'unknown error'}`, 'error');
    return;
  }
  if (!result || result.success !== true) {
    notifyUser((result && result.error) || 'PDF OCR failed.', 'error');
    return;
  }
  const saved = await savePdfMarkdown(result.markdown || result.text || '', pdfPath);
  if (saved) notifyUser(`OCR complete — exported ${result.pages || 1} page(s) to Markdown.`, 'success');
}

// Show Preferences dialog (Edit > Preferences… / Ctrl+,)
ipcRenderer.on('show-preferences-dialog', () => {
  openPreferencesDialog();
});

function openPreferencesDialog() {
  const { showPreferencesDialog } = require('./renderer/preferences-dialog');
  showPreferencesDialog({
    getPreferences: () => ipcRenderer.invoke('preferences:get'),
    applyPreferences: (patch) => ipcRenderer.invoke('preferences:update', patch),
    openShortcuts: () => openShortcutsDialog(),
    openAISettings: () => {
      if (typeof window.openAISettingsModal === 'function') {
        window.openAISettingsModal();
      } else {
        notifyUser('AI Assistant settings are not available.', 'warning');
      }
    },
    openLocalModels: () => {
      if (typeof window.openLocalModelsDialogStandalone === 'function') {
        window.openLocalModelsDialogStandalone();
      } else {
        notifyUser('Local GGUF Models dialog is not available.', 'warning');
      }
    },
    openPromptLibrary: () => {
      if (typeof window.openPromptLibraryDialog === 'function') {
        window.openPromptLibraryDialog();
      } else if (typeof openPromptLibraryDialog === 'function') {
        openPromptLibraryDialog();
      } else {
        notifyUser('AI Prompt Library is not available.', 'warning');
      }
    },
    openTemplateManager: () => {
      if (typeof openTemplateManagerDialog === 'function') {
        openTemplateManagerDialog();
      } else {
        notifyUser('Template Manager is not available.', 'warning');
      }
    },
    openPluginManager: () => {
      if (typeof window.openPluginManagerDialog === 'function') {
        window.openPluginManagerDialog();
      } else {
        notifyUser('Plugin Manager is not available.', 'warning');
      }
    },
    openDiagnostics: () => {
      if (typeof openDiagnosticsDialog === 'function') {
        openDiagnosticsDialog();
      } else {
        notifyUser('Diagnostics & Error Reports dialog is not available.', 'warning');
      }
    },
    getBackupStatus: () => ipcRenderer.invoke('backup:status'),
    exportBackup: (payload) => ipcRenderer.invoke('backup:export', payload || {}),
    restoreBackup: (payload) => ipcRenderer.invoke('backup:restore', payload || {}),
    notify: notifyUser,
  });
}
window.openPreferencesDialog = openPreferencesDialog;

function openShortcutsDialog() {
  const { showShortcutsDialog } = require('./renderer/shortcuts-dialog');
  return showShortcutsDialog({
    getOverrides: async () => {
      try {
        const snapshot = normalizeShortcutSnapshot(await ipcRenderer.invoke('shortcuts:get'));
        shortcutSnapshot = snapshot;
        return snapshot.overrides;
      } catch {
        return shortcutSnapshot.overrides || {};
      }
    },
    saveOverrides: async (overrides) => {
      const snapshot = await ipcRenderer.invoke('shortcuts:save', overrides);
      shortcutSnapshot = normalizeShortcutSnapshot(snapshot);
      if (typeof window.__syncCommandPaletteShortcuts === 'function') {
        window.__syncCommandPaletteShortcuts();
      }
      return snapshot;
    },
    notify: notifyUser,
  });
}
window.openShortcutsDialog = openShortcutsDialog;

// Publish dialog (File → Publish…)
function openPublishDialog() {
  const { showPublishDialog } = require('./renderer/publish-dialog');
  return showPublishDialog({
    getDocument: () => {
      const tab = tabManager?.tabs.get(tabManager.activeTabId);
      if (!tab) {
        return {
          title: 'Untitled',
          markdown: '',
          html: '',
          css: '',
          baseDir: '',
          filename: 'document.md',
          description: '',
        };
      }
      const pathUtil = require('path');
      const filePath = tab.filePath || '';
      const baseDir = filePath ? pathUtil.dirname(filePath) : '';
      const filename = filePath ? pathUtil.basename(filePath) : 'document.md';
      const title = filePath
        ? pathUtil.basename(filePath, pathUtil.extname(filePath))
        : tab.title || 'Untitled';
      const preview = document.getElementById(`preview-${tab.id}`);
      const html = preview ? preview.innerHTML : '';
      const markdown = tab.type === 'pdf' ? '' : tab.content || '';
      return { title, markdown, html, css: '', baseDir, filename, description: '' };
    },
    invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
    copyText: (text) => {
      try {
        require('electron').clipboard.writeText(String(text ?? ''));
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error);
      }
    },
    notify: notifyUser,
  });
}
window.openPublishDialog = openPublishDialog;
ipcRenderer.on('show-publish-dialog', () => openPublishDialog());

// PDF annotations, signature & redaction dialog (Tools menu / PDF tab)
function openPdfAnnotationsDialog(options = {}) {
  const { showPdfAnnotationsDialog } = require('./renderer/pdf-annotations-dialog');
  const initialPath =
    options && typeof options.initialPath === 'string' ? options.initialPath : '';
  return showPdfAnnotationsDialog({
    invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
    getInitialPdfPath: () => {
      if (initialPath) return initialPath;
      const tab = tabManager?.tabs.get(tabManager.activeTabId);
      return tab && tab.type === 'pdf' && tab.filePath ? tab.filePath : '';
    },
    notify: notifyUser,
  });
}
window.openPdfAnnotationsDialog = openPdfAnnotationsDialog;
ipcRenderer.on('show-pdf-annotations-dialog', () => openPdfAnnotationsDialog());

// Office preview dialog (Tools → Preview Office Document…)
function openOfficePreviewDialog(initialPath = '') {
  const { showOfficePreviewDialog } = require('./renderer/office-preview-dialog');
  return showOfficePreviewDialog({
    invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
    getInitialPath: () => initialPath,
    copyText: (text) => {
      try {
        require('electron').clipboard.writeText(String(text ?? ''));
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error);
      }
    },
    insertMarkdown: (markdown) => {
      if (!tabManager) return;
      tabManager.createNewTab();
      const tab = tabManager.tabs.get(tabManager.activeTabId);
      if (tab) {
        tabManager.setEditorContent(tab.id, markdown || '');
        tab.title = 'Office Preview';
        tabManager.updateTabBar();
      }
      notifyUser('Preview inserted as Markdown in a new tab.', 'success');
    },
    notify: notifyUser,
  });
}
window.openOfficePreviewDialog = openOfficePreviewDialog;
ipcRenderer.on('show-office-preview-dialog', (_event, filePath) =>
  openOfficePreviewDialog(typeof filePath === 'string' ? filePath : '')
);

// Web Capture dialog (Tools → Capture Web Page to Markdown…)
function openWebCaptureDialog() {
  const { showWebCaptureDialog } = require('./renderer/web-capture-dialog');
  return showWebCaptureDialog({
    invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
    insertMarkdown: (markdown, title) => {
      if (!tabManager) return;
      tabManager.createNewTab();
      const tab = tabManager.tabs.get(tabManager.activeTabId);
      if (tab) {
        tabManager.setEditorContent(tab.id, markdown || '');
        tab.title = title || 'Web Capture';
        tabManager.updateTabBar();
      }
      notifyUser('Captured Markdown inserted in a new tab.', 'success');
    },
    notify: notifyUser,
  });
}
window.openWebCaptureDialog = openWebCaptureDialog;
ipcRenderer.on('show-web-capture', () => openWebCaptureDialog());

// Local GGUF models dialog (Tools → Local GGUF Models…)
function openLocalModelsDialogStandalone() {
  const { showLocalModelsDialog } = require('./renderer/local-models-dialog');
  return showLocalModelsDialog({
    invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
    notify: notifyUser,
    onUse: async (selection) => {
      if (!selection || typeof selection !== 'object') return;
      try {
        const provider =
          typeof selection.provider === 'string' && selection.provider
            ? selection.provider
            : 'local-gguf';
        await ipcRenderer.invoke('plugin-settings:set', {
          key: 'plugins.ai-assistant.provider',
          value: provider,
        });
        await ipcRenderer.invoke('plugin-settings:set', {
          key: 'plugins.ai-assistant.model',
          value: typeof selection.model === 'string' ? selection.model : '',
        });
        await ipcRenderer.invoke('plugin-settings:set', {
          key: 'plugins.ai-assistant.baseUrl',
          value: typeof selection.baseUrl === 'string' ? selection.baseUrl : '',
        });
        await ipcRenderer.invoke('plugin-settings:set', {
          key: 'plugins.ai-assistant.apiKey',
          value: '',
        });
        notifyUser('Local AI provider configured. Open AI Chat to start using it.', 'success');
      } catch {
        notifyUser('Could not save the local AI provider settings.', 'error');
      }
    },
  });
}
window.openLocalModelsDialogStandalone = openLocalModelsDialogStandalone;
ipcRenderer.on('show-local-models-dialog', () => openLocalModelsDialogStandalone());

// Diagnostics & error reports dialog (Tools → Diagnostics & Error Reports…)
function openDiagnosticsDialog() {
  const { showDiagnosticsDialog } = require('./renderer/diagnostics-dialog');
  return showDiagnosticsDialog({
    invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
    copyText: (text) => {
      try {
        require('electron').clipboard.writeText(String(text ?? ''));
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error);
      }
    },
    notify: notifyUser,
  });
}
window.openDiagnosticsDialog = openDiagnosticsDialog;
ipcRenderer.on('show-diagnostics-dialog', () => openDiagnosticsDialog());

// Template manager dialog (Tools → Template Manager…)
function openTemplateManagerDialog() {
  const { showTemplateManagerDialog } = require('./renderer/template-manager-dialog');
  return showTemplateManagerDialog({
    listTemplates: () => ipcRenderer.invoke('templates:list'),
    saveTemplate: async (template) => {
      const result = await ipcRenderer.invoke('templates:save', template);
      if (!result || result.success !== true) {
        throw new Error((result && result.error) || 'Could not save template');
      }
      return result.template;
    },
    deleteTemplate: async (id) => {
      const result = await ipcRenderer.invoke('templates:delete', id);
      return Boolean(result && result.success === true);
    },
    importTemplates: async (payload) => {
      const result = await ipcRenderer.invoke('templates:import', { payload });
      if (!result || result.success !== true) {
        throw new Error((result && result.error) || 'Import failed');
      }
      return result;
    },
    exportTemplates: (ids, options) =>
      ipcRenderer.invoke('templates:export', {
        ids: Array.isArray(ids) ? ids : null,
        includeBuiltIn: Boolean(options && options.includeBuiltIn),
      }),
    saveTextFile: (payload) => ipcRenderer.invoke('save-text-file', payload),
    openTextFile: (payload) => ipcRenderer.invoke('open-text-file-dialog', payload),
    listSnippets: () => ipcRenderer.invoke('get-snippets'),
    saveSnippet: async (snippet) => {
      const result = await ipcRenderer.invoke('save-snippet', snippet);
      await refreshSnippetExpansions();
      return result;
    },
    deleteSnippet: async (id) => {
      const result = await ipcRenderer.invoke('delete-snippet', id);
      await refreshSnippetExpansions();
      return result;
    },
    insertContent: (markdown) => {
      if (!tabManager) return;
      tabManager.createNewTab();
      const tab = tabManager.tabs.get(tabManager.activeTabId);
      if (tab) {
        tabManager.setEditorContent(tab.id, markdown || '');
        tab.title = 'New from Template';
        tabManager.updateTabBar();
      }
      notifyUser('Template opened in a new tab.', 'success');
    },
    copyText: (text) => {
      try {
        require('electron').clipboard.writeText(String(text ?? ''));
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error);
      }
    },
    invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
    notify: notifyUser,
  });
}
window.openTemplateManagerDialog = openTemplateManagerDialog;
ipcRenderer.on('show-template-manager-dialog', () => openTemplateManagerDialog());

// Batch jobs dialog (Tools → Batch Jobs…)
function openBatchJobsDialog() {
  const { showBatchJobsDialog } = require('./renderer/batch-jobs-dialog');
  return showBatchJobsDialog({
    invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
    getBatchRecipes: () => ipcRenderer.invoke('get-batch-recipes'),
    notify: notifyUser,
  });
}
window.openBatchJobsDialog = openBatchJobsDialog;
ipcRenderer.on('show-batch-jobs-dialog', () => openBatchJobsDialog());

// Show AI Prompt Library (Tools > AI Prompt Library…)
ipcRenderer.on('show-prompt-library-dialog', () => {
  openPromptLibraryDialog();
});

function openPromptLibraryDialog() {
  const { showPromptLibraryDialog } = require('./renderer/prompt-library-dialog');
  showPromptLibraryDialog({
    getLibrary: () =>
      ipcRenderer
        .invoke('plugin-settings:get', 'plugins.ai-assistant.promptLibrary')
        .catch(() => null),
    saveLibrary: (library) =>
      ipcRenderer
        .invoke('plugin-settings:set', {
          key: 'plugins.ai-assistant.promptLibrary',
          value: library,
        })
        .catch(() => {}),
    copyText: (text) => {
      try {
        require('electron').clipboard.writeText(text);
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error);
      }
    },
    notify: notifyUser,
    onRun: async (prompt, rendered) => {
      const status = await ipcRenderer.invoke('ai-assistant:status').catch(() => null);
      if (status && status.configured) {
        notifyUser(`Running prompt "${prompt.title}"…`, 'info');
        const response = await ipcRenderer
          .invoke('ai-assistant:complete', {
            system: prompt.system,
            messages: [{ role: 'user', content: rendered }],
          })
          .catch((error) => ({ error: error && error.message }));
        if (response && response.error) {
          notifyUser(response.error, 'error');
          return;
        }
        const content = response && typeof response.content === 'string' ? response.content : '';
        if (!content.trim()) {
          notifyUser('AI returned an empty response.', 'warning');
          return;
        }
        if (tabManager) {
          tabManager.insertAtCursor(`\n\n${content}`);
          notifyUser('AI response inserted at cursor.', 'success');
        }
      } else {
        const text = (rendered || prompt.userTemplate || prompt.system || '').trim();
        if (!text) return;
        if (tabManager) {
          tabManager.insertAtCursor(text);
          notifyUser('Prompt inserted at cursor — configure AI Assistant to run it.', 'info');
        } else {
          notifyUser('Configure AI Assistant to run prompts.', 'warning');
        }
      }
    },
  });
}
window.openPromptLibraryDialog = openPromptLibraryDialog;

// Show Markdown Lint Dialog (Tools > Markdown Lint…)
ipcRenderer.on('show-lint-dialog', () => {
  openLintDialog();
});

function openLintDialog() {
  const tab = tabManager?.tabs.get(tabManager.activeTabId);
  if (!tab || !tab.editorView || tab.type === 'pdf') {
    notifyUser('Open a Markdown document first.', 'warning');
    return;
  }
  const view = tab.editorView;
  const { showLintDialog } = require('./renderer/lint-dialog');
  showLintDialog({
    getMarkdown: () => view.state.doc.toString(),
    onJump: (issue) => {
      const doc = view.state.doc;
      const lineNumber = Math.min(Math.max(Number(issue?.line) || 1, 1), doc.lines);
      const line = doc.line(lineNumber);
      const columnOffset = Math.max(0, (Number(issue?.column) || 1) - 1);
      const pos = Math.min(doc.length, line.from + Math.min(columnOffset, line.length));
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'center' }),
      });
      view.focus();
    },
    onReplaceDocument: (text) => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      view.focus();
    },
    copyText: (text) => {
      try {
        require('electron').clipboard.writeText(text);
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error);
      }
    },
    notify: notifyUser,
  });
}
window.openLintDialog = openLintDialog;

// Show Front Matter editor dialog (Tools > Edit Front Matter…)
ipcRenderer.on('show-frontmatter-dialog', () => {
  openFrontmatterDialog();
});

function openFrontmatterDialog() {
  const tab = tabManager?.tabs.get(tabManager.activeTabId);
  if (!tab || !tab.editorView || tab.type === 'pdf') {
    notifyUser('Open a Markdown document first.', 'warning');
    return;
  }
  const view = tab.editorView;
  const { showFrontmatterDialog } = require('./renderer/frontmatter-dialog');
  showFrontmatterDialog({
    getMarkdown: () => view.state.doc.toString(),
    onReplaceDocument: (text) => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      view.focus();
    },
    notify: notifyUser,
  });
}
window.openFrontmatterDialog = openFrontmatterDialog;

function openAiSlopChecker() {
  const tab = tabManager?.tabs.get(tabManager.activeTabId);
  if (!tab || !tab.editorView || tab.type === 'pdf') {
    notifyUser('Open a Markdown document first.', 'warning');
    return;
  }

  const view = tab.editorView;
  showAiSlopDialog({
    getMarkdown: () => view.state.doc.toString(),
    onJump: (finding) => {
      if (!finding || typeof finding.index !== 'number') return;
      const docLength = view.state.doc.length;
      if (finding.index < 0 || finding.index > docLength) return;
      const matchLength = typeof finding.match === 'string' ? finding.match.length : 0;
      const head = Math.min(docLength, finding.index + matchLength);
      view.dispatch({
        selection: { anchor: finding.index, head },
        effects: EditorView.scrollIntoView(finding.index, { y: 'center' }),
      });
      view.focus();
    },
    onReplaceDocument: (text) => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
      });
      view.focus();
    },
    onInsertAtCursor: (text) => tabManager.insertAtCursor(text),
    aiStatus: () => ipcRenderer.invoke('ai-assistant:status'),
    aiComplete: (request) => ipcRenderer.invoke('ai-assistant:complete', request),
    copyText: (text) => {
      try {
        require('electron').clipboard.writeText(text);
        return Promise.resolve();
      } catch (err) {
        return Promise.reject(err);
      }
    },
  });
}
window.openAiSlopChecker = openAiSlopChecker;

function showPDFEditorDialog(operation, openedFilePath = null) {
  const title = document.getElementById('pdf-editor-title');

  // Hide all operation sections
  document.querySelectorAll('.pdf-operation-section').forEach((section) => {
    section.classList.add('hidden');
  });

  // Hide visual thumbnail sidebar by default
  const sidebar = document.getElementById('pdf-thumbnail-sidebar');
  if (sidebar) {
    sidebar.classList.add('hidden');
  }
  const body = document.querySelector('.pdf-editor-body');
  if (body) {
    body.classList.remove('side-by-side');
  }
  pdfDocInstance = null;
  pdfPreviewState = {
    pages: [],
    filePath: '',
  };

  // Show the appropriate section and set title
  let sectionId, titleText;
  switch (operation) {
    case 'merge':
      sectionId = 'pdf-merge-section';
      titleText = 'Merge PDFs';
      mergeFilePaths = [];
      // If we have an opened file, add it as the first file to merge
      if (openedFilePath) {
        mergeFilePaths.push(openedFilePath);
      }
      updateMergeFilesList();
      break;
    case 'split':
      sectionId = 'pdf-split-section';
      titleText = 'Split PDF';
      // Pre-fill input path if we have an opened file
      if (openedFilePath) {
        document.getElementById('split-input-path').value = openedFilePath;
      }
      break;
    case 'compress':
      sectionId = 'pdf-compress-section';
      titleText = 'Compress PDF';
      if (openedFilePath) {
        document.getElementById('compress-input-path').value = openedFilePath;
      }
      break;
    case 'rotate':
      sectionId = 'pdf-rotate-section';
      titleText = 'Rotate Pages';
      if (openedFilePath) {
        const rotateInput = document.getElementById('rotate-input-path');
        if (rotateInput) {
          rotateInput.value = openedFilePath;
          // Trigger thumbnail generation
          setTimeout(() => onPDFFileSelected('rotate-input-path', openedFilePath), 50);
        }
      }
      break;
    case 'delete':
      sectionId = 'pdf-delete-section';
      titleText = 'Delete Pages';
      if (openedFilePath) {
        const deleteInput = document.getElementById('delete-input-path');
        if (deleteInput) {
          deleteInput.value = openedFilePath;
          // Trigger thumbnail generation
          setTimeout(() => onPDFFileSelected('delete-input-path', openedFilePath), 50);
        }
      }
      break;
    case 'reorder':
      sectionId = 'pdf-reorder-section';
      titleText = 'Reorder Pages';
      if (openedFilePath) {
        const reorderInput = document.getElementById('reorder-input-path');
        if (reorderInput) {
          reorderInput.value = openedFilePath;
          // Trigger thumbnail generation
          setTimeout(() => onPDFFileSelected('reorder-input-path', openedFilePath), 50);
        }
      }
      break;
    case 'watermark':
      sectionId = 'pdf-watermark-section';
      titleText = 'Add Watermark';
      if (openedFilePath) {
        const watermarkInput = document.getElementById('watermark-input-path');
        if (watermarkInput) watermarkInput.value = openedFilePath;
      }
      break;
    case 'encrypt':
      sectionId = 'pdf-encrypt-section';
      titleText = 'Password Protection';
      if (openedFilePath) {
        const encryptInput = document.getElementById('encrypt-input-path');
        if (encryptInput) encryptInput.value = openedFilePath;
      }
      break;
    case 'decrypt':
      sectionId = 'pdf-decrypt-section';
      titleText = 'Remove Password';
      if (openedFilePath) {
        const decryptInput = document.getElementById('decrypt-input-path');
        if (decryptInput) decryptInput.value = openedFilePath;
      }
      break;
    case 'permissions':
      sectionId = 'pdf-permissions-section';
      titleText = 'Set Permissions';
      if (openedFilePath) {
        const permInput = document.getElementById('permissions-input-path');
        if (permInput) permInput.value = openedFilePath;
      }
      break;
    case 'extractText':
      sectionId = 'pdf-extract-text-section';
      titleText = 'Extract Text';
      if (openedFilePath) {
        const extractTextInput = document.getElementById('extract-text-input-path');
        if (extractTextInput) extractTextInput.value = openedFilePath;
      }
      break;
    case 'pageNumbers':
      sectionId = 'pdf-page-numbers-section';
      titleText = 'Add Page Numbers';
      if (openedFilePath) {
        const pageNumbersInput = document.getElementById('page-numbers-input-path');
        if (pageNumbersInput) pageNumbersInput.value = openedFilePath;
      }
      break;
    case 'crop':
      sectionId = 'pdf-crop-section';
      titleText = 'Crop Pages';
      if (openedFilePath) {
        const cropInput = document.getElementById('crop-input-path');
        if (cropInput) cropInput.value = openedFilePath;
      }
      break;
    case 'removeWatermark':
      sectionId = 'pdf-remove-watermark-section';
      titleText = 'Remove Watermark Annotations';
      if (openedFilePath) {
        const input = document.getElementById('remove-watermark-input-path');
        if (input) input.value = openedFilePath;
      }
      break;
    case 'cover':
      sectionId = 'pdf-cover-section';
      titleText = 'Cover Area';
      if (openedFilePath) {
        const input = document.getElementById('cover-input-path');
        if (input) input.value = openedFilePath;
      }
      break;
    case 'extractImages':
      sectionId = 'pdf-extract-images-section';
      titleText = 'Extract Images';
      if (openedFilePath) {
        const extractImagesInput = document.getElementById('extract-images-input-path');
        if (extractImagesInput) extractImagesInput.value = openedFilePath;
      }
      break;
    case 'fillForm': {
      sectionId = 'pdf-fill-form-section';
      titleText = 'Fill Form';
      const fieldsList = document.getElementById('fill-form-fields-list');
      if (fieldsList) {
        fieldsList.innerHTML =
          '<small>Select a PDF with fillable fields to list them here.</small>';
      }
      if (openedFilePath) {
        const fillFormInput = document.getElementById('fill-form-input-path');
        if (fillFormInput) {
          fillFormInput.value = openedFilePath;
          setTimeout(() => loadFillFormFields(openedFilePath), 50);
        }
      }
      break;
    }
  }

  // Unknown/null operations (e.g. File > Open PDF sends null meaning "open
  // the editor with this file") fall back to the merge section instead of
  // crashing on a missing element.
  const section = document.getElementById(sectionId || 'pdf-merge-section');
  title.textContent = titleText || 'PDF Editor';
  if (section) section.classList.remove('hidden');
  window.modals.pdfEditorModal.open();
}
function cleanupPDFEditorDialog() {
  clearPDFStatus();
  document.getElementById('pdf-progress').classList.add('hidden');
  document.getElementById('pdf-progress-text').textContent = 'Processing...';
  const progressFill = document.getElementById('pdf-progress-fill');
  if (progressFill) {
    progressFill.style.width = '0%';
  }
  currentPDFOperation = null;
}
function hidePDFEditorDialog() {
  window.modals.pdfEditorModal.close();
}
function updateMergeFilesList() {
  const listContainer = document.getElementById('merge-files-list');
  listContainer.innerHTML = '';
  mergeFilePaths.forEach((filePath, index) => {
    const fileEntry = document.createElement('div');
    fileEntry.className = 'file-entry';
    fileEntry.innerHTML = `
            <span class="file-name">${filePath.split(/[\\/]/).pop()}</span>
            <button class="remove-file" data-index="${index}">Remove</button>
        `;
    listContainer.appendChild(fileEntry);
  });
}

// Password ops (encrypt/decrypt/permissions) are backed by @cantoo/pdf-lib,
// which supports real encryption. Main reports its capability probe once; if a
// build ever ships a library without encryption support, disable the three
// sections' controls with an explanatory hint instead of letting the user fill
// the form only to see the operation fail. If the capability query itself
// fails, leave the controls enabled — main still fails the operation honestly
// on submit.
async function applyPDFPasswordProtectionAvailability() {
  let capabilities;
  try {
    capabilities = await ipcRenderer.invoke('get-pdf-capabilities');
  } catch {
    return;
  }
  if (!capabilities || capabilities.passwordProtection !== false) return;

  const sectionIds = ['pdf-encrypt-section', 'pdf-decrypt-section', 'pdf-permissions-section'];
  for (const sectionId of sectionIds) {
    const section = document.getElementById(sectionId);
    if (!section) continue;
    section.querySelectorAll('input, select, button').forEach((control) => {
      control.disabled = true;
    });
    const hint = document.createElement('p');
    hint.className = 'warning-message pdf-unavailable-hint';
    hint.textContent =
      'Password protection is not available in this build (the PDF library lacks encryption support).';
    section.prepend(hint);
  }
}

// PDF Editor Event Listeners
document.addEventListener('DOMContentLoaded', () => {
  // Disable password-protection controls if the PDF library lacks encryption support
  applyPDFPasswordProtectionAvailability();

  // Close PDF Editor Dialog
  const pdfEditorClose = document.getElementById('pdf-editor-dialog-close');
  if (pdfEditorClose) {
    pdfEditorClose.addEventListener('click', hidePDFEditorDialog);
  }
  const pdfEditorCancel = document.getElementById('pdf-editor-cancel');
  if (pdfEditorCancel) {
    pdfEditorCancel.addEventListener('click', hidePDFEditorDialog);
  }

  // Process button
  const pdfEditorProcess = document.getElementById('pdf-editor-process');
  if (pdfEditorProcess) {
    pdfEditorProcess.addEventListener('click', processPDFOperation);
  }

  // Merge PDFs - Add file button
  const addMergeFile = document.getElementById('add-merge-file');
  if (addMergeFile) {
    addMergeFile.addEventListener('click', () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.pdf';
      input.multiple = true;
      input.onchange = (e) => {
        const files = Array.from(e.target.files);
        files.forEach((file) => {
          const filePath = getFilePath(file);
          if (!mergeFilePaths.includes(filePath)) {
            mergeFilePaths.push(filePath);
          }
        });
        updateMergeFilesList();
      };
      input.click();
    });
  }

  // Remove file from merge list (using event delegation)
  const mergeFilesList = document.getElementById('merge-files-list');
  if (mergeFilesList) {
    mergeFilesList.addEventListener('click', (e) => {
      if (e.target.classList.contains('remove-file')) {
        const index = parseInt(e.target.dataset.index);
        mergeFilePaths.splice(index, 1);
        updateMergeFilesList();
      }
    });
  }

  // Browse buttons for all operations
  const browseButtons = [
    {
      id: 'browse-merge-output',
      inputId: 'merge-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-split-input',
      inputId: 'split-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-split-output',
      inputId: 'split-output-folder',
      folder: true,
    },
    {
      id: 'browse-compress-input',
      inputId: 'compress-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-compress-output',
      inputId: 'compress-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-rotate-input',
      inputId: 'rotate-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-rotate-output',
      inputId: 'rotate-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-delete-input',
      inputId: 'delete-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-delete-output',
      inputId: 'delete-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-reorder-input',
      inputId: 'reorder-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-reorder-output',
      inputId: 'reorder-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-watermark-input',
      inputId: 'watermark-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-watermark-output',
      inputId: 'watermark-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-encrypt-input',
      inputId: 'encrypt-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-encrypt-output',
      inputId: 'encrypt-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-decrypt-input',
      inputId: 'decrypt-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-decrypt-output',
      inputId: 'decrypt-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-permissions-input',
      inputId: 'permissions-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-permissions-output',
      inputId: 'permissions-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-extract-text-input',
      inputId: 'extract-text-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-extract-text-output',
      inputId: 'extract-text-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-page-numbers-input',
      inputId: 'page-numbers-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-page-numbers-output',
      inputId: 'page-numbers-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-crop-input',
      inputId: 'crop-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-crop-output',
      inputId: 'crop-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-remove-watermark-input',
      inputId: 'remove-watermark-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-remove-watermark-output',
      inputId: 'remove-watermark-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-cover-input',
      inputId: 'cover-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-cover-output',
      inputId: 'cover-output-path',
      saveDialog: true,
    },
    {
      id: 'browse-extract-images-input',
      inputId: 'extract-images-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-extract-images-output',
      inputId: 'extract-images-output-folder',
      folder: true,
    },
    {
      id: 'browse-fill-form-input',
      inputId: 'fill-form-input-path',
      saveDialog: false,
    },
    {
      id: 'browse-fill-form-output',
      inputId: 'fill-form-output-path',
      saveDialog: true,
    },
  ];
  browseButtons.forEach((button) => {
    const btn = document.getElementById(button.id);
    if (btn) {
      btn.addEventListener('click', () => {
        const input = document.createElement('input');
        input.type = 'file';
        if (button.folder) {
          // Request folder selection via IPC
          ipcRenderer.send('select-pdf-folder', button.inputId);
        } else if (button.saveDialog) {
          input.nwsaveas = true;
          input.accept = '.pdf';
          input.onchange = (e) => {
            const file = e.target.files[0];
            if (file) {
              const filePath = getFilePath(file);
              document.getElementById(button.inputId).value = filePath;
              onPDFFileSelected(button.inputId, filePath);
            }
          };
          input.click();
        } else {
          input.accept = '.pdf';
          input.onchange = (e) => {
            const file = e.target.files[0];
            if (file) {
              const filePath = getFilePath(file);
              document.getElementById(button.inputId).value = filePath;
              onPDFFileSelected(button.inputId, filePath);
              if (button.inputId === 'fill-form-input-path') {
                loadFillFormFields(filePath);
              }
            }
          };
          input.click();
        }
      });
    }
  });

  // Split mode change handler
  const splitMode = document.getElementById('split-mode');
  if (splitMode) {
    splitMode.addEventListener('change', (e) => {
      // Hide all split options
      document.getElementById('split-pages-options').classList.add('hidden');
      document.getElementById('split-interval-options').classList.add('hidden');
      document.getElementById('split-size-options').classList.add('hidden');

      // Show selected split option
      if (e.target.value === 'pages') {
        document.getElementById('split-pages-options').classList.remove('hidden');
      } else if (e.target.value === 'interval') {
        document.getElementById('split-interval-options').classList.remove('hidden');
      } else if (e.target.value === 'size') {
        document.getElementById('split-size-options').classList.remove('hidden');
      }
    });
  }

  // Watermark opacity slider
  const watermarkOpacity = document.getElementById('watermark-opacity');
  if (watermarkOpacity) {
    watermarkOpacity.addEventListener('input', (e) => {
      document.getElementById('watermark-opacity-value').textContent = e.target.value;
    });
  }

  // Watermark pages selection
  const watermarkPages = document.getElementById('watermark-pages');
  if (watermarkPages) {
    watermarkPages.addEventListener('change', (e) => {
      const customPages = document.getElementById('watermark-custom-pages');
      if (e.target.value === 'custom') {
        customPages.classList.remove('hidden');
      } else {
        customPages.classList.add('hidden');
      }
    });
  }

  // Overwrite checkbox handlers - toggle Save As section visibility
  const overwriteCheckboxes = [
    {
      checkbox: 'compress-overwrite',
      section: 'compress-saveas-section',
    },
    {
      checkbox: 'rotate-overwrite',
      section: 'rotate-saveas-section',
    },
    {
      checkbox: 'delete-overwrite',
      section: 'delete-saveas-section',
    },
    {
      checkbox: 'reorder-overwrite',
      section: 'reorder-saveas-section',
    },
    {
      checkbox: 'watermark-overwrite',
      section: 'watermark-saveas-section',
    },
    {
      checkbox: 'encrypt-overwrite',
      section: 'encrypt-saveas-section',
    },
    {
      checkbox: 'decrypt-overwrite',
      section: 'decrypt-saveas-section',
    },
    {
      checkbox: 'permissions-overwrite',
      section: 'permissions-saveas-section',
    },
    {
      checkbox: 'page-numbers-overwrite',
      section: 'page-numbers-saveas-section',
    },
    {
      checkbox: 'crop-overwrite',
      section: 'crop-saveas-section',
    },
    {
      checkbox: 'remove-watermark-overwrite',
      section: 'remove-watermark-saveas-section',
    },
    {
      checkbox: 'cover-overwrite',
      section: 'cover-saveas-section',
    },
    {
      checkbox: 'fill-form-overwrite',
      section: 'fill-form-saveas-section',
    },
  ];
  overwriteCheckboxes.forEach((item) => {
    const checkbox = document.getElementById(item.checkbox);
    const section = document.getElementById(item.section);
    if (checkbox && section) {
      checkbox.addEventListener('change', (e) => {
        if (e.target.checked) {
          section.classList.add('hidden');
        } else {
          section.classList.remove('hidden');
        }
      });
    }
  });

  // Load current page order button
  const loadCurrentOrder = document.getElementById('load-current-order');
  if (loadCurrentOrder) {
    loadCurrentOrder.addEventListener('click', () => {
      const inputPath = document.getElementById('reorder-input-path').value;
      if (!inputPath) {
        showPDFValidationMessage(
          'Select a PDF file before loading the current page order.',
          '#reorder-input-path'
        );
        return;
      }
      // Request page count from main process
      ipcRenderer.send('get-pdf-page-count', inputPath);
    });
  }
});

// Handle folder selection response
ipcRenderer.on('pdf-folder-selected', (event, { inputId, path }) => {
  document.getElementById(inputId).value = path;
});

// Handle PDF page count response
ipcRenderer.on('pdf-page-count', (event, { count, error }) => {
  if (error) {
    showPDFStatus(`Error reading PDF: ${error}`, 'warning');
    return;
  }
  const currentOrder = Array.from(
    {
      length: count,
    },
    (_, i) => i + 1
  ).join(', ');
  document.getElementById('current-order-display').textContent = currentOrder;
  document.getElementById('current-page-order').classList.remove('hidden');
  document.getElementById('reorder-pages').value = currentOrder;
});

// Fill Form: request the AcroForm text fields for a selected PDF, then render
// one text input per field so the user can supply values before submitting.
function loadFillFormFields(filePath) {
  const container = document.getElementById('fill-form-fields-list');
  if (!container) return;
  container.innerHTML = '';
  const loading = document.createElement('small');
  loading.textContent = 'Loading form fields...';
  container.appendChild(loading);
  ipcRenderer.send('get-pdf-form-fields', filePath);
}
ipcRenderer.on('pdf-form-fields', (event, result) => {
  const container = document.getElementById('fill-form-fields-list');
  if (!container) return;
  container.innerHTML = '';

  if (!result.success) {
    const msg = document.createElement('small');
    msg.textContent = `Error reading form fields: ${result.error || 'unknown error'}`;
    container.appendChild(msg);
    return;
  }

  const textFields = (result.fields || []).filter((field) => field.type === 'PDFTextField');

  if (textFields.length === 0) {
    const msg = document.createElement('small');
    msg.textContent = 'No fillable text fields were found in this PDF.';
    container.appendChild(msg);
    return;
  }

  textFields.forEach((field) => {
    const row = document.createElement('div');
    row.className = 'fill-form-field-row';

    const label = document.createElement('label');
    label.textContent = field.name;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'fill-form-field-input';
    input.dataset.fieldName = field.name;
    if (field.value) {
      input.value = field.value;
    }

    label.appendChild(input);
    row.appendChild(label);
    container.appendChild(row);
  });
});
function getPDFStatusElement() {
  return document.getElementById('pdf-status-message');
}
function showPDFStatus(message, type = 'info') {
  const status = getPDFStatusElement();
  if (!status) return;
  status.textContent = message;
  status.classList.remove('hidden', 'info-message', 'warning-message', 'success-message');
  status.classList.add(`${type}-message`);
}
function clearPDFStatus() {
  const status = getPDFStatusElement();
  if (!status) return;
  status.textContent = '';
  status.classList.remove('info-message', 'warning-message', 'success-message');
  status.classList.add('hidden');
}
function showPDFValidationMessage(message, focusSelector = null) {
  showPDFStatus(message, 'warning');
  if (focusSelector) {
    const field = document.querySelector(focusSelector);
    if (field && typeof field.focus === 'function') {
      field.focus();
    }
  }
}

// Process PDF Operation
function processPDFOperation() {
  const operation = currentPDFOperation;
  const operationData = {
    operation,
  };
  try {
    switch (operation) {
      case 'merge':
        if (mergeFilePaths.length < 2) {
          showPDFValidationMessage('Add at least 2 PDF files to merge first.', '#add-merge-file');
          return;
        }
        operationData.inputFiles = mergeFilePaths;
        operationData.outputPath = document.getElementById('merge-output-path').value.trim();
        if (!operationData.outputPath) {
          showPDFValidationMessage('Select an output file path.', '#merge-output-path');
          return;
        }
        break;
      case 'split':
        operationData.inputPath = document.getElementById('split-input-path').value.trim();
        operationData.outputFolder = document.getElementById('split-output-folder').value.trim();
        operationData.splitMode = document.getElementById('split-mode').value;
        if (!operationData.inputPath || !operationData.outputFolder) {
          showPDFValidationMessage(
            'Select both an input PDF and an output folder.',
            '#split-input-path'
          );
          return;
        }
        if (operationData.splitMode === 'pages') {
          operationData.pageRanges = document.getElementById('split-page-ranges').value.trim();
        } else if (operationData.splitMode === 'interval') {
          operationData.interval = parseInt(document.getElementById('split-interval').value);
        } else if (operationData.splitMode === 'size') {
          operationData.maxSize = parseInt(document.getElementById('split-size').value);
        }
        break;
      case 'compress':
        operationData.inputPath = document.getElementById('compress-input-path').value.trim();
        operationData.overwrite = document.getElementById('compress-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('compress-output-path').value.trim();
        operationData.compressionLevel = document.getElementById('compress-level').value;
        operationData.compressImages = document.getElementById('compress-images').checked;
        operationData.removeDuplicates = document.getElementById(
          'compress-remove-duplicates'
        ).checked;
        operationData.optimizeFonts = document.getElementById('compress-optimize-fonts').checked;
        if (!operationData.inputPath || !operationData.outputPath) {
          showPDFValidationMessage(
            'Select an input PDF' + (operationData.overwrite ? '.' : ' and an output file path.'),
            '#compress-input-path'
          );
          return;
        }
        break;
      case 'rotate':
        operationData.inputPath = document.getElementById('rotate-input-path').value.trim();
        operationData.overwrite = document.getElementById('rotate-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('rotate-output-path').value.trim();
        operationData.pages = document.getElementById('rotate-pages').value.trim();
        operationData.angle = parseInt(document.getElementById('rotate-angle').value);
        if (!operationData.inputPath || !operationData.outputPath) {
          showPDFValidationMessage(
            'Select an input PDF' + (operationData.overwrite ? '.' : ' and an output file path.'),
            '#rotate-input-path'
          );
          return;
        }
        break;
      case 'delete':
        operationData.inputPath = document.getElementById('delete-input-path').value.trim();
        operationData.overwrite = document.getElementById('delete-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('delete-output-path').value.trim();
        operationData.pages = document.getElementById('delete-pages').value.trim();
        if (!operationData.inputPath || !operationData.outputPath || !operationData.pages) {
          showPDFValidationMessage(
            'Fill in the input file, output path, and pages to delete.',
            '#delete-input-path'
          );
          return;
        }
        break;
      case 'reorder':
        operationData.inputPath = document.getElementById('reorder-input-path').value.trim();
        operationData.overwrite = document.getElementById('reorder-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('reorder-output-path').value.trim();
        operationData.newOrder = document.getElementById('reorder-pages').value.trim();
        if (!operationData.inputPath || !operationData.outputPath || !operationData.newOrder) {
          showPDFValidationMessage(
            'Fill in the input file, output path, and new page order.',
            '#reorder-input-path'
          );
          return;
        }
        break;
      case 'watermark':
        operationData.inputPath = document.getElementById('watermark-input-path').value.trim();
        operationData.overwrite = document.getElementById('watermark-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('watermark-output-path').value.trim();
        operationData.text = document.getElementById('watermark-text').value.trim();
        operationData.fontSize = parseInt(document.getElementById('watermark-font-size').value);
        operationData.opacity = parseInt(document.getElementById('watermark-opacity').value) / 100;
        operationData.position = document.getElementById('watermark-position').value;
        operationData.color = document.getElementById('watermark-color').value;
        operationData.pages = document.getElementById('watermark-pages').value;
        if (operationData.pages === 'custom') {
          operationData.customPages = document
            .getElementById('watermark-custom-pages')
            .value.trim();
        }
        if (!operationData.inputPath || !operationData.outputPath || !operationData.text) {
          showPDFValidationMessage(
            'Fill in the input file, output path, and watermark text.',
            '#watermark-input-path'
          );
          return;
        }
        break;
      case 'encrypt':
        operationData.inputPath = document.getElementById('encrypt-input-path').value.trim();
        operationData.overwrite = document.getElementById('encrypt-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('encrypt-output-path').value.trim();
        operationData.userPassword = document.getElementById('encrypt-user-password').value;
        operationData.ownerPassword = document.getElementById('encrypt-owner-password').value;
        operationData.encryptionLevel = parseInt(document.getElementById('encrypt-level').value);
        operationData.permissions = {
          printing: document.getElementById('encrypt-allow-printing').checked,
          modifying: document.getElementById('encrypt-allow-modify').checked,
          copying: document.getElementById('encrypt-allow-copy').checked,
          annotating: document.getElementById('encrypt-allow-annotate').checked,
          fillingForms: document.getElementById('encrypt-allow-forms').checked,
          contentAccessibility: document.getElementById('encrypt-allow-extract').checked,
          documentAssembly: document.getElementById('encrypt-allow-assemble').checked,
          printingQuality: document.getElementById('encrypt-allow-print-high').checked,
        };
        if (!operationData.inputPath || !operationData.outputPath || !operationData.userPassword) {
          showPDFValidationMessage(
            'Select a file, output path, and user password.',
            '#encrypt-input-path'
          );
          return;
        }
        break;
      case 'decrypt':
        operationData.inputPath = document.getElementById('decrypt-input-path').value.trim();
        operationData.overwrite = document.getElementById('decrypt-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('decrypt-output-path').value.trim();
        operationData.password = document.getElementById('decrypt-password').value;
        if (!operationData.inputPath || !operationData.outputPath || !operationData.password) {
          showPDFValidationMessage(
            'Fill in the input file, output path, and password.',
            '#decrypt-input-path'
          );
          return;
        }
        break;
      case 'permissions':
        operationData.inputPath = document.getElementById('permissions-input-path').value.trim();
        operationData.overwrite = document.getElementById('permissions-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('permissions-output-path').value.trim();
        operationData.currentPassword = document.getElementById(
          'permissions-current-password'
        ).value;
        operationData.ownerPassword = document.getElementById('permissions-owner-password').value;
        operationData.permissions = {
          printing: document.getElementById('permissions-allow-printing').checked,
          modifying: document.getElementById('permissions-allow-modify').checked,
          copying: document.getElementById('permissions-allow-copy').checked,
          annotating: document.getElementById('permissions-allow-annotate').checked,
          fillingForms: document.getElementById('permissions-allow-forms').checked,
          contentAccessibility: document.getElementById('permissions-allow-extract').checked,
          documentAssembly: document.getElementById('permissions-allow-assemble').checked,
          printingQuality: document.getElementById('permissions-allow-print-high').checked,
        };
        if (!operationData.inputPath || !operationData.outputPath || !operationData.ownerPassword) {
          showPDFValidationMessage(
            'Fill in the input file, output path, and owner password.',
            '#permissions-input-path'
          );
          return;
        }
        break;
      case 'extractText':
        operationData.inputPath = document.getElementById('extract-text-input-path').value.trim();
        operationData.outputPath = document.getElementById('extract-text-output-path').value.trim();
        if (!operationData.inputPath || !operationData.outputPath) {
          showPDFValidationMessage(
            'Select an input PDF and where to save the extracted text.',
            '#extract-text-input-path'
          );
          return;
        }
        break;
      case 'pageNumbers':
        operationData.inputPath = document.getElementById('page-numbers-input-path').value.trim();
        operationData.overwrite = document.getElementById('page-numbers-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('page-numbers-output-path').value.trim();
        operationData.position = document.getElementById('page-numbers-position').value;
        operationData.startNumber =
          parseInt(document.getElementById('page-numbers-start').value) || 1;
        if (!operationData.inputPath || !operationData.outputPath) {
          showPDFValidationMessage(
            'Select an input PDF' + (operationData.overwrite ? '.' : ' and an output file path.'),
            '#page-numbers-input-path'
          );
          return;
        }
        break;
      case 'crop':
        operationData.inputPath = document.getElementById('crop-input-path').value.trim();
        operationData.overwrite = document.getElementById('crop-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('crop-output-path').value.trim();
        operationData.margins = {
          top: parseFloat(document.getElementById('crop-margin-top').value) || 0,
          bottom: parseFloat(document.getElementById('crop-margin-bottom').value) || 0,
          left: parseFloat(document.getElementById('crop-margin-left').value) || 0,
          right: parseFloat(document.getElementById('crop-margin-right').value) || 0,
        };
        if (!operationData.inputPath || !operationData.outputPath) {
          showPDFValidationMessage(
            'Select an input PDF' + (operationData.overwrite ? '.' : ' and an output file path.'),
            '#crop-input-path'
          );
          return;
        }
        break;
      case 'removeWatermark':
        operationData.inputPath = document.getElementById('remove-watermark-input-path').value.trim();
        operationData.overwrite = document.getElementById('remove-watermark-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('remove-watermark-output-path').value.trim();
        if (!operationData.inputPath || !operationData.outputPath) {
          showPDFValidationMessage(
            'Select an input PDF' + (operationData.overwrite ? '.' : ' and an output file path.'),
            '#remove-watermark-input-path'
          );
          return;
        }
        break;
      case 'cover':
        operationData.inputPath = document.getElementById('cover-input-path').value.trim();
        operationData.overwrite = document.getElementById('cover-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('cover-output-path').value.trim();
        operationData.pageRange = document.getElementById('cover-page-range').value.trim() || 'all';
        operationData.x = parseFloat(document.getElementById('cover-x').value) || 0;
        operationData.y = parseFloat(document.getElementById('cover-y').value) || 0;
        operationData.width = parseFloat(document.getElementById('cover-width').value) || 0;
        operationData.height = parseFloat(document.getElementById('cover-height').value) || 0;
        operationData.color = document.getElementById('cover-color').value.trim() || '#ffffff';
        operationData.opacity = parseFloat(document.getElementById('cover-opacity').value);
        if (Number.isNaN(operationData.opacity)) operationData.opacity = 1;
        if (!operationData.inputPath || !operationData.outputPath) {
          showPDFValidationMessage(
            'Select an input PDF' + (operationData.overwrite ? '.' : ' and an output file path.'),
            '#cover-input-path'
          );
          return;
        }
        if (operationData.width <= 0 || operationData.height <= 0) {
          showPDFValidationMessage('Width and height must be positive.', '#cover-width');
          return;
        }
        break;
      case 'extractImages':
        operationData.inputPath = document.getElementById('extract-images-input-path').value.trim();
        operationData.outputDir = document
          .getElementById('extract-images-output-folder')
          .value.trim();
        if (!operationData.inputPath || !operationData.outputDir) {
          showPDFValidationMessage(
            'Select an input PDF and an output folder.',
            '#extract-images-input-path'
          );
          return;
        }
        break;
      case 'fillForm':
        operationData.inputPath = document.getElementById('fill-form-input-path').value.trim();
        operationData.overwrite = document.getElementById('fill-form-overwrite').checked;
        operationData.outputPath = operationData.overwrite
          ? operationData.inputPath
          : document.getElementById('fill-form-output-path').value.trim();
        operationData.flatten = document.getElementById('fill-form-flatten').checked;
        operationData.values = {};
        document
          .querySelectorAll('#fill-form-fields-list .fill-form-field-input')
          .forEach((input) => {
            operationData.values[input.dataset.fieldName] = input.value;
          });
        if (!operationData.inputPath || !operationData.outputPath) {
          showPDFValidationMessage(
            'Select an input PDF' + (operationData.overwrite ? '.' : ' and an output file path.'),
            '#fill-form-input-path'
          );
          return;
        }
        break;
    }
    clearPDFStatus();
    // Show progress
    document.getElementById('pdf-progress').classList.remove('hidden');
    document.getElementById('pdf-progress-text').textContent = 'Processing PDF...';
    const progressFill = document.getElementById('pdf-progress-fill');
    if (progressFill) {
      progressFill.style.width = '10%';
    }

    // Send to main process
    ipcRenderer.send('process-pdf-operation', operationData);
  } catch (error) {
    showPDFStatus(`Error: ${error.message}`, 'warning');
    console.error('PDF operation error:', error);
  }
}

// Handle PDF operation completion
ipcRenderer.on('pdf-operation-complete', (event, { success, error, message }) => {
  document.getElementById('pdf-progress').classList.add('hidden');
  if (success) {
    showPDFStatus(message || 'PDF operation completed successfully.', 'success');
    setTimeout(() => {
      if (window.modals?.pdfEditorModal?.isOpen()) {
        hidePDFEditorDialog();
      }
    }, 800);
  } else {
    showPDFStatus(`Error: ${error || message || 'PDF operation failed'}`, 'warning');
  }
});

// Handle PDF operation progress
ipcRenderer.on('pdf-operation-progress', (event, { message, progress }) => {
  document.getElementById('pdf-progress-text').textContent = message;
  if (progress !== undefined) {
    const progressFill = document.getElementById('pdf-progress-fill');
    if (progressFill) {
      progressFill.style.width = `${progress}%`;
    }
  }
});

// Add math rendering support using KaTeX for enhanced preview.
// KaTeX is bundled locally (assets/katex CSS + the katex npm package) so math
// renders offline and nothing is fetched from a CDN at runtime (the old
// jsdelivr links broke math rendering whenever the machine was offline and
// leaked document content requests to a third party).
function initMathSupport() {
  // KaTeX CSS ships in index.html via <link href="assets/katex/katex.min.css">,
  // including its font files. Only the JS needs wiring up here.
  try {
    // The renderer runs with nodeIntegration, so the locally installed npm
    // package can be required directly — no script-tag loading needed.
    // katex exports the katex object; the auto-render contrib exports the
    // renderMathInElement function itself (webpack default interop), so
    // resolve both shapes defensively.
    const katex = require('katex');
    const autoRender = require('katex/contrib/auto-render');
    window.katex = katex;
    const renderFn =
      typeof autoRender === 'function'
        ? autoRender
        : autoRender.renderMathInElement || autoRender.default;
    if (typeof renderFn !== 'function') throw new Error('auto-render export not found');
    window.renderMathInElement = renderFn;
  } catch (error) {
    console.warn('Local KaTeX unavailable, math rendering disabled:', error.message);
    return;
  }

  // Math is now available synchronously; re-render the current preview so an
  // already-rendered tab picks up math without waiting for the next edit.
  if (tabManager) {
    tabManager.updatePreview();
  }
}

// Initialize math support on load
initMathSupport();

// ================================
// Header & Footer Dialog Management
// ================================

let currentFieldTarget = null; // Track which input field is being edited

// Open header/footer settings dialog
function openHeaderFooterDialog() {
  window.modals.headerFooterModal.open();

  // Request current settings from main process
  ipcRenderer.send('get-header-footer-settings');
}

// Close header/footer settings dialog
function closeHeaderFooterDialog() {
  window.modals.headerFooterModal.close();
}

// Open field picker dialog
function openFieldPickerDialog(targetInputId) {
  currentFieldTarget = targetInputId;
  window.modals.fieldPickerModal.open();
}

// Close field picker dialog
function closeFieldPickerDialog() {
  window.modals.fieldPickerModal.close();
  currentFieldTarget = null;
}

document.getElementById('field-picker-dialog')?.addEventListener('modal:close', () => {
  currentFieldTarget = null;
});

// Load settings into dialog
ipcRenderer.on('header-footer-settings-data', (event, settings) => {
  // Enable/disable checkbox
  document.getElementById('hf-enabled').checked = settings.enabled;

  // Header fields
  document.getElementById('header-left').value = settings.header.left || '';
  document.getElementById('header-center').value = settings.header.center || '';
  document.getElementById('header-right').value = settings.header.right || '';

  // Footer fields
  document.getElementById('footer-left').value = settings.footer.left || '';
  document.getElementById('footer-center').value = settings.footer.center || '';
  document.getElementById('footer-right').value = settings.footer.right || '';

  // Logo previews
  if (settings.header.logo) {
    document.getElementById('header-logo-preview').textContent = settings.header.logo
      .split(/[\\/]/)
      .pop();
  } else {
    document.getElementById('header-logo-preview').textContent = '';
  }
  if (settings.footer.logo) {
    document.getElementById('footer-logo-preview').textContent = settings.footer.logo
      .split(/[\\/]/)
      .pop();
  } else {
    document.getElementById('footer-logo-preview').textContent = '';
  }

  // Update config content visibility
  toggleConfigContent();
});

// Toggle config content based on enabled checkbox
function toggleConfigContent() {
  const enabled = document.getElementById('hf-enabled').checked;
  const configContent = document.getElementById('hf-config-content');
  if (enabled) {
    configContent.classList.remove('disabled');
  } else {
    configContent.classList.add('disabled');
  }
}

// Save header/footer settings
function saveHeaderFooterSettings() {
  const settings = {
    enabled: document.getElementById('hf-enabled').checked,
    header: {
      left: document.getElementById('header-left').value || '',
      center: document.getElementById('header-center').value || '',
      right: document.getElementById('header-right').value || '',
      logo: null, // Logo paths are managed separately
    },
    footer: {
      left: document.getElementById('footer-left').value || '',
      center: document.getElementById('footer-center').value || '',
      right: document.getElementById('footer-right').value || '',
      logo: null,
    },
  };
  ipcRenderer.send('save-header-footer-settings', settings);
  closeHeaderFooterDialog();
}

// Handle logo browsing - ask main process to show open dialog
function browseForLogo(position) {
  ipcRenderer.send('browse-header-footer-logo', position);
}

// Handle logo saved confirmation
ipcRenderer.on('header-footer-logo-saved', (event, { position, path }) => {
  document.getElementById(`${position}-logo-preview`).textContent = path.split(/[\\/]/).pop();
});

// Clear logo
function clearLogo(position) {
  ipcRenderer.send('clear-header-footer-logo', position);
  document.getElementById(`${position}-logo-preview`).textContent = '';
}

// Handle logo cleared confirmation
ipcRenderer.on('header-footer-logo-cleared', (_event, _position) => {});

// Insert dynamic field into input
function insertDynamicField(field) {
  if (currentFieldTarget) {
    const input = document.getElementById(currentFieldTarget);
    const cursorPos = input.selectionStart;
    const textBefore = input.value.substring(0, cursorPos);
    const textAfter = input.value.substring(cursorPos);
    input.value = textBefore + field + textAfter;
    input.focus();
    input.setSelectionRange(cursorPos + field.length, cursorPos + field.length);
  }
  closeFieldPickerDialog();
}

// Event Listeners for Header/Footer Dialog

// Close buttons
document.getElementById('header-footer-close').addEventListener('click', closeHeaderFooterDialog);
document.getElementById('header-footer-cancel').addEventListener('click', closeHeaderFooterDialog);
document.getElementById('header-footer-save').addEventListener('click', saveHeaderFooterSettings);

// Enable/disable checkbox
document.getElementById('hf-enabled').addEventListener('change', toggleConfigContent);

// Field insert buttons
document.querySelectorAll('.field-insert-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.getAttribute('data-target');
    openFieldPickerDialog(target);
  });
});

// Logo browse buttons
document
  .getElementById('header-logo-browse')
  .addEventListener('click', () => browseForLogo('header'));
document
  .getElementById('footer-logo-browse')
  .addEventListener('click', () => browseForLogo('footer'));

// Logo clear buttons
document.getElementById('header-logo-clear').addEventListener('click', () => clearLogo('header'));
document.getElementById('footer-logo-clear').addEventListener('click', () => clearLogo('footer'));

// Field picker dialog
document.getElementById('field-picker-close').addEventListener('click', closeFieldPickerDialog);
document.querySelectorAll('.field-option').forEach((btn) => {
  btn.addEventListener('click', () => {
    const field = btn.getAttribute('data-field');
    insertDynamicField(field);
  });
});

// Export function to make openHeaderFooterDialog accessible globally
window.openHeaderFooterDialog = openHeaderFooterDialog;

// Listen for menu command to open dialog
ipcRenderer.on('open-header-footer-dialog', () => {
  openHeaderFooterDialog();
});

// ================================
// Word Template Settings Dialog
// ================================
//
// Replaces the two former native OS dialogs ("Select Word Template...",
// "Template Settings...") with a single in-app modal that shows the
// currently active template state, instead of that state being invisible
// until a user thought to reopen a menu item. "Browse..." still triggers
// a native file picker in the main process — there is no bundled folder
// of templates to enumerate, so a gallery of multiple templates would
// require inventing content that doesn't exist; see Task 18 report.

// Tracks the template path chosen via Browse in this dialog session,
// before it is persisted by Save.
let pendingWordTemplatePath = null;
let wordTemplateDefaultAvailable = false;

function openWordTemplateDialog() {
  window.modals.wordTemplateModal.open();
  ipcRenderer.send('get-word-template-settings');
}

function closeWordTemplateDialog() {
  window.modals.wordTemplateModal.close();
}

function renderWordTemplateTheme(theme) {
  const container = document.getElementById('word-template-theme');
  if (!container) return;
  if (!theme || typeof theme !== 'object') {
    container.classList.add('hidden');
    return;
  }

  const accent = document.getElementById('word-template-theme-accent');
  const header = document.getElementById('word-template-theme-header');
  const code = document.getElementById('word-template-theme-code');
  const detail = document.getElementById('word-template-theme-detail');

  const toCss = (hex) => (/^[0-9a-f]{6}$/i.test(hex || '') ? `#${hex}` : '');
  const accentCss = toCss(theme.accentColor);
  const headerTextCss = toCss(theme.headerTextColor);
  const codeShadingCss = toCss(theme.codeShading);

  if (accent) {
    accent.style.backgroundColor = accentCss;
    accent.title = accentCss ? `Accent ${accentCss.toUpperCase()}` : 'Accent';
  }
  if (header) {
    header.style.backgroundColor = accentCss;
    header.style.boxShadow = headerTextCss ? `inset 0 0 0 2px ${headerTextCss}` : '';
    const headerParts = [];
    if (accentCss) headerParts.push(`fill ${accentCss.toUpperCase()}`);
    if (headerTextCss) headerParts.push(`text ${headerTextCss.toUpperCase()}`);
    header.title = headerParts.length
      ? `Table header ${headerParts.join(' / ')}`
      : 'Table header';
  }
  if (code) {
    code.style.backgroundColor = codeShadingCss;
    code.title = codeShadingCss ? `Code shading ${codeShadingCss.toUpperCase()}` : 'Code shading';
  }

  const parts = [];
  if (accentCss) parts.push(`Accent ${accentCss.toUpperCase()}`);
  const major = theme.fonts && theme.fonts.major;
  const minor = theme.fonts && theme.fonts.minor;
  if (major || minor) {
    parts.push(`Headings/Body font: ${major || minor}/${minor || major}`);
  }
  if (theme.codeFont) parts.push(`Code: ${theme.codeFont}`);
  if (theme.asciiFont && theme.asciiFont !== theme.codeFont) {
    parts.push(`ASCII: ${theme.asciiFont}`);
  }
  if (detail) detail.textContent = parts.join(' · ');

  container.classList.remove('hidden');
}

function renderWordTemplateStatus(templateFileName, theme) {
  const statusEl = document.getElementById('word-template-status');
  const titleEl = document.getElementById('word-template-status-title');
  const detailEl = document.getElementById('word-template-status-detail');

  statusEl.classList.remove('wt-status-none', 'wt-status-selected', 'wt-status-missing');

  if (templateFileName) {
    statusEl.classList.add('wt-status-selected');
    titleEl.textContent = templateFileName;
    detailEl.textContent = 'Custom template selected';
  } else if (wordTemplateDefaultAvailable) {
    statusEl.classList.add('wt-status-none');
    titleEl.textContent = 'No template selected';
    detailEl.textContent = 'Using the bundled default template';
  } else {
    statusEl.classList.add('wt-status-missing');
    titleEl.textContent = 'No template selected';
    detailEl.textContent = 'Using default formatting (no default template is bundled)';
  }

  renderWordTemplateTheme(templateFileName ? theme : null);
}

// Populate dialog with current settings from main process
ipcRenderer.on('word-template-settings-data', (event, data) => {
  pendingWordTemplatePath = data.templatePath || null;
  wordTemplateDefaultAvailable = !!data.defaultTemplateAvailable;
  renderWordTemplateStatus(data.templateFileName, data.theme);
  document.getElementById('word-template-start-page').value = data.startPage || 3;
});

// Result of a Browse... click (native picker) or Clear
ipcRenderer.on('word-template-browsed', (event, data) => {
  pendingWordTemplatePath = data.templatePath || null;
  renderWordTemplateStatus(data.templateFileName, data.theme);
});

function saveWordTemplateSettings() {
  const startPageInput = document.getElementById('word-template-start-page');
  let startPage = parseInt(startPageInput.value, 10);
  if (!Number.isFinite(startPage) || startPage < 1) startPage = 1;
  if (startPage > 100) startPage = 100;

  ipcRenderer.send('save-word-template-settings', {
    templatePath: pendingWordTemplatePath,
    startPage,
  });
  closeWordTemplateDialog();
}

document.getElementById('word-template-close').addEventListener('click', closeWordTemplateDialog);
document.getElementById('word-template-cancel').addEventListener('click', closeWordTemplateDialog);
document.getElementById('word-template-save').addEventListener('click', saveWordTemplateSettings);
document.getElementById('word-template-browse').addEventListener('click', () => {
  ipcRenderer.send('browse-word-template');
});
document.getElementById('word-template-clear').addEventListener('click', () => {
  ipcRenderer.send('clear-word-template');
});

window.openWordTemplateDialog = openWordTemplateDialog;

ipcRenderer.on('open-word-template-dialog', () => {
  openWordTemplateDialog();
});

// Command Palette - initialized via CommandPalette class
// (see DOMContentLoaded handler for registration of commands)

// ============================================================================
// PANE RESIZING
// ============================================================================

let isResizing = false;
let currentResizer = null;
document.addEventListener('mousedown', (e) => {
  if (e.target.classList.contains('pane-resizer')) {
    isResizing = true;
    currentResizer = e.target;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }
});
document.addEventListener('mousemove', (e) => {
  if (!isResizing) return;
  const container = currentResizer.parentElement;
  const editorPane = currentResizer.previousElementSibling;
  const previewPane = currentResizer.nextElementSibling;
  const containerRect = container.getBoundingClientRect();
  const containerWidth = containerRect.width;
  const mouseX = e.clientX - containerRect.left;

  // Calculate percentages (minimum 20%, maximum 80% for each pane)
  let editorPercentage = (mouseX / containerWidth) * 100;
  editorPercentage = Math.max(20, Math.min(80, editorPercentage));
  const previewPercentage = 100 - editorPercentage;
  editorPane.style.flex = `0 0 ${editorPercentage}%`;
  previewPane.style.flex = `0 0 ${previewPercentage}%`;
});
document.addEventListener('mouseup', () => {
  if (isResizing) {
    isResizing = false;
    currentResizer = null;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }
});

// ============================================
// Insert Content from Generator Windows
// ============================================
ipcRenderer.on('insert-content', (event, content) => {
  if (tabManager) {
    tabManager.insertAtCursor(content);
    const activeTabId = tabManager.activeTabId;
    const tab = tabManager.tabs.get(activeTabId);
    if (tab) {
      tab.isDirty = true;
      tabManager.updatePreview(activeTabId);
      tabManager.updateTabBar();
    }
  }
});

// ============================================
// PDF VIEWER FUNCTIONALITY
// ============================================

// Legacy PDF viewer globals - kept for PDF editor dialogs that still use them
let pdfDoc = null;
let pdfCurrentPage = 1;
let pdfZoomLevel = 1.0;
let pdfRotation = 0;
let pdfFilePath = null;

// Initialize PDF.js
// Lazy-load pdfjs-dist only when PDF viewer is needed
let _pdfjsLib;
function getPdfjsLib() {
  if (!_pdfjsLib) {
    _pdfjsLib = require('pdfjs-dist');
    // The bundled PDF.js worker is copied beside index.html by
    // scripts/build-renderer.js and loaded from 'self' under CSP.
    _pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      'pdf.worker.mjs',
      window.location.href
    ).href;
  }
  return _pdfjsLib;
}

// pdfjs-dist v6 requires a data/url/range object (a bare path is rejected).
// Bytes arrive through the validated preload file bridge (no Node fs here).
// Build the PDF.js loading task with password-prompt support for encrypted
// PDFs. The password is kept only in the tab's memory and never persisted.
function pdfLoadTaskFactory(pdfjs) {
  return (options) => pdfjs.getDocument(options);
}

async function askPdfPassword({ incorrect }) {
  const { showFormDialog } = require('./renderer/prompt-dialog');
  const result = await showFormDialog({
    title: 'Password Required',
    confirmLabel: 'Unlock PDF',
    fields: [
      {
        name: 'password',
        label: incorrect
          ? 'Incorrect password — enter the PDF password again:'
          : 'This PDF is password protected. Enter its password:',
        type: 'password',
      },
    ],
  });
  return result === null ? null : result.password;
}

async function openPdfDocumentPrompted(filePath) {
  const { openPdfDocumentWithPassword } = require('./renderer/pdf-password');
  const pdfjs = getPdfjsLib();
  return openPdfDocumentWithPassword({
    loadTaskFactory: pdfLoadTaskFactory(pdfjs),
    filePath,
    readBytes: (target) => window.electronAPI.file.readBytes(target),
    askPassword: askPdfPassword,
  });
}

// Open PDF file - now creates a tab instead of replacing the entire view
async function openPdfFile(filePath) {
  // Check if this PDF is already open in a tab
  for (const [tabId, tab] of tabManager.tabs) {
    if (tab.type === 'pdf' && tab.filePath === filePath) {
      // Just switch to the existing tab
      tabManager.switchToTab(tabId);
      return;
    }
  }

  // Create a new PDF tab
  tabManager.createPdfTab(filePath);
}

// Render PDF page
async function renderPdfPage(pageNum) {
  if (!pdfDoc) return;
  try {
    const page = await pdfDoc.getPage(pageNum);
    const canvas = document.getElementById('pdf-canvas');
    const ctx = canvas.getContext('2d');

    // Calculate viewport with zoom and rotation
    const viewport = page.getViewport({
      scale: pdfZoomLevel,
      rotation: pdfRotation,
    });
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const renderContext = {
      canvasContext: ctx,
      viewport: viewport,
    };
    await page.render(renderContext).promise;

    // Update page input
    document.getElementById('pdf-page-input').value = pageNum;
  } catch (error) {
    console.error('Error rendering PDF page:', error);
  }
}

// PDF navigation handlers
document.getElementById('pdf-prev-page')?.addEventListener('click', async () => {
  if (pdfCurrentPage > 1) {
    pdfCurrentPage--;
    await renderPdfPage(pdfCurrentPage);
  }
});
document.getElementById('pdf-next-page')?.addEventListener('click', async () => {
  if (pdfDoc && pdfCurrentPage < pdfDoc.numPages) {
    pdfCurrentPage++;
    await renderPdfPage(pdfCurrentPage);
  }
});
document.getElementById('pdf-page-input')?.addEventListener('change', async (e) => {
  const pageNum = parseInt(e.target.value);
  if (pdfDoc && pageNum >= 1 && pageNum <= pdfDoc.numPages) {
    pdfCurrentPage = pageNum;
    await renderPdfPage(pdfCurrentPage);
  }
});

// PDF zoom handlers
document.getElementById('pdf-zoom-out')?.addEventListener('click', async () => {
  if (pdfZoomLevel > 0.25) {
    pdfZoomLevel -= 0.25;
    document.getElementById('pdf-zoom-level').textContent = Math.round(pdfZoomLevel * 100) + '%';
    await renderPdfPage(pdfCurrentPage);
  }
});
document.getElementById('pdf-zoom-in')?.addEventListener('click', async () => {
  if (pdfZoomLevel < 4.0) {
    pdfZoomLevel += 0.25;
    document.getElementById('pdf-zoom-level').textContent = Math.round(pdfZoomLevel * 100) + '%';
    await renderPdfPage(pdfCurrentPage);
  }
});
document.getElementById('pdf-fit-width')?.addEventListener('click', async () => {
  if (!pdfDoc) return;
  const page = await pdfDoc.getPage(pdfCurrentPage);
  const viewport = page.getViewport({
    scale: 1,
    rotation: pdfRotation,
  });
  const containerWidth = document.getElementById('pdf-viewer').clientWidth - 40;
  pdfZoomLevel = containerWidth / viewport.width;
  document.getElementById('pdf-zoom-level').textContent = Math.round(pdfZoomLevel * 100) + '%';
  await renderPdfPage(pdfCurrentPage);
});
document.getElementById('pdf-fit-page')?.addEventListener('click', async () => {
  if (!pdfDoc) return;
  const page = await pdfDoc.getPage(pdfCurrentPage);
  const viewport = page.getViewport({
    scale: 1,
    rotation: pdfRotation,
  });
  const container = document.getElementById('pdf-viewer');
  const containerWidth = container.clientWidth - 40;
  const containerHeight = container.clientHeight - 40;
  const scaleX = containerWidth / viewport.width;
  const scaleY = containerHeight / viewport.height;
  pdfZoomLevel = Math.min(scaleX, scaleY);
  document.getElementById('pdf-zoom-level').textContent = Math.round(pdfZoomLevel * 100) + '%';
  await renderPdfPage(pdfCurrentPage);
});

// PDF rotation handlers
document.getElementById('pdf-rotate-left')?.addEventListener('click', async () => {
  pdfRotation = (pdfRotation - 90 + 360) % 360;
  await renderPdfPage(pdfCurrentPage);
});
document.getElementById('pdf-rotate-right')?.addEventListener('click', async () => {
  pdfRotation = (pdfRotation + 90) % 360;
  await renderPdfPage(pdfCurrentPage);
});

// Close PDF viewer
document.getElementById('pdf-close')?.addEventListener('click', () => {
  closePdfViewer();
});
async function closePdfViewer() {
  // Legacy PDF viewer close - for backward compatibility with PDF editor dialogs
  if (pdfDoc) {
    try {
      await pdfDoc.destroy();
    } catch (e) {
      console.warn('Error destroying PDF:', e);
    }
  }
  pdfDoc = null;
  pdfFilePath = null;

  // If we're using the new tab-based system, close the current PDF tab
  if (tabManager) {
    const activeTab = tabManager.tabs.get(tabManager.activeTabId);
    if (activeTab && activeTab.type === 'pdf') {
      tabManager.closeTab(tabManager.activeTabId);
      return;
    }
  }

  // Legacy: Hide PDF viewer container
  document.getElementById('pdf-viewer-container')?.classList.add('hidden');

  // Show markdown tabs, tab bar, and toolbar
  document.getElementById('tab-bar')?.classList.remove('hidden');
  document.querySelectorAll('.tab-content').forEach((tc) => tc.classList.remove('hidden'));
  document.querySelector('.toolbar')?.classList.remove('hidden');

  // Activate the correct markdown tab
  if (tabManager) {
    const activeTab = document.querySelector(
      `.tab-content[data-tab-id="${tabManager.activeTabId}"]`
    );
    if (activeTab) activeTab.classList.add('active');
    tabManager.updatePreview(tabManager.activeTabId);
  }
  document.getElementById('status-text').textContent = 'Ready';
}

// Handle PDF file open from main process
ipcRenderer.on('open-pdf-file', (event, filePath) => {
  openPdfFile(filePath);
});

// ============================================
// PDF EDITOR TOOLBAR BUTTONS
// ============================================

// Helper function to trigger PDF editor dialog
function openPdfEditorDialog(operation) {
  // Use the opened PDF file if available, otherwise prompt
  if (pdfFilePath) {
    ipcRenderer.send('show-pdf-editor-from-toolbar', {
      operation,
      filePath: pdfFilePath,
    });
  } else {
    ipcRenderer.send('show-pdf-editor-from-toolbar', {
      operation,
      filePath: null,
    });
  }
}

// PDF Editor toolbar button handlers
document.getElementById('pdf-tb-merge')?.addEventListener('click', () => {
  openPdfEditorDialog('merge');
});
document.getElementById('pdf-tb-split')?.addEventListener('click', () => {
  openPdfEditorDialog('split');
});
document.getElementById('pdf-tb-compress')?.addEventListener('click', () => {
  openPdfEditorDialog('compress');
});
document.getElementById('pdf-tb-rotate')?.addEventListener('click', () => {
  openPdfEditorDialog('rotate');
});
document.getElementById('pdf-tb-delete')?.addEventListener('click', () => {
  openPdfEditorDialog('delete');
});
document.getElementById('pdf-tb-reorder')?.addEventListener('click', () => {
  openPdfEditorDialog('reorder');
});
document.getElementById('pdf-tb-watermark')?.addEventListener('click', () => {
  openPdfEditorDialog('watermark');
});
document.getElementById('pdf-tb-encrypt')?.addEventListener('click', () => {
  openPdfEditorDialog('encrypt');
});
document.getElementById('pdf-tb-decrypt')?.addEventListener('click', () => {
  openPdfEditorDialog('decrypt');
});
document.getElementById('pdf-tb-extract-text')?.addEventListener('click', () => {
  openPdfEditorDialog('extractText');
});
document.getElementById('pdf-tb-page-numbers')?.addEventListener('click', () => {
  openPdfEditorDialog('pageNumbers');
});
document.getElementById('pdf-tb-crop')?.addEventListener('click', () => {
  openPdfEditorDialog('crop');
});
document.getElementById('pdf-tb-extract-images')?.addEventListener('click', () => {
  openPdfEditorDialog('extractImages');
});

// ============================================
// DYNAMIC PANE RESIZER
// ============================================

function initPaneResizer(tabId) {
  const resizer = document.getElementById(`pane-resizer-${tabId}`);
  const editorPane = document.getElementById(`editor-pane-${tabId}`);
  const previewPane = document.getElementById(`preview-pane-${tabId}`);
  const tabContent = document.getElementById(`tab-content-${tabId}`);
  if (!resizer || !editorPane || !previewPane) return;
  let isResizing = false;
  let startX = 0;
  let startEditorWidth = 0;
  resizer.addEventListener('mousedown', (e) => {
    isResizing = true;
    startX = e.clientX;
    startEditorWidth = editorPane.offsetWidth;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });
  document.addEventListener('mousemove', (e) => {
    if (!isResizing) return;
    const containerWidth = tabContent.offsetWidth;
    const deltaX = e.clientX - startX;
    let newEditorWidth = startEditorWidth + deltaX;

    // Minimum widths
    const minWidth = 150;
    const maxWidth = containerWidth - minWidth - 6; // 6px for resizer

    newEditorWidth = Math.max(minWidth, Math.min(maxWidth, newEditorWidth));
    const editorPercent = (newEditorWidth / containerWidth) * 100;
    const previewPercent = 100 - editorPercent - 1; // 1% for resizer

    editorPane.style.flex = `0 0 ${editorPercent}%`;
    previewPane.style.flex = `0 0 ${previewPercent}%`;
  });
  document.addEventListener('mouseup', () => {
    if (isResizing) {
      isResizing = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    }
  });
}

// Initialize resizer for first tab
document.addEventListener('DOMContentLoaded', () => {
  initPaneResizer(1);
});

// ============================================
// IMAGE/AUDIO/VIDEO CONVERTER HANDLERS
// These require external tools (ImageMagick, FFmpeg)
// ============================================

ipcRenderer.on('show-image-tool', (event, tool) => {
  notifyUser(
    `Image ${tool} requires ImageMagick. Install it from imagemagick.org to enable this tool.`,
    'info',
    {
      duration: 5000,
    }
  );
});
ipcRenderer.on('show-audio-tool', (event, tool) => {
  notifyUser(
    `Audio ${tool} requires FFmpeg. Install it from ffmpeg.org to enable this tool.`,
    'info',
    {
      duration: 5000,
    }
  );
});
ipcRenderer.on('show-video-tool', (event, tool) => {
  notifyUser(
    `Video ${tool} requires FFmpeg. Install it from ffmpeg.org to enable this tool.`,
    'info',
    {
      duration: 5000,
    }
  );
});

// ============================================
// PDF EDITOR VISUAL PAGE SIDEBAR HANDLERS
// ============================================
let pdfDocInstance = null;
let pdfPreviewState = {
  pages: [],
  filePath: '',
};
function onPDFFileSelected(inputId, filePath) {
  const eligibleInputs = ['rotate-input-path', 'delete-input-path', 'reorder-input-path'];
  if (!eligibleInputs.includes(inputId)) {
    return;
  }
  const sidebar = document.getElementById('pdf-thumbnail-sidebar');
  if (sidebar) {
    sidebar.classList.remove('hidden');
  }
  const body = document.querySelector('.pdf-editor-body');
  if (body) {
    body.classList.add('side-by-side');
  }
  loadPDFThumbnails(filePath);
}
async function loadPDFThumbnails(filePath) {
  const grid = document.getElementById('pdf-thumbnail-grid');
  if (!grid) return;

  // Reset previous inputs
  const rotateInput = document.getElementById('rotate-pages');
  if (rotateInput) rotateInput.value = '';
  const deleteInput = document.getElementById('delete-pages');
  if (deleteInput) deleteInput.value = '';
  const reorderInput = document.getElementById('reorder-pages');
  if (reorderInput) reorderInput.value = '';
  grid.innerHTML = '<div class="loading-thumbnails">Loading page thumbnails...</div>';
  try {
    const loaded = await openPdfDocumentPrompted(filePath);
    pdfDocInstance = loaded.document;
    pdfPreviewState.filePath = filePath;
    pdfPreviewState.pages = [];
    for (let i = 1; i <= pdfDocInstance.numPages; i++) {
      pdfPreviewState.pages.push({
        originalPageNum: i,
        rotation: 0,
        isDeleted: false,
      });
    }
    renderThumbnailGrid();
  } catch (err) {
    if (err && err.code === 'PDF_PASSWORD_CANCELLED') {
      grid.textContent = '';
      const message = document.createElement('div');
      message.className = 'thumbnail-error';
      message.textContent = 'This PDF is password protected. Enter its password to load thumbnails.';
      grid.appendChild(message);
      return;
    }
    console.error('Error loading PDF thumbnails:', err);
    grid.innerHTML = '<div class="thumbnail-error">Failed to load PDF thumbnails.</div>';
  }
}
function renderThumbnailGrid() {
  const grid = document.getElementById('pdf-thumbnail-grid');
  if (!grid || !pdfDocInstance) return;
  grid.innerHTML = '';
  pdfPreviewState.pages.forEach((pageInfo, index) => {
    const card = document.createElement('div');
    card.className = 'pdf-thumbnail-card';
    if (pageInfo.isDeleted) {
      card.classList.add('marked-delete');
    }
    const heading = document.createElement('div');
    heading.className = 'pdf-thumbnail-header';
    heading.innerHTML = `<span class="badge">Page ${pageInfo.originalPageNum}</span>`;
    const canvasContainer = document.createElement('div');
    canvasContainer.className = 'canvas-container';
    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-thumbnail-canvas';
    if (pageInfo.rotation > 0) {
      canvas.classList.add('rot' + pageInfo.rotation);
    }
    canvasContainer.appendChild(canvas);

    // Render thumbnail canvas
    renderThumbnail(pdfDocInstance, pageInfo.originalPageNum, canvas, pageInfo.rotation);
    const controlsRow = document.createElement('div');
    controlsRow.className = 'pdf-thumbnail-controls';

    // Rotate Button
    const rotateBtn = document.createElement('button');
    rotateBtn.type = 'button';
    rotateBtn.className = 'btn-rotate-thumbnail';
    rotateBtn.innerHTML = '↻ Rotate 90°';
    rotateBtn.addEventListener('click', () => {
      pageInfo.rotation = (pageInfo.rotation + 90) % 360;
      canvas.className = 'pdf-thumbnail-canvas';
      if (pageInfo.rotation > 0) {
        canvas.classList.add('rot' + pageInfo.rotation);
      }
      renderThumbnail(pdfDocInstance, pageInfo.originalPageNum, canvas, pageInfo.rotation);
      syncRotateInput();
    });

    // Delete Checkbox
    const deleteLabel = document.createElement('label');
    deleteLabel.className = 'delete-thumbnail-checkbox';
    const deleteChk = document.createElement('input');
    deleteChk.type = 'checkbox';
    deleteChk.checked = pageInfo.isDeleted;
    deleteChk.addEventListener('change', (e) => {
      pageInfo.isDeleted = e.target.checked;
      card.classList.toggle('marked-delete', pageInfo.isDeleted);
      syncDeleteInput();
    });
    deleteLabel.appendChild(deleteChk);
    deleteLabel.appendChild(document.createTextNode(' Delete'));

    // Reorder buttons
    const reorderDiv = document.createElement('div');
    reorderDiv.className = 'pdf-thumbnail-reorder';
    const leftBtn = document.createElement('button');
    leftBtn.type = 'button';
    leftBtn.className = 'btn-reorder-left';
    leftBtn.innerHTML = '◀';
    leftBtn.disabled = index === 0;
    leftBtn.addEventListener('click', () => {
      const temp = pdfPreviewState.pages[index];
      pdfPreviewState.pages[index] = pdfPreviewState.pages[index - 1];
      pdfPreviewState.pages[index - 1] = temp;
      renderThumbnailGrid();
      syncReorderInput();
    });
    const rightBtn = document.createElement('button');
    rightBtn.type = 'button';
    rightBtn.className = 'btn-reorder-right';
    rightBtn.innerHTML = '▶';
    rightBtn.disabled = index === pdfPreviewState.pages.length - 1;
    rightBtn.addEventListener('click', () => {
      const temp = pdfPreviewState.pages[index];
      pdfPreviewState.pages[index] = pdfPreviewState.pages[index + 1];
      pdfPreviewState.pages[index + 1] = temp;
      renderThumbnailGrid();
      syncReorderInput();
    });
    reorderDiv.appendChild(leftBtn);
    reorderDiv.appendChild(rightBtn);
    controlsRow.appendChild(rotateBtn);
    controlsRow.appendChild(deleteLabel);
    controlsRow.appendChild(reorderDiv);
    card.appendChild(heading);
    card.appendChild(canvasContainer);
    card.appendChild(controlsRow);
    grid.appendChild(card);
  });
}
async function renderThumbnail(pdfDoc, originalPageNum, canvasElement, _rotation) {
  try {
    const page = await pdfDoc.getPage(originalPageNum);
    const ctx = canvasElement.getContext('2d');

    // Render at a fixed width of 100px
    const unscaledViewport = page.getViewport({
      scale: 1,
      rotation: 0,
    });
    const scale = 100 / unscaledViewport.width;
    const viewport = page.getViewport({
      scale: scale,
      rotation: 0,
    });
    canvasElement.width = viewport.width;
    canvasElement.height = viewport.height;
    await page.render({
      canvasContext: ctx,
      viewport: viewport,
    }).promise;
  } catch (err) {
    console.error('Error rendering page canvas:', err);
  }
}
function syncRotateInput() {
  const rotatedPages = pdfPreviewState.pages
    .filter((p) => p.rotation > 0)
    .map((p) => p.originalPageNum);
  const rotateInput = document.getElementById('rotate-pages');
  if (rotateInput) {
    rotateInput.value = rotatedPages.join(', ');
  }
}
function syncDeleteInput() {
  const deletedPages = pdfPreviewState.pages
    .filter((p) => p.isDeleted)
    .map((p) => p.originalPageNum);
  const deleteInput = document.getElementById('delete-pages');
  if (deleteInput) {
    deleteInput.value = deletedPages.join(', ');
  }
}
function syncReorderInput() {
  const order = pdfPreviewState.pages.map((p) => p.originalPageNum);
  const reorderInput = document.getElementById('reorder-pages');
  if (reorderInput) {
    reorderInput.value = order.join(', ');
  }
}

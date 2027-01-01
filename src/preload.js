/**
 * Preload Script for PanConverter
 *
 * This script creates a secure bridge between the main process and renderer process.
 * It exposes only specific IPC channels, preventing direct Node.js access in the renderer.
 *
 * Security Benefits:
 * - No direct access to Node.js APIs (fs, path, child_process, etc.)
 * - All IPC channels are explicitly whitelisted
 * - Prevents XSS from escalating to full system access
 *
 * @version 4.4.1
 */

const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Define allowed IPC channels for security
const ALLOWED_SEND_CHANNELS = [
  // File operations
  'save-file',
  'save-current-file',
  'set-current-file',
  'save-recent-files',
  'clear-recent-files',
  'renderer-ready',
  'select-custom-css',
  'metadata:strip',

  // Theme
  'get-theme',
  'get-app-theme',

  // Print
  'do-print',
  'do-print-with-options',

  // Export
  'export-with-options',
  'export-spreadsheet',

  // Plugin export formats
  'plugin-export-formats-registered',
  'plugin-export-format-result',

  // AI Assistant plugin (completions proxied through main; keys stay there)
  'ai-assistant:complete',
  'ai-assistant:status',
  'ai-assistant:list-models',
  'ai-assistant:test-connection',
  'ai-assistant:stream-start',
  'ai-assistant:stream-cancel',

  // Inline AI assist confirm helpers
  'ai-assistant:confirm-info',

  // v4.13.0 — Inline AI assist streaming (Cmd+K in editor)
  'ai-assist-stream:start',
  'ai-assist-stream:cancel',

  // v4.13.0 — auto-update (electron-updater)
  'updates:check',
  'updates:install',

  // Batch conversion
  'batch-convert',
  'select-folder',

  // Universal converter
  'universal-convert',
  'universal-convert-batch',

  // Image converter
  'process-image-operation',
  'select-image-folder',
  'batch-image-operation',

  // Audio converter
  'process-audio-operation',
  'batch-audio-operation',

  // Video converter
  'process-video-operation',
  'batch-video-operation',

  // Header/Footer
  'get-header-footer-settings',
  'save-header-footer-settings',
  'browse-header-footer-logo',
  'save-header-footer-logo',
  'clear-header-footer-logo',

  // Word template settings
  'get-word-template-settings',
  'save-word-template-settings',
  'browse-word-template',
  'clear-word-template',

  // Export presets (invoke channels — gated by this same array)
  'get-export-presets',
  'save-export-preset',
  'delete-export-preset',

  // Batch conversion recipes (invoke channels — gated by this same array)
  'get-batch-recipes',
  'save-batch-recipe',
  'delete-batch-recipe',

  // Page settings
  'get-page-settings',
  'update-page-settings',

  // PDF operations
  'process-pdf-operation',
  'pdf:annotations',
  // v5 — structured document review comparison
  'compare-documents',
  // v5 — web capture to Markdown + bookmark import
  'web-capture:url',
  'web-capture:import-bookmarks',
  // v5 — backup / restore and portable data directory
  'backup:status',
  'backup:export',
  'backup:restore',
  'get-pdf-page-count',
  'get-pdf-form-fields',
  'get-pdf-capabilities',
  'select-pdf-folder',
  'batch-pdf-operation',

  // ASCII generator (separate window)
  'open-ascii-generator',

  // Flowchart generator (standalone window — v4.9.6)
  'open-flowchart-generator',

  // Flowchart generator: dialog-based file save (v4.12.0)
  'save-text-file',
  'open-text-file-dialog',

  // ASCII art generator (standalone window — invoke channels)
  'ascii:generate',
  'ascii:list-fonts',
  'ascii:get-font-meta',
  'ascii:save',
  'ascii:copy',
  'ascii:last-font',
  'ascii:list-custom-fonts',
  'ascii:import-font',
  'ascii:delete-custom-font',
  'templates:list',
  'templates:save',
  'templates:delete',
  'templates:import',
  'templates:export',

  // Table generator (separate window)
  'open-table-generator',

  // Insert generated content
  'insert-generated-content',

  // Image paste/drop
  'save-pasted-image',

  // Templates
  'load-template',

  // File Explorer
  'list-directory',
  'read-file',
  'write-file',
  'delete-file',
  'trash:list',
  'trash:move',
  'trash:restore',
  'trash:purge',
  'trash:empty',
  'ensure-directory',
  'path-exists',
  'is-directory',
  'copy-path',
  'move-path',

  // Git
  'git-status',
  'git-stage',
  'git-commit',
  'git-log',
  'git-branches',
  'git-checkout',
  'git-push',
  'git-pull',

  // Snippets
  'get-snippets',
  'save-snippet',
  'delete-snippet',

  // Code execution (REPL)
  'execute-code',

  // File open by path
  'open-file-path',

  // PDF editor from toolbar
  'show-pdf-editor-from-toolbar',

  // Menu triggers
  'menu-open',
  'export',

  // Git diff
  'git-diff',
  'git-stage-hunk',
  'git-discard-hunk',
  'git-conflicts',
  'git-resolve-conflict',
  'git-log-graph',

  // Plugin settings
  'plugin-settings:get',
  'plugin-settings:set',

  // Monospace font settings
  'get-monospace-settings',
  'set-monospace-settings',

  // Vim keybinding mode
  'get-vim-mode',
  'set-vim-mode',

  // Editor sync-scroll + writing goal settings
  'get-sync-preview-scroll',
  'set-sync-preview-scroll',
  'get-writing-goal',
  'set-writing-goal',
  'preferences:get',
  'preferences:update',
  'shortcuts:get',
  'shortcuts:save',
  'local-llama:status',
  'local-llama:detect',
  'local-llama:save-config',
  'local-llama:load',
  'local-llama:unload',
  'local-llama:browse-model',
  'local-llama:scan-servers',
  'office:pick-file',
  'office:preview',
  'office:to-markdown',
  'pdf:annotations-pick-file',
  'diagnostics:status',
  'diagnostics:set-enabled',
  'diagnostics:capture',
  'diagnostics:list',
  'diagnostics:report',
  'diagnostics:export',
  'diagnostics:clear',
  'publish:save-bundle',
  'publish:gist',
  'pdf:text-tools-available',
  'pdf:to-markdown',
  'pdf:ocr-to-markdown',
  'plantuml:remote-enabled',
  'plantuml:set-remote-enabled',
  'plantuml:render-remote',

  // PlantUML local rendering (optional CLI)
  'plantuml:available',
  'plantuml:render',

  // MarkItDown import (optional Python CLI)
  'markitdown:available',
  'markitdown:convert',

  // Quick Note scratchpad
  'quick-note:save',
  'quick-note:hide',

  // Quick-switcher (Cmd+P workspace file picker)
  'quick-switcher:list-files',
  'recent-files:get',

  // Document version history
  'version-history:list',
  'version-history:read',
  'version-history:save',
  'version-history:delete',
  'version-history:prune',
  'version-history:usage',
  'version-history:export',

  // Autosave + crash-recovery buffer
  'autosave:write',
  'autosave:read',
  'autosave:clear',
  'autosave:list',

  // Daily notes (one file per local date)
  'daily-notes:open-today',
  'daily-notes:list',

  // Daily-note template gallery
  'daily-templates:list',
  'daily-templates:save',
  'daily-templates:delete',
  'daily-templates:apply',

  // Workspace content search (tag/wikilink-aware)
  'workspace-search:query',

  // Doc-aware Q&A (chunk-level ranking over the workspace)
  'doc-qa:ask',
  'doc-qa:answer',

  // Persistent local RAG index (v5)
  'rag:query',
  'rag:status',
  'rag:clear',

  // Security / privacy (v5)
  'security:storage-status',
  'security:confirm-remote-context',

  // Smart-paste: URL → page title
  'url-title:fetch',

  // Main-window bundle additions (sandboxed renderer bridge)
  'get-app-version',
  'image:import',
  'open-external',
  'select-image-file',
  'read-file-binary',
  'clipboard:write',
  'batch-jobs:list',
  'batch-jobs:create',
  'batch-jobs:start',
  'batch-jobs:cancel',
  'batch-jobs:retry',
  'batch-jobs:remove',
  'batch-jobs:clear',
  'batch-jobs:pick-folder',
  'file:exists-sync',
  'file:read-text-sync',
  'read-file-binary-sync',
  'print:font-data-uri',
];

const ALLOWED_RECEIVE_CHANNELS = [
  // File operations
  'file-new',
  'file-opened',
  'file-save',
  'get-content-for-save',
  'get-content-for-spreadsheet',
  'recent-files-cleared',
  'load-custom-css',
  'clear-custom-css',

  // UI toggles
  'toggle-preview',
  'toggle-find',

  // Theme
  'theme-changed',
  'theme-data',

  // Edit operations
  'undo',
  'redo',

  // Font
  'adjust-font-size',
  'monospace-setting-change',

  // Print
  'print-preview',
  'print-preview-styled',

  // Export dialogs
  'show-export-dialog',
  'show-batch-dialog',
  'show-universal-converter-dialog',
  'show-table-generator',
  'show-pdf-editor-dialog',
  'show-document-compare',
  'show-web-capture',
  'show-ai-slop-checker',
  'show-prompt-library-dialog',
  'show-lint-dialog',
  'show-frontmatter-dialog',
  'show-rename-note-dialog',
  'trash-current-file',
  'show-plugin-manager',
  'show-preferences-dialog',
  'show-shortcuts-dialog',
  'show-publish-dialog',
  'show-pdf-annotations-dialog',
  'show-office-preview-dialog',
  'show-local-models-dialog',
  'show-diagnostics-dialog',
  'show-template-manager-dialog',
  'show-batch-jobs-dialog',
  'ai-assistant:settings-changed',
  'shortcuts-changed',
  'diagnostics-changed',
  'locale-changed',
  'pdf-to-markdown',
  'pdf-ocr-to-markdown',

  // Converter dialogs
  'show-image-converter',
  'show-audio-converter',
  'show-video-converter',

  // PDF viewer
  'open-pdf-viewer',

  // Conversion status
  'conversion-status',
  'conversion-complete',
  'batch-progress',
  'pdf-batch-progress',
  'image-conversion-complete',
  'audio-conversion-complete',
  'video-conversion-complete',

  // Batch media operations (Image/Audio/Video Tools dialog batch mode)
  'media-batch-progress',
  'media-batch-complete',

  // Folder selection
  'folder-selected',
  'pdf-folder-selected',
  'image-folder-selected',

  // Header/Footer
  'header-footer-settings-data',
  'header-footer-logo-selected',
  'header-footer-logo-saved',

  // Word template settings
  'word-template-settings-data',
  'word-template-browsed',
  'open-word-template-dialog',

  // Page settings
  'page-settings-data',

  // PDF operations
  'pdf-page-count',
  'pdf-form-fields',
  'pdf-operation-complete',
  'pdf-operation-error',
  'pdf-batch-complete',

  // Table Generator
  'show-table-generator-window',

  // Header/Footer dialog
  'open-header-footer-dialog',
  'header-footer-logo-cleared',

  // PDF operation progress
  'pdf-operation-progress',

  // Insert content from generator windows
  'insert-content',

  // Batch converter
  'show-batch-converter',

  // v4 menu-triggered events
  'load-template-menu',
  'toggle-command-palette',
  'toggle-sidebar-panel',
  'toggle-bottom-panel',

  // v4.13.0 — quick-switcher overlay trigger
  'show-quick-switcher',

  // v4.13.0 — auto-update status events from main
  'updates:status',

  // Plugin export formats
  'run-plugin-export-format',

  // Main-window renderer events
  'ai-assist-stream:chunk',
  'ai-assist-stream:done',
  'ai-assist-stream:error',
  'ai-assistant:stream-chunk',
  'ai-assistant:stream-done',
  'ai-assistant:stream-error',
  'app-theme-changed',
  'open-pdf-file',
  'plantuml-remote-changed',
  'show-image-tool',
  'show-audio-tool',
  'show-video-tool',
  'sync-preview-scroll-changed',
  'vim-setting-change',
  'writing-goal-changed',
];

/**
 * Secure API exposed to renderer process
 * Access via window.electronAPI in renderer
 */
contextBridge.exposeInMainWorld('electronAPI', {
  // ============================================
  // SEND METHODS (Renderer -> Main)
  // ============================================

  /**
   * Send a message to the main process
   * @param {string} channel - IPC channel name
   * @param {any} data - Data to send
   */
  send: (channel, data) => {
    if (ALLOWED_SEND_CHANNELS.includes(channel)) {
      ipcRenderer.send(channel, data);
    } else {
      console.warn(`[Preload] Blocked send to unauthorized channel: ${channel}`);
    }
  },

  /**
   * Synchronous IPC invoke for the small set of whitelisted read-only bridge
   * helpers (file existence/text checks and embedded font data URI).
   */
  sendSync: (channel, data) => {
    if (ALLOWED_SEND_CHANNELS.includes(channel)) {
      return ipcRenderer.sendSync(channel, data);
    }
    console.warn(`[Preload] Blocked sendSync to unauthorized channel: ${channel}`);
    return null;
  },

  /**
   * Invoke a main process handler and get a response
   * @param {string} channel - IPC channel name
   * @param {any} data - Data to send
   * @returns {Promise<any>} Response from main process
   */
  invoke: async (channel, data) => {
    if (ALLOWED_SEND_CHANNELS.includes(channel)) {
      return await ipcRenderer.invoke(channel, data);
    } else {
      console.warn(`[Preload] Blocked invoke to unauthorized channel: ${channel}`);
      return null;
    }
  },

  // ============================================
  // RECEIVE METHODS (Main -> Renderer)
  // ============================================

  /**
   * Register a listener for messages from main process
   * @param {string} channel - IPC channel name
   * @param {Function} callback - Function to call with received data
   * @returns {Function} Cleanup function to remove listener
   */
  on: (channel, callback) => {
    if (ALLOWED_RECEIVE_CHANNELS.includes(channel)) {
      const subscription = (event, ...args) => callback(...args);
      ipcRenderer.on(channel, subscription);

      // Return cleanup function
      return () => {
        ipcRenderer.removeListener(channel, subscription);
      };
    } else {
      console.warn(`[Preload] Blocked listener for unauthorized channel: ${channel}`);
      return () => {}; // No-op cleanup
    }
  },

  /**
   * Register a one-time listener for messages from main process
   * @param {string} channel - IPC channel name
   * @param {Function} callback - Function to call with received data
   */
  once: (channel, callback) => {
    if (ALLOWED_RECEIVE_CHANNELS.includes(channel)) {
      ipcRenderer.once(channel, (event, ...args) => callback(...args));
    } else {
      console.warn(`[Preload] Blocked once listener for unauthorized channel: ${channel}`);
    }
  },

  /**
   * Remove all listeners for a channel
   * @param {string} channel - IPC channel name
   */
  removeAllListeners: (channel) => {
    if (ALLOWED_RECEIVE_CHANNELS.includes(channel)) {
      ipcRenderer.removeAllListeners(channel);
    }
  },

  // ============================================
  // CONVENIENCE METHODS
  // ============================================

  // File Operations
  // AI/provenance metadata stripping (lossless; supports md/html/images/pdf/
  // docx/epub/audio/video). Paths are chosen by the renderer or a main-process
  // dialog; the main process verifies content before writing.
  metadata: {
    strip: (paths, dryRun = false) => ipcRenderer.invoke('metadata:strip', { paths, dryRun }),
  },

  file: {
    save: (filePath, content) => ipcRenderer.send('save-file', { path: filePath, content }),
    saveCurrent: (content) => ipcRenderer.send('save-current-file', content),
    setCurrent: (filePath) => ipcRenderer.send('set-current-file', filePath),
    saveRecent: (recentFiles) => ipcRenderer.send('save-recent-files', recentFiles),
    clearRecent: () => ipcRenderer.send('clear-recent-files'),
    rendererReady: () => ipcRenderer.send('renderer-ready'),
    read: (filePath) => ipcRenderer.invoke('read-file', filePath),
    write: (filePath, content) => ipcRenderer.invoke('write-file', { path: filePath, content }),
    delete: (filePath) => ipcRenderer.invoke('delete-file', filePath),
    ensureDir: (dirPath) => ipcRenderer.invoke('ensure-directory', dirPath),
    exists: (filePath) => ipcRenderer.invoke('path-exists', filePath),
    isDirectory: (filePath) => ipcRenderer.invoke('is-directory', filePath),
    copy: (source, destination) => ipcRenderer.invoke('copy-path', { source, destination }),
    move: (source, destination) => ipcRenderer.invoke('move-path', { source, destination }),
    // Sandboxed-renderer read bridges (validated in main.js)
    readBytes: (filePath) => ipcRenderer.invoke('read-file-binary', filePath),
    existsSync: (filePath) =>
      ALLOWED_SEND_CHANNELS.includes('file:exists-sync')
        ? ipcRenderer.sendSync('file:exists-sync', filePath)
        : false,
    readTextSync: (filePath) =>
      ALLOWED_SEND_CHANNELS.includes('file:read-text-sync')
        ? ipcRenderer.sendSync('file:read-text-sync', filePath)
        : null,
    readSync: (filePath) =>
      ALLOWED_SEND_CHANNELS.includes('read-file-binary-sync')
        ? ipcRenderer.sendSync('read-file-binary-sync', filePath)
        : null,
  },

  clipboard: {
    writeText: (text) => {
      if (ALLOWED_SEND_CHANNELS.includes('clipboard:write')) {
        ipcRenderer.send('clipboard:write', String(text ?? ''));
      }
    },
  },

  // Theme Operations
  theme: {
    get: () => ipcRenderer.send('get-theme'),
  },

  // Print Operations
  print: {
    doPrint: (options) => ipcRenderer.send('do-print', options),
    fontDataUriSync: (familyKey) =>
      ALLOWED_SEND_CHANNELS.includes('print:font-data-uri')
        ? ipcRenderer.sendSync('print:font-data-uri', familyKey)
        : '',
  },

  // Export Operations
  export: {
    withOptions: (format, options) => ipcRenderer.send('export-with-options', { format, options }),
    spreadsheet: (content, format) => ipcRenderer.send('export-spreadsheet', { content, format }),
  },

  // Batch Conversion
  batch: {
    convert: (inputFolder, outputFolder, format, options) => {
      ipcRenderer.send('batch-convert', { inputFolder, outputFolder, format, options });
    },
    selectFolder: (type) => ipcRenderer.send('select-folder', type),
  },

  // Universal Converter
  converter: {
    convert: (tool, fromFormat, toFormat, filePath) => {
      ipcRenderer.send('universal-convert', { tool, fromFormat, toFormat, filePath });
    },
    convertBatch: (tool, fromFormat, toFormat, inputFolder, outputFolder) => {
      ipcRenderer.send('universal-convert-batch', {
        tool,
        fromFormat,
        toFormat,
        inputFolder,
        outputFolder,
      });
    },
  },

  // Header/Footer Operations
  headerFooter: {
    getSettings: () => ipcRenderer.send('get-header-footer-settings'),
    saveSettings: (settings) => ipcRenderer.send('save-header-footer-settings', settings),
    browseLogo: (position) => ipcRenderer.send('browse-header-footer-logo', position),
    saveLogo: (position, filePath) =>
      ipcRenderer.send('save-header-footer-logo', { position, filePath }),
    clearLogo: (position) => ipcRenderer.send('clear-header-footer-logo', position),
  },

  // Page Settings
  page: {
    getSettings: () => ipcRenderer.send('get-page-settings'),
    updateSettings: (settings) => ipcRenderer.send('update-page-settings', settings),
  },

  /**
   * Resolve a File object chosen via `<input type="file">` to its absolute
   * path. `File.path` was removed in Electron 32; `webUtils.getPathForFile`
   * is its replacement. Falls back to `file.path` on older Electron where
   * webUtils is unavailable.
   * @param {File} file - File object from a file input's files list
   * @returns {string | undefined} Absolute filesystem path when resolvable
   */
  getFilePath: (file) => {
    if (webUtils && typeof webUtils.getPathForFile === 'function') {
      return webUtils.getPathForFile(file);
    }
    return file && file.path;
  },

  // PDF Operations
  pdf: {
    processOperation: (data) => ipcRenderer.send('process-pdf-operation', data),
    getPageCount: (filePath) => ipcRenderer.send('get-pdf-page-count', filePath),
    selectFolder: (inputId) => ipcRenderer.send('select-pdf-folder', inputId),
  },

  // Generator Windows
  generators: {
    openAscii: () => ipcRenderer.send('open-ascii-generator'),
    openFlowchart: () => ipcRenderer.send('open-flowchart-generator'),
    openTable: () => ipcRenderer.send('open-table-generator'),
    ascii: {
      listFonts: () => ipcRenderer.invoke('ascii:list-fonts'),
      getFontMeta: (id) => ipcRenderer.invoke('ascii:get-font-meta', id),
      generate: (args) => ipcRenderer.invoke('ascii:generate', args),
      copy: (text) => ipcRenderer.invoke('ascii:copy', text),
      save: (args) => ipcRenderer.invoke('ascii:save', args),
      lastFont: (font) => ipcRenderer.invoke('ascii:last-font', { font }),
      // Studio options (wrap width, spacing, alignment, preview size/theme).
      // Called with no argument to read, with an object to merge + persist.
      options: (opts) => ipcRenderer.invoke('ascii:options', opts),
      // Custom FIGlet font import/list/delete (v5 M6.4).
      importFont: () => ipcRenderer.invoke('ascii:import-font'),
      listCustomFonts: () => ipcRenderer.invoke('ascii:list-custom-fonts'),
      deleteCustomFont: (args) => ipcRenderer.invoke('ascii:delete-custom-font', args),
    },
  },

  // v4.9.6 — Flowchart Generator standalone window's IO bridge. Reuses the
  // existing thin text-file IPC handlers (get-user-data-path, read-text-file,
  // write-text-file) which sandbox writes to <userData>. Insert at cursor
  // sends the Mermaid-fenced source through the existing 'insert-content'
  // channel which the renderer.js sidebar panel also uses.
  //
  // v4.12.0 — `saveFile` opens a system Save dialog and writes the content
  // to a user-chosen path. Bypasses the userData sandbox (user can save
  // anywhere) — the dialog enforces the destination.
  flowchart: {
    getUserDataPath: () => ipcRenderer.invoke('get-user-data-path'),
    readFile: (p) => ipcRenderer.invoke('read-text-file', p),
    writeFile: (p, content) => ipcRenderer.invoke('write-text-file', { path: p, content }),
    saveFile: (content, defaultName) =>
      ipcRenderer.invoke('save-text-file', { content, defaultName }),
    // v4.13.0 — binary export (PNG / JPG / Visio / etc.). `data` is a
    // base64 data URL produced by the renderer's SVG rasteriser; the main
    // process strips the `data:...;base64,` prefix and writes the raw bytes.
    saveBinary: (data, defaultName, filters) =>
      ipcRenderer.invoke('save-binary-file', { data, defaultName, filters }),
    // v4.13.0 — Visio .vsdx export. Renderer sends the current graph JSON;
    // main process generates the OOXML zip and writes it.
    exportVsdx: (graph) => ipcRenderer.invoke('export-vsdx', { graph }),
    openFile: () =>
      ipcRenderer.invoke('open-text-file-dialog', {
        title: 'Open Flowchart / Mermaid / Draw.io',
        filters: [
          {
            name: 'Flowchart',
            extensions: ['flowjson', 'mmd', 'mermaid', 'drawio', 'xml', 'md', 'markdown'],
          },
          { name: 'All Files', extensions: ['*'] },
        ],
      }),
    insertAtCursor: (text) => ipcRenderer.send('insert-content', text),
  },

  // v4.13.0 — Quick-switcher workspace file listing for the Cmd+P overlay.
  // Returns [{ path, name }] sorted by directory walk order. The renderer's
  // fuzzy matcher (src/quick-switcher/fuzzy-matcher.js) does the ranking.
  quickSwitcher: {
    listFiles: (dir, options) => ipcRenderer.invoke('quick-switcher:list-files', { dir, options }),
    getRecentFiles: () => ipcRenderer.invoke('recent-files:get'),
  },

  // v4.13.0 — Inline AI assist streaming (Cmd+K on selected text).
  // Caller passes {requestId, request}; main streams chunks via
  // onChunk/Done/Error listeners. Callers MUST register listeners before
  // calling start(), because the first chunk can fire on the next tick.
  aiAssist: {
    start: (requestId, request) =>
      ipcRenderer.send('ai-assist-stream:start', { requestId, request }),
    cancel: (requestId) => ipcRenderer.send('ai-assist-stream:cancel', { requestId }),
    onChunk: (cb) => {
      const handler = (_e, p) => cb(p);
      ipcRenderer.on('ai-assist-stream:chunk', handler);
      return () => ipcRenderer.removeListener('ai-assist-stream:chunk', handler);
    },
    onDone: (cb) => {
      const handler = (_e, p) => cb(p);
      ipcRenderer.on('ai-assist-stream:done', handler);
      return () => ipcRenderer.removeListener('ai-assist-stream:done', handler);
    },
    onError: (cb) => {
      const handler = (_e, p) => cb(p);
      ipcRenderer.on('ai-assist-stream:error', handler);
      return () => ipcRenderer.removeListener('ai-assist-stream:error', handler);
    },
  },

  // v4.13.0 — auto-update controls. Check-now asks main to poll
  // GitHub releases; install-now triggers quitAndInstall. Status events
  // arrive via the generic on('updates:status', cb).
  updates: {
    check: () => ipcRenderer.invoke('updates:check'),
    install: () => ipcRenderer.invoke('updates:install'),
    onStatus: (cb) => {
      const handler = (_e, p) => cb(p);
      ipcRenderer.on('updates:status', handler);
      return () => ipcRenderer.removeListener('updates:status', handler);
    },
  },

  // v4.13.0 — Inline AI first-use confirmation. Returns a small
  // user-safe payload (no keys) describing what the AI request will do,
  // for the renderer to surface in a confirm dialog.
  aiAssistant: {
    confirmInfo: () => ipcRenderer.invoke('ai-assistant:confirm-info'),
  },

  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
});

// Log successful preload initialization
console.log('[Preload] Secure IPC bridge initialized');
console.log('[Preload] Allowed send channels:', ALLOWED_SEND_CHANNELS.length);
console.log('[Preload] Allowed receive channels:', ALLOWED_RECEIVE_CHANNELS.length);

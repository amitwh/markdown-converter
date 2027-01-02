const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  shell,
  nativeTheme,
  safeStorage,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const { fileURLToPath } = require('url');
const PathGuards = require('./main/PathGuards');
const SecureKeys = require('./main/SecureKeys');
const AtomicFile = require('./main/AtomicFile');
const BackupService = require('./main/BackupService');
const WebCapture = require('./main/WebCapture');
const DocumentCompare = require('./main/DocumentCompare');
const ShortcutMap = require('./utils/shortcut-map');
const I18n = require('./i18n');
const TrashStore = require('./main/TrashStore');
const PdfTextTools = require('./main/PdfTextTools');
const WordTemplateExporter = require('./wordTemplateExporter');
const PDFOperations = require('./main/PDFOperations');
const PdfAnnotations = require('./main/PdfAnnotations');
const PublishBundle = require('./main/PublishBundle');
const OdpExporter = require('./main/OdpExporter');
const OfficePreview = require('./main/OfficePreview');
const TemplateStore = require('./main/TemplateStore');
const AsciiFontManager = require('./main/AsciiFontManager');
const BatchJobManager = require('./main/BatchJobManager');
const Diagnostics = require('./main/Diagnostics');
const LocalLlama = require('./main/LocalLlama');
const LocalLlamaHost = require('./main/LocalLlamaHost');
const MetadataStripper = require('./main/MetadataStripper');
const ImageOperations = require('./main/ImageOperations');
const ImageImport = require('./main/ImageImport');
const AudioOperations = require('./main/AudioOperations');
const VideoOperations = require('./main/VideoOperations');
const { buildAboutHtml } = require('./main/AboutDialog');
const { buildHelpGuideHtml, GUIDE_IMAGES } = require('./main/HelpGuide');
const { buildDependenciesHtml } = require('./main/DependenciesDialog');
const { buildNoticesHtml } = require('./main/NoticesDialog');
const { collectFilesByExtension } = require('./main/collectFilesByExtension');
const { listWorkspaceFiles } = require('./quick-switcher/workspace-file-lister');
const { completeStream } = require('./main/AiProviders');
const AiAttachments = require('./main/AiAttachments');
const { setupAutoUpdater } = require('./main/auto-updater');
const { runPDFBatchOperation } = require('./main/PDFBatchOperations');
const GitOperations = require('./main/GitOperations');
const PandocArgs = require('./main/PandocArgs');
const PdfFontHeader = require('./main/PdfFontHeader');
const MonospaceFontConfig = require('./main/MonospaceFontConfig');
const ExportCss = require('./main/ExportCss');
const ExportPresets = require('./main/ExportPresets');
const BatchRecipes = require('./main/BatchRecipes');
const EpubFontEmbedder = require('./main/EpubFontEmbedder');
const DocxFontEmbedder = require('./main/DocxFontEmbedder');
const DocxBrand = require('./main/DocxBrand');
const PptxBrand = require('./main/PptxBrand');
const HtmlExportTemplate = require('./main/HtmlExportTemplate');
const MarkdownBrand = require('./main/MarkdownBrand');
const ThemeRegistry = require('./main/ThemeRegistry');
const { buildThemeMenu } = require('./main/themeMenuBuilder');
require('./main/ThemeRegistry.bootstrap');

// Add MiKTeX to PATH for LaTeX support
if (process.platform === 'win32') {
  const miktexPath = 'C:\\Program Files\\MiKTeX\\miktex\\bin\\x64';
  if (fs.existsSync(miktexPath)) {
    process.env.PATH = `${miktexPath};${process.env.PATH}`;
  }
}

/**
 * Directory of the bundled external tools (pandoc/markitdown) in a PACKAGED
 * app. electron-builder extraFiles land next to the executable on Linux and
 * Windows, and inside Contents/ on macOS — NOT in resources/bin (which is
 * where the lookup incorrectly pointed before v4.7, making packaged builds
 * silently fall back to system-installed tools).
 */
function bundledToolDir() {
  if (process.platform === 'darwin') {
    // resourcesPath = …/Contents/Resources → tools live in …/Contents/bin
    return path.join(path.dirname(process.resourcesPath), 'bin');
  }
  // exePath = …/PageWeaver(.exe) → tools live in …/bin
  return path.join(path.dirname(process.execPath), 'bin');
}

// Returns path to pandoc: bundled binary when packaged, dev bin or system fallback otherwise.
function getPandocPath() {
  if (app.isPackaged) {
    const ext = process.platform === 'win32' ? '.exe' : '';
    return path.join(bundledToolDir(), `pandoc${ext}`);
  }
  // Development: prefer locally-downloaded binary in bin/<platform>/
  const devBin = path.join(
    __dirname,
    '..',
    'bin',
    process.platform,
    process.platform === 'win32' ? 'pandoc.exe' : 'pandoc'
  );
  if (fs.existsSync(devBin)) return devBin;
  return 'pandoc';
}

// Returns path to ffmpeg: asar-unpacked bundled binary when packaged, system fallback otherwise.
function getFFmpegPath() {
  try {
    let ffmpegPath = require('ffmpeg-static');
    if (app.isPackaged) {
      // ffmpeg-static is in asarUnpack — rewrite the path to the unpacked location
      ffmpegPath = ffmpegPath.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    }
    if (fs.existsSync(ffmpegPath)) return ffmpegPath;
  } catch {
    /* ffmpeg-static not available */
  }
  return process.platform === 'win32' ? 'ffmpeg' : 'ffmpeg';
}

// File size validation
const MAX_FILE_SIZE_MB = 50;
const MAX_FILE_SIZE = MAX_FILE_SIZE_MB * 1024 * 1024;

// Sanitize error messages to strip absolute file paths
function sanitizeErrorMessage(message) {
  if (typeof message !== 'string') return String(message);
  // Strip absolute Windows paths, keeping only filename
  return message
    .replace(/[A-Z]:\\[^\s"']+\\([^\s"'\\]+)/gi, '$1')
    .replace(/\/[^\s"']+\/([^\s"'/]+)/g, '$1');
}

// Rate limiter for conversions
function createRateLimiter(minIntervalMs = 2000) {
  let lastCall = 0;
  return function canProceed() {
    const now = Date.now();
    if (now - lastCall < minIntervalMs) return false;
    lastCall = now;
    return true;
  };
}
const conversionLimiter = createRateLimiter(2000);

// ============================================
// Path Traversal Protection
// ============================================
/**
 * Validates that a file path is safe and doesn't attempt path traversal
 * @param {string} filePath - The path to validate
 * @returns {{ valid: boolean, resolved: string, error?: string }}
 */
function validatePath(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return {
      valid: false,
      resolved: '',
      error: 'Invalid path',
    };
  }

  // Resolve to absolute path (handles .., ., symlinks)
  let resolved;
  try {
    resolved = path.resolve(filePath);
  } catch {
    return {
      valid: false,
      resolved: '',
      error: 'Invalid path format',
    };
  }

  // Normalize path separators
  resolved = path.normalize(resolved);

  // Check for null bytes (path injection)
  if (resolved.includes('\0')) {
    return {
      valid: false,
      resolved: '',
      error: 'Null byte in path',
    };
  }

  // Check if path exists
  if (!fs.existsSync(resolved)) {
    return {
      valid: false,
      resolved,
      error: 'Path does not exist',
    };
  }
  // Follow symlinks so a link inside a benign directory cannot smuggle a
  // read/write into a blocked system or credential location.
  const realPath = PathGuards.canonicalPath(resolved, fs) || resolved;
  if (!isPathAccessible(resolved) || !isPathAccessible(realPath)) {
    return {
      valid: false,
      resolved,
      error: 'Path is not accessible',
    };
  }
  return {
    valid: true,
    resolved,
    realPath,
  };
}

/**
 * Resolves a path for operations where the target may not exist yet.
 * Validates string shape and blocks obviously sensitive locations.
 * @param {string} filePath
 * @returns {{ valid: boolean, resolved: string, error?: string }}
 */
function resolveWritablePath(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return {
      valid: false,
      resolved: '',
      error: 'Invalid path',
    };
  }
  let resolved;
  try {
    resolved = path.normalize(path.resolve(filePath));
  } catch {
    return {
      valid: false,
      resolved: '',
      error: 'Invalid path format',
    };
  }
  if (resolved.includes('\0')) {
    return {
      valid: false,
      resolved: '',
      error: 'Null byte in path',
    };
  }
  if (!isPathAccessible(resolved)) {
    return {
      valid: false,
      resolved,
      error: 'Path is not accessible',
    };
  }
  const realPath = PathGuards.canonicalPath(resolved, fs) || resolved;
  if (!isPathAccessible(realPath)) {
    return {
      valid: false,
      resolved,
      error: 'Path is not accessible',
    };
  }
  return {
    valid: true,
    resolved,
    realPath,
  };
}

/**
 * Checks if a resolved path is within allowed directories
 * For an editor app, we allow access to all user-accessible paths
 * but log any suspicious access attempts
 * @param {string} resolvedPath - The resolved absolute path
 * @returns {boolean}
 */
function isPathAccessible(resolvedPath) {
  if (typeof resolvedPath !== 'string' || resolvedPath.length === 0) return false;
  try {
    if (PathGuards.isBlockedPath(resolvedPath)) {
      console.warn('[SECURITY] Blocked access to sensitive path:', resolvedPath);
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

// Convert structured data formats to markdown code blocks
function convertDataToMarkdown(content, format) {
  switch (format) {
    case 'json':
      return '```json\n' + content + '\n```';
    case 'yaml':
    case 'yml':
      return '```yaml\n' + content + '\n```';
    case 'xml':
      return '```xml\n' + content + '\n```';
    case 'toml':
      return '```toml\n' + content + '\n```';
    default:
      return '```\n' + content + '\n```';
  }
}

/**
 * Run Pandoc with an explicit argument array via execFile.
 * Args must be built with the PandocArgs helpers (or plain Array.push) — never
 * assembled into a command string, so user-controlled values always reach the
 * process as single literal argv elements (SEC-1).
 * @param {string[]} args - Argument array (without the pandoc executable)
 * @param {Function} callback - Callback function (error, stdout, stderr)
 */
function runPandocArgs(args, callback) {
  execFile(
    getPandocPath(),
    args,
    {
      maxBuffer: 10 * 1024 * 1024,
    },
    callback
  );
}

// Portable / explicit data directory resolution must run before any
// app.getPath('userData') consumer (settings, snippets, templates, stores).
let portableDataDirInfo = { dataDir: null, source: '', portable: false, warning: '' };
(function configureDataDirectory() {
  try {
    const resolved = BackupService.resolvePortableDataDir({
      argv: process.argv,
      env: process.env,
    });
    if (resolved.dataDir) {
      portableDataDirInfo = resolved;
      app.setPath('userData', resolved.dataDir);
    } else if (resolved.warning) {
      portableDataDirInfo = resolved;
    }
  } catch (error) {
    portableDataDirInfo = {
      dataDir: null,
      source: '',
      portable: false,
      warning: error && error.message ? error.message : 'Could not configure data directory.',
    };
  }
})();

// Simple storage implementation to replace electron-store
const settingsPath = path.join(app.getPath('userData'), 'settings.json');
const AI_KEY_SETTING = SecureKeys.AI_KEY_SETTING;
const AI_PROFILES_SETTING = SecureKeys.AI_PROFILES_SETTING;
function readSettingsObject() {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
const store = {
  get: (key, defaultValue) => {
    const settings = readSettingsObject();
    if (settings[key] === undefined) return defaultValue;
    // API keys/profiles are encrypted at rest; decrypt only in main memory.
    if (key === AI_KEY_SETTING) {
      return SecureKeys.decryptSecret(settings[key], safeStorage);
    }
    if (key === AI_PROFILES_SETTING) {
      return SecureKeys.decryptProfiles(settings[key], safeStorage);
    }
    return settings[key];
  },
  set: (key, value) => {
    const settings = readSettingsObject();
    if (key === AI_KEY_SETTING) {
      value = SecureKeys.encryptSecret(value, safeStorage);
    } else if (key === AI_PROFILES_SETTING) {
      value = SecureKeys.encryptProfiles(value, safeStorage);
    }
    settings[key] = value;
    // Atomic write prevents a crash/interruption from truncating settings.
    AtomicFile.writeJsonAtomic(settingsPath, settings, fs);
    _cachedSettings = null;
  },
};

/** One-time startup migration of legacy plaintext AI keys to envelopes. */
function migrateSecureSettings() {
  try {
    const info = SecureKeys.getStorageInfo(safeStorage);
    if (!info.available) return false;
    const raw = readSettingsObject();
    const { settings, changed } = SecureKeys.migrateSettingsObject(raw, safeStorage);
    if (!changed) return false;
    const ok = AtomicFile.writeJsonAtomic(settingsPath, settings, fs);
    if (ok) _cachedSettings = null;
    return ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Local-only mode + remote context consent (v5 privacy recommendations)
// ---------------------------------------------------------------------------
function isLocalOnlyMode() {
  return store.get('localOnlyMode', false) === true;
}

function isLoopbackUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = String(parsed.hostname || '')
      .replace(/^\[|\]$/g, '')
      .toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

/** True when a provider config talks only to this machine (GGUF or loopback). */
function isLocalAiTarget(settings) {
  if (!settings || typeof settings !== 'object') return false;
  if (settings.provider === 'local-gguf') return true;
  const defaults =
    typeof AiProviders !== 'undefined' && AiProviders.PROVIDER_DEFAULTS
      ? AiProviders.PROVIDER_DEFAULTS[settings.provider] || {}
      : {};
  return isLoopbackUrl(settings.baseUrl) || isLoopbackUrl(defaults.defaultBaseUrl || '');
}

function localOnlyBlock(settings) {
  if (!isLocalOnlyMode()) return null;
  if (isLocalAiTarget(settings)) return null;
  return {
    error:
      'Local-only mode is enabled. This provider would contact a remote server; switch to Local GGUF or a localhost server, or turn off Local-only mode in Preferences.',
    code: 'local_only',
  };
}

const remoteContextSessionApprovals = new Set();

function showMessageBoxForMain(options) {
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
}

/**
 * Ask for consent before sending document/folder context to a remote AI
 * provider. Local targets (Local GGUF or loopback servers) and local-only
 * mode are resolved without prompting (local-only blocks remote).
 */
async function confirmRemoteContextTransfer(
  { folder = '', documentCount = 0, blockCount = 0, action = 'AI chat' } = {},
  settingsOverride = null
) {
  const settings = settingsOverride || getAiAssistantSettings();
  if (isLocalAiTarget(settings)) {
    return { approved: true, isRemote: false, provider: settings.provider || '' };
  }
  if (isLocalOnlyMode()) {
    const block = localOnlyBlock(settings);
    return {
      approved: false,
      isRemote: true,
      localOnly: true,
      error: block ? block.error : 'Local-only mode blocks remote providers.',
      code: 'local_only',
    };
  }
  const approvalKey = `${settings.provider || ''}|${settings.baseUrl || ''}|${folder || 'current-document'}`;
  if (remoteContextSessionApprovals.has(approvalKey)) {
    return { approved: true, isRemote: true, provider: settings.provider || '', remembered: true };
  }
  const providerLabel = settings.provider || 'remote provider';
  const endpoint = settings.baseUrl ? ` (${settings.baseUrl})` : '';
  const model =
    settings.model || AiProviders.PROVIDER_DEFAULTS[settings.provider]?.defaultModel || '';
  const scope = folder ? `Folder: ${folder}` : 'Scope: current document';
  const summary = await showMessageBoxForMain({
    type: 'warning',
    title: 'Send context to a remote AI service?',
    message: `Send ${blockCount} passage(s) from ${documentCount} document(s) to ${providerLabel}${endpoint}?`,
    detail:
      `${action}\n${scope}\nProvider: ${providerLabel}\nModel: ${model || '(default)'}\n` +
      `Passages: ${blockCount}\nDocuments: ${documentCount}\n\n` +
      'These document passages will leave this machine and be sent to the provider above.',
    buttons: ['Send context', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    checkboxLabel: "Don't ask again for this folder and provider this session",
    checkboxChecked: false,
  });
  if (!summary || summary.response !== 0) {
    return {
      approved: false,
      isRemote: true,
      cancelled: true,
      error: 'Context was not sent — cancelled by user.',
      code: 'user_cancelled',
    };
  }
  if (summary.checkboxChecked) remoteContextSessionApprovals.add(approvalKey);
  return { approved: true, isRemote: true, provider: providerLabel };
}

// ---------------------------------------------------------------------------
// RAG configuration helpers (embedding backend + exclusions)
// ---------------------------------------------------------------------------
function getRagEmbeddingPreference() {
  return store.get('ragEmbeddingBackend', 'local-hash') === 'local-gguf'
    ? 'local-gguf'
    : 'local-hash';
}

function getRagExcludePatterns() {
  const raw = store.get('ragExcludePatterns', '');
  return typeof raw === 'string' ? raw : '';
}

// Cached read of the on-disk settings.json with monospace defaults applied.
// Invalidated by store.set.
let _cachedSettings = null;
function readSettingsJsonCached() {
  if (_cachedSettings) return _cachedSettings;
  try {
    _cachedSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
  } catch {
    _cachedSettings = {};
  }
  _cachedSettings.monospaceFont = _cachedSettings.monospaceFont || 'jetbrains-mono';
  _cachedSettings.monospaceLigatures = _cachedSettings.monospaceLigatures === true;
  return _cachedSettings;
}

// ---------------------------------------------------------------------------
// Customisable keyboard shortcuts (v5 M2.5)
// ---------------------------------------------------------------------------
// Effective bindings are DEFAULT_SHORTCUTS merged with persisted overrides
// under settings.shortcutOverrides. The menu, renderer and global shortcuts
// (Quick Note / Daily Note) all read from this single resolution path.
const ELECTRON_KEY_NAMES = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Escape: 'Esc',
  Enter: 'Return',
  Space: 'Space',
  '+': 'Plus',
  ',': ',',
  '.': '.',
  '/': '/',
  '\\': '\\',
  '-': '-',
  '=': '=',
  '[': '[',
  ']': ']',
  '`': '`',
};

function chordToElectronAccelerator(chord) {
  const parsed = ShortcutMap.parseShortcut(chord);
  if (!parsed) return undefined;
  const parts = [];
  if (parsed.ctrl) parts.push('CmdOrCtrl');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  if (parsed.meta) parts.push('Super');
  let key = parsed.key;
  if (Object.prototype.hasOwnProperty.call(ELECTRON_KEY_NAMES, key)) {
    key = ELECTRON_KEY_NAMES[key];
  }
  parts.push(key);
  return parts.join('+');
}

function readShortcutOverrides() {
  const raw = store.get('shortcutOverrides', {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const clean = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!Object.prototype.hasOwnProperty.call(ShortcutMap.DEFAULT_SHORTCUTS, id)) continue;
    if (value === '') {
      clean[id] = '';
      continue;
    }
    if (typeof value !== 'string') continue;
    const normalized = ShortcutMap.normalizeShortcut(value);
    if (normalized !== null) clean[id] = normalized;
  }
  return clean;
}

function getShortcutSnapshot() {
  const overrides = readShortcutOverrides();
  const shortcuts = ShortcutMap.resolveShortcuts(overrides);
  return {
    overrides,
    shortcuts,
    conflicts: ShortcutMap.findConflicts(shortcuts),
  };
}

function getResolvedShortcut(id) {
  const snapshot = getShortcutSnapshot();
  const entry = snapshot.shortcuts[id];
  return entry ? entry.shortcut : '';
}

function shortcutAccelerator(id) {
  const chord = getResolvedShortcut(id);
  if (!chord) return undefined;
  return chordToElectronAccelerator(chord);
}

/**
 * Validate and persist shortcut overrides. Rejects unknown command ids,
 * malformed chords and conflicts between two commands. Rebuilds the app
 * menu, global shortcuts and notifies the main window.
 */
function applyShortcutOverrides(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid shortcuts payload');
  }
  const clean = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!Object.prototype.hasOwnProperty.call(ShortcutMap.DEFAULT_SHORTCUTS, id)) {
      throw new Error(`Unknown shortcut command: ${id}`);
    }
    if (typeof value !== 'string') throw new Error(`Invalid shortcut value for ${id}`);
    const trimmed = value.trim();
    if (trimmed === '') {
      clean[id] = '';
      continue;
    }
    const normalized = ShortcutMap.normalizeShortcut(trimmed);
    if (normalized === null) {
      throw new Error(`Unrecognised shortcut for ${id}.`);
    }
    clean[id] = normalized;
  }
  const shortcuts = ShortcutMap.resolveShortcuts(clean);
  const conflicts = ShortcutMap.findConflicts(shortcuts);
  if (conflicts.length > 0) {
    const first = conflicts[0];
    const labels = first.ids.map((id) => shortcuts[id]?.label || id).join(' and ');
    throw new Error(`Shortcut conflict: ${first.shortcut} is assigned to ${labels}.`);
  }
  store.set('shortcutOverrides', clean);
  if (mainWindow && !mainWindow.isDestroyed()) createMenu();
  registerGlobalShortcuts();
  const snapshot = getShortcutSnapshot();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('shortcuts-changed', snapshot);
  }
  return snapshot;
}

const registeredGlobalShortcuts = new Map();

function registerGlobalShortcuts() {
  const { globalShortcut } = require('electron');
  for (const accelerator of registeredGlobalShortcuts.values()) {
    try {
      globalShortcut.unregister(accelerator);
    } catch {
      // ignore unregister errors during shutdown
    }
  }
  registeredGlobalShortcuts.clear();

  const register = (commandId, handler) => {
    const accelerator = shortcutAccelerator(commandId);
    if (!accelerator) return;
    try {
      const ok = globalShortcut.register(accelerator, handler);
      if (ok) {
        registeredGlobalShortcuts.set(commandId, accelerator);
      } else {
        console.warn(`[shortcuts] Could not register ${commandId}: ${accelerator}`);
      }
    } catch (err) {
      console.warn(`[shortcuts] Failed to register ${commandId}: ${err.message}`);
    }
  };

  register('quick-note', () => {
    openQuickNoteWindow();
  });
  register('daily-note', async () => {
    try {
      const result = DailyNotes.openOrCreate({
        date: new Date(),
        dir: dailyNotesDir(),
        templateDir: dailyNotesTemplateDir(),
        fs,
        pathUtil: path,
        now: new Date(),
      });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('file-opened', { filePath: result.path });
      }
    } catch (err) {
      console.warn('[daily-notes] open failed:', err && err.message);
    }
  });
}

// Build a monospace font header (.tex) for xelatex/lualatex from current settings.
// Returns null when the bundled font is unavailable — callers should fall back to defaults.
function buildMonospaceHeaderFile() {
  const s = readSettingsJsonCached();
  const familyKey = s.monospaceFont || 'jetbrains-mono';
  const monoFontPath = MonospaceFontConfig.getMonoFontTtfPath(familyKey, 400);
  const monoBoldPath = MonospaceFontConfig.getMonoFontTtfPath(familyKey, 700);
  const tex = PdfFontHeader.build({
    fontTtfPath: monoFontPath,
    boldTtfPath: monoBoldPath,
    ligatures: !!s.monospaceLigatures,
  });
  const headerFile = path.join(os.tmpdir(), `monospace-pdf-${Date.now()}-${process.pid}.tex`);
  fs.writeFileSync(headerFile, tex, 'utf-8');
  return headerFile;
}

// Build a self-contained CSS fragment for HTML/EPUB exports that embeds
// the active monospace font as a base64 data URI. Returns a string with a
// trailing newline suitable for either inline injection or a temp file.
function buildMonospaceExportCss() {
  const s = readSettingsJsonCached();
  const familyKey = s.monospaceFont || 'jetbrains-mono';
  const family = familyKey === 'fira-code' ? 'Fira Code' : 'JetBrains Mono';
  const monoFontPath = MonospaceFontConfig.getMonoFontTtfPath(familyKey, 400);
  return ExportCss.build({
    activeFontPath: monoFontPath,
    family,
    weight: 400,
    ligatures: !!s.monospaceLigatures,
  });
}

function getActiveMonospaceFamily() {
  return MonospaceFontConfig.getActiveFamily(readSettingsJsonCached());
}

/**
 * Extract document title/version metadata from a Markdown file. Reads simple
 * YAML frontmatter (title:/version:) first, then the first ATX H1, then the
 * basename without extension. Missing files are handled safely.
 * @param {string} filePath
 * @returns {{ title: string, version: string }}
 */
function extractDocumentMeta(filePath) {
  const sourcePath = typeof filePath === 'string' ? filePath : '';
  const baseTitle = sourcePath
    ? path.basename(sourcePath, path.extname(sourcePath)) || path.basename(sourcePath)
    : '';
  let content = '';
  try {
    if (sourcePath) content = fs.readFileSync(sourcePath, 'utf-8');
  } catch {
    return { title: baseTitle || 'Untitled Document', version: 'v1.0' };
  }
  let title = '';
  let version = '';
  let body = content;
  const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
  if (frontMatter) {
    body = content.slice(frontMatter[0].length);
    const titleMatch = /^title:[ \t]*(.+)$/m.exec(frontMatter[1]);
    if (titleMatch) title = titleMatch[1].trim().replace(/^['"]|['"]$/g, '');
    const versionMatch = /^version:[ \t]*(.+)$/m.exec(frontMatter[1]);
    if (versionMatch) version = versionMatch[1].trim().replace(/^['"]|['"]$/g, '');
  }
  if (!title) {
    const h1 = /^#[ \t]+(.+)$/m.exec(body);
    if (h1) title = h1[1].replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
  }
  return {
    title: title || baseTitle || 'Untitled Document',
    version: version || 'v1.0',
  };
}

function isBrandTheme(themeId) {
  return !themeId || themeId === 'default' || themeId === 'concreteinfo';
}

async function applyDocxBrandToOutput(docxPath, sourceFile, options = {}) {
  try {
    const meta = extractDocumentMeta(sourceFile);
    DocxBrand.applyBrandToDocx(docxPath, {
      title: meta.title,
      version: meta.version,
      date: new Date(),
      monospaceFamily: getActiveMonospaceFamily(),
      includeHeaderFooter: options.includeHeaderFooter !== false,
    });
  } catch (brandError) {
    if (typeof console !== 'undefined')
      console.warn('[docx] brand apply failed:', brandError.message);
  }
}

async function embedActiveMonospaceInDocx(docxPath) {
  try {
    const familyKey = readSettingsJsonCached().monospaceFont || 'jetbrains-mono';
    const family = getActiveMonospaceFamily();
    const regular = MonospaceFontConfig.getMonoFontTtfPath(familyKey, 400);
    const bold = MonospaceFontConfig.getMonoFontTtfPath(familyKey, 700);
    const fonts = [];
    if (regular) fonts.push({ path: regular, family, weight: 400 });
    if (bold) fonts.push({ path: bold, family, weight: 700 });
    if (fonts.length) await DocxFontEmbedder.embed(docxPath, fonts);
  } catch (embedError) {
    if (typeof console !== 'undefined')
      console.warn('[docx] font embed failed:', embedError.message);
  }
}

async function applyPptxBrandToOutput(pptxPath, sourceFile, footerText) {
  try {
    const meta = extractDocumentMeta(sourceFile);
    await PptxBrand.applyBrandToPptx(pptxPath, {
      title: meta.title,
      date: new Date(),
      footerText: footerText || undefined,
    });
  } catch (brandError) {
    if (typeof console !== 'undefined')
      console.warn('[pptx] brand apply failed:', brandError.message);
  }
}

/**
 * Apply the ConcreteInfo Markdown front-block and fence language tagging to
 * a Markdown file in place. Returns the branded content, or null on failure.
 */
function applyMarkdownBrandToFile(mdPath, options = {}) {
  try {
    const content = fs.readFileSync(mdPath, 'utf-8');
    const now = new Date();
    const branded = MarkdownBrand.applyMarkdownBrand(content, {
      title: options.title,
      docType: options.docType || 'Converted Document',
      status: options.status || 'Draft',
      version: options.version || 'v1.0',
      date: now,
      owner: 'ConcreteInfo',
      appliesTo: options.appliesTo || path.basename(mdPath),
      purpose:
        options.purpose || `Converted to Markdown on ${MarkdownBrand.formatIstDate(now)} (IST).`,
    });
    fs.writeFileSync(mdPath, branded, 'utf-8');
    return branded;
  } catch (brandError) {
    if (typeof console !== 'undefined')
      console.warn('[markdown] brand apply failed:', brandError.message);
    return null;
  }
}

async function postProcessUniversalOutput(outputPath, sourceFile, tool) {
  if (tool !== 'pandoc') return;
  const ext = path.extname(outputPath).toLowerCase();
  if (ext === '.docx') {
    await applyDocxBrandToOutput(outputPath, sourceFile, { includeHeaderFooter: true });
    await embedActiveMonospaceInDocx(outputPath);
  } else if (ext === '.pptx') {
    await applyPptxBrandToOutput(outputPath, sourceFile);
  } else if (ext === '.md' || ext === '.markdown') {
    const sourceName = path.basename(sourceFile);
    const sourceExt = path.extname(sourceFile).slice(1).toUpperCase();
    applyMarkdownBrandToFile(outputPath, {
      title: path.basename(sourceFile, path.extname(sourceFile)),
      docType: 'Converted Document',
      appliesTo: sourceName,
      purpose: `Converted from ${sourceExt} to Markdown on ${MarkdownBrand.formatIstDate(new Date())} (IST).`,
    });
  }
}

// Security: credential-storage capability report (never returns secrets).
ipcMain.handle('security:storage-status', async (event) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const info = SecureKeys.getStorageInfo(safeStorage);
  const raw = readSettingsObject();
  const keyRaw = raw[AI_KEY_SETTING];
  const profilesRaw = raw[AI_PROFILES_SETTING];
  const hasStoredKey = typeof keyRaw === 'string' && keyRaw.length > 0;
  let encryptedKeyCount = 0;
  let plaintextKeyCount = 0;
  if (hasStoredKey) {
    if (SecureKeys.isEncrypted(keyRaw)) encryptedKeyCount += 1;
    else plaintextKeyCount += 1;
  }
  if (profilesRaw && typeof profilesRaw === 'object') {
    for (const profile of Object.values(profilesRaw)) {
      if (
        profile &&
        typeof profile === 'object' &&
        typeof profile.apiKey === 'string' &&
        profile.apiKey
      ) {
        if (SecureKeys.isEncrypted(profile.apiKey)) encryptedKeyCount += 1;
        else plaintextKeyCount += 1;
      }
    }
  }
  return {
    ...info,
    hasStoredKey,
    encryptedKeyCount,
    plaintextKeyCount,
  };
});

// Plugin settings IPC handlers
const AI_PROVIDER_SETTING_KEYS = new Set([
  'plugins.ai-assistant.provider',
  'plugins.ai-assistant.model',
  'plugins.ai-assistant.baseUrl',
  'plugins.ai-assistant.apiKey',
  'plugins.ai-assistant.temperature',
]);

/** Notify renderer surfaces (sidebar AI chat, plugin instance) of settings changes. */
function broadcastAiAssistantSettingsChanged(key) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('ai-assistant:settings-changed', { key });
  }
}

/** Keep the LocalLlama config modelPath aligned with AI Assistant model changes. */
function syncLocalLlamaModelFromAiSetting(modelPath) {
  if (typeof modelPath !== 'string' || !/\.gguf$/i.test(modelPath.trim())) return;
  try {
    const trimmed = modelPath.trim();
    const config = localLlamaManager.getConfig();
    if (config.modelPath !== trimmed) localLlamaManager.saveConfig({ modelPath: trimmed });
  } catch {
    // Sync is best-effort; the Local GGUF dialog remains the source of truth.
  }
}

/** Keep the AI Assistant model aligned when a GGUF path is saved/loaded locally. */
function syncAiModelFromLocalLlama(modelPath) {
  if (typeof modelPath !== 'string' || !/\.gguf$/i.test(modelPath.trim())) return false;
  try {
    const trimmed = modelPath.trim();
    const provider = store.get('plugins.ai-assistant.provider', '');
    const current = store.get('plugins.ai-assistant.model', '');
    if (provider === 'local-gguf' && current !== trimmed) {
      store.set('plugins.ai-assistant.model', trimmed);
      return true;
    }
  } catch {
    // ignore sync failures
  }
  return false;
}

ipcMain.handle('plugin-settings:get', (event, key) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  return store.get(key);
});
ipcMain.handle('plugin-settings:set', (event, { key, value }) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  store.set(key, value);
  if (key === 'plugins.ai-assistant.model') {
    syncLocalLlamaModelFromAiSetting(value);
  } else if (key === 'plugins.ai-assistant.provider' && value === 'local-gguf') {
    try {
      const config = localLlamaManager.getConfig();
      const currentModel = store.get('plugins.ai-assistant.model', '');
      if (!currentModel && config.modelPath) {
        store.set('plugins.ai-assistant.model', config.modelPath);
      }
    } catch {
      // ignore
    }
  }
  if (AI_PROVIDER_SETTING_KEYS.has(key)) broadcastAiAssistantSettingsChanged(key);
});

// Monospace settings IPC — consumed by the renderer to apply CSS classes
// and to feed the PrintPreview overlay. Returns the full settings object so
// defaults are applied centrally here.
ipcMain.handle('get-monospace-settings', () => {
  const s = readSettingsJsonCached();
  return {
    monospaceFont: s.monospaceFont || 'jetbrains-mono',
    monospaceLigatures: s.monospaceLigatures === true,
  };
});
ipcMain.handle('set-monospace-settings', (_event, partial) => {
  const safe = partial && typeof partial === 'object' ? partial : {};
  if (safe.monospaceFont !== undefined) {
    store.set('monospaceFont', safe.monospaceFont);
  }
  if (safe.monospaceLigatures !== undefined) {
    store.set('monospaceLigatures', safe.monospaceLigatures === true);
  }
  return {
    monospaceFont: store.get('monospaceFont', 'jetbrains-mono'),
    monospaceLigatures: store.get('monospaceLigatures', false) === true,
  };
});

// Vim keybinding mode — same read/toggle/persist flow as the monospace font
ipcMain.handle('get-vim-mode', () => store.get('vimMode', false) === true);
ipcMain.handle('set-vim-mode', (_event, enabled) => {
  store.set('vimMode', enabled === true);
  return enabled === true;
});
ipcMain.handle('get-sync-preview-scroll', () => store.get('syncPreviewScroll', true) !== false);
ipcMain.handle('set-sync-preview-scroll', (_event, enabled) => {
  store.set('syncPreviewScroll', enabled === true);
  return enabled === true;
});
ipcMain.handle('get-writing-goal', () => {
  const value = Number(store.get('writingGoal', 0));
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
});
ipcMain.handle('set-writing-goal', (_event, goal) => {
  const value = Math.max(0, Math.floor(Number(goal) || 0));
  store.set('writingGoal', value);
  return value;
});

// Central Preferences modal backing store (v5). Returns all preference values
// in one call; updates are validated and routed through the existing setting
// channels/events so the live UI stays in sync with persisted state.
function getPreferencesSnapshot() {
  const cached = readSettingsJsonCached();
  const goal = Number(store.get('writingGoal', 0));
  return {
    appTheme: store.get('appTheme', 'system'),
    editorTheme: store.get('theme', 'atomonelight'),
    themes: ThemeRegistry.list().map((theme) => ({
      id: theme.id,
      label: theme.label,
      category: theme.category,
    })),
    monospaceFont: cached.monospaceFont || 'jetbrains-mono',
    monospaceLigatures: cached.monospaceLigatures === true,
    spellCheckEnabled: store.get('spellCheckEnabled', true) !== false,
    vimMode: store.get('vimMode', false) === true,
    syncPreviewScroll: store.get('syncPreviewScroll', true) !== false,
    writingGoal: Number.isFinite(goal) && goal > 0 ? Math.floor(goal) : 0,
    stripMetadataOnExport: store.get('stripMetadataOnExport', true) !== false,
    localOnlyMode: store.get('localOnlyMode', false) === true,
    ragEmbeddingBackend:
      store.get('ragEmbeddingBackend', 'local-hash') === 'local-gguf' ? 'local-gguf' : 'local-hash',
    ragExcludePatterns:
      typeof store.get('ragExcludePatterns', '') === 'string'
        ? store.get('ragExcludePatterns', '')
        : '',
    allowRemotePlantUml: store.get('allowRemotePlantUml', false) === true,
    keyStorage: SecureKeys.getStorageInfo(safeStorage),
    locale: (() => {
      const raw = store.get('locale', 'en');
      const normalized = I18n.normalizeLocale(raw);
      return normalized || 'en';
    })(),
  };
}

ipcMain.handle('shortcuts:get', (event) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  return getShortcutSnapshot();
});
ipcMain.handle('shortcuts:save', (event, overrides) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  return applyShortcutOverrides(overrides);
});
ipcMain.handle('preferences:get', () => getPreferencesSnapshot());
ipcMain.handle('preferences:update', (event, patch = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Invalid preferences payload');
  }
  if (typeof patch.appTheme === 'string' && ['light', 'dark', 'system'].includes(patch.appTheme)) {
    setAppTheme(patch.appTheme);
  }
  if (typeof patch.editorTheme === 'string' && ThemeRegistry.get(patch.editorTheme)) {
    setTheme(patch.editorTheme);
  }
  if (
    typeof patch.monospaceFont === 'string' &&
    ['jetbrains-mono', 'fira-code'].includes(patch.monospaceFont)
  ) {
    store.set('monospaceFont', patch.monospaceFont);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('monospace-setting-change', {
        monospaceFont: patch.monospaceFont,
      });
    }
  }
  if (typeof patch.monospaceLigatures === 'boolean') {
    store.set('monospaceLigatures', patch.monospaceLigatures);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('monospace-setting-change', {
        monospaceLigatures: patch.monospaceLigatures,
      });
    }
  }
  if (typeof patch.spellCheckEnabled === 'boolean') {
    store.set('spellCheckEnabled', patch.spellCheckEnabled);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.session.setSpellCheckerEnabled(patch.spellCheckEnabled);
    }
  }
  if (typeof patch.vimMode === 'boolean') {
    store.set('vimMode', patch.vimMode);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vim-setting-change', patch.vimMode);
    }
  }
  if (typeof patch.syncPreviewScroll === 'boolean') {
    store.set('syncPreviewScroll', patch.syncPreviewScroll);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('sync-preview-scroll-changed', patch.syncPreviewScroll);
    }
  }
  if (typeof patch.writingGoal === 'number' && Number.isFinite(patch.writingGoal)) {
    const goal = Math.max(0, Math.min(10000000, Math.floor(patch.writingGoal)));
    store.set('writingGoal', goal);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('writing-goal-changed', goal);
    }
  }
  if (typeof patch.stripMetadataOnExport === 'boolean') {
    store.set('stripMetadataOnExport', patch.stripMetadataOnExport);
  }
  if (typeof patch.localOnlyMode === 'boolean') {
    store.set('localOnlyMode', patch.localOnlyMode);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('local-only-changed', patch.localOnlyMode);
    }
  }
  if (
    typeof patch.ragEmbeddingBackend === 'string' &&
    ['local-hash', 'local-gguf'].includes(patch.ragEmbeddingBackend)
  ) {
    store.set('ragEmbeddingBackend', patch.ragEmbeddingBackend);
  }
  if (typeof patch.ragExcludePatterns === 'string') {
    store.set('ragExcludePatterns', patch.ragExcludePatterns.slice(0, 20000));
  }
  if (typeof patch.allowRemotePlantUml === 'boolean') {
    store.set('allowRemotePlantUml', patch.allowRemotePlantUml);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('plantuml-remote-changed', patch.allowRemotePlantUml);
    }
  }
  if (typeof patch.locale === 'string') {
    const normalizedLocale = I18n.normalizeLocale(patch.locale);
    if (normalizedLocale) {
      store.set('locale', normalizedLocale);
      I18n.setLocale(normalizedLocale);
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (typeof createMenu === 'function') createMenu();
        mainWindow.webContents.send('locale-changed', normalizedLocale);
      }
    }
  }
  return getPreferencesSnapshot();
});
ipcMain.handle('get-app-version', () => app.getVersion());
ipcMain.handle('metadata:strip', async (event, { paths, dryRun } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  if (!Array.isArray(paths) || paths.length === 0) return [];
  return MetadataStripper.stripFiles(
    paths.filter((p) => typeof p === 'string' && p.length > 0),
    { dryRun: !!dryRun }
  );
});

ipcMain.handle('open-external', async (_event, url) => {
  if (!PathGuards.isAllowedExternalUrl(url)) {
    throw new Error('Blocked external URL: only http:, https:, and mailto: are allowed');
  }
  await shell.openExternal(url);
  return true;
});

// ============================================
// SECURITY: Permission Request Handler
// ============================================
// Restrict permissions to only those explicitly needed.
// Deny: camera, microphone, geolocation, notifications, etc.
// Allow: clipboard-read, clipboard-write (user expects these)
app.on('web-contents-created', (event, contents) => {
  contents.session.setPermissionRequestHandler((webContents, permission, callback) => {
    const ALLOWED_PERMISSIONS = ['clipboard-read', 'clipboard-write'];
    if (ALLOWED_PERMISSIONS.includes(permission)) {
      callback(true);
    } else {
      // Deny all other permissions (camera, microphone, geolocation, etc.)
      console.warn(`[Security] Blocked permission request: ${permission}`);
      callback(false);
    }
  });

  // Disable file download dialogs for security
  // contents.session.setDownloadPath(userDownloadsPath);
  contents.session.setPermissionCheckHandler((webContents, permission) => {
    const ALLOWED_PERMISSIONS = ['clipboard-read', 'clipboard-write'];
    return ALLOWED_PERMISSIONS.includes(permission);
  });
});
let mainWindow;
let currentFile = null; // This will now represent the active tab's file
let pandocAvailable = null; // Cache pandoc availability check
let pandocVersionCache = null; // Cached parsed { major, minor } from `pandoc --version`
let wordTemplatePath = null; // Path to selected Word template
let templateStartPage = 3; // Which page to start inserting content (default: page 3)
let rendererReady = false; // Track if renderer is ready to receive file data
let pluginExportFormats = []; // Export formats registered by plugins: [{ id, label, extension }]

// Header & Footer Settings
let headerFooterSettings = {
  enabled: true,
  header: {
    left: '',
    center: '',
    right: '',
    logo: null, // Will store image file path
  },
  footer: {
    left: '',
    center: '$PAGE$ of $TOTAL$',
    right: '',
    logo: null,
  },
};

// Page Size Definitions (in twentieths of a point for Word, mm/inches for Pandoc)
const PAGE_SIZES = {
  a4: {
    name: 'A4',
    pandoc: 'a4',
    word: {
      width: 11906,
      height: 16838,
    },
    // 210×297mm
    dimensions: '210×297mm',
  },
  a3: {
    name: 'A3',
    pandoc: 'a3',
    word: {
      width: 16838,
      height: 23811,
    },
    // 297×420mm
    dimensions: '297×420mm',
  },
  a5: {
    name: 'A5',
    pandoc: 'a5',
    word: {
      width: 8391,
      height: 11906,
    },
    // 148×210mm
    dimensions: '148×210mm',
  },
  b4: {
    name: 'B4',
    pandoc: 'b4',
    word: {
      width: 14170,
      height: 20015,
    },
    // 250×353mm
    dimensions: '250×353mm',
  },
  b5: {
    name: 'B5',
    pandoc: 'b5',
    word: {
      width: 9979,
      height: 14170,
    },
    // 176×250mm
    dimensions: '176×250mm',
  },
  letter: {
    name: 'Letter',
    pandoc: 'letter',
    word: {
      width: 12240,
      height: 15840,
    },
    // 8.5×11in
    dimensions: '8.5×11in',
  },
  legal: {
    name: 'Legal',
    pandoc: 'legal',
    word: {
      width: 12240,
      height: 20160,
    },
    // 8.5×14in
    dimensions: '8.5×14in',
  },
  tabloid: {
    name: 'Tabloid',
    pandoc: 'tabloid',
    word: {
      width: 15840,
      height: 24480,
    },
    // 11×17in
    dimensions: '11×17in',
  },
};

// Default page settings
let pageSettings = {
  size: 'a4',
  orientation: 'portrait',
  customWidth: null,
  customHeight: null,
};

// Handle single instance lock for Windows file association
// When a file is double-clicked and the app is already running,
// Windows tries to start a second instance. We prevent this and
// pass the file to the existing instance instead.
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  // Another instance is already running, quit this one
  app.quit();
} else {
  // This is the first instance, handle second-instance events
  app.on('second-instance', (event, commandLine, workingDirectory) => {
    // Someone tried to run a second instance, focus our window instead
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }

    // Deep link: pageweaver://open?path=<encoded absolute path>
    // (Windows/Linux deliver protocol URLs through the command line)
    const deepLink = commandLine.find((arg) => arg.startsWith('pageweaver://'));
    if (deepLink && handleDeepLink(deepLink)) return;

    // Check if a file was passed to the second instance
    // commandLine is an array like: ['PanConverter.exe', 'file.md']

    const startIndex = app.isPackaged ? 1 : 2;
    const fileArgs = commandLine.slice(startIndex);
    for (const arg of fileArgs) {
      if (/\.(md|markdown|pdf)$/i.test(arg)) {
        const resolvedPath = path.isAbsolute(arg) ? arg : path.resolve(workingDirectory, arg);
        if (fs.existsSync(resolvedPath)) {
          // Open the file in the existing instance
          if (rendererReady) {
            openFileFromPath(resolvedPath);
          } else if (/\.pdf$/i.test(resolvedPath)) {
            app.pendingPdf = resolvedPath;
          } else {
            app.pendingFile = resolvedPath;
          }
          break;
        }
      }
    }
  });
}

// Check if pandoc is available (using execFile for consistency)
function checkPandocAvailability() {
  return new Promise((resolve) => {
    if (pandocAvailable !== null) {
      resolve(pandocAvailable);
      return;
    }
    execFile('pandoc', ['--version'], (error, stdout, _stderr) => {
      pandocAvailable = !error;
      if (!error) {
        const m = String(stdout).match(/pandoc\s+(\d+)\.(\d+)/);
        pandocVersionCache = m
          ? { major: Number(m[1]), minor: Number(m[2]) }
          : { major: 0, minor: 0 };
      } else {
        pandocVersionCache = { major: 0, minor: 0 };
      }
      resolve(pandocAvailable);
    });
  });
}

// Returns cached parsed pandoc version as { major, minor }.
// Falls back to {0,0} when pandoc is missing — callers must treat that as "unsupported".
function getPandocVersion() {
  return pandocVersionCache || { major: 0, minor: 0 };
}

// --epub-embed-font was added in Pandoc 2.11.
function pandocSupportsEpubEmbedFont() {
  const v = getPandocVersion();
  return v.major > 2 || (v.major === 2 && v.minor >= 11);
}
exports.pandocSupportsEpubEmbedFont = pandocSupportsEpubEmbedFont;
exports.getPandocVersion = getPandocVersion;
function isMainWindowSender(event) {
  return !!(mainWindow && event && event.sender === mainWindow.webContents);
}

function isAllowedLocalFileUrl(rawUrl, filePath) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'file:') return false;
    parsed.hash = '';
    parsed.search = '';
    return path.resolve(fileURLToPath(parsed)) === path.resolve(filePath);
  } catch {
    return false;
  }
}

function openExternalSafely(url) {
  if (!PathGuards.isAllowedExternalUrl(url)) return false;
  shell.openExternal(url).catch((error) => {
    console.warn(`[Security] Failed to open external URL: ${error.message}`);
  });
  return true;
}

/**
 * Harden a BrowserWindow's navigation: allow only its own local HTML file
 * (when `allowedFile` is set), deny all new Electron windows, and route
 * allowed http(s)/mailto URLs to the system browser.
 */
function hardenWindowNavigation(win, allowedFile = null) {
  if (!win || !win.webContents) return;
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (allowedFile && isAllowedLocalFileUrl(targetUrl, allowedFile)) return;
    // Allow same-document fragment navigation (in-page anchors in the User
    // Guide and other static windows) without opening the target externally.
    const currentUrl = typeof win.webContents.getURL === 'function' ? win.webContents.getURL() : '';
    if (currentUrl && targetUrl) {
      const base = currentUrl.split('#')[0];
      if (targetUrl === `${base}#` || targetUrl.startsWith(`${base}#`)) return;
    }
    event.preventDefault();
    openExternalSafely(targetUrl);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url);
    return { action: 'deny' };
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      spellcheck: true,
    },
    icon: path.join(__dirname, '../assets/icon.png'),
  });
  hardenWindowNavigation(mainWindow, path.join(__dirname, 'index.html'));
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.webContents.session.setSpellCheckerEnabled(
    store.get('spellCheckEnabled', true) !== false
  );

  // Show window only after content is ready — avoids blank flash
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });
  createMenu();
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Spell check context menu
  mainWindow.webContents.on('context-menu', (event, params) => {
    const { Menu, MenuItem } = require('electron');
    const menu = new Menu();

    // Add spell check suggestions
    if (params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions) {
        menu.append(
          new MenuItem({
            label: suggestion,
            click: () => mainWindow.webContents.replaceMisspelling(suggestion),
          })
        );
      }
      if (params.dictionarySuggestions.length > 0) {
        menu.append(
          new MenuItem({
            type: 'separator',
          })
        );
      }
      menu.append(
        new MenuItem({
          label: 'Add to Dictionary',
          click: () =>
            mainWindow.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
        })
      );
      menu.append(
        new MenuItem({
          type: 'separator',
        })
      );
    }

    // Standard context menu items
    menu.append(
      new MenuItem({
        role: 'cut',
      })
    );
    menu.append(
      new MenuItem({
        role: 'copy',
      })
    );
    menu.append(
      new MenuItem({
        role: 'paste',
      })
    );
    menu.append(
      new MenuItem({
        role: 'selectAll',
      })
    );
    menu.popup();
  });

  // Wait for the page to fully load before sending file data
  mainWindow.webContents.on('did-finish-load', () => {});
}
function getRecentFiles() {
  try {
    const recentFiles = JSON.parse(
      fs.readFileSync(path.join(app.getPath('userData'), 'recent-files.json'), 'utf-8')
    );
    return recentFiles.filter((file) => fs.existsSync(file));
  } catch {
    return [];
  }
}
function createMenu() {
  const template = [
    {
      label: I18n.t('menu.file'),
      submenu: [
        {
          label: I18n.t('file.new'),
          accelerator: shortcutAccelerator('new-file'),
          click: () => mainWindow.webContents.send('file-new'),
        },
        {
          label: I18n.t('file.open'),
          accelerator: shortcutAccelerator('open-file'),
          click: openFile,
        },
        {
          label: 'Open PDF',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: openPdfFile,
        },
        {
          label: 'Open Office Document...',
          click: openOfficeDocument,
        },
        {
          label: I18n.t('file.save'),
          accelerator: shortcutAccelerator('save'),
          click: () => mainWindow.webContents.send('file-save'),
        },
        {
          label: I18n.t('file.saveAs'),
          accelerator: 'CmdOrCtrl+Shift+S',
          click: saveAsFile,
        },
        {
          type: 'separator',
        },
        {
          // v4.13.0 — Quick Switcher replaces the Recent Files submenu.
          // Cmd+P moved here from Print Preview; the Print Preview menu
          // entry is still reachable via File → Print but lost its shortcut.
          label: 'Quick Switcher...',
          accelerator: shortcutAccelerator('quick-switcher'),
          click: () => mainWindow.webContents.send('show-quick-switcher'),
        },
        {
          label: 'Print',
          submenu: [
            {
              label: 'Print Preview',
              click: () => mainWindow.webContents.send('print-preview'),
            },
            {
              label: 'Print Preview (With Styles)',
              click: () => mainWindow.webContents.send('print-preview-styled'),
            },
          ],
        },
        {
          type: 'separator',
        },
        {
          type: 'separator',
        },
        {
          label: 'New from Template',
          submenu: [
            {
              label: 'Blog Post',
              click: () => mainWindow.webContents.send('load-template-menu', 'blog-post.md'),
            },
            {
              label: 'Meeting Notes',
              click: () => mainWindow.webContents.send('load-template-menu', 'meeting-notes.md'),
            },
            {
              label: 'Technical Spec',
              click: () => mainWindow.webContents.send('load-template-menu', 'technical-spec.md'),
            },
            {
              label: 'Changelog',
              click: () => mainWindow.webContents.send('load-template-menu', 'changelog.md'),
            },
            {
              label: 'README',
              click: () => mainWindow.webContents.send('load-template-menu', 'readme.md'),
            },
            {
              label: 'Project Plan',
              click: () => mainWindow.webContents.send('load-template-menu', 'project-plan.md'),
            },
            {
              label: 'API Documentation',
              click: () => mainWindow.webContents.send('load-template-menu', 'api-docs.md'),
            },
            {
              label: 'Tutorial',
              click: () => mainWindow.webContents.send('load-template-menu', 'tutorial.md'),
            },
            {
              label: 'Release Notes',
              click: () => mainWindow.webContents.send('load-template-menu', 'release-notes.md'),
            },
            {
              label: 'Comparison',
              click: () => mainWindow.webContents.send('load-template-menu', 'comparison.md'),
            },
            { type: 'separator' },
            {
              label: 'Inspection & Test Report',
              click: () =>
                mainWindow.webContents.send('load-template-menu', 'inspection-test-report.md'),
            },
            {
              label: 'Calculation Note',
              click: () => mainWindow.webContents.send('load-template-menu', 'calculation-note.md'),
            },
            {
              label: 'Revision & Approval Sheet',
              click: () =>
                mainWindow.webContents.send('load-template-menu', 'revision-approval-sheet.md'),
            },
            {
              label: 'Project Glossary',
              click: () => mainWindow.webContents.send('load-template-menu', 'project-glossary.md'),
            },
          ],
        },
        {
          type: 'separator',
        },
        {
          label: 'Import Document...',
          accelerator: 'CmdOrCtrl+I',
          click: importDocument,
        },
        {
          // Microsoft MarkItDown: any file → Markdown (PDF/DOCX/PPTX/XLSX/
          // MSG/EPUB/images/ZIP/…, audio/OCR with the [all] extras)
          label: 'Import with MarkItDown (Any Format)...',
          click: importWithMarkItDown,
        },
        {
          label: 'Export',
          submenu: [
            {
              label: 'HTML',
              click: () => exportFile('html'),
            },
            {
              label: 'Markdown (.md)',
              click: () => exportBrandedMarkdown(),
            },
            {
              label: 'PDF',
              click: () => exportFile('pdf'),
            },
            {
              label: 'PDF (Enhanced)',
              click: () => exportPDFViaWordTemplate(),
              // Ctrl+Shift+P is the Command Palette; use Alt to avoid the collision
              accelerator: 'Ctrl+Alt+Shift+P',
            },
            {
              label: 'DOCX',
              click: () => exportFile('docx'),
            },
            {
              label: 'DOCX (Enhanced)',
              click: () => exportWordWithTemplate(),
              accelerator: 'Ctrl+Shift+W',
            },
            {
              label: 'LaTeX',
              click: () => exportFile('latex'),
            },
            {
              label: 'RTF',
              click: () => exportFile('rtf'),
            },
            {
              label: 'ODT',
              click: () => exportFile('odt'),
            },
            {
              label: 'EPUB',
              click: () => exportFile('epub'),
            },
            {
              type: 'separator',
            },
            {
              label: 'PowerPoint (PPTX)',
              click: () => exportFile('pptx'),
            },
            {
              label: 'OpenDocument Presentation (ODP)',
              click: () => exportFile('odp'),
            },
            {
              type: 'separator',
            },
            {
              label: 'CSV (Tables)',
              click: () => exportSpreadsheet('csv'),
            },
            {
              label: 'Excel Spreadsheet (.xlsx)',
              click: () => exportSpreadsheet('xlsx'),
            },
            {
              type: 'separator',
            },
            {
              label: 'JSON (.json)',
              click: () => exportFile('json'),
            },
            {
              label: 'YAML (.yaml)',
              click: () => exportFile('yaml'),
            },
            {
              label: 'XML (.xml)',
              click: () => exportFile('xml'),
            },
            {
              label: 'TOML (.toml)',
              click: () => exportFile('toml'),
            },
            {
              type: 'separator',
            },
            {
              label: 'Reveal.js Slides (.html)',
              click: () => exportFile('revealjs'),
            },
            {
              label: 'Beamer Slides (.pdf)',
              click: () => exportFile('beamer'),
            },
            {
              type: 'separator',
            },
            {
              label: 'Confluence Wiki (.txt)',
              click: () => exportFile('confluence'),
            },
            {
              label: 'MOBI E-book (.mobi)',
              click: () => exportFile('mobi'),
            },
            {
              type: 'separator',
            },
            // Lightweight markup / interchange formats supported by the bundled Pandoc
            {
              label: 'AsciiDoc (.adoc)',
              click: () => exportFile('asciidoc'),
            },
            {
              label: 'reStructuredText (.rst)',
              click: () => exportFile('rst'),
            },
            {
              label: 'MediaWiki (.wiki)',
              click: () => exportFile('mediawiki'),
            },
            {
              label: 'Org-mode (.org)',
              click: () => exportFile('org'),
            },
            {
              label: 'Textile (.textile)',
              click: () => exportFile('textile'),
            },
            {
              label: 'Man Page (.man)',
              click: () => exportFile('man'),
            },
            {
              label: 'Jupyter Notebook (.ipynb)',
              click: () => exportFile('ipynb'),
            },
            ...buildPluginExportMenuItems(),
          ],
        },
        {
          label: 'Publish…',
          click: () => mainWindow.webContents.send('show-publish-dialog'),
        },
        {
          type: 'separator',
        },
        {
          label: 'Word Template Settings...',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send('open-word-template-dialog');
            }
          },
        },
        {
          label: 'Header & Footer Settings...',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send('open-header-footer-dialog');
            }
          },
        },
        {
          type: 'separator',
        },
        {
          label: 'Quit',
          accelerator: process.platform === 'darwin' ? 'Cmd+Q' : 'Ctrl+Q',
          click: () => app.quit(),
        },
      ],
    },
    {
      label: I18n.t('menu.edit'),
      submenu: [
        {
          label: 'Undo',
          accelerator: 'CmdOrCtrl+Z',
          click: () => mainWindow.webContents.send('undo'),
        },
        {
          label: 'Redo',
          accelerator: 'CmdOrCtrl+Shift+Z',
          click: () => mainWindow.webContents.send('redo'),
        },
        {
          type: 'separator',
        },
        {
          label: 'Cut',
          accelerator: 'CmdOrCtrl+X',
          role: 'cut',
        },
        {
          label: 'Copy',
          accelerator: 'CmdOrCtrl+C',
          role: 'copy',
        },
        {
          label: 'Paste',
          accelerator: 'CmdOrCtrl+V',
          role: 'paste',
        },
        {
          label: 'Select All',
          accelerator: 'CmdOrCtrl+A',
          role: 'selectAll',
        },
        {
          type: 'separator',
        },
        {
          label: 'Find & Replace',
          accelerator: shortcutAccelerator('find'),
          click: () => mainWindow.webContents.send('toggle-find'),
        },
        {
          type: 'separator',
        },
        {
          label: I18n.t('edit.preferences') + '…',
          accelerator: 'CmdOrCtrl+,',
          click: () => mainWindow.webContents.send('show-preferences-dialog'),
        },
        {
          label: I18n.t('edit.shortcuts') + '…',
          click: () => mainWindow.webContents.send('show-shortcuts-dialog'),
        },
      ],
    },
    {
      label: I18n.t('menu.view'),
      submenu: [
        {
          label: I18n.t('view.togglePreview'),
          accelerator: shortcutAccelerator('toggle-preview'),
          click: () => mainWindow.webContents.send('toggle-preview'),
        },
        {
          label: 'Sync Preview Scroll',
          type: 'checkbox',
          checked: store.get('syncPreviewScroll', true) !== false,
          click: (item) => {
            const enabled = item.checked === true;
            store.set('syncPreviewScroll', enabled);
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('sync-preview-scroll-changed', enabled);
            }
          },
        },
        {
          label: I18n.t('view.commandPalette'),
          accelerator: shortcutAccelerator('command-palette'),
          click: () => mainWindow.webContents.send('toggle-command-palette'),
        },
        {
          type: 'separator',
        },
        {
          label: 'Sidebar',
          submenu: [
            {
              label: 'File Explorer',
              click: () => mainWindow.webContents.send('toggle-sidebar-panel', 'explorer'),
            },
            {
              label: 'Git',
              click: () => mainWindow.webContents.send('toggle-sidebar-panel', 'git'),
            },
            {
              label: 'Snippets',
              click: () => mainWindow.webContents.send('toggle-sidebar-panel', 'snippets'),
            },
            {
              label: 'Templates',
              click: () => mainWindow.webContents.send('toggle-sidebar-panel', 'templates'),
            },
            {
              label: 'Outline',
              click: () => mainWindow.webContents.send('toggle-sidebar-panel', 'outline'),
            },
            {
              label: 'Backlinks',
              click: () => mainWindow.webContents.send('toggle-sidebar-panel', 'backlinks'),
            },
            {
              label: 'Version History',
              click: () => mainWindow.webContents.send('toggle-sidebar-panel', 'history'),
            },
            {
              label: 'Tags',
              click: () => mainWindow.webContents.send('toggle-sidebar-panel', 'tags'),
            },
            {
              label: 'Link Graph',
              click: () => mainWindow.webContents.send('toggle-sidebar-panel', 'graph'),
            },
            {
              label: 'Document Insights',
              click: () => mainWindow.webContents.send('toggle-sidebar-panel', 'insights'),
            },
            {
              label: 'Trash',
              click: () => mainWindow.webContents.send('toggle-sidebar-panel', 'trash'),
            },
          ],
        },
        {
          label: 'Bottom Panel (REPL)',
          click: () => mainWindow.webContents.send('toggle-bottom-panel'),
        },
        {
          type: 'separator',
        },
        {
          label: 'Appearance',
          submenu: [
            {
              label: 'Light',
              type: 'radio',
              checked: store.get('appTheme', 'system') === 'light',
              click: () => setAppTheme('light'),
            },
            {
              label: 'Dark',
              type: 'radio',
              checked: store.get('appTheme', 'system') === 'dark',
              click: () => setAppTheme('dark'),
            },
            {
              label: 'Follow System',
              type: 'radio',
              checked: store.get('appTheme', 'system') === 'system',
              click: () => setAppTheme('system'),
            },
          ],
        },
        {
          label: 'Editor Theme',
          submenu: buildThemeMenu({
            setTheme: (id) => setTheme(id),
            getCurrentThemeId: () => store.get('theme', 'atomonelight'),
          }),
        },
        {
          type: 'separator',
        },
        {
          label: 'Font Size',
          submenu: [
            {
              label: 'Increase Font Size',
              accelerator: 'CmdOrCtrl+Shift+Plus',
              click: () => mainWindow.webContents.send('adjust-font-size', 'increase'),
            },
            {
              label: 'Decrease Font Size',
              accelerator: 'CmdOrCtrl+Shift+-',
              click: () => mainWindow.webContents.send('adjust-font-size', 'decrease'),
            },
            {
              label: 'Reset Font Size',
              accelerator: 'CmdOrCtrl+Shift+0',
              click: () => mainWindow.webContents.send('adjust-font-size', 'reset'),
            },
          ],
        },
        {
          type: 'separator',
        },
        {
          label: 'Monospace Font',
          submenu: [
            {
              label: 'JetBrains Mono',
              type: 'radio',
              checked: readSettingsJsonCached().monospaceFont !== 'fira-code',
              click: () =>
                mainWindow.webContents.send('monospace-setting-change', {
                  monospaceFont: 'jetbrains-mono',
                }),
            },
            {
              label: 'Fira Code',
              type: 'radio',
              checked: readSettingsJsonCached().monospaceFont === 'fira-code',
              click: () =>
                mainWindow.webContents.send('monospace-setting-change', {
                  monospaceFont: 'fira-code',
                }),
            },
            {
              type: 'separator',
            },
            {
              label: 'Ligatures',
              type: 'checkbox',
              checked: readSettingsJsonCached().monospaceLigatures === true,
              click: (menuItem) =>
                mainWindow.webContents.send('monospace-setting-change', {
                  monospaceLigatures: menuItem.checked,
                }),
            },
          ],
        },
        {
          type: 'separator',
        },
        {
          label: 'Spell Check',
          type: 'checkbox',
          checked: store.get('spellCheckEnabled', true) !== false,
          click: (menuItem) => {
            store.set('spellCheckEnabled', menuItem.checked === true);
            mainWindow.webContents.session.setSpellCheckerEnabled(menuItem.checked === true);
          },
        },
        {
          // Vim keybindings for the editor (toggled live via setVimMode)
          label: 'Vim Mode',
          type: 'checkbox',
          checked: store.get('vimMode', false) === true,
          click: (menuItem) => {
            mainWindow.webContents.send('vim-setting-change', menuItem.checked);
          },
        },
        {
          type: 'separator',
        },
        {
          label: 'Custom Preview CSS',
          submenu: [
            {
              label: 'Load Custom Preview CSS...',
              click: () => mainWindow.webContents.send('load-custom-css'),
            },
            {
              label: 'Clear Custom Preview CSS',
              click: () => mainWindow.webContents.send('clear-custom-css'),
            },
          ],
        },
        {
          type: 'separator',
        },
        {
          label: 'Reload',
          accelerator: 'CmdOrCtrl+R',
          role: 'reload',
        },
        {
          label: 'Toggle DevTools',
          accelerator: 'F12',
          role: 'toggleDevTools',
        },
        {
          type: 'separator',
        },
        {
          label: 'Zoom In',
          accelerator: 'CmdOrCtrl+Plus',
          role: 'zoomIn',
        },
        {
          label: 'Zoom Out',
          accelerator: 'CmdOrCtrl+-',
          role: 'zoomOut',
        },
        {
          label: 'Reset Zoom',
          accelerator: 'CmdOrCtrl+0',
          role: 'resetZoom',
        },
      ],
    },
    {
      label: 'Batch',
      submenu: [
        {
          label: 'Convert Markdown Folder...',
          click: () => showBatchConversionDialog(),
        },
        {
          type: 'separator',
        },
        {
          label: 'Batch Image Conversion...',
          click: () => mainWindow.webContents.send('show-batch-converter', 'image'),
        },
        {
          label: 'Batch Audio Conversion...',
          click: () => mainWindow.webContents.send('show-batch-converter', 'audio'),
        },
        {
          label: 'Batch Video Conversion...',
          click: () => mainWindow.webContents.send('show-batch-converter', 'video'),
        },
        {
          label: 'Batch PDF Conversion...',
          click: () => mainWindow.webContents.send('show-batch-converter', 'pdf'),
        },
      ],
    },
    {
      label: 'Convert',
      submenu: [
        {
          label: 'Universal File Converter...',
          accelerator: 'CmdOrCtrl+Shift+C',
          click: () => showUniversalConverterDialog(),
        },
      ],
    },
    {
      label: 'PDF Editor',
      submenu: [
        {
          label: 'Open PDF File...',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => openPDFFile(),
        },
        {
          type: 'separator',
        },
        {
          label: 'Merge PDFs...',
          click: () => showPDFEditorDialog('merge'),
        },
        {
          label: 'Split PDF...',
          click: () => showPDFEditorDialog('split'),
        },
        {
          label: 'Compress PDF...',
          click: () => showPDFEditorDialog('compress'),
        },
        {
          type: 'separator',
        },
        {
          label: 'Rotate Pages...',
          click: () => showPDFEditorDialog('rotate'),
        },
        {
          label: 'Delete Pages...',
          click: () => showPDFEditorDialog('delete'),
        },
        {
          label: 'Reorder Pages...',
          click: () => showPDFEditorDialog('reorder'),
        },
        {
          type: 'separator',
        },
        {
          label: 'Add Watermark...',
          click: () => showPDFEditorDialog('watermark'),
        },
        {
          label: 'Add Page Numbers...',
          click: () => showPDFEditorDialog('pageNumbers'),
        },
        {
          label: 'Crop Pages...',
          click: () => showPDFEditorDialog('crop'),
        },
        {
          label: 'Remove Watermark Annotations...',
          click: () => showPDFEditorDialog('removeWatermark'),
        },
        {
          label: 'Cover Area (visible marks)...',
          click: () => showPDFEditorDialog('cover'),
        },
        {
          type: 'separator',
        },
        {
          label: 'Extract Text...',
          click: () => showPDFEditorDialog('extractText'),
        },
        {
          label: 'PDF to Markdown (.md)...',
          click: () => mainWindow.webContents.send('pdf-to-markdown'),
        },
        {
          label: 'OCR PDF to Markdown...',
          click: () => mainWindow.webContents.send('pdf-ocr-to-markdown'),
        },
        {
          label: 'Extract Images...',
          click: () => showPDFEditorDialog('extractImages'),
        },
        {
          type: 'separator',
        },
        {
          label: 'Fill Form...',
          click: () => showPDFEditorDialog('fillForm'),
        },
        {
          type: 'separator',
        },
        {
          label: 'Security',
          submenu: [
            {
              label: 'Add Password Protection...',
              click: () => showPDFEditorDialog('encrypt'),
            },
            {
              label: 'Remove Password...',
              click: () => showPDFEditorDialog('decrypt'),
            },
            {
              label: 'Set Permissions...',
              click: () => showPDFEditorDialog('permissions'),
            },
          ],
        },
        {
          type: 'separator',
        },
        {
          label: 'About PDF Editor',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'About PDF Editor',
              message: 'PDF Editor',
              detail:
                'Comprehensive PDF editing capabilities powered by @cantoo/pdf-lib and pdfjs-dist.\n\nFeatures:\n• Merge multiple PDF files\n• Split PDF into separate files\n• Compress PDF to reduce file size\n• Rotate pages (90°, 180°, 270°)\n• Delete unwanted pages\n• Reorder pages\n• Add text watermarks\n• Add page numbers\n• Crop pages\n• Extract text\n• Extract embedded images\n\nSecurity Features:\n• Password protection (encryption)\n• Remove passwords (decryption)\n• Set document permissions\n\n100% offline and open-source.',
              buttons: ['OK'],
            });
          },
        },
      ],
    },
    {
      label: I18n.t('menu.tools'),
      submenu: [
        {
          label: 'Strip AI Metadata…',
          click: () => pickAndStripMetadata(),
        },
        {
          type: 'separator',
        },
        {
          label: 'AI Slop Checker…',
          click: () => mainWindow.webContents.send('show-ai-slop-checker'),
        },
        {
          label: 'Markdown Lint…',
          click: () => mainWindow.webContents.send('show-lint-dialog'),
        },
        {
          label: 'Edit Front Matter…',
          click: () => mainWindow.webContents.send('show-frontmatter-dialog'),
        },
        {
          label: 'Rename Note and Update Links…',
          click: () => mainWindow.webContents.send('show-rename-note-dialog'),
        },
        {
          label: 'Move Current File to Trash…',
          click: () => mainWindow.webContents.send('trash-current-file'),
        },
        {
          label: 'Batch Jobs…',
          click: () => mainWindow.webContents.send('show-batch-jobs-dialog'),
        },
        {
          label: 'PDF Annotations, Signature & Redaction…',
          click: () => mainWindow.webContents.send('show-pdf-annotations-dialog'),
        },
        {
          label: 'Preview Office Document…',
          click: () => mainWindow.webContents.send('show-office-preview-dialog'),
        },
        {
          type: 'separator',
        },
        {
          label: 'Table Generator',
          accelerator: 'CmdOrCtrl+Shift+T',
          click: () => openTableGenerator(),
        },
        {
          label: 'ASCII Art Generator',
          accelerator: shortcutAccelerator('ascii-generator'),
          click: () => openAsciiGenerator(),
        },
        {
          // v4.9.6 — replaces the sidebar Flow Chart panel.
          label: 'Flowchart Generator',
          accelerator: shortcutAccelerator('flowchart-generator'),
          click: () => openFlowchartGenerator(),
        },
        {
          type: 'separator',
        },
        {
          // Global scratchpad (Ctrl+Alt+Q works even when the app is unfocused)
          label: 'Quick Note',
          accelerator: shortcutAccelerator('quick-note'),
          click: () => openQuickNoteWindow(),
        },
        {
          // Daily journal: opens (or creates) today's YYYY-MM-DD.md and
          // loads it in the existing tab. Global Ctrl+Alt+D works even
          // when the app is unfocused.
          label: "Today's Daily Note",
          accelerator: shortcutAccelerator('daily-note'),
          click: () => {
            try {
              const result = DailyNotes.openOrCreate({
                date: new Date(),
                dir: dailyNotesDir(),
                templateDir: dailyNotesTemplateDir(),
                fs,
                pathUtil: path,
                now: new Date(),
              });
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('file-opened', { filePath: result.path });
              }
            } catch (err) {
              console.warn('[daily-notes] menu open failed:', err && err.message);
            }
          },
        },
        {
          label: 'Document Compare',
          click: () => mainWindow.webContents.send('show-document-compare'),
        },
        {
          label: 'Capture Web Page to Markdown…',
          click: () => mainWindow.webContents.send('show-web-capture'),
        },
        {
          type: 'separator',
        },
        {
          label: 'Image Tools...',
          click: () => mainWindow.webContents.send('show-image-converter'),
        },
        {
          label: 'Audio Tools...',
          click: () => mainWindow.webContents.send('show-audio-converter'),
        },
        {
          label: 'Video Tools...',
          click: () => mainWindow.webContents.send('show-video-converter'),
        },
      ],
    },
    {
      label: I18n.t('menu.help'),
      submenu: [
        {
          label: 'User Guide & Features',
          click: () => showHelpGuideWindow(),
        },
        {
          type: 'separator',
        },
        {
          label: 'About ConcreteInfo PageWeaver',
          click: () => showAboutDialog(),
        },
        {
          type: 'separator',
        },
        {
          label: 'Dependencies & Requirements',
          click: () => showDependenciesDialog(),
        },
        {
          // Legal: bundled-component licenses + GPL source offer (in-app copy
          // of THIRD-PARTY-NOTICES.md and SOURCES.md)
          label: 'Third-Party Notices & Licenses',
          click: () => showThirdPartyNoticesWindow(),
        },
        {
          type: 'separator',
        },
        {
          label: 'Documentation (README)',
          click: () => shell.openExternal('https://github.com/amitwh/pageweaver#readme'),
        },
        {
          label: 'Report Issue',
          click: () => shell.openExternal('https://github.com/amitwh/pageweaver/issues'),
        },
        {
          // v4.13.0 — trigger the in-app updater (electron-updater).
          // If the check throws (no app-update.yml in dev, no network),
          // fall back to opening the Releases page in the browser so the
          // user still has a way to check manually.
          label: 'Check for Updates',
          click: async () => {
            try {
              await ensureAutoUpdater().check();
            } catch (err) {
              console.warn('Check-for-updates failed; falling back to releases page:', err.message);
              shell.openExternal('https://github.com/amitwh/pageweaver/releases');
            }
          },
        },
      ],
    },
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

// Show About Dialog with logo
function showAboutDialog() {
  const pkg = require('../package.json');
  const buildInfo = pkg.buildInfo || {};
  const aboutWindow = new BrowserWindow({
    width: 560,
    height: 860,
    parent: mainWindow,
    modal: true,
    resizable: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
    icon: path.join(__dirname, '../assets/icon.png'),
  });
  hardenWindowNavigation(aboutWindow);

  // Convert images to base64 for data URL compatibility
  let logoBase64 = '';
  let iconBase64 = '';
  try {
    const logoPath = path.join(__dirname, '../assets/logo.png');
    const iconPath = path.join(__dirname, '../assets/icon.png');
    if (fs.existsSync(logoPath)) {
      logoBase64 = 'data:image/png;base64,' + fs.readFileSync(logoPath).toString('base64');
    }
    if (fs.existsSync(iconPath)) {
      iconBase64 = 'data:image/png;base64,' + fs.readFileSync(iconPath).toString('base64');
    }
  } catch (e) {
    console.error('Error loading about dialog images:', e);
  }
  const aboutHTML = buildAboutHtml({
    version: app.getVersion(),
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    node: process.versions.node,
    buildDate: buildInfo.date,
    buildCommit: buildInfo.commit,
    iconSrc: iconBase64,
    logoSrc: logoBase64,
  });
  aboutWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(aboutHTML));
  aboutWindow.setMenuBarVisibility(false);
}

// Show the in-app User Guide & Features window (Help menu)
function loadHelpGuideImages() {
  const images = {};
  const imageDir = path.join(__dirname, '../assets/help');
  for (const [key, meta] of Object.entries(GUIDE_IMAGES)) {
    try {
      const filePath = path.join(imageDir, meta.file);
      const bytes = fs.readFileSync(filePath);
      const ext = path.extname(meta.file).slice(1).toLowerCase();
      const mime =
        ext === 'webp'
          ? 'image/webp'
          : ext === 'jpg' || ext === 'jpeg'
            ? 'image/jpeg'
            : 'image/png';
      images[key] = `data:${mime};base64,${bytes.toString('base64')}`;
    } catch {
      // Optional image missing — the guide still renders without it.
    }
  }
  return images;
}

function showHelpGuideWindow() {
  const guideWindow = new BrowserWindow({
    width: 900,
    height: 780,
    parent: mainWindow,
    modal: true,
    resizable: true,
    title: 'User Guide & Features',
    icon: path.join(__dirname, '../assets/icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  hardenWindowNavigation(guideWindow);
  guideWindow.setMenuBarVisibility(false);
  const html = buildHelpGuideHtml({ version: app.getVersion(), images: loadHelpGuideImages() });
  // Load from a local file rather than a data URL so in-page anchor links
  // (table of contents / category links) navigate natively. The file stays
  // inside the app's userData directory and is overwritten on each open.
  try {
    const guidePath = path.join(app.getPath('userData'), 'help-guide.html');
    fs.mkdirSync(path.dirname(guidePath), { recursive: true });
    fs.writeFileSync(guidePath, html, 'utf8');
    guideWindow.loadFile(guidePath);
  } catch {
    guideWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  }
}

// Show Dependencies Dialog
/**
 * In-app legal window: renders THIRD-PARTY-NOTICES.md and SOURCES.md (both
 * ship inside the app — dev: repo root, packaged: asar root via build.files).
 * The markdown is shown verbatim in a <pre> with light styling rather than
 * rendered, so license texts stay exactly as written.
 */
function showThirdPartyNoticesWindow() {
  const noticesWindow = new BrowserWindow({
    width: 820,
    height: 640,
    parent: mainWindow,
    modal: true,
    resizable: true,
    title: 'Third-Party Notices & Licenses',
    icon: path.join(__dirname, '../assets/icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  hardenWindowNavigation(noticesWindow);
  noticesWindow.setMenuBarVisibility(false);

  // Both files are read defensively so a packaging slip degrades gracefully
  const readDoc = (file) => {
    try {
      return fs.readFileSync(path.join(__dirname, '..', file), 'utf-8');
    } catch {
      return `(Could not read ${file} in this installation — see the source repository.)`;
    }
  };

  const html = buildNoticesHtml({
    notices: readDoc('THIRD-PARTY-NOTICES.md'),
    sources: readDoc('SOURCES.md'),
  });
  noticesWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

function showDependenciesDialog() {
  const depsWindow = new BrowserWindow({
    width: 680,
    height: 780,
    parent: mainWindow,
    modal: true,
    resizable: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
    icon: path.join(__dirname, '../assets/icon.png'),
  });
  hardenWindowNavigation(depsWindow);
  const depsHTML = buildDependenciesHtml();
  depsWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(depsHTML));
  depsWindow.setMenuBarVisibility(false);
}

// Open PDF File for viewing/editing
function openPDFFile() {
  const files = dialog.showOpenDialogSync(mainWindow, {
    properties: ['openFile'],
    filters: [
      {
        name: 'PDF Files',
        extensions: ['pdf'],
      },
    ],
  });
  if (files && files[0]) {
    const stats = fs.statSync(files[0]);
    if (stats.size > MAX_FILE_SIZE) {
      dialog.showErrorBox('File Too Large', `File exceeds the ${MAX_FILE_SIZE_MB}MB size limit.`);
      return;
    }
    mainWindow.webContents.send('show-pdf-editor-dialog', null, files[0]);
  }
}
function isOfficePreviewPath(filePath) {
  if (typeof filePath !== 'string' || !filePath) return false;
  const ext = path.extname(filePath).toLowerCase().replace(/^\./, '');
  return OfficePreview.getSupportedOfficeExtensions().includes(ext);
}

function openOfficePreviewForPath(filePath) {
  currentFile = filePath;
  if (mainWindow && mainWindow.webContents) {
    mainWindow.webContents.send('show-office-preview-dialog', filePath);
  }
}

function openOfficeDocument() {
  const files = dialog.showOpenDialogSync(mainWindow, {
    title: 'Open Office Document',
    properties: ['openFile'],
    filters: [
      {
        name: 'Office Documents',
        extensions: OfficePreview.getSupportedOfficeExtensions(),
      },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (!files || !files[0]) return;
  const validation = validatePath(files[0]);
  if (!validation.valid || !isPathAccessible(validation.realPath || validation.resolved)) {
    dialog.showErrorBox('Open Office Document', validation.error || 'File is not accessible.');
    return;
  }
  const resolved = validation.realPath || validation.resolved;
  openOfficePreviewForPath(resolved);
}

function openFile() {
  const files = dialog.showOpenDialogSync(mainWindow, {
    properties: ['openFile'],
    filters: [
      {
        name: 'Markdown',
        extensions: ['md', 'markdown'],
      },
      {
        name: 'Office Documents',
        extensions: OfficePreview.getSupportedOfficeExtensions(),
      },
      {
        name: 'Developer Formats',
        extensions: ['json', 'yaml', 'yml', 'xml', 'toml'],
      },
      {
        name: 'All Files',
        extensions: ['*'],
      },
    ],
  });
  if (files && files[0]) {
    const stats = fs.statSync(files[0]);
    if (stats.size > MAX_FILE_SIZE) {
      dialog.showErrorBox('File Too Large', `File exceeds the ${MAX_FILE_SIZE_MB}MB size limit.`);
      return;
    }
    if (isOfficePreviewPath(files[0])) {
      openOfficePreviewForPath(files[0]);
      return;
    }
    currentFile = files[0];
    const ext = path.extname(currentFile).toLowerCase().slice(1);
    let content = fs.readFileSync(currentFile, 'utf-8');

    // Wrap developer format files in code blocks for markdown display
    const devFormats = ['json', 'yaml', 'yml', 'xml', 'toml'];
    if (devFormats.includes(ext)) {
      content = convertDataToMarkdown(content, ext);
    }
    mainWindow.webContents.send('file-opened', {
      path: currentFile,
      content,
    });
  }
}
function openPdfFile() {
  const files = dialog.showOpenDialogSync(mainWindow, {
    properties: ['openFile'],
    filters: [
      {
        name: 'PDF Files',
        extensions: ['pdf'],
      },
      {
        name: 'All Files',
        extensions: ['*'],
      },
    ],
  });
  if (files && files[0]) {
    const stats = fs.statSync(files[0]);
    if (stats.size > MAX_FILE_SIZE) {
      dialog.showErrorBox('File Too Large', `File exceeds the ${MAX_FILE_SIZE_MB}MB size limit.`);
      return;
    }
    mainWindow.webContents.send('open-pdf-file', files[0]);
  }
}
function saveAsFile() {
  const file = dialog.showSaveDialogSync(mainWindow, {
    defaultPath: currentFile || 'untitled.md',
    filters: [
      {
        name: 'Markdown',
        extensions: ['md', 'markdown'],
      },
      {
        name: 'All Files',
        extensions: ['*'],
      },
    ],
  });
  if (file) {
    const target = PathGuards.ensureFileExtension(file, ['md', 'markdown'], 'md');
    currentFile = target;
    mainWindow.webContents.send('get-content-for-save', target);
  }
}
function exportFile(format) {
  if (!currentFile) {
    dialog.showErrorBox('Error', 'Please save the file first');
    return;
  }

  // Show export options dialog
  showExportOptionsDialog(format);
}
function showExportOptionsDialog(format) {
  mainWindow.webContents.send('show-export-dialog', format);
}

// Export the current Markdown document with the ConcreteInfo ci-md front-block
// and code-fence language tagging applied.
function exportBrandedMarkdown() {
  if (!currentFile) {
    dialog.showErrorBox('Error', 'Please save the file first');
    return;
  }
  try {
    const ext = path.extname(currentFile);
    const base = path.basename(currentFile, ext);
    const isMarkdown = /^\.(md|markdown)$/i.test(ext);
    const defaultPath = path.join(
      path.dirname(currentFile),
      isMarkdown ? `${base}-branded.md` : `${base}.md`
    );
    const chosenFile = dialog.showSaveDialogSync(mainWindow, {
      defaultPath,
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
    });
    if (!chosenFile) return;
    const outputFile = PathGuards.ensureFileExtension(chosenFile, ['md', 'markdown'], 'md');
    const meta = extractDocumentMeta(currentFile);
    const now = new Date();
    const content = fs.readFileSync(currentFile, 'utf-8');
    const branded = MarkdownBrand.applyMarkdownBrand(content, {
      title: meta.title,
      docType: 'Document',
      status: 'Draft',
      version: meta.version,
      date: now,
      owner: 'ConcreteInfo',
      appliesTo: path.basename(currentFile),
      purpose: `Exported from PageWeaver on ${MarkdownBrand.formatIstDate(now)} (IST).`,
    });
    fs.writeFileSync(outputFile, branded, 'utf-8');
    showExportSuccess(outputFile);
  } catch (error) {
    dialog.showErrorBox(
      'Export Error',
      sanitizeErrorMessage(`Failed to export Markdown: ${error.message}`)
    );
  }
}

// Build the dynamic tail of the Export submenu from plugin-registered
// formats (see plugin-export-formats-registered IPC handler below). Returns
// [] when no plugin has registered a format, so the Export menu is
// unchanged for a plain install.
function buildPluginExportMenuItems() {
  if (!pluginExportFormats.length) return [];
  const items = pluginExportFormats.map((fmt) => ({
    label: fmt.label || fmt.id,
    click: () => runPluginExportFormat(fmt),
  }));
  return [{ type: 'separator' }, ...items];
}

// Resolve an output path for a plugin-registered export format (main
// process owns save dialogs, same as every other export path in this
// file), then hand off to the renderer — the plugin's handler function
// only exists there, since that's the process that loaded the plugin.
function runPluginExportFormat(fmt) {
  if (!currentFile) {
    dialog.showErrorBox('Error', 'Please save the file first');
    return;
  }
  const ext = fmt.extension || 'txt';
  const chosenFile = dialog.showSaveDialogSync(mainWindow, {
    defaultPath: currentFile.replace(/\.[^/.]+$/, `.${ext}`),
    filters: [
      {
        name: fmt.label || fmt.id,
        extensions: [ext],
      },
    ],
  });
  if (!chosenFile) return; // User cancelled
  const outputFile = PathGuards.ensureFileExtension(chosenFile, [ext], ext);
  mainWindow.webContents.send('run-plugin-export-format', { id: fmt.id, outputPath: outputFile });
}
function showBatchConversionDialog() {
  mainWindow.webContents.send('show-batch-dialog');
}

// Word Template Settings IPC Handlers
//
// Template selection/settings used to be two separate native OS dialogs
// (an open-file picker and a message-box question) with no visible
// in-app UI showing the currently active template — the original audit
// finding this replaces. There is still genuinely no folder of bundled
// templates to enumerate (see WordTemplateExporter.getDefaultTemplatePath()
// docs), so "Browse..." still opens a native file picker, but the result
// and current state are now shown in a real renderer dialog instead of
// being invisible until a user thinks to reopen the menu item.

// Send current template state to the renderer dialog
ipcMain.on('get-word-template-settings', (event) => {
  event.reply('word-template-settings-data', {
    templatePath: wordTemplatePath,
    templateFileName: wordTemplatePath ? path.basename(wordTemplatePath) : null,
    startPage: templateStartPage,
    defaultTemplateAvailable: fs.existsSync(WordTemplateExporter.getDefaultTemplatePath()),
    theme: wordTemplatePath
      ? WordTemplateExporter.inspectTemplateTheme(wordTemplatePath, readSettingsJsonCached())
      : null,
  });
});

// Browse for a template file via the native picker; does not persist
// until the dialog's Save button sends 'save-word-template-settings'.
ipcMain.on('browse-word-template', async (event) => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Word Template',
      filters: [
        {
          name: 'Word Document',
          extensions: ['docx'],
        },
      ],
      properties: ['openFile'],
    });
    if (!result.canceled && result.filePaths.length > 0) {
      const filePath = result.filePaths[0];
      event.reply('word-template-browsed', {
        templatePath: filePath,
        templateFileName: path.basename(filePath),
        theme: WordTemplateExporter.inspectTemplateTheme(filePath, readSettingsJsonCached()),
      });
    }
  } catch (error) {
    console.error('Word template browse error:', error);
    dialog.showErrorBox(
      'Template Error',
      sanitizeErrorMessage(`Failed to select template: ${error.message}`)
    );
  }
});

// Clear the currently selected template (revert to default formatting)
ipcMain.on('clear-word-template', (event) => {
  event.reply('word-template-browsed', {
    templatePath: null,
    templateFileName: null,
    theme: null,
  });
});

// Persist template path + start page from the dialog's Save button
ipcMain.on('save-word-template-settings', (event, settings) => {
  wordTemplatePath = (settings && settings.templatePath) || null;
  const page = parseInt(settings && settings.startPage, 10);
  templateStartPage = page >= 1 && page <= 100 ? page : 3;
  store.set('wordTemplatePath', wordTemplatePath);
  store.set('templateStartPage', templateStartPage);
});

// Header & Footer Settings IPC Handlers

// Get current header/footer settings
ipcMain.on('get-header-footer-settings', (event) => {
  event.reply('header-footer-settings-data', headerFooterSettings);
});

// Save header/footer settings
ipcMain.on('save-header-footer-settings', (event, settings) => {
  headerFooterSettings = settings;
  store.set('headerFooterSettings', headerFooterSettings);
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Settings Saved',
    message: 'Header and footer settings have been saved successfully!',
    buttons: ['OK'],
  });
});

// Export Presets IPC Handlers (invoke-style). Presets live in settings.json
// under the `exportPresets` key — the same store used for header/footer and
// page settings; list logic is in src/main/ExportPresets.js.
ipcMain.handle('get-export-presets', async () => ExportPresets.loadPresets(store));
ipcMain.handle('save-export-preset', async (event, preset) =>
  ExportPresets.savePreset(store, preset)
);
ipcMain.handle('delete-export-preset', async (event, presetId) =>
  ExportPresets.deletePreset(store, presetId)
);

// Batch Conversion Recipes IPC handlers (invoke-style, main-window only).
// Recipes live in settings.json under the `batchRecipes` key; list logic is in
// src/main/BatchRecipes.js.
ipcMain.handle('get-batch-recipes', async (event) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  return BatchRecipes.loadRecipes(store);
});
ipcMain.handle('save-batch-recipe', async (event, recipe) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  return BatchRecipes.saveRecipe(store, recipe);
});
ipcMain.handle('delete-batch-recipe', async (event, recipeId) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  return BatchRecipes.deleteRecipe(store, recipeId);
});

// Quick-switcher workspace file listing (v4.13.0). Used by the Cmd+P overlay
// in the renderer to fuzzy-match across the active workspace. Pure logic
// lives in src/quick-switcher/workspace-file-lister.js; this is a thin IPC
// wrapper that converts main-process errors into an empty result so a flaky
// FS read can't crash the overlay.
ipcMain.handle('quick-switcher:list-files', async (event, args = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const { dir, extensions } = args || {};
  if (typeof dir !== 'string' || dir.length === 0) return [];
  const validation = validatePath(dir);
  if (!validation.valid || !isPathAccessible(validation.resolved)) return [];
  try {
    return listWorkspaceFiles(validation.resolved, { extensions });
  } catch (err) {
    console.warn(`quick-switcher:list-files failed for ${dir}: ${err.message}`);
    return [];
  }
});

// Get current page settings
ipcMain.on('get-page-settings', (event) => {
  event.reply('page-settings-data', pageSettings);
});

// Update page settings from export dialog
ipcMain.on('update-page-settings', (event, settings) => {
  pageSettings = settings;
  store.set('pageSettings', pageSettings);
});

// Save header/footer logo image
// Browse for header/footer logo
ipcMain.on('browse-header-footer-logo', async (event, position) => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: `Select ${position.charAt(0).toUpperCase() + position.slice(1)} Logo/Image`,
      filters: [
        {
          name: 'Images',
          extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp'],
        },
      ],
      properties: ['openFile'],
    });
    if (!result.canceled && result.filePaths.length > 0) {
      const filePath = result.filePaths[0];

      // Copy image to userData directory for persistent storage
      const userDataPath = app.getPath('userData');
      const logoDir = path.join(userDataPath, 'logos');

      // Create logos directory if it doesn't exist
      if (!fs.existsSync(logoDir)) {
        fs.mkdirSync(logoDir, {
          recursive: true,
        });
      }

      // Generate unique filename
      const ext = path.extname(filePath);
      const filename = `${position}_${Date.now()}${ext}`;
      const destPath = path.join(logoDir, filename);

      // Copy file
      fs.copyFileSync(filePath, destPath);

      // Update settings
      if (position === 'header') {
        headerFooterSettings.header.logo = destPath;
      } else if (position === 'footer') {
        headerFooterSettings.footer.logo = destPath;
      }
      event.reply('header-footer-logo-saved', {
        position,
        path: destPath,
      });
    }
  } catch (error) {
    console.error('Logo browse error:', error);
    dialog.showErrorBox(
      'Logo Error',
      sanitizeErrorMessage(`Failed to select logo: ${error.message}`)
    );
  }
});
ipcMain.on('save-header-footer-logo', async (event, { position, filePath }) => {
  try {
    if (!filePath) {
      dialog.showErrorBox(
        'Logo Error',
        'Failed to save logo: The "path" argument must be of type string. Received undefined'
      );
      return;
    }

    // Copy image to userData directory for persistent storage
    const userDataPath = app.getPath('userData');
    const logoDir = path.join(userDataPath, 'logos');

    // Create logos directory if it doesn't exist
    if (!fs.existsSync(logoDir)) {
      fs.mkdirSync(logoDir, {
        recursive: true,
      });
    }

    // Verify source file exists
    if (!fs.existsSync(filePath)) {
      dialog.showErrorBox('Logo Error', sanitizeErrorMessage(`Source file not found: ${filePath}`));
      return;
    }

    // Generate unique filename
    const ext = path.extname(filePath);
    const filename = `${position}_${Date.now()}${ext}`;
    const destPath = path.join(logoDir, filename);

    // Copy file
    fs.copyFileSync(filePath, destPath);

    // Update settings
    if (position === 'header') {
      headerFooterSettings.header.logo = destPath;
    } else if (position === 'footer') {
      headerFooterSettings.footer.logo = destPath;
    }
    event.reply('header-footer-logo-saved', {
      position,
      path: destPath,
    });
  } catch (error) {
    console.error('Logo save error:', error);
    dialog.showErrorBox(
      'Logo Error',
      sanitizeErrorMessage(`Failed to save logo: ${error.message}`)
    );
  }
});

// Clear header/footer logo
ipcMain.on('clear-header-footer-logo', (event, position) => {
  if (position === 'header') {
    headerFooterSettings.header.logo = null;
  } else if (position === 'footer') {
    headerFooterSettings.footer.logo = null;
  }
  event.reply('header-footer-logo-cleared', position);
});

// Helper function to process dynamic fields in header/footer text
function processDynamicFields(text, metadata = {}) {
  if (!text) return '';
  const now = new Date();
  const dateStr = now.toLocaleDateString();
  const timeStr = now.toLocaleTimeString();
  let result = text;
  result = result.replace(/\$DATE\$/g, dateStr);
  result = result.replace(/\$TIME\$/g, timeStr);
  result = result.replace(/\$TITLE\$/g, metadata.title || 'Untitled');
  result = result.replace(/\$AUTHOR\$/g, metadata.author || '');
  result = result.replace(/\$FILENAME\$/g, metadata.filename || '');

  // Note: $PAGE$ and $TOTAL$ are handled by Pandoc/export tools

  return result;
}

// Add headers/footers to DOCX file using PizZip
// Function to set page size in DOCX files
async function setDocxPageSize(docxPath) {
  try {
    const PizZip = require('pizzip');

    // Read the DOCX file
    const docxBuffer = fs.readFileSync(docxPath);
    const zip = new PizZip(docxBuffer);

    // Get document.xml
    let documentXml = zip.file('word/document.xml').asText();

    // Get page dimensions
    let width, height;
    const pageSize = PAGE_SIZES[pageSettings.size];
    if (pageSize) {
      width = pageSize.word.width;
      height = pageSize.word.height;
    } else if (pageSettings.customWidth && pageSettings.customHeight) {
      // Parse custom dimensions (convert to twentieths of a point)
      // Note: This is simplified - production code should handle various units
      width = parseInt(pageSettings.customWidth) || 11906;
      height = parseInt(pageSettings.customHeight) || 16838;
    } else {
      // Default to A4
      width = 11906;
      height = 16838;
    }

    // Swap dimensions for landscape
    if (pageSettings.orientation === 'landscape') {
      [width, height] = [height, width];
    }

    // Update all <w:pgSz> elements in section properties
    const pgSzRegex = /<w:pgSz[^>]*\/>/g;
    documentXml = documentXml.replace(pgSzRegex, () => {
      return `<w:pgSz w:w="${width}" w:h="${height}" w:orient="${pageSettings.orientation}"/>`;
    });

    // If no pgSz found, add it to all sectPr elements
    if (!pgSzRegex.test(documentXml)) {
      const sectPrRegex = /<w:sectPr[^>]*>/g;
      documentXml = documentXml.replace(sectPrRegex, (match) => {
        return `${match}<w:pgSz w:w="${width}" w:h="${height}" w:orient="${pageSettings.orientation}"/>`;
      });
    }

    // Save updated document.xml
    zip.file('word/document.xml', documentXml);

    // Write modified DOCX
    const newDocxBuffer = zip.generate({
      type: 'nodebuffer',
    });
    fs.writeFileSync(docxPath, newDocxBuffer);
  } catch (error) {
    console.error('Failed to set DOCX page size:', error);
  }
}
async function addHeaderFooterToDocx(docxPath, metadata = {}) {
  if (!headerFooterSettings.enabled) return;
  try {
    const PizZip = require('pizzip');

    // Read the DOCX file
    const docxBuffer = fs.readFileSync(docxPath);
    const zip = new PizZip(docxBuffer);

    // Process dynamic fields
    const headerLeft = processDynamicFields(headerFooterSettings.header.left, metadata);
    const headerCenter = processDynamicFields(headerFooterSettings.header.center, metadata);
    const headerRight = processDynamicFields(headerFooterSettings.header.right, metadata);
    const footerLeft = processDynamicFields(headerFooterSettings.footer.left, metadata);
    const footerCenter = processDynamicFields(headerFooterSettings.footer.center, metadata);
    const footerRight = processDynamicFields(headerFooterSettings.footer.right, metadata);

    // Create header XML
    if (headerLeft || headerCenter || headerRight) {
      const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="left"/></w:pPr>
    <w:r><w:t>${headerLeft || ''}</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r><w:t>${headerCenter || ''}</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="right"/></w:pPr>
    <w:r><w:t>${headerRight || ''}</w:t></w:r>
  </w:p>
</w:hdr>`;
      zip.file('word/header1.xml', headerXml);
    }

    // Create footer XML with page numbers
    if (footerLeft || footerCenter || footerRight) {
      let footerCenterXml = '';
      if (footerCenter) {
        // Handle $PAGE$ and $TOTAL$ in footer
        if (footerCenter.includes('$PAGE$') || footerCenter.includes('$TOTAL$')) {
          const parts = footerCenter.split(/(\$PAGE\$|\$TOTAL\$)/);
          footerCenterXml = parts
            .map((part) => {
              if (part === '$PAGE$') {
                return '<w:fldSimple w:instr="PAGE"/>';
              } else if (part === '$TOTAL$') {
                return '<w:fldSimple w:instr="NUMPAGES"/>';
              } else {
                return `<w:r><w:t>${part}</w:t></w:r>`;
              }
            })
            .join('');
        } else {
          footerCenterXml = `<w:r><w:t>${footerCenter}</w:t></w:r>`;
        }
      }
      const footerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="left"/></w:pPr>
    <w:r><w:t>${footerLeft || ''}</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    ${footerCenterXml}
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="right"/></w:pPr>
    <w:r><w:t>${footerRight || ''}</w:t></w:r>
  </w:p>
</w:ftr>`;
      zip.file('word/footer1.xml', footerXml);
    }

    // Update document.xml.rels to reference header/footer
    let relsXml = zip.file('word/_rels/document.xml.rels').asText();

    // Add header relationship if not exists
    if ((headerLeft || headerCenter || headerRight) && !relsXml.includes('header1.xml')) {
      const headerId = 'rId100';
      const headerRel = `<Relationship Id="${headerId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>`;
      relsXml = relsXml.replace('</Relationships>', headerRel + '</Relationships>');
    }

    // Add footer relationship if not exists
    if ((footerLeft || footerCenter || footerRight) && !relsXml.includes('footer1.xml')) {
      const footerId = 'rId101';
      const footerRel = `<Relationship Id="${footerId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>`;
      relsXml = relsXml.replace('</Relationships>', footerRel + '</Relationships>');
    }
    zip.file('word/_rels/document.xml.rels', relsXml);

    // Update document.xml to use header/footer in sections
    let documentXml = zip.file('word/document.xml').asText();
    if (headerLeft || headerCenter || headerRight || footerLeft || footerCenter || footerRight) {
      // Find all section properties and add header/footer references
      const sectPrRegex = /<w:sectPr[^>]*>[\s\S]*?<\/w:sectPr>/g;
      documentXml = documentXml.replace(sectPrRegex, (match) => {
        let updated = match;
        if ((headerLeft || headerCenter || headerRight) && !match.includes('headerReference')) {
          updated = updated.replace(
            '</w:sectPr>',
            '<w:headerReference w:type="default" r:id="rId100"/></w:sectPr>'
          );
        }
        if ((footerLeft || footerCenter || footerRight) && !match.includes('footerReference')) {
          updated = updated.replace(
            '</w:sectPr>',
            '<w:footerReference w:type="default" r:id="rId101"/></w:sectPr>'
          );
        }
        return updated;
      });
    }
    zip.file('word/document.xml', documentXml);

    // Write modified DOCX
    const newDocxBuffer = zip.generate({
      type: 'nodebuffer',
    });
    fs.writeFileSync(docxPath, newDocxBuffer);
  } catch (error) {
    console.error('Failed to add headers/footers to DOCX:', error);
    // Don't fail the export, just log the error
  }
}

// Enhanced Word Export with Template Support
async function exportWordWithTemplate() {
  if (!currentFile) {
    dialog.showErrorBox('Error', 'Please save the file first');
    return;
  }
  try {
    // Get markdown content
    const content = fs.readFileSync(currentFile, 'utf-8');

    // Show dialog for output file
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export to Word (Enhanced)',
      defaultPath: currentFile.replace(/\.md$/, '.docx'),
      filters: [
        {
          name: 'Word Document',
          extensions: ['docx'],
        },
      ],
    });
    if (result.canceled) return;
    const outputFilePath = PathGuards.ensureFileExtension(result.filePath, ['docx'], 'docx');

    // Create exporter instance with selected template, start page, and page settings
    const exporter = new WordTemplateExporter(
      wordTemplatePath,
      templateStartPage,
      pageSettings,
      readSettingsJsonCached()
    );

    // Convert markdown to DOCX
    await exporter.convert(content, outputFilePath);
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Export Successful',
      message: 'Document exported successfully!',
      detail: `Saved to: ${outputFilePath}`,
    });
  } catch (error) {
    dialog.showErrorBox(
      'Export Error',
      sanitizeErrorMessage(`Failed to export document: ${error.message}`)
    );
  }
}

// Enhanced PDF Export via Word Template
async function exportPDFViaWordTemplate() {
  if (!currentFile) {
    dialog.showErrorBox('Error', 'Please save the file first');
    return;
  }
  try {
    // Get markdown content
    const content = fs.readFileSync(currentFile, 'utf-8');

    // Show dialog for output file
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export to PDF (Enhanced)',
      defaultPath: currentFile.replace(/\.md$/, '.pdf'),
      filters: [
        {
          name: 'PDF Document',
          extensions: ['pdf'],
        },
      ],
    });
    if (result.canceled) return;
    const outputPdfPath = PathGuards.ensureFileExtension(result.filePath, ['pdf'], 'pdf');

    // Step 1: Create temporary DOCX file using Word template
    const tempDocxPath = outputPdfPath.replace(/\.pdf$/, '_temp.docx');
    const exporter = new WordTemplateExporter(
      wordTemplatePath,
      templateStartPage,
      null,
      readSettingsJsonCached()
    );
    await exporter.convert(content, tempDocxPath);

    // Step 2: Convert DOCX to PDF (LibreOffice when available, else built-in
    // Office renderer + Chromium printToPDF).
    const converted = await convertDocxToPdf(tempDocxPath, outputPdfPath);
    try {
      if (fs.existsSync(tempDocxPath)) fs.unlinkSync(tempDocxPath);
    } catch (cleanupError) {
      console.error('Failed to delete temp file:', cleanupError);
    }
    if (!converted.success) {
      dialog.showErrorBox(
        'PDF Conversion Error',
        sanitizeErrorMessage(
          `Failed to convert the Word document to PDF.\n\n${converted.error || ''}` +
            (converted.libreOfficeError ? `\n\nLibreOffice: ${converted.libreOfficeError}` : '')
        )
      );
      return;
    }
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Export Successful',
      message:
        converted.method === 'libreoffice'
          ? 'PDF exported successfully using Word template!'
          : 'PDF exported using the built-in Office renderer!',
      detail: `Saved to: ${outputPdfPath}`,
    });
  } catch (error) {
    dialog.showErrorBox(
      'Export Error',
      sanitizeErrorMessage(`Failed to export PDF: ${error.message}`)
    );
  }
}

// Universal File Converter integration
function showUniversalConverterDialog() {
  mainWindow.webContents.send('show-universal-converter-dialog');
}

// PDF Editor dialog
function showPDFEditorDialog(operation) {
  mainWindow.webContents.send('show-pdf-editor-dialog', operation);
}

// Handle PDF editor from toolbar (with optional file path)
ipcMain.on('show-pdf-editor-from-toolbar', (event, { operation, filePath }) => {
  mainWindow.webContents.send('show-pdf-editor-dialog', operation, filePath);
});

// Command-palette actions send these channels instead of calling the
// main-process helpers directly. Without these listeners "Open File" and the
// "Export to …" palette entries were dead.
ipcMain.on('menu-open', () => openFile());
ipcMain.on('export', (_event, format) => exportFile(format));

// Auxiliary windows (ASCII/table generators) insert generated content into the
// editor through preload's insertAtCursor(); forward it to the main window.
ipcMain.on('insert-content', (_event, content) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('insert-content', content);
});

// Check if conversion tool is available (using execFile for safety)
function checkConverterAvailable(tool) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const locateCmd = isWin ? 'where' : 'which';
    let toolName;
    switch (tool) {
      case 'libreoffice':
        toolName = 'soffice';
        break;
      case 'imagemagick':
        toolName = isWin ? 'magick' : 'convert';
        break;
      case 'ffmpeg': {
        // ffmpeg-static is always bundled — check it directly
        const ffmpegBin = getFFmpegPath();
        resolve(fs.existsSync(ffmpegBin) || ffmpegBin === 'ffmpeg');
        return;
      }
      case 'pandoc': {
        // Pandoc is bundled (bin/<platform>/pandoc) with a system-PATH fallback
        const pandocBin = getPandocPath();
        if (pandocBin && pandocBin !== 'pandoc') {
          resolve(fs.existsSync(pandocBin));
          return;
        }
        // Bundled binary missing — fall through to a PATH lookup
        toolName = 'pandoc';
        break;
      }
      default:
        resolve(false);
        return;
    }
    execFile(locateCmd, [toolName], (error) => {
      resolve(!error);
    });
  });
}

// Handle universal file conversion
ipcMain.on('universal-convert', async (event, { tool, _fromFormat, toFormat, filePath }) => {
  if (!conversionLimiter()) {
    mainWindow.webContents.send('conversion-status', 'Please wait before converting again...');
    return;
  }
  try {
    mainWindow.webContents.send('conversion-status', 'Checking converter availability...');

    // Check if the required tool is available
    const toolAvailable = await checkConverterAvailable(tool);
    if (!toolAvailable) {
      throw new Error(`${tool} is not installed or not found in PATH. Please install it first.`);
    }
    mainWindow.webContents.send('conversion-status', 'Converting file...');
    const outputPath = filePath.replace(/\.[^/.]+$/, `.${toFormat}`);
    let conversionInfo;
    switch (tool) {
      case 'libreoffice':
        conversionInfo = convertWithLibreOffice(filePath, toFormat, outputPath);
        break;
      case 'imagemagick':
        conversionInfo = convertWithImageMagick(filePath, outputPath);
        break;
      case 'ffmpeg':
        conversionInfo = convertWithFFmpeg(filePath, outputPath);
        break;
      case 'pandoc':
        conversionInfo = convertWithPandoc(filePath, outputPath);
        break;
      default:
        throw new Error(`Unknown conversion tool: ${tool}`);
    }

    // Use execFile for safety (prevents command injection)
    execFile(conversionInfo.command, conversionInfo.args, async (error, stdout, stderr) => {
      if (error) {
        mainWindow.webContents.send('conversion-complete', {
          success: false,
          error: error.message,
        });
        dialog.showMessageBox(mainWindow, {
          type: 'error',
          title: 'Conversion Failed',
          message: `${tool} conversion failed`,
          detail: stderr || error.message,
          buttons: ['OK'],
        });
      } else {
        await postProcessUniversalOutput(outputPath, filePath, tool);
        mainWindow.webContents.send('conversion-complete', {
          success: true,
          outputPath: outputPath,
        });
        dialog.showMessageBox(mainWindow, {
          type: 'info',
          title: 'Conversion Complete',
          message: 'File converted successfully!',
          detail: `Saved to: ${outputPath}`,
          buttons: ['OK'],
        });
      }
    });
  } catch (error) {
    mainWindow.webContents.send('conversion-complete', {
      success: false,
      error: error.message,
    });
    dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: 'Conversion Failed',
      message: 'Universal conversion failed',
      detail: error.message,
      buttons: ['OK'],
    });
  }
});

// Handle universal batch file conversion
ipcMain.on(
  'universal-convert-batch',
  async (
    event,
    { tool, fromFormat, toFormat, inputFolder, outputFolder, includeSubfolders, _advancedOptions }
  ) => {
    if (!conversionLimiter()) {
      mainWindow.webContents.send('conversion-status', 'Please wait before converting again...');
      return;
    }
    try {
      const toolAvailable = await checkConverterAvailable(tool);
      if (!toolAvailable) {
        throw new Error(`${tool} is not installed or not found in PATH. Please install it first.`);
      }

      // Collect matching files
      const files = [];
      function collectFiles(dir) {
        const entries = fs.readdirSync(dir, {
          withFileTypes: true,
        });
        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory() && includeSubfolders) {
            collectFiles(fullPath);
          } else if (entry.isFile() && entry.name.toLowerCase().endsWith(`.${fromFormat}`)) {
            files.push(fullPath);
          }
        }
      }
      collectFiles(inputFolder);
      if (files.length === 0) {
        mainWindow.webContents.send('conversion-complete', {
          success: false,
          error: `No .${fromFormat} files found in the selected folder.`,
        });
        return;
      }
      let completed = 0;
      let failed = 0;
      for (const filePath of files) {
        const relativePath = path.relative(inputFolder, filePath);
        const outputPath = path.join(
          outputFolder,
          relativePath.replace(/\.[^/.]+$/, `.${toFormat}`)
        );

        // Ensure output subdirectory exists
        fs.mkdirSync(path.dirname(outputPath), {
          recursive: true,
        });
        mainWindow.webContents.send(
          'conversion-status',
          `Converting ${completed + 1}/${files.length}: ${path.basename(filePath)}`
        );
        let conversionInfo;
        switch (tool) {
          case 'libreoffice':
            conversionInfo = convertWithLibreOffice(filePath, toFormat, outputPath);
            break;
          case 'imagemagick':
            conversionInfo = convertWithImageMagick(filePath, outputPath);
            break;
          case 'ffmpeg':
            conversionInfo = convertWithFFmpeg(filePath, outputPath);
            break;
          case 'pandoc':
            conversionInfo = convertWithPandoc(filePath, outputPath);
            break;
          default:
            throw new Error(`Unknown conversion tool: ${tool}`);
        }
        await new Promise((resolve) => {
          execFile(conversionInfo.command, conversionInfo.args, async (error) => {
            if (error) {
              failed++;
            } else {
              await postProcessUniversalOutput(outputPath, filePath, tool);
              completed++;
            }
            resolve();
          });
        });
      }
      mainWindow.webContents.send('conversion-complete', {
        success: true,
        outputPath: outputFolder,
      });
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: 'Batch Conversion Complete',
        message: `Batch conversion finished!`,
        detail: `Converted: ${completed}/${files.length} files${failed > 0 ? ` (${failed} failed)` : ''}\nOutput: ${outputFolder}`,
        buttons: ['OK'],
      });
    } catch (error) {
      mainWindow.webContents.send('conversion-complete', {
        success: false,
        error: error.message,
      });
      dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: 'Batch Conversion Failed',
        message: 'Batch conversion failed',
        detail: error.message,
        buttons: ['OK'],
      });
    }
  }
);

// LibreOffice conversion - returns {command, args} for execFile (safer than exec)
function convertWithLibreOffice(inputFile, outputFormat, outputPath) {
  const outputDir = path.dirname(outputPath);
  const soffice =
    process.platform === 'win32'
      ? 'C:\\Program Files\\LibreOffice\\program\\soffice.exe'
      : 'soffice';

  // LibreOffice conversion format mapping
  const formatMap = {
    pdf: 'pdf',
    docx: 'docx',
    doc: 'doc',
    odt: 'odt',
    rtf: 'rtf',
    txt: 'txt',
    html: 'html',
    xlsx: 'xlsx',
    xls: 'xls',
    ods: 'ods',
    csv: 'csv',
    pptx: 'pptx',
    ppt: 'ppt',
    odp: 'odp',
  };
  const format = formatMap[outputFormat] || outputFormat;

  // Return command and args for execFile
  return {
    command: soffice,
    args: ['--headless', '--convert-to', format, '--outdir', outputDir, inputFile],
  };
}

// ImageMagick conversion - returns {command, args} for execFile
function convertWithImageMagick(inputFile, outputPath) {
  const magick = process.platform === 'win32' ? 'magick' : 'convert';
  return {
    command: magick,
    args: [inputFile, outputPath],
  };
}

// FFmpeg conversion - returns {command, args} for execFile
function convertWithFFmpeg(inputFile, outputPath) {
  return {
    command: getFFmpegPath(),
    args: ['-i', inputFile, outputPath, '-y'],
  };
}

// Pandoc conversion - returns {command, args} for execFile.
// Most writers are inferred from the output extension, but a few extensions
// are not in Pandoc's table — without an explicit `-t`, Pandoc silently falls
// back to HTML and writes it into e.g. a `.mediawiki` file.
const PANDOC_EXPLICIT_WRITERS = {
  mediawiki: 'mediawiki',
  docbook: 'docbook',
  man: 'man',
  latex: 'latex',
};
function convertWithPandoc(inputFile, outputPath) {
  const ext = path.extname(outputPath).toLowerCase().slice(1);
  const writer = PANDOC_EXPLICIT_WRITERS[ext];
  const args = writer ? [inputFile, '-t', writer, '-o', outputPath] : [inputFile, '-o', outputPath];
  return {
    command: getPandocPath(),
    args,
  };
}
function performExportWithOptions(format, options) {
  // Map format names to file extensions
  const formatExtMap = {
    revealjs: 'html',
    beamer: 'pdf',
    confluence: 'txt',
    jira: 'txt',
    asciidoc: 'adoc',
    mediawiki: 'wiki',
  };
  const fileExt = formatExtMap[format] || format;
  const chosenFile = dialog.showSaveDialogSync(mainWindow, {
    defaultPath: currentFile.replace(/\.[^/.]+$/, `.${fileExt}`),
    filters: [
      {
        name: format.toUpperCase(),
        extensions: [fileExt],
      },
    ],
  });
  if (!chosenFile) return; // User cancelled
  const outputFile = PathGuards.ensureFileExtension(chosenFile, [fileExt], fileExt);

  // Check pandoc availability first
  checkPandocAvailability()
    .then((hasPandoc) => {
      if (!hasPandoc) {
        // Handle formats that don't require pandoc
        if (format === 'html') {
          exportToHTML(outputFile, options);
          return;
        } else if (format === 'pdf') {
          exportToPDFElectron(outputFile);
          return;
        } else {
          dialog.showErrorBox(
            'Export Error',
            `Pandoc is required for ${format.toUpperCase()} export but is not installed or not found in PATH.\n\n` +
              `Please install Pandoc from: https://pandoc.org/installing.html\n\n` +
              `Alternatively, you can export to HTML or PDF using the built-in converters.`
          );
          return;
        }
      }

      // Use pandoc for export with advanced options

      let inputFile = currentFile;
      let tempInputDir = null;
      let tempInputFile = null;

      // Pre-process markdown for Word output so that <style> blocks, HTML
      // comments, and <div> tags do not appear as visible text.
      if (format === 'docx') {
        const content = fs.readFileSync(currentFile, 'utf-8');
        const cleanedContent = WordTemplateExporter.preprocessMarkdownForWordExport(content);
        tempInputDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'mc_export_'));
        tempInputFile = path.join(tempInputDir, path.basename(currentFile));
        fs.writeFileSync(tempInputFile, cleanedContent, 'utf-8');
        inputFile = tempInputFile;
      }

      // Build the argument array once with the shared export options; format
      // branches below append their own flags. Every value lands in argv as a
      // single literal element — never inside a command string (SEC-1).
      const pandocArgs = PandocArgs.buildPandocArgs({ inputFile, outputFile, format, options });

      // Add specific options for PDF export to ensure proper generation
      if (format === 'pdf') {
        PandocArgs.appendPdfEngineOptions(pandocArgs, {
          pdfEngine: options.pdfEngine,
          geometry: options.geometry,
        });

        // Embed bundled monospace font so ASCII columns align in the PDF.
        const monoHeader = buildMonospaceHeaderFile();
        pandocArgs.push(`--include-in-header=${monoHeader}`);
        pandocArgs.push('--highlight-style=tango');

        // Export theme: ConcreteInfo brand by default (or the chosen theme),
        // recoloring headings/links and adding the brand footer when the user
        // has not configured a custom header/footer.
        const ExportThemes = require('./main/ExportThemes');
        const themeId = (options && options.theme) || 'default';
        const themeTex = ExportThemes.buildLatexThemeHeader(themeId, {
          brandFooter: !headerFooterSettings.enabled,
          date: new Date(),
        });
        if (themeTex) {
          const themeFile = path.join(
            require('os').tmpdir(),
            `theme_${Date.now()}_${process.pid}.tex`
          );
          fs.writeFileSync(themeFile, themeTex, 'utf-8');
          pandocArgs.push(`--include-in-header=${themeFile}`);
        }

        // Add header/footer if enabled
        if (headerFooterSettings.enabled) {
          const filename = currentFile
            ? path.basename(currentFile, path.extname(currentFile))
            : 'document';
          const metadata = {
            filename,
            title: filename,
            author: '',
          };
          const headerLeft = processDynamicFields(headerFooterSettings.header.left, metadata);
          const headerCenter = processDynamicFields(headerFooterSettings.header.center, metadata);
          const headerRight = processDynamicFields(headerFooterSettings.header.right, metadata);
          const footerLeft = processDynamicFields(headerFooterSettings.footer.left, metadata);
          const footerCenter = processDynamicFields(headerFooterSettings.footer.center, metadata);
          const footerRight = processDynamicFields(headerFooterSettings.footer.right, metadata);

          // Create LaTeX header
          const latexHeader = `
\\usepackage{fancyhdr}
\\pagestyle{fancy}
\\fancyhf{}
\\lhead{${headerLeft.replace(/\\/g, '\\\\')}}
\\chead{${headerCenter.replace(/\\/g, '\\\\')}}
\\rhead{${headerRight.replace(/\\/g, '\\\\')}}
\\lfoot{${footerLeft.replace(/\\/g, '\\\\')}}
\\cfoot{${footerCenter
            .replace(/[$]PAGE[$]/g, '\\\\thepage')
            .replace(/[$]TOTAL[$]/g, '\\\\pageref{LastPage}')
            .replace(/\\/g, '\\\\')}}
\\rfoot{${footerRight.replace(/\\/g, '\\\\')}}
\\renewcommand{\\headrulewidth}{0.4pt}
\\renewcommand{\\footrulewidth}{0.4pt}
`;
          const headerFile = path.join(require('os').tmpdir(), `header_export_${Date.now()}.tex`);
          fs.writeFileSync(headerFile, latexHeader, 'utf-8');
          pandocArgs.push(`--include-in-header=${headerFile}`);
          pandocArgs.push('--variable', 'header-includes=\\\\usepackage{lastpage}');
        }

        // Try with the specified PDF engine, then fall back if it fails
        runPandocArgs(pandocArgs, (error) => {
          if (error) {
            // Try fallback engines if the specified one fails
            const fallbackEngines = ['lualatex', 'pdflatex'];
            tryPdfFallback(currentFile, outputFile, fallbackEngines, 0, options, error);
          } else {
            showExportSuccess(outputFile);
          }
        });
      } else if (format === 'docx') {
        exportWithPandoc(pandocArgs, outputFile, format, async (error) => {
          if (!error) {
            const themeId = (options && options.theme) || 'default';
            if (isBrandTheme(themeId)) {
              // ConcreteInfo brand styling (typography, tables, header/footer).
              // Custom header/footer settings already wrote their parts, so
              // the brand chrome is skipped when those are enabled.
              await applyDocxBrandToOutput(outputFile, currentFile, {
                includeHeaderFooter: !headerFooterSettings.enabled,
              });
            } else {
              // Explicit non-default theme: recolor headings/links + swap fonts
              try {
                const ExportThemes = require('./main/ExportThemes');
                ExportThemes.applyDocxTheme(outputFile, themeId);
              } catch (themeErr) {
                if (typeof console !== 'undefined')
                  console.warn('[docx] theme apply failed:', themeErr.message);
              }
            }
            // Embed the active monospace TTF into the DOCX so code blocks render
            // in JetBrains Mono / Fira Code regardless of the viewer's fonts.
            await embedActiveMonospaceInDocx(outputFile);
          }
          if (tempInputFile) {
            try {
              fs.unlinkSync(tempInputFile);
            } catch {
              // Ignore cleanup errors
            }
          }
          if (tempInputDir) {
            try {
              fs.rmdirSync(tempInputDir);
            } catch {
              // Ignore cleanup errors
            }
          }
        });
      } else if (format === 'pptx') {
        // Add PowerPoint footer if enabled
        if (headerFooterSettings.enabled && headerFooterSettings.footer.center) {
          const filename = currentFile
            ? path.basename(currentFile, path.extname(currentFile))
            : 'document';
          const metadata = {
            filename,
            title: filename,
            author: '',
          };
          const footerText = processDynamicFields(headerFooterSettings.footer.center, metadata);
          PandocArgs.appendFooterVariable(pandocArgs, footerText);
        }
        exportWithPandoc(pandocArgs, outputFile, format);
      } else if (format === 'json') {
        exportWithPandoc(
          PandocArgs.buildSimpleTargetArgs(currentFile, outputFile, format),
          outputFile,
          format
        );
      } else if (format === 'html') {
        // Branded standalone HTML: ConcreteInfo CSS (embedded Inter + brand
        // rules + selected export theme overrides) and the active monospace
        // font. The stylesheet is passed via --include-in-header so Pandoc
        // inlines it; --css would only emit a link to a temporary file path.
        const themeId = (options && options.theme) || 'default';
        const cssFile = path.join(os.tmpdir(), `brand-html-${Date.now()}-${process.pid}.html`);
        fs.writeFileSync(
          cssFile,
          HtmlExportTemplate.buildHtmlStyleBlock({
            themeId,
            monospaceCss: buildMonospaceExportCss(),
          }),
          'utf-8'
        );
        const beforeFile = path.join(
          os.tmpdir(),
          `brand-html-before-${Date.now()}-${process.pid}.html`
        );
        fs.writeFileSync(
          beforeFile,
          '<main class="ci-report"><div class="ci-brand-bar" aria-hidden="true"></div>',
          'utf-8'
        );
        const afterFile = path.join(
          os.tmpdir(),
          `brand-html-after-${Date.now()}-${process.pid}.html`
        );
        fs.writeFileSync(
          afterFile,
          `<footer class="ci-footer">ConcreteInfo · ${HtmlExportTemplate.formatIstDate(new Date())} (IST)</footer></main>`,
          'utf-8'
        );
        exportWithPandoc(
          [
            inputFile,
            '-s',
            `--include-in-header=${cssFile}`,
            `--include-before-body=${beforeFile}`,
            `--include-after-body=${afterFile}`,
            '-o',
            outputFile,
          ],
          outputFile,
          format
        );
      } else if (format === 'xml') {
        // Real XML: Pandoc's JATS writer, standalone so the output parses as
        // a complete <article> document rather than a bare fragment.
        exportWithPandoc([currentFile, '-t', 'jats', '-s', '-o', outputFile], outputFile, format);
      } else if (format === 'yaml' || format === 'toml') {
        // Pandoc has no YAML/TOML writer. Serialize a valid data document
        // (title + the Markdown source as a block string) instead of writing
        // Markdown bytes into a .yaml/.toml file.
        try {
          const { toYamlDocument, toTomlDocument } = require('./main/DataExport');
          const content = fs.readFileSync(currentFile, 'utf-8');
          const doc = { title: path.basename(currentFile), content };
          const serialized = format === 'yaml' ? toYamlDocument(doc) : toTomlDocument(doc);
          fs.writeFileSync(outputFile, serialized, 'utf-8');
          showExportSuccess(outputFile);
        } catch (err) {
          dialog.showErrorBox(
            'Export Error',
            sanitizeErrorMessage(`Failed to export: ${err.message}`)
          );
        }
      } else if (format === 'revealjs') {
        const revealArgs = [
          currentFile,
          '-t',
          'revealjs',
          '-s',
          '-o',
          outputFile,
          '--slide-level=2',
        ];
        if (options) {
          if (options.revealTheme) revealArgs.push('-V', `theme=${options.revealTheme}`);
          if (options.revealTransition)
            revealArgs.push('-V', `transition=${options.revealTransition}`);
          if (options.revealTransitionSpeed)
            revealArgs.push('-V', `transitionSpeed=${options.revealTransitionSpeed}`);
          if (options.revealControls !== undefined)
            revealArgs.push('-V', `controls=${options.revealControls}`);
          if (options.revealSlideNumber !== undefined)
            revealArgs.push('-V', `slideNumber=${options.revealSlideNumber}`);
          if (options.revealProgress !== undefined)
            revealArgs.push('-V', `progress=${options.revealProgress}`);
          if (options.revealHistory !== undefined)
            revealArgs.push('-V', `history=${options.revealHistory}`);
          if (options.revealCenter !== undefined)
            revealArgs.push('-V', `center=${options.revealCenter}`);

          // Support for templates, metadata, bibliography (only these dialog
          // options were applied to reveal.js exports before the args-array
          // conversion — keep that exact behavior)
          PandocArgs.appendCommonOptions(revealArgs, {
            template: options.template,
            metadata: options.metadata,
            bibliography: options.bibliography,
            csl: options.csl,
          });
        }
        exportWithPandoc(revealArgs, outputFile, format);
      } else if (PandocArgs.SIMPLE_TARGET_FORMATS[format]) {
        // json, beamer, jira/confluence and the plain text/markup formats all
        // export through a bare `-t <target>` conversion (dialog options are
        // not applied to these formats).
        exportWithPandoc(
          PandocArgs.buildSimpleTargetArgs(currentFile, outputFile, format),
          outputFile,
          format
        );
      } else if (format === 'epub') {
        // Embed the active monospace TTF into EPUB so code blocks render in
        // JetBrains Mono / Fira Code regardless of the reader's installed fonts.
        if (pandocSupportsEpubEmbedFont()) {
          const familyKey = readSettingsJsonCached().monospaceFont || 'jetbrains-mono';
          const regular = MonospaceFontConfig.getMonoFontTtfPath(familyKey, 400);
          const bold = MonospaceFontConfig.getMonoFontTtfPath(familyKey, 700);
          [regular, bold].filter(Boolean).forEach((p) => {
            pandocArgs.push(`--epub-embed-font=${p}`);
          });
        }
        runPandocArgs(pandocArgs, async (error) => {
          if (error) {
            dialog.showErrorBox(
              'Export Error',
              sanitizeErrorMessage(`Failed to export EPUB: ${error.message}`)
            );
            return;
          }
          // Patch the OPF manifest so readers can locate the embedded font.
          // Skip silently if the file is missing or pandoc didn't embed.
          try {
            const familyKey = readSettingsJsonCached().monospaceFont || 'jetbrains-mono';
            const regular = MonospaceFontConfig.getMonoFontTtfPath(familyKey, 400);
            const fonts = [];
            if (regular)
              fonts.push({
                path: regular,
                family: familyKey === 'fira-code' ? 'Fira Code' : 'JetBrains Mono',
                weight: 400,
              });
            if (fonts.length) {
              const patched = await EpubFontEmbedder.patchManifest(outputFile, fonts);
              try {
                fs.renameSync(patched, outputFile);
              } catch (renameErr) {
                if (typeof console !== 'undefined')
                  console.warn('[epub] could not overwrite with patched EPUB:', renameErr.message);
              }
            }
          } catch (patchErr) {
            if (typeof console !== 'undefined')
              console.warn('[epub] manifest patch failed:', patchErr.message);
          }
          showExportSuccess(outputFile);
        });
      } else if (format === 'mobi') {
        // First export to EPUB, then try ebook-convert if available
        const epubFile = outputFile.replace(/\.mobi$/i, '.epub');
        runPandocArgs([currentFile, '-o', epubFile], (error) => {
          if (error) {
            dialog.showErrorBox(
              'Export Error',
              sanitizeErrorMessage(`Failed to export EPUB intermediate: ${error.message}`)
            );
            return;
          }
          // Try ebook-convert (Calibre) for MOBI
          execFile('ebook-convert', [epubFile, outputFile], (ebookError) => {
            if (ebookError) {
              dialog.showMessageBox(mainWindow, {
                type: 'warning',
                title: 'MOBI Export - Partial',
                message: `Calibre's ebook-convert was not found. The file has been exported as EPUB instead.\n\nEPUB saved to: ${epubFile}\n\nTo get MOBI output, install Calibre from: https://calibre-ebook.com/`,
                buttons: ['OK'],
              });
            } else {
              // Clean up intermediate EPUB
              try {
                fs.unlinkSync(epubFile);
              } catch {
                /* ignore */
              }
              showExportSuccess(outputFile);
            }
          });
        });
      } else if (format === 'odp') {
        // Pandoc has no ODP writer; build the ODP directly without LibreOffice.
        exportOdpNative(outputFile);
      } else {
        // Generic export for other formats
        exportWithPandoc(pandocArgs, outputFile, format);
      }
    })
    .catch((error) => {
      console.error('Error checking pandoc availability:', error);
      dialog.showErrorBox(
        'Export Error',
        sanitizeErrorMessage(`Error checking system requirements: ${error.message}`)
      );
    });
}
// ODP export — Pandoc has no OpenDocument Presentation writer, so build the
// .odp directly with the pure-Node ODP 1.3 writer (JSZip). No LibreOffice
// dependency. Content is text-first (slides from level-2 headings, bullets,
// paragraphs, code blocks).
function exportOdpNative(outputFile) {
  let markdown = '';
  try {
    if (currentFile && fs.existsSync(currentFile)) {
      markdown = fs.readFileSync(currentFile, 'utf-8');
    }
  } catch (error) {
    dialog.showErrorBox(
      'Export Error',
      sanitizeErrorMessage(`Could not read the document: ${error.message}`)
    );
    return;
  }
  const baseTitle = currentFile
    ? path.basename(currentFile, path.extname(currentFile))
    : 'Untitled';
  const title = OdpExporter.extractPresentationTitle(markdown) || baseTitle;
  OdpExporter.exportOdpFile(
    {
      markdown,
      title,
      author: 'ConcreteInfo',
      date: new Date(),
      outputPath: outputFile,
    },
    { fsImpl: fs, pathImpl: path }
  )
    .then(() => {
      showExportSuccess(outputFile);
    })
    .catch((error) => {
      dialog.showErrorBox(
        'Export Error',
        sanitizeErrorMessage(`Failed to save the ODP file: ${error.message}`)
      );
    });
}
function tryPdfFallback(inputFile, outputFile, engines, index, options, _lastError) {
  if (index >= engines.length) {
    // All Pandoc PDF engines failed, fallback to Electron's built-in PDF export

    exportToPDFElectron(outputFile);
    return;
  }
  const engine = engines[index];
  const pandocArgs = [inputFile, `--pdf-engine=${engine}`, '-o', outputFile];

  // Embed bundled monospace font so ASCII columns align in the PDF.
  const monoHeader = buildMonospaceHeaderFile();
  pandocArgs.push(`--include-in-header=${monoHeader}`);
  pandocArgs.push('--highlight-style=tango');

  // Export theme: ConcreteInfo brand by default (or the chosen theme)
  const ExportThemes = require('./main/ExportThemes');
  const themeId = (options && options.theme) || 'default';
  const themeTex = ExportThemes.buildLatexThemeHeader(themeId, {
    brandFooter: !headerFooterSettings.enabled,
    date: new Date(),
  });
  if (themeTex) {
    const themeFile = path.join(os.tmpdir(), `theme_fallback_${Date.now()}_${process.pid}.tex`);
    fs.writeFileSync(themeFile, themeTex, 'utf-8');
    pandocArgs.push(`--include-in-header=${themeFile}`);
  }

  // Add geometry if specified (the engine flag is already set above)
  if (options.geometry) {
    pandocArgs.push('-V', `geometry:${options.geometry}`);
  }

  // Add header/footer if enabled
  if (headerFooterSettings.enabled) {
    const filename = path.basename(inputFile, path.extname(inputFile));
    const metadata = {
      filename,
      title: filename,
      author: options.metadata?.author || '',
    };
    const headerLeft = processDynamicFields(headerFooterSettings.header.left, metadata);
    const headerCenter = processDynamicFields(headerFooterSettings.header.center, metadata);
    const headerRight = processDynamicFields(headerFooterSettings.header.right, metadata);
    const footerLeft = processDynamicFields(headerFooterSettings.footer.left, metadata);
    const footerCenter = processDynamicFields(headerFooterSettings.footer.center, metadata);
    const footerRight = processDynamicFields(headerFooterSettings.footer.right, metadata);

    // Create LaTeX header for fancyhdr
    const latexHeader = `
\\usepackage{fancyhdr}
\\usepackage{lastpage}
\\pagestyle{fancy}
\\fancyhf{}
\\lhead{${headerLeft.replace(/\\/g, '\\\\')}}
\\chead{${headerCenter.replace(/\\/g, '\\\\')}}
\\rhead{${headerRight.replace(/\\/g, '\\\\')}}
\\lfoot{${footerLeft.replace(/\\/g, '\\\\')}}
\\cfoot{${footerCenter
      .replace(/\$PAGE\$/g, '\\\\thepage')
      .replace(/\$TOTAL\$/g, '\\\\pageref{LastPage}')
      .replace(/\\/g, '\\\\')}}
\\rfoot{${footerRight.replace(/\\/g, '\\\\')}}
\\renewcommand{\\headrulewidth}{0.4pt}
\\renewcommand{\\footrulewidth}{0.4pt}
`;
    const headerFile = path.join(require('os').tmpdir(), `header_fallback_${Date.now()}.tex`);
    fs.writeFileSync(headerFile, latexHeader, 'utf-8');
    pandocArgs.push(`--include-in-header=${headerFile}`);
  }

  // Add all other options (this fallback path historically applied only the
  // template and metadata options — keep that exact behavior)
  PandocArgs.appendCommonOptions(pandocArgs, {
    template: options.template,
    metadata: options.metadata,
  });

  runPandocArgs(pandocArgs, (error) => {
    if (error) {
      tryPdfFallback(inputFile, outputFile, engines, index + 1, options, error);
    } else {
      showExportSuccess(outputFile);
    }
  });
}
async function showExportSuccess(outputFile) {
  if (
    store.get('stripMetadataOnExport', true) &&
    outputFile &&
    fs.existsSync(outputFile) &&
    fs.statSync(outputFile).isFile()
  ) {
    try {
      await MetadataStripper.stripFile(outputFile);
    } catch (error) {
      console.warn('[metadata] export cleanup failed:', error.message);
    }
  }
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Export Complete',
    message: `File exported successfully to ${outputFile}`,
    buttons: ['OK'],
  });
}

async function pickAndStripMetadata() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Strip AI Metadata',
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'Supported files',
        extensions: [
          'png',
          'jpg',
          'jpeg',
          'webp',
          'svg',
          'pdf',
          'docx',
          'epub',
          'mp3',
          'wav',
          'mp4',
          'mov',
          'm4a',
          'md',
          'markdown',
          'html',
          'htm',
        ],
      },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths.length) return;
  const results = await MetadataStripper.stripFiles(result.filePaths);
  const changed = results.filter((r) => r.changed).length;
  const failed = results.filter((r) => r.error || r.verified === false);
  const removed = results.reduce((sum, r) => sum + (r.removed ? r.removed.length : 0), 0);
  const detail = [
    `${results.length} file(s) checked`,
    `${changed} changed`,
    `${removed} metadata item(s) removed`,
    failed.length ? `${failed.length} failed` : 'all content checks passed',
    '',
    ...results
      .filter((r) => r.changed || r.error)
      .slice(0, 20)
      .map((r) => `${path.basename(r.file)}: ${r.error || r.removed.join(', ') || 'clean'}`),
  ].join('\n');
  dialog.showMessageBox(mainWindow, {
    type: failed.length ? 'warning' : 'info',
    title: 'Strip AI Metadata',
    message: changed
      ? `Metadata stripped from ${changed} file(s).`
      : 'No removable metadata found.',
    detail,
    buttons: ['OK'],
  });
}

// Helper function to export with pandoc (general) - runs pandoc with an
// argument array (values are passed to execFile as literal argv elements)
function exportWithPandoc(pandocArgs, outputFile, format, onComplete) {
  runPandocArgs(pandocArgs, async (error, stdout, stderr) => {
    if (error) {
      console.error(`Pandoc error for ${format}:`, error);
      console.error(`Pandoc stderr:`, stderr);
      console.error(`Pandoc stdout:`, stdout);

      // Provide more specific error messages
      let errorMessage = `Failed to export to ${format.toUpperCase()}`;
      if (error.message.includes('not found') || error.message.includes('not recognized')) {
        errorMessage += '\n\nPandoc is not installed or not found in PATH.';
        errorMessage += '\nPlease install Pandoc from: https://pandoc.org/installing.html';
      } else if (stderr) {
        errorMessage += `\n\nError details: ${stderr}`;
      } else {
        errorMessage += `\n\nError details: ${error.message}`;
      }
      errorMessage += `\n\nCommand used: pandoc ${pandocArgs.join(' ')}`;
      dialog.showErrorBox('Export Error', sanitizeErrorMessage(errorMessage));
    } else {
      if (stderr) {
        console.warn(`Pandoc stderr (non-fatal):`, stderr);
      }

      // Set page size for DOCX
      if (format === 'docx') {
        try {
          await setDocxPageSize(outputFile);
        } catch (pageSizeError) {
          console.error('Error setting page size for DOCX:', pageSizeError);
        }
      }

      // Add headers/footers to DOCX if enabled
      if (format === 'docx' && headerFooterSettings.enabled) {
        try {
          const filename = currentFile
            ? path.basename(currentFile, path.extname(currentFile))
            : 'document';
          const metadata = {
            filename: filename,
            title: filename,
            author: '',
          };
          await addHeaderFooterToDocx(outputFile, metadata);
        } catch (hfError) {
          console.error('Error adding headers/footers to DOCX:', hfError);
          // Continue with success message even if header/footer fails
        }
      }

      // Set page size for ODT (ODF styles.xml — the DOCX-oriented
      // setDocxPageSize cannot patch an ODT package)
      if (format === 'odt') {
        try {
          const { setOdtPageSize } = require('./main/OdtStyling');
          await setOdtPageSize(outputFile, { ...pageSettings, pageSizes: PAGE_SIZES });
        } catch (pageSizeError) {
          console.error('Error setting page size for ODT:', pageSizeError);
        }
      }

      // Add headers/footers to ODT if enabled (mirrors the DOCX path above)
      if (format === 'odt' && headerFooterSettings.enabled) {
        try {
          const filename = currentFile
            ? path.basename(currentFile, path.extname(currentFile))
            : 'document';
          const metadata = {
            filename: filename,
            title: filename,
            author: '',
          };
          const { addHeaderFooterToOdt } = require('./main/OdtStyling');
          await addHeaderFooterToOdt(outputFile, {
            enabled: headerFooterSettings.enabled,
            header: {
              left: processDynamicFields(headerFooterSettings.header.left, metadata),
              center: processDynamicFields(headerFooterSettings.header.center, metadata),
              right: processDynamicFields(headerFooterSettings.header.right, metadata),
            },
            footer: {
              left: processDynamicFields(headerFooterSettings.footer.left, metadata),
              center: processDynamicFields(headerFooterSettings.footer.center, metadata),
              right: processDynamicFields(headerFooterSettings.footer.right, metadata),
            },
          });
        } catch (hfError) {
          console.error('Error adding headers/footers to ODT:', hfError);
          // Continue with success message even if header/footer fails
        }
      }

      // ConcreteInfo brand chrome for PowerPoint output (16:9, theme fonts,
      // title/content styling and footer). Custom footer text is preserved
      // when the user has configured one in header/footer settings.
      if (format === 'pptx') {
        let customFooter;
        if (headerFooterSettings.enabled && headerFooterSettings.footer.center) {
          const filename = currentFile
            ? path.basename(currentFile, path.extname(currentFile))
            : 'document';
          customFooter = processDynamicFields(headerFooterSettings.footer.center, {
            filename,
            title: filename,
            author: '',
          });
        }
        await applyPptxBrandToOutput(outputFile, currentFile, customFooter);
      }
      await showExportSuccess(outputFile);
    }
    if (typeof onComplete === 'function') {
      onComplete(error);
    }
  });
}

// Export to HTML using marked (no pandoc required)
function exportToHTML(outputFile, options = {}) {
  try {
    const marked = require('marked');
    const ExportThemes = require('./main/ExportThemes');
    const markdownContent = fs.readFileSync(currentFile, 'utf8');
    const htmlContent = marked.parse(markdownContent);
    const meta = extractDocumentMeta(currentFile);
    const themeCss = ExportThemes.buildHtmlThemeCss((options && options.theme) || 'default');
    const fullHtml = HtmlExportTemplate.buildHtmlDocument({
      title: meta.title,
      bodyHtml: htmlContent,
      monospaceCss: buildMonospaceExportCss(),
      themeCss,
      description: `Exported from PageWeaver: ${path.basename(currentFile)}`,
      date: new Date(),
    });
    fs.writeFileSync(outputFile, fullHtml, 'utf8');
    showExportSuccess(outputFile);
  } catch (error) {
    console.error('HTML export error:', error);
    dialog.showErrorBox(
      'HTML Export Error',
      sanitizeErrorMessage(`Failed to export HTML: ${error.message}`)
    );
  }
}

// Render a complete HTML string to a PDF buffer using a hidden sandboxed
// BrowserWindow (Chromium printToPDF). Shared by Office/Word-template
// fallbacks so those paths do not require LibreOffice.
async function printHtmlToPdfBuffer(fullHtml, { landscape = false } = {}) {
  const pdfWindow = new BrowserWindow({
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  hardenWindowNavigation(pdfWindow);
  try {
    await pdfWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(fullHtml)}`);
    const footerDate = HtmlExportTemplate.formatIstDate(new Date());
    const footerStyle =
      'font-family:Inter,Arial,sans-serif;font-size:8px;color:#57534e;width:100%;padding:0 16mm;';
    const footerTemplate =
      `<div style="${footerStyle}">` +
      `ConcreteInfo · <span>${footerDate} (IST)</span> · ` +
      `Page <span class="pageNumber"></span> of <span class="totalPages"></span>` +
      `</div>`;
    return await pdfWindow.webContents.printToPDF({
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate,
      margins: { top: 0.6, bottom: 0.7, left: 0.6, right: 0.6 },
      pageSize: 'A4',
      printBackground: true,
      printSelectionOnly: false,
      landscape,
    });
  } finally {
    try {
      pdfWindow.close();
    } catch {
      // window already gone
    }
  }
}

// Convert a DOCX to PDF. Prefers LibreOffice when installed (best template
// fidelity), then falls back to the built-in Office renderer + Chromium
// printToPDF so LibreOffice is optional.
function convertDocxToPdf(tempDocxPath, outputFile) {
  return new Promise((resolve) => {
    const soffice =
      process.platform === 'win32'
        ? 'C:\\Program Files\\LibreOffice\\program\\soffice.exe'
        : 'soffice';
    const outputDir = path.dirname(outputFile);
    execFile(
      soffice,
      ['--headless', '--convert-to', 'pdf', '--outdir', outputDir, tempDocxPath],
      async (error, _stdout, stderr) => {
        const generatedPdfPath = tempDocxPath.replace(/\.docx$/, '.pdf');
        if (!error && fs.existsSync(generatedPdfPath)) {
          try {
            if (generatedPdfPath !== outputFile) fs.renameSync(generatedPdfPath, outputFile);
            resolve({ success: true, method: 'libreoffice' });
          } catch (renameError) {
            resolve({ success: false, error: `Failed to save PDF: ${renameError.message}` });
          }
          return;
        }
        // LibreOffice failed or is absent — fall back to native rendering.
        try {
          const htmlResult = await OfficePreview.officeToHtml(tempDocxPath);
          if (!htmlResult || htmlResult.success !== true) {
            throw new Error(
              (htmlResult && htmlResult.error) || 'Could not convert the DOCX to HTML.'
            );
          }
          const pdfData = await printHtmlToPdfBuffer(htmlResult.html);
          fs.writeFileSync(outputFile, pdfData);
          resolve({ success: true, method: 'office-preview' });
        } catch (fallbackError) {
          resolve({
            success: false,
            error: fallbackError.message || 'PDF conversion failed',
            libreOfficeError: (error && error.message) || (stderr || '').trim(),
          });
        }
      }
    );
  });
}

// Export to PDF using Electron (no pandoc required)
function exportToPDFElectron(outputFile) {
  try {
    const marked = require('marked');
    const markdownContent = fs.readFileSync(currentFile, 'utf8');
    const htmlContent = marked.parse(markdownContent);
    const meta = extractDocumentMeta(currentFile);
    const fullHtml = HtmlExportTemplate.buildHtmlDocument({
      title: meta.title,
      bodyHtml: htmlContent,
      monospaceCss: buildMonospaceExportCss(),
      date: new Date(),
    });

    // Create a hidden window to render and export PDF
    const pdfWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    hardenWindowNavigation(pdfWindow);
    const footerDate = HtmlExportTemplate.formatIstDate(new Date());
    const footerStyle =
      'font-family:Inter,Arial,sans-serif;font-size:8px;color:#57534e;width:100%;padding:0 16mm;';
    const footerTemplate =
      `<div style="${footerStyle}">` +
      `ConcreteInfo · <span>${footerDate} (IST)</span> · ` +
      `Page <span class="pageNumber"></span> of <span class="totalPages"></span>` +
      `</div>`;
    pdfWindow
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(fullHtml)}`)
      .then(() => {
        return pdfWindow.webContents.printToPDF({
          displayHeaderFooter: true,
          headerTemplate: '<div></div>',
          footerTemplate,
          margins: { top: 0.6, bottom: 0.7, left: 0.6, right: 0.6 },
          pageSize: 'A4',
          printBackground: true,
          printSelectionOnly: false,
          landscape: false,
        });
      })
      .then((pdfData) => {
        fs.writeFileSync(outputFile, pdfData);
        pdfWindow.close();
        showExportSuccess(outputFile);
      })
      .catch((error) => {
        pdfWindow.close();
        console.error('Electron PDF export error:', error);
        dialog.showErrorBox(
          'PDF Export Error',
          sanitizeErrorMessage(
            `Failed to export PDF using built-in engine: ${error.message}\n\n` +
              `For better PDF export, please install Pandoc with LaTeX support.`
          )
        );
      });
  } catch (error) {
    console.error('PDF export setup error:', error);
    dialog.showErrorBox(
      'PDF Export Error',
      sanitizeErrorMessage(`Failed to setup PDF export: ${error.message}`)
    );
  }
}
function exportSpreadsheet(format) {
  if (!currentFile) {
    dialog.showErrorBox('Error', 'Please save the file first');
    return;
  }

  // Request content from renderer
  mainWindow.webContents.send('get-content-for-spreadsheet', format);
}
function importDocument() {
  const files = dialog.showOpenDialogSync(mainWindow, {
    properties: ['openFile'],
    filters: [
      {
        name: 'Documents',
        extensions: ['docx', 'odt', 'rtf', 'html', 'htm', 'tex', 'epub', 'pdf', 'txt'],
      },
      {
        name: 'Presentations',
        extensions: ['pptx', 'odp'],
      },
      {
        name: 'Markup Languages',
        extensions: ['rst', 'textile', 'mediawiki', 'org', 'asciidoc', 'twiki', 'opml'],
      },
      {
        name: 'E-book Formats',
        extensions: ['epub', 'fb2'],
      },
      {
        name: 'LaTeX Formats',
        extensions: ['tex', 'latex', 'ltx'],
      },
      {
        name: 'Web Formats',
        extensions: ['html', 'htm', 'xhtml'],
      },
      {
        name: 'Wiki Formats',
        extensions: ['mediawiki', 'dokuwiki', 'tikiwiki', 'twiki'],
      },
      {
        name: 'CSV/TSV',
        extensions: ['csv', 'tsv'],
      },
      {
        name: 'Developer Formats',
        extensions: ['json', 'yaml', 'yml', 'xml', 'toml'],
      },
      {
        name: 'All Files',
        extensions: ['*'],
      },
    ],
  });
  if (files && files[0]) {
    const inputFile = files[0];
    const stats = fs.statSync(inputFile);
    if (stats.size > MAX_FILE_SIZE) {
      dialog.showErrorBox('File Too Large', `File exceeds the ${MAX_FILE_SIZE_MB}MB size limit.`);
      return;
    }
    const ext = path.extname(inputFile).toLowerCase().slice(1);
    const outputFile = inputFile.replace(/\.[^/.]+$/, '.md');

    // Determine format-specific conversion options
    let additionalOptions = [];

    // For PDFs, extract text properly
    if (ext === 'pdf') {
      additionalOptions = ['--pdf-engine=xelatex'];
    }

    // For CSV/TSV, convert as tables
    if (ext === 'csv' || ext === 'tsv') {
      additionalOptions = ['--from=csv', '-t', 'markdown'];
    }

    // For JSON, handle structure
    if (ext === 'json') {
      additionalOptions = ['--from=json', '-t', 'markdown'];
    }

    // For YAML, XML, TOML - wrap content in code blocks directly
    if (['yaml', 'yml', 'xml', 'toml'].includes(ext)) {
      const rawContent = fs.readFileSync(inputFile, 'utf-8');
      const mdOutputFile = inputFile.replace(/\.[^/.]+$/, '.md');
      const now = new Date();
      const mdContent = MarkdownBrand.applyMarkdownBrand(convertDataToMarkdown(rawContent, ext), {
        title: path.basename(inputFile, path.extname(inputFile)),
        docType: 'Converted Document',
        date: now,
        appliesTo: path.basename(inputFile),
        purpose: `Converted from ${ext.toUpperCase()} to Markdown on ${MarkdownBrand.formatIstDate(now)} (IST).`,
      });
      fs.writeFileSync(mdOutputFile, mdContent, 'utf-8');
      currentFile = mdOutputFile;
      mainWindow.webContents.send('file-opened', {
        path: mdOutputFile,
        content: mdContent,
      });
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: 'Import Complete',
        message: `Document imported successfully as ${path.basename(mdOutputFile)}\n\nOriginal format: ${ext.toUpperCase()}\nConverted to: Markdown`,
        buttons: ['OK'],
      });
      return;
    }

    // Convert to markdown using pandoc with an argument array (input and
    // output paths are passed as single literal argv elements)
    const pandocArgs = [inputFile, '-t', 'markdown', ...additionalOptions, '-o', outputFile];
    runPandocArgs(pandocArgs, (error, _stdout, _stderr) => {
      if (error) {
        dialog.showErrorBox(
          'Import Error',
          sanitizeErrorMessage(
            `Failed to import: ${error.message}\n\nMake sure Pandoc is installed.\n\nSupported formats: DOCX, ODT, RTF, HTML, LaTeX, EPUB, PDF, PPTX, ODP, RST, Textile, MediaWiki, Org-mode, AsciiDoc, CSV, and more.`
          )
        );
      } else {
        // Open the converted markdown file, branded with the ConcreteInfo
        // front-block and code-fence language tagging.
        let content = fs.readFileSync(outputFile, 'utf-8');
        try {
          const baseName = path.basename(inputFile, path.extname(inputFile));
          const now = new Date();
          content = MarkdownBrand.applyMarkdownBrand(content, {
            title: baseName,
            docType: 'Converted Document',
            date: now,
            appliesTo: path.basename(inputFile),
            purpose: `Converted from ${ext.toUpperCase()} to Markdown on ${MarkdownBrand.formatIstDate(now)} (IST).`,
          });
          fs.writeFileSync(outputFile, content, 'utf-8');
        } catch (brandError) {
          if (typeof console !== 'undefined')
            console.warn('[import] markdown brand failed:', brandError.message);
        }
        currentFile = outputFile;
        mainWindow.webContents.send('file-opened', {
          path: outputFile,
          content,
        });
        dialog.showMessageBox(mainWindow, {
          type: 'info',
          title: 'Import Complete',
          message: `Document imported successfully as ${path.basename(outputFile)}\n\nOriginal format: ${ext.toUpperCase()}\nConverted to: Markdown`,
          buttons: ['OK'],
        });
      }
    });
  }
}

// ============================================
// MarkItDown import (Microsoft markitdown, any file → Markdown)
// ============================================
const MarkItDown = require('./main/MarkItDown');

// Probed once on first use; {command, argsPrefix, version} or null
let markItDownResolved = undefined; // undefined = not probed yet

/** Resolve (and cache) the markitdown command via the bridge module. */
async function getMarkItDown() {
  if (markItDownResolved === undefined) {
    markItDownResolved = await MarkItDown.resolveMarkItDown(require('child_process').execFile);
  }
  return markItDownResolved;
}

/** IPC: availability probe for renderer hints (no version spam, cached). */
ipcMain.handle('markitdown:available', async () => {
  const resolved = await getMarkItDown();
  return {
    available: Boolean(resolved),
    version: resolved?.version || null,
    // How the tool was found, e.g. "markitdown" or "python3 -m markitdown"
    via: resolved ? [resolved.command, ...resolved.argsPrefix].join(' ') : null,
  };
});

/** IPC: convert one file to markdown (renderer-driven flows). */
ipcMain.handle('markitdown:convert', async (_event, { path: inputPath } = {}) => {
  const validation = validatePath(inputPath);
  if (!validation.valid) throw new Error('Invalid file path');
  const stats = fs.statSync(validation.resolved);
  if (stats.size > MAX_FILE_SIZE) {
    throw new Error(`File exceeds the ${MAX_FILE_SIZE_MB}MB size limit.`);
  }
  const resolved = await getMarkItDown();
  return MarkItDown.convertToMarkdown(validation.resolved, { resolved });
});

/**
 * Menu flow: pick any file, convert with markitdown, write <name>.md next to
 * the source (mirroring importDocument's UX), and open it in a new tab.
 * Existing outputs are never overwritten — a numeric suffix is appended.
 */
async function importWithMarkItDown() {
  const files = dialog.showOpenDialogSync(mainWindow, {
    properties: ['openFile'],
    title: 'Import with MarkItDown (any format)',
  });
  if (!files || !files[0]) return;
  const inputFile = files[0];

  try {
    const stats = fs.statSync(inputFile);
    if (stats.size > MAX_FILE_SIZE) {
      dialog.showErrorBox('File Too Large', `File exceeds the ${MAX_FILE_SIZE_MB}MB size limit.`);
      return;
    }

    const resolved = await getMarkItDown();
    const { content } = await MarkItDown.convertToMarkdown(inputFile, { resolved });

    // <name>.md, then <name>-1.md, <name>-2.md, … when it already exists
    const base = inputFile.replace(/\.[^/.]+$/, '');
    let outputFile = `${base}.md`;
    for (let i = 1; fs.existsSync(outputFile); i++) outputFile = `${base}-${i}.md`;
    fs.writeFileSync(outputFile, content, 'utf-8');

    currentFile = outputFile;
    mainWindow.webContents.send('file-opened', { path: outputFile, content });
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Import Complete',
      message: `Imported as ${path.basename(outputFile)} via MarkItDown\n\nOriginal: ${path.basename(inputFile)}`,
      buttons: ['OK'],
    });
  } catch (error) {
    dialog.showErrorBox(
      'MarkItDown Import',
      sanitizeErrorMessage(
        (error.code === 'not_installed' ? error.message : `Import failed: ${error.message}`) +
          '\n\nMarkItDown is an optional Python tool from Microsoft (MIT):\n' +
          '  pip install "markitdown[all]"'
      )
    );
  }
}

function resolvedAppTheme() {
  const preference = store.get('appTheme', 'system');
  if (preference === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return preference === 'dark' ? 'dark' : 'light';
}

function syncEditorThemeToAppearance() {
  const resolved = resolvedAppTheme();
  const current = store.get('theme', 'atomonelight');
  const meta = ThemeRegistry.get(current);
  if (resolved === 'dark' && meta && !meta.isDark) {
    store.set('appThemePreviousEditorTheme', current);
    store.set('theme', 'onedark');
  } else if (resolved === 'light') {
    const previous = store.get('appThemePreviousEditorTheme', null);
    if (previous && ThemeRegistry.get(previous) && store.get('theme', '') === 'onedark') {
      store.set('theme', previous);
    }
    store.set('appThemePreviousEditorTheme', null);
  }
}

function setAppTheme(preference) {
  store.set('appTheme', preference);
  syncEditorThemeToAppearance();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('theme-changed', store.get('theme', 'atomonelight'));
    mainWindow.webContents.send('app-theme-changed', {
      preference,
      resolved: resolvedAppTheme(),
    });
  }
}

ipcMain.on('get-app-theme', (event) => {
  event.reply('app-theme-changed', {
    preference: store.get('appTheme', 'system'),
    resolved: resolvedAppTheme(),
  });
});

nativeTheme.on('updated', () => {
  if (store.get('appTheme', 'system') !== 'system') return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app-theme-changed', {
      preference: 'system',
      resolved: resolvedAppTheme(),
    });
  }
});

function setTheme(theme) {
  // Stored id may not exist anymore (e.g. after downgrade or if a theme id
  // was renamed). Fall back to the default so the UI never goes blank.
  const safeId = ThemeRegistry.get(theme) ? theme : 'atomonelight';
  if (safeId !== theme) {
    console.warn(`[theme] unknown theme id "${theme}", falling back to ${safeId}`);
  }
  store.set('theme', safeId);
  mainWindow.webContents.send('theme-changed', safeId);
}

// IPC handlers
ipcMain.on('save-file', (event, { path, content }) => {
  if (!isMainWindowSender(event)) return;
  const validation = resolveWritablePath(path);
  if (!validation.valid) {
    console.warn('[SECURITY] Refused save-file to inaccessible path:', validation.error);
    return;
  }
  const targetPath = validation.resolved;
  const text = typeof content === 'string' ? content : String(content ?? '');
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_SIZE) {
    console.warn('[SECURITY] Refused save-file: content exceeds size limit');
    return;
  }
  // Version history: snapshot the on-disk content before it is replaced so
  // the user can roll back from the History panel. First save of a new file
  // (or unchanged content) skips the snapshot to keep noise out of the list.
  try {
    if (fs.existsSync(targetPath)) {
      const previous = fs.readFileSync(targetPath, 'utf-8');
      if (previous !== text) {
        VersionHistory.saveVersion({
          docPath: targetPath,
          content: previous,
          label: 'before save',
          io: versionHistoryIo(),
        });
      }
    }
  } catch (historyError) {
    console.error('Version history snapshot failed:', historyError);
  }
  fs.writeFileSync(targetPath, text, 'utf-8');
  currentFile = targetPath;
});
ipcMain.on('save-current-file', (event, payload) => {
  if (!isMainWindowSender(event)) return;
  const content = typeof payload === 'string' ? payload : payload?.content;
  const targetFile = typeof payload === 'string' ? currentFile : payload?.filePath || currentFile;
  if (targetFile) {
    const validation = resolveWritablePath(targetFile);
    if (!validation.valid) {
      console.warn('[SECURITY] Refused save-current-file to inaccessible path:', validation.error);
      return;
    }
    const text = typeof content === 'string' ? content : String(content ?? '');
    if (Buffer.byteLength(text, 'utf8') > MAX_FILE_SIZE) {
      console.warn('[SECURITY] Refused save-current-file: content exceeds size limit');
      return;
    }
    fs.writeFileSync(validation.resolved, text, 'utf-8');
    currentFile = validation.resolved;
  } else {
    saveAsFile();
  }
});
ipcMain.on('get-theme', (event) => {
  const theme = store.get('theme', 'atomonelight');
  event.reply('theme-changed', theme);
});

// Handle tab file tracking for exports
ipcMain.on('set-current-file', (event, filePath) => {
  if (!isMainWindowSender(event)) return;
  if (typeof filePath !== 'string' || filePath.length === 0) {
    currentFile = null;
    return;
  }
  const validation = resolveWritablePath(filePath);
  currentFile = validation.valid ? validation.resolved : null;
});

// ============================================
// Version History (local rollback without Git)
// ============================================
const VersionHistory = require('./main/VersionHistory');
const AutosaveBuffer = require('./main/AutosaveBuffer');
const DailyNotes = require('./main/DailyNotes');
const DailyNotesTemplates = require('./main/DailyNotesTemplates');
const WorkspaceSearch = require('./main/WorkspaceSearch');
const DocQA = require('./main/DocQA');
const RagIndex = require('./main/RagIndex');
const ContextBuilder = require('./ai-assist/context-builder');
const AsciiArt = require('./main/AsciiArt');
const UrlTitle = require('./main/UrlTitle');

/** IO bundle for VersionHistory bound to <userData>/versions. */
function versionHistoryIo() {
  return {
    rootDir: path.join(app.getPath('userData'), 'versions'),
    fs,
    pathUtil: path,
  };
}

ipcMain.handle('version-history:list', (_event, docPath) => {
  if (typeof docPath !== 'string' || !docPath) return [];
  // Never leak other documents' history via a guessed path
  const validation = validatePath(docPath);
  if (!validation.valid) return [];
  return VersionHistory.listVersions({ docPath, io: versionHistoryIo() });
});

ipcMain.handle('version-history:read', (_event, { docPath, id } = {}) => {
  const validation = typeof docPath === 'string' ? validatePath(docPath) : { valid: false };
  if (!validation.valid) throw new Error('Invalid document path');
  return VersionHistory.readVersion({ docPath, id, io: versionHistoryIo() });
});

ipcMain.handle('version-history:save', (_event, { docPath, content, label } = {}) => {
  const validation = typeof docPath === 'string' ? validatePath(docPath) : { valid: false };
  if (!validation.valid) throw new Error('Invalid document path');
  return VersionHistory.saveVersion({
    docPath,
    content,
    label: typeof label === 'string' ? label : 'manual',
    io: versionHistoryIo(),
  });
});

ipcMain.handle('version-history:delete', (_event, { docPath, id } = {}) => {
  const validation = typeof docPath === 'string' ? validatePath(docPath) : { valid: false };
  if (!validation.valid) return false;
  return VersionHistory.deleteVersion({ docPath, id, io: versionHistoryIo() });
});

ipcMain.handle('version-history:prune', (event, { docPath, keep } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const validation = typeof docPath === 'string' ? validatePath(docPath) : { valid: false };
  if (!validation.valid) throw new Error('Invalid document path');
  return VersionHistory.pruneVersions({
    docPath,
    keep: Number.isInteger(keep) ? keep : VersionHistory.DEFAULT_MAX_KEEP,
    io: versionHistoryIo(),
  });
});

ipcMain.handle('version-history:usage', (event, { docPath } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const validation = typeof docPath === 'string' ? validatePath(docPath) : { valid: false };
  if (!validation.valid) return { count: 0, totalBytes: 0, versions: [] };
  return VersionHistory.storageUsage({ docPath, io: versionHistoryIo() });
});

ipcMain.handle('version-history:export', (event, { docPath, id } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const validation = typeof docPath === 'string' ? validatePath(docPath) : { valid: false };
  if (!validation.valid) throw new Error('Invalid document path');
  return VersionHistory.exportVersion({ docPath, id, io: versionHistoryIo() });
});

// ================================
// Autosave + crash-recovery buffer
// ================================
// The renderer periodically writes the current in-memory buffer here so an
// unexpected quit (crash, force-kill, power loss) doesn't lose unsaved work.
// On startup the renderer asks for the pending list and offers recovery; a
// successful explicit save clears the entry because the buffer is now on
// disk at its real path.
function autosaveIo() {
  return {
    rootDir: path.join(app.getPath('userData'), 'autosave'),
    fs,
    pathUtil: path,
  };
}

ipcMain.handle('autosave:write', (_event, { docPath, content } = {}) => {
  if (typeof docPath !== 'string' || !docPath) {
    throw new Error('Invalid docPath for autosave');
  }
  // Untitled tabs use synthetic keys like 'untitled-tab-<id>'; real paths go
  // through the same validator VersionHistory uses so a renderer compromise
  // can't escape the userData root.
  const isSynthetic = docPath.startsWith('untitled-tab-');
  if (!isSynthetic) {
    const validation = validatePath(docPath);
    if (!validation.valid) throw new Error('Invalid document path for autosave');
  }
  return AutosaveBuffer.writeRecovery({
    docPath,
    content,
    appVersion: app.getVersion(),
    io: autosaveIo(),
  });
});

ipcMain.handle('autosave:read', (_event, { docPath } = {}) => {
  if (typeof docPath !== 'string' || !docPath) return null;
  const isSynthetic = docPath.startsWith('untitled-tab-');
  if (!isSynthetic) {
    const validation = validatePath(docPath);
    if (!validation.valid) return null;
  }
  try {
    return AutosaveBuffer.readRecovery({ docPath, io: autosaveIo() });
  } catch (err) {
    // Corrupt meta.json — surface the error so the renderer can warn, instead
    // of swallowing it.
    return { error: err.message };
  }
});

ipcMain.handle('autosave:clear', (_event, { docPath } = {}) => {
  if (typeof docPath !== 'string' || !docPath) return false;
  return AutosaveBuffer.clearRecovery({ docPath, io: autosaveIo() });
});

ipcMain.handle('autosave:list', () => {
  return AutosaveBuffer.listRecoveries({ io: autosaveIo() });
});

// Handle actual printing when renderer is ready
ipcMain.on('do-print', (event, { withStyles }) => {
  if (mainWindow) {
    // Renderer has already hidden UI, waited 300ms, and prepared the page
    // Print immediately - DOM is fully rendered
    mainWindow.webContents.print({
      silent: false,
      printBackground: withStyles,
      color: true,
      margin: {
        marginType: 'default',
      },
    });
  }
});

// Handle printing with custom options from print preview dialog
ipcMain.on('do-print-with-options', (event, options) => {
  if (!mainWindow) return;
  const marginsMap = {
    default: {
      marginType: 'default',
    },
    narrow: {
      top: 0.4,
      bottom: 0.4,
      left: 0.4,
      right: 0.4,
    },
    wide: {
      top: 1.0,
      bottom: 1.0,
      left: 1.0,
      right: 1.0,
    },
    none: {
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
    },
  };
  const printOptions = {
    silent: false,
    printBackground: options.background,
    landscape: options.orientation === 'landscape',
    scaleFactor: options.scale / 100,
    pageSize: options.paperSize,
  };
  if (options.margins && options.margins !== 'default') {
    printOptions.margins = marginsMap[options.margins];
  }
  mainWindow.webContents.print(printOptions);
});

// Handle renderer ready for file association
ipcMain.on('renderer-ready', (_event) => {
  rendererReady = true;
  if (app.pendingFile) {
    openFileFromPath(app.pendingFile);
    app.pendingFile = null;
  }
  if (app.pendingPdf) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('open-pdf-file', app.pendingPdf);
    }
    app.pendingPdf = null;
  }
});

// Handle export with options
ipcMain.on('export-with-options', (event, { format, options }) => {
  if (!conversionLimiter()) {
    mainWindow.webContents.send('conversion-status', 'Please wait before converting again...');
    return;
  }
  performExportWithOptions(format, options);
});

// Handle batch conversion
ipcMain.on(
  'batch-convert',
  (event, { inputFolder, outputFolder, format, options, includeSubfolders }) => {
    if (!conversionLimiter()) {
      mainWindow.webContents.send('conversion-status', 'Please wait before converting again...');
      return;
    }
    performBatchConversion(inputFolder, outputFolder, format, options, includeSubfolders);
  }
);

// Handle folder selection for batch conversion
ipcMain.on('select-folder', (event, type) => {
  const folder = dialog.showOpenDialogSync(mainWindow, {
    properties: ['openDirectory'],
  });
  if (folder && folder[0]) {
    event.reply('folder-selected', {
      type,
      path: folder[0],
    });
  }
});
ipcMain.on('export-spreadsheet', async (event, { content, format }) => {
  const outputFile = dialog.showSaveDialogSync(mainWindow, {
    defaultPath: currentFile.replace(/\.[^/.]+$/, `.${format}`),
    filters: [
      {
        name: format.toUpperCase(),
        extensions: [format],
      },
    ],
  });
  if (outputFile) {
    try {
      // Parse markdown content to extract tables
      const tables = extractTablesFromMarkdown(content);
      if (tables.length === 0) {
        dialog.showErrorBox('Export Error', 'No tables found in the markdown content');
        return;
      }
      if (format === 'csv') {
        // Convert tables to CSV format
        let csvContent = '';
        tables.forEach((table, index) => {
          if (index > 0) csvContent += '\n\n'; // Separate multiple tables
          if (tables.length > 1) csvContent += `"Table ${index + 1}"\n`;
          table.forEach((row) => {
            const csvRow = row
              .map((cell) => {
                // Escape quotes and wrap in quotes if necessary
                const cleanCell = cell.replace(/"/g, '""');
                return cleanCell.includes(',') ||
                  cleanCell.includes('"') ||
                  cleanCell.includes('\n')
                  ? `"${cleanCell}"`
                  : cleanCell;
              })
              .join(',');
            csvContent += csvRow + '\n';
          });
        });
        fs.writeFileSync(outputFile, csvContent, 'utf-8');
      } else if (format === 'xlsx') {
        // Native branded Excel workbook: README sheet + one sheet per table
        const { buildXlsx } = require('./main/XlsxExporter');
        const sourceName = currentFile ? path.basename(currentFile) : 'untitled.md';
        const filename = path.basename(sourceName, path.extname(sourceName)) || 'untitled';
        const buffer = await buildXlsx(tables, {
          title: `${filename} — Tables`,
          sourceName,
          generatedAt: new Date(),
        });
        fs.writeFileSync(outputFile, buffer);
      }
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: 'Export Complete',
        message: `${format.toUpperCase()} exported successfully to ${outputFile}`,
        buttons: ['OK'],
      });
    } catch (error) {
      dialog.showErrorBox(
        'Export Error',
        sanitizeErrorMessage(`Failed to export: ${error.message}`)
      );
    }
  }
});

// Helper function to extract tables from markdown
function extractTablesFromMarkdown(markdown) {
  const tables = [];
  const lines = markdown.split('\n');
  let currentTable = [];
  let inTable = false;
  for (const line of lines) {
    if (line.includes('|')) {
      if (!inTable) {
        inTable = true;
        currentTable = [];
      }

      // Skip separator lines (|---|---|)
      if (!line.match(/^\s*\|?\s*:?-+:?\s*\|/)) {
        const cells = line
          .split('|')
          .map((cell) => cell.trim())
          .filter((cell) => cell !== '');
        if (cells.length > 0) {
          currentTable.push(cells);
        }
      }
    } else if (inTable && line.trim() === '') {
      // End of table
      if (currentTable.length > 0) {
        tables.push(currentTable);
      }
      currentTable = [];
      inTable = false;
    }
  }

  // Add last table if exists
  if (currentTable.length > 0) {
    tables.push(currentTable);
  }
  return tables;
}
/**
 * Convert one Markdown file for batch conversion or a persistent batch job.
 * Returns { success, outputPath, error? } and never throws for conversion
 * failures (callers decide whether to surface or retry).
 */
async function convertBatchFile({
  inputFile,
  inputFolder,
  outputFolder,
  format,
  options = {},
  signal = null,
}) {
  if (signal && (signal.cancelled || signal.aborted)) {
    return { success: false, error: 'Cancelled', outputPath: '' };
  }
  const relativePath = path.relative(inputFolder, inputFile);
  let outputExtension = format;
  if (format === 'docx-enhanced') outputExtension = 'docx';
  if (format === 'pdf-enhanced') outputExtension = 'pdf';
  const outputFile = path.join(
    outputFolder,
    relativePath.replace(/\.(md|markdown)$/i, `.${outputExtension}`)
  );
  const outputDir = path.dirname(outputFile);
  try {
    if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });
  } catch (error) {
    return {
      success: false,
      error: `Could not create output directory: ${error.message}`,
      outputPath: outputFile,
    };
  }
  const safeOptions = options && typeof options === 'object' ? options : {};

  // DOCX Enhanced with WordTemplateExporter
  if (format === 'docx-enhanced') {
    try {
      const content = fs.readFileSync(inputFile, 'utf-8');
      const exporter = new WordTemplateExporter(
        wordTemplatePath,
        templateStartPage,
        null,
        readSettingsJsonCached()
      );
      await exporter.convert(content, outputFile);
      return { success: true, outputPath: outputFile };
    } catch (error) {
      return {
        success: false,
        error: error.message || 'DOCX export failed',
        outputPath: outputFile,
      };
    }
  }

  // PDF Enhanced via Word template → PDF (LibreOffice optional fallback)
  if (format === 'pdf-enhanced') {
    const tempDocxPath = outputFile.replace(/\.pdf$/, '_temp.docx');
    try {
      const content = fs.readFileSync(inputFile, 'utf-8');
      const exporter = new WordTemplateExporter(
        wordTemplatePath,
        templateStartPage,
        null,
        readSettingsJsonCached()
      );
      await exporter.convert(content, tempDocxPath);
      const converted = await convertDocxToPdf(tempDocxPath, outputFile);
      try {
        if (fs.existsSync(tempDocxPath)) fs.unlinkSync(tempDocxPath);
      } catch (cleanupError) {
        console.error('Failed to delete temp file:', cleanupError);
      }
      if (!converted.success) {
        return {
          success: false,
          error: converted.error || 'PDF conversion failed',
          outputPath: outputFile,
        };
      }
      return { success: true, outputPath: outputFile };
    } catch (error) {
      try {
        if (fs.existsSync(tempDocxPath)) fs.unlinkSync(tempDocxPath);
      } catch {
        /* ignore */
      }
      return {
        success: false,
        error: error.message || 'PDF export failed',
        outputPath: outputFile,
      };
    }
  }

  // Pandoc-backed formats
  let pandocInputFile = inputFile;
  let batchTempInputDir = null;
  let batchTempInputFile = null;
  try {
    if (format === 'docx') {
      const content = fs.readFileSync(inputFile, 'utf-8');
      const cleanedContent = WordTemplateExporter.preprocessMarkdownForWordExport(content);
      batchTempInputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc_batch_export_'));
      batchTempInputFile = path.join(batchTempInputDir, path.basename(inputFile));
      fs.writeFileSync(batchTempInputFile, cleanedContent, 'utf-8');
      pandocInputFile = batchTempInputFile;
    }

    const pandocArgs = PandocArgs.buildPandocArgs({
      inputFile: pandocInputFile,
      outputFile,
      format,
      options: safeOptions,
    });

    if (format === 'pdf') {
      PandocArgs.appendPdfEngineOptions(pandocArgs, {
        pdfEngine: safeOptions.pdfEngine,
        geometry: safeOptions.geometry,
      });
      const monoHeader = buildMonospaceHeaderFile();
      pandocArgs.push(`--include-in-header=${monoHeader}`);
      pandocArgs.push('--highlight-style=tango');

      if (headerFooterSettings.enabled) {
        const filename = path.basename(inputFile, path.extname(inputFile));
        const metadata = { filename, title: filename, author: '' };
        const headerLeft = processDynamicFields(headerFooterSettings.header.left, metadata);
        const headerCenter = processDynamicFields(headerFooterSettings.header.center, metadata);
        const headerRight = processDynamicFields(headerFooterSettings.header.right, metadata);
        const footerLeft = processDynamicFields(headerFooterSettings.footer.left, metadata);
        const footerCenter = processDynamicFields(headerFooterSettings.footer.center, metadata);
        const footerRight = processDynamicFields(headerFooterSettings.footer.right, metadata);
        const latexHeader = `
\\usepackage{fancyhdr}
\\pagestyle{fancy}
\\fancyhf{}
\\lhead{${headerLeft.replace(/\\/g, '\\\\')}}
\\chead{${headerCenter.replace(/\\/g, '\\\\')}}
\\rhead{${headerRight.replace(/\\/g, '\\\\')}}
\\lfoot{${footerLeft.replace(/\\/g, '\\\\')}}
\\cfoot{${footerCenter
          .replace(/[$]PAGE[$]/g, '\\\\thepage')
          .replace(/[$]TOTAL[$]/g, '\\\\pageref{LastPage}')
          .replace(/\\/g, '\\\\')}}
\\rfoot{${footerRight.replace(/\\/g, '\\\\')}}
\\renewcommand{\\headrulewidth}{0.4pt}
\\renewcommand{\\footrulewidth}{0.4pt}
`;
        const headerFile = path.join(os.tmpdir(), `header_batch_${Date.now()}.tex`);
        fs.writeFileSync(headerFile, latexHeader, 'utf-8');
        pandocArgs.push(`--include-in-header=${headerFile}`);
        pandocArgs.push('--variable', 'header-includes=\\\\usepackage{lastpage}');
      }
    }

    if (format === 'pptx' && headerFooterSettings.enabled && headerFooterSettings.footer.center) {
      const filename = path.basename(inputFile, path.extname(inputFile));
      const footerText = processDynamicFields(headerFooterSettings.footer.center, {
        filename,
        title: filename,
        author: '',
      });
      PandocArgs.appendFooterVariable(pandocArgs, footerText);
    }

    const pandocError = await new Promise((resolve) => {
      runPandocArgs(pandocArgs, (error, _stdout, stderr) => {
        resolve(error ? { error, stderr } : null);
      });
    });

    if (pandocError) {
      const message = pandocError.stderr || pandocError.error.message || 'Pandoc failed';
      console.error(
        `Batch: Failed to convert ${path.basename(inputFile)}:`,
        pandocError.error.message,
        pandocError.stderr
      );
      return { success: false, error: message, outputPath: outputFile };
    }

    if (format === 'docx' && headerFooterSettings.enabled) {
      try {
        const filename = path.basename(inputFile, path.extname(inputFile));
        await addHeaderFooterToDocx(outputFile, {
          filename,
          title: filename,
          author: '',
        });
      } catch (hfError) {
        console.error('Batch: Error adding headers/footers to DOCX:', hfError);
      }
    }
    const batchThemeId = (safeOptions && safeOptions.theme) || 'default';
    if (format === 'docx') {
      if (isBrandTheme(batchThemeId)) {
        await applyDocxBrandToOutput(outputFile, inputFile, {
          includeHeaderFooter: !headerFooterSettings.enabled,
        });
      } else {
        try {
          const ExportThemes = require('./main/ExportThemes');
          ExportThemes.applyDocxTheme(outputFile, batchThemeId);
        } catch (themeErr) {
          if (typeof console !== 'undefined')
            console.warn('[batch docx] theme apply failed:', themeErr.message);
        }
      }
      await embedActiveMonospaceInDocx(outputFile);
    }
    if (format === 'pptx') {
      let customFooter;
      if (headerFooterSettings.enabled && headerFooterSettings.footer.center) {
        const filename = path.basename(inputFile, path.extname(inputFile));
        customFooter = processDynamicFields(headerFooterSettings.footer.center, {
          filename,
          title: filename,
          author: '',
        });
      }
      await applyPptxBrandToOutput(outputFile, inputFile, customFooter);
    }
    return { success: true, outputPath: outputFile };
  } catch (error) {
    return { success: false, error: error.message || 'Conversion failed', outputPath: outputFile };
  } finally {
    if (batchTempInputFile) {
      try {
        fs.unlinkSync(batchTempInputFile);
      } catch {
        /* ignore */
      }
    }
    if (batchTempInputDir) {
      try {
        fs.rmdirSync(batchTempInputDir);
      } catch {
        /* ignore */
      }
    }
  }
}

async function performBatchConversion(
  inputFolder,
  outputFolder,
  format,
  options,
  includeSubfolders = true
) {
  if (!fs.existsSync(inputFolder)) {
    dialog.showErrorBox('Error', 'Input folder does not exist');
    return;
  }

  if (!fs.existsSync(outputFolder)) {
    try {
      fs.mkdirSync(outputFolder, { recursive: true });
    } catch (error) {
      dialog.showErrorBox(
        'Error',
        sanitizeErrorMessage(`Failed to create output folder: ${error.message}`)
      );
      return;
    }
  }

  const markdownFiles = [];
  function findMarkdownFiles(dir, recurse = true) {
    const files = fs.readdirSync(dir);
    for (const file of files) {
      const fullPath = path.join(dir, file);
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        if (recurse) findMarkdownFiles(fullPath, recurse);
      } else if (file.match(/\.(md|markdown)$/i)) {
        markdownFiles.push(fullPath);
      }
    }
  }
  findMarkdownFiles(inputFolder, includeSubfolders);
  if (markdownFiles.length === 0) {
    dialog.showErrorBox('No Files Found', 'No markdown files found in the selected folder');
    return;
  }

  const needsPandoc = !['docx-enhanced', 'pdf-enhanced'].includes(format);
  if (needsPandoc) {
    const hasPandoc = await checkPandocAvailability();
    if (!hasPandoc) {
      dialog.showErrorBox(
        'Pandoc Not Found',
        'Pandoc is required for batch conversion but was not found.\n\n' +
          'Please install Pandoc from https://pandoc.org/installing.html or run: npm run download-tools'
      );
      return;
    }
  }

  let completedCount = 0;
  const totalCount = markdownFiles.length;

  const processNextFile = async (index) => {
    if (index >= markdownFiles.length) {
      const allSucceeded = completedCount === totalCount;
      const allFailed = completedCount === 0;
      dialog.showMessageBox(mainWindow, {
        type: allFailed ? 'error' : 'info',
        title: allSucceeded ? 'Batch Conversion Complete' : 'Batch Conversion Finished',
        message: allFailed
          ? `No files were converted to ${format.toUpperCase()}.`
          : `Converted ${completedCount} out of ${totalCount} files to ${format.toUpperCase()}.`,
        buttons: ['OK'],
      });
      return;
    }
    const inputFile = markdownFiles[index];
    const result = await convertBatchFile({
      inputFile,
      inputFolder,
      outputFolder,
      format,
      options,
    });
    if (result.success) completedCount++;
    mainWindow.webContents.send('batch-progress', {
      completed: index + 1,
      total: totalCount,
      currentFile: path.basename(inputFile),
      success: result.success,
    });
    processNextFile(index + 1);
  };

  processNextFile(0);
}

// ============================================
// Persistent batch jobs (v5 M4.7)
// ============================================
let _batchJobManager = null;

function collectBatchJobFiles(inputFolder, outputFolder, format, includeSubfolders) {
  const entries = [];
  const outputExtension =
    format === 'docx-enhanced' ? 'docx' : format === 'pdf-enhanced' ? 'pdf' : format;
  const walk = (dir) => {
    if (entries.length >= BatchJobManager.MAX_FILES) return;
    for (const name of fs.readdirSync(dir)) {
      if (entries.length >= BatchJobManager.MAX_FILES) return;
      const fullPath = path.join(dir, name);
      let stat;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (includeSubfolders) walk(fullPath);
      } else if (/\.(md|markdown)$/i.test(name)) {
        const relativePath = path.relative(inputFolder, fullPath);
        entries.push({
          inputPath: fullPath,
          outputPath: path.join(
            outputFolder,
            relativePath.replace(/\.(md|markdown)$/i, `.${outputExtension}`)
          ),
        });
      }
    }
  };
  walk(inputFolder);
  return entries;
}

function getBatchJobManager() {
  if (_batchJobManager) return _batchJobManager;
  _batchJobManager = BatchJobManager.createBatchJobManager({
    store,
    runner: async (job, file, { signal } = {}) => {
      if (signal && (signal.cancelled || signal.aborted)) {
        const error = new Error('Cancelled');
        error.code = 'cancelled';
        throw error;
      }
      const jobOptions = job && job.options && typeof job.options === 'object' ? job.options : {};
      const result = await convertBatchFile({
        inputFile: file.inputPath,
        inputFolder: jobOptions.inputFolder || path.dirname(file.inputPath),
        outputFolder: job.outputDir,
        format: job.operation,
        options: { ...jobOptions, ...(file.options || {}) },
        signal,
      });
      if (signal && (signal.cancelled || signal.aborted)) {
        const error = new Error('Cancelled');
        error.code = 'cancelled';
        throw error;
      }
      if (!result.success) throw new Error(result.error || 'Conversion failed');
      return { success: true, outputPath: result.outputPath };
    },
  });
  return _batchJobManager;
}

ipcMain.handle('batch-jobs:list', async (event) => {
  if (!isMainWindowSender(event)) return [];
  return getBatchJobManager().listJobs();
});

ipcMain.handle('batch-jobs:create', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    const inputFolder = typeof payload.inputFolder === 'string' ? payload.inputFolder.trim() : '';
    const outputFolder =
      typeof payload.outputFolder === 'string' ? payload.outputFolder.trim() : '';
    const format =
      typeof payload.format === 'string' && payload.format.trim()
        ? payload.format.trim()
        : typeof payload.operation === 'string' && payload.operation.trim()
          ? payload.operation.trim()
          : '';
    if (!format) throw new Error('Choose an output format.');
    if (!inputFolder) throw new Error('Choose an input folder.');
    if (!outputFolder) throw new Error('Choose an output folder.');
    const inputValidation = validatePath(inputFolder);
    if (!inputValidation.valid || !isPathAccessible(inputValidation.resolved)) {
      throw new Error(inputValidation.error || 'Invalid input folder.');
    }
    if (!fs.statSync(inputValidation.resolved).isDirectory()) {
      throw new Error('Input path is not a folder.');
    }
    const outputValidation = resolveWritablePath(outputFolder);
    if (!outputValidation.valid)
      throw new Error(outputValidation.error || 'Invalid output folder.');
    const includeSubfolders = payload.includeSubfolders !== false;
    const files = collectBatchJobFiles(
      inputValidation.realPath || inputValidation.resolved,
      outputValidation.resolved,
      format,
      includeSubfolders
    );
    if (files.length === 0) throw new Error('No markdown files found in the selected folder.');
    const options =
      payload.options && typeof payload.options === 'object' && !Array.isArray(payload.options)
        ? { ...payload.options, inputFolder: inputValidation.realPath || inputValidation.resolved }
        : { inputFolder: inputValidation.realPath || inputValidation.resolved };
    const concurrency =
      Number.isInteger(payload.concurrency) && payload.concurrency >= 1 && payload.concurrency <= 4
        ? payload.concurrency
        : 2;
    const job = await getBatchJobManager().createJob({
      recipeId: typeof payload.recipeId === 'string' ? payload.recipeId : '',
      recipeName:
        typeof payload.recipeName === 'string' && payload.recipeName.trim()
          ? payload.recipeName.trim()
          : 'Batch Job',
      operation: format,
      options,
      outputDir: outputValidation.resolved,
      files,
      concurrency,
    });
    return { success: true, job };
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not create job',
    };
  }
});

ipcMain.handle('batch-jobs:start', async (event, { id } = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    const job = await getBatchJobManager().startJob(id);
    return { success: true, job };
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not start job',
    };
  }
});

ipcMain.handle('batch-jobs:cancel', async (event, { id } = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    const job = await getBatchJobManager().cancelJob(id);
    return { success: true, job };
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not cancel job',
    };
  }
});

ipcMain.handle('batch-jobs:retry', async (event, { id } = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    await getBatchJobManager().retryFailed(id);
    const job = await getBatchJobManager().startJob(id);
    return { success: true, job };
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not retry job',
    };
  }
});

ipcMain.handle('batch-jobs:remove', async (event, { id } = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    const removed = await getBatchJobManager().removeJob(id);
    return { success: removed };
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not remove job',
    };
  }
});

ipcMain.handle('batch-jobs:clear', async (event) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    const removed = await getBatchJobManager().clearFinished();
    return { success: true, removed };
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not clear jobs',
    };
  }
});

ipcMain.handle('batch-jobs:pick-folder', async (event, { title } = {}) => {
  if (!isMainWindowSender(event)) return { canceled: true, error: 'Unauthorized sender' };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: typeof title === 'string' && title ? title : 'Choose Folder',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return { canceled: true };
  }
  return { canceled: false, path: result.filePaths[0] };
});

// Handle command line interface for file conversion
function handleCLIConversion(args) {
  const command = args[0];
  const filePath = args[args.length - 1]; // File path is always last argument

  if (!fs.existsSync(filePath)) {
    console.error(`Error: File not found: ${filePath}`);
    app.quit();
    return;
  }

  // Show conversion dialog for --convert command
  if (command === '--convert') {
    showConversionDialog(filePath);
    return;
  }

  // Direct conversion for --convert-to command
  if (command === '--convert-to' && args.length >= 3) {
    const format = args[1];
    performCLIConversion(filePath, format);
    return;
  }
  console.error('Usage: --convert <file> OR --convert-to <format> <file>');
  app.quit();
}

// Show conversion dialog for CLI
function showConversionDialog(filePath) {
  const { dialog } = require('electron');

  // Create a hidden window for dialog operations
  const hiddenWindow = new BrowserWindow({
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  hardenWindowNavigation(hiddenWindow);
  const formats = [
    {
      name: 'PDF',
      value: 'pdf',
    },
    {
      name: 'HTML',
      value: 'html',
    },
    {
      name: 'DOCX',
      value: 'docx',
    },
    {
      name: 'LaTeX',
      value: 'latex',
    },
    {
      name: 'RTF',
      value: 'rtf',
    },
    {
      name: 'ODT',
      value: 'odt',
    },
    {
      name: 'PowerPoint',
      value: 'pptx',
    },
  ];

  // Create format selection dialog using message box
  const formatButtons = formats.map((f) => f.name);
  formatButtons.push('Cancel');
  dialog
    .showMessageBox(hiddenWindow, {
      type: 'question',
      title: 'PanConverter - Choose Format',
      message: `Convert "${path.basename(filePath)}" to:`,
      detail: 'Select the output format for conversion',
      buttons: formatButtons,
      defaultId: 0,
      cancelId: formatButtons.length - 1,
    })
    .then((result) => {
      if (result.response < formats.length) {
        const selectedFormat = formats[result.response].value;
        performCLIConversion(filePath, selectedFormat);
      } else {
        app.quit();
      }
      hiddenWindow.destroy();
    });
}

// Perform CLI conversion
function performCLIConversion(inputPath, format) {
  try {
    const content = fs.readFileSync(inputPath, 'utf-8');
    const outputPath = inputPath.replace(/\.[^/.]+$/, `.${format}`);
    // Convert with an argument array (input/output paths are single argv elements)
    const pandocArgs = buildCLIConversionArgs(content, format, outputPath);
    runPandocArgs(pandocArgs, async (error, stdout, stderr) => {
      if (error) {
        console.error(`Conversion failed: ${error.message}`);
        if (stderr) console.error(`Details: ${stderr}`);
        app.quit();
        return;
      }
      // Apply ConcreteInfo brand templates to the converted output
      if (format === 'docx') {
        await applyDocxBrandToOutput(outputPath, inputPath, { includeHeaderFooter: true });
        await embedActiveMonospaceInDocx(outputPath);
      } else if (format === 'pptx') {
        let customFooter;
        if (headerFooterSettings.enabled && headerFooterSettings.footer.center) {
          const filename = currentFile
            ? path.basename(currentFile, path.extname(currentFile))
            : 'document';
          customFooter = processDynamicFields(headerFooterSettings.footer.center, {
            filename,
            title: filename,
            author: '',
          });
        }
        await applyPptxBrandToOutput(outputPath, inputPath, customFooter);
      } else if (format === 'md' || format === 'markdown') {
        const now = new Date();
        const sourceExt = path.extname(inputPath).slice(1).toUpperCase();
        applyMarkdownBrandToFile(outputPath, {
          title: path.basename(inputPath, path.extname(inputPath)),
          docType: 'Converted Document',
          appliesTo: path.basename(inputPath),
          purpose: `Converted from ${sourceExt} to Markdown on ${MarkdownBrand.formatIstDate(now)} (IST).`,
        });
      }
      // Show Windows notification (using exec for PowerShell is acceptable here - hardcoded command)
      if (process.platform === 'win32') {
        const iconPath = path.join(__dirname, '../assets/icon.png');
        execFile(
          'powershell',
          [
            '-Command',
            `New-BurntToastNotification -Text 'PanConverter', 'File converted to ${format.toUpperCase()}' -AppLogo '${iconPath}'`,
          ],
          () => {}
        );
      }
      app.quit();
    });
  } catch (error) {
    console.error(`Error reading file: ${error.message}`);
    app.quit();
  }
}

// Build pandoc argument array for CLI conversion (temp input file plus
// format-specific flags; every value is a single literal argv element)
function buildCLIConversionArgs(content, format, outputPath) {
  const inputFile = path.join(require('os').tmpdir(), `panconverter_temp_${Date.now()}.md`);
  fs.writeFileSync(inputFile, content, 'utf-8');
  let args = [inputFile, '-o', outputPath];

  // Get metadata for dynamic fields
  const filename = currentFile ? path.basename(currentFile, path.extname(currentFile)) : 'document';
  const metadata = {
    filename: filename,
    title: filename,
    author: '',
  };
  switch (format) {
    case 'pdf':
      args.push('--pdf-engine=xelatex', '-V', 'geometry:margin=1in');

      // Add page size and orientation
      const pageSize = PAGE_SIZES[pageSettings.size];
      if (pageSize) {
        args.push('-V', `geometry:papersize=${pageSize.pandoc}`);
      } else if (pageSettings.customWidth && pageSettings.customHeight) {
        // Custom page size
        args.push('-V', `geometry:paperwidth=${pageSettings.customWidth}`);
        args.push('-V', `geometry:paperheight=${pageSettings.customHeight}`);
      }

      // Add orientation
      if (pageSettings.orientation === 'landscape') {
        args.push('-V', 'geometry:landscape');
      }

      // Embed bundled monospace font so ASCII columns align in the PDF.
      args.push(`--include-in-header=${buildMonospaceHeaderFile()}`);
      args.push('--highlight-style=tango');

      // Add header/footer if enabled
      if (headerFooterSettings.enabled) {
        // Process dynamic fields
        const headerLeft = processDynamicFields(headerFooterSettings.header.left, metadata);
        const headerCenter = processDynamicFields(headerFooterSettings.header.center, metadata);
        const headerRight = processDynamicFields(headerFooterSettings.header.right, metadata);
        const footerLeft = processDynamicFields(headerFooterSettings.footer.left, metadata);
        const footerCenter = processDynamicFields(headerFooterSettings.footer.center, metadata);
        const footerRight = processDynamicFields(headerFooterSettings.footer.right, metadata);

        // Add Pandoc variables for fancyhdr package
        if (headerLeft) args.push('--variable', `header-left=${headerLeft}`);
        if (headerCenter) args.push('--variable', `header-center=${headerCenter}`);
        if (headerRight) args.push('--variable', `header-right=${headerRight}`);
        if (footerLeft) args.push('--variable', `footer-left=${footerLeft}`);
        if (footerCenter) args.push('--variable', `footer-center=${footerCenter}`);
        if (footerRight) args.push('--variable', `footer-right=${footerRight}`);

        // Create custom LaTeX header with fancyhdr
        const latexHeader = `
\\usepackage{fancyhdr}
\\pagestyle{fancy}
\\fancyhf{}
\\lhead{${headerLeft.replace(/\\/g, '\\\\')}}
\\chead{${headerCenter.replace(/\\/g, '\\\\')}}
\\rhead{${headerRight.replace(/\\/g, '\\\\')}}
\\lfoot{${footerLeft.replace(/\\/g, '\\\\')}}
\\cfoot{${footerCenter
          .replace(/[$]PAGE[$]/g, '\\\\thepage')
          .replace(/[$]TOTAL[$]/g, '\\\\pageref{LastPage}')
          .replace(/\\/g, '\\\\')}}
\\rfoot{${footerRight.replace(/\\/g, '\\\\')}}
\\renewcommand{\\headrulewidth}{0.4pt}
\\renewcommand{\\footrulewidth}{0.4pt}
`;
        const headerFile = path.join(require('os').tmpdir(), `header_${Date.now()}.tex`);
        fs.writeFileSync(headerFile, latexHeader, 'utf-8');
        args.push(`--include-in-header=${headerFile}`);

        // Add lastpage package for $TOTAL$ support
        args.push('--variable', 'header-includes=\\\\usepackage{lastpage}');
      }
      break;
    case 'html':
      // Standalone HTML; a bare --css (or --self-contained, removed in Pandoc 3.x)
      // without a value is invalid argv and makes pandoc exit with an error.
      args.push('--standalone');
      break;
    case 'docx':
      // DOCX headers/footers are applied via addHeaderFooterToDocx() post-processing
      // after export; a bare --reference-doc without a value would be invalid argv.
      break;
    case 'odt':
      // ODT headers/footers are handled via reference document
      break;
    case 'latex':
      args.push('--standalone');
      break;
    case 'pptx':
      args.push('--slide-level=2');
      // PowerPoint footer can be added with --variable
      if (headerFooterSettings.enabled && headerFooterSettings.footer.center) {
        const footerText = processDynamicFields(headerFooterSettings.footer.center, metadata);
        PandocArgs.appendFooterVariable(args, footerText);
      }
      break;
    case 'json':
      args = [inputFile, '-t', 'json', '-o', outputPath];
      break;
    case 'yaml':
      args = [inputFile, '-t', 'markdown', '-o', outputPath];
      break;
    case 'xml':
      args = [inputFile, '-t', 'jats', '-o', outputPath];
      break;
    case 'toml':
      // TOML: save raw markdown content with .toml extension
      args = [inputFile, '-t', 'markdown', '-o', outputPath];
      break;
    case 'revealjs':
      args = [inputFile, '-t', 'revealjs', '-s', '-o', outputPath, '--slide-level=2'];
      break;
    case 'beamer':
      args = [inputFile, '-t', 'beamer', '-o', outputPath];
      break;
    case 'confluence':
    case 'jira':
      args = [inputFile, '-t', 'jira', '-o', outputPath];
      break;
  }
  return args;
}
app.whenReady().then(() => {
  // Encrypt any legacy plaintext AI provider keys before anything reads them.
  migrateSecureSettings();
  // Apply persisted UI locale before building menus/windows.
  try {
    I18n.setLocale(store.get('locale', 'en'));
  } catch {
    // default locale remains active
  }
  // Keep the editor theme coherent with the app appearance on startup.
  syncEditorThemeToAppearance();
  // Load saved Word template path and settings
  wordTemplatePath = store.get('wordTemplatePath', null);
  templateStartPage = store.get('templateStartPage', 3);

  // Load header/footer settings
  const savedHFSettings = store.get('headerFooterSettings', null);
  if (savedHFSettings) {
    headerFooterSettings = savedHFSettings;
  }

  // Load page size settings
  const savedPageSettings = store.get('pageSettings', null);
  if (savedPageSettings) {
    pageSettings = savedPageSettings;
  }

  // Check for command line conversion requests
  const args = process.argv.slice(2);
  if (args.length >= 2 && (args[0] === '--convert' || args[0] === '--convert-to')) {
    handleCLIConversion(args);
    return; // Don't create window for CLI operations
  }
  createWindow();

  // Handle file association on app startup
  // In packaged apps, process.argv structure is different:
  // Development: ['electron', 'app.js', 'file.md'] - need slice(2)
  // Packaged: ['PanConverter.exe', 'file.md'] - need slice(1)
  // We'll check all arguments after the executable

  // Start from index 1 (skip executable) and check each argument
  const startIndex = app.isPackaged ? 1 : 2;
  const fileArgs = process.argv.slice(startIndex);
  for (const arg of fileArgs) {
    if (/\.(md|markdown|pdf)$/i.test(arg)) {
      // Try to resolve the path (might be relative)
      const resolvedPath = path.isAbsolute(arg) ? arg : path.resolve(process.cwd(), arg);
      if (fs.existsSync(resolvedPath)) {
        // Store the file to open after window is ready
        if (/\.pdf$/i.test(resolvedPath)) {
          app.pendingPdf = resolvedPath;
        } else {
          app.pendingFile = resolvedPath;
        }
        break;
      }
    }
  }
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// Clear recent files from disk
function clearRecentFilesOnDisk() {
  const userDataPath = app.getPath('userData');
  const recentFilesPath = path.join(userDataPath, 'recent-files.json');
  fs.writeFileSync(recentFilesPath, JSON.stringify([], null, 2));
  createMenu();
}

// IPC handlers for recent files
ipcMain.on('save-recent-files', (event, recentFiles) => {
  try {
    const userDataPath = app.getPath('userData');
    const recentFilesPath = path.join(userDataPath, 'recent-files.json');
    fs.writeFileSync(recentFilesPath, JSON.stringify(recentFiles, null, 2));
  } catch (error) {
    console.error('Error saving recent files:', error);
  }
});
ipcMain.on('clear-recent-files', (event) => {
  try {
    clearRecentFilesOnDisk();
    event.reply('recent-files-cleared');
  } catch (error) {
    console.error('Error clearing recent files:', error);
  }
});

// Quick-switcher (v4.13.0): renderer asks for the recent-files list when
// the Cmd+P overlay opens. Read-only — write paths remain send-only.
ipcMain.handle('recent-files:get', () => getRecentFiles());

// Inline AI assist (v4.13.0): streaming proxy from renderer to provider.
// Renderer sends {requestId, request:{system, messages}}; main streams
// chunks back via 'ai-assist-stream:chunk' events with the same
// requestId, plus a 'done' or 'error' terminal event. Renderer can
// abort via 'ai-assist-stream:cancel'. Provider config comes from the
// AI Assistant plugin's settings (same path the plugin itself uses),
// so the renderer never sees API keys.
const aiAssistStreams = new Map(); // requestId -> { abort, sender }
ipcMain.on('ai-assist-stream:start', async (event, { requestId, request } = {}) => {
  if (!requestId || !request) return;
  const sender = event.sender;
  try {
    const ac = new AbortController();
    aiAssistStreams.set(requestId, { abort: () => ac.abort(), sender });
    const aiSettings = getAiAssistantSettings();
    if (aiSettings.provider === 'local-gguf') {
      await prepareLocalLlama(aiSettings);
      await localLlamaManager.generate({
        system: request.system,
        messages: request.messages || [],
        signal: ac.signal,
        temperature: aiSettings.temperature,
        onToken: (chunk) => {
          if (typeof chunk === 'string' && chunk && !ac.signal.aborted) {
            sender.send('ai-assist-stream:chunk', { requestId, chunk });
          }
        },
      });
      sender.send('ai-assist-stream:done', { requestId });
      return;
    }
    const fullRequest = {
      ...aiSettings,
      system: request.system,
      messages: request.messages,
    };
    for await (const chunk of completeStream(fullRequest, { signal: ac.signal })) {
      if (ac.signal.aborted) break;
      sender.send('ai-assist-stream:chunk', { requestId, chunk });
    }
    sender.send('ai-assist-stream:done', { requestId });
  } catch (err) {
    const code = err && err.code ? err.code : 'unknown';
    const message = err && err.message ? err.message : 'AI request failed.';
    sender.send('ai-assist-stream:error', { requestId, code, message });
  } finally {
    aiAssistStreams.delete(requestId);
  }
});
ipcMain.on('ai-assist-stream:cancel', (_event, { requestId } = {}) => {
  if (!requestId) return;
  const entry = aiAssistStreams.get(requestId);
  if (entry) entry.abort();
});

// Auto-update wiring (v4.13.0). Surfaces status to the renderer and
// exposes check-now / install-now IPC channels. Lazy-instantiated so a
// missing app-update.yml in dev doesn't blow up startup.
let autoUpdaterCtl = null;
function ensureAutoUpdater() {
  if (autoUpdaterCtl) return autoUpdaterCtl;
  autoUpdaterCtl = setupAutoUpdater({
    send: (channel, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, payload);
      }
    },
    isDev: () => process.env.NODE_ENV === 'development' || !!process.env.ELECTRON_DEV,
  });
  return autoUpdaterCtl;
}
ipcMain.handle('updates:check', async () => {
  return ensureAutoUpdater().check();
});
ipcMain.handle('updates:install', () => {
  ensureAutoUpdater().install();
});

// Plugins (loaded in the renderer) report the export formats they've
// registered; rebuild the Export menu so they show up as entries.
// createMenu() is idempotent and already re-invoked elsewhere (e.g. after
// clearRecentFilesOnDisk() above) so calling it again here is safe.
ipcMain.on('plugin-export-formats-registered', (event, formats) => {
  pluginExportFormats = Array.isArray(formats)
    ? formats.filter((f) => f && typeof f.id === 'string')
    : [];
  createMenu();
});

// Result of a plugin export handler running in the renderer (see
// runPluginExportFormat() / the Export menu wiring above).
ipcMain.on('plugin-export-format-result', (event, result) => {
  const { outputPath, success, error } = result || {};
  if (success) {
    showExportSuccess(outputPath);
  } else {
    dialog.showErrorBox('Export Error', sanitizeErrorMessage(error || 'Unknown error'));
  }
});

// Handle file opening on macOS
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (mainWindow && rendererReady) {
    openFileFromPath(filePath);
  } else {
    // Store the file path to open after window and renderer are ready
    app.pendingFile = filePath;
  }
});

// ============================================
// Deep link protocol: pageweaver://open?path=<encoded abs path>
// ============================================
// Lets external tools (browsers, launchers, note-taking scripts) hand a
// document straight to a running instance. Only the 'open' action exists;
// the path must be absolute, exist, and pass the same size guard as normal
// opens. Returns true when the link was consumed.
function handleDeepLink(urlString) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    return false;
  }
  if (url.protocol !== 'pageweaver:') return false;

  const action = url.hostname || url.pathname.replace(/^\/+/, '');
  if (action !== 'open') {
    dialog.showErrorBox('Deep Link', `Unknown action "${action}". Only "open" is supported.`);
    return true;
  }

  const target = url.searchParams.get('path');
  if (!target || !path.isAbsolute(target)) {
    dialog.showErrorBox('Deep Link', 'The link must include an absolute ?path=… parameter.');
    return true;
  }
  const validation = validatePath(target);
  if (!validation.valid || !fs.existsSync(validation.resolved)) {
    dialog.showErrorBox('Deep Link', 'The linked file does not exist or is not accessible.');
    return true;
  }

  if (rendererReady) {
    openFileFromPath(validation.resolved);
  } else {
    app.pendingFile = validation.resolved;
  }
  return true;
}

// macOS delivers protocol clicks as open-url events
app.on('open-url', (event, urlString) => {
  event.preventDefault();
  handleDeepLink(urlString);
});

// Register the custom protocol once the app is ready (idempotent)
app.whenReady().then(() => {
  app.setAsDefaultProtocolClient('pageweaver');
});

// Handle file opening from command line or file association
function openFileFromPath(filePath) {
  if (fs.existsSync(filePath)) {
    const stats = fs.statSync(filePath);
    if (stats.size > MAX_FILE_SIZE) {
      dialog.showErrorBox('File Too Large', `File exceeds the ${MAX_FILE_SIZE_MB}MB size limit.`);
      return;
    }
    if (/\.pdf$/i.test(filePath)) {
      currentFile = filePath;
      if (mainWindow && mainWindow.webContents && rendererReady) {
        mainWindow.webContents.send('open-pdf-file', filePath);
      } else {
        app.pendingPdf = filePath;
      }
      return;
    }
    if (isOfficePreviewPath(filePath)) {
      if (mainWindow && mainWindow.webContents && rendererReady) {
        openOfficePreviewForPath(filePath);
      } else {
        app.pendingFile = filePath;
      }
      return;
    }
    currentFile = filePath;
    const content = fs.readFileSync(filePath, 'utf-8');
    if (mainWindow && mainWindow.webContents && rendererReady) {
      // Send file immediately - renderer-ready means UI is initialized

      mainWindow.webContents.send('file-opened', {
        path: filePath,
        content,
      });
    } else {
      // Store file to open after renderer is ready

      app.pendingFile = filePath;
    }
  } else {
    console.error('[MAIN] File does not exist:', filePath);
  }
}

// ========================================
// PDF OPERATIONS — delegates to main/PDFOperations.js
// ========================================

ipcMain.on('process-pdf-operation', async (event, data) => {
  if (!isMainWindowSender(event)) return;
  try {
    mainWindow.webContents.send('pdf-operation-progress', {
      message: `Processing ${data.operation}...`,
      progress: 10,
    });
    const result = await PDFOperations.executeOperation(data.operation, data);
    mainWindow.webContents.send('pdf-operation-complete', result);
  } catch (error) {
    mainWindow.webContents.send('pdf-operation-complete', {
      success: false,
      error: error.message,
    });
  }
});
// Reports the PDF library's encryption capability so the renderer can
// disable the password-protection controls instead of letting the user
// fill the form only to see the operation fail.
ipcMain.handle('get-pdf-capabilities', async () => ({
  passwordProtection: await PDFOperations.pdfEncryptionSupported,
}));

// PDF annotations, visible signatures and redaction (v5 M4.3/M4.5).
ipcMain.handle('pdf:annotations', async (event, data = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    if (!data || typeof data !== 'object') return { success: false, error: 'Invalid request' };
    const inputValidation = validatePath(data.inputPath);
    if (!inputValidation.valid) {
      return { success: false, error: inputValidation.error || 'Invalid PDF path' };
    }
    const payload = {
      ...data,
      inputPath: inputValidation.realPath || inputValidation.resolved,
    };
    if (typeof data.outputPath === 'string' && data.outputPath.trim()) {
      const outputValidation = resolveWritablePath(data.outputPath);
      if (!outputValidation.valid) {
        return { success: false, error: outputValidation.error || 'Invalid output path' };
      }
      payload.outputPath = outputValidation.resolved;
    }
    if (typeof data.imagePath === 'string' && data.imagePath.trim()) {
      const imageValidation = validatePath(data.imagePath);
      if (!imageValidation.valid) {
        return { success: false, error: imageValidation.error || 'Invalid signature image path' };
      }
      payload.imagePath = imageValidation.realPath || imageValidation.resolved;
    }
    return await PdfAnnotations.applyAnnotations(payload);
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'PDF operation failed',
    };
  }
});

// Web capture to Markdown (v5 remaining high-value items).
ipcMain.handle('web-capture:url', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    const url = payload && typeof payload.url === 'string' ? payload.url : '';
    return await WebCapture.captureUrl(url, { fetchImpl: globalThis.fetch });
  } catch (error) {
    return { success: false, error: error && error.message ? error.message : 'Web capture failed' };
  }
});

ipcMain.handle('web-capture:import-bookmarks', async (event) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    const pick = await dialog.showOpenDialog(mainWindow, {
      title: 'Import Browser Bookmarks',
      properties: ['openFile'],
      filters: [
        { name: 'Browser Bookmark Export', extensions: ['html', 'htm'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (pick.canceled || !pick.filePaths || !pick.filePaths[0]) return { canceled: true };
    const validation = validatePath(pick.filePaths[0]);
    if (!validation.valid) {
      return { success: false, error: validation.error || 'Invalid bookmark file path' };
    }
    const resolved = validation.realPath || validation.resolved;
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { success: false, error: 'Selected bookmark path is not a file.' };
    if (stat.size > 10 * 1024 * 1024) {
      return { success: false, error: 'Bookmark export is larger than the 10 MB import limit.' };
    }
    const html = fs.readFileSync(resolved, 'utf-8');
    const links = WebCapture.parseBookmarksHtml(html);
    const markdown = WebCapture.bookmarksToMarkdown(links);
    if (!markdown || links.length === 0) {
      return {
        success: false,
        error: 'No http(s) bookmarks were found in the selected file.',
      };
    }
    return {
      success: true,
      count: links.length,
      markdown,
      fileName: path.basename(resolved),
    };
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Bookmark import failed',
    };
  }
});

// Structured document review comparison (Markdown, text, DOCX/Office, PDF).
ipcMain.handle('compare-documents', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    if (!payload || typeof payload !== 'object') {
      return { success: false, error: 'Invalid comparison request' };
    }
    const first = validatePath(payload.pathA);
    if (!first.valid)
      return { success: false, error: first.error || 'Invalid first document path' };
    const second = validatePath(payload.pathB);
    if (!second.valid) {
      return { success: false, error: second.error || 'Invalid second document path' };
    }
    const decisions =
      payload.decisions &&
      typeof payload.decisions === 'object' &&
      !Array.isArray(payload.decisions)
        ? payload.decisions
        : undefined;
    const result = await DocumentCompare.compareDocuments(
      first.realPath || first.resolved,
      second.realPath || second.resolved,
      {
        officeToMarkdown: OfficePreview.officeToMarkdown,
        pdfExtractText: PDFOperations.pdfExtractText,
        getPdfPageCount: PDFOperations.getPageCount,
        decisions,
      }
    );
    if (payload.includeReport === true) {
      result.reportMarkdown = DocumentCompare.buildReviewReport(result, decisions || {});
    }
    return result;
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Document comparison failed',
    };
  }
});

// Backup / restore and portable data directory status.
ipcMain.handle('backup:status', async (event) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    return BackupService.getBackupStatus({
      userDataDir: app.getPath('userData'),
      portableInfo: portableDataDirInfo,
    });
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not read backup status',
    };
  }
});

ipcMain.handle('backup:export', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    const stamp = new Date();
    const istDate = new Date(stamp.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
    const saveResult = await dialog.showSaveDialog(mainWindow, {
      title: 'Export PageWeaver Backup',
      defaultPath: path.join(app.getPath('documents'), `PageWeaver-backup-${istDate}.zip`),
      filters: [{ name: 'PageWeaver Backup', extensions: ['zip'] }],
    });
    if (saveResult.canceled || !saveResult.filePath) return { success: false, canceled: true };
    const outputValidation = resolveWritablePath(saveResult.filePath);
    if (!outputValidation.valid) {
      return { success: false, error: outputValidation.error || 'Invalid backup output path' };
    }
    const outputPath = PathGuards.ensureFileExtension(outputValidation.resolved, ['zip'], 'zip');
    const archive = await BackupService.createBackupArchive({
      userDataDir: app.getPath('userData'),
      appVersion: app.getVersion(),
      includeKeys: payload && payload.includeKeys === false ? false : true,
      include:
        payload && payload.include && typeof payload.include === 'object'
          ? payload.include
          : undefined,
    });
    if (!archive.success) return { success: false, error: archive.error };
    fs.writeFileSync(outputPath, archive.bytes);
    return {
      success: true,
      path: outputPath,
      fileCount: archive.fileCount,
      totalBytes: archive.totalBytes,
      manifest: archive.manifest,
      warnings: archive.warnings || [],
    };
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not export backup',
    };
  }
});

ipcMain.handle('backup:restore', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    const pick = await dialog.showOpenDialog(mainWindow, {
      title: 'Restore PageWeaver Backup',
      properties: ['openFile'],
      filters: [
        { name: 'PageWeaver Backup', extensions: ['zip'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (pick.canceled || !pick.filePaths || !pick.filePaths[0])
      return { success: false, canceled: true };
    const validation = validatePath(pick.filePaths[0]);
    if (!validation.valid) {
      return { success: false, error: validation.error || 'Invalid backup file path' };
    }
    const resolved = validation.realPath || validation.resolved;
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { success: false, error: 'Selected backup path is not a file.' };
    if (stat.size > BackupService.MAX_ARCHIVE_BYTES) {
      return { success: false, error: 'Backup archive exceeds the 100 MB restore limit.' };
    }
    const bytes = fs.readFileSync(resolved);
    const inspected = await BackupService.inspectBackupArchive(bytes);
    if (!inspected.success) return { success: false, error: inspected.error };
    const mode = payload && payload.mode === 'merge' ? 'merge' : 'replace';
    const manifest = inspected.manifest || {};
    const categories = manifest.categories || {};
    const confirm = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Restore PageWeaver Backup',
      message: 'Restore this backup over your current PageWeaver data?',
      detail:
        `Backup created: ${manifest.createdAt || 'unknown date'} (version ${manifest.appVersion || 'unknown'}), ${inspected.fileCount} file(s).\n` +
        `Categories: settings ${categories.settings || 0}, snippets ${categories.snippets || 0}, templates ${categories.templates || 0}, notes ${categories.notes || 0}, logos ${categories.logos || 0}.\n\n` +
        `Mode: ${mode === 'replace' ? 'Replace notes, templates and logos folders with backup contents' : 'Merge backup files into current data (keep extra files)'}.\n` +
        'A pre-restore rollback backup of your current data will be saved in the data directory.\n' +
        'Restart PageWeaver after restoring to apply the restored settings.',
      buttons: ['Restore Backup', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (!confirm || confirm.response !== 0) return { success: false, canceled: true };
    const result = await BackupService.restoreBackupArchive(bytes, {
      userDataDir: app.getPath('userData'),
      mode,
      appVersion: app.getVersion(),
    });
    return result;
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not restore backup',
    };
  }
});

// Publish targets (v5 M4.2): self-contained HTML bundle + token-gated Gist.
ipcMain.handle('publish:save-bundle', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    if (!payload || typeof payload !== 'object') {
      return { success: false, error: 'Invalid publish request' };
    }
    const currentDir = currentFile ? path.dirname(currentFile) : app.getPath('documents');
    const safeTitle =
      typeof payload.title === 'string' && payload.title.trim()
        ? payload.title
            .trim()
            .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
            .slice(0, 80)
        : 'document';
    const saveResult = await dialog.showSaveDialog(mainWindow, {
      title: 'Export Publish Bundle',
      defaultPath: path.join(currentDir, `${safeTitle}.html`),
      filters: [{ name: 'HTML Document', extensions: ['html'] }],
    });
    if (saveResult.canceled || !saveResult.filePath) {
      return { success: false, canceled: true };
    }
    const outputValidation = resolveWritablePath(saveResult.filePath);
    if (!outputValidation.valid) {
      return { success: false, error: outputValidation.error || 'Invalid output path' };
    }
    const outputPath = outputValidation.resolved;
    let baseDir = '';
    if (typeof payload.baseDir === 'string' && payload.baseDir.trim()) {
      const dirValidation = validatePath(payload.baseDir);
      if (dirValidation.valid && fs.statSync(dirValidation.resolved).isDirectory()) {
        baseDir = dirValidation.realPath || dirValidation.resolved;
      }
    }
    if (!baseDir && currentFile) baseDir = path.dirname(currentFile);
    const result = await PublishBundle.writePublishBundle(
      path.dirname(outputPath),
      {
        filename: path.basename(outputPath),
        title: payload.title || safeTitle,
        html: typeof payload.html === 'string' ? payload.html : '',
        css: typeof payload.css === 'string' ? payload.css : '',
        markdown: typeof payload.markdown === 'string' ? payload.markdown : '',
        description: typeof payload.description === 'string' ? payload.description : '',
        baseDir,
      },
      { fsImpl: fs, pathImpl: path }
    );
    return result;
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not build the publish bundle',
    };
  }
});

ipcMain.handle('publish:gist', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    if (!payload || typeof payload !== 'object') {
      return { success: false, error: 'Invalid publish request' };
    }
    const token =
      (typeof payload.token === 'string' && payload.token.trim()) ||
      (typeof process.env.GITHUB_TOKEN === 'string' ? process.env.GITHUB_TOKEN.trim() : '');
    if (!token) {
      return {
        success: false,
        error:
          'A GitHub token with gist scope is required (or set the GITHUB_TOKEN environment variable).',
      };
    }
    return await PublishBundle.publishToGitHubGist({
      token,
      filename: payload.filename,
      content: payload.content,
      description: payload.description,
      isPublic: payload.isPublic === true,
    });
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not publish Gist',
    };
  }
});

// ================================
// AI Assistant plugin (main-process side)
// ================================
// All AI provider traffic flows through the main process: the renderer CSP
// stays closed to AI endpoints and API keys never cross the IPC boundary.
// Provider settings live in settings.json under plugins.ai-assistant.*
// (written by the plugin settings store), so the handlers below read them
// with the same store the rest of the app uses.
const AiProviders = require('./main/AiProviders');

// Built-in local GGUF engine (node-llama-cpp, MIT). Runs in a dedicated child
// process so Unload can terminate it and return every native byte (RAM + VRAM)
// to the OS. The worker is spawned lazily on the first native operation, so
// cold start and non-local providers pay nothing.
const localLlamaManager = LocalLlamaHost.createLocalLlamaHost({
  store,
  fsImpl: fs,
  appVersion: app.getVersion(),
});
const diagnostics = Diagnostics.createDiagnostics({
  store,
  appVersion: app.getVersion(),
  platform: process.platform,
});

const LOCAL_SERVER_PRESETS = [
  { id: 'llamacpp', label: 'llama.cpp server', baseUrl: 'http://127.0.0.1:8080/v1' },
  { id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
  { id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
  { id: 'jan', label: 'Jan', baseUrl: 'http://127.0.0.1:1337/v1' },
  { id: 'koboldcpp', label: 'KoboldCpp', baseUrl: 'http://127.0.0.1:5001/v1' },
  { id: 'vllm', label: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1' },
];

async function guessLocalServerModels(baseUrl, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/models`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response || !response.ok) return null;
    const data = await response.json().catch(() => null);
    const raw = Array.isArray(data)
      ? data
      : Array.isArray(data?.data)
        ? data.data
        : Array.isArray(data?.models)
          ? data.models
          : [];
    const models = raw
      .map((item) =>
        typeof item === 'string' ? item : item?.id || item?.name || item?.model || ''
      )
      .map((id) => String(id).trim())
      .filter(Boolean);
    return models;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function resolveLocalLlamaModelPath(settings) {
  const configured = localLlamaManager.getConfig();
  const raw =
    settings && typeof settings.model === 'string' && settings.model.trim()
      ? settings.model.trim()
      : configured.modelPath;
  return raw || '';
}

async function prepareLocalLlama(settings) {
  const modelPath = resolveLocalLlamaModelPath(settings);
  if (!modelPath) {
    const error = new Error(
      'No GGUF model file configured. Select a model in Local GGUF settings.'
    );
    error.code = 'local_model_not_configured';
    throw error;
  }
  const config = localLlamaManager.getConfig();
  if (config.modelPath !== modelPath) {
    localLlamaManager.saveConfig({ modelPath });
  }
  return modelPath;
}

/** Embed texts with the built-in Local GGUF model (neural local embeddings). */
async function ragLocalGgufEmbedder(texts) {
  const settings = getAiAssistantSettings();
  const configured = localLlamaManager.getConfig();
  const candidateModel =
    settings.provider === 'local-gguf' &&
    typeof settings.model === 'string' &&
    /\.gguf$/i.test(settings.model.trim())
      ? settings.model.trim()
      : configured.modelPath;
  if (!candidateModel) {
    const error = new Error(
      'No local GGUF model configured for embeddings. Select a .gguf file in Local GGUF settings.'
    );
    error.code = 'local_model_not_configured';
    throw error;
  }
  const validation = LocalLlama.validateModelPath(candidateModel, { fsImpl: fs });
  if (!validation.ok) {
    const error = new Error(validation.error || 'Invalid local GGUF model path.');
    error.code = 'local_model_invalid';
    throw error;
  }
  if (configured.modelPath !== candidateModel) {
    localLlamaManager.saveConfig({ modelPath: candidateModel });
  }
  return localLlamaManager.embed(texts);
}

/**
 * Resolve the embedding backend for a RAG request. 'neural' (or the
 * Local GGUF preference) probes the local model once and falls back to
 * deterministic local-hash embeddings with a visible warning on failure.
 */
async function resolveRagBackend(requestedEngine) {
  const normalized = RagIndex.normalizeEngine(requestedEngine || RagIndex.DEFAULT_ENGINE);
  const preference = getRagEmbeddingPreference();
  const wantsNeural =
    normalized === 'neural' ||
    ((normalized === 'hybrid' || normalized === 'local') && preference === 'local-gguf');
  if (!wantsNeural) {
    return {
      engine: normalized,
      embeddingBackend: 'local-hash',
      embedder: null,
      warning: '',
    };
  }
  try {
    await ragLocalGgufEmbedder(['dimension probe']);
    return {
      engine: normalized,
      embeddingBackend: 'local-gguf',
      embedder: (input) => ragLocalGgufEmbedder(input),
      warning: '',
    };
  } catch (error) {
    return {
      engine: normalized === 'neural' ? 'hybrid' : normalized,
      embeddingBackend: 'local-hash',
      embedder: null,
      warning: `Local GGUF embeddings unavailable (${error && error.message ? error.message : 'error'}); used local-hash embeddings.`,
    };
  }
}

/** Read the AI Assistant plugin's provider settings from the settings store. */
function getAiAssistantSettings() {
  return {
    provider: store.get('plugins.ai-assistant.provider', ''),
    model: store.get('plugins.ai-assistant.model', ''),
    baseUrl: store.get('plugins.ai-assistant.baseUrl', ''),
    apiKey: store.get('plugins.ai-assistant.apiKey', ''),
    temperature: store.get('plugins.ai-assistant.temperature', 0.7),
  };
}

/**
 * Report provider/model and whether a usable configuration exists — without
 * ever returning the key material to the renderer.
 */
ipcMain.handle('ai-assistant:status', async () => {
  const settings = getAiAssistantSettings();
  if (settings.provider === 'local-gguf') {
    const modelPath = resolveLocalLlamaModelPath(settings);
    const validation = LocalLlama.validateModelPath(modelPath, { fsImpl: fs });
    return {
      configured: validation.ok,
      provider: 'local-gguf',
      model: modelPath ? path.basename(modelPath) : '',
      gpuBackend: localLlamaManager.getStatus().gpuBackend,
    };
  }
  let configured = false;
  try {
    // resolveSettings throws when the provider is unknown or a required key
    // is missing — exactly the "not configured" definition we want.
    AiProviders.resolveSettings(settings);
    configured = true;
  } catch {
    configured = false;
  }
  return {
    configured,
    provider: settings.provider,
    model: settings.model || AiProviders.PROVIDER_DEFAULTS[settings.provider]?.defaultModel || '',
  };
});

// v4.13.0 — Inline AI first-use confirmation. Returns a small payload
// (provider + model name; never the key) for the renderer's confirm
// dialog. The renderer is responsible for asking the user.
ipcMain.handle('ai-assistant:confirm-info', async () => {
  const settings = getAiAssistantSettings();
  const provider = settings.provider || 'unknown';
  let model = settings.model || AiProviders.PROVIDER_DEFAULTS[provider]?.defaultModel || '';
  if (provider === 'local-gguf') {
    const modelPath = resolveLocalLlamaModelPath(settings);
    model = modelPath ? path.basename(modelPath) : '';
  }
  return { provider, model };
});

/**
 * Run a chat completion. The payload is {system?, messages:[{role,content}]}
 * with provider settings taken from the store, never from the caller — a
 * compromised renderer cannot redirect requests to an attacker endpoint.
 */
ipcMain.handle('ai-assistant:complete', async (_event, request) => {
  const settings = getAiAssistantSettings();
  const blocked = localOnlyBlock(settings);
  if (blocked) return blocked;
  try {
    const inspection = AiAttachments.inspectRequest(request && request.messages);
    if (!inspection.ok) {
      return { error: inspection.error, code: inspection.code };
    }
    if (settings.provider === 'local-gguf') {
      if (inspection.attachmentCount > 0) {
        return {
          error:
            'The built-in Local GGUF engine is text-only. Choose a vision-capable provider for image attachments.',
          code: 'vision_unsupported',
        };
      }
      await prepareLocalLlama(settings);
      const result = await localLlamaManager.generate({
        system: request && request.system,
        messages: inspection.messages,
        temperature:
          typeof request?.temperature === 'number' ? request.temperature : settings.temperature,
      });
      return {
        content: result.content,
        gpuBackend: result.gpuBackend,
        modelName: result.modelName,
      };
    }
    return await AiProviders.complete({ ...request, messages: inspection.messages, ...settings });
  } catch (error) {
    // AiProviderError messages are already user-safe; wrap anything else
    return {
      error:
        error.code === undefined
          ? 'AI request failed. Check the provider settings and your connection.'
          : error.message,
      code: error.code || 'failed',
    };
  }
});

/**
 * Merge renderer-supplied (unsaved) provider form values over stored settings
 * for model discovery / connection tests. Only expected string fields pass.
 */
function mergeAiOverrides(overrides) {
  const stored = getAiAssistantSettings();
  if (!overrides || typeof overrides !== 'object') return stored;
  const merged = { ...stored };
  for (const key of ['provider', 'baseUrl', 'apiKey', 'model']) {
    if (typeof overrides[key] === 'string') merged[key] = overrides[key];
  }
  if (typeof overrides.temperature === 'number') merged.temperature = overrides.temperature;
  return merged;
}

ipcMain.handle('ai-assistant:list-models', async (event, overrides = {}) => {
  if (!isMainWindowSender(event)) return { ok: false, error: 'Unauthorized sender' };
  const settings = mergeAiOverrides(overrides);
  const blocked = localOnlyBlock(settings);
  if (blocked) return { ok: false, error: blocked.error, code: blocked.code };
  try {
    if (settings.provider === 'local-gguf') {
      const modelPath = resolveLocalLlamaModelPath(settings);
      const validation = LocalLlama.validateModelPath(modelPath, { fsImpl: fs });
      if (!validation.ok)
        return { ok: false, error: validation.error, code: 'local_model_invalid' };
      return { ok: true, models: [path.basename(modelPath)] };
    }
    const models = await AiProviders.listModels(settings);
    return { ok: true, models };
  } catch (error) {
    return {
      ok: false,
      error:
        error && error.code
          ? error.message
          : 'Could not list models. Check the provider settings and your connection.',
      code: (error && error.code) || 'failed',
    };
  }
});

ipcMain.handle('ai-assistant:test-connection', async (event, overrides = {}) => {
  if (!isMainWindowSender(event)) return { ok: false, error: 'Unauthorized sender' };
  const settings = mergeAiOverrides(overrides);
  const blocked = localOnlyBlock(settings);
  if (blocked) return { ok: false, error: blocked.error, code: blocked.code };
  try {
    if (settings.provider === 'local-gguf') {
      const modelPath = resolveLocalLlamaModelPath(settings);
      const validation = LocalLlama.validateModelPath(modelPath, { fsImpl: fs });
      if (!validation.ok)
        return { ok: false, error: validation.error, code: 'local_model_invalid' };
      const status = localLlamaManager.getStatus();
      if (!status.loaded || status.modelPath !== modelPath) {
        await localLlamaManager.loadModel({ modelPath });
      }
      const loaded = localLlamaManager.getStatus();
      return {
        ok: true,
        models: [path.basename(modelPath)],
        gpuBackend: loaded.gpuBackend,
        message: `Loaded ${loaded.modelName || path.basename(modelPath)} on ${loaded.gpuBackend || 'cpu'}.`,
      };
    }
    const result = await AiProviders.testConnection(settings);
    return { ok: true, models: result.models };
  } catch (error) {
    return {
      ok: false,
      error:
        error && error.code
          ? error.message
          : 'Could not reach the AI provider. Check the provider settings and your connection.',
      code: (error && error.code) || 'failed',
    };
  }
});

// PDF annotation file pickers (v5 M4.3/M4.5 UI)
ipcMain.handle('pdf:annotations-pick-file', async (event, { kind } = {}) => {
  if (!isMainWindowSender(event)) return { canceled: true, error: 'Unauthorized sender' };
  try {
    if (kind === 'output') {
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Save Annotated PDF',
        defaultPath:
          currentFile && currentFile.toLowerCase().endsWith('.pdf')
            ? currentFile.replace(/\.pdf$/i, '-annotated.pdf')
            : 'annotated.pdf',
        filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
      });
      if (result.canceled || !result.filePath) return { canceled: true };
      return { canceled: false, path: result.filePath };
    }
    const isImage = kind === 'image';
    const result = await dialog.showOpenDialog(mainWindow, {
      title: isImage ? 'Select Signature Image' : 'Select PDF',
      properties: ['openFile'],
      filters: isImage
        ? [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }]
        : [{ name: 'PDF Documents', extensions: ['pdf'] }],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { canceled: true };
    }
    return { canceled: false, path: result.filePaths[0] };
  } catch (error) {
    return {
      canceled: true,
      error: error && error.message ? error.message : 'Could not select file',
    };
  }
});

// Office preview/handoff (v5 M4.6) — no LibreOffice needed for DOCX/PPTX/XLSX/ODF reading.
ipcMain.handle('office:pick-file', async (event) => {
  if (!isMainWindowSender(event)) return { canceled: true, error: 'Unauthorized sender' };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Open Office Document',
    properties: ['openFile'],
    filters: [
      {
        name: 'Office Documents',
        extensions: OfficePreview.getSupportedOfficeExtensions(),
      },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return { canceled: true };
  }
  return { canceled: false, path: result.filePaths[0] };
});

ipcMain.handle('office:preview', async (event, { inputPath } = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  const validation = validatePath(inputPath);
  if (!validation.valid) {
    return { success: false, error: validation.error || 'Invalid file path' };
  }
  const realPath = validation.realPath || validation.resolved;
  if (!isPathAccessible(realPath)) {
    return { success: false, error: 'File is not accessible' };
  }
  try {
    const stats = fs.statSync(realPath);
    if (!stats.isFile()) return { success: false, error: 'Path is not a file' };
  } catch {
    return { success: false, error: 'File could not be read' };
  }
  try {
    return await OfficePreview.previewOfficeFile(realPath, {
      maxBytes: 50 * 1024 * 1024,
    });
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not preview the Office file',
    };
  }
});

ipcMain.handle('office:to-markdown', async (event, { inputPath } = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  const validation = validatePath(inputPath);
  if (!validation.valid) {
    return { success: false, error: validation.error || 'Invalid file path' };
  }
  try {
    return await OfficePreview.officeToMarkdown(validation.realPath || validation.resolved, {
      maxBytes: 50 * 1024 * 1024,
    });
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not convert the Office file',
    };
  }
});

// ============================================
// AI Assistant streaming chat (v5 M3.5)
// ============================================
const aiChatStreams = new Map(); // requestId -> { abort, sender }

ipcMain.handle('ai-assistant:stream-start', async (event, { requestId, request } = {}) => {
  if (!isMainWindowSender(event))
    return { ok: false, error: 'Unauthorized sender', code: 'unauthorized' };
  if (typeof requestId !== 'string' || !requestId || requestId.length > 120) {
    return { ok: false, error: 'Invalid stream request id.', code: 'invalid_request' };
  }
  if (
    !request ||
    typeof request !== 'object' ||
    !Array.isArray(request.messages) ||
    request.messages.length === 0
  ) {
    return { ok: false, error: 'No messages provided.', code: 'no_messages' };
  }
  const attachmentInspection = AiAttachments.inspectRequest(request.messages);
  if (!attachmentInspection.ok) {
    return { ok: false, error: attachmentInspection.error, code: attachmentInspection.code };
  }
  const totalChars =
    (typeof request.system === 'string' ? request.system.length : 0) +
    attachmentInspection.messages.reduce(
      (n, m) => n + (m && typeof m.content === 'string' ? m.content.length : 0),
      0
    );
  if (totalChars > AiProviders.MAX_PROMPT_CHARS) {
    return {
      ok: false,
      error: 'Prompt is too large (over 200KB). Try a smaller selection.',
      code: 'prompt_too_large',
    };
  }
  if (aiChatStreams.has(requestId)) {
    return {
      ok: false,
      error: 'A stream with this id is already active.',
      code: 'duplicate_request',
    };
  }
  const settings = getAiAssistantSettings();
  const blockedByLocalOnly = localOnlyBlock(settings);
  if (blockedByLocalOnly) {
    return { ok: false, error: blockedByLocalOnly.error, code: blockedByLocalOnly.code };
  }
  if (settings.provider === 'local-gguf' && attachmentInspection.attachmentCount > 0) {
    return {
      ok: false,
      error:
        'The built-in Local GGUF engine is text-only. Choose a vision-capable provider for image attachments.',
      code: 'vision_unsupported',
    };
  }
  const messagesForProvider = attachmentInspection.messages;
  if (settings.provider === 'local-gguf') {
    try {
      await prepareLocalLlama(settings);
    } catch (error) {
      return {
        ok: false,
        error: error && error.message ? error.message : 'Local model is not configured.',
        code: (error && error.code) || 'local_failed',
      };
    }
  } else {
    try {
      AiProviders.resolveSettings(settings);
    } catch (error) {
      return {
        ok: false,
        error: error && error.message ? error.message : 'AI provider is not configured.',
        code: (error && error.code) || 'not_configured',
      };
    }
  }

  const sender = event.sender;
  const ac = new AbortController();
  aiChatStreams.set(requestId, { abort: () => ac.abort(), sender });

  (async () => {
    let accumulated = '';
    try {
      if (settings.provider === 'local-gguf') {
        const result = await localLlamaManager.generate({
          system: request.system,
          messages: messagesForProvider,
          signal: ac.signal,
          temperature: settings.temperature,
          onToken: (chunk) => {
            if (typeof chunk === 'string' && chunk && !ac.signal.aborted) {
              accumulated += chunk;
              sender.send('ai-assistant:stream-chunk', { requestId, chunk });
            }
          },
        });
        sender.send('ai-assistant:stream-done', {
          requestId,
          content: result && typeof result.content === 'string' ? result.content : accumulated,
          aborted: Boolean((result && result.aborted) || ac.signal.aborted),
        });
      } else {
        const fullRequest = {
          ...settings,
          system: request.system,
          messages: messagesForProvider,
        };
        for await (const chunk of completeStream(fullRequest, { signal: ac.signal })) {
          if (ac.signal.aborted) break;
          accumulated += chunk;
          sender.send('ai-assistant:stream-chunk', { requestId, chunk });
        }
        sender.send('ai-assistant:stream-done', {
          requestId,
          content: accumulated,
          aborted: ac.signal.aborted,
        });
      }
    } catch (error) {
      if (ac.signal.aborted || (error && error.name === 'AbortError')) {
        sender.send('ai-assistant:stream-done', {
          requestId,
          content: accumulated,
          aborted: true,
        });
      } else {
        sender.send('ai-assistant:stream-error', {
          requestId,
          code: (error && error.code) || 'failed',
          message: error && error.message ? error.message : 'AI request failed.',
        });
      }
    } finally {
      aiChatStreams.delete(requestId);
    }
  })();

  return { ok: true };
});

ipcMain.handle('ai-assistant:stream-cancel', async (event, { requestId } = {}) => {
  if (!isMainWindowSender(event)) return { ok: false, error: 'Unauthorized sender' };
  if (typeof requestId !== 'string' || !requestId)
    return { ok: false, error: 'Invalid request id' };
  const entry = aiChatStreams.get(requestId);
  if (entry) entry.abort();
  return { ok: true };
});

// ============================================
// Local GGUF engine (node-llama-cpp) IPC
// ============================================
ipcMain.handle('local-llama:status', async (event) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  if (localLlamaManager.getStatus().available === null) {
    await localLlamaManager.checkAvailability();
  }
  const status = localLlamaManager.getStatus();
  return { ...status, config: localLlamaManager.getConfig() };
});

ipcMain.handle('local-llama:detect', async (event) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const [availability, gpu] = await Promise.all([
    localLlamaManager.checkAvailability(),
    localLlamaManager.detectGpu(),
  ]);
  return { availability, gpu, platform: process.platform, arch: process.arch };
});

ipcMain.handle('local-llama:save-config', async (event, patch = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const safePatch = {};
  if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
    for (const key of [
      'modelPath',
      'contextSize',
      'gpu',
      'gpuLayers',
      'maxTokens',
      'temperature',
    ]) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) safePatch[key] = patch[key];
    }
  }
  const config = localLlamaManager.saveConfig(safePatch);
  if (safePatch.modelPath) syncAiModelFromLocalLlama(config.modelPath);
  broadcastAiAssistantSettingsChanged('local-llama');
  return { success: true, config };
});

ipcMain.handle('local-llama:load', async (event, patch = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  try {
    const safePatch = {};
    if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
      for (const key of [
        'modelPath',
        'contextSize',
        'gpu',
        'gpuLayers',
        'maxTokens',
        'temperature',
      ]) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) safePatch[key] = patch[key];
      }
    }
    await localLlamaManager.loadModel(safePatch);
    const config = localLlamaManager.getConfig();
    if (syncAiModelFromLocalLlama(safePatch.modelPath || config.modelPath)) {
      broadcastAiAssistantSettingsChanged('plugins.ai-assistant.model');
    }
    broadcastAiAssistantSettingsChanged('local-llama');
    return { success: true, status: localLlamaManager.getStatus() };
  } catch (error) {
    broadcastAiAssistantSettingsChanged('local-llama');
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not load local model',
      code: (error && error.code) || 'local_llama_load_failed',
      status: localLlamaManager.getStatus(),
    };
  }
});

ipcMain.handle('local-llama:unload', async (event) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const status = await localLlamaManager.unloadModel();
  broadcastAiAssistantSettingsChanged('local-llama');
  return { success: true, status };
});

ipcMain.handle('local-llama:browse-model', async (event) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select GGUF Model',
    properties: ['openFile'],
    filters: [
      { name: 'GGUF Models', extensions: ['gguf'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return { canceled: true };
  }
  return { canceled: false, path: result.filePaths[0] };
});

ipcMain.handle('local-llama:scan-servers', async (event) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const fetchImpl = globalThis.fetch;
  const servers = await Promise.all(
    LOCAL_SERVER_PRESETS.map(async (preset) => {
      const models = await guessLocalServerModels(preset.baseUrl, fetchImpl);
      return models ? { ...preset, models } : null;
    })
  );
  return { success: true, servers: servers.filter(Boolean) };
});

// ============================================
// Opt-in diagnostics (v5 M7.5)
// ============================================
ipcMain.handle('diagnostics:status', async (event) => {
  if (!isMainWindowSender(event)) return { enabled: false, stats: null };
  return { enabled: diagnostics.isEnabled(), stats: diagnostics.stats() };
});

ipcMain.handle('diagnostics:set-enabled', async (event, enabled) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  diagnostics.setEnabled(enabled === true);
  const status = { enabled: diagnostics.isEnabled(), stats: diagnostics.stats() };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('diagnostics-changed', status.enabled);
  }
  return status;
});

ipcMain.handle('diagnostics:capture', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) return null;
  if (!diagnostics.isEnabled()) return null;
  const message =
    payload && typeof payload.message === 'string' ? payload.message : 'Renderer error';
  const error = new Error(message);
  if (payload && typeof payload.stack === 'string') error.stack = payload.stack;
  const context =
    payload && payload.context && typeof payload.context === 'object' ? payload.context : {};
  return diagnostics.captureError(error, { ...context, source: context.source || 'renderer' });
});

ipcMain.handle('diagnostics:list', async (event) => {
  if (!isMainWindowSender(event)) return [];
  return diagnostics.listEvents();
});

ipcMain.handle('diagnostics:report', async (event) => {
  if (!isMainWindowSender(event)) return '';
  return diagnostics.getReport();
});

ipcMain.handle('diagnostics:export', async (event) => {
  if (!isMainWindowSender(event)) return '';
  return diagnostics.exportJson();
});

ipcMain.handle('diagnostics:clear', async (event) => {
  if (!isMainWindowSender(event)) return { success: false };
  await diagnostics.clear();
  return { success: true, stats: diagnostics.stats() };
});

// ============================================
// PDF text tools (pdftotext + optional tesseract OCR)
// ============================================
ipcMain.handle('pdf:text-tools-available', async (event) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  return PdfTextTools.availableTools({});
});

ipcMain.handle('pdf:to-markdown', async (event, { inputPath } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const validation = validatePath(inputPath);
  if (
    !validation.valid ||
    !isPathAccessible(validation.resolved) ||
    !PdfTextTools.isPdfFile(validation.resolved)
  ) {
    throw new Error('Invalid PDF path');
  }
  return PdfTextTools.toMarkdown({
    inputPath: validation.resolved,
    options: { fs },
  });
});

ipcMain.handle('pdf:ocr-to-markdown', async (event, { inputPath, language = 'eng' } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const validation = validatePath(inputPath);
  if (
    !validation.valid ||
    !isPathAccessible(validation.resolved) ||
    !PdfTextTools.isPdfFile(validation.resolved)
  ) {
    throw new Error('Invalid PDF path');
  }
  return PdfTextTools.ocrPdf({
    inputPath: validation.resolved,
    language: typeof language === 'string' && language.trim() ? language.trim() : 'eng',
    options: { fs, maxPages: 100 },
  });
});

ipcMain.on('get-pdf-page-count', async (event, filePath) => {
  try {
    const count = await PDFOperations.getPageCount(filePath);
    event.reply('pdf-page-count', {
      count,
    });
  } catch (error) {
    event.reply('pdf-page-count', {
      error: error.message,
    });
  }
});
ipcMain.on('get-pdf-form-fields', async (event, filePath) => {
  try {
    const result = await PDFOperations.pdfGetFormFields({ inputPath: filePath });
    event.reply('pdf-form-fields', result);
  } catch (error) {
    event.reply('pdf-form-fields', {
      success: false,
      error: error.message,
    });
  }
});

// IPC Handler for folder selection (for PDF operations)
ipcMain.on('select-pdf-folder', (event, inputId) => {
  const folder = dialog.showOpenDialogSync(mainWindow, {
    properties: ['openDirectory'],
  });
  if (folder && folder[0]) {
    event.reply('pdf-folder-selected', {
      inputId,
      path: folder[0],
    });
  }
});

// ========================================
// IMAGE OPERATIONS — delegates to main/ImageOperations.js
// ========================================

ipcMain.handle('process-image-operation', async (event, { operation, data }) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    return await ImageOperations.executeOperation(operation, {
      ...data,
      maxFileSize: MAX_FILE_SIZE,
    });
  } catch (error) {
    return { success: false, error: sanitizeErrorMessage(error.message) };
  }
});

// ========================================
// AUDIO OPERATIONS — delegates to main/AudioOperations.js
// ========================================

ipcMain.handle('process-audio-operation', async (event, { operation, data }) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    return await AudioOperations.executeOperation(operation, data, {
      ffmpegPath: getFFmpegPath(),
    });
  } catch (error) {
    return { success: false, error: sanitizeErrorMessage(error.message) };
  }
});

// ========================================
// VIDEO OPERATIONS — delegates to main/VideoOperations.js
// ========================================

ipcMain.handle('process-video-operation', async (event, { operation, data }) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    return await VideoOperations.executeOperation(operation, data, {
      ffmpegPath: getFFmpegPath(),
    });
  } catch (error) {
    return { success: false, error: sanitizeErrorMessage(error.message) };
  }
});

// ========================================
// BATCH MEDIA OPERATIONS — apply one image/audio/video operation to every matching
// file in a folder, mirroring the ipcMain.on('universal-convert-batch', ...) /
// performBatchConversion() batch-folder pattern above: collect matching files
// (collectFilesByExtension, generalizing that handler's inline collectFiles()),
// loop executeOperation() over them reporting progress per file, then show a
// completion dialog with completed/failed counts.
// ========================================

// Per-kind executeOperation callers — Image/Audio/Video Operations modules take
// slightly different call shapes (Image bakes maxFileSize into `data`; Audio/Video
// take a third {ffmpegPath} options object), so each is wrapped identically to how
// the single-file process-*-operation handlers above already call them.
const BATCH_MEDIA_EXECUTORS = {
  image: (operation, fileData) =>
    ImageOperations.executeOperation(operation, { ...fileData, maxFileSize: MAX_FILE_SIZE }),
  audio: (operation, fileData) =>
    AudioOperations.executeOperation(operation, fileData, { ffmpegPath: getFFmpegPath() }),
  video: (operation, fileData) =>
    VideoOperations.executeOperation(operation, fileData, { ffmpegPath: getFFmpegPath() }),
};

// How to derive each output file's extension (or, for 'frames', its output directory)
// from the source file. 'fromFormat' means "use data.format" (the operation has a
// format dropdown in the dialog); 'original' keeps the source file's extension;
// 'fixed' always uses a specific extension. Operations not listed here (audio
// 'merge') don't fit the "apply the same operation to every file" batch model —
// merge combines many inputs into a single output — so batch mode is unavailable
// for them (enforced both in the dialog UI and defensively here).
const BATCH_OUTPUT_SPEC = {
  image: {
    convert: { ext: 'fromFormat' },
    resize: { ext: 'original' },
    compress: { ext: 'original' },
    rotate: { ext: 'original' },
  },
  audio: {
    convert: { ext: 'fromFormat' },
    trim: { ext: 'original' },
    extract: { ext: 'fixed', value: 'm4a' },
  },
  video: {
    convert: { ext: 'original' },
    compress: { ext: 'original' },
    trim: { ext: 'original' },
    gif: { ext: 'fixed', value: 'gif' },
    frames: { dir: true },
  },
};

async function runMediaBatchOperation({
  mediaKind,
  operation,
  inputFolder,
  outputFolder,
  includeSubfolders,
  extensions,
  data,
}) {
  const spec = (BATCH_OUTPUT_SPEC[mediaKind] || {})[operation];
  if (!spec) {
    mainWindow.webContents.send('media-batch-complete', {
      success: false,
      error: `Batch mode is not supported for this operation.`,
    });
    return;
  }

  if (!inputFolder || !fs.existsSync(inputFolder)) {
    mainWindow.webContents.send('media-batch-complete', {
      success: false,
      error: 'Input folder does not exist.',
    });
    return;
  }

  try {
    fs.mkdirSync(outputFolder, { recursive: true });
  } catch (error) {
    mainWindow.webContents.send('media-batch-complete', {
      success: false,
      error: sanitizeErrorMessage(`Failed to create output folder: ${error.message}`),
    });
    return;
  }

  const files = collectFilesByExtension(inputFolder, extensions, includeSubfolders !== false);
  if (files.length === 0) {
    mainWindow.webContents.send('media-batch-complete', {
      success: false,
      error: 'No matching files found in the selected folder.',
    });
    return;
  }

  const executor = BATCH_MEDIA_EXECUTORS[mediaKind];
  const total = files.length;
  let completed = 0;
  let failed = 0;

  for (const filePath of files) {
    mainWindow.webContents.send('media-batch-progress', {
      completed,
      failed,
      total,
      currentFile: path.basename(filePath),
    });

    const baseName = path.basename(filePath, path.extname(filePath));
    const relativeDir = path.dirname(path.relative(inputFolder, filePath));
    const targetDir = relativeDir === '.' ? outputFolder : path.join(outputFolder, relativeDir);
    fs.mkdirSync(targetDir, { recursive: true });

    const fileData = { ...data, inputPath: filePath };
    if (spec.dir) {
      fileData.outputDir = path.join(targetDir, baseName);
    } else {
      const ext =
        spec.ext === 'fromFormat'
          ? data.format
          : spec.ext === 'fixed'
            ? spec.value
            : path.extname(filePath).replace(/^\./, '');
      fileData.outputPath = path.join(targetDir, `${baseName}.${ext}`);
    }

    try {
      await executor(operation, fileData);
      completed++;
    } catch {
      failed++;
    }
  }

  mainWindow.webContents.send('media-batch-progress', {
    completed,
    failed,
    total,
    currentFile: null,
  });
  mainWindow.webContents.send('media-batch-complete', {
    success: true,
    completed,
    failed,
    total,
    outputFolder,
  });

  const allSucceeded = failed === 0;
  dialog.showMessageBox(mainWindow, {
    type: allSucceeded ? 'info' : 'warning',
    title: allSucceeded ? 'Batch Conversion Complete' : 'Batch Conversion Finished',
    message: 'Batch conversion finished!',
    detail: `Completed: ${completed}/${total} files${failed > 0 ? ` (${failed} failed)` : ''}\nOutput: ${outputFolder}`,
    buttons: ['OK'],
  });
}

ipcMain.on(
  'batch-image-operation',
  async (event, { operation, inputFolder, outputFolder, includeSubfolders, extensions, data }) => {
    if (!conversionLimiter()) {
      mainWindow.webContents.send('conversion-status', 'Please wait before converting again...');
      return;
    }
    await runMediaBatchOperation({
      mediaKind: 'image',
      operation,
      inputFolder,
      outputFolder,
      includeSubfolders,
      extensions,
      data,
    });
  }
);

ipcMain.on(
  'batch-audio-operation',
  async (event, { operation, inputFolder, outputFolder, includeSubfolders, extensions, data }) => {
    if (!conversionLimiter()) {
      mainWindow.webContents.send('conversion-status', 'Please wait before converting again...');
      return;
    }
    await runMediaBatchOperation({
      mediaKind: 'audio',
      operation,
      inputFolder,
      outputFolder,
      includeSubfolders,
      extensions,
      data,
    });
  }
);

ipcMain.on(
  'batch-video-operation',
  async (event, { operation, inputFolder, outputFolder, includeSubfolders, extensions, data }) => {
    if (!conversionLimiter()) {
      mainWindow.webContents.send('conversion-status', 'Please wait before converting again...');
      return;
    }
    await runMediaBatchOperation({
      mediaKind: 'video',
      operation,
      inputFolder,
      outputFolder,
      includeSubfolders,
      extensions,
      data,
    });
  }
);

// ========================================
// BATCH PDF OPERATIONS — apply one PDFOperations.executeOperation() operation
// (watermark, compress, rotate, split, ... — every per-file non-interactive op;
// see PDF_BATCH_OUTPUT_SPEC in src/main/PDFBatchOperations.js for exclusions) to
// every .pdf in a folder, mirroring the runMediaBatchOperation() batch-folder
// pattern above: collect matching files, loop the operation over them with
// per-file progress, then a completion dialog with completed/failed counts.
// ========================================
ipcMain.on(
  'batch-pdf-operation',
  async (event, { operation, data, inputFolder, outputFolder, includeSubfolders }) => {
    if (!conversionLimiter()) {
      mainWindow.webContents.send('conversion-status', 'Please wait before converting again...');
      return;
    }
    await runPDFBatchOperation({
      operation,
      inputFolder,
      outputFolder,
      includeSubfolders,
      data,
      maxFileSize: MAX_FILE_SIZE,
      sanitizeError: sanitizeErrorMessage,
      onProgress: (progress) => mainWindow.webContents.send('pdf-batch-progress', progress),
      onComplete: (result) => {
        mainWindow.webContents.send('pdf-batch-complete', result);
        if (!result.success) return;

        const allSucceeded = result.failed === 0;
        dialog.showMessageBox(mainWindow, {
          type: allSucceeded ? 'info' : 'warning',
          title: allSucceeded ? 'Batch PDF Operation Complete' : 'Batch PDF Operation Finished',
          message: 'Batch PDF operation finished!',
          detail: `Completed: ${result.completed}/${result.total} files${result.failed > 0 ? ` (${result.failed} failed)` : ''}\nOutput: ${result.outputFolder}`,
          buttons: ['OK'],
        });
      },
    });
  }
);

// IPC Handler for folder selection (for batch image operations)
ipcMain.on('select-image-folder', (event, inputId) => {
  const folder = dialog.showOpenDialogSync(mainWindow, {
    properties: ['openDirectory'],
  });
  if (folder && folder[0]) {
    event.reply('image-folder-selected', {
      inputId,
      path: folder[0],
    });
  }
});

// ============================================
// Flowchart Generator Window (v4.9.6)
// ============================================
// Standalone BrowserWindow hosting the maxGraph flowchart editor
// (src/flowchart-generator.html + src/flowchart-editor/). The window is
// sandboxed and talks to the main process through the `flowchart` preload
// bridge. Mirrors the ASCII Art Generator window pattern.
let flowchartGeneratorWindow = null;
function openFlowchartGenerator() {
  if (flowchartGeneratorWindow) {
    flowchartGeneratorWindow.focus();
    return;
  }
  flowchartGeneratorWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 980,
    minHeight: 620,
    parent: mainWindow,
    modal: false,
    title: 'Flowchart Generator',
    icon: path.join(__dirname, '../assets/icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  hardenWindowNavigation(
    flowchartGeneratorWindow,
    path.join(__dirname, 'flowchart-generator.html')
  );
  flowchartGeneratorWindow.loadFile(path.join(__dirname, 'flowchart-generator.html'));
  flowchartGeneratorWindow.setMenuBarVisibility(false);
  flowchartGeneratorWindow.on('closed', () => {
    flowchartGeneratorWindow = null;
  });
}
ipcMain.on('open-flowchart-generator', () => {
  openFlowchartGenerator();
});

// v4.12.0 — Save the flowchart's Mermaid source to a user-chosen file via a
// system Save dialog. Mirrors the v4.9.6 ASCII `ascii:save` handler shape
// (`{ canceled } | { canceled: false, path }`) but exposes a generic IPC
// channel so the standalone Flowchart Generator window can call it. The
// destination is fully user-controlled (the dialog enforces the path), so no
// userData-sandbox check is applied here.
ipcMain.handle('save-text-file', async (event, { content, defaultName, title, filters } = {}) => {
  const { dialog } = require('electron');
  const win = BrowserWindow.fromWebContents(event.sender);
  const customFilters =
    Array.isArray(filters) && filters.length > 0
      ? filters
      : [
          { name: 'Mermaid', extensions: ['mmd', 'md'] },
          { name: 'Text', extensions: ['txt'] },
          { name: 'All Files', extensions: ['*'] },
        ];
  const result = await dialog.showSaveDialog(win || undefined, {
    title: typeof title === 'string' && title ? title : 'Save Mermaid Source',
    defaultPath: typeof defaultName === 'string' && defaultName ? defaultName : 'flowchart.mmd',
    filters: customFilters,
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  const firstFilter = customFilters.find(
    (f) => f && Array.isArray(f.extensions) && f.extensions.some((e) => e && e !== '*')
  );
  const targetPath = PathGuards.ensureFileExtension(
    result.filePath,
    firstFilter ? firstFilter.extensions : [],
    firstFilter ? firstFilter.extensions[0] : ''
  );
  await require('fs').promises.writeFile(targetPath, content ?? '', 'utf-8');
  return { canceled: false, path: targetPath };
});

// v4.13.0 — Open a Mermaid (.mmd / .md / .markdown) file via system dialog.
// Returns { path, content } on success, null on cancel. Path traversal is
// implicit — the user picked the file, so any location is fine.
ipcMain.handle('open-text-file-dialog', async (event, opts = {}) => {
  const { dialog } = require('electron');
  const fs = require('fs');
  const win = BrowserWindow.fromWebContents(event.sender);
  const customFilters =
    opts && Array.isArray(opts.filters) && opts.filters.length > 0
      ? opts.filters
      : [
          { name: 'Mermaid', extensions: ['mmd', 'mermaid'] },
          { name: 'Markdown', extensions: ['md', 'markdown'] },
          { name: 'Text', extensions: ['txt'] },
          { name: 'All Files', extensions: ['*'] },
        ];
  const result = await dialog.showOpenDialog(win || undefined, {
    title:
      opts && typeof opts.title === 'string' && opts.title ? opts.title : 'Open Mermaid Source',
    properties: ['openFile'],
    filters: customFilters,
  });
  if (result.canceled || !result.filePaths || !result.filePaths[0]) return null;
  const filePath = result.filePaths[0];
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    return { path: filePath, content };
  } catch (err) {
    console.warn(`open-text-file-dialog: failed to read ${filePath}: ${err.message}`);
    return null;
  }
});

// v4.13.0 — Save a flowchart as a binary blob (PNG / JPG / Visio / any
// non-text format). The renderer rasterises the SVG canvas and sends the
// bytes as a base64 data URL; this handler shows the Save dialog, then
// writes the decoded bytes. SVG goes through save-text-file instead
// because it stays as text.
ipcMain.handle('save-binary-file', async (event, { data, defaultName, filters } = {}) => {
  const { dialog } = require('electron');
  const win = BrowserWindow.fromWebContents(event.sender);
  const filterList =
    Array.isArray(filters) && filters.length ? filters : [{ name: 'All Files', extensions: ['*'] }];
  const result = await dialog.showSaveDialog(win || undefined, {
    title: 'Save Flowchart',
    defaultPath: typeof defaultName === 'string' && defaultName ? defaultName : 'flowchart.png',
    filters: filterList,
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  const firstBinaryFilter = filterList.find(
    (f) => f && Array.isArray(f.extensions) && f.extensions.some((e) => e && e !== '*')
  );
  const targetBinaryPath = PathGuards.ensureFileExtension(
    result.filePath,
    firstBinaryFilter ? firstBinaryFilter.extensions : [],
    firstBinaryFilter ? firstBinaryFilter.extensions[0] : ''
  );
  try {
    const raw = typeof data === 'string' ? data : '';
    const commaIdx = raw.indexOf(',');
    const b64 = commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw;
    const bytes = Buffer.from(b64, 'base64');
    await require('fs').promises.writeFile(targetBinaryPath, bytes);
    return { canceled: false, path: targetBinaryPath };
  } catch (err) {
    console.warn(`save-binary-file: write failed at ${result.filePath}: ${err.message}`);
    return { canceled: false, error: err.message };
  }
});

// v4.13.0 — Export the flowchart graph as an editable Visio .vsdx file.
// The pure translator (src/flowchart/flowchart-vsdx-export.js) produces
// page1.xml plus the static boilerplate; this handler wraps them in a
// zip via JSZip and writes the bytes to the user-chosen path.
ipcMain.handle('export-vsdx', async (event, { graph } = {}) => {
  const { dialog } = require('electron');
  const fs = require('fs');
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showSaveDialog(win || undefined, {
    title: 'Export to Visio',
    defaultPath: 'flowchart.vsdx',
    filters: [
      { name: 'Visio Drawing', extensions: ['vsdx'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  try {
    const { toVisioPageXml, visioBoilerplate } = require('./flowchart/flowchart-vsdx-export');
    const JSZip = require('jszip');
    const zip = new JSZip();
    for (const [name, body] of Object.entries(visioBoilerplate())) {
      zip.file(name, body);
    }
    zip.file('visio/pages/page1.xml', toVisioPageXml(graph || { nodes: [], edges: [] }));
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    await fs.promises.writeFile(result.filePath, buf);
    return { canceled: false, path: result.filePath };
  } catch (err) {
    console.warn(`export-vsdx: failed at ${result.filePath}: ${err.message}`);
    return { canceled: false, error: err.message };
  }
});

// ============================================
// ASCII Art Generator Window
// ============================================
let asciiGeneratorWindow = null;
function openAsciiGenerator() {
  if (asciiGeneratorWindow) {
    asciiGeneratorWindow.focus();
    return;
  }
  asciiGeneratorWindow = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 720,
    minHeight: 560,
    parent: mainWindow,
    modal: false,
    title: 'ASCII Art Generator',
    icon: path.join(__dirname, '../assets/icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  hardenWindowNavigation(asciiGeneratorWindow, path.join(__dirname, 'ascii-generator.html'));
  asciiGeneratorWindow.loadFile(path.join(__dirname, 'ascii-generator.html'));
  asciiGeneratorWindow.setMenuBarVisibility(false);
  asciiGeneratorWindow.on('closed', () => {
    asciiGeneratorWindow = null;
  });
}
ipcMain.on('open-ascii-generator', () => {
  openAsciiGenerator();
});

// ============================================
// Table Generator Window
// ============================================
let tableGeneratorWindow = null;
function openTableGenerator() {
  if (tableGeneratorWindow) {
    tableGeneratorWindow.focus();
    return;
  }
  tableGeneratorWindow = new BrowserWindow({
    width: 900,
    height: 700,
    parent: mainWindow,
    modal: false,
    title: 'Table Generator',
    icon: path.join(__dirname, '../assets/icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  hardenWindowNavigation(tableGeneratorWindow, path.join(__dirname, 'table-generator.html'));
  tableGeneratorWindow.loadFile(path.join(__dirname, 'table-generator.html'));
  tableGeneratorWindow.setMenuBarVisibility(false);
  tableGeneratorWindow.on('closed', () => {
    tableGeneratorWindow = null;
  });
}
ipcMain.on('open-table-generator', () => {
  openTableGenerator();
});

// ============================================
// Quick Note — global scratchpad window (Ctrl+Alt+Q)
// ============================================
// A small always-quick-to-open window for capturing thoughts without
// disturbing the main workspace. Notes append to <userData>/notes/quick-notes.md
// with a timestamp header, so nothing is ever lost and the file is plain
// markdown the user can open in the main editor later.
let quickNoteWindow = null;
const quickNotesPath = () => path.join(app.getPath('userData'), 'notes', 'quick-notes.md');

function openQuickNoteWindow() {
  if (quickNoteWindow) {
    quickNoteWindow.show();
    quickNoteWindow.focus();
    return;
  }
  quickNoteWindow = new BrowserWindow({
    width: 420,
    height: 320,
    alwaysOnTop: true,
    skipTaskbar: false,
    title: 'Quick Note',
    icon: path.join(__dirname, '../assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  hardenWindowNavigation(quickNoteWindow);
  quickNoteWindow.setMenuBarVisibility(false);
  quickNoteWindow.loadURL(
    'data:text/html;charset=utf-8,' +
      encodeURIComponent(`<!doctype html>
<html><head><meta charset="utf-8"><title>Quick Note</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  body { margin:0; background:#f7f8fa; font-family: 'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif; font-size:13px; color:#1f2429; display:flex; flex-direction:column; height:100vh; }
  textarea { flex:1; border:0; resize:none; padding:14px; font:inherit; color:inherit; background:#fff; box-sizing:border-box; outline:none; }
  footer { display:flex; justify-content:space-between; align-items:center; padding:8px 12px;
           border-top:1px solid #e3e6ea; background:#fff; color:#5e646b; font-size:11px; }
  button { padding:7px 14px; cursor:pointer; border:none; border-radius:8px; background:#e5461f; color:#fff; font-family:inherit; font-size:12.5px; font-weight:600; }
  button:hover { background:#c93a18; }
</style></head>
<body>
  <textarea id="note" placeholder="Type a note… (Ctrl+Enter saves & clears, Esc hides)"></textarea>
  <footer>
    <span id="status">Appends to notes/quick-notes.md</span>
    <button id="save" type="button">Save note</button>
  </footer>
<script>
  const note = document.getElementById('note');
  const status = document.getElementById('status');
  function save() {
    const text = note.value.trim();
    if (!text) return;
    window.electronAPI.invoke('quick-note:save', text).then(() => {
      note.value = '';
      status.textContent = 'Saved ' + new Date().toLocaleTimeString();
    }).catch((e) => { status.textContent = 'Save failed: ' + e.message; });
  }
  document.getElementById('save').addEventListener('click', save);
  note.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
    if (e.key === 'Escape') window.electronAPI.send('quick-note:hide');
  });
  note.focus();
</script>
</body></html>`)
  );
  quickNoteWindow.on('closed', () => {
    quickNoteWindow = null;
  });
}

ipcMain.handle('quick-note:save', async (_event, text) => {
  // Append with a timestamp header; folder is created on first save
  const file = quickNotesPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16);
  fs.appendFileSync(file, `\n\n## ${stamp}\n\n${String(text)}\n`, 'utf-8');
  return { path: file };
});

// ================================
// Daily notes (Zettelkasten/journal helper)
// ================================
// Convention: <userData>/notes/daily/YYYY-MM-DD.md — one file per local date,
// loaded from <userData>/notes/templates/daily.md when present (built-in
// default otherwise). The IPC channel validates the path through validatePath
// before touching disk so a renderer compromise can't redirect us to /etc.
function dailyNotesDir() {
  return path.join(app.getPath('userData'), 'notes', 'daily');
}
function dailyNotesTemplateDir() {
  return path.join(app.getPath('userData'), 'notes', 'templates');
}

ipcMain.handle('daily-notes:open-today', async (_event, { date } = {}) => {
  const dir = dailyNotesDir();
  const validation = validatePath(dir);
  if (!validation.valid) throw new Error('Invalid daily-notes directory');

  const when = date ? new Date(date) : new Date();
  if (Number.isNaN(when.getTime())) throw new Error('Invalid date for daily-notes');

  return DailyNotes.openOrCreate({
    date: when,
    dir,
    templateDir: dailyNotesTemplateDir(),
    fs,
    pathUtil: path,
    now: when,
  });
});

ipcMain.handle('daily-notes:list', async () => {
  const dir = dailyNotesDir();
  const validation = validatePath(dir);
  if (!validation.valid) return [];
  // Return absolute paths so the renderer can pass them straight to
  // open-file-path without re-synthesizing.
  const filenames = DailyNotes.listExisting({ dir, fs, pathUtil: path });
  return filenames.map((name) => path.join(dir, name));
});

// Daily-note template gallery: the user can keep multiple .md skeletons in
// <userData>/notes/templates/. The first one (`daily.md`) is the default.
// Other files become selectable in the gallery.
ipcMain.handle('daily-templates:list', async () => {
  const dir = dailyNotesTemplateDir();
  const validation = validatePath(dir);
  if (!validation.valid) return [];
  return DailyNotesTemplates.listTemplates({ dir, fs, pathUtil: path });
});

ipcMain.handle('daily-templates:save', async (event, { name, content } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const dir = dailyNotesTemplateDir();
  const validation = validatePath(dir);
  if (!validation.valid) throw new Error('Invalid templates directory');
  if (typeof name !== 'string' || !name.trim()) throw new Error('Template name is required');
  const trimmedName = name.trim();
  if (!PathGuards.isValidTemplateName(trimmedName)) throw new Error('Invalid template name');
  return DailyNotesTemplates.saveTemplate({
    dir,
    name: trimmedName,
    content: typeof content === 'string' ? content : '',
    fs,
    pathUtil: path,
  });
});

ipcMain.handle('daily-templates:delete', async (event, { name } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const dir = dailyNotesTemplateDir();
  const validation = validatePath(dir);
  if (!validation.valid) return false;
  if (typeof name !== 'string' || !name) return false;
  if (!PathGuards.isValidTemplateName(name)) return false;
  return DailyNotesTemplates.deleteTemplate({ dir, name, fs, pathUtil: path });
});

// Pick a template for today's note. The renderer / daily-notes panel calls
// this with the chosen template name; main writes the rendered content via
// DailyNotes.openOrCreate so the rest of the flow stays unchanged.
ipcMain.handle('daily-templates:apply', async (event, { templateName } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const dir = dailyNotesDir();
  const tplDir = dailyNotesTemplateDir();
  const validation = validatePath(dir);
  if (!validation.valid) throw new Error('Invalid daily-notes directory');
  // Resolve the template (or fall back to default)
  let body = null;
  if (templateName && typeof templateName === 'string') {
    if (!PathGuards.isValidTemplateName(templateName)) throw new Error('Invalid template name');
    const tpl = PathGuards.safeJoinWithin(tplDir, templateName);
    if (tpl) {
      try {
        body = fs.readFileSync(tpl, 'utf-8');
      } catch {
        /* fall through to default */
      }
    }
  }
  const when = new Date();
  if (body) {
    body = body
      .replace(/\{date\}/g, DailyNotes.dateKey(when))
      .replace(/\{weekday\}/g, when.toLocaleDateString('en-US', { weekday: 'long' }));
  }
  // openOrCreate will load the default template if body is null and the
  // file doesn't exist; if the file exists we just open it (no clobber).
  return DailyNotes.openOrCreate({
    date: when,
    dir,
    templateDir: tplDir,
    fs,
    pathUtil: path,
    now: when,
    // If we resolved a custom template, write it as the seed content for a
    // NEW note. openOrCreate only writes when the file is missing.
    seedContent: body,
  });
});

// ================================
// Workspace content search (tag/wikilink-aware)
// ================================
// Walks a directory for .md files (non-recursive by default — most note
// collections live in one folder) and runs the WorkspaceSearch ranking
// algorithm. Cap at MAX_FILES so a typo'd dir doesn't pull the whole disk.
const WORKSPACE_SEARCH_MAX_FILES = 2000;
const WORKSPACE_SEARCH_MAX_BYTES = 1024 * 1024; // skip files > 1 MiB
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', 'dist', 'build', '.cache']);

function collectMarkdownFiles(rootDir, maxFiles) {
  const out = [];
  const queue = [rootDir];
  while (queue.length > 0 && out.length < maxFiles) {
    const dir = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue; // unreadable dir — skip silently
    }
    for (const entry of entries) {
      if (out.length >= maxFiles) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        queue.push(full);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        out.push(full);
      }
    }
  }
  return out;
}

ipcMain.handle('workspace-search:query', async (_event, { query, dir, limit = 50 } = {}) => {
  if (typeof query !== 'string' || !query.trim()) return [];
  const validation = typeof dir === 'string' ? validatePath(dir) : { valid: false };
  if (!validation.valid) return [];

  const files = collectMarkdownFiles(dir, WORKSPACE_SEARCH_MAX_FILES);
  const corpus = [];
  for (const filePath of files) {
    let content;
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > WORKSPACE_SEARCH_MAX_BYTES) continue;
      content = fs.readFileSync(filePath, 'utf-8');
      corpus.push({ path: filePath, content, mtimeMs: stat.mtimeMs });
    } catch {
      /* unreadable — skip */
    }
  }

  return WorkspaceSearch.search({ query, files: corpus, limit });
});

// ================================
// Persistent local RAG index (v5)
// ================================
// Folder-scoped incremental index at <userData>/rag-index.json. Queries
// combine lexical scoring with deterministic local-hash embeddings (hybrid),
// and may include the active unsaved editor document. Office/PDF text enters
// the index through the existing local extractors; failures skip the file.
function ragIndexPath() {
  return path.join(app.getPath('userData'), 'rag-index.json');
}

const ragExtractors = {
  office: async (filePath) => {
    const result = await OfficePreview.officeToMarkdown(filePath, {
      maxBytes: RagIndex.MAX_OFFICE_BYTES,
    });
    return result && result.success && typeof result.markdown === 'string' ? result.markdown : '';
  },
  pdf: async (filePath) => {
    const result = await PDFOperations.pdfExtractText({ inputPath: filePath });
    return result && result.success && typeof result.text === 'string' ? result.text : '';
  },
};

function sanitizeRagExtraDocuments(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, RagIndex.MAX_EXTRA_DOCS)
    .map((doc) => ({
      path: doc && typeof doc.path === 'string' ? doc.path.slice(0, 1024) : '',
      title: doc && typeof doc.title === 'string' ? doc.title.slice(0, 256) : '',
      text:
        doc && typeof doc.text === 'string' ? doc.text.slice(0, RagIndex.MAX_EXTRA_DOC_CHARS) : '',
    }))
    .filter((doc) => doc.text.trim().length > 0);
}

function sanitizeRagFilters(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const filters = {};
  if (Array.isArray(raw.tags)) {
    const tags = raw.tags
      .filter((t) => typeof t === 'string')
      .map((t) => t.slice(0, 64))
      .slice(0, 20);
    if (tags.length) filters.tags = tags;
  }
  if (Array.isArray(raw.extensions)) {
    const extensions = raw.extensions
      .filter((e) => typeof e === 'string')
      .map((e) => e.slice(0, 16))
      .slice(0, 30);
    if (extensions.length) filters.extensions = extensions;
  }
  if (Number.isFinite(raw.since)) filters.since = Number(raw.since);
  if (Number.isFinite(raw.until)) filters.until = Number(raw.until);
  return Object.keys(filters).length ? filters : null;
}

function shapeRagChunk(chunk) {
  return {
    filePath: chunk.filePath || chunk.path || '',
    path: chunk.path || chunk.filePath || '',
    title: chunk.title || '',
    startLine: chunk.startLine || 1,
    offset: chunk.offset || 0,
    heading: chunk.heading || '',
    tags: Array.isArray(chunk.tags) ? chunk.tags : [],
    snippet: chunk.snippet || '',
    text: chunk.text || '',
    score: Number.isFinite(chunk.score) ? chunk.score : 0,
    lexicalScore: Number.isFinite(chunk.lexicalScore) ? chunk.lexicalScore : 0,
    embeddingScore: Number.isFinite(chunk.embeddingScore) ? chunk.embeddingScore : 0,
  };
}

ipcMain.handle('security:confirm-remote-context', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) {
    return { approved: false, error: 'Unauthorized sender', code: 'unauthorized' };
  }
  return confirmRemoteContextTransfer({
    folder: payload && typeof payload.folder === 'string' ? payload.folder.slice(0, 1024) : '',
    documentCount: Math.max(0, Math.floor(Number(payload && payload.documentCount) || 0)),
    blockCount: Math.max(0, Math.floor(Number(payload && payload.blockCount) || 0)),
    action:
      payload && typeof payload.action === 'string' && payload.action
        ? payload.action.slice(0, 120)
        : 'AI chat',
  });
});

ipcMain.handle('rag:query', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) {
    return { chunks: [], stats: {}, error: 'Unauthorized sender' };
  }
  const query = payload && typeof payload.query === 'string' ? payload.query.trim() : '';
  const dirInput = payload && typeof payload.dir === 'string' ? payload.dir : '';
  if (!query) return { chunks: [], stats: {}, error: 'Question is required.' };
  const validation = validatePath(dirInput);
  if (!validation.valid) {
    return { chunks: [], stats: {}, error: validation.error || 'Invalid folder.' };
  }
  const dir = validation.realPath || validation.resolved;
  try {
    const backend = await resolveRagBackend(
      typeof payload.engine === 'string' ? payload.engine.slice(0, 40) : undefined
    );
    const result = await RagIndex.query({
      dir,
      query,
      topK: payload.topK,
      engine: backend.engine,
      filters: sanitizeRagFilters(payload.filters),
      extraDocuments: sanitizeRagExtraDocuments(payload.extraDocuments),
      indexPath: ragIndexPath(),
      extractors: ragExtractors,
      embedder: backend.embedder,
      embeddingBackend: backend.embeddingBackend,
      excludedPatterns: getRagExcludePatterns(),
    });
    const stats = { ...result.stats };
    if (backend.warning && !stats.embeddingWarning) stats.embeddingWarning = backend.warning;
    return {
      chunks: result.chunks.map(shapeRagChunk),
      stats,
    };
  } catch (error) {
    return {
      chunks: [],
      stats: {},
      error: error && error.message ? error.message : 'RAG query failed.',
    };
  }
});

ipcMain.handle('rag:status', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) return { error: 'Unauthorized sender', files: 0, chunks: 0 };
  let dir = '';
  if (payload && typeof payload.dir === 'string' && payload.dir.trim()) {
    const validation = validatePath(payload.dir);
    if (!validation.valid)
      return { error: validation.error || 'Invalid folder', files: 0, chunks: 0 };
    dir = validation.realPath || validation.resolved;
  }
  try {
    return {
      ...RagIndex.getStatus({ dir, indexPath: ragIndexPath() }),
      embeddingBackend: getRagEmbeddingPreference(),
      localOnlyMode: isLocalOnlyMode(),
      model: localLlamaManager.getStatus().modelName || '',
      loaded: Boolean(localLlamaManager.getStatus().loaded),
    };
  } catch (error) {
    return {
      error: error && error.message ? error.message : 'Status failed.',
      files: 0,
      chunks: 0,
    };
  }
});

ipcMain.handle('rag:clear', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  let dir = '';
  if (payload && typeof payload.dir === 'string' && payload.dir.trim()) {
    const validation = validatePath(payload.dir);
    if (!validation.valid) return { success: false, error: validation.error || 'Invalid folder' };
    dir = validation.realPath || validation.resolved;
  }
  try {
    return { success: RagIndex.clear({ dir, indexPath: ragIndexPath() }) };
  } catch (error) {
    return { success: false, error: error && error.message ? error.message : 'Clear failed.' };
  }
});

// ================================
// Doc-aware Q&A — persistent hybrid retrieval + grounded answer
// ================================
// Ask mode uses the persistent RagIndex (hybrid lexical + local embeddings,
// Office/PDF included, folders cached between queries). Engine names remain
// accepted for callers/tests: 'hybrid' (default), 'tf-idf'/'lexical', and
// 'local'/'local-hash'/'hashing'.
ipcMain.handle(
  'doc-qa:ask',
  async (event, { question, dir, topK = 5, engine: engineName } = {}) => {
    if (!isMainWindowSender(event)) {
      return { question: '', chunks: [], error: 'Unauthorized sender' };
    }
    const rawQuestion = typeof question === 'string' ? question : '';
    if (!rawQuestion.trim()) return { question: '', chunks: [] };
    const validation = typeof dir === 'string' ? validatePath(dir) : { valid: false };
    if (!validation.valid) return { question: rawQuestion, chunks: [] };

    const cleaned = DocQA.cleanQuestion(rawQuestion) || rawQuestion.trim();
    try {
      const backend = await resolveRagBackend(engineName);
      const result = await RagIndex.query({
        dir: validation.realPath || validation.resolved,
        query: cleaned,
        topK,
        engine: backend.engine,
        indexPath: ragIndexPath(),
        extractors: ragExtractors,
        embedder: backend.embedder,
        embeddingBackend: backend.embeddingBackend,
        excludedPatterns: getRagExcludePatterns(),
      });
      const stats = { ...result.stats };
      if (backend.warning && !stats.embeddingWarning) stats.embeddingWarning = backend.warning;
      return {
        question: rawQuestion,
        chunks: result.chunks.map(shapeRagChunk),
        stats,
        error: '',
      };
    } catch (error) {
      return {
        question: rawQuestion,
        chunks: [],
        stats: {},
        error: error && error.message ? error.message : 'Retrieval failed.',
      };
    }
  }
);

ipcMain.handle(
  'doc-qa:answer',
  async (event, { question, dir, topK = 6, engine: engineName } = {}) => {
    if (!isMainWindowSender(event)) {
      return { error: 'Unauthorized sender', code: 'unauthorized', chunks: [], citations: [] };
    }
    const rawQuestion = typeof question === 'string' ? question.trim().slice(0, 4000) : '';
    if (!rawQuestion) {
      return { error: 'Enter a question first.', code: 'no_question', chunks: [], citations: [] };
    }
    const validation = typeof dir === 'string' ? validatePath(dir) : { valid: false };
    if (!validation.valid) {
      return {
        error: validation.error || 'Choose a valid folder.',
        code: 'invalid_folder',
        chunks: [],
        citations: [],
      };
    }
    const cleaned = DocQA.cleanQuestion(rawQuestion) || rawQuestion;
    let retrieval;
    let backendInfo;
    try {
      backendInfo = await resolveRagBackend(
        typeof engineName === 'string' && engineName.trim() ? engineName : 'hybrid'
      );
      retrieval = await RagIndex.query({
        dir: validation.realPath || validation.resolved,
        query: cleaned,
        topK: Math.max(1, Math.min(10, Math.floor(Number(topK) || 6))),
        engine: backendInfo.engine,
        indexPath: ragIndexPath(),
        extractors: ragExtractors,
        embedder: backendInfo.embedder,
        embeddingBackend: backendInfo.embeddingBackend,
        excludedPatterns: getRagExcludePatterns(),
      });
    } catch (error) {
      return {
        error: error && error.message ? error.message : 'Retrieval failed.',
        code: 'retrieval_failed',
        chunks: [],
        citations: [],
      };
    }
    const retrievalStats = { ...retrieval.stats };
    if (backendInfo && backendInfo.warning && !retrievalStats.embeddingWarning) {
      retrievalStats.embeddingWarning = backendInfo.warning;
    }
    const chunks = retrieval.chunks.map(shapeRagChunk);
    if (!chunks.length) {
      return {
        answer: '',
        citations: [],
        chunks: [],
        stats: retrievalStats,
        empty: true,
      };
    }

    const blocks = retrieval.chunks.map((chunk) => ({
      path: chunk.filePath || chunk.path || '',
      startLine: chunk.startLine || 1,
      heading: chunk.heading || '',
      text: chunk.text || '',
    }));
    const budget = ContextBuilder.truncateToBudget(blocks, 12000);
    const citations = budget.blocks.map((block) => `${block.path}:${block.startLine}`);
    const contextText = budget.text;
    const system =
      'You answer questions using only the provided workspace context passages. ' +
      'Cite sources inline using the exact labels [path:line]. ' +
      'If the passages do not contain enough information to answer, say so plainly and do not invent facts or sources.';
    const userMessage = `Question: ${rawQuestion}\n\nContext passages:\n${contextText}`;

    const settings = getAiAssistantSettings();
    const localOnly = localOnlyBlock(settings);
    if (localOnly) {
      return {
        error: localOnly.error,
        code: localOnly.code,
        citations,
        chunks,
        stats: retrievalStats,
      };
    }
    const consent = await confirmRemoteContextTransfer(
      {
        folder: validation.realPath || validation.resolved || '',
        documentCount: new Set(blocks.map((block) => block.path)).size,
        blockCount: budget.blocks.length,
        action: 'Search & Ask — Answer with AI',
      },
      settings
    );
    if (!consent.approved) {
      return {
        error: consent.error || 'Context was not sent.',
        code: consent.code || 'user_cancelled',
        citations,
        chunks,
        stats: retrievalStats,
      };
    }
    try {
      if (settings.provider === 'local-gguf') {
        await prepareLocalLlama(settings);
        const result = await localLlamaManager.generate({
          system,
          messages: [{ role: 'user', content: userMessage }],
          temperature: settings.temperature,
        });
        return {
          answer: result.content || '',
          citations,
          chunks,
          stats: retrievalStats,
          truncated: budget.truncated,
          provider: 'local-gguf',
        };
      }
      AiProviders.resolveSettings(settings);
      const result = await AiProviders.complete({
        ...settings,
        system,
        messages: [{ role: 'user', content: userMessage }],
      });
      if (result && result.error) {
        return {
          error: result.error,
          code: result.code || 'failed',
          citations,
          chunks,
          stats: retrievalStats,
        };
      }
      return {
        answer: (result && result.content) || '',
        citations,
        chunks,
        stats: retrievalStats,
        truncated: budget.truncated,
        provider: settings.provider,
      };
    } catch (error) {
      return {
        error:
          error && error.code !== undefined
            ? error.message
            : 'AI answer failed. Check the provider settings and your connection.',
        code: (error && error.code) || 'failed',
        citations,
        chunks,
        stats: retrievalStats,
      };
    }
  }
);

// ============================================
// ASCII Art Generator (standalone window)
// ============================================
// Renders text banners, boxes, and templates via the pure AsciiArt module.
// Font list is requested once on renderer mount. Save-to-file uses the
// active window as the parent of the save dialog. Last-used font is
// persisted to <userData>/settings.json via the JSON store helper.

// ---------------------------------------------------------------------------
// Template Store (v5 M5.7) + custom ASCII fonts (v5 M6.4)
// ---------------------------------------------------------------------------
let _templateStoreInstance = null;
function getTemplateStoreInstance() {
  if (!_templateStoreInstance) {
    _templateStoreInstance = TemplateStore.createTemplateStore({
      filePath: path.join(app.getPath('userData'), 'custom-templates.json'),
      fsImpl: fs,
      pathImpl: path,
    });
  }
  return _templateStoreInstance;
}

ipcMain.handle('templates:list', async (event) => {
  if (!isMainWindowSender(event)) return [];
  return getTemplateStoreInstance().listTemplates();
});

ipcMain.handle('templates:save', async (event, template) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  try {
    return { success: true, template: getTemplateStoreInstance().saveTemplate(template) };
  } catch (error) {
    return {
      success: false,
      error: error && error.message ? error.message : 'Could not save template',
    };
  }
});

ipcMain.handle('templates:delete', async (event, id) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  return { success: getTemplateStoreInstance().deleteTemplate(id) };
});

ipcMain.handle('templates:import', async (event, { payload, overwrite } = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    const result = getTemplateStoreInstance().importTemplates(payload, {
      overwrite: overwrite === true,
    });
    return { success: true, ...result };
  } catch (error) {
    return { success: false, error: error && error.message ? error.message : 'Import failed' };
  }
});

ipcMain.handle('templates:export', async (event, { ids, includeBuiltIn } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  return getTemplateStoreInstance().exportTemplates(ids || null, {
    includeBuiltIn: includeBuiltIn === true,
  });
});

function asciiCustomFontsDir() {
  return path.join(app.getPath('userData'), 'ascii-fonts');
}

ipcMain.handle('ascii:list-fonts', () =>
  AsciiArt.listFonts({ customFontsDir: asciiCustomFontsDir(), fsImpl: fs, pathImpl: path })
);

ipcMain.handle('ascii:get-font-meta', (_event, id) =>
  AsciiArt.getFontMeta(id, { customFontsDir: asciiCustomFontsDir(), fsImpl: fs, pathImpl: path })
);

ipcMain.handle('ascii:generate', (_event, { text, font, options } = {}) => {
  return AsciiArt.generate({
    text,
    font,
    options,
    customFontsDir: asciiCustomFontsDir(),
    fsImpl: fs,
    pathImpl: path,
  });
});

ipcMain.handle('ascii:list-custom-fonts', () =>
  AsciiFontManager.listCustomFonts({
    dir: asciiCustomFontsDir(),
    fsImpl: fs,
    pathImpl: path,
  })
);

ipcMain.handle('ascii:import-font', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win || mainWindow, {
    title: 'Import FIGlet Font',
    properties: ['openFile'],
    filters: [
      { name: 'FIGlet Fonts', extensions: ['flf', 'tlf'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return { canceled: true };
  }
  const imported = AsciiFontManager.importFont({
    sourcePath: result.filePaths[0],
    dir: asciiCustomFontsDir(),
    fsImpl: fs,
    pathImpl: path,
  });
  return { canceled: false, ...imported };
});

ipcMain.handle('ascii:delete-custom-font', (event, { id, name } = {}) => {
  return AsciiFontManager.deleteCustomFont({
    id,
    name,
    dir: asciiCustomFontsDir(),
    fsImpl: fs,
    pathImpl: path,
  });
});

ipcMain.handle('ascii:copy', (_event, text) => {
  const { clipboard } = require('electron');
  clipboard.writeText(typeof text === 'string' ? text : '');
  return true;
});

ipcMain.handle('ascii:save', async (event, { text, defaultName } = {}) => {
  const { dialog } = require('electron');
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showSaveDialog(win || undefined, {
    title: 'Save ASCII Art',
    defaultPath: typeof defaultName === 'string' && defaultName ? defaultName : 'ascii-art.txt',
    filters: [
      { name: 'Text', extensions: ['txt'] },
      { name: 'All', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  await require('fs').promises.writeFile(result.filePath, text ?? '', 'utf-8');
  return { canceled: false, path: result.filePath };
});

ipcMain.handle('ascii:last-font', (_event, { font } = {}) => {
  if (typeof font === 'string') {
    store.set('ascii:lastFont', font);
    return font;
  }
  return store.get('ascii:lastFont', null);
});

// ASCII Studio options (wrap width, letter spacing, alignment, smushing,
// preview size/theme, code-block-on-insert). Called without an argument to
// read, with a plain object to merge and persist.
ipcMain.handle('ascii:options', (_event, options) => {
  const saved = store.get('ascii:options', {}) || {};
  if (options && typeof options === 'object' && !Array.isArray(options)) {
    const merged = { ...saved, ...options };
    store.set('ascii:options', merged);
    return merged;
  }
  return saved;
});

// ================================
// Smart-paste: URL → page title
// ================================
// The renderer pastes a URL and asks for the page's <title> so it can be
// turned into "[Title](url)" automatically. Network access from the main
// process is preferred over the renderer because (a) CSP stays simpler and
// (b) any proxy/firewall logic can live here later.
ipcMain.handle('url-title:fetch', async (_event, { url, timeoutMs } = {}) => {
  if (typeof url !== 'string') return null;
  return UrlTitle.fetchTitle({ url, timeoutMs });
});

// Esc in the note window hides instead of closing (keeps it one keystroke away)
ipcMain.on('quick-note:hide', () => {
  if (quickNoteWindow) quickNoteWindow.hide();
});

// Global shortcut works even when the app is not focused — the point of a
// scratchpad. Registered on ready, unregistered on quit. The bindings come
// from the same resolved shortcut map as the menu so user overrides apply.
app.whenReady().then(() => {
  registerGlobalShortcuts();
});
app.on('will-quit', () => {
  const { globalShortcut } = require('electron');
  for (const accelerator of registeredGlobalShortcuts.values()) {
    try {
      globalShortcut.unregister(accelerator);
    } catch {
      // ignore unregister errors during shutdown
    }
  }
  registeredGlobalShortcuts.clear();
  try {
    localLlamaManager.dispose();
  } catch {
    // Local model worker shutdown is best-effort.
  }
});

// IPC Handler for loading document templates
ipcMain.handle('load-template', async (event, filename) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  try {
    const templatePath = PathGuards.safeJoinWithin(path.join(__dirname, 'templates'), filename);
    if (!templatePath) return null;
    return fs.readFileSync(templatePath, 'utf-8');
  } catch (err) {
    console.error('Failed to load template:', err);
    return null;
  }
});

// ============================================
// PlantUML local rendering (optional CLI)
// ============================================
// When a local `plantuml` executable is installed, diagrams render on the
// user's machine via `-pipe` mode (diagram source on stdin, PNG on stdout)
// instead of POSTing them to plantuml.com (the CVE-MC-007 data-exposure
// concern). Availability is probed once and cached.
let plantumlAvailableCache = null;
ipcMain.handle('plantuml:available', async () => {
  if (plantumlAvailableCache !== null) return plantumlAvailableCache;
  plantumlAvailableCache = await new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    execFile(isWin ? 'where' : 'which', [isWin ? 'plantuml.exe' : 'plantuml'], (error) => {
      resolve(!error);
    });
  });
  return plantumlAvailableCache;
});

ipcMain.handle('plantuml:remote-enabled', () => store.get('allowRemotePlantUml', false) === true);
ipcMain.handle('plantuml:set-remote-enabled', (event, enabled) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const value = enabled === true;
  store.set('allowRemotePlantUml', value);
  return value;
});

// Remote PlantUML is opt-in (Tools → Allow Remote PlantUML Rendering).
// The main process fetches the SVG so the renderer CSP stays closed to
// plantuml.com and diagram sources only leave the machine when enabled.
ipcMain.handle('plantuml:render-remote', async (event, { text } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  if (isLocalOnlyMode()) {
    const err = new Error('Local-only mode blocks remote PlantUML rendering.');
    err.code = 'local_only';
    throw err;
  }
  if (store.get('allowRemotePlantUml', false) !== true) {
    const err = new Error('Remote PlantUML rendering is disabled.');
    err.code = 'disabled';
    throw err;
  }
  if (typeof text !== 'string' || !text.trim() || text.length > 100 * 1024) {
    throw new Error('Invalid PlantUML input');
  }
  const encoded = '~h' + Buffer.from(text, 'utf-8').toString('hex');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`https://www.plantuml.com/plantuml/svg/${encoded}`, {
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Remote PlantUML failed (HTTP ${response.status})`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > 2 * 1024 * 1024) {
      throw new Error('Remote PlantUML response is too large');
    }
    const svg = buffer.toString('utf-8');
    if (!/<svg[\s>]/i.test(svg)) {
      throw new Error('Remote PlantUML returned an unexpected response');
    }
    return { dataUrl: 'data:image/svg+xml;base64,' + buffer.toString('base64') };
  } finally {
    clearTimeout(timer);
  }
});

ipcMain.handle('plantuml:render', async (_event, { text } = {}) => {
  if (typeof text !== 'string' || text.length > 1024 * 1024) {
    throw new Error('Invalid PlantUML input');
  }
  return new Promise((resolve, reject) => {
    // -pipe reads the diagram from stdin and writes PNG bytes to stdout
    const child = execFile(
      'plantuml',
      ['-tpng', '-pipe', '-charset', 'UTF-8'],
      { timeout: 30000, maxBuffer: 20 * 1024 * 1024, encoding: 'buffer' },
      (error, stdout) => {
        if (error) {
          reject(new Error('Local PlantUML rendering failed'));
          return;
        }
        resolve({ dataUrl: 'data:image/png;base64,' + stdout.toString('base64') });
      }
    );
    if (child.stdin) {
      child.stdin.on('error', () => {}); // EPIPE if plantuml dies early
      child.stdin.write(text, 'utf-8');
      child.stdin.end();
    }
  });
});

// Shared save directory for pasted/dropped/imported images: alongside the
// active document in `assets/`, or a temp folder when nothing is saved yet.
function resolveImageImportSaveDir() {
  if (currentFile) {
    return path.join(path.dirname(currentFile), 'assets');
  }
  return path.join(app.getPath('temp'), 'pageweaver-images');
}

// IPC Handler for saving pasted/dropped images
ipcMain.handle('save-pasted-image', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const { base64, ext } = payload && typeof payload === 'object' ? payload : {};
  const safeExt = PathGuards.normalizeImageExt(ext);
  if (!safeExt) {
    console.warn('[Security] Rejected save-pasted-image with invalid extension');
    return null;
  }
  let buffer;
  try {
    buffer = ImageImport.decodeBase64Image(base64);
  } catch (validationError) {
    console.warn(`[Security] Rejected save-pasted-image: ${validationError.message}`);
    return null;
  }
  try {
    const saveDir = resolveImageImportSaveDir();
    if (!fs.existsSync(saveDir)) {
      fs.mkdirSync(saveDir, {
        recursive: true,
      });
    }
    const filename = `image-${Date.now()}.${safeExt}`;
    const filePath = PathGuards.safeJoinWithin(saveDir, filename);
    if (!filePath) {
      console.warn('[Security] Rejected save-pasted-image path outside save directory');
      return null;
    }
    fs.writeFileSync(filePath, buffer);
    return {
      relativePath: `assets/${filename}`,
      absolutePath: filePath,
    };
  } catch (error) {
    console.error('Failed to save pasted image:', error);
    return null;
  }
});

// Native image picker for the Insert Image dialog. Returns
// `{ success: true, path, previewDataUrl, width, height }` on success,
// `{ success: false, error }` on failure, or null when the dialog is canceled.
ipcMain.handle('select-image-file', async (event) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
    });
    if (result.canceled || !result.filePaths || !result.filePaths[0]) return null;
    const filePath = result.filePaths[0];
    const ext = PathGuards.normalizeImageExt(path.extname(filePath).slice(1));
    if (!ext) {
      return { success: false, error: 'Unsupported image type: use PNG, JPEG, GIF or WebP' };
    }
    const preview = await ImageImport.createPreview({ sourcePath: filePath });
    return {
      success: true,
      path: filePath,
      previewDataUrl: preview.dataUrl,
      width: preview.width,
      height: preview.height,
    };
  } catch (error) {
    return { success: false, error: sanitizeErrorMessage(error.message || 'Could not load image') };
  }
});

// Import (resize/compress) a local image or base64 payload into the document's
// `assets/` folder. Accepts `{ sourcePath, filename, maxWidth, quality, format }`
// or `{ base64, filename, maxWidth, quality, format }` — exactly one source.
// Returns `{ success: true, filename, relativePath, absolutePath, width, height, bytes, format }`
// or `{ success: false, error }`.
ipcMain.handle('image:import', async (event, payload = {}) => {
  if (!isMainWindowSender(event)) return { success: false, error: 'Unauthorized sender' };
  try {
    const data = payload && typeof payload === 'object' ? payload : {};
    const { sourcePath, base64, filename, maxWidth, quality, format } = data;
    const hasSourcePath = typeof sourcePath === 'string' && sourcePath.length > 0;
    const hasBase64 = typeof base64 === 'string' && base64.length > 0;
    if (hasSourcePath === hasBase64) {
      return {
        success: false,
        error: 'Provide exactly one image source (sourcePath or base64)',
      };
    }

    let input;
    if (hasSourcePath) {
      if (sourcePath.includes('\0')) {
        return { success: false, error: 'Invalid image path' };
      }
      const ext = PathGuards.normalizeImageExt(path.extname(sourcePath).slice(1));
      if (!ext) {
        return { success: false, error: 'Unsupported image type: use PNG, JPEG, GIF or WebP' };
      }
      let stats;
      try {
        stats = fs.statSync(sourcePath);
      } catch {
        return { success: false, error: 'Image file was not found' };
      }
      if (!stats.isFile()) {
        return { success: false, error: 'Selected path is not a file' };
      }
      if (stats.size === 0) {
        return { success: false, error: 'Image file is empty' };
      }
      if (stats.size > ImageImport.MAX_IMPORT_BYTES) {
        return { success: false, error: 'Image exceeds the 25MB limit' };
      }
      input = fs.readFileSync(sourcePath);
      if (input.length === 0) {
        return { success: false, error: 'Image file is empty' };
      }
      if (input.length > ImageImport.MAX_IMPORT_BYTES) {
        return { success: false, error: 'Image exceeds the 25MB limit' };
      }
    } else {
      try {
        input = ImageImport.decodeBase64Image(base64);
      } catch (validationError) {
        return { success: false, error: validationError.message };
      }
    }

    const safeFilename = typeof filename === 'string' && filename.length > 0 ? filename : 'image';
    const result = await ImageImport.importImage({
      input,
      filename: safeFilename,
      saveDir: resolveImageImportSaveDir(),
      options: { maxWidth, quality, format },
    });
    return {
      success: true,
      filename: result.filename,
      relativePath: result.relativePath,
      absolutePath: result.absolutePath,
      width: result.width,
      height: result.height,
      bytes: result.bytes,
      format: result.format,
    };
  } catch (error) {
    return {
      success: false,
      error: sanitizeErrorMessage(error.message || 'Image import failed'),
    };
  }
});

// IPC Handler to receive generated content from generator windows
ipcMain.on('insert-generated-content', (event, content) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('insert-content', content);
  }
});

// ============================================
// File Explorer IPC Handlers
// ============================================
ipcMain.handle('list-directory', async (event, dirPath) => {
  try {
    if (!dirPath) {
      const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openDirectory'],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      dirPath = result.filePaths[0];
    }

    // Validate path to prevent traversal attacks
    const validation = validatePath(dirPath);
    if (!validation.valid) {
      console.error('[SECURITY] Invalid directory path:', validation.error);
      return null;
    }
    if (!isPathAccessible(validation.resolved)) {
      return null;
    }
    const entries = fs
      .readdirSync(validation.resolved, {
        withFileTypes: true,
      })
      .filter((e) => !e.name.startsWith('.'))
      .sort((a, b) => {
        if (a.isDirectory() && !b.isDirectory()) return -1;
        if (!a.isDirectory() && b.isDirectory()) return 1;
        return a.name.localeCompare(b.name);
      })
      .map((e) => ({
        name: e.name,
        isDirectory: e.isDirectory(),
        size: e.isDirectory() ? 0 : fs.statSync(path.join(validation.resolved, e.name)).size,
        modified: fs.statSync(path.join(validation.resolved, e.name)).mtimeMs,
        path: path.join(validation.resolved, e.name),
      }));
    return {
      path: validation.resolved,
      entries,
    };
  } catch (err) {
    console.error('list-directory error:', err);
    return null;
  }
});
ipcMain.handle('select-custom-css', async (_event) => {
  const result = dialog.showOpenDialogSync(mainWindow, {
    title: 'Select Custom Preview CSS',
    properties: ['openFile'],
    filters: [
      {
        name: 'CSS Stylesheets',
        extensions: ['css'],
      },
    ],
  });
  if (result && result[0]) {
    const filePath = result[0];
    const content = fs.readFileSync(filePath, 'utf-8');
    return {
      path: filePath,
      content,
    };
  }
  return null;
});
ipcMain.handle('read-file', async (event, filePath) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const validation = validatePath(filePath);
  if (!validation.valid || !isPathAccessible(validation.resolved)) {
    throw new Error(validation.error || 'Invalid file path');
  }
  const target = validation.realPath || validation.resolved;
  const stats = fs.statSync(target);
  if (stats.size > MAX_FILE_SIZE) {
    throw new Error(`File exceeds the ${MAX_FILE_SIZE_MB}MB size limit.`);
  }
  return fs.readFileSync(target, 'utf-8');
});

// ---------------------------------------------------------------------------
// Sandboxed main-window bridge helpers (validated sync/read access)
// ---------------------------------------------------------------------------
function safePathCheck(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath || rawPath.includes('\0')) {
    return { ok: false };
  }
  let resolved;
  try {
    resolved = path.resolve(rawPath);
  } catch {
    return { ok: false };
  }
  if (!isPathAccessible(resolved)) return { ok: false };
  try {
    if (!fs.existsSync(resolved)) return { ok: false, missing: true };
    const real = PathGuards.canonicalPath(resolved, fs) || resolved;
    if (!isPathAccessible(real)) return { ok: false };
    return { ok: true, resolved, real };
  } catch {
    return { ok: false };
  }
}

function safeFileExists(rawPath) {
  const check = safePathCheck(rawPath);
  return check.ok === true;
}

function safeReadTextFile(rawPath) {
  const check = safePathCheck(rawPath);
  if (!check.ok) return null;
  try {
    const stats = fs.statSync(check.real || check.resolved);
    if (!stats.isFile() || stats.size > MAX_FILE_SIZE) return null;
    return fs.readFileSync(check.real || check.resolved, 'utf-8');
  } catch {
    return null;
  }
}

function safeReadBinaryFile(rawPath) {
  const check = safePathCheck(rawPath);
  if (!check.ok) return null;
  try {
    const stats = fs.statSync(check.real || check.resolved);
    if (!stats.isFile() || stats.size > MAX_FILE_SIZE) return null;
    return new Uint8Array(fs.readFileSync(check.real || check.resolved));
  } catch {
    return null;
  }
}

ipcMain.on('file:exists-sync', (event, filePath) => {
  event.returnValue = isMainWindowSender(event) ? safeFileExists(filePath) : false;
});

ipcMain.on('file:read-text-sync', (event, filePath) => {
  event.returnValue = isMainWindowSender(event) ? safeReadTextFile(filePath) : null;
});

ipcMain.on('read-file-binary-sync', (event, filePath) => {
  event.returnValue = isMainWindowSender(event) ? safeReadBinaryFile(filePath) : null;
});

ipcMain.handle('read-file-binary', async (event, filePath) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const bytes = safeReadBinaryFile(filePath);
  if (!bytes) throw new Error('Could not read file');
  return bytes;
});

ipcMain.on('print:font-data-uri', (event, familyKey) => {
  if (!isMainWindowSender(event)) {
    event.returnValue = '';
    return;
  }
  const family = familyKey === 'fira-code' ? 'FiraCode' : 'JetBrainsMono';
  const filename = `${family}-Regular.woff2`;
  try {
    const fontPath = path.join(__dirname, '..', 'assets', 'fonts', filename);
    if (!fs.existsSync(fontPath)) {
      event.returnValue = '';
      return;
    }
    const data = fs.readFileSync(fontPath).toString('base64');
    event.returnValue = `data:font/woff2;base64,${data}`;
  } catch {
    event.returnValue = '';
  }
});

ipcMain.on('clipboard:write', (event, text) => {
  if (!isMainWindowSender(event)) return;
  if (typeof text !== 'string' || text.length > 2 * 1024 * 1024) return;
  const { clipboard } = require('electron');
  clipboard.writeText(text);
});
ipcMain.handle('get-user-data-path', () => app.getPath('userData'));

/** True when `filePath` stays inside the app's userData directory, symlinks included. */
function isWithinUserData(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0) return false;
  const userDataRoot = path.resolve(app.getPath('userData'));
  const lexical = path.resolve(filePath);
  if (!PathGuards.isWithinDir(userDataRoot, lexical)) return false;
  const canonical = PathGuards.canonicalPath(lexical, fs);
  return Boolean(canonical) && PathGuards.isWithinDir(userDataRoot, canonical);
}

ipcMain.handle('read-text-file', async (_event, filePath) => {
  if (!isWithinUserData(filePath)) {
    throw new Error('read-text-file: path outside userData is not allowed');
  }
  const safe = PathGuards.canonicalPath(filePath, fs) || path.resolve(filePath);
  try {
    const stats = fs.statSync(safe);
    if (stats.size > MAX_FILE_SIZE) {
      throw new Error(`File exceeds the ${MAX_FILE_SIZE_MB}MB size limit.`);
    }
    return await fs.promises.readFile(safe, 'utf-8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
});

ipcMain.handle('write-text-file', async (_event, { path: filePath, content }) => {
  if (!isWithinUserData(filePath)) {
    throw new Error('write-text-file: path outside userData is not allowed');
  }
  const text = typeof content === 'string' ? content : String(content ?? '');
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_SIZE) {
    throw new Error(`Content exceeds the ${MAX_FILE_SIZE_MB}MB size limit.`);
  }
  const safe = PathGuards.canonicalPath(filePath, fs) || path.resolve(filePath);
  await fs.promises.writeFile(safe, text, 'utf-8');
});
ipcMain.handle('write-file', async (event, payload) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const validation = resolveWritablePath(payload?.path);
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid file path');
  }
  const text =
    typeof payload?.content === 'string' ? payload.content : String(payload?.content ?? '');
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_SIZE) {
    throw new Error(`Content exceeds the ${MAX_FILE_SIZE_MB}MB size limit.`);
  }
  fs.mkdirSync(path.dirname(validation.resolved), {
    recursive: true,
  });
  fs.writeFileSync(validation.resolved, text, 'utf-8');
  return {
    path: validation.resolved,
  };
});
ipcMain.handle('delete-file', async (event, filePath) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const validation = validatePath(filePath);
  if (!validation.valid || !isPathAccessible(validation.resolved)) {
    throw new Error(validation.error || 'Invalid file path');
  }
  fs.rmSync(validation.resolved, {
    recursive: true,
    force: false,
  });
  return true;
});

// Recycle bin ("Trash") — moves files/directories to <userData>/trash with a
// manifest so deletes are reversible before purging. Paths are validated with
// the same guards as delete-file; restored targets are re-checked for safety.
function trashIo() {
  return {
    fs,
    pathUtil: path,
    trashDir: TrashStore.getTrashDir(app.getPath('userData'), path),
  };
}
ipcMain.handle('trash:list', async (event) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  return TrashStore.list(trashIo());
});
ipcMain.handle('trash:move', async (event, { path: sourcePath } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const validation = validatePath(sourcePath);
  if (!validation.valid || !isPathAccessible(validation.resolved)) {
    throw new Error(validation.error || 'Invalid file path');
  }
  const entry = TrashStore.moveToTrash(validation.resolved, trashIo());
  if (currentFile && path.resolve(currentFile) === path.resolve(validation.resolved)) {
    currentFile = null;
  }
  return entry;
});
ipcMain.handle('trash:restore', async (event, { id } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const entries = TrashStore.list(trashIo());
  const entry = entries.find((item) => item.id === id);
  if (!entry) throw new Error('Trash entry not found');
  if (!isPathAccessible(entry.originalPath)) {
    throw new Error('Restore path is not accessible');
  }
  return TrashStore.restore(id, trashIo());
});
ipcMain.handle('trash:purge', async (event, { id } = {}) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  return TrashStore.purge(id, trashIo());
});
ipcMain.handle('trash:empty', async (event) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  return TrashStore.emptyTrash(trashIo());
});
ipcMain.handle('ensure-directory', async (event, dirPath) => {
  const validation = resolveWritablePath(dirPath);
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid directory path');
  }
  fs.mkdirSync(validation.resolved, {
    recursive: true,
  });
  return validation.resolved;
});
ipcMain.handle('path-exists', async (event, filePath) => {
  const validation = resolveWritablePath(filePath);
  return validation.valid ? fs.existsSync(validation.resolved) : false;
});
ipcMain.handle('is-directory', async (event, filePath) => {
  const validation = validatePath(filePath);
  if (!validation.valid || !isPathAccessible(validation.resolved)) {
    return false;
  }
  return fs.statSync(validation.resolved).isDirectory();
});
ipcMain.handle('copy-path', async (event, payload) => {
  const sourceValidation = validatePath(payload?.source);
  const destinationValidation = resolveWritablePath(payload?.destination);
  if (!sourceValidation.valid || !isPathAccessible(sourceValidation.resolved)) {
    throw new Error(sourceValidation.error || 'Invalid source path');
  }
  if (!destinationValidation.valid) {
    throw new Error(destinationValidation.error || 'Invalid destination path');
  }
  fs.mkdirSync(path.dirname(destinationValidation.resolved), {
    recursive: true,
  });
  fs.cpSync(sourceValidation.resolved, destinationValidation.resolved, {
    recursive: true,
  });
  return {
    source: sourceValidation.resolved,
    destination: destinationValidation.resolved,
  };
});
ipcMain.handle('move-path', async (event, payload) => {
  const sourceValidation = validatePath(payload?.source);
  const destinationValidation = resolveWritablePath(payload?.destination);
  if (!sourceValidation.valid || !isPathAccessible(sourceValidation.resolved)) {
    throw new Error(sourceValidation.error || 'Invalid source path');
  }
  if (!destinationValidation.valid) {
    throw new Error(destinationValidation.error || 'Invalid destination path');
  }
  fs.mkdirSync(path.dirname(destinationValidation.resolved), {
    recursive: true,
  });
  try {
    fs.renameSync(sourceValidation.resolved, destinationValidation.resolved);
  } catch (error) {
    if (error.code !== 'EXDEV') {
      throw error;
    }
    fs.cpSync(sourceValidation.resolved, destinationValidation.resolved, {
      recursive: true,
    });
    fs.rmSync(sourceValidation.resolved, {
      recursive: true,
      force: false,
    });
  }
  return {
    source: sourceValidation.resolved,
    destination: destinationValidation.resolved,
  };
});

// Open a file by path (from explorer panel). Accepts an optional `offset`
// (char offset in the file) so deep-links from search results / Q&A hits
// can scroll to the matching passage.
ipcMain.on('open-file-path', (event, payload) => {
  // Backwards-compatible: callers passing a plain string still work.
  let filePath = payload;
  let offset = 0;
  if (payload && typeof payload === 'object') {
    filePath = payload.path;
    offset = typeof payload.offset === 'number' && payload.offset >= 0 ? payload.offset : 0;
  }
  try {
    // Validate path to prevent traversal attacks
    const validation = validatePath(filePath);
    if (!validation.valid) {
      console.error('[SECURITY] Invalid file path:', validation.error);
      return;
    }
    if (!isPathAccessible(validation.resolved)) {
      return;
    }
    const stat = fs.statSync(validation.resolved);
    if (stat.size > MAX_FILE_SIZE) return;
    currentFile = validation.resolved;
    if (/\.pdf$/i.test(validation.resolved)) {
      // PDFs are opened in the rendered PDF viewer tab, never read as UTF-8.
      mainWindow.webContents.send('open-pdf-file', validation.realPath || validation.resolved);
      return;
    }
    if (isOfficePreviewPath(validation.resolved)) {
      // Office files open in the built-in structured preview instead of being
      // misread as UTF-8 text.
      openOfficePreviewForPath(validation.realPath || validation.resolved);
      return;
    }
    const content = fs.readFileSync(validation.resolved, 'utf-8');
    mainWindow.webContents.send('file-opened', {
      path: validation.resolved,
      content,
      offset,
    });
  } catch (err) {
    console.error('open-file-path error:', err);
  }
});

// ============================================
// Git IPC Handlers
// ============================================
ipcMain.handle('git-status', async () => {
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.getStatus(dir);
});
ipcMain.handle('git-stage', async (event, { files }) => {
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.stage(dir, files);
});
ipcMain.handle('git-stage-hunk', async (event, { patch } = {}) => {
  if (!isMainWindowSender(event)) return { error: 'Unauthorized sender' };
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.stageHunk(dir, patch);
});
ipcMain.handle('git-discard-hunk', async (event, { patch } = {}) => {
  if (!isMainWindowSender(event)) return { error: 'Unauthorized sender' };
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.discardHunk(dir, patch);
});
ipcMain.handle('git-commit', async (event, { message }) => {
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.commit(dir, message);
});
ipcMain.handle('git-log', async () => {
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.log(dir);
});
ipcMain.handle('git-diff', async (event, { file, againstHead } = {}) => {
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.diff(dir, file, againstHead);
});
ipcMain.handle('git-branches', async () => {
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.branches(dir);
});
ipcMain.handle('git-checkout', async (event, { name, isNew } = {}) => {
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.checkoutBranch(dir, name, isNew);
});
ipcMain.handle('git-push', async () => {
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.push(dir);
});
ipcMain.handle('git-pull', async () => {
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.pull(dir);
});
ipcMain.handle('git-conflicts', async () => {
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.listConflicts(dir);
});
ipcMain.handle('git-resolve-conflict', async (event, { file, strategy } = {}) => {
  if (!isMainWindowSender(event)) return { error: 'Unauthorized sender' };
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.resolveConflict(dir, file, strategy);
});
ipcMain.handle('git-log-graph', async (event, { maxCount } = {}) => {
  const dir = currentFile ? path.dirname(currentFile) : process.cwd();
  return GitOperations.logGraph(dir, Number.isInteger(maxCount) ? maxCount : 20);
});

// ============================================
// Snippets IPC Handlers
// ============================================
const snippetsPath = path.join(app.getPath('userData'), 'snippets.json');
function loadSnippets() {
  try {
    if (fs.existsSync(snippetsPath)) {
      return JSON.parse(fs.readFileSync(snippetsPath, 'utf-8'));
    }
  } catch (err) {
    console.error('Failed to load snippets:', err);
  }
  return [];
}
function saveSnippetsFile(snippets) {
  fs.writeFileSync(snippetsPath, JSON.stringify(snippets, null, 2));
}
ipcMain.handle('get-snippets', async () => loadSnippets());
ipcMain.handle('save-snippet', async (event, snippet) => {
  const snippets = loadSnippets();
  const existing = snippets.findIndex((s) => s.id === snippet.id);
  if (existing >= 0) snippets[existing] = snippet;
  else snippets.push(snippet);
  saveSnippetsFile(snippets);
  return snippets;
});
ipcMain.handle('delete-snippet', async (event, id) => {
  const snippets = loadSnippets().filter((s) => s.id !== id);
  saveSnippetsFile(snippets);
  return snippets;
});

// ============================================
// Code Execution (REPL) IPC Handler
// ============================================
ipcMain.handle('execute-code', async (event, { code, language }) => {
  if (!isMainWindowSender(event)) throw new Error('Unauthorized sender');
  const timeout = 10000;
  return new Promise((resolve) => {
    let cmd, args;
    if (language === 'javascript' || language === 'js') {
      cmd = 'node';
      args = ['-e', code];
    } else if (language === 'python' || language === 'py') {
      cmd = process.platform === 'win32' ? 'python' : 'python3';
      args = ['-c', code];
    } else if (language === 'bash' || language === 'sh') {
      cmd = process.platform === 'win32' ? 'cmd' : 'bash';
      args = process.platform === 'win32' ? ['/c', code] : ['-c', code];
    } else {
      resolve({
        error: `Unsupported language: ${language}`,
      });
      return;
    }
    execFile(
      cmd,
      args,
      {
        timeout,
        maxBuffer: 1024 * 1024,
      },
      (err, stdout, stderr) => {
        resolve({
          stdout: stdout || '',
          stderr: stderr || '',
          error: err?.killed ? 'Execution timed out (10s limit)' : err?.message || null,
        });
      }
    );
  });
});

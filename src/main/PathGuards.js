'use strict';

/**
 * Pure path and URL validation guards shared by main-process IPC handlers.
 *
 * Kept electron-free so they can be unit-tested directly under Node.
 *
 * @module PathGuards
 */

const path = require('path');
const os = require('os');
const fs = require('fs');

const ALLOWED_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

// Sensitive locations that must never be read/written through renderer IPC,
// even if the renderer was compromised. Directories are matched on a path
// boundary so `/etc-backup` is not confused with `/etc`.
const BLOCKED_UNIX_PATHS = [
  '/etc',
  '/root',
  '/proc',
  '/sys',
  '/dev',
  '/boot',
  '/System',
  '/private/etc',
  '/Library/Keychains',
  '/var/root',
  '/bin',
  '/sbin',
  '/usr/bin',
  '/usr/sbin',
];
const BLOCKED_WINDOWS_PATHS = [
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
  'C:\\ProgramData',
  'C:\\System Volume Information',
];
const BLOCKED_HOME_DIRS = ['.ssh', '.gnupg', '.aws', '.kube', '.docker', '.config/gcloud'];

/**
 * True when `ext` is an allowed image extension (case-insensitive).
 * Accepts bare extensions only (no leading dot, path separators, or nulls).
 */
function isValidImageExt(ext) {
  if (typeof ext !== 'string') return false;
  if (ext.includes('\0') || ext.includes('/') || ext.includes('\\')) return false;
  return ALLOWED_IMAGE_EXTENSIONS.has(ext.trim().toLowerCase());
}

/** Return the normalised lowercase extension, or null when invalid. */
function normalizeImageExt(ext) {
  if (!isValidImageExt(ext)) return null;
  return ext.trim().toLowerCase();
}

/**
 * True when `name` is a safe single template file name.
 * Rejects path separators, any `..` sequence, null bytes, and absolute paths.
 */
function isValidTemplateName(name) {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.includes('\0')) return false;
  if (trimmed.includes('/') || trimmed.includes('\\')) return false;
  if (trimmed.includes('..')) return false;
  if (trimmed === '.') return false;
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed)) return false;
  return true;
}

/**
 * Resolve `name` inside `baseDir` and return the absolute path only when the
 * result stays strictly within `baseDir`; otherwise return null.
 */
function safeJoinWithin(baseDir, name) {
  if (typeof baseDir !== 'string' || baseDir.length === 0) return null;
  if (typeof name !== 'string' || name.length === 0) return null;
  if (baseDir.includes('\0') || name.includes('\0')) return null;
  if (name.includes('\\')) return null;
  if (path.isAbsolute(name) || /^[a-zA-Z]:/.test(name)) return null;

  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, name);
  if (resolved === resolvedBase) return null;
  const prefix = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep;
  if (!resolved.startsWith(prefix)) return null;
  return resolved;
}

/** True when `url` parses and uses an explicitly allowed external scheme. */
function isAllowedExternalUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol);
}

/**
 * Resolve symlinks on the longest existing prefix of `filePath`. The target
 * itself may not exist yet (new files/directories), so we walk up to the
 * nearest existing ancestor, canonicalise that, and re-append the tail.
 * Falls back to the lexical absolute path on unexpected errors.
 *
 * @param {string} filePath
 * @param {{ realpathSync?: Function }} [fsImpl]
 * @returns {string|null}
 */
function canonicalPath(filePath, fsImpl = fs, pathImpl = path) {
  if (typeof filePath !== 'string' || filePath.length === 0) return null;
  if (filePath.includes('\0')) return null;
  let lexical;
  try {
    lexical = pathImpl.resolve(filePath);
  } catch {
    return null;
  }
  if (!fsImpl || typeof fsImpl.realpathSync !== 'function') return lexical;
  let current = lexical;
  const tail = [];
  for (;;) {
    try {
      const real = fsImpl.realpathSync(current);
      return tail.length ? pathImpl.resolve(real, ...tail) : pathImpl.resolve(real);
    } catch (err) {
      const code = err && err.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return lexical;
      const parent = pathImpl.dirname(current);
      if (parent === current) return lexical;
      tail.unshift(pathImpl.basename(current));
      current = parent;
    }
  }
}

function normalizeForCompare(p, platform) {
  // Use the path flavour for the requested platform rather than the host's so
  // platform-specific block lists behave consistently on every OS (and tests
  // can exercise Unix and Windows rules from either host).
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const resolved = pathImpl.resolve(String(p));
  if (platform === 'win32') {
    return resolved.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  }
  return resolved.replace(/\/+$/, '');
}

function pathHasRoot(candidate, root, sep) {
  if (!root) return false;
  return candidate === root || candidate.startsWith(root + sep);
}

/**
 * True when `resolvedPath` points at a blocked system or credential location.
 * Accepts options for tests (`platform`, `homeDir`).
 *
 * @param {string} resolvedPath
 * @param {{ platform?: string, homeDir?: string }} [options]
 * @returns {boolean}
 */
function isBlockedPath(resolvedPath, options = {}) {
  if (typeof resolvedPath !== 'string' || resolvedPath.length === 0) return true;
  if (resolvedPath.includes('\0')) return true;
  const platform = options.platform || process.platform;
  const sep = platform === 'win32' ? '\\' : '/';
  let candidate;
  try {
    candidate = normalizeForCompare(resolvedPath, platform);
  } catch {
    return true;
  }
  const roots =
    platform === 'win32'
      ? BLOCKED_WINDOWS_PATHS.map((p) => normalizeForCompare(p, platform))
      : BLOCKED_UNIX_PATHS.map((p) => normalizeForCompare(p, platform));
  if (roots.some((root) => pathHasRoot(candidate, root, sep))) return true;

  const homeDir = options.homeDir !== undefined ? options.homeDir : os.homedir();
  if (homeDir) {
    const pathImpl = platform === 'win32' ? path.win32 : path.posix;
    for (const dir of BLOCKED_HOME_DIRS) {
      const blocked = normalizeForCompare(pathImpl.join(homeDir, dir), platform);
      if (pathHasRoot(candidate, blocked, sep)) return true;
    }
  }
  return false;
}

/**
 * True when `candidate` is strictly inside `baseDir` after lexical resolution
 * (equivalent to path.relative without substring-prefix bypasses).
 */
function isWithinDir(baseDir, candidate) {
  if (typeof baseDir !== 'string' || typeof candidate !== 'string') return false;
  if (baseDir.includes('\0') || candidate.includes('\0')) return false;
  try {
    const rel = path.relative(path.resolve(baseDir), path.resolve(candidate));
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

/**
 * Ensure a user-chosen save path carries a file extension when none was typed.
 * The native save dialog's `filters` are only a suggestion on several Linux
 * and Windows builds, so a user-entered bare name (e.g. "report") can be
 * written without any extension. Existing extensions are never replaced.
 *
 * @param {string} filePath
 * @param {string[]} [extensions] allowed extensions (with or without leading dot)
 * @param {string} [fallbackExt] preferred extension when the path has none
 * @returns {string}
 */
function ensureFileExtension(filePath, extensions = [], fallbackExt = '') {
  if (typeof filePath !== 'string' || filePath.length === 0) return filePath;
  const allowed = (Array.isArray(extensions) ? extensions : [])
    .map((ext) =>
      String(ext || '')
        .trim()
        .replace(/^\./, '')
        .toLowerCase()
    )
    .filter((ext) => ext && ext !== '*');
  const fallbackRaw = String(fallbackExt || allowed[0] || '')
    .trim()
    .replace(/^\./, '')
    .toLowerCase();
  if (!fallbackRaw) return filePath;
  if (allowed.includes(fallbackRaw)) {
    // fine, use the full allowed list for the has-extension check
  } else {
    allowed.push(fallbackRaw);
  }
  const lower = filePath.toLowerCase();
  if (allowed.some((ext) => lower.endsWith(`.${ext}`))) return filePath;
  // Check the basename for any extension (including one the user typed).
  const basename = filePath.split(/[\\/]/).pop() || '';
  if (/^.+\.[^./\\]+$/.test(basename)) {
    // A different extension was typed explicitly; do not clobber it unless it
    // is the expected format that the save filter missed.
    return filePath;
  }
  return `${filePath}.${fallbackRaw}`;
}

module.exports = {
  ALLOWED_IMAGE_EXTENSIONS,
  ALLOWED_EXTERNAL_PROTOCOLS,
  BLOCKED_UNIX_PATHS,
  BLOCKED_WINDOWS_PATHS,
  BLOCKED_HOME_DIRS,
  isValidImageExt,
  normalizeImageExt,
  isValidTemplateName,
  safeJoinWithin,
  isAllowedExternalUrl,
  canonicalPath,
  isBlockedPath,
  isWithinDir,
  ensureFileExtension,
};

'use strict';

/**
 * Pure path and URL validation guards shared by main-process IPC handlers.
 *
 * Kept electron-free so they can be unit-tested directly under Node.
 *
 * @module PathGuards
 */

const path = require('path');

const ALLOWED_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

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

module.exports = {
  ALLOWED_IMAGE_EXTENSIONS,
  ALLOWED_EXTERNAL_PROTOCOLS,
  isValidImageExt,
  normalizeImageExt,
  isValidTemplateName,
  safeJoinWithin,
  isAllowedExternalUrl,
};

/**
 * Custom FIGlet font manager — pure module, injectable fs/path.
 *
 * Manages user-imported `.flf` / `.tlf` FIGlet font files inside a caller-
 * supplied directory (the app passes a userData subfolder). Every filesystem
 * entry point validates containment so a crafted id/name can never escape the
 * directory:
 *
 *   listCustomFonts({ dir, fsImpl, pathImpl })      → [{ id, name, path, size }]
 *   importFont({ sourcePath, dir, name?, overwrite?, fsImpl, pathImpl })
 *                                                   → { success, font } | { success: false, error, message }
 *   deleteCustomFont({ id|name, dir, fsImpl, pathImpl })
 *                                                   → { success } | { success: false, error, message }
 *   getCustomFontContent({ id, dir, fsImpl, pathImpl })
 *                                                   → { success, content, font } | { success: false, error, message }
 *   validateFigletHeader(content)                   → { ok, ... } | { ok: false, error, message }
 *
 * @module AsciiFontManager
 */
'use strict';

const nodeFs = require('fs');
const nodePath = require('path');

const MAX_FONT_SIZE = 2 * 1024 * 1024; // 2 MB
const ALLOWED_EXTENSIONS = Object.freeze(['.flf', '.tlf']);
const FIGLET_SIGNATURES = Object.freeze(['flf2a', 'tlf2a']);
const MAX_NAME_LENGTH = 64;

function _fs(fsImpl) {
  return fsImpl || nodeFs;
}

function _path(pathImpl) {
  return pathImpl || nodePath;
}

function _error(error, message) {
  return { success: false, error, message };
}

/**
 * True when `target` resolves to a path strictly inside `dir` (not `dir`
 * itself, not a sibling sharing a prefix).
 */
function isPathInside(dir, target, pathImpl) {
  const path = _path(pathImpl);
  if (typeof dir !== 'string' || !dir || typeof target !== 'string' || !target) return false;
  const root = path.resolve(dir);
  const candidate = path.resolve(target);
  const rel = path.relative(root, candidate);
  if (!rel || rel === '..' || path.isAbsolute(rel)) return false;
  const sep = path.sep || nodePath.sep;
  return rel !== `..${sep}` && !rel.startsWith(`..${sep}`);
}

/** Strip control characters and path separators from a display name. */
function sanitizeFontName(name) {
  return String(name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .trim();
}

/** Turn a display name into a safe, lowercase filename stem. */
function slugifyFontName(name) {
  const source = sanitizeFontName(name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
  const slug = source
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/[-_.]{2,}/g, '-')
    .replace(/^[-_.]+/, '')
    .replace(/[-_.]+$/, '')
    .toLowerCase()
    .slice(0, MAX_NAME_LENGTH)
    .replace(/[-_.]+$/, '');
  return slug || 'font';
}

/** Derive a readable label from a font filename stem. */
function displayNameFromStem(stem) {
  const cleaned = String(stem || '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Custom Font';
  return cleaned.replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Validate the first line of a FIGlet font file (`flf2a` / `tlf2a`).
 * @returns {{ ok: true, signature: string, hardBlank: string, height: number,
 *   baseline: number, maxLength: number, commentLines: number } |
 *   { ok: false, error: string, message: string }}
 */
function validateFigletHeader(content) {
  if (typeof content !== 'string' || content.length === 0) {
    return { ok: false, error: 'INVALID_FONT', message: 'Font file is empty' };
  }
  const firstLine = content.split(/\r?\n/, 1)[0] || '';
  if (firstLine.length < 6 || !FIGLET_SIGNATURES.includes(firstLine.slice(0, 5))) {
    return {
      ok: false,
      error: 'INVALID_FONT',
      message: 'Missing FIGlet signature line (expected flf2a or tlf2a)',
    };
  }
  const fields = firstLine.trim().split(/\s+/);
  const height = Number(fields[1]);
  const baseline = Number(fields[2]);
  const maxLength = Number(fields[3]);
  const oldLayout = Number(fields[4]);
  const commentLines = Number(fields[5]);
  const numbers = [height, baseline, maxLength, oldLayout, commentLines];
  if (
    !numbers.every(Number.isFinite) ||
    !Number.isInteger(height) ||
    !Number.isInteger(commentLines) ||
    height < 1 ||
    baseline < 0 ||
    maxLength < 0 ||
    commentLines < 0
  ) {
    return {
      ok: false,
      error: 'INVALID_FONT',
      message: 'FIGlet header contains invalid values',
    };
  }
  return {
    ok: true,
    signature: firstLine.slice(0, 5),
    hardBlank: firstLine[5],
    height,
    baseline,
    maxLength,
    commentLines,
  };
}

function _exists(fs, target) {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Scan the custom font directory for `.flf` / `.tlf` regular files.
 * Missing/unreadable directories yield an empty list.
 */
function listCustomFonts({ dir, fsImpl, pathImpl } = {}) {
  const fs = _fs(fsImpl);
  const path = _path(pathImpl);
  if (typeof dir !== 'string' || !dir) return [];
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (typeof name !== 'string' || name.startsWith('.')) continue;
    if (/[\u0000-\u001f\u007f]/.test(name)) continue;
    const ext = path.extname(name).toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) continue;
    const fullPath = path.join(dir, name);
    if (!isPathInside(dir, fullPath, path)) continue;
    let stat;
    try {
      stat = fs.lstatSync(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const stem = path.basename(name, path.extname(name));
    if (!stem || stem.includes('..')) continue;
    out.push({
      id: stem,
      name: displayNameFromStem(stem),
      path: fullPath,
      size: stat.size,
    });
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

/**
 * Copy a validated FIGlet font file into the custom font directory.
 * Traversal/control characters in `name` are stripped; conflicts get a
 * numeric suffix unless `overwrite` is true.
 */
function importFont({ sourcePath, dir, name, overwrite = false, fsImpl, pathImpl } = {}) {
  const fs = _fs(fsImpl);
  const path = _path(pathImpl);

  if (typeof dir !== 'string' || !dir) {
    return _error('INVALID_PATH', 'A custom font directory is required');
  }
  if (typeof sourcePath !== 'string' || !sourcePath) {
    return _error('MISSING_SOURCE', 'A source font file is required');
  }

  let stat;
  try {
    stat = fs.statSync(sourcePath);
  } catch (err) {
    return _error(
      'MISSING_SOURCE',
      `Font file not found: ${err && err.message ? err.message : sourcePath}`
    );
  }
  if (!stat.isFile()) {
    return _error('NOT_A_FILE', 'The selected path is not a file');
  }

  const ext = path.extname(sourcePath).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    return _error('INVALID_EXTENSION', 'Only .flf and .tlf FIGlet fonts can be imported');
  }
  if (stat.size <= 0) {
    return _error('EMPTY_FILE', 'Font file is empty');
  }
  if (stat.size > MAX_FONT_SIZE) {
    return _error('FILE_TOO_LARGE', `Font file exceeds the ${MAX_FONT_SIZE}-byte limit`);
  }

  let content;
  try {
    content = fs.readFileSync(sourcePath, 'utf8');
  } catch (err) {
    return _error(
      'IO_ERROR',
      `Could not read font file: ${err && err.message ? err.message : err}`
    );
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_FONT_SIZE) {
    return _error('FILE_TOO_LARGE', `Font file exceeds the ${MAX_FONT_SIZE}-byte limit`);
  }
  const validation = validateFigletHeader(content);
  if (!validation.ok) return _error(validation.error, validation.message);

  const sourceStem = path.basename(sourcePath, path.extname(sourcePath));
  const requestedName =
    typeof name === 'string' && sanitizeFontName(name)
      ? sanitizeFontName(name)
      : displayNameFromStem(sourceStem);
  const displayName = sanitizeFontName(requestedName) || 'Custom Font';
  const baseSlug = slugifyFontName(displayName);

  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    return _error(
      'IO_ERROR',
      `Could not create font directory: ${err && err.message ? err.message : err}`
    );
  }

  const resolvedDir = path.resolve(dir);
  let target = path.resolve(resolvedDir, `${baseSlug}${ext}`);
  if (!isPathInside(resolvedDir, target, path)) {
    return _error('INVALID_PATH', 'Resolved font path escapes the custom font directory');
  }

  let finalSlug = baseSlug;
  if (_exists(fs, target)) {
    if (overwrite) {
      let targetStat = null;
      try {
        targetStat = fs.lstatSync(target);
      } catch {
        targetStat = null;
      }
      if (!targetStat || !targetStat.isFile()) {
        return _error('INVALID_PATH', 'Refusing to overwrite a non-regular file');
      }
    } else {
      let found = false;
      for (let i = 2; i <= 999; i++) {
        const candidateSlug = `${baseSlug}-${i}`;
        const candidate = path.resolve(resolvedDir, `${candidateSlug}${ext}`);
        if (!isPathInside(resolvedDir, candidate, path)) break;
        if (!_exists(fs, candidate)) {
          finalSlug = candidateSlug;
          target = candidate;
          found = true;
          break;
        }
      }
      if (!found) {
        return _error('CONFLICT', 'Too many fonts with the same name');
      }
    }
  }

  if (!isPathInside(resolvedDir, target, path)) {
    return _error('INVALID_PATH', 'Resolved font path escapes the custom font directory');
  }

  try {
    fs.writeFileSync(target, content, 'utf8');
  } catch (err) {
    return _error(
      'IO_ERROR',
      `Could not write font file: ${err && err.message ? err.message : err}`
    );
  }

  return {
    success: true,
    font: {
      id: finalSlug,
      name: displayNameFromStem(finalSlug),
      path: target,
      size: Buffer.byteLength(content, 'utf8'),
    },
  };
}

function _safeStem(value, path) {
  if (typeof value !== 'string') return null;
  let trimmed = value.trim();
  if (!trimmed || /[\\/\u0000-\u001f\u007f]/.test(trimmed)) return null;
  const ext = path.extname(trimmed).toLowerCase();
  if (ALLOWED_EXTENSIONS.includes(ext)) trimmed = path.basename(trimmed, path.extname(trimmed));
  if (!trimmed || trimmed === '.' || trimmed === '..' || trimmed.includes('..')) return null;
  return trimmed;
}

/**
 * Delete a custom font by id or display name. Only files discovered inside
 * `dir` are ever unlinked.
 */
function deleteCustomFont({ id, name, dir, fsImpl, pathImpl } = {}) {
  const fs = _fs(fsImpl);
  const path = _path(pathImpl);
  if (typeof dir !== 'string' || !dir) {
    return _error('INVALID_PATH', 'A custom font directory is required');
  }
  if (id === undefined && name === undefined) {
    return _error('INVALID_REQUEST', 'Provide a font id or name to delete');
  }

  const entries = listCustomFonts({ dir, fsImpl: fs, pathImpl: path });
  let entry = null;
  if (id !== undefined) {
    const stem = _safeStem(id, path);
    if (!stem) return _error('INVALID_PATH', 'Invalid font id');
    entry = entries.find((e) => e.id === stem) || null;
  } else {
    const display = sanitizeFontName(name);
    if (!display) return _error('INVALID_PATH', 'Invalid font name');
    const slug = slugifyFontName(display);
    entry =
      entries.find(
        (e) => e.id === slug || e.id === display || e.name.toLowerCase() === display.toLowerCase()
      ) || null;
  }
  if (!entry) {
    return _error('NOT_FOUND', 'Custom font not found');
  }
  if (!isPathInside(dir, entry.path, path)) {
    return _error('INVALID_PATH', 'Font path escapes the custom font directory');
  }
  try {
    fs.unlinkSync(entry.path);
  } catch (err) {
    return _error(
      'IO_ERROR',
      `Could not delete font file: ${err && err.message ? err.message : err}`
    );
  }
  return { success: true, deleted: entry };
}

/** Read a custom font's text content by id. */
function getCustomFontContent({ id, dir, fsImpl, pathImpl } = {}) {
  const fs = _fs(fsImpl);
  const path = _path(pathImpl);
  if (typeof dir !== 'string' || !dir) {
    return _error('INVALID_PATH', 'A custom font directory is required');
  }
  const stem = _safeStem(id, path);
  if (!stem) return _error('INVALID_PATH', 'Invalid font id');

  const entries = listCustomFonts({ dir, fsImpl: fs, pathImpl: path });
  const entry = entries.find((e) => e.id === stem);
  if (!entry) {
    return _error('NOT_FOUND', `Custom font "${id}" was not found`);
  }
  if (!isPathInside(dir, entry.path, path)) {
    return _error('INVALID_PATH', 'Font path escapes the custom font directory');
  }
  if (entry.size > MAX_FONT_SIZE) {
    return _error('FILE_TOO_LARGE', `Font file exceeds the ${MAX_FONT_SIZE}-byte limit`);
  }
  try {
    const content = fs.readFileSync(entry.path, 'utf8');
    return { success: true, content, font: entry };
  } catch (err) {
    return _error(
      'IO_ERROR',
      `Could not read font file: ${err && err.message ? err.message : err}`
    );
  }
}

module.exports = {
  MAX_FONT_SIZE,
  ALLOWED_EXTENSIONS,
  validateFigletHeader,
  sanitizeFontName,
  slugifyFontName,
  isPathInside,
  listCustomFonts,
  importFont,
  deleteCustomFont,
  getCustomFontContent,
};

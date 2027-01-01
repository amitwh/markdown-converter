/**
 * Figlet adapter — lazy-loads the figlet package and caches the font list.
 *
 * The figlet npm package ships ~400 fonts. Lazy-loading on first
 * `generateFiglet` / `listFigletFonts` call keeps app startup fast. If
 * `require('figlet')` itself fails (corrupt install), the adapter reports
 * the system as unavailable instead of crashing.
 *
 * Custom FIGlet fonts (`.flf` / `.tlf` files) are optional: callers pass
 * `customFontsDir` (a userData directory managed by AsciiFontManager) or an
 * inline `customFonts` list of `{ id, name, content }`. Without either, the
 * adapter behaves exactly as before. Custom fonts are registered with
 * figlet under a namespaced `custom:<id>` name so they can never overwrite a
 * bundled font.
 *
 * @module AsciiArt.figlet-adapter
 */
'use strict';

const FontManager = require('./AsciiFontManager');

class AsciiArtFigletError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'AsciiArtFigletError';
    this.cause = cause;
  }
}

let _figlet = undefined; // undefined = not yet attempted; null = failed
let _figletFonts = undefined; // undefined = not yet listed
let _registeredCustomFonts = new Map(); // cacheKey -> { size, name }

function loadFiglet() {
  if (_figlet !== undefined) return _figlet;
  try {
    _figlet = require('figlet');
  } catch {
    _figlet = null;
  }
  return _figlet;
}

function listFigletFonts() {
  const f = loadFiglet();
  if (!f) return [];
  if (_figletFonts === undefined) {
    try {
      _figletFonts = f.fontsSync();
    } catch {
      _figletFonts = [];
    }
  }
  return _figletFonts.slice();
}

function _customCacheKey(dir, id) {
  return `${dir || 'inline'}|${id}`;
}

/** Small FNV-1a fingerprint so cache hits notice changed font content. */
function _fingerprint(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${text.length}:${hash >>> 0}`;
}

/**
 * Validate + register custom fonts with figlet so `textSync` can render them.
 *
 * @param {object} [options]
 * @param {string} [options.dir] Directory holding `.flf`/`.tlf` files.
 * @param {Array<{ id: string, name?: string, content: string }>} [options.fonts]
 *   Inline font definitions (used instead of reading `dir`).
 * @param {object} [options.fsImpl] Injectable fs implementation.
 * @param {object} [options.pathImpl] Injectable path implementation.
 * @returns {Array<{ id: string, name: string, figletName: string, path?: string, size: number }>}
 */
function registerCustomFonts({ dir, fonts, fsImpl, pathImpl } = {}) {
  const f = loadFiglet();
  if (!f || typeof f.parseFont !== 'function') return [];

  const candidates = [];
  if (Array.isArray(fonts)) {
    for (const item of fonts) {
      if (!item || typeof item !== 'object') continue;
      const id = item.id || item.name;
      if (typeof id !== 'string' || !id || typeof item.content !== 'string') continue;
      candidates.push({
        id,
        name: typeof item.name === 'string' && item.name ? item.name : id,
        content: item.content,
        path: item.path,
        size: Buffer.byteLength(item.content, 'utf8'),
      });
    }
  } else if (typeof dir === 'string' && dir) {
    let entries = [];
    try {
      entries = FontManager.listCustomFonts({ dir, fsImpl, pathImpl });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      const result = FontManager.getCustomFontContent({
        id: entry.id,
        dir,
        fsImpl,
        pathImpl,
      });
      if (!result.success) continue;
      candidates.push({
        id: entry.id,
        name: entry.name,
        content: result.content,
        path: entry.path,
        size: entry.size,
      });
    }
  } else {
    return [];
  }

  const out = [];
  for (const candidate of candidates) {
    const validation = FontManager.validateFigletHeader(candidate.content);
    if (!validation.ok) continue;
    const cacheKey = _customCacheKey(dir, candidate.id);
    const cached = _registeredCustomFonts.get(cacheKey);
    const fingerprint = _fingerprint(candidate.content);
    const figletName = `custom:${candidate.id}`;
    if (!cached || cached.fingerprint !== fingerprint) {
      try {
        f.parseFont(figletName, candidate.content);
      } catch {
        _registeredCustomFonts.delete(cacheKey);
        continue;
      }
      _registeredCustomFonts.set(cacheKey, {
        fingerprint,
        name: candidate.name,
      });
    }
    out.push({
      id: candidate.id,
      name: candidate.name,
      figletName,
      path: candidate.path,
      size: candidate.size,
    });
  }
  return out;
}

function _resolveCustomFontName(font, customOpts) {
  const hasCustom =
    customOpts &&
    (typeof customOpts.customFontsDir === 'string' && customOpts.customFontsDir
      ? true
      : Array.isArray(customOpts.customFonts));
  if (!hasCustom) return font;
  const custom = registerCustomFonts({
    dir: customOpts.customFontsDir,
    fonts: customOpts.customFonts,
    fsImpl: customOpts.fsImpl,
    pathImpl: customOpts.pathImpl,
  });
  const match = custom.find(
    (entry) =>
      entry.id === font ||
      entry.figletName === font ||
      entry.name === font ||
      `figlet:${entry.id}` === font
  );
  return match ? match.figletName : font;
}

/**
 * Render text with a figlet font. Optional fourth argument enables custom
 * fonts (`{ customFontsDir, customFonts, fsImpl, pathImpl }`).
 */
function generateFiglet(text, font, options = {}, customOpts = {}) {
  const f = loadFiglet();
  if (!f) {
    throw new AsciiArtFigletError('figlet is not available');
  }
  const resolvedFont = _resolveCustomFontName(font, customOpts);
  try {
    return f.textSync(String(text ?? ''), { ...options, font: resolvedFont });
  } catch (err) {
    throw new AsciiArtFigletError(`figlet render failed for font "${font}": ${err.message}`, err);
  }
}

// Test-only cache reset; not used at runtime.
function _resetCache() {
  _figlet = undefined;
  _figletFonts = undefined;
  _registeredCustomFonts = new Map();
}

module.exports = {
  AsciiArtFigletError,
  loadFiglet,
  listFigletFonts,
  registerCustomFonts,
  generateFiglet,
  _resetCache,
};

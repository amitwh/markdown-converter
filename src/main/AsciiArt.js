/**
 * ASCII art orchestrator — pure module.
 *
 * Public API:
 *   - generate({ text, font, options, customFontsDir?, customFonts?, fsImpl?, pathImpl? }) → string
 *   - listFonts({ customFontsDir?, customFonts?, fsImpl?, pathImpl? })
 *       → [{ id, label, kind, sample, custom?, category? }]
 *   - getFontMeta(id, { customFontsDir?, customFonts?, fsImpl?, pathImpl? })
 *       → { kind, height?, supportedChars?, custom? } | null
 *   - listTemplateCategories() → [{ id, label, templates }]
 *
 * `font` is a single string that namespaces each backend:
 *   - bare id ('standard', 'big', 'isometric1', ...)           → hand-coded
 *   - 'template:<name>'                                        → templates
 *   - 'figlet:<font>'                                          → lazy figlet
 *
 * Custom FIGlet fonts are optional: pass `customFontsDir` (a directory of
 * user-imported .flf/.tlf files) or an inline `customFonts` array of
 * `{ id, name, content }`. With no custom source the default output and font
 * listing are unchanged.
 *
 * Pure: no Electron, no IPC; fs access goes through the injectable custom
 * font manager. Wired to main.js via ipcMain.handle.
 *
 * @module AsciiArt
 */
'use strict';

const { HAND_CODED_FONTS } = require('./AsciiArt.fonts');
const {
  getTemplate,
  getTemplateMeta,
  ASCII_TEMPLATES,
  TEMPLATE_CATEGORIES,
} = require('./AsciiArt.templates');
const FigletAdapter = require('./AsciiArt.figlet-adapter');

const SAMPLE_TEXT = 'HELLO';

function _renderHandCoded(text, fontId, options = {}) {
  const font = HAND_CODED_FONTS[fontId];
  if (!font) return null;
  const spacer = ' '.repeat(Math.max(0, Math.min(10, Number(options.spacing) || 0)));
  const blocks = String(text ?? '')
    .split('\n')
    .map((line) => {
      const upper = line.toUpperCase();
      const lines = Array(font.height).fill('');
      let columns = 0;
      for (const ch of upper) {
        const glyph = font.chars[ch] || font.chars[' '];
        for (let i = 0; i < font.height; i++) {
          lines[i] += (columns > 0 && spacer ? spacer : '') + glyph[i];
        }
        columns++;
      }
      return lines.join('\n');
    });
  return blocks.join('\n\n');
}

function _normalizeFigletOptions(options = {}) {
  const out = {};
  const width = Number(options.width);
  if (Number.isFinite(width) && width > 0) out.width = Math.min(400, Math.floor(width));
  if (options.horizontalLayout) out.horizontalLayout = options.horizontalLayout;
  if (options.verticalLayout) out.verticalLayout = options.verticalLayout;
  if (options.whitespaceBreak) out.whitespaceBreak = true;
  return out;
}

function _justify(text, justify) {
  if (justify !== 'center' && justify !== 'right') return text;
  const lines = text.split('\n');
  const width = lines.reduce((w, l) => Math.max(w, l.length), 0);
  return lines
    .map((l) => {
      const pad = width - l.length;
      if (pad <= 0) return l;
      if (justify === 'right') return ' '.repeat(pad) + l;
      const left = Math.floor(pad / 2);
      return ' '.repeat(left) + l + ' '.repeat(pad - left);
    })
    .join('\n');
}

function _hasCustomSource(opts) {
  return !!(opts && (opts.customFontsDir || Array.isArray(opts.customFonts)));
}

function _normalizeCustomFonts(entries) {
  const out = [];
  for (const entry of entries || []) {
    if (!entry) continue;
    let id;
    let name;
    if (typeof entry === 'string') {
      id = entry;
      name = entry;
    } else if (typeof entry === 'object') {
      id = entry.id || entry.name;
      name = entry.name || entry.id;
    }
    if (typeof id !== 'string' || !id) continue;
    const cleanId = id.startsWith('figlet:') ? id.slice('figlet:'.length) : id;
    if (!cleanId) continue;
    out.push({ id: cleanId, name: String(name || cleanId) });
  }
  return out;
}

function _resolveCustomFontEntries({ customFontsDir, customFonts, fsImpl, pathImpl } = {}) {
  if (Array.isArray(customFonts)) {
    return _normalizeCustomFonts(customFonts);
  }
  if (customFontsDir && typeof FigletAdapter.registerCustomFonts === 'function') {
    try {
      return _normalizeCustomFonts(
        FigletAdapter.registerCustomFonts({ dir: customFontsDir, fsImpl, pathImpl })
      );
    } catch {
      return [];
    }
  }
  return [];
}

function generate({ text, font, options, customFontsDir, customFonts, fsImpl, pathImpl } = {}) {
  const f = typeof font === 'string' && font ? font : 'standard';
  const opts = options || {};
  if (f.startsWith('template:')) {
    return getTemplate(f.slice('template:'.length));
  }
  if (f.startsWith('figlet:')) {
    const name = f.slice('figlet:'.length);
    const normalized = _normalizeFigletOptions(opts);
    const rendered = _hasCustomSource({ customFontsDir, customFonts })
      ? FigletAdapter.generateFiglet(String(text ?? ''), name, normalized, {
          customFontsDir,
          customFonts,
          fsImpl,
          pathImpl,
        })
      : FigletAdapter.generateFiglet(String(text ?? ''), name, normalized);
    return _justify(rendered, opts.justify);
  }
  const rendered = _renderHandCoded(text, f, opts);
  return rendered !== null ? rendered : _renderHandCoded(text, 'standard', opts);
}

function listFonts({ customFontsDir, customFonts, fsImpl, pathImpl } = {}) {
  const out = [];
  for (const [id] of Object.entries(HAND_CODED_FONTS)) {
    out.push({
      id,
      label: id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      kind: 'hand-coded',
      sample: _renderHandCoded(SAMPLE_TEXT, id),
    });
  }
  for (const name of FigletAdapter.listFigletFonts()) {
    out.push({
      id: `figlet:${name}`,
      label: `FIGlet · ${name}`,
      kind: 'figlet',
      sample: '',
    });
  }
  for (const custom of _resolveCustomFontEntries({
    customFontsDir,
    customFonts,
    fsImpl,
    pathImpl,
  })) {
    out.push({
      id: `figlet:${custom.id}`,
      label: `FIGlet · ${custom.name} (custom)`,
      kind: 'figlet',
      custom: true,
      sample: '',
    });
  }
  for (const name of Object.keys(ASCII_TEMPLATES)) {
    const meta = getTemplateMeta(name);
    out.push({
      id: `template:${name}`,
      label: `Template · ${name.replace(/-/g, ' ')}`,
      kind: 'template',
      category: meta ? meta.category : 'other',
      sample: ASCII_TEMPLATES[name],
    });
  }
  return out;
}

function getFontMeta(id, { customFontsDir, customFonts, fsImpl, pathImpl } = {}) {
  if (typeof id !== 'string' || !id) return null;
  if (id.startsWith('template:')) {
    return ASCII_TEMPLATES[id.slice('template:'.length)] ? { kind: 'template' } : null;
  }
  if (id.startsWith('figlet:')) {
    const name = id.slice('figlet:'.length);
    if (FigletAdapter.listFigletFonts().includes(name)) return { kind: 'figlet' };
    if (_hasCustomSource({ customFontsDir, customFonts })) {
      const custom = _resolveCustomFontEntries({
        customFontsDir,
        customFonts,
        fsImpl,
        pathImpl,
      });
      if (custom.some((entry) => entry.id === name)) {
        return { kind: 'figlet', custom: true };
      }
    }
    return null;
  }
  const font = HAND_CODED_FONTS[id];
  if (!font) return null;
  return {
    kind: 'hand-coded',
    height: font.height,
    supportedChars: Object.keys(font.chars),
  };
}

function listTemplateCategories() {
  return Object.entries(TEMPLATE_CATEGORIES).map(([id, meta]) => ({
    id,
    label: meta.label,
    templates: Array.isArray(meta.templates) ? meta.templates.slice() : [],
  }));
}

module.exports = { generate, listFonts, getFontMeta, listTemplateCategories };

/**
 * Rich text markdown extensions and sanitizer configuration.
 *
 * Pure CommonJS module with no DOM access at require time. Exports marked
 * inline extensions for ==highlight==, [text]{.red|color=#hex}, ~sub~, ^sup^
 * and ++underline++, plus the colour palette, validators, DOMPurify allowlist
 * and a style-sanitising hook installer.
 */

const COLOR_PALETTE = Object.freeze({
  red: '#e5461f',
  orange: '#d97706',
  yellow: '#b58900',
  green: '#16a34a',
  blue: '#2563eb',
  purple: '#7c3aed',
  gray: '#6b7280',
});

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const SAFE_COLOR_STYLE_RE = /^\s*color\s*:\s*(#[0-9a-f]{3}|#[0-9a-f]{6})\s*;?\s*$/i;

/**
 * True when `name` is one of the seven palette colour names (case-insensitive).
 * @param {string} name
 * @returns {boolean}
 */
function isValidColorName(name) {
  return (
    typeof name === 'string' &&
    Object.prototype.hasOwnProperty.call(COLOR_PALETTE, name.toLowerCase())
  );
}

/**
 * True for strict `#rgb` or `#rrggbb` hex colours (case-insensitive).
 * @param {string} hex
 * @returns {boolean}
 */
function isValidHexColor(hex) {
  return typeof hex === 'string' && HEX_COLOR_RE.test(hex);
}

/**
 * Normalise a colour specification from `[text]{spec}`.
 * Accepts `.red` (palette), `color=#e5461f` / `#abc` (hex), a bare palette
 * name, or a bare hex value. Returns `{ name }`, `{ hex }` (lower-cased), or
 * null when the spec is invalid.
 * @param {string} spec
 * @returns {{name: string}|{hex: string}|null}
 */
function normalizeColorSpec(spec) {
  if (typeof spec !== 'string') return null;
  const trimmed = spec.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('.')) {
    const name = trimmed.slice(1).toLowerCase();
    return isValidColorName(name) ? { name } : null;
  }

  if (/^color=/i.test(trimmed)) {
    const hex = trimmed.slice(6).trim().toLowerCase();
    return isValidHexColor(hex) ? { hex } : null;
  }

  if (trimmed.startsWith('#')) {
    const hex = trimmed.toLowerCase();
    return isValidHexColor(hex) ? { hex } : null;
  }

  const name = trimmed.toLowerCase();
  return isValidColorName(name) ? { name } : null;
}

// Inline construct regexes. Every element is anchored at the current source
// position by the tokenizer; `[^\n]` keeps constructs single-line.
const HIGHLIGHT_RE = /^==(?!=)((?:(?!==)[^\n])+?)==(?!=)/;
const COLOR_RE = /^\[([^\[\]\n]+)\]\{([^{}\n]+)\}/;
const SUB_RE = /^~(?!~)([^~\n]+?)~(?!~)/;
const SUP_RE = /^\^(?!\^)([^\^\n]+?)\^(?!\^)/;
const UNDERLINE_RE = /^\+\+([^+\n]+?)\+\+/;

function tokenizeInline(text, lexer) {
  const tokens = [];
  lexer.inlineTokens(text, tokens);
  return tokens;
}

// Image attribute syntax: ![alt](src){width=400 caption="text"}
const IMAGE_WITH_ATTRS_RE = /^!\[([^\]\n]*)\]\(((?:[^()\n]|\([^()\n]*\))*)\)\{([^{}\n]+)\}/;
const IMAGE_WIDTH_MIN = 16;
const IMAGE_WIDTH_MAX = 4000;

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseImageWidth(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= IMAGE_WIDTH_MIN && value <= IMAGE_WIDTH_MAX
      ? value
      : null;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isInteger(num) && num >= IMAGE_WIDTH_MIN && num <= IMAGE_WIDTH_MAX ? num : null;
}

/**
 * True when `value` is an integer width between 16 and 4000 (number or digits).
 * @param {string|number} value
 * @returns {boolean}
 */
function isValidImageWidth(value) {
  return parseImageWidth(value) !== null;
}

/**
 * Return `src` when it is a relative path, an http(s) URL or a data:image/
 * URI; return null for dangerous or unsupported schemes.
 * @param {string} value
 * @returns {string|null}
 */
function normalizeSafeImageSrc(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (!schemeMatch) return trimmed;
  const scheme = schemeMatch[1].toLowerCase();
  if (scheme === 'http' || scheme === 'https') return trimmed;
  if (scheme === 'data') {
    return /^data:image\/[a-z0-9.+-]+[;,]/i.test(trimmed) ? trimmed : null;
  }
  return null;
}

function parseImageDestination(rawDest) {
  let dest = typeof rawDest === 'string' ? rawDest.trim() : '';
  let title = null;
  const titleMatch = /^(\S+)\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\))$/.exec(dest);
  if (titleMatch) {
    dest = titleMatch[1];
    if (titleMatch[2] !== undefined) title = titleMatch[2];
    else if (titleMatch[3] !== undefined) title = titleMatch[3];
    else if (titleMatch[4] !== undefined) title = titleMatch[4];
  }
  if (dest.startsWith('<') && dest.endsWith('>')) dest = dest.slice(1, -1);
  return { src: dest, title };
}

function parseImageAttributes(attrString) {
  if (typeof attrString !== 'string') return null;
  const source = attrString.trim();
  if (source.length === 0) return null;
  const attrs = {};
  let hasValid = false;
  let index = 0;
  while (index < source.length) {
    while (index < source.length && /\s/.test(source[index])) index++;
    if (index >= source.length) break;
    if (source.startsWith('caption="', index)) {
      const start = index + 'caption="'.length;
      const end = source.indexOf('"', start);
      if (end === -1) return null;
      const caption = source.slice(start, end);
      if (caption.length > 0) {
        attrs.caption = caption;
        hasValid = true;
      }
      index = end + 1;
      continue;
    }
    const widthMatch = /^width=([^\s]+)/.exec(source.slice(index));
    if (widthMatch) {
      const width = parseImageWidth(widthMatch[1]);
      if (width !== null) {
        attrs.width = width;
        hasValid = true;
      }
      index += widthMatch[0].length;
      continue;
    }
    while (index < source.length && !/\s/.test(source[index])) index++;
  }
  return hasValid ? attrs : null;
}

function resolveImageAlt(token, parser) {
  if (token && Array.isArray(token.tokens) && parser && typeof parser.parseInline === 'function') {
    return parser.parseInline(token.tokens, parser.textRenderer);
  }
  if (token && typeof token.alt === 'string') return token.alt;
  if (token && typeof token.text === 'string') return token.text;
  return '';
}

/**
 * Render an image token to safe HTML: escaped alt/src/title/caption, optional
 * validated width, lazy/async loading, and a <figure> wrapper when a caption
 * is present. Dangerous src schemes are neutralised to escaped alt text.
 * @param {object} token
 * @returns {string}
 */
function renderImageToken(token = {}) {
  const srcValue = typeof token.src === 'string' ? token.src : token.href;
  const src = normalizeSafeImageSrc(srcValue);
  const alt =
    typeof token.alt === 'string' ? token.alt : typeof token.text === 'string' ? token.text : '';
  if (src === null) return escapeHtml(alt);

  const width = parseImageWidth(token.width);
  const parts = [`src="${escapeHtml(src)}"`, `alt="${escapeHtml(alt)}"`];
  if (typeof token.title === 'string' && token.title.length > 0) {
    parts.push(`title="${escapeHtml(token.title)}"`);
  }
  if (width !== null) parts.push(`width="${width}"`);
  parts.push('loading="lazy"', 'decoding="async"');
  const img = `<img ${parts.join(' ')}>`;

  const caption =
    typeof token.caption === 'string' && token.caption.length > 0 ? token.caption : null;
  if (caption !== null) {
    return `<figure class="mc-figure">${img}<figcaption>${escapeHtml(caption)}</figcaption></figure>`;
  }
  return img;
}

// Marked renderer hook for ALL image tokens (plain and rich-attr), giving
// every preview image lazy/async loading and safe src handling.
const richImageRenderer = {
  image(token) {
    const alt = resolveImageAlt(token, this && this.parser);
    return renderImageToken({
      href: token && token.href,
      src: token && token.src,
      title: token && token.title,
      alt,
      width: token && token.width,
      caption: token && token.caption,
    });
  },
};

const richExtensions = [
  {
    name: 'richImage',
    level: 'inline',
    start(src) {
      return src.match(/!\[/)?.index;
    },
    tokenizer(src) {
      const match = IMAGE_WITH_ATTRS_RE.exec(src);
      if (!match) return undefined;
      const attrs = parseImageAttributes(match[3]);
      if (!attrs) return undefined;
      const destination = parseImageDestination(match[2]);
      return {
        type: 'richImage',
        raw: match[0],
        href: destination.src,
        title: destination.title,
        text: match[1],
        tokens: tokenizeInline(match[1], this.lexer),
        width: attrs.width,
        caption: attrs.caption,
      };
    },
    renderer(token) {
      return richImageRenderer.image.call(this, token);
    },
  },
  {
    name: 'richColor',
    level: 'inline',
    start(src) {
      return src.match(/\[[^\[\]\n]+\]\{/)?.index;
    },
    tokenizer(src) {
      const match = COLOR_RE.exec(src);
      if (!match) return undefined;
      const colorSpec = normalizeColorSpec(match[2]);
      if (!colorSpec) return undefined;
      return {
        type: 'richColor',
        raw: match[0],
        text: match[1],
        colorSpec,
        tokens: tokenizeInline(match[1], this.lexer),
      };
    },
    renderer(token) {
      const inner = this.parser.parseInline(token.tokens || []);
      if (token.colorSpec && token.colorSpec.name) {
        return `<span class="mc-color mc-color-${token.colorSpec.name}">${inner}</span>`;
      }
      return `<span class="mc-color mc-color-custom" style="color:${token.colorSpec.hex}">${inner}</span>`;
    },
  },
  {
    name: 'richHighlight',
    level: 'inline',
    start(src) {
      return src.match(/==(?!=)/)?.index;
    },
    tokenizer(src, tokens) {
      const prev = tokens && tokens[tokens.length - 1];
      // Reject a delimiter run that continues a preceding '=' (e.g. `===`).
      if (prev && typeof prev.raw === 'string' && prev.raw.endsWith('=')) return undefined;
      const match = HIGHLIGHT_RE.exec(src);
      if (!match) return undefined;
      return {
        type: 'richHighlight',
        raw: match[0],
        text: match[1],
        tokens: tokenizeInline(match[1], this.lexer),
      };
    },
    renderer(token) {
      const inner = this.parser.parseInline(token.tokens || []);
      return `<mark class="mc-highlight">${inner}</mark>`;
    },
  },
  {
    name: 'richUnderline',
    level: 'inline',
    start(src) {
      return src.match(/\+\+/)?.index;
    },
    tokenizer(src) {
      const match = UNDERLINE_RE.exec(src);
      if (!match) return undefined;
      return {
        type: 'richUnderline',
        raw: match[0],
        text: match[1],
        tokens: tokenizeInline(match[1], this.lexer),
      };
    },
    renderer(token) {
      const inner = this.parser.parseInline(token.tokens || []);
      return `<u>${inner}</u>`;
    },
  },
  {
    name: 'richSuperscript',
    level: 'inline',
    start(src) {
      return src.match(/\^(?!\^)/)?.index;
    },
    tokenizer(src) {
      const match = SUP_RE.exec(src);
      if (!match) return undefined;
      return {
        type: 'richSuperscript',
        raw: match[0],
        text: match[1],
        tokens: tokenizeInline(match[1], this.lexer),
      };
    },
    renderer(token) {
      const inner = this.parser.parseInline(token.tokens || []);
      return `<sup>${inner}</sup>`;
    },
  },
  {
    name: 'richSubscript',
    level: 'inline',
    start(src) {
      return src.match(/(?<!~)~(?!~)/)?.index;
    },
    tokenizer(src) {
      const match = SUB_RE.exec(src);
      if (!match) return undefined;
      return {
        type: 'richSubscript',
        raw: match[0],
        text: match[1],
        tokens: tokenizeInline(match[1], this.lexer),
      };
    },
    renderer(token) {
      const inner = this.parser.parseInline(token.tokens || []);
      return `<sub>${inner}</sub>`;
    },
  },
];

// Allowlist additions for rich markup. DOMPurify's defaults still apply;
// scripts, event handlers and javascript: URLs stay blocked. Element styles
// are restricted separately by installRichSanitizerHooks.
const DOMPURIFY_CONFIG = {
  ADD_TAGS: ['mark', 'u', 'sub', 'sup', 'kbd', 'figure', 'figcaption'],
  ADD_ATTR: ['data-color', 'loading', 'decoding', 'width'],
};

/**
 * Rewrite or remove `style` attributes after sanitisation: only a single
 * `color: #rgb|#rrggbb` declaration is retained (normalised to lower case);
 * every other style value is dropped entirely.
 * @param {Element} node
 */
function sanitizeStyleAttribute(node) {
  if (!node || typeof node.getAttribute !== 'function') return;
  const style = node.getAttribute('style');
  if (style === null) return;
  const match = SAFE_COLOR_STYLE_RE.exec(style);
  if (match) {
    node.setAttribute('style', `color:${match[1].toLowerCase()}`);
  } else {
    node.removeAttribute('style');
  }
}

/**
 * Register the style-sanitising `afterSanitizeAttributes` hook on a DOMPurify
 * instance. Safe to call more than once per instance.
 * @param {object} dompurifyInstance - instance returned by createDOMPurify()
 */
function installRichSanitizerHooks(dompurifyInstance) {
  if (!dompurifyInstance || typeof dompurifyInstance.addHook !== 'function') return;
  if (dompurifyInstance.__mcRichSanitizerInstalled) return;
  dompurifyInstance.addHook('afterSanitizeAttributes', sanitizeStyleAttribute);
  dompurifyInstance.__mcRichSanitizerInstalled = true;
}

module.exports = {
  COLOR_PALETTE,
  isValidColorName,
  isValidHexColor,
  normalizeColorSpec,
  isValidImageWidth,
  normalizeSafeImageSrc,
  renderImageToken,
  richImageRenderer,
  richExtensions,
  DOMPURIFY_CONFIG,
  installRichSanitizerHooks,
};

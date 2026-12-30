/**
 * DocxTheme — pure helpers for resolving a DOCX template's theme and styles
 * (colours, fonts, code/table styling) into the values WordTemplateExporter
 * uses for explicit sub-elements (table borders/fills, code/ASCII runs).
 *
 * No Electron or filesystem access: parsing works on XML strings and a
 * PizZip-like object (anything exposing `.file(name)` returning `.asText()`).
 * Parsing is deliberately tolerant — malformed or missing parts fall back to
 * DEFAULT_THEME, which preserves the exporter's historical hardcoded values.
 */

const { getActiveMonoFont } = require('./settings/monospaceSettings');

const SYSTEM_MONOSPACE_FALLBACKS = [
  'Fira Code',
  'JetBrains Mono',
  'Cascadia Mono',
  'SF Mono',
  'Menlo',
  'Monaco',
  'Consolas',
  'DejaVu Sans Mono',
  'Liberation Mono',
  'Courier New',
];

const DEFAULT_THEME = {
  source: 'default',
  accentColor: 'F58220',
  tableBorderColor: 'F58220',
  tableBodyFillColor: 'FFFFFF',
  headerTextColor: 'FFFFFF',
  codeShading: 'F5F5F5',
  codeFont: 'JetBrains Mono',
  asciiFont: 'JetBrains Mono',
  inlineCodeFont: 'JetBrains Mono',
  codeTextColor: null,
  arrowColor: 'FF0000',
  colors: {},
  fonts: {},
};

const THEME_COLOR_KEYS = [
  'dk1',
  'lt1',
  'dk2',
  'lt2',
  'accent1',
  'accent2',
  'accent3',
  'accent4',
  'accent5',
  'accent6',
  'hlink',
  'folHlink',
];

const MONOSPACE_FONTS = [
  'consolas',
  'courier new',
  'courier',
  'lucida console',
  'menlo',
  'monaco',
  'cascadia mono',
  'cascadia code',
  'jetbrains mono',
  'fira code',
  'source code pro',
  'dejavu sans mono',
  'liberation mono',
  'sf mono',
  'andale mono',
  'inconsolata',
  'roboto mono',
];

// Matches Word's built-in code-ish styles (HTML Preformatted, Plain Text) and
// custom code/source/console styles.
const CODE_STYLE_PATTERN = /code|preformat|preformatted|source\s*code|source|console|mono|courier|plain\s*text/i;

const DARK_LUMINANCE_THRESHOLD = 0.55;
const LIGHT_SURFACE_THRESHOLD = 0.7;
const SHADING_LIGHTEN_AMOUNT = 0.88;

function getSystemMonospaceFallback(platform = process.platform) {
  if (platform === 'win32') return 'Consolas';
  if (platform === 'darwin') return 'Menlo';
  return 'DejaVu Sans Mono';
}

function resolveMonospaceFamily(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const settings =
    opts.monospaceSettings && typeof opts.monospaceSettings === 'object'
      ? opts.monospaceSettings
      : { monospaceFont: opts.monospaceFont };
  const activeFamily = getActiveMonoFont(settings);
  if (opts.bundledMonospaceAvailable !== false) return activeFamily;

  if (Array.isArray(opts.systemMonospaceFonts)) {
    const installed = opts.systemMonospaceFonts
      .filter((name) => typeof name === 'string')
      .map((name) => name.trim().toLowerCase());
    for (const candidate of [activeFamily, ...SYSTEM_MONOSPACE_FALLBACKS]) {
      if (installed.includes(candidate.toLowerCase())) return candidate;
    }
  }
  if (typeof opts.systemMonospaceFont === 'string' && opts.systemMonospaceFont.trim()) {
    return opts.systemMonospaceFont.trim();
  }
  return getSystemMonospaceFallback(opts.platform);
}

function createDefaultTheme(options = {}) {
  const monospaceFont = resolveMonospaceFamily(options);
  return {
    ...DEFAULT_THEME,
    codeFont: monospaceFont,
    asciiFont: monospaceFont,
    inlineCodeFont: monospaceFont,
    colors: {},
    fonts: {},
  };
}

function normalizeHexColor(value) {
  if (typeof value !== 'string') return null;
  let hex = value.trim();
  if (hex.startsWith('#')) hex = hex.slice(1);
  if (!/^[0-9a-f]{6}$/i.test(hex)) return null;
  return hex.toUpperCase();
}

function isMonospaceFont(name) {
  if (typeof name !== 'string') return false;
  const normalized = name.trim().toLowerCase();
  if (!normalized) return false;
  return MONOSPACE_FONTS.includes(normalized);
}

function relativeLuminance(hex) {
  const normalized = normalizeHexColor(hex);
  if (!normalized) return null;
  const channels = [0, 2, 4].map((index) => parseInt(normalized.slice(index, index + 2), 16) / 255);
  const linear = channels.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function isDarkColor(hex) {
  const luminance = relativeLuminance(hex);
  return luminance === null || luminance < DARK_LUMINANCE_THRESHOLD;
}

function lightenColor(hex, amount = SHADING_LIGHTEN_AMOUNT) {
  const normalized = normalizeHexColor(hex);
  if (!normalized) return null;
  const ratio = Number.isFinite(amount) ? Math.min(1, Math.max(0, amount)) : SHADING_LIGHTEN_AMOUNT;
  const result = [0, 2, 4]
    .map((index) => {
      const channel = parseInt(normalized.slice(index, index + 2), 16);
      const lightened = Math.round(channel + (255 - channel) * ratio);
      return Math.min(255, Math.max(0, lightened))
        .toString(16)
        .padStart(2, '0');
    })
    .join('');
  return result.toUpperCase();
}

function contrastTextColor(backgroundHex, colors) {
  if (isDarkColor(backgroundHex)) {
    return (colors && colors.lt1) || 'FFFFFF';
  }
  return (colors && colors.dk1) || '000000';
}

function mapThemeColor(themeColor, colors) {
  if (typeof themeColor !== 'string' || !colors || typeof colors !== 'object') return null;
  const name = themeColor.trim().toLowerCase();
  const aliases = {
    text1: 'dk1',
    dark1: 'dk1',
    background1: 'lt1',
    light1: 'lt1',
    text2: 'dk2',
    dark2: 'dk2',
    background2: 'lt2',
    light2: 'lt2',
    hlink: 'hlink',
    hyperlink: 'hlink',
    folhlink: 'folHlink',
  };
  if (aliases[name]) return colors[aliases[name]] || null;
  if (/^accent[1-6]$/.test(name)) return colors[name] || null;
  return null;
}

function getAttribute(tag, name) {
  if (typeof tag !== 'string' || typeof name !== 'string' || !name) return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[\\s<])${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = re.exec(tag);
  if (!match) return null;
  return match[1] !== undefined ? match[1] : match[2];
}

function matchBlock(xml, tagPattern) {
  if (typeof xml !== 'string') return null;
  const re = new RegExp(`<${tagPattern}\\b[^>]*>([\\s\\S]*?)<\\/${tagPattern}>`, 'i');
  const match = re.exec(xml);
  return match ? match[1] : null;
}

function findOpeningTag(xml, tagPattern) {
  if (typeof xml !== 'string') return null;
  const re = new RegExp(`<${tagPattern}\\b[^>]*>`, 'i');
  const match = re.exec(xml);
  return match ? match[0] : null;
}

function getFontName(rFontsTag) {
  if (typeof rFontsTag !== 'string') return null;
  const candidates = [getAttribute(rFontsTag, 'w:ascii'), getAttribute(rFontsTag, 'w:hAnsi')];
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const name = raw.trim();
    if (name && name.toLowerCase() !== 'auto') return name;
  }
  return null;
}

function resolveColorTag(colorTag, colors) {
  if (typeof colorTag !== 'string') return null;
  const explicit = normalizeHexColor(getAttribute(colorTag, 'w:val'));
  if (explicit) return explicit;
  const themeColor = getAttribute(colorTag, 'w:themeColor');
  if (themeColor) return mapThemeColor(themeColor, colors);
  return null;
}

function extractThemeColor(block) {
  const srgb = findOpeningTag(block, '(?:a:)?srgbClr');
  if (srgb) {
    const color = normalizeHexColor(getAttribute(srgb, 'val'));
    if (color) return color;
  }
  const sys = findOpeningTag(block, '(?:a:)?sysClr');
  if (sys) {
    return (
      normalizeHexColor(getAttribute(sys, 'lastClr')) ||
      normalizeHexColor(getAttribute(sys, 'val'))
    );
  }
  return null;
}

/**
 * Parse `word/theme/theme1.xml` into colour and font maps.
 * @returns {{ colors: Record<string,string>, fonts: Record<string,string> }}
 */
function parseThemeXml(xml) {
  const result = { colors: {}, fonts: {} };
  if (typeof xml !== 'string' || !xml.trim()) return result;
  try {
    const clrScheme = matchBlock(xml, '(?:a:)?clrScheme') || xml;
    for (const key of THEME_COLOR_KEYS) {
      const block = matchBlock(clrScheme, `(?:a:)?${key}`);
      if (!block) continue;
      const color = extractThemeColor(block);
      if (color) result.colors[key] = color;
    }

    for (const [fontKey, tag] of [
      ['major', 'majorFont'],
      ['minor', 'minorFont'],
    ]) {
      const block = matchBlock(xml, `(?:a:)?${tag}`);
      if (!block) continue;
      const latin = findOpeningTag(block, '(?:a:)?latin');
      if (!latin) continue;
      const typeface = getAttribute(latin, 'typeface');
      const trimmed = typeface ? typeface.trim() : '';
      if (trimmed) result.fonts[fontKey] = trimmed;
    }
  } catch {
    return { colors: {}, fonts: {} };
  }
  return result;
}

function extractBorderColor(styleBody) {
  if (typeof styleBody !== 'string') return null;
  for (const tag of ['tblBorders', 'tcBorders']) {
    const block = matchBlock(styleBody, `(?:w:)?${tag}`);
    if (!block) continue;
    const attrMatch =
      /(?:^|[\s<])(?:w:)?color\s*=\s*(?:"([0-9a-f]{6})"|'([0-9a-f]{6})')/i.exec(block);
    if (attrMatch) return (attrMatch[1] || attrMatch[2]).toUpperCase();
    const colorTagRe = /<(?:w:)?color\b[^>]*>/gi;
    let colorTag;
    while ((colorTag = colorTagRe.exec(block)) !== null) {
      const value = normalizeHexColor(getAttribute(colorTag[0], 'w:val'));
      if (value) return value;
    }
  }
  return null;
}

function emptyStyleInfo() {
  return {
    docDefaults: { font: null, color: null },
    styles: {},
    codeStyle: null,
    monospaceFont: null,
    heading1Color: null,
    tableGridBorderColor: null,
  };
}

/**
 * Parse `word/styles.xml` and extract defaults, per-style properties, code
 * style, monospace font, Heading1 colour and TableGrid border colour.
 */
function parseStylesXml(xml, colors) {
  const info = emptyStyleInfo();
  if (typeof xml !== 'string' || !xml.trim()) return info;
  const palette = colors && typeof colors === 'object' ? colors : {};

  try {
    const docDefaults = matchBlock(xml, '(?:w:)?docDefaults');
    if (docDefaults) {
      const rFonts = findOpeningTag(docDefaults, '(?:w:)?rFonts');
      if (rFonts) info.docDefaults.font = getFontName(rFonts);
      const colorTag = findOpeningTag(docDefaults, '(?:w:)?color');
      if (colorTag) info.docDefaults.color = resolveColorTag(colorTag, palette);
    }

    const entries = [];
    const styleRe = /<(?:w:)?style\b([^>]*)>([\s\S]*?)<\/(?:w:)?style>/gi;
    let styleMatch;
    while ((styleMatch = styleRe.exec(xml)) !== null) {
      const attrs = styleMatch[1];
      const body = styleMatch[2];
      const styleId =
        getAttribute(attrs, 'w:styleId') || getAttribute(attrs, 'styleId') || null;
      if (!styleId) continue;

      const nameTag = findOpeningTag(body, '(?:w:)?name');
      const name = nameTag ? (getAttribute(nameTag, 'w:val') || '').trim() : '';

      const rFonts = findOpeningTag(body, '(?:w:)?rFonts');
      const font = rFonts ? getFontName(rFonts) : null;

      const colorTag = findOpeningTag(body, '(?:w:)?color');
      const color = colorTag ? resolveColorTag(colorTag, palette) : null;

      const shd = findOpeningTag(body, '(?:w:)?shd');
      const shading = shd ? normalizeHexColor(getAttribute(shd, 'w:fill')) : null;

      const szTag = findOpeningTag(body, '(?:w:)?sz');
      let size = null;
      if (szTag) {
        const parsedSize = parseInt(getAttribute(szTag, 'w:val'), 10);
        if (Number.isFinite(parsedSize)) size = parsedSize;
      }

      const entry = {
        styleId,
        name,
        font,
        color,
        shading,
        size,
        borderColor: extractBorderColor(body),
      };
      entries.push(entry);
      info.styles[styleId] = entry;
    }

    const codeCandidate = entries.find(
      (entry) =>
        CODE_STYLE_PATTERN.test(`${entry.styleId} ${entry.name}`) &&
        Boolean(entry.font || entry.color || entry.shading)
    );
    if (codeCandidate) {
      info.codeStyle = {
        styleId: codeCandidate.styleId,
        name: codeCandidate.name,
        font: codeCandidate.font,
        color: codeCandidate.color,
        shading: codeCandidate.shading,
        size: codeCandidate.size,
      };
    }

    const fontCandidates = [];
    if (info.docDefaults.font) fontCandidates.push(info.docDefaults.font);
    for (const entry of entries) {
      if (entry.font) fontCandidates.push(entry.font);
    }
    const rFontsRe = /<(?:w:)?rFonts\b[^>]*>/gi;
    let rFontsMatch;
    while ((rFontsMatch = rFontsRe.exec(xml)) !== null) {
      const font = getFontName(rFontsMatch[0]);
      if (font) fontCandidates.push(font);
    }
    for (const font of fontCandidates) {
      if (isMonospaceFont(font)) {
        info.monospaceFont = font;
        break;
      }
    }

    const heading1 = entries.find(
      (entry) =>
        entry.styleId.toLowerCase().replace(/\s+/g, '') === 'heading1' ||
        /^heading\s*1$/i.test(entry.name)
    );
    if (heading1 && heading1.color) info.heading1Color = heading1.color;

    const tableGrid = entries.find(
      (entry) =>
        entry.styleId.toLowerCase().replace(/\s+/g, '') === 'tablegrid' ||
        /^table\s*grid$/i.test(entry.name)
    );
    if (tableGrid && tableGrid.borderColor) {
      info.tableGridBorderColor = tableGrid.borderColor;
    }
  } catch {
    return emptyStyleInfo();
  }

  return info;
}

function readZipPart(zip, partName) {
  if (!zip || typeof zip.file !== 'function') return null;
  try {
    const file = zip.file(partName);
    if (!file) return null;
    if (typeof file.asText === 'function') return file.asText();
    if (typeof file === 'string') return file;
  } catch {
    return null;
  }
  return null;
}

function readThemeXml(zip) {
  const direct = readZipPart(zip, 'word/theme/theme1.xml');
  if (direct !== null) return direct;

  if (zip && zip.files && typeof zip.files === 'object') {
    const themeParts = Object.keys(zip.files)
      .filter((name) => /^word\/theme\/[^/]+\.xml$/i.test(name))
      .sort();
    for (const partName of themeParts) {
      const text = readZipPart(zip, partName);
      if (text !== null) return text;
    }
  }
  return null;
}

function hasThemeInfo(theme) {
  return Object.keys(theme.colors).length > 0 || Object.keys(theme.fonts).length > 0;
}

function hasStylesInfo(stylesInfo) {
  if (stylesInfo.docDefaults.font || stylesInfo.docDefaults.color) return true;
  if (
    stylesInfo.codeStyle ||
    stylesInfo.monospaceFont ||
    stylesInfo.heading1Color ||
    stylesInfo.tableGridBorderColor
  ) {
    return true;
  }
  return Object.values(stylesInfo.styles).some(
    (style) => style.font || style.color || style.shading || style.borderColor
  );
}

/**
 * Resolve the exporter theme from an open PizZip-like template object and
 * active monospace settings. Never throws; returns a default theme when no
 * theme/styles information exists.
 */
function resolveDocxTheme(zip, options = {}) {
  try {
    const themeXml = readThemeXml(zip);
    const stylesXml = readZipPart(zip, 'word/styles.xml');

    const { colors, fonts } = parseThemeXml(themeXml || '');
    const stylesInfo = parseStylesXml(stylesXml || '', colors);

    if (!hasThemeInfo({ colors, fonts }) && !hasStylesInfo(stylesInfo)) {
      return createDefaultTheme(options);
    }

    const codeStyle = stylesInfo.codeStyle;
    const monospaceFont = resolveMonospaceFamily(options);

    const accentColor =
      colors.accent1 || stylesInfo.heading1Color || DEFAULT_THEME.accentColor;
    const tableBorderColor = stylesInfo.tableGridBorderColor || accentColor;
    const headerTextColor = contrastTextColor(accentColor, colors);

    const tableBodyFillColor =
      colors.lt1 && relativeLuminance(colors.lt1) > LIGHT_SURFACE_THRESHOLD
        ? colors.lt1
        : DEFAULT_THEME.tableBodyFillColor;

    let codeShading = codeStyle ? codeStyle.shading : null;
    if (
      !codeShading &&
      colors.lt2 &&
      relativeLuminance(colors.lt2) > LIGHT_SURFACE_THRESHOLD
    ) {
      codeShading = colors.lt2;
    }
    if (!codeShading) {
      codeShading = lightenColor(accentColor, SHADING_LIGHTEN_AMOUNT);
    }
    if (!codeShading) {
      codeShading = DEFAULT_THEME.codeShading;
    }

    let codeTextColor = (codeStyle && codeStyle.color) || stylesInfo.docDefaults.color || null;
    if (!codeTextColor && isDarkColor(codeShading)) {
      codeTextColor = contrastTextColor(codeShading, colors);
    }

    return {
      source: 'template',
      accentColor,
      tableBorderColor,
      tableBodyFillColor,
      headerTextColor,
      codeShading,
      codeFont: monospaceFont,
      asciiFont: monospaceFont,
      inlineCodeFont: monospaceFont,
      codeTextColor,
      arrowColor: accentColor,
      colors: { ...colors },
      fonts: { ...fonts },
    };
  } catch {
    return createDefaultTheme({});
  }
}

/**
 * Compact, serialisable summary for UI display.
 */
function summarizeTheme(theme) {
  const source = theme && typeof theme === 'object' ? theme : DEFAULT_THEME;
  const colors = source.colors && typeof source.colors === 'object' ? source.colors : {};
  const fonts = source.fonts && typeof source.fonts === 'object' ? source.fonts : {};

  const summaryColors = {};
  for (const key of THEME_COLOR_KEYS) {
    if (colors[key]) summaryColors[key] = colors[key];
  }
  const summaryFonts = {};
  if (fonts.major) summaryFonts.major = fonts.major;
  if (fonts.minor) summaryFonts.minor = fonts.minor;

  return {
    accentColor: source.accentColor || DEFAULT_THEME.accentColor,
    headerTextColor: source.headerTextColor || DEFAULT_THEME.headerTextColor,
    codeShading: source.codeShading || DEFAULT_THEME.codeShading,
    codeFont: source.codeFont || DEFAULT_THEME.codeFont,
    asciiFont: source.asciiFont || DEFAULT_THEME.asciiFont,
    colors: summaryColors,
    fonts: summaryFonts,
  };
}

module.exports = {
  DEFAULT_THEME,
  MONOSPACE_FONTS,
  SYSTEM_MONOSPACE_FALLBACKS,
  parseThemeXml,
  parseStylesXml,
  resolveDocxTheme,
  resolveDefaultTheme: createDefaultTheme,
  resolveMonospaceFamily,
  getSystemMonospaceFallback,
  summarizeTheme,
  normalizeHexColor,
  isMonospaceFont,
  relativeLuminance,
  isDarkColor,
  lightenColor,
  contrastTextColor,
  mapThemeColor,
};

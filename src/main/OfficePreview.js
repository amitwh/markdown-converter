/**
 * Office document preview — DOCX, PPTX, XLSX, ODT, ODP, ODS → text/Markdown/HTML.
 *
 * Pure main-process module (no Electron imports). Reads OOXML/ODF packages with
 * JSZip, applies ZIP-bomb and size guards before extracting entries, and parses
 * the XML with small tag scanners instead of a full XML DOM (keeps the module
 * dependency-light; mammoth is used only for the DOCX raw-text fallback and
 * HTML export).
 *
 * Every extracted string is XML-entity decoded, and HTML output is rebuilt from
 * escaped text — untrusted document markup is never injected into `html`.
 *
 * @module OfficePreview
 */

const zlib = require('zlib');

const SUPPORTED_OFFICE_EXTENSIONS = ['docx', 'pptx', 'xlsx', 'odt', 'odp', 'ods'];

const TYPE_BY_EXTENSION = {
  docx: 'docx',
  pptx: 'pptx',
  xlsx: 'xlsx',
  odt: 'odt',
  odp: 'odp',
  ods: 'ods',
  pdf: 'pdf',
};

const DEFAULT_OPTIONS = {
  maxBytes: 50 * 1024 * 1024,
  maxEntryBytes: 20 * 1024 * 1024,
  maxTotalUncompressed: 150 * 1024 * 1024,
  maxRowsPerSheet: 500,
  maxSlides: 200,
  maxEntries: 2000,
};

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201C',
  rdquo: '\u201D',
  bull: '\u2022',
  middot: '\u00B7',
  copy: '\u00A9',
  reg: '\u00AE',
  trade: '\u2122',
  euro: '\u20AC',
  pound: '\u00A3',
  yen: '\u00A5',
  cent: '\u00A2',
  deg: '\u00B0',
  times: '\u00D7',
  divide: '\u00F7',
  laquo: '\u00AB',
  raquo: '\u00BB',
};

/** Internal marker for user-facing validation/parse errors. */
class UserError extends Error {}

/** Throw a user-facing error (caught and converted to `{ success:false }`). */
function fail(message) {
  throw new UserError(message);
}

/** Escape a string for use inside a regular expression. */
function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Decode XML character/entity references in one pass (no double-decoding of
 * `&amp;lt;`). Unknown named entities are left untouched.
 *
 * @param {string} text
 * @returns {string}
 */
function isNil(value) {
  return value === null || value === undefined;
}

function decodeXmlEntities(text) {
  if (isNil(text)) return '';
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const hex = entity[1] === 'x' || entity[1] === 'X';
      const codePoint = hex ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return match;
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[entity] ?? NAMED_ENTITIES[entity.toLowerCase()];
    return named !== undefined ? named : match;
  });
}

/** Escape text for HTML content/attributes. */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Escape text for XML content/attributes. */
function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeExtension(ext) {
  if (typeof ext !== 'string') return '';
  return ext.trim().replace(/^\.+/, '').toLowerCase();
}

function isBinaryInput(input) {
  return (
    Buffer.isBuffer(input) ||
    input instanceof Uint8Array ||
    input instanceof ArrayBuffer ||
    ArrayBuffer.isView(input)
  );
}

function toBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  if (ArrayBuffer.isView(input)) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Lightweight XML tag scanning
// ---------------------------------------------------------------------------

/** Find the closing `>` of a tag, respecting quoted attribute values. */
function findTagClose(xml, fromIndex) {
  let quote = null;
  for (let i = fromIndex; i < xml.length; i++) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

/** Read an attribute value from an opening tag, entity-decoded. */
function getAttribute(openTag, name) {
  if (!openTag) return null;
  const re = new RegExp(`(?:^|\\s)${escapeRegExp(name)}\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')`);
  const match = re.exec(openTag);
  if (!match) return null;
  return decodeXmlEntities(match[1] ?? match[2] ?? '');
}

/** Find the earliest opening tag among `tagNames` at/after `fromIndex`. */
function findNextOpenTag(xml, fromIndex, tagNames) {
  let best = null;
  for (const tagName of tagNames) {
    const re = new RegExp(`<${escapeRegExp(tagName)}(?=[\\s/>])`, 'g');
    re.lastIndex = fromIndex;
    const match = re.exec(xml);
    if (match && (!best || match.index < best.index)) {
      best = { index: match.index, tagName };
    }
  }
  return best;
}

/**
 * Read an element starting at `openStart` (the `<` of its opening tag). Handles
 * nesting of the same tag by depth counting.
 *
 * @returns {{tagName:string, openStart:number, innerStart:number, innerEnd:number,
 *   afterEnd:number, inner:string, openTag:string}|null}
 */
function readElement(xml, openStart, tagName) {
  const openRe = new RegExp(`<${escapeRegExp(tagName)}(?=[\\s/>])`, 'g');
  openRe.lastIndex = openStart;
  const openMatch = openRe.exec(xml);
  if (!openMatch || openMatch.index !== openStart) return null;
  const openEnd = findTagClose(xml, openStart);
  if (openEnd === -1) return null;
  const openTag = xml.slice(openStart, openEnd + 1);
  if (/\/\s*>$/.test(openTag)) {
    return {
      tagName,
      openStart,
      innerStart: openEnd + 1,
      innerEnd: openEnd + 1,
      afterEnd: openEnd + 1,
      inner: '',
      openTag,
    };
  }
  const tagRe = new RegExp(
    `<${escapeRegExp(tagName)}(?=[\\s/>])|</${escapeRegExp(tagName)}\\s*>`,
    'g'
  );
  tagRe.lastIndex = openStart;
  let depth = 0;
  let match;
  while ((match = tagRe.exec(xml))) {
    const token = match[0];
    const isClose = token.startsWith('</');
    const gt = findTagClose(xml, match.index);
    if (gt === -1) break;
    const selfClosing = !isClose && /\/\s*>$/.test(xml.slice(match.index, gt + 1));
    if (isClose) {
      depth--;
      if (depth <= 0) {
        return {
          tagName,
          openStart,
          innerStart: openEnd + 1,
          innerEnd: match.index,
          afterEnd: gt + 1,
          inner: xml.slice(openEnd + 1, match.index),
          openTag,
        };
      }
    } else if (!selfClosing) {
      depth++;
    }
    tagRe.lastIndex = gt + 1;
  }
  return null;
}

/** Find and read the earliest element among `tagNames` at/after `fromIndex`. */
function findNextElement(xml, fromIndex, tagNames) {
  const next = findNextOpenTag(xml, fromIndex, tagNames);
  if (!next) return null;
  return readElement(xml, next.index, next.tagName);
}

// ---------------------------------------------------------------------------
// ZIP inspection helpers
// ---------------------------------------------------------------------------

function isZipBuffer(buffer) {
  if (!buffer || buffer.length < 4) return false;
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) return false;
  if (buffer[2] === 0x03 && buffer[3] === 0x04) return true;
  if (buffer[2] === 0x05 && buffer[3] === 0x06) return true;
  if (buffer[2] === 0x07 && buffer[3] === 0x08) return true;
  return false;
}

function startsWithPdf(buffer) {
  if (!buffer || buffer.length < 5) return false;
  return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
}

/** Parse the ZIP central directory synchronously (used for type detection). */
function readZipDirectory(buffer) {
  if (!buffer || buffer.length < 22) return null;
  const min = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= min; i--) {
    if (
      buffer[i] === 0x50 &&
      buffer[i + 1] === 0x4b &&
      buffer[i + 2] === 0x05 &&
      buffer[i + 3] === 0x06
    ) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) return null;
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (totalEntries === 0xffff || cdOffset === 0xffffffff) return null;
  if (cdOffset >= buffer.length) return null;
  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > buffer.length) return null;
    if (buffer.readUInt32LE(pos) !== 0x02014b50) return null;
    const method = buffer.readUInt16LE(pos + 10);
    const compSize = buffer.readUInt32LE(pos + 20);
    const uncompSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen > buffer.length) return null;
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLen);
    entries.push({ name, method, compSize, uncompSize, localOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Read a small ZIP entry synchronously (mimetype / content.xml sniffing). */
function readZipEntrySync(buffer, directory, name) {
  const entry = directory.find((e) => e.name === name);
  if (!entry) return null;
  const localOffset = entry.localOffset;
  if (localOffset + 30 > buffer.length) return null;
  if (buffer.readUInt32LE(localOffset) !== 0x04034b50) return null;
  const nameLen = buffer.readUInt16LE(localOffset + 26);
  const extraLen = buffer.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compSize;
  if (dataEnd > buffer.length) return null;
  const compressed = buffer.subarray(dataStart, dataEnd);
  let out;
  try {
    if (entry.method === 0) {
      out = Buffer.from(compressed);
    } else if (entry.method === 8) {
      out = zlib.inflateRawSync(compressed, { maxOutputLength: 1024 * 1024 });
    } else {
      return null;
    }
  } catch {
    return null;
  }
  return out.toString('utf8');
}

function inspectOfficeZipType(buffer) {
  const directory = readZipDirectory(buffer);
  if (!directory) return 'unknown';
  const names = directory.map((entry) => entry.name);
  if (names.includes('word/document.xml')) return 'docx';
  if (names.includes('ppt/presentation.xml')) return 'pptx';
  if (names.includes('xl/workbook.xml')) return 'xlsx';
  if (names.includes('content.xml')) {
    const mimetype = (readZipEntrySync(buffer, directory, 'mimetype') || '').toLowerCase();
    if (mimetype.includes('opendocument.text')) return 'odt';
    if (mimetype.includes('opendocument.spreadsheet')) return 'ods';
    if (mimetype.includes('opendocument.presentation')) return 'odp';
    const content = readZipEntrySync(buffer, directory, 'content.xml') || '';
    if (/<office:presentation\b/i.test(content)) return 'odp';
    if (/<office:spreadsheet\b/i.test(content)) return 'ods';
    if (/<office:text\b/i.test(content)) return 'odt';
    if (/<draw:page\b/i.test(content)) return 'odp';
    if (/<table:table\b/i.test(content)) return 'ods';
    if (/<text:h\b|<text:p\b/i.test(content)) return 'odt';
    if (/<office:document-content\b/i.test(content)) return 'odt';
  }
  return 'unknown';
}

/**
 * Detect the office document type.
 *
 * - A file path (string) is classified by extension (or `options.ext`).
 * - A buffer is classified by `options.ext` when provided; a buffer with an
 *   office extension must actually be a ZIP package (otherwise `'unknown'`).
 * - Without an extension a buffer is sniffed for PDF magic, then for OOXML/ODF
 *   entries (`word/document.xml`, `ppt/presentation.xml`, `xl/workbook.xml`,
 *   `content.xml` + office mimetype/root tags).
 *
 * @param {Buffer|Uint8Array|string} input
 * @param {{ext?: string, pathImpl?: object}} [options]
 * @returns {'docx'|'pptx'|'xlsx'|'odt'|'odp'|'ods'|'pdf'|'unknown'}
 */
function detectOfficeType(input, options = {}) {
  const pathUtil = options.pathImpl || require('path');
  const explicitExt = normalizeExtension(options.ext);
  if (typeof input === 'string') {
    let ext = explicitExt;
    if (!ext && pathUtil && typeof pathUtil.extname === 'function') {
      ext = normalizeExtension(pathUtil.extname(input));
    }
    return TYPE_BY_EXTENSION[ext] || 'unknown';
  }
  if (!isBinaryInput(input)) return 'unknown';
  const buffer = toBuffer(input);
  if (!buffer || buffer.length === 0) return 'unknown';
  if (explicitExt) {
    const type = TYPE_BY_EXTENSION[explicitExt];
    if (!type) return 'unknown';
    if (type === 'pdf') return 'pdf';
    return isZipBuffer(buffer) ? type : 'unknown';
  }
  if (startsWithPdf(buffer)) return 'pdf';
  if (!isZipBuffer(buffer)) return 'unknown';
  return inspectOfficeZipType(buffer);
}

/**
 * Extensions supported by the Office previewer (PDF is handled separately).
 * @returns {string[]}
 */
function getSupportedOfficeExtensions() {
  return [...SUPPORTED_OFFICE_EXTENSIONS];
}

// ---------------------------------------------------------------------------
// Safe ZIP opening + guards
// ---------------------------------------------------------------------------

async function openSafeZip(buffer, limits) {
  let JSZip;
  try {
    JSZip = require('jszip');
  } catch {
    fail('ZIP support is unavailable (jszip is not installed)');
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (err) {
    fail(`Invalid ZIP archive: ${err && err.message ? err.message : 'unable to open package'}`);
  }
  const entries = Object.values(zip.files || {});
  if (entries.length > limits.maxEntries) {
    fail(
      `ZIP archive contains too many entries (${entries.length}); maximum is ${limits.maxEntries}`
    );
  }
  let declaredTotal = 0;
  for (const entry of entries) {
    if (!entry || entry.dir) continue;
    const size =
      entry._data && typeof entry._data.uncompressedSize === 'number'
        ? entry._data.uncompressedSize
        : null;
    if (size === null) continue;
    if (size > limits.maxEntryBytes) {
      fail(
        `ZIP archive entry "${entry.name}" exceeds the maximum uncompressed size ` +
          `(${size} bytes > ${limits.maxEntryBytes} bytes)`
      );
    }
    declaredTotal += size;
    if (declaredTotal > limits.maxTotalUncompressed) {
      fail(
        `ZIP archive exceeds the maximum total uncompressed size ` +
          `(${declaredTotal} bytes > ${limits.maxTotalUncompressed} bytes)`
      );
    }
  }
  let actualTotal = 0;
  const readText = async (name) => {
    const entry = zip.file(name);
    if (!entry) return null;
    const metaSize =
      entry._data && typeof entry._data.uncompressedSize === 'number'
        ? entry._data.uncompressedSize
        : null;
    if (metaSize !== null && metaSize > limits.maxEntryBytes) {
      fail(
        `ZIP archive entry "${name}" exceeds the maximum uncompressed size ` +
          `(${metaSize} bytes > ${limits.maxEntryBytes} bytes)`
      );
    }
    let text;
    try {
      text = await entry.async('string');
    } catch (err) {
      fail(`Failed to read ZIP archive entry "${name}": ${err && err.message ? err.message : err}`);
    }
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > limits.maxEntryBytes) {
      fail(
        `ZIP archive entry "${name}" exceeds the maximum uncompressed size ` +
          `(${bytes} bytes > ${limits.maxEntryBytes} bytes)`
      );
    }
    actualTotal += bytes;
    if (actualTotal > limits.maxTotalUncompressed) {
      fail(
        `ZIP archive content exceeds the maximum total uncompressed size ` +
          `(${actualTotal} bytes > ${limits.maxTotalUncompressed} bytes)`
      );
    }
    return text;
  };
  return {
    zip,
    has: (name) => !!zip.file(name),
    list: () => Object.keys(zip.files || {}),
    readText,
  };
}

function resolveMammoth(mammothImpl) {
  if (mammothImpl !== undefined) return mammothImpl;
  try {
    return require('mammoth');
  } catch {
    return null;
  }
}

async function readCoreTitle(safeZip) {
  if (!safeZip.has('docProps/core.xml')) return '';
  const xml = await safeZip.readText('docProps/core.xml');
  return extractXmlElementText(xml, 'dc:title');
}

async function readOdfTitle(safeZip) {
  if (!safeZip.has('meta.xml')) return '';
  const xml = await safeZip.readText('meta.xml');
  return extractXmlElementText(xml, 'dc:title');
}

function extractXmlElementText(xml, tagName) {
  if (!xml) return '';
  const escaped = escapeRegExp(tagName);
  const re = new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}\\s*>`, 'i');
  const match = re.exec(xml);
  if (!match) return '';
  return decodeXmlEntities(match[1].replace(/<[^>]+>/g, '')).trim();
}

// ---------------------------------------------------------------------------
// DOCX
// ---------------------------------------------------------------------------

function buildDocxNumbering(xml) {
  if (!xml) return () => false;
  const abstractLevels = new Map();
  const absRe = /<w:abstractNum\b[^>]*>/g;
  let match;
  while ((match = absRe.exec(xml))) {
    const absId = getAttribute(match[0], 'w:abstractNumId');
    const el = readElement(xml, match.index, 'w:abstractNum');
    if (!el) continue;
    if (!isNil(absId)) {
      const levels = {};
      const lvlRe = /<w:lvl\b[^>]*>/g;
      let lvlMatch;
      while ((lvlMatch = lvlRe.exec(el.inner))) {
        const lvlEl = readElement(el.inner, lvlMatch.index, 'w:lvl');
        if (!lvlEl) continue;
        const ilvl = getAttribute(lvlMatch[0], 'w:ilvl');
        const fmtMatch = /<w:numFmt\b[^>]*>/.exec(lvlEl.inner);
        const fmt = fmtMatch ? getAttribute(fmtMatch[0], 'w:val') : null;
        if (!isNil(ilvl)) levels[ilvl] = fmt;
        lvlRe.lastIndex = lvlEl.afterEnd;
      }
      abstractLevels.set(absId, levels);
    }
    absRe.lastIndex = el.afterEnd;
  }
  const numToAbstract = new Map();
  const numRe = /<w:num\b[^>]*>/g;
  while ((match = numRe.exec(xml))) {
    const numId = getAttribute(match[0], 'w:numId');
    const el = readElement(xml, match.index, 'w:num');
    if (!el) continue;
    if (!isNil(numId)) {
      const absMatch = /<w:abstractNumId\b[^>]*>/.exec(el.inner);
      const absId = absMatch ? getAttribute(absMatch[0], 'w:val') : null;
      if (!isNil(absId)) numToAbstract.set(numId, absId);
    }
    numRe.lastIndex = el.afterEnd;
  }
  return (numId, level) => {
    if (isNil(numId)) return false;
    const absId = numToAbstract.get(String(numId));
    if (isNil(absId)) return false;
    const levels = abstractLevels.get(absId);
    if (!levels) return false;
    const fmt = levels[String(level)] ?? levels['0'];
    if (!fmt) return false;
    return fmt !== 'bullet' && fmt !== 'none';
  };
}

function parseDocxHeadingLevel(styleValue) {
  if (!styleValue) return 0;
  const normalized = styleValue.replace(/_20_/g, ' ').replace(/_/g, ' ').trim();
  if (/^title$/i.test(normalized)) return 1;
  const match = /^heading\s*([1-6])$/i.exec(normalized);
  return match ? parseInt(match[1], 10) : 0;
}

function extractDocxText(inner) {
  const re =
    /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:(?:br|cr)\b[^>]*\/>|<w:noBreakHyphen\b[^>]*\/>/g;
  let out = '';
  let match;
  while ((match = re.exec(inner))) {
    if (match[1] !== undefined) {
      out += decodeXmlEntities(match[1]);
    } else if (match[0].startsWith('<w:tab')) {
      out += '\t';
    } else if (match[0].startsWith('<w:noBreakHyphen')) {
      out += '-';
    } else {
      out += '\n';
    }
  }
  return out;
}

function parseDocxParagraph(inner, numbering) {
  let headingLevel = 0;
  const styleMatch = /<w:pStyle\b[^>]*>/.exec(inner);
  if (styleMatch) headingLevel = parseDocxHeadingLevel(getAttribute(styleMatch[0], 'w:val'));
  const text = extractDocxText(inner).trim();
  if (!text) return null;
  if (headingLevel) return { kind: 'heading', level: headingLevel, text };

  const numPrStart = findNextOpenTag(inner, 0, ['w:numPr']);
  if (numPrStart) {
    const numPrEl = readElement(inner, numPrStart.index, 'w:numPr');
    const numPrInner = numPrEl ? numPrEl.inner : '';
    const ilvlMatch = /<w:ilvl\b[^>]*>/.exec(numPrInner);
    const numIdMatch = /<w:numId\b[^>]*>/.exec(numPrInner);
    const levelStr = ilvlMatch ? getAttribute(ilvlMatch[0], 'w:val') : null;
    const numId = numIdMatch ? getAttribute(numIdMatch[0], 'w:val') : null;
    const level = levelStr && /^\d+$/.test(levelStr) ? parseInt(levelStr, 10) : 0;
    const ordered = numbering ? numbering(numId, level) : false;
    return { kind: 'list-item', text, ordered, level };
  }
  return { kind: 'paragraph', text };
}

function parseDocxCellText(cellInner) {
  const paragraphs = [];
  let pos = 0;
  while (pos < cellInner.length) {
    const p = findNextElement(cellInner, pos, ['w:p']);
    if (!p) break;
    const text = extractDocxText(p.inner).trim();
    if (text) paragraphs.push(text);
    pos = p.afterEnd;
  }
  if (paragraphs.length) return paragraphs.join('\n');
  return extractDocxText(cellInner).trim();
}

function parseDocxTable(tblInner) {
  const rows = [];
  let pos = 0;
  while (pos < tblInner.length) {
    const tr = findNextElement(tblInner, pos, ['w:tr']);
    if (!tr) break;
    const row = [];
    let cellPos = 0;
    while (cellPos < tr.inner.length) {
      const tc = findNextElement(tr.inner, cellPos, ['w:tc']);
      if (!tc) break;
      row.push(parseDocxCellText(tc.inner));
      const tcPrMatch = /<w:tcPr\b[^>]*>([\s\S]*?)<\/w:tcPr>/i.exec(tc.inner);
      if (tcPrMatch) {
        const spanTag = /<w:gridSpan\b[^>]*>/.exec(tcPrMatch[1]);
        if (spanTag) {
          const spanVal = getAttribute(spanTag[0], 'w:val');
          if (spanVal && /^\d+$/.test(spanVal)) {
            const span = Math.min(parseInt(spanVal, 10), 100);
            for (let i = 1; i < span; i++) row.push('');
          }
        }
      }
      cellPos = tc.afterEnd;
    }
    if (row.length) rows.push(row);
    pos = tr.afterEnd;
  }
  return rows;
}

function parseDocxXml(xml, numbering) {
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i.exec(xml);
  const body = bodyMatch ? bodyMatch[1] : xml;
  const sections = [];
  let pos = 0;
  while (pos < body.length) {
    const el = findNextElement(body, pos, ['w:tbl', 'w:p']);
    if (!el) break;
    if (el.tagName === 'w:tbl') {
      const rows = parseDocxTable(el.inner);
      if (rows.length) sections.push({ kind: 'table', rows });
    } else {
      const section = parseDocxParagraph(el.inner, numbering);
      if (section) sections.push(section);
    }
    pos = el.afterEnd;
  }
  return sections;
}

async function tryMammothRawText(buffer, mammothImpl) {
  const mammoth = resolveMammoth(mammothImpl);
  if (!mammoth || typeof mammoth.extractRawText !== 'function') return null;
  try {
    const result = await mammoth.extractRawText({ buffer });
    const text = result && typeof result.value === 'string' ? result.value : '';
    return { text };
  } catch {
    return null;
  }
}

async function parseDocx(safeZip, ctx) {
  if (!safeZip.has('word/document.xml')) {
    fail('Invalid DOCX file: word/document.xml not found');
  }
  const xml = await safeZip.readText('word/document.xml');
  if (!xml || !xml.trim()) {
    fail('Invalid DOCX file: word/document.xml is empty');
  }
  const numberingXml = safeZip.has('word/numbering.xml')
    ? await safeZip.readText('word/numbering.xml')
    : null;
  const numbering = buildDocxNumbering(numberingXml);
  let sections = parseDocxXml(xml, numbering);
  if (sections.length === 0) {
    const fallback = await tryMammothRawText(ctx.buffer, ctx.mammothImpl);
    if (fallback && fallback.text && fallback.text.trim()) {
      sections = fallback.text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((text) => ({ kind: 'paragraph', text }));
      ctx.warnings.push(
        'word/document.xml yielded no structured content; used mammoth raw-text fallback'
      );
    } else if (!/<w:(?:document|body)\b/i.test(xml)) {
      fail('Invalid DOCX file: could not parse word/document.xml');
    } else {
      ctx.warnings.push('Document contains no readable text');
    }
  }
  const coreTitle = await readCoreTitle(safeZip);
  const firstHeading = sections.find((section) => section.kind === 'heading' && section.text);
  return { sections, title: coreTitle || (firstHeading ? firstHeading.text : '') };
}

// ---------------------------------------------------------------------------
// PPTX
// ---------------------------------------------------------------------------

function normalizeZipPath(pathValue) {
  const parts = String(pathValue || '')
    .replace(/\\/g, '/')
    .split('/');
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      out.pop();
    } else {
      out.push(part);
    }
  }
  return out.join('/');
}

function resolveRelativeZipPath(baseFile, target) {
  const normalizedTarget = String(target || '').replace(/\\/g, '/');
  if (normalizedTarget.startsWith('/')) return normalizeZipPath(normalizedTarget);
  const dir = String(baseFile || '')
    .split('/')
    .slice(0, -1)
    .join('/');
  return normalizeZipPath(dir ? `${dir}/${normalizedTarget}` : normalizedTarget);
}

function parseRelationships(relsXml) {
  const map = new Map();
  if (!relsXml) return map;
  const re = /<(?:[A-Za-z0-9]+:)?Relationship\b[^>]*>/g;
  let match;
  while ((match = re.exec(relsXml))) {
    const id = getAttribute(match[0], 'Id');
    const target = getAttribute(match[0], 'Target');
    if (id && target) map.set(id, target);
  }
  return map;
}

function resolvePptxSlideOrder(presXml, relsXml, slideFilesByLowerName) {
  const listMatch = /<p:sldIdLst\b[^>]*>([\s\S]*?)<\/p:sldIdLst>/i.exec(presXml || '');
  if (!listMatch) return [];
  const rels = parseRelationships(relsXml);
  const order = [];
  const re = /<p:sldId\b[^>]*>/g;
  let match;
  while ((match = re.exec(listMatch[1]))) {
    const relId = getAttribute(match[0], 'r:id');
    if (!relId) continue;
    const target = rels.get(relId);
    if (!target) continue;
    const resolved = resolveRelativeZipPath('ppt/presentation.xml', target);
    const slideName = slideFilesByLowerName.get(resolved.toLowerCase());
    if (slideName && !order.includes(slideName)) order.push(slideName);
  }
  return order;
}

function extractDrawingText(inner) {
  const re = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/?>|<a:tab\b[^>]*\/?>/g;
  let out = '';
  let match;
  while ((match = re.exec(inner))) {
    if (match[1] !== undefined) {
      out += decodeXmlEntities(match[1]);
    } else if (match[0].startsWith('<a:tab')) {
      out += '\t';
    } else {
      out += '\n';
    }
  }
  return out;
}

function extractPptxParagraphs(xml) {
  const paragraphs = [];
  let pos = 0;
  while (pos < xml.length) {
    const el = findNextElement(xml, pos, ['a:p']);
    if (!el) break;
    const text = extractDrawingText(el.inner).trim();
    if (text) paragraphs.push(text);
    pos = el.afterEnd;
  }
  return paragraphs;
}

async function readPptxSlideNotes(safeZip, slideName, slideFileNumber) {
  let notesPath = null;
  const relsPath = slideName.replace(/slides\/(slide\d+\.xml)$/i, 'slides/_rels/$1.rels');
  if (safeZip.has(relsPath)) {
    const relsXml = await safeZip.readText(relsPath);
    const rels = parseRelationships(relsXml);
    for (const target of rels.values()) {
      if (/notesSlide\d+\.xml$/i.test(target)) {
        const candidate = resolveRelativeZipPath(slideName, target);
        if (safeZip.has(candidate)) {
          notesPath = candidate;
          break;
        }
      }
    }
  }
  if (!notesPath) {
    const candidate = `ppt/notesSlides/notesSlide${slideFileNumber}.xml`;
    if (safeZip.has(candidate)) notesPath = candidate;
  }
  if (!notesPath) return '';
  const xml = await safeZip.readText(notesPath);
  return extractPptxParagraphs(xml).join('\n');
}

async function parsePptx(safeZip, ctx) {
  const slideEntries = safeZip.list().filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name));
  if (!slideEntries.length) {
    fail('Invalid PPTX file: no slides found in the presentation');
  }
  const slideFiles = new Map();
  for (const name of slideEntries) {
    const match = /slide(\d+)\.xml$/i.exec(name);
    if (match) slideFiles.set(parseInt(match[1], 10), name);
  }
  const slideFilesByLowerName = new Map();
  for (const name of slideEntries) slideFilesByLowerName.set(name.toLowerCase(), name);

  let orderedNames = [];
  if (safeZip.has('ppt/presentation.xml')) {
    const presXml = await safeZip.readText('ppt/presentation.xml');
    const relsXml = safeZip.has('ppt/_rels/presentation.xml.rels')
      ? await safeZip.readText('ppt/_rels/presentation.xml.rels')
      : null;
    orderedNames = resolvePptxSlideOrder(presXml, relsXml, slideFilesByLowerName);
  }
  const seen = new Set(orderedNames);
  const numericOrder = Array.from(slideFiles.keys())
    .sort((a, b) => a - b)
    .map((number) => slideFiles.get(number));
  if (!orderedNames.length) {
    orderedNames = numericOrder;
  } else {
    for (const name of numericOrder) {
      if (!seen.has(name)) orderedNames.push(name);
    }
  }

  const totalSlides = orderedNames.length;
  let names = orderedNames;
  if (totalSlides > ctx.maxSlides) {
    names = orderedNames.slice(0, ctx.maxSlides);
    ctx.warnings.push(
      `Presentation has ${totalSlides} slides; truncated to the first ${ctx.maxSlides} slides`
    );
  }

  const sections = [];
  for (let i = 0; i < names.length; i++) {
    const slideName = names[i];
    const slideXml = await safeZip.readText(slideName);
    const paragraphs = extractPptxParagraphs(slideXml);
    const title = paragraphs.length ? paragraphs[0] : '';
    const bullets = paragraphs.slice(1);
    const slideNumberMatch = /slide(\d+)\.xml$/i.exec(slideName);
    const slideFileNumber = slideNumberMatch ? parseInt(slideNumberMatch[1], 10) : i + 1;
    const notes = await readPptxSlideNotes(safeZip, slideName, slideFileNumber);
    const slide = { kind: 'slide', number: i + 1, title, paragraphs: bullets };
    if (notes) slide.notes = notes;
    sections.push(slide);
  }
  const coreTitle = await readCoreTitle(safeZip);
  const firstSlideTitle = sections.find((section) => section.title)?.title || '';
  return { sections, title: coreTitle || firstSlideTitle };
}

// ---------------------------------------------------------------------------
// XLSX
// ---------------------------------------------------------------------------

function parseWorkbookSheets(xml) {
  const sheets = [];
  const re = /<sheet\b[^>]*>/g;
  let match;
  while ((match = re.exec(xml))) {
    const name = getAttribute(match[0], 'name');
    if (isNil(name)) continue;
    const relId = getAttribute(match[0], 'r:id') ?? getAttribute(match[0], 'id');
    const sheetId = getAttribute(match[0], 'sheetId');
    sheets.push({ name, rId: relId, sheetId });
  }
  return sheets;
}

function extractTextTags(xml) {
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let out = '';
  let match;
  while ((match = re.exec(xml))) out += decodeXmlEntities(match[1]);
  return out;
}

function parseSharedStrings(xml) {
  const strings = [];
  let pos = 0;
  while (pos < xml.length) {
    const el = findNextElement(xml, pos, ['si']);
    if (!el) break;
    const withoutPhonetic = el.inner.replace(/<rPh\b[\s\S]*?<\/rPh>/gi, '');
    strings.push(extractTextTags(withoutPhonetic));
    pos = el.afterEnd;
  }
  return strings;
}

function columnLettersToIndex(letters) {
  let index = 0;
  for (const ch of String(letters).toUpperCase()) {
    const code = ch.charCodeAt(0);
    if (code < 65 || code > 90) return -1;
    index = index * 26 + (code - 64);
  }
  return index - 1;
}

function parseWorksheetCell(openTag, inner, sharedStrings) {
  const type = getAttribute(openTag, 't');
  const valueMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/i.exec(inner);
  const rawValue = valueMatch ? decodeXmlEntities(valueMatch[1]) : null;
  const inlineString = () => {
    const isMatch = /<is\b[^>]*>([\s\S]*?)<\/is>/i.exec(inner);
    return extractTextTags(isMatch ? isMatch[1] : inner);
  };
  if (type === 's') {
    if (isNil(rawValue) || rawValue.trim() === '') return null;
    const idx = parseInt(rawValue.trim(), 10);
    if (Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length) return sharedStrings[idx];
    return null;
  }
  if (type === 'inlineStr') return inlineString();
  if (type === 'b') {
    if (isNil(rawValue) || rawValue.trim() === '') return null;
    const normalized = rawValue.trim().toLowerCase();
    return normalized === '1' || normalized === 'true';
  }
  if (type === 'str' || type === 'e' || type === 'd') {
    return isNil(rawValue) ? null : rawValue;
  }
  if (type === 'n' || isNil(type) || type === '') {
    if (isNil(rawValue) || rawValue.trim() === '') return null;
    const trimmed = rawValue.trim();
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : rawValue;
  }
  if (!isNil(rawValue)) return rawValue;
  if (/<is\b/i.test(inner)) return inlineString();
  return null;
}

function parseWorksheet(xml, sharedStrings, maxRowsPerSheet) {
  const rows = [];
  let truncated = false;
  let pos = 0;
  while (pos < xml.length) {
    const rowEl = findNextElement(xml, pos, ['row']);
    if (!rowEl) break;
    if (rows.length >= maxRowsPerSheet) {
      truncated = true;
      break;
    }
    const cells = [];
    let cellPos = 0;
    let sequentialIndex = 0;
    while (cellPos < rowEl.inner.length) {
      const cellEl = findNextElement(rowEl.inner, cellPos, ['c']);
      if (!cellEl) break;
      const ref = getAttribute(cellEl.openTag, 'r');
      let colIndex = sequentialIndex;
      if (ref) {
        const lettersMatch = /^([A-Za-z]+)/.exec(ref);
        if (lettersMatch) {
          const parsed = columnLettersToIndex(lettersMatch[1]);
          if (parsed >= 0) colIndex = parsed;
        }
      }
      if (colIndex >= 0 && colIndex <= 16383) {
        while (cells.length < colIndex) cells.push(null);
        cells[colIndex] = parseWorksheetCell(cellEl.openTag, cellEl.inner, sharedStrings);
      }
      sequentialIndex = colIndex + 1;
      cellPos = cellEl.afterEnd;
    }
    rows.push(cells);
    pos = rowEl.afterEnd;
  }
  const maxCol = rows.reduce((max, row) => Math.max(max, row.length), 0);
  for (const row of rows) {
    while (row.length < maxCol) row.push(null);
  }
  return { rows, truncated };
}

async function parseXlsx(safeZip, ctx) {
  if (!safeZip.has('xl/workbook.xml')) {
    fail('Invalid XLSX file: xl/workbook.xml not found');
  }
  const workbookXml = await safeZip.readText('xl/workbook.xml');
  const relsXml = safeZip.has('xl/_rels/workbook.xml.rels')
    ? await safeZip.readText('xl/_rels/workbook.xml.rels')
    : null;
  const rels = parseRelationships(relsXml);
  let sheetDefs = parseWorkbookSheets(workbookXml);
  if (!sheetDefs.length) {
    const files = safeZip
      .list()
      .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const na = parseInt(/(\d+)\.xml$/i.exec(a)?.[1] || '0', 10);
        const nb = parseInt(/(\d+)\.xml$/i.exec(b)?.[1] || '0', 10);
        return na - nb;
      });
    if (!files.length) fail('Invalid XLSX file: no worksheets found');
    sheetDefs = files.map((file, index) => ({ name: `Sheet${index + 1}`, file }));
  }
  let sharedStrings = [];
  if (safeZip.has('xl/sharedStrings.xml')) {
    const sharedXml = await safeZip.readText('xl/sharedStrings.xml');
    sharedStrings = parseSharedStrings(sharedXml);
  }
  const sections = [];
  for (let i = 0; i < sheetDefs.length; i++) {
    const def = sheetDefs[i];
    let sheetPath = null;
    if (def.rId && rels.has(def.rId)) {
      sheetPath = resolveRelativeZipPath('xl/workbook.xml', rels.get(def.rId));
    }
    if (!sheetPath || !safeZip.has(sheetPath)) {
      const fallback = `xl/worksheets/sheet${i + 1}.xml`;
      if (safeZip.has(fallback)) sheetPath = fallback;
      else if (def.file && safeZip.has(def.file)) sheetPath = def.file;
    }
    if (!sheetPath || !safeZip.has(sheetPath)) {
      ctx.warnings.push(`Worksheet "${def.name}" is missing from the workbook`);
      continue;
    }
    const xml = await safeZip.readText(sheetPath);
    const { rows, truncated } = parseWorksheet(xml, sharedStrings, ctx.maxRowsPerSheet);
    if (truncated)
      ctx.warnings.push(`Sheet "${def.name}" truncated to ${ctx.maxRowsPerSheet} rows`);
    sections.push({ kind: 'sheet', name: def.name, rows, truncated });
  }
  const coreTitle = await readCoreTitle(safeZip);
  return { sections, title: coreTitle || (sections[0] ? sections[0].name : '') };
}

// ---------------------------------------------------------------------------
// OpenDocument (ODT / ODP / ODS) from content.xml
// ---------------------------------------------------------------------------

function extractOdfText(innerXml) {
  let xml = innerXml || '';
  xml = xml.replace(/<office:annotation\b[\s\S]*?<\/office:annotation>/gi, '');
  xml = xml.replace(/<text:note\b[\s\S]*?<\/text:note>/gi, '');
  xml = xml.replace(/<text:s\b([^>]*)\/>/g, (_match, attrs) => {
    const countMatch = /text:c\s*=\s*["'](\d+)["']/.exec(attrs || '');
    const count = countMatch ? Math.min(parseInt(countMatch[1], 10) || 1, 100) : 1;
    return ' '.repeat(count);
  });
  xml = xml.replace(/<text:tab\b[^>]*\/>/g, '\t');
  xml = xml.replace(/<text:line-break\b[^>]*\/>/g, '\n');
  xml = xml.replace(/<[^>]+>/g, '');
  return decodeXmlEntities(xml);
}

async function readOdfContent(safeZip, label) {
  if (!safeZip.has('content.xml')) fail(`Invalid ${label} file: content.xml not found`);
  const xml = await safeZip.readText('content.xml');
  if (!xml || !xml.trim()) fail(`Invalid ${label} file: content.xml is empty`);
  return xml;
}

function extractOdfCellText(cellInner) {
  const paragraphs = [];
  let pos = 0;
  while (pos < cellInner.length) {
    const el = findNextElement(cellInner, pos, ['text:p', 'text:h']);
    if (!el) break;
    const text = extractOdfText(el.inner).trim();
    if (text) paragraphs.push(text);
    pos = el.afterEnd;
  }
  if (paragraphs.length) return paragraphs.join('\n');
  return extractOdfText(cellInner).trim();
}

function parseOdfCell(cellEl) {
  const openTag = cellEl.openTag || '';
  const valueType = getAttribute(openTag, 'office:value-type');
  const valueAttr = getAttribute(openTag, 'office:value');
  const boolAttr = getAttribute(openTag, 'office:boolean-value');
  const stringAttr = getAttribute(openTag, 'office:string-value');
  const text = extractOdfCellText(cellEl.inner);
  if (valueType === 'float' || valueType === 'percentage' || valueType === 'currency') {
    const raw = valueAttr !== null && valueAttr !== '' ? valueAttr : text;
    const num = Number(raw);
    if (raw !== '' && Number.isFinite(num)) return num;
    return text !== '' ? text : null;
  }
  if (valueType === 'boolean') {
    if (boolAttr !== null) return boolAttr.toLowerCase() === 'true';
    if (valueAttr !== null) return valueAttr === '1' || valueAttr.toLowerCase() === 'true';
    return text.toLowerCase() === 'true';
  }
  if (valueType === 'string') {
    if (stringAttr !== null) return stringAttr;
    return text !== '' ? text : null;
  }
  if (valueType === 'date' || valueType === 'time') {
    if (text !== '') return text;
    if (stringAttr !== null) return stringAttr;
    if (valueAttr !== null) return valueAttr;
    return null;
  }
  return text !== '' ? text : null;
}

function parseOdfRows(tblInner, maxRows) {
  const rows = [];
  let truncated = false;
  let pos = 0;
  while (pos < tblInner.length) {
    const rowEl = findNextElement(tblInner, pos, ['table:table-row']);
    if (!rowEl) break;
    if (rows.length >= maxRows) {
      truncated = true;
      break;
    }
    const row = [];
    let cellPos = 0;
    while (cellPos < rowEl.inner.length) {
      const cellEl = findNextElement(rowEl.inner, cellPos, [
        'table:table-cell',
        'table:covered-table-cell',
      ]);
      if (!cellEl) break;
      if (cellEl.tagName === 'table:covered-table-cell') row.push(null);
      else row.push(parseOdfCell(cellEl));
      cellPos = cellEl.afterEnd;
    }
    rows.push(row);
    pos = rowEl.afterEnd;
  }
  const maxCol = rows.reduce((max, row) => Math.max(max, row.length), 0);
  for (const row of rows) {
    while (row.length < maxCol) row.push(null);
  }
  return { rows, truncated };
}

function parseOdfTable(tblInner) {
  return parseOdfRows(tblInner, Infinity).rows;
}

async function parseOdt(safeZip, ctx) {
  const xml = await readOdfContent(safeZip, 'ODT');
  const sections = [];
  let pos = 0;
  while (pos < xml.length) {
    const el = findNextElement(xml, pos, ['text:h', 'text:p', 'table:table']);
    if (!el) break;
    if (el.tagName === 'table:table') {
      const rows = parseOdfTable(el.inner);
      if (rows.length) sections.push({ kind: 'table', rows });
    } else if (el.tagName === 'text:h') {
      const text = extractOdfText(el.inner).trim();
      if (text) {
        const levelRaw = getAttribute(el.openTag, 'text:outline-level');
        let level = 1;
        if (levelRaw && /^\d+$/.test(levelRaw)) {
          level = Math.min(6, Math.max(1, parseInt(levelRaw, 10)));
        }
        sections.push({ kind: 'heading', level, text });
      }
    } else {
      const text = extractOdfText(el.inner).trim();
      if (text) sections.push({ kind: 'paragraph', text });
    }
    pos = el.afterEnd;
  }
  if (!sections.length) {
    if (!/<office:|<text:p\b|<text:h\b|<table:table\b/i.test(xml)) {
      fail('Invalid ODT file: could not parse content.xml');
    }
    ctx.warnings.push('Document contains no readable text');
  }
  const firstHeading = sections.find((section) => section.kind === 'heading' && section.text);
  const title = (await readOdfTitle(safeZip)) || (firstHeading ? firstHeading.text : '');
  return { sections, title };
}

function extractOdfParagraphs(inner) {
  const paragraphs = [];
  let pos = 0;
  while (pos < inner.length) {
    const el = findNextElement(inner, pos, ['text:h', 'text:p']);
    if (!el) break;
    const text = extractOdfText(el.inner).trim();
    if (text) paragraphs.push(text);
    pos = el.afterEnd;
  }
  return paragraphs;
}

async function parseOdp(safeZip, ctx) {
  const xml = await readOdfContent(safeZip, 'ODP');
  const pages = [];
  let pos = 0;
  while (pos < xml.length) {
    const el = findNextElement(xml, pos, ['draw:page']);
    if (!el) break;
    pages.push(el);
    pos = el.afterEnd;
  }
  if (!pages.length) {
    if (!/<office:|<draw:page\b/i.test(xml)) {
      fail('Invalid ODP file: could not parse content.xml');
    }
    ctx.warnings.push('Presentation contains no slides');
    return { sections: [], title: await readOdfTitle(safeZip) };
  }
  const totalSlides = pages.length;
  let selected = pages;
  if (totalSlides > ctx.maxSlides) {
    selected = pages.slice(0, ctx.maxSlides);
    ctx.warnings.push(
      `Presentation has ${totalSlides} slides; truncated to the first ${ctx.maxSlides} slides`
    );
  }
  const sections = [];
  for (let i = 0; i < selected.length; i++) {
    const pageInner = selected[i].inner;
    const noteTexts = [];
    const notesRe = /<presentation:notes\b[^>]*>([\s\S]*?)<\/presentation:notes>/gi;
    let notesMatch;
    while ((notesMatch = notesRe.exec(pageInner))) {
      const noteParas = extractOdfParagraphs(notesMatch[1]);
      if (noteParas.length) noteTexts.push(noteParas.join('\n'));
    }
    const notes = noteTexts.join('\n');
    const contentInner = pageInner.replace(
      /<presentation:notes\b[\s\S]*?<\/presentation:notes>/gi,
      ''
    );
    const paragraphs = extractOdfParagraphs(contentInner);
    const title = paragraphs.length ? paragraphs[0] : '';
    const bullets = paragraphs.slice(1);
    const slide = { kind: 'slide', number: i + 1, title, paragraphs: bullets };
    if (notes) slide.notes = notes;
    sections.push(slide);
  }
  const firstSlideTitle = sections.find((section) => section.title)?.title || '';
  const title = (await readOdfTitle(safeZip)) || firstSlideTitle;
  return { sections, title };
}

async function parseOds(safeZip, ctx) {
  const xml = await readOdfContent(safeZip, 'ODS');
  const tableEls = [];
  let pos = 0;
  while (pos < xml.length) {
    const el = findNextElement(xml, pos, ['table:table']);
    if (!el) break;
    tableEls.push(el);
    pos = el.afterEnd;
  }
  if (!tableEls.length) {
    if (!/<office:|<table:table\b/i.test(xml)) {
      fail('Invalid ODS file: could not parse content.xml');
    }
    ctx.warnings.push('Spreadsheet contains no sheets');
    return { sections: [], title: await readOdfTitle(safeZip) };
  }
  const sections = [];
  for (let i = 0; i < tableEls.length; i++) {
    const el = tableEls[i];
    const name = getAttribute(el.openTag, 'table:name') || `Sheet${i + 1}`;
    const { rows, truncated } = parseOdfRows(el.inner, ctx.maxRowsPerSheet);
    if (truncated) ctx.warnings.push(`Sheet "${name}" truncated to ${ctx.maxRowsPerSheet} rows`);
    sections.push({ kind: 'sheet', name, rows, truncated });
  }
  const title = (await readOdfTitle(safeZip)) || (sections[0] ? sections[0].name : '');
  return { sections, title };
}

// ---------------------------------------------------------------------------
// Generic renderers: sections → text / Markdown / HTML
// ---------------------------------------------------------------------------

function markdownTable(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  const colCount = rows.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0);
  if (colCount === 0) return '';
  const cell = (value) =>
    String(value ?? '')
      .replace(/\|/g, '\\|')
      .replace(/\r?\n/g, '<br>');
  const header = rows[0] || [];
  const headerLine =
    '| ' + Array.from({ length: colCount }, (_, i) => cell(header[i])).join(' | ') + ' |';
  const separatorLine = '| ' + Array.from({ length: colCount }, () => '---').join(' | ') + ' |';
  const bodyLines = rows.slice(1).map((row) => {
    const cells = Array.from({ length: colCount }, (_, i) =>
      cell(Array.isArray(row) ? row[i] : undefined)
    );
    return '| ' + cells.join(' | ') + ' |';
  });
  return [headerLine, separatorLine, ...bodyLines].join('\n');
}

function textTable(rows) {
  if (!Array.isArray(rows)) return '';
  return rows
    .map((row) =>
      (Array.isArray(row) ? row : [])
        .map((value) =>
          String(value ?? '')
            .replace(/\r?\n/g, ' ')
            .replace(/\t/g, ' ')
        )
        .join('\t')
    )
    .join('\n');
}

function makeListPrefixer() {
  const counters = {};
  let prevKind = null;
  let prevOrdered = false;
  let prevLevel = 0;
  return (section) => {
    if (!section || section.kind !== 'list-item') {
      prevKind = section ? section.kind : null;
      prevOrdered = false;
      prevLevel = 0;
      return null;
    }
    const level =
      typeof section.level === 'number' && section.level > 0 ? Math.floor(section.level) : 0;
    let number = 0;
    if (section.ordered) {
      const consecutive = prevKind === 'list-item' && prevOrdered && prevLevel === level;
      number = consecutive ? (counters[level] || 0) + 1 : 1;
      counters[level] = number;
    }
    prevKind = 'list-item';
    prevOrdered = !!section.ordered;
    prevLevel = level;
    return {
      indent: '  '.repeat(level),
      marker: section.ordered ? `${number}. ` : '- ',
      level,
      number,
    };
  };
}

function renderText(sections) {
  const lines = [];
  const prefixer = makeListPrefixer();
  for (const section of sections || []) {
    const list = prefixer(section);
    if (!section) continue;
    switch (section.kind) {
      case 'heading':
      case 'paragraph':
        lines.push(section.text);
        break;
      case 'list-item':
        lines.push(`${list.indent}${list.marker}${section.text}`);
        break;
      case 'table':
        lines.push(textTable(section.rows));
        break;
      case 'code':
        lines.push(section.text);
        break;
      case 'slide': {
        lines.push(`Slide ${section.number}`);
        if (section.title) lines.push(section.title);
        for (const paragraph of section.paragraphs || []) lines.push(paragraph);
        if (section.notes) lines.push(`Notes: ${section.notes.replace(/\r?\n/g, ' ')}`);
        break;
      }
      case 'sheet': {
        lines.push(`Sheet: ${section.name}`);
        if (section.rows && section.rows.length) lines.push(textTable(section.rows));
        break;
      }
      default:
        break;
    }
  }
  return lines.filter((line) => line !== '' && line !== undefined).join('\n');
}

function renderMarkdown(sections) {
  const blocks = [];
  const prefixer = makeListPrefixer();
  for (const section of sections || []) {
    const list = prefixer(section);
    if (!section) continue;
    switch (section.kind) {
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(section.level) || 1));
        blocks.push(`${'#'.repeat(level)} ${section.text}`);
        break;
      }
      case 'paragraph':
        blocks.push(section.text);
        break;
      case 'list-item':
        blocks.push(`${list.indent}${list.marker}${section.text}`);
        break;
      case 'table': {
        const table = markdownTable(section.rows);
        if (table) blocks.push(table);
        break;
      }
      case 'code':
        blocks.push('```\n' + section.text + '\n```');
        break;
      case 'slide': {
        const lines = [`## Slide ${section.number}`];
        if (section.title) lines.push(`### ${section.title}`);
        if (section.paragraphs && section.paragraphs.length) {
          for (const paragraph of section.paragraphs) lines.push(`- ${paragraph}`);
        }
        if (section.notes) lines.push(`**Notes:** ${section.notes}`);
        blocks.push(lines.join('\n'));
        break;
      }
      case 'sheet': {
        const lines = [`## Sheet: ${section.name}`];
        const table = markdownTable(section.rows || []);
        if (table) lines.push(table);
        blocks.push(lines.join('\n'));
        break;
      }
      default:
        break;
    }
  }
  return blocks.join('\n\n');
}

function renderTableHtml(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  const parts = ['<table>'];
  for (const row of rows) {
    parts.push('<tr>');
    for (const cell of Array.isArray(row) ? row : []) {
      parts.push(`<td>${escapeHtml(cell)}</td>`);
    }
    parts.push('</tr>');
  }
  parts.push('</table>');
  return parts.join('');
}

function renderHtmlBody(sections) {
  const parts = [];
  const list = sections || [];
  let i = 0;
  while (i < list.length) {
    const section = list[i];
    if (!section) {
      i++;
      continue;
    }
    if (section.kind === 'list-item') {
      const ordered = !!section.ordered;
      const tag = ordered ? 'ol' : 'ul';
      parts.push(`<${tag}>`);
      while (
        i < list.length &&
        list[i] &&
        list[i].kind === 'list-item' &&
        !!list[i].ordered === ordered
      ) {
        parts.push(`<li>${escapeHtml(list[i].text)}</li>`);
        i++;
      }
      parts.push(`</${tag}>`);
      continue;
    }
    switch (section.kind) {
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(section.level) || 1));
        parts.push(`<h${level}>${escapeHtml(section.text)}</h${level}>`);
        break;
      }
      case 'paragraph':
        parts.push(`<p>${escapeHtml(section.text)}</p>`);
        break;
      case 'table':
        parts.push(renderTableHtml(section.rows));
        break;
      case 'code':
        parts.push(`<pre><code>${escapeHtml(section.text)}</code></pre>`);
        break;
      case 'slide': {
        const slideParts = ['<section class="slide">'];
        slideParts.push(`<h2>Slide ${escapeHtml(section.number)}</h2>`);
        if (section.title) slideParts.push(`<h3>${escapeHtml(section.title)}</h3>`);
        if (section.paragraphs && section.paragraphs.length) {
          slideParts.push('<ul>');
          for (const paragraph of section.paragraphs) {
            slideParts.push(`<li>${escapeHtml(paragraph)}</li>`);
          }
          slideParts.push('</ul>');
        }
        if (section.notes) {
          slideParts.push(
            `<p class="notes">Notes: ${escapeHtml(section.notes).replace(/\r?\n/g, '<br>')}</p>`
          );
        }
        slideParts.push('</section>');
        parts.push(slideParts.join(''));
        break;
      }
      case 'sheet': {
        const sheetParts = ['<section class="sheet">'];
        sheetParts.push(`<h2>Sheet: ${escapeHtml(section.name)}</h2>`);
        if (section.rows && section.rows.length) {
          sheetParts.push(renderTableHtml(section.rows));
        }
        sheetParts.push('</section>');
        parts.push(sheetParts.join(''));
        break;
      }
      default:
        break;
    }
    i++;
  }
  return parts.join('\n');
}

function wrapHtmlDocument(title, bodyHtml) {
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title || '')}</title>`,
    '<style>',
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;line-height:1.6;color:#1c1917;margin:2rem auto;max-width:960px;padding:0 1.5rem}',
    'h1,h2,h3,h4,h5,h6{line-height:1.25}',
    'table{border-collapse:collapse;width:100%;margin:1rem 0}',
    'th,td{border:1px solid #d6d3d1;padding:0.5rem 0.75rem;text-align:left;vertical-align:top}',
    '.slide{border-bottom:1px solid #e7e5e4;padding-bottom:1.5rem;margin-bottom:1.5rem}',
    '.notes{color:#57534e;font-style:italic}',
    'pre{background:#f5f5f4;padding:1rem;overflow:auto}',
    '</style>',
    '</head>',
    '<body>',
    bodyHtml || '',
    '</body>',
    '</html>',
  ].join('\n');
}

function sanitizeHtml(html) {
  let out = String(html ?? '');
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  out = out.replace(/<script\b[^>]*\/\s*>/gi, '');
  out = out.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '');
  out = out.replace(/<(iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  out = out.replace(/<(iframe|object|embed)\b[^>]*\/\s*>/gi, '');
  out = out.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(
    /\s(?:href|src|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]*)/gi,
    ''
  );
  out = out.replace(/\bjavascript\s*:/gi, '');
  return out;
}

function formatMammothMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .map((message) => {
      if (typeof message === 'string') return message;
      if (message && typeof message.message === 'string') return message.message;
      return String(message);
    })
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Input loading + preprocessing
// ---------------------------------------------------------------------------

function loadInput(input, options) {
  const fsImpl = options.fsImpl || require('fs');
  const pathImpl = options.pathImpl || require('path');
  const maxBytes = options.maxBytes ?? DEFAULT_OPTIONS.maxBytes;
  const explicitExt = normalizeExtension(options.ext);
  if (typeof input === 'string') {
    let stat = null;
    try {
      stat = fsImpl.statSync(input);
    } catch (err) {
      if (err && err.code === 'ENOENT') fail(`File not found (ENOENT): ${input}`);
      fail(`Cannot access file: ${err && err.message ? err.message : input}`);
    }
    if (stat && typeof stat.isDirectory === 'function' && stat.isDirectory()) {
      fail(`Input path is a directory: ${input}`);
    }
    if (stat && typeof stat.size === 'number' && stat.size > maxBytes) {
      fail(`File size (${stat.size} bytes) exceeds the maximum allowed size of ${maxBytes} bytes`);
    }
    let data;
    try {
      data = fsImpl.readFileSync(input);
    } catch (err) {
      fail(`Failed to read file: ${err && err.message ? err.message : input}`);
    }
    const buffer = toBuffer(data);
    if (!buffer) fail('File contents could not be read as a byte buffer');
    if (buffer.length > maxBytes) {
      fail(
        `File size (${buffer.length} bytes) exceeds the maximum allowed size of ${maxBytes} bytes`
      );
    }
    let ext = explicitExt;
    if (!ext && pathImpl && typeof pathImpl.extname === 'function') {
      ext = normalizeExtension(pathImpl.extname(input));
    }
    return { buffer, path: input, ext };
  }
  if (!isBinaryInput(input)) {
    fail('Input must be a Buffer, Uint8Array, or file path');
  }
  const buffer = toBuffer(input);
  if (!buffer) fail('Input could not be read as a byte buffer');
  if (buffer.length > maxBytes) {
    fail(
      `Input size (${buffer.length} bytes) exceeds the maximum allowed size of ${maxBytes} bytes`
    );
  }
  return { buffer, path: null, ext: explicitExt };
}

const PARSERS = {
  docx: parseDocx,
  pptx: parsePptx,
  xlsx: parseXlsx,
  odt: parseOdt,
  odp: parseOdp,
  ods: parseOds,
};

async function runPreview(input, options) {
  const earlyPath = options.pathImpl || require('path');
  let earlyExt = normalizeExtension(options.ext);
  if (
    !earlyExt &&
    typeof input === 'string' &&
    earlyPath &&
    typeof earlyPath.extname === 'function'
  ) {
    earlyExt = normalizeExtension(earlyPath.extname(input));
  }
  if (earlyExt === 'pdf') fail('PDF preview is handled by the PDF viewer');
  const loaded = loadInput(input, options);
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_OPTIONS.maxEntryBytes;
  const maxTotalUncompressed = options.maxTotalUncompressed ?? DEFAULT_OPTIONS.maxTotalUncompressed;
  const maxEntries = options.maxEntries ?? DEFAULT_OPTIONS.maxEntries;
  const maxRowsPerSheet = options.maxRowsPerSheet ?? DEFAULT_OPTIONS.maxRowsPerSheet;
  const maxSlides = options.maxSlides ?? DEFAULT_OPTIONS.maxSlides;

  let type;
  if (loaded.ext) {
    type = TYPE_BY_EXTENSION[loaded.ext];
    if (!type) fail(`Unsupported file type: .${loaded.ext}`);
    if (type === 'pdf') fail('PDF preview is handled by the PDF viewer');
    if (!isZipBuffer(loaded.buffer)) {
      fail(`Invalid ${loaded.ext.toUpperCase()} file: not a valid ZIP archive`);
    }
  } else {
    if (startsWithPdf(loaded.buffer)) fail('PDF preview is handled by the PDF viewer');
    if (!isZipBuffer(loaded.buffer)) {
      fail('Unsupported file type: input is not a recognised Office or OpenDocument ZIP archive');
    }
    type = detectOfficeType(loaded.buffer);
    if (type === 'pdf') fail('PDF preview is handled by the PDF viewer');
    if (type === 'unknown') {
      fail('Unsupported file type: could not identify the Office document');
    }
  }

  const safeZip = await openSafeZip(loaded.buffer, {
    maxEntryBytes,
    maxTotalUncompressed,
    maxEntries,
  });
  const warnings = [];
  const ctx = {
    warnings,
    maxRowsPerSheet,
    maxSlides,
    mammothImpl: options.mammothImpl,
    buffer: loaded.buffer,
  };
  const parsed = await PARSERS[type](safeZip, ctx);
  const pathImpl = options.pathImpl || require('path');
  const baseName =
    loaded.path && pathImpl && typeof pathImpl.basename === 'function'
      ? pathImpl.basename(loaded.path)
      : '';
  const fallbackTitle = baseName ? baseName.replace(/\.[^.]+$/, '') : '';
  const title = parsed.title || fallbackTitle;
  const sections = parsed.sections || [];
  const result = {
    success: true,
    type,
    title,
    sections,
    text: renderText(sections),
    markdown: renderMarkdown(sections),
    html: wrapHtmlDocument(title, renderHtmlBody(sections)),
    warnings,
  };
  return { result, buffer: loaded.buffer, type, title };
}

async function previewOfficeInternal(input, options = {}) {
  try {
    return await runPreview(input, options);
  } catch (err) {
    if (err instanceof UserError) {
      return { result: { success: false, error: err.message } };
    }
    return {
      result: {
        success: false,
        error: `Failed to preview file: ${err && err.message ? err.message : 'Unknown error'}`,
      },
    };
  }
}

/**
 * Preview an Office/OpenDocument file as structured sections plus text, Markdown
 * and escaped HTML.
 *
 * Validation and parse failures resolve to `{ success:false, error }` — this
 * function never throws for user errors.
 *
 * @param {Buffer|Uint8Array|string} input Buffer/Uint8Array or file path
 * @param {object} [options]
 * @param {string} [options.ext] Extension override (e.g. 'docx')
 * @param {object} [options.fsImpl] Injectable fs module
 * @param {object} [options.pathImpl] Injectable path module
 * @param {number} [options.maxBytes=52428800]
 * @param {number} [options.maxEntryBytes=20971520]
 * @param {number} [options.maxTotalUncompressed=157286400]
 * @param {number} [options.maxRowsPerSheet=500]
 * @param {number} [options.maxSlides=200]
 * @param {number} [options.maxEntries=2000]
 * @param {object|null} [options.mammothImpl] Injectable mammoth module
 * @returns {Promise<object>}
 */
async function previewOfficeFile(input, options = {}) {
  const { result } = await previewOfficeInternal(input, options);
  return result;
}

/**
 * Convert an Office document to a safe standalone HTML document. DOCX uses
 * mammoth.convertToHtml when available (sanitized) and falls back to the
 * built-in escaped renderer; PPTX/XLSX/ODF use the built-in renderer.
 *
 * @param {Buffer|Uint8Array|string} input
 * @param {object} [options] Same options as previewOfficeFile
 * @returns {Promise<{success:boolean, html?:string, error?:string, warnings:string[]}>}
 */
async function officeToHtml(input, options = {}) {
  try {
    const internal = await previewOfficeInternal(input, options);
    const result = internal.result;
    if (!result || !result.success) {
      return {
        success: false,
        error: result && result.error ? result.error : 'Failed to convert document to HTML',
        warnings: [],
      };
    }
    if (internal.type === 'docx' && internal.buffer) {
      const mammoth = resolveMammoth(options.mammothImpl);
      if (mammoth && typeof mammoth.convertToHtml === 'function') {
        try {
          const converted = await mammoth.convertToHtml({ buffer: internal.buffer });
          const rawHtml = converted && typeof converted.value === 'string' ? converted.value : '';
          const mammothWarnings = formatMammothMessages(converted && converted.messages);
          if (rawHtml.trim()) {
            return {
              success: true,
              html: wrapHtmlDocument(internal.title, sanitizeHtml(rawHtml)),
              warnings: [...result.warnings, ...mammothWarnings],
            };
          }
          return {
            success: true,
            html: result.html,
            warnings: [...result.warnings, ...mammothWarnings],
          };
        } catch {
          return {
            success: true,
            html: result.html,
            warnings: [
              ...result.warnings,
              'mammoth HTML conversion failed; used fallback renderer',
            ],
          };
        }
      }
    }
    return { success: true, html: result.html, warnings: result.warnings };
  } catch (err) {
    return {
      success: false,
      error: `Failed to convert document to HTML: ${err && err.message ? err.message : err}`,
      warnings: [],
    };
  }
}

/**
 * Convert an Office document to Markdown using the structured preview renderer.
 *
 * @param {Buffer|Uint8Array|string} input
 * @param {object} [options] Same options as previewOfficeFile
 * @returns {Promise<{success:boolean, markdown?:string, error?:string, warnings:string[]}>}
 */
async function officeToMarkdown(input, options = {}) {
  try {
    const { result } = await previewOfficeInternal(input, options);
    if (!result || !result.success) {
      return {
        success: false,
        error: result && result.error ? result.error : 'Failed to convert document to Markdown',
        warnings: [],
      };
    }
    return { success: true, markdown: result.markdown, warnings: result.warnings };
  } catch (err) {
    return {
      success: false,
      error: `Failed to convert document to Markdown: ${err && err.message ? err.message : err}`,
      warnings: [],
    };
  }
}

module.exports = {
  detectOfficeType,
  previewOfficeFile,
  officeToHtml,
  officeToMarkdown,
  getSupportedOfficeExtensions,
  decodeXmlEntities,
  escapeHtml,
  escapeXml,
};

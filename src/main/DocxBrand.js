/**
 * DocxBrand — ConcreteInfo branding for plain / Pandoc-generated DOCX files.
 *
 * Pure XML patching over a PizZip archive (no Electron imports): Inter
 * typography in `word/styles.xml`, branded tables in `word/document.xml`
 * (gray-200 borders, brand header row, zebra body rows, right-aligned
 * numerics) and optional brand header/footer chrome with PAGE/NUMPAGES
 * fields. Existing content, relationships and unrelated parts are preserved,
 * and re-running is idempotent (elements are replaced, not appended).
 *
 * Exposed for tests: `BRAND`, `formatIstDate`, `applyBrandToDocx`,
 * `buildHeaderXml`, `buildFooterXml`, `escapeXml`.
 *
 * @module DocxBrand
 */

const INTER_FONT = 'Inter';
const WHITE = 'FFFFFF';

const BRAND = Object.freeze({
  brand: 'E5461F',
  brandDark: 'C93A18',
  gray900: '1C1917',
  gray800: '292524',
  gray600: '57534E',
  gray200: 'E3E3E3',
  gray50: 'FAFBFC',
  info: '0E9FD8',
});

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REL_HEADER = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';
const REL_FOOTER = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer';
const CT_HEADER = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
const CT_FOOTER = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml';

// Child order tables mirror the OOXML schema so inserted properties stay in a
// valid sequence relative to properties Word itself wrote.
const STYLE_ORDER = [
  'name',
  'aliases',
  'basedOn',
  'next',
  'link',
  'autoRedefine',
  'hidden',
  'uiPriority',
  'semiHidden',
  'unhideWhenUsed',
  'qFormat',
  'locked',
  'personal',
  'personalCompose',
  'personalReply',
  'rsid',
  'pPr',
  'rPr',
  'tblPr',
  'trPr',
  'tcPr',
  'tblStylePr',
];

const RPR_ORDER = [
  'rStyle',
  'rFonts',
  'b',
  'bCs',
  'i',
  'iCs',
  'caps',
  'smallCaps',
  'strike',
  'dstrike',
  'outline',
  'shadow',
  'emboss',
  'imprint',
  'noProof',
  'snapToGrid',
  'vanish',
  'webHidden',
  'color',
  'spacing',
  'w',
  'kern',
  'position',
  'sz',
  'szCs',
  'highlight',
  'u',
  'effect',
  'bdr',
  'shd',
  'fitText',
  'vertAlign',
  'rtl',
  'cs',
  'em',
  'lang',
  'eastAsianLayout',
  'specVanish',
  'oMath',
];

const PPR_ORDER = [
  'pStyle',
  'keepNext',
  'keepLines',
  'pageBreakBefore',
  'framePr',
  'widowControl',
  'numPr',
  'suppressLineNumbers',
  'pBdr',
  'shd',
  'tabs',
  'suppressAutoHyphens',
  'kinsoku',
  'wordWrap',
  'overflowPunct',
  'topLinePunct',
  'autoSpaceDE',
  'autoSpaceDN',
  'bidi',
  'adjustRightInd',
  'snapToGrid',
  'spacing',
  'ind',
  'contextualSpacing',
  'mirrorIndents',
  'suppressOverlap',
  'jc',
  'textDirection',
  'textAlignment',
  'textboxTightWrap',
  'outlineLvl',
  'divId',
  'cnfStyle',
  'rPr',
  'sectPr',
  'pPrChange',
];

const TCPR_ORDER = [
  'cnfStyle',
  'tcW',
  'gridSpan',
  'hMerge',
  'vMerge',
  'tcBorders',
  'shd',
  'noWrap',
  'tcMar',
  'textDirection',
  'tcFitText',
  'vAlign',
  'hideMark',
  'headers',
  'cellIns',
  'cellDel',
  'cellMerge',
  'tcPrChange',
];

const TBLPR_ORDER = [
  'tblStyle',
  'tblpPr',
  'tblOverlap',
  'bidiVisual',
  'tblStyleRowBandSize',
  'tblStyleColBandSize',
  'tblW',
  'jc',
  'tblCellSpacing',
  'tblInd',
  'tblBorders',
  'shd',
  'tblLayout',
  'tblCellMar',
  'tblLook',
  'tblCaption',
  'tblDescription',
  'tblPrChange',
];

const TABLE_CHILD_ORDER = ['tblPr', 'tblGrid', 'tr'];
const CELL_CHILD_ORDER = ['tcPr', 'p', 'tbl', 'bookmarkStart', 'bookmarkEnd', 'sdt'];
const PARAGRAPH_CHILD_ORDER = [
  'pPr',
  'r',
  'proofErr',
  'permStart',
  'permEnd',
  'bookmarkStart',
  'bookmarkEnd',
  'commentRangeStart',
  'commentRangeEnd',
  'ins',
  'del',
  'moveFrom',
  'moveTo',
  'smartTag',
  'sdt',
  'hyperlink',
  'fldSimple',
  'subDoc',
];
const RUN_CHILD_ORDER = [
  'rPr',
  't',
  'tab',
  'br',
  'cr',
  'drawing',
  'fldChar',
  'instrText',
  'sym',
  'object',
  'pict',
];
const DOC_DEFAULTS_ORDER = ['rPrDefault', 'pPrDefault'];
const STYLES_ROOT_ORDER = ['docDefaults', 'latentStyles', 'style', 'tblStylePr'];

// Per-style typography (only patched when the style exists in styles.xml).
const STYLE_PROPS = {
  Normal: { font: INTER_FONT, sz: 21, color: BRAND.gray900 },
  Title: { font: INTER_FONT, sz: 48, bold: true, color: BRAND.gray900 },
  Subtitle: { font: INTER_FONT, color: BRAND.brandDark },
  Heading1: { font: INTER_FONT, sz: 40, bold: true, color: BRAND.gray900 },
  Heading2: { font: INTER_FONT, sz: 30, bold: true, color: BRAND.brandDark },
  Heading3: { font: INTER_FONT, sz: 24, bold: true, color: BRAND.gray900 },
  Heading4: { font: INTER_FONT, sz: 22, bold: true, color: BRAND.gray900 },
  Heading5: { font: INTER_FONT, sz: 22, bold: true, color: BRAND.gray900 },
  Heading6: { font: INTER_FONT, sz: 22, bold: true, color: BRAND.gray900 },
  Hyperlink: { color: BRAND.info },
};

const NUMERIC_CELL_RE = /^[₹$]?-?[\d,]+(\.\d+)?%?$/;

/**
 * Escape text for safe embedding in XML text nodes and attribute values.
 *
 * @param {*} value Raw value
 * @returns {string} XML-safe text
 */
function escapeXml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Format a date as DD/MM/YYYY in Asia/Kolkata (IST).
 *
 * @param {Date|string|number} [date] Date to format (defaults to now)
 * @returns {string} `DD/MM/YYYY`
 */
function formatIstDate(date = new Date()) {
  const value =
    date === null || date === undefined ? new Date() : date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) throw new RangeError('Invalid date');
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(value);
  const get = (type) => (parts.find((p) => p.type === type) || {}).value || '';
  return `${get('day')}/${get('month')}/${get('year')}`;
}

/** Build the brand header part XML. */
function buildHeaderXml(options = {}) {
  const title = options.title === null || options.title === undefined ? '' : String(options.title);
  const text = title ? `ConcreteInfo · ${title}` : 'ConcreteInfo';
  const rPr =
    `<w:rPr><w:rFonts w:ascii="${INTER_FONT}" w:hAnsi="${INTER_FONT}" w:cs="${INTER_FONT}"/>` +
    `<w:color w:val="${BRAND.gray600}"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr>`;
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:hdr xmlns:w="${W_NS}" xmlns:r="${R_NS}">\n` +
    `  <w:p>\n` +
    `    <w:pPr>\n` +
    `      <w:pBdr>\n` +
    `        <w:bottom w:val="single" w:sz="8" w:space="4" w:color="${BRAND.brand}"/>\n` +
    `      </w:pBdr>\n` +
    `      <w:jc w:val="right"/>\n` +
    `    </w:pPr>\n` +
    `    <w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>\n` +
    `  </w:p>\n` +
    `</w:hdr>\n`
  );
}

/** Build the brand footer part XML with valid PAGE / NUMPAGES field runs. */
function buildFooterXml(options = {}) {
  const version =
    options.version === null || options.version === undefined ? 'v1.0' : String(options.version);
  const date = formatIstDate(options.date);
  const rPr =
    `<w:rPr><w:rFonts w:ascii="${INTER_FONT}" w:hAnsi="${INTER_FONT}" w:cs="${INTER_FONT}"/>` +
    `<w:color w:val="${BRAND.gray600}"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr>`;
  const fieldRuns = (instruction) =>
    [
      `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r>`,
      `<w:r>${rPr}<w:instrText xml:space="preserve"> ${instruction} </w:instrText></w:r>`,
      `<w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r>`,
      `<w:r>${rPr}<w:t>1</w:t></w:r>`,
      `<w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`,
    ].join('');
  const lead = `Version ${version} · ${date} (IST) · Page `;
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:ftr xmlns:w="${W_NS}" xmlns:r="${R_NS}">\n` +
    `  <w:p>\n` +
    `    <w:pPr><w:jc w:val="center"/></w:pPr>\n` +
    `    <w:r>${rPr}<w:t xml:space="preserve">${escapeXml(lead)}</w:t></w:r>\n` +
    `    ${fieldRuns('PAGE')}\n` +
    `    <w:r>${rPr}<w:t xml:space="preserve"> of </w:t></w:r>\n` +
    `    ${fieldRuns('NUMPAGES')}\n` +
    `  </w:p>\n` +
    `</w:ftr>\n`
  );
}

// ---------------------------------------------------------------------------
// XML scan helpers (limited to the WordprocessingML `w:` vocabulary)
// ---------------------------------------------------------------------------

function findTagEnd(xml, from) {
  let quote = null;
  for (let i = from; i < xml.length; i += 1) {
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

/**
 * Index direct children of an XML fragment. Each entry carries absolute
 * offsets into the fragment, its opening/closing tags and inner XML.
 */
function indexChildren(xml) {
  const children = [];
  let depth = 0;
  let current = null;
  let pos = 0;
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) break;
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      pos = end === -1 ? xml.length : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      pos = end === -1 ? xml.length : end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      pos = end === -1 ? xml.length : end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      pos = end === -1 ? xml.length : end + 1;
      continue;
    }
    const gt = findTagEnd(xml, lt + 1);
    if (gt === -1) break;
    const raw = xml.slice(lt, gt + 1);
    if (raw.startsWith('</')) {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && current) {
          current.closeStart = lt;
          current.closeTag = raw;
          current.end = gt + 1;
          current.inner = xml.slice(current.openEnd, lt);
          children.push(current);
          current = null;
        }
      }
    } else {
      const nameMatch = /^<\s*([A-Za-z_][\w.:-]*)/.exec(raw);
      const qname = nameMatch ? nameMatch[1] : '';
      const local = qname.includes(':') ? qname.slice(qname.indexOf(':') + 1) : qname;
      const selfClosing = /\/\s*>$/.test(raw);
      if (depth === 0) {
        if (selfClosing) {
          children.push({
            name: local,
            qname,
            start: lt,
            openEnd: gt + 1,
            closeStart: gt + 1,
            end: gt + 1,
            openTag: raw,
            closeTag: '',
            inner: '',
            selfClosing: true,
          });
        } else {
          current = {
            name: local,
            qname,
            start: lt,
            openEnd: gt + 1,
            closeStart: -1,
            end: -1,
            openTag: raw,
            closeTag: '',
            inner: '',
            selfClosing: false,
          };
          depth = 1;
        }
      } else if (!selfClosing) {
        depth += 1;
      }
    }
    pos = gt + 1;
  }
  return children;
}

function updateRootInner(xml, update) {
  const root = indexChildren(xml)[0];
  if (!root || root.selfClosing) return xml;
  return xml.slice(0, root.openEnd) + update(root.inner) + xml.slice(root.closeStart);
}

function mapDirectChildren(xml, tag, transform) {
  const children = indexChildren(xml);
  let out = '';
  let cursor = 0;
  for (const child of children) {
    if (child.name !== tag) continue;
    out += xml.slice(cursor, child.start) + transform(xml.slice(child.start, child.end));
    cursor = child.end;
  }
  return out + xml.slice(cursor);
}

function insertChildOrdered(xml, tag, block, order) {
  const targetIndex = order.indexOf(tag);
  if (targetIndex !== -1) {
    for (const child of indexChildren(xml)) {
      const childIndex = order.indexOf(child.name);
      if (childIndex !== -1 && childIndex > targetIndex) {
        return xml.slice(0, child.start) + block + xml.slice(child.start);
      }
    }
  }
  return xml + block;
}

/**
 * Ensure `<w:tag>` exists directly inside `xml`, preserving its existing
 * attributes/content when present, and let `updateInner` rewrite the inside.
 */
function upsertChild(xml, tag, order, updateInner) {
  const existing = indexChildren(xml).find((c) => c.name === tag);
  if (existing) {
    const newInner = updateInner(existing.inner);
    if (existing.selfClosing) {
      const open = existing.openTag.replace(/\/\s*>$/, '>');
      return (
        xml.slice(0, existing.start) + open + newInner + `</w:${tag}>` + xml.slice(existing.end)
      );
    }
    return (
      xml.slice(0, existing.start) +
      existing.openTag +
      newInner +
      existing.closeTag +
      xml.slice(existing.end)
    );
  }
  const newInner = updateInner('');
  return insertChildOrdered(xml, tag, `<w:${tag}>${newInner}</w:${tag}>`, order);
}

function removeTag(xml, tag) {
  const selfClosing = new RegExp(`<w:${tag}\\b[^>]*/>`, 'g');
  const paired = new RegExp(`<w:${tag}\\b[^>]*>[\\s\\S]*?</w:${tag}>`, 'g');
  return xml.replace(selfClosing, '').replace(paired, '');
}

function findOpening(xml, tag, from) {
  const needle = `<w:${tag}`;
  let idx = xml.indexOf(needle, from);
  while (idx !== -1) {
    const ch = xml[idx + needle.length];
    if (ch === '>' || ch === '/' || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      return idx;
    }
    idx = xml.indexOf(needle, idx + needle.length);
  }
  return -1;
}

function findMatchingClose(xml, tag, from) {
  const close = `</w:${tag}>`;
  let depth = 1;
  let pos = from;
  while (pos < xml.length) {
    const nextOpen = findOpening(xml, tag, pos);
    const nextClose = xml.indexOf(close, pos);
    if (nextClose === -1) return -1;
    if (nextOpen !== -1 && nextOpen < nextClose) {
      const openEnd = findTagEnd(xml, nextOpen + 1);
      if (openEnd === -1) return -1;
      if (!/\/\s*>$/.test(xml.slice(nextOpen, openEnd + 1))) depth += 1;
      pos = openEnd + 1;
    } else {
      depth -= 1;
      if (depth === 0) return nextClose;
      pos = nextClose + close.length;
    }
  }
  return -1;
}

/**
 * Apply `transform(blockXml)` to every `<w:tag>…</w:tag>` block anywhere in
 * `xml` (nested blocks of the same tag are treated as one block).
 */
function transformTagBlocks(xml, tag, transform) {
  const close = `</w:${tag}>`;
  let out = '';
  let cursor = 0;
  let search = 0;
  while (search < xml.length) {
    const start = findOpening(xml, tag, search);
    if (start === -1) break;
    const openEnd = findTagEnd(xml, start + 1);
    if (openEnd === -1) break;
    if (/\/\s*>$/.test(xml.slice(start, openEnd + 1))) {
      search = openEnd + 1;
      continue;
    }
    const closeStart = findMatchingClose(xml, tag, openEnd + 1);
    if (closeStart === -1) break;
    const end = closeStart + close.length;
    out += xml.slice(cursor, start) + transform(xml.slice(start, end));
    cursor = end;
    search = end;
  }
  return out + xml.slice(cursor);
}

// ---------------------------------------------------------------------------
// Run / paragraph property patching
// ---------------------------------------------------------------------------

function applyRPrProps(rPrInner, props) {
  let xml = rPrInner;
  if (props.font) {
    const font = escapeXml(props.font);
    xml = removeTag(xml, 'rFonts');
    xml = insertChildOrdered(
      xml,
      'rFonts',
      `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>`,
      RPR_ORDER
    );
  }
  if (props.bold) {
    xml = removeTag(xml, 'b');
    xml = insertChildOrdered(xml, 'b', '<w:b/>', RPR_ORDER);
  }
  if (props.color) {
    xml = removeTag(xml, 'color');
    xml = insertChildOrdered(xml, 'color', `<w:color w:val="${props.color}"/>`, RPR_ORDER);
  }
  if (props.sz) {
    xml = removeTag(xml, 'sz');
    xml = removeTag(xml, 'szCs');
    xml = insertChildOrdered(xml, 'sz', `<w:sz w:val="${props.sz}"/>`, RPR_ORDER);
    xml = insertChildOrdered(xml, 'szCs', `<w:szCs w:val="${props.sz}"/>`, RPR_ORDER);
  }
  if (props.shading) {
    xml = removeTag(xml, 'shd');
    xml = insertChildOrdered(xml, 'shd', buildShdXml(props.shading), RPR_ORDER);
  }
  return xml;
}

function buildShdXml(fill) {
  return `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>`;
}

function patchStyleRunProps(styleInner, props) {
  return upsertChild(styleInner, 'rPr', STYLE_ORDER, (rPrInner) => applyRPrProps(rPrInner, props));
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

function patchStyleBlock(block, monospaceFamily) {
  const root = indexChildren(block)[0];
  if (!root || root.name !== 'style') return block;
  const idMatch = /w:styleId\s*=\s*["']([^"']+)["']/.exec(root.openTag);
  if (!idMatch) return block;
  const id = idMatch[1];

  if (id === 'SourceCode') {
    return updateRootInner(block, (inner) => {
      let next = upsertChild(inner, 'pPr', STYLE_ORDER, (pPrInner) => {
        const cleaned = removeTag(pPrInner, 'shd');
        return insertChildOrdered(cleaned, 'shd', buildShdXml(BRAND.gray50), PPR_ORDER);
      });
      next = patchStyleRunProps(next, { font: monospaceFamily, sz: 18 });
      return next;
    });
  }
  if (id === 'VerbatimChar') {
    return updateRootInner(block, (inner) =>
      patchStyleRunProps(inner, { font: monospaceFamily, sz: 18, shading: BRAND.gray50 })
    );
  }
  const props = STYLE_PROPS[id];
  if (!props) return block;
  return updateRootInner(block, (inner) => patchStyleRunProps(inner, props));
}

function patchDocDefaults(xml) {
  return updateRootInner(xml, (inner) =>
    upsertChild(inner, 'docDefaults', STYLES_ROOT_ORDER, (defaultsInner) =>
      upsertChild(defaultsInner, 'rPrDefault', DOC_DEFAULTS_ORDER, (rPrDefaultInner) =>
        upsertChild(rPrDefaultInner, 'rPr', ['rPr'], (rPrInner) =>
          applyRPrProps(rPrInner, { font: INTER_FONT, sz: 21 })
        )
      )
    )
  );
}

function patchStylesXml(xml, monospaceFamily) {
  const hasNormal = /<w:style\b[^>]*w:styleId\s*=\s*["']Normal["']/.test(xml);
  let out = transformTagBlocks(xml, 'style', (block) => patchStyleBlock(block, monospaceFamily));

  if (!hasNormal) {
    out = patchDocDefaults(out);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

function buildTblBordersXml() {
  const sides = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'];
  const body = sides
    .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="${BRAND.gray200}"/>`)
    .join('');
  return `<w:tblBorders>${body}</w:tblBorders>`;
}

function decodeXmlEntities(text) {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function getCellText(xml) {
  let text = '';
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
  let match = re.exec(xml);
  while (match !== null) {
    text += match[1];
    match = re.exec(xml);
  }
  return decodeXmlEntities(text.replace(/<[^>]*>/g, '')).trim();
}

function alignParagraphRight(pXml) {
  return updateRootInner(pXml, (inner) =>
    upsertChild(inner, 'pPr', PARAGRAPH_CHILD_ORDER, (pPrInner) => {
      const cleaned = removeTag(pPrInner, 'jc');
      return insertChildOrdered(cleaned, 'jc', '<w:jc w:val="right"/>', PPR_ORDER);
    })
  );
}

function patchHeaderRun(runXml) {
  return updateRootInner(runXml, (runInner) =>
    upsertChild(runInner, 'rPr', RUN_CHILD_ORDER, (rPrInner) =>
      applyRPrProps(rPrInner, { bold: true, color: WHITE, sz: 19 })
    )
  );
}

function patchCell(cellXml, isHeader, fill) {
  return updateRootInner(cellXml, (cellInner) => {
    let next = upsertChild(cellInner, 'tcPr', CELL_CHILD_ORDER, (tcPrInner) => {
      const cleaned = removeTag(tcPrInner, 'shd');
      return insertChildOrdered(cleaned, 'shd', buildShdXml(fill), TCPR_ORDER);
    });
    if (isHeader) {
      next = transformTagBlocks(next, 'r', patchHeaderRun);
    }
    if (NUMERIC_CELL_RE.test(getCellText(next))) {
      next = mapDirectChildren(next, 'p', alignParagraphRight);
    }
    return next;
  });
}

function rowHasTblHeader(rowInner) {
  const trPr = indexChildren(rowInner).find((c) => c.name === 'trPr');
  if (!trPr) return false;
  return /<w:tblHeader\b[^>]*\/>/.test(trPr.inner);
}

function patchRow(rowXml, isHeader, fill) {
  return updateRootInner(rowXml, (rowInner) => {
    let out = '';
    let cursor = 0;
    for (const cell of indexChildren(rowInner)) {
      if (cell.name !== 'tc') continue;
      out +=
        rowInner.slice(cursor, cell.start) +
        patchCell(rowInner.slice(cell.start, cell.end), isHeader, fill);
      cursor = cell.end;
    }
    return out + rowInner.slice(cursor);
  });
}

function patchTable(tableBlock) {
  return updateRootInner(tableBlock, (tableInner) => {
    const inner = upsertChild(tableInner, 'tblPr', TABLE_CHILD_ORDER, (tblPrInner) => {
      const cleaned = removeTag(tblPrInner, 'tblBorders');
      return insertChildOrdered(cleaned, 'tblBorders', buildTblBordersXml(), TBLPR_ORDER);
    });

    const rows = indexChildren(inner).filter((c) => c.name === 'tr');
    if (rows.length === 0) return inner;

    const headerFlags = rows.map((row) => rowHasTblHeader(row.inner));
    const hasMarkedHeader = headerFlags.some(Boolean);
    let bodyIndex = 0;
    let out = '';
    let cursor = 0;
    rows.forEach((row, index) => {
      const isHeader = hasMarkedHeader ? headerFlags[index] : index === 0;
      const fill = isHeader ? BRAND.brand : bodyIndex % 2 === 0 ? WHITE : BRAND.gray50;
      if (!isHeader) bodyIndex += 1;
      out +=
        inner.slice(cursor, row.start) + patchRow(inner.slice(row.start, row.end), isHeader, fill);
      cursor = row.end;
    });
    return out + inner.slice(cursor);
  });
}

// ---------------------------------------------------------------------------
// Header / footer chrome
// ---------------------------------------------------------------------------

function appendBeforeClose(xml, close, addition) {
  const idx = xml.lastIndexOf(close);
  if (idx === -1) return xml;
  return xml.slice(0, idx) + addition + xml.slice(idx);
}

function ensureContentTypeOverride(xml, partName, contentType) {
  const needle = `PartName="${partName}"`;
  if (xml.includes(needle)) return xml;
  const override = `<Override PartName="${partName}" ContentType="${contentType}"/>`;
  if (xml.includes('</Types>')) return appendBeforeClose(xml, '</Types>', override);
  return xml.replace(/<Types([^>]*)\/>/, `<Types$1>${override}</Types>`);
}

function nextRelId(usedIds) {
  let n = 1;
  while (usedIds.has(`rId${n}`)) n += 1;
  const id = `rId${n}`;
  usedIds.add(id);
  return id;
}

function nextFreePartName(zip, xmls, stem) {
  let n = 1;
  for (;;) {
    const name = `${stem}${n}.xml`;
    const path = `word/${name}`;
    const takenInXml = xmls.some((xml) => xml && xml.includes(`${name}"`));
    if (!zip.file(path) && !takenInXml) return name;
    n += 1;
  }
}

function ensureDocumentRootNamespace(xml) {
  return xml.replace(/<w:document\b[^>]*>/, (tag) => {
    if (/\bxmlns:r\s*=/.test(tag)) return tag;
    return tag.replace(/>$/, ` xmlns:r="${R_NS}">`);
  });
}

function insertSectionReferences(documentXml, refs) {
  const sectMatch = /<w:sectPr(?:\s[^>]*)?\/>|<w:sectPr(?:\s[^>]*)?>[\s\S]*?<\/w:sectPr>/.exec(
    documentXml
  );
  if (sectMatch) {
    const raw = sectMatch[0];
    let updated;
    if (raw.endsWith('/>')) {
      updated = raw.replace(/\/\s*>$/, `>${refs}</w:sectPr>`);
    } else {
      const openEnd = raw.indexOf('>');
      updated = raw.slice(0, openEnd + 1) + refs + raw.slice(openEnd + 1);
    }
    return (
      documentXml.slice(0, sectMatch.index) +
      updated +
      documentXml.slice(sectMatch.index + raw.length)
    );
  }
  if (documentXml.includes('</w:body>')) {
    return documentXml.replace('</w:body>', `<w:sectPr>${refs}</w:sectPr></w:body>`);
  }
  return documentXml;
}

function addBrandChrome(zip, documentXml, options) {
  if (/<w:headerReference\b/.test(documentXml) || /<w:footerReference\b/.test(documentXml)) {
    return documentXml;
  }
  const canAttach =
    /<w:sectPr(?:\s[^>]*)?\/>|<w:sectPr(?:\s[^>]*)?>[\s\S]*?<\/w:sectPr>/.test(documentXml) ||
    documentXml.includes('</w:body>');
  if (!canAttach) return documentXml;

  const relsPath = 'word/_rels/document.xml.rels';
  const ctPath = '[Content_Types].xml';
  const relsFile = zip.file(relsPath);
  const ctFile = zip.file(ctPath);
  let relsXml = relsFile
    ? relsFile.asText()
    : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PKG_REL_NS}"></Relationships>`;
  let ctXml = ctFile
    ? ctFile.asText()
    : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="${CT_NS}"></Types>`;

  const headerName = nextFreePartName(zip, [relsXml, ctXml], 'header');
  const footerName = nextFreePartName(zip, [relsXml, ctXml], 'footer');

  const usedIds = new Set();
  const idRe = /\bId="([^"]+)"/g;
  let idMatch = idRe.exec(relsXml);
  while (idMatch !== null) {
    usedIds.add(idMatch[1]);
    idMatch = idRe.exec(relsXml);
  }
  const headerRid = nextRelId(usedIds);
  const footerRid = nextRelId(usedIds);

  zip.file(`word/${headerName}`, buildHeaderXml({ title: options.title }));
  zip.file(`word/${footerName}`, buildFooterXml(options));

  relsXml = appendBeforeClose(
    relsXml,
    '</Relationships>',
    `<Relationship Id="${headerRid}" Type="${REL_HEADER}" Target="${headerName}"/>` +
      `<Relationship Id="${footerRid}" Type="${REL_FOOTER}" Target="${footerName}"/>`
  );
  zip.file(relsPath, relsXml);

  ctXml = ensureContentTypeOverride(ctXml, `/word/${headerName}`, CT_HEADER);
  ctXml = ensureContentTypeOverride(ctXml, `/word/${footerName}`, CT_FOOTER);
  zip.file(ctPath, ctXml);

  const refs =
    `<w:headerReference w:type="default" r:id="${headerRid}"/>` +
    `<w:footerReference w:type="default" r:id="${footerRid}"/>`;
  return ensureDocumentRootNamespace(insertSectionReferences(documentXml, refs));
}

/**
 * Apply ConcreteInfo branding to a DOCX in place.
 *
 * @param {string} docxPath Path to the .docx (modified in place)
 * @param {{title?: string, version?: string, date?: Date,
 *          monospaceFamily?: string, includeHeaderFooter?: boolean}} [options]
 * @param {{PizZip?: Function, fs?: object}} [io] Injectable dependencies for tests
 * @returns {boolean} true when patched, false when the file is not a DOCX
 */
function applyBrandToDocx(docxPath, options = {}, io = {}) {
  const PizZip = io.PizZip || require('pizzip');
  const fs = io.fs || require('fs');
  const opts = {
    title: options.title === undefined ? '' : String(options.title),
    version: options.version === undefined ? 'v1.0' : String(options.version),
    date: options.date === undefined ? new Date() : options.date,
    monospaceFamily: options.monospaceFamily || 'JetBrains Mono',
    includeHeaderFooter: options.includeHeaderFooter !== false,
  };

  let zip;
  try {
    zip = new PizZip(fs.readFileSync(docxPath));
  } catch {
    return false;
  }

  const documentFile = zip.file('word/document.xml');
  if (!documentFile) return false;

  const stylesFile = zip.file('word/styles.xml');
  if (stylesFile) {
    const stylesXml = patchStylesXml(stylesFile.asText(), opts.monospaceFamily);
    zip.file('word/styles.xml', stylesXml);
  }

  let documentXml = patchTables(documentFile.asText());
  if (opts.includeHeaderFooter) {
    documentXml = addBrandChrome(zip, documentXml, opts);
  }
  zip.file('word/document.xml', documentXml);

  fs.writeFileSync(docxPath, zip.generate({ type: 'nodebuffer' }));
  return true;
}

function patchTables(documentXml) {
  return transformTagBlocks(documentXml, 'tbl', patchTable);
}

module.exports = {
  BRAND,
  formatIstDate,
  applyBrandToDocx,
  buildHeaderXml,
  buildFooterXml,
  escapeXml,
};

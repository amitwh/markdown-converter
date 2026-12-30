/**
 * Branded XLSX (Office Open XML spreadsheet) writer for markdown table export.
 *
 * Builds a valid multi-sheet workbook entirely in-memory with JSZip — no
 * spreadsheet library needed. The package opens with a README sheet (title,
 * generated-at IST timestamp, source, row counts) followed by one sheet per
 * markdown table ("Table 1", "Table 2", …).
 *
 * Data sheets use ConcreteInfo branding (Plus Jakarta Sans, brand `#E5461F`
 * header fill, gray-50 zebra rows, gray-200 borders), frozen header row,
 * auto-filter, autofit columns, print setup with repeating header rows, and
 * Indian number formats (`#,##,##0`, `#,##,##0.00`, `[$₹-en-IN]#,##,##0.00`).
 *
 * Structure of the produced package:
 *   [Content_Types].xml
 *   _rels/.rels                        → points at xl/workbook.xml
 *   xl/workbook.xml                    → README + sheet list + print titles
 *   xl/_rels/workbook.xml.rels         → sheet + styles relationship ids
 *   xl/styles.xml                      → branded styles part
 *   xl/worksheets/sheet1.xml           → README
 *   xl/worksheets/sheet<N>.xml         → one per table
 *
 * @module XlsxExporter
 */

const JSZip = require('jszip');

const FONT_NAME = 'Plus Jakarta Sans';
const BRAND = 'E5461F';
const GRAY_50 = 'FAFBFC';
const GRAY_200 = 'E3E3E3';
const GRAY_900 = '1C1917';

const IST_OFFSET_MS = 330 * 60 * 1000; // +05:30

/** cellXfs indexes shared by the sheet builders and the styles part. */
const XF = {
  DEFAULT: 0,
  HEADER: 1,
  BODY: 2,
  BODY_ZEBRA: 3,
  BODY_INT: 4,
  BODY_DECIMAL: 5,
  BODY_CURRENCY: 6,
  BODY_ZEBRA_INT: 7,
  BODY_ZEBRA_DECIMAL: 8,
  BODY_ZEBRA_CURRENCY: 9,
  README_TITLE: 10,
  README_BODY: 11,
};

/** Excel column letter for a 0-based column index (0→A, 25→Z, 26→AA…). */
function columnLetter(index) {
  let letters = '';
  let n = index;
  while (n >= 0) {
    letters = String.fromCharCode((n % 26) + 65) + letters;
    n = Math.floor(n / 26) - 1;
  }
  return letters;
}

/** Escape text for XML content/attributes. */
function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Plain integers/decimals become numeric cells (preserves leading zeros as text). */
function looksNumeric(value) {
  return /^-?\d+(\.\d+)?$/.test(value) && !/^0\d/.test(value);
}

/** Coerce an option value into a valid Date (falls back to now). */
function resolveDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value;
  }
  if (value !== undefined && value !== null) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date();
}

/** Shift a Date into Asia/Kolkata (+05:30) wall-clock time using UTC getters. */
function shiftToIst(date) {
  return new Date(resolveDate(date).getTime() + IST_OFFSET_MS);
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** Format a Date as an IST (Asia/Kolkata) ISO 8601 timestamp with +05:30. */
function formatIstIso(date) {
  const ist = shiftToIst(date);
  return (
    `${ist.getUTCFullYear()}-${pad2(ist.getUTCMonth() + 1)}-${pad2(ist.getUTCDate())}` +
    `T${pad2(ist.getUTCHours())}:${pad2(ist.getUTCMinutes())}:${pad2(ist.getUTCSeconds())}+05:30`
  );
}

/** Format a Date as DD/MM/YYYY in IST (Asia/Kolkata). */
function formatIstDate(date) {
  const ist = shiftToIst(date);
  return `${pad2(ist.getUTCDate())}/${pad2(ist.getUTCMonth() + 1)}/${ist.getUTCFullYear()}`;
}

/** Canonical numeric text without insignificant decimal zeros. */
function normalizeNumberText(raw) {
  let text = raw;
  if (text.includes('.')) {
    text = text.replace(/0+$/, '').replace(/\.$/, '');
  }
  if (text === '-0' || text === '') {
    text = '0';
  }
  return text;
}

/**
 * Parse a currency string such as "₹1,234.50", "₹ 1234.5" or "-₹1,00,000"
 * into a bare numeric string suitable for a numeric cell, or null.
 */
function parseCurrencyValue(value) {
  const match = /^(-?)₹\s*([\d,]+(?:\.\d+)?)$/.exec(String(value ?? '').trim());
  if (!match) {
    return null;
  }
  const digits = match[2].replace(/,/g, '');
  if (!/\d/.test(digits)) {
    return null;
  }
  return normalizeNumberText(`${match[1] || ''}${digits}`);
}

function inlineCell(ref, text, styleId) {
  const styleAttr = styleId === null || styleId === undefined ? '' : ` s="${styleId}"`;
  // xml:space="preserve" keeps leading/trailing spaces users wrote
  return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}

function numericCell(ref, value, styleId) {
  const styleAttr = styleId === null || styleId === undefined ? '' : ` s="${styleId}"`;
  return `<c r="${ref}"${styleAttr} t="n"><v>${escapeXml(value)}</v></c>`;
}

function bodyStyleId(kind, isZebra) {
  if (kind === 'currency') {
    return isZebra ? XF.BODY_ZEBRA_CURRENCY : XF.BODY_CURRENCY;
  }
  if (kind === 'decimal') {
    return isZebra ? XF.BODY_ZEBRA_DECIMAL : XF.BODY_DECIMAL;
  }
  if (kind === 'integer') {
    return isZebra ? XF.BODY_ZEBRA_INT : XF.BODY_INT;
  }
  return isZebra ? XF.BODY_ZEBRA : XF.BODY;
}

/**
 * Build one data sheet's XML from a table (array of rows of strings).
 *
 * Row 1 is the branded header row (stays text). Body rows alternate white and
 * gray-50 zebra fills, and numeric/currency values become real numbers so
 * Excel can compute on them. `options.styled = true` emits the ConcreteInfo
 * styles; the default keeps the plain worksheet shape for direct callers.
 *
 * @param {string[][]} table Rows of cell strings
 * @param {{ styled?: boolean, generatedAt?: Date|string, date?: Date|string }} [options]
 */
function buildSheetXml(table, options = {}) {
  const rows = Array.isArray(table) ? table : [];
  const opts = options && typeof options === 'object' ? options : {};
  const styled = Boolean(opts.styled);
  const exportedAt = resolveDate(opts.generatedAt ?? opts.date);

  const rowCount = rows.length;
  const colCount = rows.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0);
  const lastColumn = columnLetter(Math.max(colCount - 1, 0));
  const dimensionRef = rowCount > 0 && colCount > 0 ? `A1:${lastColumn}${rowCount}` : 'A1';

  const rowsXml = rows
    .map((row, rowIndex) => {
      const isHeader = rowIndex === 0;
      const bodyIndex = rowIndex - 1;
      const isZebra = !isHeader && bodyIndex % 2 === 1;
      const cells = (Array.isArray(row) ? row : [])
        .map((cell, colIndex) => {
          const ref = `${columnLetter(colIndex)}${rowIndex + 1}`;
          if (isHeader) {
            return inlineCell(ref, cell, styled ? XF.HEADER : null);
          }
          const currency = parseCurrencyValue(cell);
          if (currency !== null) {
            return numericCell(ref, currency, styled ? bodyStyleId('currency', isZebra) : null);
          }
          if (looksNumeric(cell)) {
            const kind = String(cell).includes('.') ? 'decimal' : 'integer';
            return numericCell(ref, String(cell), styled ? bodyStyleId(kind, isZebra) : null);
          }
          return inlineCell(ref, cell, styled ? bodyStyleId('text', isZebra) : null);
        })
        .join('');
      const rowAttrs = styled && isHeader ? ' ht="22" customHeight="1"' : '';
      return `<row r="${rowIndex + 1}"${rowAttrs}>${cells}</row>`;
    })
    .join('');

  // Autofit approximation: longest displayed cell + 2, clamped to 8..42.
  const widths = [];
  for (let col = 0; col < colCount; col += 1) {
    let maxLen = 0;
    rows.forEach((row) => {
      const value = Array.isArray(row) ? row[col] : undefined;
      maxLen = Math.max(maxLen, String(value ?? '').length);
    });
    widths.push(Math.min(42, Math.max(8, maxLen + 2)));
  }
  const colsXml =
    colCount > 0
      ? `<cols>${widths
          .map(
            (width, col) =>
              `<col min="${col + 1}" max="${col + 1}" width="${width}" customWidth="1"/>`
          )
          .join('')}</cols>`
      : '';
  const autoFilterXml = colCount > 0 ? `<autoFilter ref="A1:${lastColumn}${rowCount}"/>` : '';
  const orientation = colCount > 6 ? 'landscape' : 'portrait';
  const footerDate = escapeXml(formatIstDate(exportedAt));

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
    `<dimension ref="${dimensionRef}"/>` +
    '<sheetViews><sheetView workbookViewId="0">' +
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
    '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' +
    '</sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    colsXml +
    `<sheetData>${rowsXml}</sheetData>` +
    autoFilterXml +
    '<pageMargins left="0.59" right="0.59" top="0.59" bottom="0.59" header="0.3" footer="0.3"/>' +
    `<pageSetup orientation="${orientation}" fitToWidth="1" fitToHeight="0"/>` +
    `<headerFooter><oddFooter>&amp;L ConcreteInfo &amp;C &amp;A &amp;R ${footerDate}</oddFooter></headerFooter>` +
    '</worksheet>'
  );
}

/** Build the README worksheet (title, generated-at IST, source, row counts). */
function buildReadmeSheetXml(tables, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const exportedAt = resolveDate(opts.generatedAt ?? opts.date);
  const title = opts.title || 'ConcreteInfo — Markdown Table Export';
  const sourceName = opts.sourceName || 'MarkdownConverter';
  const totalRows = tables.reduce(
    (sum, table) => sum + (Array.isArray(table) ? table.length : 0),
    0
  );

  const rowCells = [
    [inlineCell('A1', title, XF.README_TITLE)],
    [inlineCell('A2', formatIstIso(exportedAt), XF.README_BODY)],
    [inlineCell('A3', `Source: ${sourceName}`, XF.README_BODY)],
    [inlineCell('A4', `Tables: ${tables.length} · Rows: ${totalRows}`, XF.README_BODY)],
  ];
  tables.forEach((table, index) => {
    const rowNumber = 6 + index;
    const rowCount = Array.isArray(table) ? table.length : 0;
    rowCells.push([
      inlineCell(`A${rowNumber}`, `Table ${index + 1}`, XF.README_BODY),
      inlineCell(`B${rowNumber}`, `${rowCount} rows`, XF.README_BODY),
    ]);
  });

  const rowsXml = rowCells
    .map((cells, index) => {
      const rowNumber = index < 4 ? index + 1 : index + 2;
      return `<row r="${rowNumber}">${cells.join('')}</row>`;
    })
    .join('');
  const lastRow = rowCells.length < 5 ? rowCells.length : rowCells.length + 1;
  const lastCol = tables.length > 0 ? 'B' : 'A';

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<dimension ref="A1:${lastCol}${lastRow}"/>` +
    '<sheetViews><sheetView workbookViewId="0"/></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    '<cols>' +
    '<col min="1" max="1" width="48" customWidth="1"/>' +
    '<col min="2" max="2" width="14" customWidth="1"/>' +
    '</cols>' +
    `<sheetData>${rowsXml}</sheetData>` +
    '<pageMargins left="0.59" right="0.59" top="0.59" bottom="0.59" header="0.3" footer="0.3"/>' +
    '</worksheet>'
  );
}

const BASE_ALIGNMENT = { vertical: 'center' };
const NUMERIC_ALIGNMENT = { horizontal: 'right', vertical: 'center' };

/** cellXfs definitions in the same order as the XF indexes above. */
const CELL_XF_DEFS = [
  {}, // 0 default
  {
    fontId: 1,
    fillId: 2,
    borderId: 1,
    applyFont: true,
    applyFill: true,
    applyBorder: true,
    alignment: { horizontal: 'center', vertical: 'center', wrapText: 1 },
  }, // 1 header
  {
    fontId: 0,
    borderId: 1,
    applyFont: true,
    applyBorder: true,
    alignment: BASE_ALIGNMENT,
  }, // 2 body
  {
    fontId: 0,
    fillId: 3,
    borderId: 1,
    applyFont: true,
    applyFill: true,
    applyBorder: true,
    alignment: BASE_ALIGNMENT,
  }, // 3 zebra body
  {
    numFmtId: 164,
    fontId: 0,
    borderId: 1,
    applyNumberFormat: true,
    applyFont: true,
    applyBorder: true,
    alignment: NUMERIC_ALIGNMENT,
  }, // 4 body integer
  {
    numFmtId: 165,
    fontId: 0,
    borderId: 1,
    applyNumberFormat: true,
    applyFont: true,
    applyBorder: true,
    alignment: NUMERIC_ALIGNMENT,
  }, // 5 body decimal
  {
    numFmtId: 166,
    fontId: 0,
    borderId: 1,
    applyNumberFormat: true,
    applyFont: true,
    applyBorder: true,
    alignment: NUMERIC_ALIGNMENT,
  }, // 6 body currency
  {
    numFmtId: 164,
    fontId: 0,
    fillId: 3,
    borderId: 1,
    applyNumberFormat: true,
    applyFont: true,
    applyFill: true,
    applyBorder: true,
    alignment: NUMERIC_ALIGNMENT,
  }, // 7 zebra integer
  {
    numFmtId: 165,
    fontId: 0,
    fillId: 3,
    borderId: 1,
    applyNumberFormat: true,
    applyFont: true,
    applyFill: true,
    applyBorder: true,
    alignment: NUMERIC_ALIGNMENT,
  }, // 8 zebra decimal
  {
    numFmtId: 166,
    fontId: 0,
    fillId: 3,
    borderId: 1,
    applyNumberFormat: true,
    applyFont: true,
    applyFill: true,
    applyBorder: true,
    alignment: NUMERIC_ALIGNMENT,
  }, // 9 zebra currency
  { fontId: 2, applyFont: true }, // 10 README title
  { fontId: 0, applyFont: true }, // 11 README body
];

function xfXml(style) {
  const attrs = [
    `numFmtId="${style.numFmtId || 0}"`,
    `fontId="${style.fontId || 0}"`,
    `fillId="${style.fillId || 0}"`,
    `borderId="${style.borderId || 0}"`,
    'xfId="0"',
  ];
  if (style.applyNumberFormat) attrs.push('applyNumberFormat="1"');
  if (style.applyFont) attrs.push('applyFont="1"');
  if (style.applyFill) attrs.push('applyFill="1"');
  if (style.applyBorder) attrs.push('applyBorder="1"');
  if (style.alignment) attrs.push('applyAlignment="1"');

  const open = `<xf ${attrs.join(' ')}`;
  if (!style.alignment) {
    return `${open}/>`;
  }
  const alignAttrs = [];
  if (style.alignment.horizontal) alignAttrs.push(`horizontal="${style.alignment.horizontal}"`);
  if (style.alignment.vertical) alignAttrs.push(`vertical="${style.alignment.vertical}"`);
  if (style.alignment.wrapText) alignAttrs.push(`wrapText="${style.alignment.wrapText}"`);
  return `${open}><alignment ${alignAttrs.join(' ')}/></xf>`;
}

/** Full ConcreteInfo-branded styles part. */
function buildStylesXml() {
  const cellXfs = CELL_XF_DEFS.map(xfXml).join('');
  const border = (tag) => `<${tag} style="thin"><color rgb="FF${GRAY_200}"/></${tag}>`;
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="3">' +
    '<numFmt numFmtId="164" formatCode="#,##,##0"/>' +
    '<numFmt numFmtId="165" formatCode="#,##,##0.00"/>' +
    '<numFmt numFmtId="166" formatCode="[$₹-en-IN]#,##,##0.00"/>' +
    '</numFmts>' +
    '<fonts count="3">' +
    `<font><sz val="10"/><color rgb="FF${GRAY_900}"/><name val="${FONT_NAME}"/></font>` +
    `<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="${FONT_NAME}"/></font>` +
    `<font><b/><sz val="12"/><color rgb="FF${BRAND}"/><name val="${FONT_NAME}"/></font>` +
    '</fonts>' +
    '<fills count="4">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    `<fill><patternFill patternType="solid"><fgColor rgb="FF${BRAND}"/><bgColor indexed="64"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FF${GRAY_50}"/><bgColor indexed="64"/></patternFill></fill>` +
    '</fills>' +
    '<borders count="2">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    `<border>${border('left')}${border('right')}${border('top')}${border('bottom')}<diagonal/></border>` +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${CELL_XF_DEFS.length}">${cellXfs}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>'
  );
}

/**
 * Assemble an XLSX workbook buffer from extracted markdown tables.
 *
 * @param {Array<string[][]>} tables Tables as rows of cell strings
 * @param {{ title?: string, sourceName?: string, generatedAt?: Date|string, date?: Date|string }} [options]
 * @returns {Promise<Buffer>} .xlsx file contents
 */
async function buildXlsx(tables, options = {}) {
  if (!Array.isArray(tables) || tables.length === 0) {
    throw new Error('No tables to export');
  }

  const opts = options && typeof options === 'object' ? options : {};
  const exportedAt = resolveDate(opts.generatedAt ?? opts.date);
  const zip = new JSZip();

  // Sheet names: README first, then "Table 1"… — Excel caps names at 31 chars
  const dataSheetNames = tables.map((_, i) => `Table ${i + 1}`);
  const sheetNames = ['README', ...dataSheetNames];

  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheetNames
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ` +
            'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        )
        .join('') +
      '</Types>'
  );

  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>'
  );

  const sheetsXml = sheetNames
    .map((name, i) => `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');
  const definedNamesXml =
    '<definedNames>' +
    dataSheetNames
      .map(
        (name, i) =>
          `<definedName name="_xlnm.Print_Titles" localSheetId="${i + 1}">` +
          `'${escapeXml(name)}'!$1:$1</definedName>`
      )
      .join('') +
    '</definedNames>';

  zip.file(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets>${sheetsXml}</sheets>` +
      definedNamesXml +
      '</workbook>'
  );

  // Relationship ids rId1..rIdN map to sheets; styles get the next free id
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheetNames
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join('') +
      `<Relationship Id="rId${sheetNames.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      '</Relationships>'
  );

  zip.file('xl/styles.xml', buildStylesXml());

  zip.file(
    'xl/worksheets/sheet1.xml',
    buildReadmeSheetXml(tables, { ...opts, generatedAt: exportedAt })
  );
  tables.forEach((table, i) => {
    zip.file(
      `xl/worksheets/sheet${i + 2}.xml`,
      buildSheetXml(table, { styled: true, generatedAt: exportedAt })
    );
  });

  // JSZip 3.x: generateAsync is the API (generate() was removed)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = {
  buildXlsx,
  buildSheetXml,
  columnLetter,
  looksNumeric,
  formatIstDate,
  formatIstIso,
};

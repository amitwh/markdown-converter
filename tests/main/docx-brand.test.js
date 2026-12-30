/**
 * @jest-environment node
 *
 * DocxBrand tests: Inter typography in styles.xml, branded tables in
 * document.xml, merge-safe header/footer chrome with IST dating and
 * PAGE/NUMPAGES fields, idempotency, and graceful handling of sparse DOCX
 * packages. Fixtures are synthetic minimal DOCX archives built with PizZip.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const PizZip = require('pizzip');
const {
  BRAND,
  formatIstDate,
  applyBrandToDocx,
  buildHeaderXml,
  buildFooterXml,
  escapeXml,
} = require('../../src/main/DocxBrand');

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_HEADER = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';
const REL_FOOTER = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer';
const CT_HEADER = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
const CT_FOOTER = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml';

const FIXED_DATE = new Date('2026-12-31T19:00:00Z'); // 01/01/2027 IST

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

const RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W_NS}">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
    <w:pPr><w:spacing w:after="200"/></w:pPr>
    <w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:color w:val="000000"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Title">
    <w:name w:val="Title"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="52"/><w:color w:val="2F5496"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Subtitle">
    <w:name w:val="Subtitle"/>
    <w:rPr><w:rFonts w:ascii="Calibri"/><w:color w:val="000000"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="2E74B5"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="2E74B5"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:rPr><w:b/><w:sz w:val="28"/><w:color w:val="2E74B5"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading4">
    <w:name w:val="heading 4"/>
    <w:rPr><w:sz w:val="20"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading5">
    <w:name w:val="heading 5"/>
    <w:rPr><w:sz w:val="18"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading6">
    <w:name w:val="heading 6"/>
    <w:rPr><w:sz w:val="16"/></w:rPr>
  </w:style>
  <w:style w:type="character" w:styleId="Hyperlink">
    <w:name w:val="Hyperlink"/>
    <w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="SourceCode">
    <w:name w:val="SourceCode"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:after="0"/></w:pPr>
    <w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/></w:rPr>
  </w:style>
  <w:style w:type="character" w:styleId="VerbatimChar">
    <w:name w:val="Verbatim Char"/>
    <w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:color w:val="333333"/></w:rPr>
  </w:style>
</w:styles>`;

const STYLES_NO_NORMAL_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W_NS}">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/><w:i/></w:rPr></w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:rPr><w:color w:val="2E74B5"/></w:rPr>
  </w:style>
</w:styles>`;

const STYLES_BARE_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W_NS}">
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:rPr><w:color w:val="2E74B5"/></w:rPr>
  </w:style>
</w:styles>`;

const DOCUMENT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W_NS}">
  <w:body>
    <w:p><w:r><w:t>Hello</w:t></w:r></w:p>
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440"/>
    </w:sectPr>
  </w:body>
</w:document>`;

function cellXml(text, options = {}) {
  const pPr = options.pPr || '';
  const rPr = options.rPr || '';
  const tcPr =
    options.tcPr === undefined ? '<w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>' : options.tcPr;
  return `<w:tc>${tcPr}<w:p>${pPr}<w:r>${rPr}<w:t>${text}</w:t></w:r></w:p></w:tc>`;
}

const HEADER_RUN_PR =
  '<w:rPr><w:rStyle w:val="Strong"/><w:b/><w:color w:val="000000"/><w:sz w:val="22"/></w:rPr>';
const LEFT_ALIGNED_PPR = '<w:pPr><w:spacing w:after="60"/><w:jc w:val="left"/></w:pPr>';

const POLISHED_BORDERS = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
  .map((side) => `<w:${side} w:val="single" w:sz="4" w:color="000000"/>`)
  .join('');

function tableRowXml(cells, prefix = '') {
  return `<w:tr>${prefix}${cells.join('')}</w:tr>`;
}

const TABLE_DOCUMENT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W_NS}">
  <w:body>
    <w:p><w:r><w:t>Report</w:t></w:r></w:p>
    <w:tbl>
      <w:tblPr>
        <w:tblStyle w:val="Table"/>
        <w:tblW w:w="0" w:type="auto"/>
        <w:tblBorders>${POLISHED_BORDERS}</w:tblBorders>
        <w:tblLook w:val="04A0"/>
      </w:tblPr>
      <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
      ${tableRowXml(
        [cellXml('Item', { rPr: HEADER_RUN_PR }), cellXml('Amount'), cellXml('Share')],
        '<w:trPr><w:tblHeader/></w:trPr>'
      )}
      ${tableRowXml([cellXml('Cement'), cellXml('1,00,000'), cellXml('45%')])}
      ${tableRowXml([
        cellXml('Steel', { pPr: LEFT_ALIGNED_PPR }),
        cellXml('₹1,234.50', { pPr: LEFT_ALIGNED_PPR }),
        cellXml('12.5%'),
      ])}
      ${tableRowXml([cellXml('Labour'), cellXml('73%'), cellXml('10%')])}
      ${tableRowXml([
        cellXml('Notes', { pPr: '<w:pPr><w:spacing w:after="80"/></w:pPr>' }),
        cellXml('Text'),
        cellXml('Total'),
      ])}
    </w:tbl>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>`;

function makeDocxBuffer(parts = {}) {
  const zip = new PizZip();
  const files = {
    '[Content_Types].xml': CONTENT_TYPES_XML,
    'word/styles.xml': STYLES_XML,
    'word/document.xml': DOCUMENT_XML,
    'word/_rels/document.xml.rels': RELS_XML,
    ...parts,
  };
  for (const [name, content] of Object.entries(files)) {
    if (content !== null && content !== undefined) zip.file(name, content);
  }
  return zip.generate({ type: 'nodebuffer' });
}

function readZip(filePath) {
  return new PizZip(fs.readFileSync(filePath));
}

function readPart(filePath, name) {
  return readZip(filePath).file(name).asText();
}

function styleBlock(stylesXml, id) {
  const re = new RegExp(`<w:style\\b[^>]*w:styleId="${id}"[^>]*>[\\s\\S]*?</w:style>`);
  const match = re.exec(stylesXml);
  return match ? match[0] : '';
}

function rPrOf(styleXml) {
  const match = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(styleXml);
  return match ? match[1] : '';
}

function pPrOf(styleXml) {
  const match = /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(styleXml);
  return match ? match[1] : '';
}

function tableRows(documentXml) {
  return documentXml.match(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g) || [];
}

function cellsOf(rowXml) {
  return rowXml.match(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g) || [];
}

function cellWithText(documentXml, text) {
  const needle = `<w:t>${text}</w:t>`;
  return (
    (documentXml.match(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g) || []).find((cell) =>
      cell.includes(needle)
    ) || ''
  );
}

function relationshipIds(relsXml) {
  return [...relsXml.matchAll(/\bId="([^"]+)"/g)].map((match) => match[1]);
}

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-brand-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeDocx(name, parts = {}) {
  const filePath = path.join(tmpDir, name);
  fs.writeFileSync(filePath, makeDocxBuffer(parts));
  return filePath;
}

describe('DocxBrand', () => {
  describe('brand tokens and IST date', () => {
    it('exposes the ConcreteInfo palette as hex values without #', () => {
      expect(BRAND.brand).toBe('E5461F');
      expect(BRAND.brandDark).toBe('C93A18');
      expect(BRAND.gray900).toBe('1C1917');
      expect(BRAND.gray800).toBe('292524');
      expect(BRAND.gray600).toBe('57534E');
      expect(BRAND.gray200).toBe('E3E3E3');
      expect(BRAND.gray50).toBe('FAFBFC');
      expect(BRAND.info).toBe('0E9FD8');
    });

    it('formats dates in Asia/Kolkata (IST), crossing midnight correctly', () => {
      expect(formatIstDate(new Date('2026-12-31T19:00:00Z'))).toBe('01/01/2027');
      expect(formatIstDate(new Date('2026-12-31T18:30:00Z'))).toBe('01/01/2027');
      expect(formatIstDate(new Date('2026-12-31T18:29:59Z'))).toBe('31/12/2026');
      expect(formatIstDate(new Date('2026-06-07T12:00:00Z'))).toBe('07/06/2026');
    });
  });

  describe('styles.xml patch', () => {
    it('applies ci-docx typography while preserving unrelated style properties', () => {
      const filePath = writeDocx('styles.docx');
      expect(
        applyBrandToDocx(filePath, {
          includeHeaderFooter: false,
          monospaceFamily: 'JetBrains Mono',
        })
      ).toBe(true);

      const styles = readPart(filePath, 'word/styles.xml');

      const normal = styleBlock(styles, 'Normal');
      expect(normal).toContain('<w:qFormat/>');
      expect(normal).toContain('<w:spacing w:after="200"/>');
      const normalR = rPrOf(normal);
      expect(normalR).toContain('<w:rFonts w:ascii="Inter" w:hAnsi="Inter" w:cs="Inter"/>');
      expect(normalR).toContain('<w:color w:val="1C1917"/>');
      expect(normalR).toContain('<w:sz w:val="21"/>');
      expect(normalR).toContain('<w:szCs w:val="21"/>');
      expect(normalR).not.toContain('Calibri');
      expect(normalR).not.toContain('000000');
      expect(normalR).not.toContain('<w:sz w:val="22"/>');

      const title = styleBlock(styles, 'Title');
      expect(title).toContain('<w:basedOn w:val="Normal"/>');
      expect(rPrOf(title)).toContain('<w:rFonts w:ascii="Inter" w:hAnsi="Inter" w:cs="Inter"/>');
      expect(rPrOf(title)).toContain('<w:b/>');
      expect(rPrOf(title)).toContain('<w:sz w:val="48"/>');
      expect(rPrOf(title)).toContain('<w:color w:val="1C1917"/>');
      expect(title).not.toContain('2F5496');

      const subtitle = styleBlock(styles, 'Subtitle');
      expect(rPrOf(subtitle)).toContain('<w:rFonts w:ascii="Inter" w:hAnsi="Inter" w:cs="Inter"/>');
      expect(rPrOf(subtitle)).toContain('<w:color w:val="C93A18"/>');
      expect(subtitle).not.toContain('000000');

      const h1 = styleBlock(styles, 'Heading1');
      expect(rPrOf(h1)).toContain('<w:rFonts w:ascii="Inter" w:hAnsi="Inter" w:cs="Inter"/>');
      expect(rPrOf(h1)).toContain('<w:b/>');
      expect(rPrOf(h1)).toContain('<w:sz w:val="40"/>');
      expect(rPrOf(h1)).toContain('<w:color w:val="1C1917"/>');
      expect(h1).not.toContain('2E74B5');

      const h2 = styleBlock(styles, 'Heading2');
      expect(rPrOf(h2)).toContain('<w:b/>');
      expect(rPrOf(h2)).toContain('<w:sz w:val="30"/>');
      expect(rPrOf(h2)).toContain('<w:color w:val="C93A18"/>');

      const h3 = styleBlock(styles, 'Heading3');
      expect(rPrOf(h3)).toContain('<w:b/>');
      expect(rPrOf(h3)).toContain('<w:sz w:val="24"/>');
      expect(rPrOf(h3)).toContain('<w:color w:val="1C1917"/>');

      for (const id of ['Heading4', 'Heading5', 'Heading6']) {
        const block = styleBlock(styles, id);
        expect(rPrOf(block)).toContain('<w:rFonts w:ascii="Inter" w:hAnsi="Inter" w:cs="Inter"/>');
        expect(rPrOf(block)).toContain('<w:b/>');
        expect(rPrOf(block)).toContain('<w:sz w:val="22"/>');
        expect(rPrOf(block)).toContain('<w:color w:val="1C1917"/>');
      }

      const hyperlink = styleBlock(styles, 'Hyperlink');
      expect(rPrOf(hyperlink)).toContain('<w:color w:val="0E9FD8"/>');
      expect(rPrOf(hyperlink)).toContain('<w:u w:val="single"/>');
      expect(hyperlink).not.toContain('0563C1');

      const sourceCode = styleBlock(styles, 'SourceCode');
      expect(sourceCode).toContain('<w:basedOn w:val="Normal"/>');
      expect(pPrOf(sourceCode)).toContain('<w:spacing w:after="0"/>');
      expect(pPrOf(sourceCode)).toContain('<w:shd w:val="clear" w:color="auto" w:fill="FAFBFC"/>');
      expect(rPrOf(sourceCode)).toContain(
        '<w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono" w:cs="JetBrains Mono"/>'
      );
      expect(rPrOf(sourceCode)).toContain('<w:sz w:val="18"/>');
      expect(rPrOf(sourceCode)).toContain('<w:szCs w:val="18"/>');
      expect(sourceCode).not.toContain('Consolas');
      expect(sourceCode).not.toContain('<w:sz w:val="20"/>');

      const verbatim = styleBlock(styles, 'VerbatimChar');
      expect(rPrOf(verbatim)).toContain(
        '<w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono" w:cs="JetBrains Mono"/>'
      );
      expect(rPrOf(verbatim)).toContain('<w:sz w:val="18"/>');
      expect(rPrOf(verbatim)).toContain('<w:szCs w:val="18"/>');
      expect(rPrOf(verbatim)).toContain('<w:shd w:val="clear" w:color="auto" w:fill="FAFBFC"/>');
      expect(rPrOf(verbatim)).toContain('<w:color w:val="333333"/>');
      expect(verbatim).not.toContain('Consolas');

      // Normal exists, so docDefaults is left alone.
      const defaults = /<w:docDefaults>[\s\S]*?<\/w:docDefaults>/.exec(styles)[0];
      expect(defaults).toContain('Calibri');
      expect(defaults).toContain('<w:sz w:val="22"/>');
    });

    it('patches docDefaults when Normal is absent', () => {
      const filePath = writeDocx('no-normal.docx', {
        'word/styles.xml': STYLES_NO_NORMAL_XML,
      });
      expect(applyBrandToDocx(filePath, { includeHeaderFooter: false })).toBe(true);

      const styles = readPart(filePath, 'word/styles.xml');
      expect(styles).not.toContain('w:styleId="Normal"');
      const defaults = /<w:rPrDefault>([\s\S]*?)<\/w:rPrDefault>/.exec(styles)[1];
      expect(defaults).toContain('<w:rFonts w:ascii="Inter" w:hAnsi="Inter" w:cs="Inter"/>');
      expect(defaults).toContain('<w:sz w:val="21"/>');
      expect(defaults).toContain('<w:szCs w:val="21"/>');
      expect(defaults).toContain('<w:i/>');
      expect(defaults).not.toContain('Calibri');

      const h1 = styleBlock(styles, 'Heading1');
      expect(rPrOf(h1)).toContain('<w:sz w:val="40"/>');
      expect(rPrOf(h1)).toContain('<w:b/>');
      expect(rPrOf(h1)).toContain('<w:color w:val="1C1917"/>');
    });

    it('creates docDefaults when both Normal and docDefaults are absent', () => {
      const filePath = writeDocx('bare-styles.docx', {
        'word/styles.xml': STYLES_BARE_XML,
      });
      expect(applyBrandToDocx(filePath, { includeHeaderFooter: false })).toBe(true);

      const styles = readPart(filePath, 'word/styles.xml');
      const defaults = /<w:docDefaults>([\s\S]*?)<\/w:docDefaults>/.exec(styles);
      expect(defaults).not.toBeNull();
      expect(defaults[1]).toContain('<w:rFonts w:ascii="Inter" w:hAnsi="Inter" w:cs="Inter"/>');
      expect(defaults[1]).toContain('<w:sz w:val="21"/>');
      expect(styleBlock(styles, 'Heading2')).toContain('<w:color w:val="C93A18"/>');
    });

    it('honours a custom monospaceFamily option', () => {
      const filePath = writeDocx('mono.docx');
      applyBrandToDocx(filePath, {
        includeHeaderFooter: false,
        monospaceFamily: 'Fira Code',
      });
      const styles = readPart(filePath, 'word/styles.xml');
      expect(rPrOf(styleBlock(styles, 'SourceCode'))).toContain(
        '<w:rFonts w:ascii="Fira Code" w:hAnsi="Fira Code" w:cs="Fira Code"/>'
      );
      expect(rPrOf(styleBlock(styles, 'VerbatimChar'))).toContain(
        '<w:rFonts w:ascii="Fira Code" w:hAnsi="Fira Code" w:cs="Fira Code"/>'
      );
    });
  });

  describe('document.xml table branding', () => {
    it('brands borders, header row, zebra rows and numeric alignment', () => {
      const filePath = writeDocx('tables.docx', {
        'word/document.xml': TABLE_DOCUMENT_XML,
      });
      expect(applyBrandToDocx(filePath, { includeHeaderFooter: false })).toBe(true);

      const documentXml = readPart(filePath, 'word/document.xml');

      // Borders replaced, other tblPr children preserved.
      const borders = /<w:tblBorders>[\s\S]*?<\/w:tblBorders>/.exec(documentXml)[0];
      expect(documentXml.match(/<w:tblBorders>/g)).toHaveLength(1);
      for (const side of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']) {
        expect(borders).toContain(
          `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="E3E3E3"/>`
        );
      }
      expect(borders).not.toContain('000000');
      expect(documentXml).toContain('<w:tblStyle w:val="Table"/>');
      expect(documentXml).toContain('<w:tblW w:w="0" w:type="auto"/>');
      expect(documentXml).toContain('<w:tblLook w:val="04A0"/>');

      const rows = tableRows(documentXml);
      expect(rows).toHaveLength(5);

      // Header row: brand fill + white bold 9.5pt runs, preserving rStyle/tcW.
      const headerCells = cellsOf(rows[0]);
      expect(headerCells).toHaveLength(3);
      for (const cell of headerCells) {
        expect(cell).toContain('<w:shd w:val="clear" w:color="auto" w:fill="E5461F"/>');
        expect(cell).toContain('<w:tcW w:w="3000" w:type="dxa"/>');
      }
      const itemHeader = headerCells[0];
      expect(itemHeader).toContain('<w:rStyle w:val="Strong"/>');
      expect(itemHeader).toContain('<w:b/>');
      expect(itemHeader).toContain('<w:color w:val="FFFFFF"/>');
      expect(itemHeader).toContain('<w:sz w:val="19"/>');
      expect(itemHeader).toContain('<w:szCs w:val="19"/>');
      expect(itemHeader).not.toContain('000000');
      expect(itemHeader).not.toContain('<w:sz w:val="22"/>');
      // Run props created in header cells that had none.
      expect(headerCells[1]).toContain('<w:rPr><w:b/><w:color w:val="FFFFFF"/>');
      expect(headerCells[1]).toContain('<w:sz w:val="19"/>');

      // Body zebra: row 0 white, row 1 gray-50, alternating.
      const expectedFills = ['FFFFFF', 'FAFBFC', 'FFFFFF', 'FAFBFC'];
      for (let index = 0; index < expectedFills.length; index += 1) {
        const bodyCells = cellsOf(rows[index + 1]);
        expect(bodyCells).toHaveLength(3);
        for (const cell of bodyCells) {
          expect(cell).toContain(
            `<w:shd w:val="clear" w:color="auto" w:fill="${expectedFills[index]}"/>`
          );
        }
      }

      // Numeric cells right-aligned; text cells untouched.
      for (const numericText of ['1,00,000', '₹1,234.50', '73%', '45%', '12.5%', '10%']) {
        const cell = cellWithText(documentXml, numericText);
        expect(cell).toContain('<w:jc w:val="right"/>');
        expect(cell).toContain(`<w:t>${numericText}</w:t>`);
      }
      const steelCell = cellWithText(documentXml, '₹1,234.50');
      expect(steelCell).toContain('<w:spacing w:after="60"/>');
      expect(steelCell).not.toContain('<w:jc w:val="left"/>');
      for (const textValue of ['Item', 'Cement', 'Steel', 'Labour', 'Notes', 'Text']) {
        const cell = cellWithText(documentXml, textValue);
        expect(cell).not.toBe('');
        expect(cell).not.toContain('<w:jc w:val="right"/>');
        expect(cell).toContain(`<w:t>${textValue}</w:t>`);
      }
      expect(cellWithText(documentXml, 'Notes')).toContain('<w:spacing w:after="80"/>');
    });

    it('inserts tblPr when a table has none and aligns header first row by default', () => {
      const tableWithoutPr = `<w:tbl>
  <w:tr>
    <w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc>
    <w:tc><w:p><w:r><w:t>Count</w:t></w:r></w:p></w:tc>
  </w:tr>
  <w:tr>
    <w:tc><w:p><w:r><w:t>Widget</w:t></w:r></w:p></w:tc>
    <w:tc><w:p><w:r><w:t>42</w:t></w:r></w:p></w:tc>
  </w:tr>
</w:tbl>`;
      const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W_NS}"><w:body>${tableWithoutPr}<w:sectPr/></w:body></w:document>`;
      const filePath = writeDocx('no-tblpr.docx', { 'word/document.xml': documentXml });

      expect(applyBrandToDocx(filePath, { includeHeaderFooter: false })).toBe(true);

      const patched = readPart(filePath, 'word/document.xml');
      expect(patched).toMatch(
        /<w:tbl>\s*<w:tblPr><w:tblBorders>[\s\S]*?<\/w:tblBorders><\/w:tblPr>\s*<w:tr>/
      );
      const rows = tableRows(patched);
      expect(cellsOf(rows[0])[0]).toContain('w:fill="E5461F"');
      expect(cellsOf(rows[1])[0]).toContain('w:fill="FFFFFF"');
      expect(cellWithText(patched, '42')).toContain('<w:jc w:val="right"/>');
      expect(cellWithText(patched, 'Widget')).not.toContain('<w:jc w:val="right"/>');
    });
  });

  describe('brand header/footer chrome', () => {
    it('adds branded header/footer parts, references, rels and content types', () => {
      const filePath = writeDocx('chrome.docx');
      expect(
        applyBrandToDocx(filePath, {
          title: 'Test Title',
          version: 'v2.3',
          date: FIXED_DATE,
        })
      ).toBe(true);

      const zip = readZip(filePath);
      const documentXml = zip.file('word/document.xml').asText();

      expect(documentXml).toContain(`xmlns:r="${R_NS}"`);
      expect(documentXml.match(/<w:headerReference\b/g)).toHaveLength(1);
      expect(documentXml.match(/<w:footerReference\b/g)).toHaveLength(1);
      const headerRid = /<w:headerReference[^>]*r:id="([^"]+)"/.exec(documentXml)[1];
      const footerRid = /<w:footerReference[^>]*r:id="([^"]+)"/.exec(documentXml)[1];

      const header = zip.file('word/header1.xml').asText();
      expect(header).toContain('ConcreteInfo · Test Title');
      expect(header).toContain('<w:bottom w:val="single" w:sz="8" w:space="4" w:color="E5461F"/>');
      expect(header).toContain('<w:jc w:val="right"/>');
      expect(header).toContain('<w:color w:val="57534E"/>');
      expect(header).toContain('<w:sz w:val="16"/>');
      expect(header).toContain('<w:rFonts w:ascii="Inter" w:hAnsi="Inter" w:cs="Inter"/>');

      const footer = zip.file('word/footer1.xml').asText();
      expect(footer).toContain('Version v2.3 · 01/01/2027 (IST) · Page ');
      expect(footer).toContain(' of ');
      expect(footer).toContain('<w:jc w:val="center"/>');
      expect(footer).toContain('<w:color w:val="57534E"/>');
      expect(footer).toContain('<w:sz w:val="16"/>');
      expect(footer.match(/<w:instrText[^>]*> PAGE <\/w:instrText>/g)).toHaveLength(1);
      expect(footer.match(/<w:instrText[^>]*> NUMPAGES <\/w:instrText>/g)).toHaveLength(1);
      expect(footer.match(/<w:fldChar w:fldCharType="begin"\/>/g)).toHaveLength(2);
      expect(footer.match(/<w:fldChar w:fldCharType="separate"\/>/g)).toHaveLength(2);
      expect(footer.match(/<w:fldChar w:fldCharType="end"\/>/g)).toHaveLength(2);

      const rels = zip.file('word/_rels/document.xml.rels').asText();
      const ids = relationshipIds(rels);
      expect(new Set(ids).size).toBe(ids.length);
      expect(rels).toContain(
        `<Relationship Id="${headerRid}" Type="${REL_HEADER}" Target="header1.xml"/>`
      );
      expect(rels).toContain(
        `<Relationship Id="${footerRid}" Type="${REL_FOOTER}" Target="footer1.xml"/>`
      );
      expect(rels).toContain('Id="rId1"');

      const contentTypes = zip.file('[Content_Types].xml').asText();
      expect(contentTypes).toContain(
        `<Override PartName="/word/header1.xml" ContentType="${CT_HEADER}"/>`
      );
      expect(contentTypes).toContain(
        `<Override PartName="/word/footer1.xml" ContentType="${CT_FOOTER}"/>`
      );
      expect(contentTypes.match(/PartName="\/word\/header1\.xml"/g)).toHaveLength(1);
      expect(contentTypes.match(/PartName="\/word\/footer1\.xml"/g)).toHaveLength(1);
    });

    it('skips chrome when an existing header/footer reference is present', () => {
      const userHeader =
        '<w:hdr xmlns:w="' + W_NS + '"><w:p><w:r><w:t>USER</w:t></w:r></w:p></w:hdr>';
      const documentXml = DOCUMENT_XML.replace(
        `<w:document xmlns:w="${W_NS}">`,
        `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}">`
      ).replace('<w:sectPr>', '<w:sectPr><w:headerReference w:type="default" r:id="rId1"/>');
      const filePath = writeDocx('existing-ref.docx', {
        'word/document.xml': documentXml,
        'word/header1.xml': userHeader,
      });

      expect(applyBrandToDocx(filePath, { title: 'Should Not Appear' })).toBe(true);

      const zip = readZip(filePath);
      const patchedDoc = zip.file('word/document.xml').asText();
      expect(patchedDoc.match(/<w:headerReference\b/g)).toHaveLength(1);
      expect(patchedDoc).toContain('<w:headerReference w:type="default" r:id="rId1"/>');
      expect(patchedDoc).not.toContain('<w:footerReference');
      expect(zip.file('word/header1.xml').asText()).toBe(userHeader);
      expect(zip.file('word/footer1.xml')).toBeNull();
      expect(zip.file('word/header2.xml')).toBeNull();
      const rels = zip.file('word/_rels/document.xml.rels').asText();
      expect(rels).not.toContain('header1.xml');
      expect(rels).not.toContain('footer1.xml');
      const contentTypes = zip.file('[Content_Types].xml').asText();
      expect(contentTypes).not.toContain('/word/header1.xml');
      expect(contentTypes).not.toContain('/word/footer1.xml');
    });

    it('uses the next free part names instead of overwriting existing header/footer files', () => {
      const userHeader = `<w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:t>USER HEADER</w:t></w:r></w:p></w:hdr>`;
      const userFooter = `<w:ftr xmlns:w="${W_NS}"><w:p><w:r><w:t>USER FOOTER</w:t></w:r></w:p></w:ftr>`;
      const relsWithOrphans = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId5" Type="${REL_HEADER}" Target="header1.xml"/>
  <Relationship Id="rId6" Type="${REL_FOOTER}" Target="footer1.xml"/>
</Relationships>`;
      const filePath = writeDocx('orphan-parts.docx', {
        'word/header1.xml': userHeader,
        'word/footer1.xml': userFooter,
        'word/_rels/document.xml.rels': relsWithOrphans,
      });

      expect(applyBrandToDocx(filePath, { title: 'Fresh Chrome', date: FIXED_DATE })).toBe(true);

      const zip = readZip(filePath);
      expect(zip.file('word/header1.xml').asText()).toBe(userHeader);
      expect(zip.file('word/footer1.xml').asText()).toBe(userFooter);
      expect(zip.file('word/header2.xml').asText()).toContain('ConcreteInfo · Fresh Chrome');
      expect(zip.file('word/footer2.xml').asText()).toContain('Version v1.0');

      const documentXml = zip.file('word/document.xml').asText();
      const headerRid = /<w:headerReference[^>]*r:id="([^"]+)"/.exec(documentXml)[1];
      const footerRid = /<w:footerReference[^>]*r:id="([^"]+)"/.exec(documentXml)[1];
      expect(headerRid).not.toBe('rId5');
      expect(footerRid).not.toBe('rId6');

      const rels = zip.file('word/_rels/document.xml.rels').asText();
      const ids = relationshipIds(rels);
      expect(new Set(ids).size).toBe(ids.length);
      expect(rels).toContain('Id="rId5"');
      expect(rels).toContain(
        `<Relationship Id="${headerRid}" Type="${REL_HEADER}" Target="header2.xml"/>`
      );
      expect(rels).toContain(
        `<Relationship Id="${footerRid}" Type="${REL_FOOTER}" Target="footer2.xml"/>`
      );
      const contentTypes = zip.file('[Content_Types].xml').asText();
      expect(contentTypes).toContain(
        `<Override PartName="/word/header2.xml" ContentType="${CT_HEADER}"/>`
      );
      expect(contentTypes).toContain(
        `<Override PartName="/word/footer2.xml" ContentType="${CT_FOOTER}"/>`
      );
    });

    it('escapes title/version XML and omits the title separator when empty', () => {
      const header = buildHeaderXml({ title: 'A & B <C> "D"' });
      expect(header).toContain('ConcreteInfo · A &amp; B &lt;C&gt; &quot;D&quot;');
      expect(header).not.toContain('<C>');
      const emptyHeader = buildHeaderXml({ title: '' });
      expect(emptyHeader).toContain('>ConcreteInfo<');
      expect(emptyHeader).not.toContain(' · ');

      const footer = buildFooterXml({
        version: 'v1 & <2>',
        date: new Date('2026-01-02T00:00:00Z'),
      });
      expect(footer).toContain('Version v1 &amp; &lt;2&gt; · 02/01/2026 (IST) · Page ');
      expect(escapeXml(`<&>"'`)).toBe('&lt;&amp;&gt;&quot;&apos;');
    });
  });

  describe('idempotency', () => {
    it('running twice leaves styles, tables, chrome, rels and content types unchanged', () => {
      const filePath = writeDocx('idempotent.docx', {
        'word/document.xml': TABLE_DOCUMENT_XML,
      });
      const options = { title: 'Idempotent', version: 'v1.2', date: FIXED_DATE };

      expect(applyBrandToDocx(filePath, options)).toBe(true);
      const snapshot = () => {
        const zip = readZip(filePath);
        return {
          styles: zip.file('word/styles.xml').asText(),
          document: zip.file('word/document.xml').asText(),
          rels: zip.file('word/_rels/document.xml.rels').asText(),
          contentTypes: zip.file('[Content_Types].xml').asText(),
          header: zip.file('word/header1.xml').asText(),
          footer: zip.file('word/footer1.xml').asText(),
        };
      };
      const first = snapshot();

      expect(applyBrandToDocx(filePath, options)).toBe(true);
      const second = snapshot();

      expect(second).toEqual(first);
      const zip = readZip(filePath);
      expect(zip.file('word/header2.xml')).toBeNull();
      expect(zip.file('word/footer2.xml')).toBeNull();
      expect(second.document.match(/<w:headerReference\b/g)).toHaveLength(1);
      expect(second.document.match(/<w:footerReference\b/g)).toHaveLength(1);
      expect(second.rels.match(/relationships\/header/g)).toHaveLength(1);
      expect(second.rels.match(/relationships\/footer/g)).toHaveLength(1);
      expect(second.contentTypes.match(/PartName="\/word\/header1\.xml"/g)).toHaveLength(1);
      expect(second.contentTypes.match(/PartName="\/word\/footer1\.xml"/g)).toHaveLength(1);
    });
  });

  describe('graceful handling and io injection', () => {
    it('returns false for missing files, non-DOCX data and packages without document.xml', () => {
      expect(applyBrandToDocx(path.join(tmpDir, 'does-not-exist.docx'))).toBe(false);

      const textFile = path.join(tmpDir, 'not-a-zip.docx');
      fs.writeFileSync(textFile, 'just plain text');
      expect(applyBrandToDocx(textFile)).toBe(false);
      expect(fs.readFileSync(textFile, 'utf8')).toBe('just plain text');

      const noDocument = writeDocx('no-document.docx', { 'word/document.xml': null });
      expect(applyBrandToDocx(noDocument)).toBe(false);
    });

    it('skips a missing styles.xml without throwing and still brands tables/chrome', () => {
      const filePath = writeDocx('no-styles.docx', {
        'word/styles.xml': null,
        'word/document.xml': TABLE_DOCUMENT_XML,
      });

      expect(applyBrandToDocx(filePath, { title: 'No Styles' })).toBe(true);
      const zip = readZip(filePath);
      expect(zip.file('word/styles.xml')).toBeNull();
      const documentXml = zip.file('word/document.xml').asText();
      expect(documentXml).toContain('w:fill="E5461F"');
      expect(documentXml).toContain('<w:headerReference');
      expect(zip.file('word/header1.xml').asText()).toContain('ConcreteInfo · No Styles');
    });

    it('creates rels and content types when those parts are absent', () => {
      const filePath = writeDocx('minimal.docx', {
        '[Content_Types].xml': null,
        'word/styles.xml': null,
        'word/_rels/document.xml.rels': null,
      });

      expect(applyBrandToDocx(filePath, { title: 'Minimal', date: FIXED_DATE })).toBe(true);
      const zip = readZip(filePath);
      expect(zip.file('word/header1.xml')).not.toBeNull();
      expect(zip.file('word/footer1.xml')).not.toBeNull();
      const rels = zip.file('word/_rels/document.xml.rels').asText();
      expect(rels).toContain('Target="header1.xml"');
      expect(rels).toContain('Target="footer1.xml"');
      const contentTypes = zip.file('[Content_Types].xml').asText();
      expect(contentTypes).toContain('/word/header1.xml');
      expect(contentTypes).toContain('/word/footer1.xml');
    });

    it('does not add chrome when includeHeaderFooter is false', () => {
      const filePath = writeDocx('no-chrome.docx');
      expect(applyBrandToDocx(filePath, { includeHeaderFooter: false })).toBe(true);
      const zip = readZip(filePath);
      expect(zip.file('word/header1.xml')).toBeNull();
      expect(zip.file('word/footer1.xml')).toBeNull();
      expect(zip.file('word/document.xml').asText()).not.toContain('headerReference');
    });

    it('supports injected PizZip/fs without touching disk', () => {
      const store = new Map();
      const fakeFs = {
        readFileSync: (targetPath) => {
          if (!store.has(targetPath)) throw new Error('ENOENT');
          return store.get(targetPath);
        },
        writeFileSync: (targetPath, buffer) => {
          store.set(targetPath, Buffer.from(buffer));
        },
      };
      const virtualPath = path.join(tmpDir, 'virtual.docx');
      store.set(virtualPath, makeDocxBuffer());

      const result = applyBrandToDocx(
        virtualPath,
        { title: 'Injected', version: 'v9.9', date: FIXED_DATE },
        { PizZip, fs: fakeFs }
      );

      expect(result).toBe(true);
      expect(fs.existsSync(virtualPath)).toBe(false);
      const zip = new PizZip(store.get(virtualPath));
      expect(zip.file('word/header1.xml').asText()).toContain('ConcreteInfo · Injected');
      expect(zip.file('word/footer1.xml').asText()).toContain('Version v9.9');
      expect(zip.file('word/styles.xml').asText()).toContain('<w:color w:val="1C1917"/>');
    });
  });
});

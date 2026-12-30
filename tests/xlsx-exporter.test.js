/**
 * @jest-environment node
 *
 * XlsxExporter tests: verify the ConcreteInfo-branded OOXML package by
 * reopening the buffer with JSZip and asserting on the workbook, styles,
 * README, data sheets, print setup and numeric/currency handling.
 */
const JSZip = require('jszip');
const {
  buildXlsx,
  buildSheetXml,
  columnLetter,
  looksNumeric,
  formatIstDate,
  formatIstIso,
} = require('../src/main/XlsxExporter');

const FIXED_DATE = new Date('2026-12-31T18:29:00Z'); // 2026-12-31T23:59:00+05:30
const LONG_HEADER = 'This Is An Extremely Long Header That Should Clamp To Max Width';

const TABLES = [
  [
    ['Item', 'Qty', 'Price', 'Code', 'Active', 'Notes', LONG_HEADER],
    ['Rebar', '12', '₹1,234.50', '007', 'yes', 'x', 'short'],
    ['Cement', '-3', '-₹1,00,000', '0012', ' no ', 'Spaced  ', 'short'],
    ['Sand', '4.5', '₹ 1234.5', 'abc', '', 'ok', 'short'],
  ],
  [
    ['Id', 'Rate'],
    ['1', '2.5'],
  ],
];

/** Minimal XML well-formedness check: declaration, entities, balanced tags. */
function assertWellFormedXml(xml) {
  expect(typeof xml).toBe('string');
  expect(xml.startsWith('<?xml')).toBe(true);
  // Only XML entities may introduce an ampersand.
  expect(xml).not.toMatch(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/);
  const stack = [];
  const tagRe = /<\?[^?]*\?>|<\/?([A-Za-z_][\w:.-]*)(?:\s[^<>]*?)?\/?>/g;
  let match;
  while ((match = tagRe.exec(xml)) !== null) {
    const tag = match[0];
    if (tag.startsWith('<?')) {
      continue;
    }
    if (tag.startsWith('</')) {
      expect(stack.pop()).toBe(match[1]);
    } else if (!tag.endsWith('/>')) {
      stack.push(match[1]);
    }
  }
  expect(stack).toEqual([]);
}

/** Split the cellXfs block into individual <xf> chunks (including alignment). */
function parseCellXfs(stylesXml) {
  const block = stylesXml.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)[1];
  return block
    .split(/(?=<xf\b)/)
    .map((chunk) => chunk.trim())
    .filter(Boolean);
}

describe('XlsxExporter', () => {
  describe('columnLetter', () => {
    it('maps 0-based indexes to Excel letters', () => {
      expect(columnLetter(0)).toBe('A');
      expect(columnLetter(25)).toBe('Z');
      expect(columnLetter(26)).toBe('AA');
      expect(columnLetter(27)).toBe('AB');
      expect(columnLetter(52)).toBe('BA');
    });
  });

  describe('looksNumeric', () => {
    it('accepts integers and decimals, rejects text and leading zeros', () => {
      expect(looksNumeric('42')).toBe(true);
      expect(looksNumeric('-3.14')).toBe(true);
      expect(looksNumeric('0.5')).toBe(true);
      expect(looksNumeric('007')).toBe(false);
      expect(looksNumeric('1,000')).toBe(false);
      expect(looksNumeric('abc')).toBe(false);
      expect(looksNumeric('')).toBe(false);
    });
  });

  describe('IST date helpers', () => {
    it('formats ISO 8601 timestamps with the +05:30 offset', () => {
      expect(formatIstIso(FIXED_DATE)).toBe('2026-12-31T23:59:00+05:30');
      expect(formatIstIso(new Date('2026-12-31T18:30:00Z'))).toBe('2027-01-01T00:00:00+05:30');
    });

    it('formats DD/MM/YYYY dates across the UTC day boundary', () => {
      expect(formatIstDate(FIXED_DATE)).toBe('31/12/2026');
      expect(formatIstDate(new Date('2026-12-31T18:30:00Z'))).toBe('01/01/2027');
      expect(formatIstDate(new Date('2026-01-01T18:29:59Z'))).toBe('01/01/2026');
    });
  });

  describe('buildSheetXml', () => {
    it('returns plain worksheet XML when called without options', () => {
      const xml = buildSheetXml([
        ['Name', 'Score'],
        ['Ada', '99'],
      ]);
      expect(xml).toContain('<worksheet ');
      expect(xml).toContain(
        '<c r="A1" t="inlineStr"><is><t xml:space="preserve">Name</t></is></c>'
      );
      expect(xml).toContain('<c r="B2" t="n"><v>99</v></c>');
      expect(xml).toContain('<row r="1">');
      assertWellFormedXml(xml);
    });

    it('escapes XML-significant characters in cells', () => {
      const xml = buildSheetXml([['<b>&"quotes"</b>']]);
      expect(xml).toContain('&lt;b&gt;&amp;&quot;quotes&quot;&lt;/b&gt;');
      expect(xml).not.toContain('<b>');
      assertWellFormedXml(xml);
    });

    it('applies branded styles when styled is requested', () => {
      const xml = buildSheetXml(
        [
          ['99', 'Score'],
          ['1', '2.5'],
        ],
        { styled: true, generatedAt: FIXED_DATE }
      );
      expect(xml).toContain('<row r="1" ht="22" customHeight="1">');
      // Headers stay text even when numeric-looking.
      expect(xml).toContain(
        '<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">99</t></is></c>'
      );
      expect(xml).toContain('<c r="A2" s="4" t="n"><v>1</v></c>');
      expect(xml).toContain('<c r="B2" s="5" t="n"><v>2.5</v></c>');
      expect(xml).toContain('&amp;R 31/12/2026');
      assertWellFormedXml(xml);
    });

    it('normalizes currency variants into numeric cells with currency style', () => {
      const xml = buildSheetXml(
        [
          ['Amount', 'Label'],
          ['₹1,00,000', '₹ not a price'],
          ['-₹ 2,500.50', 'plain'],
          ['₹1,234.50', ''],
          ['₹ 1234.5', 'x'],
          ['₹1,234.00', 'y'],
        ],
        { styled: true }
      );
      expect(xml).toContain('<c r="A2" s="6" t="n"><v>100000</v></c>');
      expect(xml).toContain('<c r="A3" s="9" t="n"><v>-2500.5</v></c>');
      expect(xml).toContain('<c r="A4" s="6" t="n"><v>1234.5</v></c>');
      expect(xml).toContain('<c r="A5" s="9" t="n"><v>1234.5</v></c>');
      expect(xml).toContain('<c r="A6" s="6" t="n"><v>1234</v></c>');
      // Non-matching strings with ₹ stay text; no ₹ ever reaches a numeric value.
      expect(xml).toContain(
        '<c r="B2" s="2" t="inlineStr"><is><t xml:space="preserve">₹ not a price</t></is></c>'
      );
      expect(xml).not.toMatch(/<v>[^<]*₹/);
      assertWellFormedXml(xml);
    });

    it('computes clamped autofit widths and orientation at the column boundary', () => {
      const medium = buildSheetXml([['Header'], ['Medium length']], { styled: true });
      expect(medium).toContain('<col min="1" max="1" width="15" customWidth="1"/>');

      const sixCols = buildSheetXml(
        [
          ['a', 'b', 'c', 'd', 'e', 'f'],
          ['1', '2', '3', '4', '5', '6'],
        ],
        { styled: true }
      );
      expect(sixCols).toContain(
        '<pageSetup orientation="portrait" fitToWidth="1" fitToHeight="0"/>'
      );
    });
  });

  describe('buildXlsx', () => {
    it('rejects empty or missing table lists', async () => {
      await expect(buildXlsx([])).rejects.toThrow('No tables to export');
      await expect(buildXlsx(null)).rejects.toThrow('No tables to export');
      await expect(buildXlsx()).rejects.toThrow('No tables to export');
    });

    describe('branded workbook', () => {
      let zip;
      let workbookXml;
      let relsXml;
      let contentTypesXml;
      let stylesXml;
      let readmeXml;
      let sheet1Xml;
      let sheet2Xml;

      beforeAll(async () => {
        const buffer = await buildXlsx(TABLES, { generatedAt: FIXED_DATE });
        zip = await JSZip.loadAsync(buffer);
        workbookXml = await zip.file('xl/workbook.xml').async('string');
        relsXml = await zip.file('xl/_rels/workbook.xml.rels').async('string');
        contentTypesXml = await zip.file('[Content_Types].xml').async('string');
        stylesXml = await zip.file('xl/styles.xml').async('string');
        readmeXml = await zip.file('xl/worksheets/sheet1.xml').async('string');
        sheet1Xml = await zip.file('xl/worksheets/sheet2.xml').async('string');
        sheet2Xml = await zip.file('xl/worksheets/sheet3.xml').async('string');
      });

      it('creates a complete, well-formed package with README first', () => {
        const parts = Object.keys(zip.files);
        [
          '[Content_Types].xml',
          '_rels/.rels',
          'xl/workbook.xml',
          'xl/_rels/workbook.xml.rels',
          'xl/styles.xml',
          'xl/worksheets/sheet1.xml',
          'xl/worksheets/sheet2.xml',
          'xl/worksheets/sheet3.xml',
        ].forEach((part) => expect(parts).toContain(part));

        [workbookXml, relsXml, contentTypesXml, stylesXml, readmeXml, sheet1Xml, sheet2Xml].forEach(
          assertWellFormedXml
        );
      });

      it('declares sheet content types, relationships and workbook sheet order', () => {
        expect(contentTypesXml).toContain('<Override PartName="/xl/worksheets/sheet1.xml"');
        expect(contentTypesXml).toContain('<Override PartName="/xl/worksheets/sheet2.xml"');
        expect(contentTypesXml).toContain('<Override PartName="/xl/worksheets/sheet3.xml"');
        expect(contentTypesXml).toContain('<Override PartName="/xl/styles.xml"');

        expect(relsXml).toContain(
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        );
        expect(relsXml).toContain(
          '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>'
        );
        expect(relsXml).toContain(
          '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>'
        );
        expect(relsXml).toContain(
          '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        );

        expect(workbookXml).toContain('<sheet name="README" sheetId="1" r:id="rId1"/>');
        expect(workbookXml).toContain('<sheet name="Table 1" sheetId="2" r:id="rId2"/>');
        expect(workbookXml).toContain('<sheet name="Table 2" sheetId="3" r:id="rId3"/>');

        const readmeAt = workbookXml.indexOf('name="README"');
        const table1At = workbookXml.indexOf('name="Table 1"');
        const table2At = workbookXml.indexOf('name="Table 2"');
        expect(readmeAt).toBeGreaterThan(-1);
        expect(table1At).toBeGreaterThan(readmeAt);
        expect(table2At).toBeGreaterThan(table1At);
      });

      it('adds repeating print-title defined names for every data sheet', () => {
        expect(workbookXml).toContain(
          '<definedName name="_xlnm.Print_Titles" localSheetId="1">\'Table 1\'!$1:$1</definedName>'
        );
        expect(workbookXml).toContain(
          '<definedName name="_xlnm.Print_Titles" localSheetId="2">\'Table 2\'!$1:$1</definedName>'
        );
        expect(workbookXml).not.toContain('localSheetId="0"');
        expect(workbookXml.indexOf('<definedNames>')).toBeGreaterThan(
          workbookXml.indexOf('</sheets>')
        );
      });

      it('ships the branded styles part', () => {
        expect(stylesXml).toContain('<numFmts count="3">');
        expect(stylesXml).toContain('<numFmt numFmtId="164" formatCode="#,##,##0"/>');
        expect(stylesXml).toContain('<numFmt numFmtId="165" formatCode="#,##,##0.00"/>');
        expect(stylesXml).toContain('<numFmt numFmtId="166" formatCode="[$₹-en-IN]#,##,##0.00"/>');

        expect(stylesXml).toContain('<fonts count="3">');
        expect(stylesXml.match(/Plus Jakarta Sans/g)).toHaveLength(3);
        expect(stylesXml).toContain(
          '<font><sz val="10"/><color rgb="FF1C1917"/><name val="Plus Jakarta Sans"/></font>'
        );
        expect(stylesXml).toContain(
          '<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Plus Jakarta Sans"/></font>'
        );
        expect(stylesXml).toContain(
          '<font><b/><sz val="12"/><color rgb="FFE5461F"/><name val="Plus Jakarta Sans"/></font>'
        );

        expect(stylesXml).toContain('<fills count="4">');
        expect(stylesXml).toContain('<patternFill patternType="none"/>');
        expect(stylesXml).toContain('<patternFill patternType="gray125"/>');
        expect(stylesXml).toContain('<fgColor rgb="FFE5461F"/>');
        expect(stylesXml).toContain('<fgColor rgb="FFFAFBFC"/>');

        expect(stylesXml).toContain('<borders count="2">');
        ['left', 'right', 'top', 'bottom'].forEach((side) => {
          expect(stylesXml).toContain(`<${side} style="thin"><color rgb="FFE3E3E3"/></${side}>`);
        });

        const xfs = parseCellXfs(stylesXml);
        expect(xfs).toHaveLength(12);
        expect(xfs[0]).toContain('xfId="0"');

        // Header style 1: white bold on brand fill, thin border, centered wrap.
        expect(xfs[1]).toContain('fontId="1"');
        expect(xfs[1]).toContain('fillId="2"');
        expect(xfs[1]).toContain('borderId="1"');
        expect(xfs[1]).toContain('applyFont="1"');
        expect(xfs[1]).toContain('applyFill="1"');
        expect(xfs[1]).toContain('applyBorder="1"');
        expect(xfs[1]).toContain('<alignment horizontal="center" vertical="center" wrapText="1"/>');

        // Body and zebra body.
        expect(xfs[2]).toContain('borderId="1"');
        expect(xfs[2]).toContain('fillId="0"');
        expect(xfs[3]).toContain('fillId="3"');
        expect(xfs[3]).toContain('borderId="1"');

        // Numeric and zebra numeric variants.
        expect(xfs[4]).toContain('numFmtId="164"');
        expect(xfs[4]).toContain('fillId="0"');
        expect(xfs[5]).toContain('numFmtId="165"');
        expect(xfs[6]).toContain('numFmtId="166"');
        expect(xfs[7]).toContain('numFmtId="164"');
        expect(xfs[7]).toContain('fillId="3"');
        expect(xfs[8]).toContain('numFmtId="165"');
        expect(xfs[8]).toContain('fillId="3"');
        expect(xfs[9]).toContain('numFmtId="166"');
        expect(xfs[9]).toContain('fillId="3"');

        // README title and body.
        expect(xfs[10]).toContain('fontId="2"');
        expect(xfs[11]).toContain('fontId="0"');
        expect(xfs[11]).not.toContain('fillId="3"');
      });

      it('builds the README sheet with title, IST timestamp, source and row counts', () => {
        expect(readmeXml).toContain(
          '<c r="A1" s="10" t="inlineStr"><is><t xml:space="preserve">ConcreteInfo — Markdown Table Export</t></is></c>'
        );
        expect(readmeXml).toContain(
          '<c r="A2" s="11" t="inlineStr"><is><t xml:space="preserve">2026-12-31T23:59:00+05:30</t></is></c>'
        );
        expect(readmeXml).toContain(
          '<c r="A3" s="11" t="inlineStr"><is><t xml:space="preserve">Source: MarkdownConverter</t></is></c>'
        );
        expect(readmeXml).toContain(
          '<c r="A4" s="11" t="inlineStr"><is><t xml:space="preserve">Tables: 2 · Rows: 6</t></is></c>'
        );
        expect(readmeXml).toContain(
          '<c r="A6" s="11" t="inlineStr"><is><t xml:space="preserve">Table 1</t></is></c>'
        );
        expect(readmeXml).toContain(
          '<c r="B6" s="11" t="inlineStr"><is><t xml:space="preserve">4 rows</t></is></c>'
        );
        expect(readmeXml).toContain(
          '<c r="A7" s="11" t="inlineStr"><is><t xml:space="preserve">Table 2</t></is></c>'
        );
        expect(readmeXml).toContain(
          '<c r="B7" s="11" t="inlineStr"><is><t xml:space="preserve">2 rows</t></is></c>'
        );
        expect(readmeXml).toContain('<dimension ref="A1:B7"/>');
        expect(readmeXml).not.toContain('<autoFilter');
      });

      it('emits data-sheet structure, print setup and frozen header', () => {
        const orderedElements = [
          '<sheetPr>',
          '<dimension ',
          '<sheetViews>',
          '<sheetFormatPr ',
          '<cols>',
          '<sheetData>',
          '<autoFilter ',
          '<pageMargins ',
          '<pageSetup ',
          '<headerFooter>',
        ];
        const positions = orderedElements.map((tag) => sheet1Xml.indexOf(tag));
        positions.forEach((position) => expect(position).toBeGreaterThan(-1));
        expect([...positions].sort((a, b) => a - b)).toEqual(positions);

        expect(sheet1Xml).toContain('<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>');
        expect(sheet1Xml).toContain('<dimension ref="A1:G4"/>');
        expect(sheet1Xml).toContain(
          '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
        );
        expect(sheet1Xml).toContain('<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>');
        expect(sheet1Xml).toContain('<autoFilter ref="A1:G4"/>');
        expect(sheet1Xml).toContain(
          '<pageMargins left="0.59" right="0.59" top="0.59" bottom="0.59" header="0.3" footer="0.3"/>'
        );
        expect(sheet1Xml).toContain(
          '<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>'
        );
        expect(sheet1Xml).toContain(
          '<headerFooter><oddFooter>&amp;L ConcreteInfo &amp;C &amp;A &amp;R 31/12/2026</oddFooter></headerFooter>'
        );

        // Table 2 is narrow → portrait.
        expect(sheet2Xml).toContain('<dimension ref="A1:B2"/>');
        expect(sheet2Xml).toContain('<autoFilter ref="A1:B2"/>');
        expect(sheet2Xml).toContain(
          '<pageSetup orientation="portrait" fitToWidth="1" fitToHeight="0"/>'
        );
        expect(sheet2Xml).toContain(
          '<headerFooter><oddFooter>&amp;L ConcreteInfo &amp;C &amp;A &amp;R 31/12/2026</oddFooter></headerFooter>'
        );
      });

      it('styles the header row with height 22 and keeps headers as text', () => {
        const headerMatch = sheet1Xml.match(
          /<row r="1" ht="22" customHeight="1">([\s\S]*?)<\/row>/
        );
        expect(headerMatch).not.toBeNull();
        expect(headerMatch[1].match(/s="1"/g)).toHaveLength(7);
        expect(headerMatch[1].match(/t="inlineStr"/g)).toHaveLength(7);

        expect(sheet1Xml).toContain(
          '<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Item</t></is></c>'
        );
        expect(sheet1Xml).toContain(
          `<c r="G1" s="1" t="inlineStr"><is><t xml:space="preserve">${LONG_HEADER}</t></is></c>`
        );
      });

      it('clamps column widths between 8 and 42', () => {
        expect(sheet1Xml).toContain('<col min="1" max="1" width="8" customWidth="1"/>');
        expect(sheet1Xml).toContain('<col min="2" max="2" width="8" customWidth="1"/>');
        expect(sheet1Xml).toContain('<col min="3" max="3" width="12" customWidth="1"/>');
        expect(sheet1Xml).toContain('<col min="4" max="4" width="8" customWidth="1"/>');
        expect(sheet1Xml).toContain('<col min="5" max="5" width="8" customWidth="1"/>');
        expect(sheet1Xml).toContain('<col min="6" max="6" width="10" customWidth="1"/>');
        expect(sheet1Xml).toContain('<col min="7" max="7" width="42" customWidth="1"/>');

        const widths = [...sheet1Xml.matchAll(/<col\b[^>]*width="(\d+)"/g)].map((m) =>
          Number(m[1])
        );
        expect(widths).toHaveLength(7);
        widths.forEach((width) => {
          expect(width).toBeGreaterThanOrEqual(8);
          expect(width).toBeLessThanOrEqual(42);
        });
      });

      it('alternates white and zebra body rows', () => {
        // Row 2: first body row (white, style 2).
        expect(sheet1Xml).toContain(
          '<c r="A2" s="2" t="inlineStr"><is><t xml:space="preserve">Rebar</t></is></c>'
        );
        // Row 3: second body row (zebra, style 3).
        expect(sheet1Xml).toContain(
          '<c r="A3" s="3" t="inlineStr"><is><t xml:space="preserve">Cement</t></is></c>'
        );
        // Row 4: third body row (white again).
        expect(sheet1Xml).toContain(
          '<c r="A4" s="2" t="inlineStr"><is><t xml:space="preserve">Sand</t></is></c>'
        );
      });

      it('writes integer, decimal and currency cells as numbers with the right styles', () => {
        // White body rows (bodyIndex even).
        expect(sheet1Xml).toContain('<c r="B2" s="4" t="n"><v>12</v></c>');
        expect(sheet1Xml).toContain('<c r="C2" s="6" t="n"><v>1234.5</v></c>');
        expect(sheet1Xml).toContain('<c r="B4" s="5" t="n"><v>4.5</v></c>');
        expect(sheet1Xml).toContain('<c r="C4" s="6" t="n"><v>1234.5</v></c>');

        // Zebra body row (bodyIndex odd).
        expect(sheet1Xml).toContain('<c r="B3" s="7" t="n"><v>-3</v></c>');
        expect(sheet1Xml).toContain('<c r="C3" s="9" t="n"><v>-100000</v></c>');

        // Currency never leaks into cell text.
        expect(sheet1Xml).not.toContain('₹');

        // Second table numeric styles.
        expect(sheet2Xml).toContain('<c r="A2" s="4" t="n"><v>1</v></c>');
        expect(sheet2Xml).toContain('<c r="B2" s="5" t="n"><v>2.5</v></c>');
      });

      it('keeps leading zeros, text, spaces and empty cells as inline strings', () => {
        expect(sheet1Xml).toContain(
          '<c r="D2" s="2" t="inlineStr"><is><t xml:space="preserve">007</t></is></c>'
        );
        expect(sheet1Xml).toContain(
          '<c r="D3" s="3" t="inlineStr"><is><t xml:space="preserve">0012</t></is></c>'
        );
        expect(sheet1Xml).toContain(
          '<c r="D4" s="2" t="inlineStr"><is><t xml:space="preserve">abc</t></is></c>'
        );
        expect(sheet1Xml).toContain(
          '<c r="E3" s="3" t="inlineStr"><is><t xml:space="preserve"> no </t></is></c>'
        );
        expect(sheet1Xml).toContain(
          '<c r="F3" s="3" t="inlineStr"><is><t xml:space="preserve">Spaced  </t></is></c>'
        );
        expect(sheet1Xml).toContain(
          '<c r="E4" s="2" t="inlineStr"><is><t xml:space="preserve"></t></is></c>'
        );
      });
    });

    it('honours title, sourceName and generatedAt options with XML escaping', async () => {
      const buffer = await buildXlsx([[['A'], ['1']]], {
        title: 'Custom <Report> & Co',
        sourceName: 'report.md',
        generatedAt: '2026-12-31T18:29:00Z',
      });
      const zip = await JSZip.loadAsync(buffer);
      const readme = await zip.file('xl/worksheets/sheet1.xml').async('string');
      const data = await zip.file('xl/worksheets/sheet2.xml').async('string');

      expect(readme).toContain(
        '<c r="A1" s="10" t="inlineStr"><is><t xml:space="preserve">Custom &lt;Report&gt; &amp; Co</t></is></c>'
      );
      expect(readme).toContain('Source: report.md');
      expect(readme).toContain('2026-12-31T23:59:00+05:30');
      expect(readme).toContain('Tables: 1 · Rows: 2');
      expect(data).toContain('&amp;R 31/12/2026');
      assertWellFormedXml(readme);
      assertWellFormedXml(data);
    });

    it('accepts the date option alias for README and print footer', async () => {
      const buffer = await buildXlsx([[['A'], ['1']]], {
        date: new Date('2027-01-15T10:00:00Z'),
      });
      const zip = await JSZip.loadAsync(buffer);
      const readme = await zip.file('xl/worksheets/sheet1.xml').async('string');
      const data = await zip.file('xl/worksheets/sheet2.xml').async('string');

      expect(readme).toContain('2027-01-15T15:30:00+05:30');
      expect(data).toContain('&amp;R 15/01/2027');
    });
  });
});

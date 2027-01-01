/**
 * @jest-environment node
 *
 * Office preview tests — fixtures are generated in-memory with JSZip so no
 * external Office files or LibreOffice are needed.
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const JSZip = require('jszip');
const {
  detectOfficeType,
  previewOfficeFile,
  officeToHtml,
  officeToMarkdown,
  getSupportedOfficeExtensions,
  decodeXmlEntities,
  escapeHtml,
  escapeXml,
} = require('../../src/main/OfficePreview');

async function makeZip(files, options = {}) {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) {
    zip.file(name, content);
  }
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: options.compression || 'DEFLATE',
  });
}

function docxContentTypes() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
}

function docxRootRels() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
}

const SAMPLE_DOCX_BODY = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Main Title</w:t></w:r></w:p>
<w:p><w:r><w:t>Hello </w:t></w:r><w:r><w:t xml:space="preserve">world &amp; friends</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Section Two</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Bullet one</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Step one</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Step two</w:t></w:r></w:p>
<w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>A2</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B2 | pipe</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:p><w:r><w:t>&lt;script&gt;alert(1)&lt;/script&gt;</w:t></w:r></w:p>
</w:body></w:document>`;

const SAMPLE_NUMBERING = `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

async function buildDocx(overrides = {}) {
  const files = {
    '[Content_Types].xml': docxContentTypes(),
    '_rels/.rels': docxRootRels(),
    'word/document.xml': SAMPLE_DOCX_BODY,
    'word/numbering.xml': SAMPLE_NUMBERING,
    'docProps/core.xml':
      '<cp:coreProperties xmlns:cp="cp" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Core &amp; Title</dc:title></cp:coreProperties>',
    ...overrides,
  };
  for (const [key, value] of Object.entries(files)) {
    if (value === undefined) delete files[key];
  }
  return makeZip(files);
}

async function buildPptx(overrides = {}) {
  const files = {
    '[Content_Types].xml': '<Types/>',
    'ppt/presentation.xml': `<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst>
<p:sldId id="257" r:id="rId2"/><p:sldId id="256" r:id="rId1"/>
</p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<Relationships>
<Relationship Id="rId1" Target="slides/slide1.xml"/>
<Relationship Id="rId2" Target="slides/slide2.xml"/>
</Relationships>`,
    'ppt/slides/slide1.xml': `<p:sld xmlns:p="p" xmlns:a="a">
<a:p><a:r><a:t>Second Slide &amp; Co</a:t></a:r></a:p>
<a:p><a:r><a:t>Point A</a:t></a:r></a:p>
</p:sld>`,
    'ppt/slides/slide2.xml': `<p:sld xmlns:p="p" xmlns:a="a">
<a:p><a:r><a:t>First &lt;script&gt; Title</a:t></a:r></a:p>
<a:p><a:r><a:t>Point 1</a:t></a:r></a:p>
<a:p><a:r><a:t>Point 2</a:t></a:r></a:p>
</p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels': `<Relationships>
<Relationship Id="rId1" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>`,
    'ppt/slides/_rels/slide2.xml.rels': `<Relationships>
<Relationship Id="rId1" Target="../notesSlides/notesSlide2.xml"/>
</Relationships>`,
    'ppt/notesSlides/notesSlide1.xml': `<p:notes xmlns:p="p" xmlns:a="a"><a:p><a:r><a:t>Notes for slide one</a:t></a:r></a:p></p:notes>`,
    'ppt/notesSlides/notesSlide2.xml': `<p:notes xmlns:p="p" xmlns:a="a"><a:p><a:r><a:t>Notes for slide two</a:t></a:r></a:p></p:notes>`,
    'docProps/core.xml':
      '<cp:coreProperties xmlns:cp="cp" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Deck Title</dc:title></cp:coreProperties>',
    ...overrides,
  };
  for (const [key, value] of Object.entries(files)) {
    if (value === undefined) delete files[key];
  }
  return makeZip(files);
}

async function buildXlsx(overrides = {}) {
  const files = {
    'xl/workbook.xml': `<workbook xmlns:r="r"><sheets>
<sheet name="Data &amp; More" sheetId="1" r:id="rId1"/>
<sheet name="Second" sheetId="2" r:id="rId2"/>
</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>
<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
</Relationships>`,
    'xl/sharedStrings.xml': `<sst>
<si><t>Hello</t></si>
<si><r><t>Rich</t></r><r><t xml:space="preserve"> Text</t></r></si>
<si><t>&lt;script&gt;cell&lt;/script&gt;</t></si>
</sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Inline</t></is></c></row>
<row r="2"><c r="A2" t="n"><v>42.5</v></c><c r="B2" t="b"><v>1</v></c><c r="C2" t="str"><v>Formula &amp; text</v></c></row>
<row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" t="b"><v>0</v></c><c r="C3" t="s"><v>2</v></c></row>
<row r="4"><c r="A4" t="s"><v>999</v></c><c r="B4"/></row>
</sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': `<worksheet><sheetData>
<row r="1"><c r="A1" t="n"><v>1</v></c></row>
<row r="2"><c r="A2" t="n"><v>2</v></c></row>
<row r="3"><c r="A3" t="n"><v>3</v></c></row>
</sheetData></worksheet>`,
    ...overrides,
  };
  for (const [key, value] of Object.entries(files)) {
    if (value === undefined) delete files[key];
  }
  return makeZip(files);
}

function odfContent(bodyXml, namespaces = '') {
  return `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" ${namespaces}>
<office:body>${bodyXml}</office:body></office:document-content>`;
}

async function buildOdt(overrides = {}) {
  const content = odfContent(`<office:text>
<text:h text:outline-level="1">ODT Heading</text:h>
<text:h text:outline-level="2">Sub Heading</text:h>
<text:p>First &amp; paragraph with &lt;script&gt;tag&lt;/script&gt;</text:p>
<text:p>Text <text:span>inside</text:span> span</text:p>
<table:table table:name="Table1">
<table:table-row><table:table-cell><text:p>Cell A</text:p></table:table-cell><table:table-cell><text:p>Cell B</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell><text:p>Cell C</text:p></table:table-cell><table:table-cell><text:p>Cell D</text:p></table:table-cell></table:table-row>
</table:table>
</office:text>`);
  const files = {
    mimetype: 'application/vnd.oasis.opendocument.text',
    'content.xml': content,
    'meta.xml':
      '<office:document-meta xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>ODT &amp; Title</dc:title></office:document-meta>',
    ...overrides,
  };
  for (const [key, value] of Object.entries(files)) {
    if (value === undefined) delete files[key];
  }
  return makeZip(files);
}

async function buildOdp(overrides = {}) {
  const content = odfContent(`<office:presentation>
<draw:page draw:name="Page1">
<draw:frame><text:p>Slide One</text:p></draw:frame>
<draw:frame><text:p>Bullet 1</text:p></draw:frame>
<draw:frame><text:p>Bullet 2</text:p></draw:frame>
<presentation:notes><draw:page><draw:frame><text:p>Speaker note</text:p></draw:frame></draw:page></presentation:notes>
</draw:page>
<draw:page draw:name="Page2">
<draw:frame><text:p>Slide &lt;Two&gt;</text:p></draw:frame>
<draw:frame><text:p>Only bullet</text:p></draw:frame>
</draw:page>
</office:presentation>`);
  const files = {
    mimetype: 'application/vnd.oasis.opendocument.presentation',
    'content.xml': content,
    ...overrides,
  };
  for (const [key, value] of Object.entries(files)) {
    if (value === undefined) delete files[key];
  }
  return makeZip(files);
}

async function buildOds(overrides = {}) {
  const content = odfContent(`<office:spreadsheet>
<table:table table:name="ODS Sheet">
<table:table-row>
<table:table-cell office:value-type="string"><text:p>Name</text:p></table:table-cell>
<table:table-cell office:value-type="float" office:value="12.5"><text:p>12.5</text:p></table:table-cell>
</table:table-row>
<table:table-row>
<table:table-cell office:value-type="string"><text:p>Alpha &amp; Beta</text:p></table:table-cell>
<table:table-cell office:value-type="boolean" office:boolean-value="true"><text:p>TRUE</text:p></table:table-cell>
</table:table-row>
<table:table-row>
<table:table-cell><text:p>&lt;script&gt;sheet&lt;/script&gt;</text:p></table:table-cell>
<table:table-cell/>
</table:table-row>
</table:table>
</office:spreadsheet>`);
  const files = {
    mimetype: 'application/vnd.oasis.opendocument.spreadsheet',
    'content.xml': content,
    ...overrides,
  };
  for (const [key, value] of Object.entries(files)) {
    if (value === undefined) delete files[key];
  }
  return makeZip(files);
}

describe('OfficePreview', () => {
  describe('XML helpers', () => {
    it('decodes named, decimal and hex XML entities in one pass', () => {
      expect(decodeXmlEntities('&lt;a&gt; &amp; &quot;b&quot; &apos;c&apos;')).toBe(
        '<a> & "b" \'c\''
      );
      expect(decodeXmlEntities('&#65;&#x42;&#8364;')).toBe('AB\u20AC');
      expect(decodeXmlEntities('&amp;lt;')).toBe('&lt;');
      expect(decodeXmlEntities('&unknown; &nbsp;')).toBe('&unknown; \u00A0');
    });

    it('escapes HTML and XML text', () => {
      expect(escapeHtml(`<&>"'`)).toBe('&lt;&amp;&gt;&quot;&#39;');
      expect(escapeXml(`<&>"'`)).toBe('&lt;&amp;&gt;&quot;&apos;');
      expect(escapeHtml(null)).toBe('');
    });

    it('exposes supported office extensions', () => {
      expect(getSupportedOfficeExtensions()).toEqual(['docx', 'pptx', 'xlsx', 'odt', 'odp', 'ods']);
    });
  });

  describe('detectOfficeType', () => {
    it('detects by file extension (with or without a leading dot/case)', () => {
      expect(detectOfficeType('/tmp/report.docx')).toBe('docx');
      expect(detectOfficeType('/tmp/slides.PPTX')).toBe('pptx');
      expect(detectOfficeType('/tmp/data.xlsx')).toBe('xlsx');
      expect(detectOfficeType('/tmp/doc.odt')).toBe('odt');
      expect(detectOfficeType('/tmp/deck.odp')).toBe('odp');
      expect(detectOfficeType('/tmp/sheet.ods')).toBe('ods');
      expect(detectOfficeType('/tmp/file.pdf')).toBe('pdf');
      expect(detectOfficeType('/tmp/file.txt')).toBe('unknown');
      expect(detectOfficeType('/tmp/noext')).toBe('unknown');
    });

    it('honours an explicit ext option and injected pathImpl', () => {
      const fakePath = { extname: () => '.docx' };
      expect(detectOfficeType('ignored.bin', { pathImpl: fakePath })).toBe('docx');
      expect(detectOfficeType('ignored.txt', { ext: '.PPTX' })).toBe('pptx');
      expect(detectOfficeType(Buffer.from('not a zip'), { ext: 'xlsx' })).toBe('unknown');
      expect(detectOfficeType(Buffer.from('%PDF-1.7'), { ext: 'pdf' })).toBe('pdf');
      expect(detectOfficeType(Buffer.from('x'), { ext: 'txt' })).toBe('unknown');
    });

    it('sniffs buffers without an extension (OOXML, ODF, PDF, generic zip)', async () => {
      expect(detectOfficeType(await buildDocx())).toBe('docx');
      expect(detectOfficeType(await buildPptx())).toBe('pptx');
      expect(detectOfficeType(await buildXlsx())).toBe('xlsx');
      expect(detectOfficeType(await buildOdt())).toBe('odt');
      expect(detectOfficeType(await buildOdp())).toBe('odp');
      expect(detectOfficeType(await buildOds())).toBe('ods');
      expect(detectOfficeType(new Uint8Array(await buildDocx()))).toBe('docx');
      expect(detectOfficeType(Buffer.from('%PDF-1.4 body'))).toBe('pdf');
      expect(detectOfficeType(await makeZip({ 'hello.txt': 'hi' }))).toBe('unknown');
      expect(detectOfficeType(Buffer.from('plain text'))).toBe('unknown');
      expect(detectOfficeType('')).toBe('unknown');
    });

    it('detects ODF by content.xml body tags when mimetype is absent', async () => {
      const odt = await makeZip({
        'content.xml':
          '<office:document-content xmlns:office="o"><office:body><office:text><office:document-content/></office:text></office:body>',
      });
      expect(detectOfficeType(odt)).toBe('odt');
      const ods = await makeZip({
        'content.xml': `<?xml version="1.0"?>${odfContent(
          '<office:spreadsheet><table:table table:name="S"/></office:spreadsheet>'
        )}`,
      });
      expect(detectOfficeType(ods)).toBe('ods');
    });
  });

  describe('DOCX preview', () => {
    it('extracts headings, paragraphs, lists and tables with markdown/html renderings', async () => {
      const buffer = await buildDocx();
      const result = await previewOfficeFile(buffer, { ext: 'docx' });
      expect(result.success).toBe(true);
      expect(result.type).toBe('docx');
      expect(result.title).toBe('Core & Title');
      expect(result.warnings).toEqual([]);

      const kinds = result.sections.map((section) => section.kind);
      expect(kinds).toEqual([
        'heading',
        'paragraph',
        'heading',
        'list-item',
        'list-item',
        'list-item',
        'table',
        'paragraph',
      ]);
      expect(result.sections[0]).toEqual({ kind: 'heading', level: 1, text: 'Main Title' });
      expect(result.sections[1]).toEqual({
        kind: 'paragraph',
        text: 'Hello world & friends',
      });
      expect(result.sections[2]).toEqual({ kind: 'heading', level: 2, text: 'Section Two' });
      expect(result.sections[3]).toEqual({
        kind: 'list-item',
        text: 'Bullet one',
        ordered: false,
        level: 0,
      });
      expect(result.sections[4]).toEqual({
        kind: 'list-item',
        text: 'Step one',
        ordered: true,
        level: 0,
      });
      expect(result.sections[6]).toEqual({
        kind: 'table',
        rows: [
          ['A1', 'B1'],
          ['A2', 'B2 | pipe'],
        ],
      });
      expect(result.sections[7].text).toBe('<script>alert(1)</script>');

      expect(result.markdown).toContain('# Main Title');
      expect(result.markdown).toContain('## Section Two');
      expect(result.markdown).toContain('- Bullet one');
      expect(result.markdown).toContain('1. Step one');
      expect(result.markdown).toContain('2. Step two');
      expect(result.markdown).toContain('| A1 | B1 |');
      expect(result.markdown).toContain('| A2 | B2 \\| pipe |');
      expect(result.text).toContain('Hello world & friends');
      expect(result.text).toContain('Step two');

      // HTML is rebuilt from escaped text, never raw document markup
      expect(result.html).toContain('<h1>Main Title</h1>');
      expect(result.html).toContain('<h2>Section Two</h2>');
      expect(result.html).toContain('<ul>');
      expect(result.html).toContain('<ol>');
      expect(result.html).toContain('<li>Bullet one</li>');
      expect(result.html).toContain('<table><tr><td>A1</td><td>B1</td></tr>');
      expect(result.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(result.html).not.toContain('<script>alert(1)</script>');
      expect(result.html).toContain('<title>Core &amp; Title</title>');
    });

    it('defaults list items to bullets when numbering.xml is absent', async () => {
      const buffer = await buildDocx({ 'word/numbering.xml': undefined });
      const result = await previewOfficeFile(buffer, { ext: 'docx' });
      expect(result.success).toBe(true);
      const lists = result.sections.filter((section) => section.kind === 'list-item');
      expect(lists).toHaveLength(3);
      expect(lists.every((item) => item.ordered === false)).toBe(true);
      expect(result.markdown).toContain('- Step one');
    });

    it('reads paths via injected fs/path, enforcing stat size and basename title', async () => {
      const buffer = await buildDocx({
        'docProps/core.xml': undefined,
        'word/document.xml':
          '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Path paragraph</w:t></w:r></w:p></w:body></w:document>',
      });
      const statSync = jest.fn(() => ({ size: buffer.length, isDirectory: () => false }));
      const fakeFs = { statSync, readFileSync: jest.fn(() => buffer) };
      const result = await previewOfficeFile('/virtual/docs/report.docx', {
        fsImpl: fakeFs,
        pathImpl: path,
      });
      expect(result.success).toBe(true);
      expect(result.title).toBe('report');
      expect(result.sections).toEqual([{ kind: 'paragraph', text: 'Path paragraph' }]);
      expect(fakeFs.statSync).toHaveBeenCalledWith('/virtual/docs/report.docx');

      const oversized = await previewOfficeFile('/virtual/docs/report.docx', {
        fsImpl: fakeFs,
        maxBytes: buffer.length - 1,
      });
      expect(oversized.success).toBe(false);
      expect(oversized.error).toMatch(/maximum allowed size/i);
      expect(fakeFs.readFileSync).toHaveBeenCalledTimes(1);
    });

    it('falls back to mammoth raw text when structured parsing yields nothing', async () => {
      const buffer = await buildDocx({
        'word/document.xml':
          '<w:document xmlns:w="w"><w:body>no paragraphs here</w:body></w:document>',
      });
      const mammothImpl = {
        extractRawText: jest.fn(async () => ({ value: 'Raw line 1\nRaw line 2\n' })),
      };
      const result = await previewOfficeFile(buffer, { ext: 'docx', mammothImpl });
      expect(result.success).toBe(true);
      expect(mammothImpl.extractRawText).toHaveBeenCalledWith({ buffer });
      expect(result.sections).toEqual([
        { kind: 'paragraph', text: 'Raw line 1' },
        { kind: 'paragraph', text: 'Raw line 2' },
      ]);
      expect(result.warnings.join(' ')).toMatch(/mammoth raw-text fallback/i);
    });

    it('handles missing, empty and malformed document.xml gracefully', async () => {
      const missing = await buildDocx({ 'word/document.xml': undefined });
      const missingResult = await previewOfficeFile(missing, { ext: 'docx' });
      expect(missingResult.success).toBe(false);
      expect(missingResult.error).toMatch(/document\.xml/i);

      const empty = await buildDocx({ 'word/document.xml': '' });
      const emptyResult = await previewOfficeFile(empty, { ext: 'docx' });
      expect(emptyResult.success).toBe(false);

      const malformed = await buildDocx({ 'word/document.xml': 'not xml at all' });
      const malformedResult = await previewOfficeFile(malformed, { ext: 'docx' });
      expect(malformedResult.success).toBe(false);

      const blank = await buildDocx({
        'word/document.xml': '<w:document xmlns:w="w"><w:body/></w:document>',
      });
      const blankResult = await previewOfficeFile(blank, { ext: 'docx', mammothImpl: null });
      expect(blankResult.success).toBe(true);
      expect(blankResult.sections).toEqual([]);
      expect(blankResult.warnings.join(' ')).toMatch(/no readable text/i);
    });
  });

  describe('PPTX preview', () => {
    it('follows presentation order, extracts titles/bullets/notes and escapes HTML', async () => {
      const buffer = await buildPptx();
      const result = await previewOfficeFile(buffer, { ext: 'pptx' });
      expect(result.success).toBe(true);
      expect(result.type).toBe('pptx');
      expect(result.title).toBe('Deck Title');
      expect(result.sections).toHaveLength(2);
      expect(result.sections[0]).toEqual({
        kind: 'slide',
        number: 1,
        title: 'First <script> Title',
        paragraphs: ['Point 1', 'Point 2'],
        notes: 'Notes for slide two',
      });
      expect(result.sections[1]).toEqual({
        kind: 'slide',
        number: 2,
        title: 'Second Slide & Co',
        paragraphs: ['Point A'],
        notes: 'Notes for slide one',
      });
      expect(result.markdown).toContain('## Slide 1');
      expect(result.markdown).toContain('### First <script> Title');
      expect(result.markdown).toContain('- Point 1');
      expect(result.markdown).toContain('**Notes:** Notes for slide two');
      expect(result.text).toContain('Slide 2');
      expect(result.text).toContain('Second Slide & Co');
      expect(result.html).toContain('<h2>Slide 1</h2>');
      expect(result.html).toContain('&lt;script&gt;');
      expect(result.html).not.toContain('<script>');
      expect(result.html).toContain('<li>Point 1</li>');
      expect(result.html).toContain('Notes: Notes for slide two');
    });

    it('falls back to numeric slide sort and numeric notes matching', async () => {
      const buffer = await buildPptx({
        'ppt/presentation.xml': undefined,
        'ppt/_rels/presentation.xml.rels': undefined,
        'ppt/slides/_rels/slide1.xml.rels': undefined,
        'ppt/slides/_rels/slide2.xml.rels': undefined,
        'docProps/core.xml': undefined,
      });
      const result = await previewOfficeFile(buffer, { ext: 'pptx', mammothImpl: null });
      expect(result.success).toBe(true);
      expect(result.title).toBe('Second Slide & Co');
      expect(result.sections.map((slide) => slide.title)).toEqual([
        'Second Slide & Co',
        'First <script> Title',
      ]);
      expect(result.sections[0].notes).toBe('Notes for slide one');
      expect(result.sections[1].notes).toBe('Notes for slide two');
    });

    it('truncates slides to maxSlides with a warning', async () => {
      const buffer = await buildPptx();
      const result = await previewOfficeFile(buffer, { ext: 'pptx', maxSlides: 1 });
      expect(result.success).toBe(true);
      expect(result.sections).toHaveLength(1);
      expect(result.sections[0].title).toBe('First <script> Title');
      expect(result.warnings.join(' ')).toMatch(/truncated/i);
    });

    it('errors when a PPTX has no slide files', async () => {
      const buffer = await makeZip({ 'ppt/presentation.xml': '<p:presentation/>' });
      const result = await previewOfficeFile(buffer, { ext: 'pptx' });
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/no slides/i);
    });
  });

  describe('XLSX preview', () => {
    it('reads shared/inline strings, numbers, booleans, column gaps and padding', async () => {
      const buffer = await buildXlsx();
      const result = await previewOfficeFile(buffer, { ext: 'xlsx' });
      expect(result.success).toBe(true);
      expect(result.type).toBe('xlsx');
      expect(result.title).toBe('Data & More');
      expect(result.sections).toHaveLength(2);
      expect(result.sections[0]).toEqual({
        kind: 'sheet',
        name: 'Data & More',
        rows: [
          ['Hello', null, 'Inline'],
          [42.5, true, 'Formula & text'],
          ['Rich Text', false, '<script>cell</script>'],
          [null, null, null],
        ],
        truncated: false,
      });
      expect(result.sections[1].rows).toEqual([[1], [2], [3]]);
      expect(result.warnings).toEqual([]);

      expect(result.markdown).toContain('## Sheet: Data & More');
      expect(result.markdown).toContain('| Hello |  | Inline |');
      expect(result.markdown).toContain('| 42.5 | true | Formula & text |');
      expect(result.text).toContain('Sheet: Second');
      expect(result.text).toContain('1\n2\n3');
      expect(result.html).toContain('<h2>Sheet: Data &amp; More</h2>');
      expect(result.html).toContain('&lt;script&gt;cell&lt;/script&gt;');
      expect(result.html).not.toContain('<script>cell</script>');
      expect(result.html).toContain('<td>42.5</td>');
    });

    it('truncates sheets to maxRowsPerSheet with a warning', async () => {
      const buffer = await buildXlsx();
      const result = await previewOfficeFile(buffer, { ext: 'xlsx', maxRowsPerSheet: 2 });
      expect(result.success).toBe(true);
      expect(result.sections[0].rows).toHaveLength(2);
      expect(result.sections[0].truncated).toBe(true);
      expect(result.sections[1].rows).toHaveLength(2);
      expect(result.sections[1].truncated).toBe(true);
      expect(result.warnings).toEqual([
        'Sheet "Data & More" truncated to 2 rows',
        'Sheet "Second" truncated to 2 rows',
      ]);
    });

    it('falls back to sheetN.xml order when workbook rels are missing', async () => {
      const buffer = await buildXlsx({ 'xl/_rels/workbook.xml.rels': undefined });
      const result = await previewOfficeFile(buffer, { ext: 'xlsx' });
      expect(result.success).toBe(true);
      expect(result.sections.map((sheet) => sheet.name)).toEqual(['Data & More', 'Second']);
      expect(result.sections[0].rows[0]).toEqual(['Hello', null, 'Inline']);
      expect(result.sections[1].rows).toHaveLength(3);
    });

    it('discovers worksheets when workbook.xml has no sheet entries', async () => {
      const buffer = await buildXlsx({
        'xl/workbook.xml': '<workbook/>',
        'xl/_rels/workbook.xml.rels': undefined,
        'xl/sharedStrings.xml': undefined,
      });
      const result = await previewOfficeFile(buffer, { ext: 'xlsx' });
      expect(result.success).toBe(true);
      expect(result.sections.map((sheet) => sheet.name)).toEqual(['Sheet1', 'Sheet2']);
      expect(result.sections[0].rows[0][0]).toBeNull(); // shared string index unresolved
      expect(result.sections[1].rows[0]).toEqual([1]);
    });

    it('errors when workbook.xml is missing', async () => {
      const buffer = await makeZip({ 'xl/worksheets/sheet1.xml': '<worksheet/>' });
      const result = await previewOfficeFile(buffer, { ext: 'xlsx' });
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/workbook\.xml/i);
    });
  });

  describe('ODT preview', () => {
    it('extracts headings, paragraphs, tables and entities', async () => {
      const buffer = await buildOdt();
      expect(detectOfficeType(buffer)).toBe('odt');
      const result = await previewOfficeFile(buffer, { ext: 'odt' });
      expect(result.success).toBe(true);
      expect(result.type).toBe('odt');
      expect(result.title).toBe('ODT & Title');
      expect(result.sections).toEqual([
        { kind: 'heading', level: 1, text: 'ODT Heading' },
        { kind: 'heading', level: 2, text: 'Sub Heading' },
        { kind: 'paragraph', text: 'First & paragraph with <script>tag</script>' },
        { kind: 'paragraph', text: 'Text inside span' },
        {
          kind: 'table',
          rows: [
            ['Cell A', 'Cell B'],
            ['Cell C', 'Cell D'],
          ],
        },
      ]);
      expect(result.markdown).toContain('# ODT Heading');
      expect(result.markdown).toContain('## Sub Heading');
      expect(result.markdown).toContain('| Cell A | Cell B |');
      expect(result.html).toContain('&lt;script&gt;tag&lt;/script&gt;');
      expect(result.html).not.toContain('<script>tag</script>');
      expect(result.html).toContain('<title>ODT &amp; Title</title>');
    });

    it('handles missing/corrupt content.xml', async () => {
      const missing = await makeZip({ mimetype: 'application/vnd.oasis.opendocument.text' });
      expect((await previewOfficeFile(missing, { ext: 'odt' })).success).toBe(false);
      const corrupt = await makeZip({ 'content.xml': 'garbage' });
      const result = await previewOfficeFile(corrupt, { ext: 'odt' });
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/content\.xml/i);
    });
  });

  describe('ODP preview', () => {
    it('extracts slides and presentation notes', async () => {
      const buffer = await buildOdp();
      expect(detectOfficeType(buffer)).toBe('odp');
      const result = await previewOfficeFile(buffer, { ext: 'odp' });
      expect(result.success).toBe(true);
      expect(result.type).toBe('odp');
      expect(result.sections).toEqual([
        {
          kind: 'slide',
          number: 1,
          title: 'Slide One',
          paragraphs: ['Bullet 1', 'Bullet 2'],
          notes: 'Speaker note',
        },
        {
          kind: 'slide',
          number: 2,
          title: 'Slide <Two>',
          paragraphs: ['Only bullet'],
        },
      ]);
      expect(result.markdown).toContain('## Slide 1');
      expect(result.markdown).toContain('- Bullet 1');
      expect(result.html).toContain('&lt;Two&gt;');
    });

    it('truncates slides to maxSlides', async () => {
      const buffer = await buildOdp();
      const result = await previewOfficeFile(buffer, { ext: 'odp', maxSlides: 1 });
      expect(result.success).toBe(true);
      expect(result.sections).toHaveLength(1);
      expect(result.warnings.join(' ')).toMatch(/truncated/i);
    });
  });

  describe('ODS preview', () => {
    it('extracts typed cells, sheet names and markdown tables', async () => {
      const buffer = await buildOds();
      expect(detectOfficeType(buffer)).toBe('ods');
      const result = await previewOfficeFile(buffer, { ext: 'ods' });
      expect(result.success).toBe(true);
      expect(result.type).toBe('ods');
      expect(result.title).toBe('ODS Sheet');
      expect(result.sections).toEqual([
        {
          kind: 'sheet',
          name: 'ODS Sheet',
          rows: [
            ['Name', 12.5],
            ['Alpha & Beta', true],
            ['<script>sheet</script>', null],
          ],
          truncated: false,
        },
      ]);
      expect(result.markdown).toMatch(/## Sheet: ODS Sheet/);
      expect(result.markdown).toContain('| Name | 12.5 |');
      expect(result.html).toContain('&lt;script&gt;sheet&lt;/script&gt;');
      expect(result.html).not.toContain('<script>sheet</script>');
    });

    it('truncates rows and pads to the max column count', async () => {
      const content = odfContent(`<office:spreadsheet>
<table:table table:name="Rows">
<table:table-row><table:table-cell><text:p>A</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell><text:p>B</text:p></table:table-cell><table:table-cell><text:p>C</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell><text:p>D</text:p></table:table-cell></table:table-row>
</table:table></office:spreadsheet>`);
      const buffer = await makeZip({ 'content.xml': content });
      const result = await previewOfficeFile(buffer, { ext: 'ods', maxRowsPerSheet: 2 });
      expect(result.success).toBe(true);
      expect(result.sections[0].rows).toEqual([
        ['A', null],
        ['B', 'C'],
      ]);
      expect(result.sections[0].truncated).toBe(true);
      expect(result.warnings.join(' ')).toMatch(/truncated/i);
    });
  });

  describe('validation, guards and errors', () => {
    it('rejects unsupported extensions and PDF files', async () => {
      const txt = await previewOfficeFile(Buffer.from('hello'), { ext: 'txt' });
      expect(txt).toEqual({
        success: false,
        error: 'Unsupported file type: .txt',
      });
      const pdf = await previewOfficeFile(Buffer.from('%PDF-1.4'), { ext: 'pdf' });
      expect(pdf.success).toBe(false);
      expect(pdf.error).toBe('PDF preview is handled by the PDF viewer');
      const pdfNoExt = await previewOfficeFile(Buffer.from('%PDF-1.4'));
      expect(pdfNoExt.error).toBe('PDF preview is handled by the PDF viewer');
      const pdfPath = await previewOfficeFile('/virtual/not-created.pdf');
      expect(pdfPath).toEqual({
        success: false,
        error: 'PDF preview is handled by the PDF viewer',
      });
    });

    it('accepts Uint8Array input for preview', async () => {
      const buffer = await buildDocx();
      const result = await previewOfficeFile(new Uint8Array(buffer), { ext: 'docx' });
      expect(result.success).toBe(true);
      expect(result.sections[0].text).toBe('Main Title');
    });

    it('returns a clear error for missing files, directories and bad inputs', async () => {
      const missingPath = path.join(os.tmpdir(), `office-preview-missing-${Date.now()}.docx`);
      const missing = await previewOfficeFile(missingPath);
      expect(missing.success).toBe(false);
      expect(missing.error).toMatch(/not found|ENOENT/i);

      const dir = await previewOfficeFile(os.tmpdir());
      expect(dir.success).toBe(false);
      expect(dir.error).toMatch(/directory/i);

      const badInput = await previewOfficeFile(12345);
      expect(badInput.success).toBe(false);
      expect(badInput.error).toMatch(/Buffer/i);
    });

    it('reads a real temp file from disk', async () => {
      const buffer = await buildDocx();
      const filePath = path.join(os.tmpdir(), `office-preview-${process.pid}.docx`);
      fs.writeFileSync(filePath, buffer);
      try {
        const result = await previewOfficeFile(filePath);
        expect(result.success).toBe(true);
        expect(result.type).toBe('docx');
        expect(result.sections[0].text).toBe('Main Title');
      } finally {
        fs.unlinkSync(filePath);
      }
    });

    it('rejects non-ZIP data for office extensions and unknown inputs', async () => {
      const result = await previewOfficeFile(Buffer.from('definitely not a zip'), {
        ext: 'docx',
      });
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/not a valid ZIP archive/i);

      const unknownExt = await previewOfficeFile(Buffer.from('hello'));
      expect(unknownExt.success).toBe(false);
      expect(unknownExt.error).toMatch(/unsupported|unrecogni[sz]ed/i);
    });

    it('enforces maxBytes for buffers and files', async () => {
      const buffer = await buildDocx();
      const bufRes = await previewOfficeFile(buffer, { ext: 'docx', maxBytes: 10 });
      expect(bufRes.success).toBe(false);
      expect(bufRes.error).toMatch(/size/i);

      const fakeFs = {
        statSync: () => ({ size: 1000, isDirectory: () => false }),
        readFileSync: jest.fn(),
      };
      const fileRes = await previewOfficeFile('/fake/big.docx', {
        fsImpl: fakeFs,
        maxBytes: 10,
      });
      expect(fileRes.success).toBe(false);
      expect(fileRes.error).toMatch(/size/i);
      expect(fakeFs.readFileSync).not.toHaveBeenCalled();
    });

    it('guards against ZIP bombs by entry size, total size and entry count', async () => {
      const buffer = await buildDocx();
      const perEntry = await previewOfficeFile(buffer, { ext: 'docx', maxEntryBytes: 10 });
      expect(perEntry.success).toBe(false);
      expect(perEntry.error).toMatch(/maximum uncompressed size/i);

      const total = await previewOfficeFile(buffer, {
        ext: 'docx',
        maxEntryBytes: 1024 * 1024,
        maxTotalUncompressed: 100,
      });
      expect(total.success).toBe(false);
      expect(total.error).toMatch(/total uncompressed size/i);

      const manyEntries = await makeZip(
        Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.txt`, 'x'.repeat(10)]))
      );
      const count = await previewOfficeFile(manyEntries, { ext: 'docx', maxEntries: 10 });
      expect(count.success).toBe(false);
      expect(count.error).toMatch(/too many entries/i);
    });

    it('never throws on malformed zip content', async () => {
      const malformedZip = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(40, 0xff)]);
      const result = await previewOfficeFile(malformedZip, { ext: 'xlsx' });
      expect(result.success).toBe(false);
      expect(typeof result.error).toBe('string');
    });
  });

  describe('officeToHtml / officeToMarkdown', () => {
    it('uses mammoth.convertToHtml for DOCX when available', async () => {
      const buffer = await buildDocx();
      const result = await officeToHtml(buffer, { ext: 'docx' });
      expect(result.success).toBe(true);
      expect(result.html).toContain('<!DOCTYPE html>');
      expect(result.html).toContain('Main Title');
      expect(result.html).toContain('<title>Core &amp; Title</title>');
      expect(Array.isArray(result.warnings)).toBe(true);
    });

    it('sanitizes mammoth HTML output (script, event handlers, javascript URLs)', async () => {
      const buffer = await buildDocx();
      const mammothImpl = {
        convertToHtml: jest.fn(async () => ({
          value:
            '<p onclick="evil()">Hi</p><script>alert(1)</script>' +
            '<a href="javascript:alert(1)">link</a><img src="javascript:x">',
          messages: [{ type: 'warning', message: 'mammoth warning' }],
        })),
      };
      const result = await officeToHtml(buffer, { ext: 'docx', mammothImpl });
      expect(result.success).toBe(true);
      expect(mammothImpl.convertToHtml).toHaveBeenCalledWith({ buffer });
      expect(result.html).not.toMatch(/<script/i);
      expect(result.html).not.toMatch(/\sonclick=/i);
      expect(result.html).not.toMatch(/javascript:/i);
      expect(result.html).toContain('<p>Hi</p>');
      expect(result.html).toContain('<a>link</a>');
      expect(result.warnings).toContain('mammoth warning');
    });

    it('falls back to the built-in renderer if mammoth fails or is unavailable', async () => {
      const buffer = await buildDocx();
      const failing = {
        convertToHtml: jest.fn(async () => {
          throw new Error('mammoth exploded');
        }),
      };
      const failed = await officeToHtml(buffer, { ext: 'docx', mammothImpl: failing });
      expect(failed.success).toBe(true);
      expect(failed.html).toContain('<h1>Main Title</h1>');
      expect(failed.warnings.join(' ')).toMatch(/fallback/i);

      const disabled = await officeToHtml(buffer, { ext: 'docx', mammothImpl: null });
      expect(disabled.success).toBe(true);
      expect(disabled.html).toContain('<h1>Main Title</h1>');
    });

    it('returns preview HTML for PPTX/XLSX/ODF', async () => {
      const pptx = await buildPptx();
      const pptxPreview = await previewOfficeFile(pptx, { ext: 'pptx' });
      const pptxHtml = await officeToHtml(pptx, { ext: 'pptx' });
      expect(pptxHtml).toEqual({
        success: true,
        html: pptxPreview.html,
        warnings: pptxPreview.warnings,
      });

      const xlsx = await buildXlsx();
      const xlsxHtml = await officeToHtml(xlsx, { ext: 'xlsx' });
      expect(xlsxHtml.success).toBe(true);
      expect(xlsxHtml.html).toContain('<h2>Sheet: Data &amp; More</h2>');

      const ods = await buildOds();
      const odsHtml = await officeToHtml(ods, { ext: 'ods' });
      expect(odsHtml.success).toBe(true);
      expect(odsHtml.html).toContain('<table>');
    });

    it('round-trips markdown and propagates warnings/errors', async () => {
      const buffer = await buildXlsx();
      const preview = await previewOfficeFile(buffer, { ext: 'xlsx', maxRowsPerSheet: 1 });
      const markdown = await officeToMarkdown(buffer, { ext: 'xlsx', maxRowsPerSheet: 1 });
      expect(markdown).toEqual({
        success: true,
        markdown: preview.markdown,
        warnings: preview.warnings,
      });
      expect(markdown.markdown).toContain('## Sheet: Data & More');

      const docxMd = await officeToMarkdown(await buildDocx(), { ext: 'docx' });
      expect(docxMd.success).toBe(true);
      expect(docxMd.markdown).toContain('# Main Title');

      const bad = await officeToMarkdown(Buffer.from('nope'), { ext: 'docx' });
      expect(bad.success).toBe(false);
      expect(bad.error).toMatch(/zip/i);
      expect(bad.warnings).toEqual([]);

      const badHtml = await officeToHtml(Buffer.from('nope'), { ext: 'txt' });
      expect(badHtml.success).toBe(false);
      expect(badHtml.error).toMatch(/unsupported/i);
      expect(badHtml.warnings).toEqual([]);
    });
  });
});

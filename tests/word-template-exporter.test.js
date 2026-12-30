/**
 * Tests for WordTemplateExporter
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const PizZip = require('pizzip');
const WordTemplateExporter = require('../src/wordTemplateExporter');
const MonospaceFontConfig = require('../src/main/MonospaceFontConfig');
const DocxFontEmbedder = require('../src/main/DocxFontEmbedder');

describe('WordTemplateExporter.preprocessMarkdownForWordExport', () => {
  test('removes HTML style blocks', () => {
    const input = `<style>
<!-- sneh-a4-print v1 -->
@media print { body { font-size: 8pt; } }
</style>

# Heading
`;
    const output = WordTemplateExporter.preprocessMarkdownForWordExport(input);
    expect(output).not.toContain('<style');
    expect(output).not.toContain('</style>');
    expect(output).not.toContain('sneh-a4-print');
    expect(output).not.toContain('@media print');
    expect(output).toContain('# Heading');
  });

  test('removes HTML comments outside style blocks', () => {
    const input = `<!-- comment -->
Hello world
`;
    const output = WordTemplateExporter.preprocessMarkdownForWordExport(input);
    expect(output).not.toContain('<!--');
    expect(output).not.toContain('-->');
    expect(output).toContain('Hello world');
  });

  test('removes alignment div tags', () => {
    const input = `<div align="center">
Centered content
</div>
`;
    const output = WordTemplateExporter.preprocessMarkdownForWordExport(input);
    expect(output).not.toContain('<div align="center">');
    expect(output).not.toContain('</div>');
    expect(output).toContain('Centered content');
  });

  test('preserves regular markdown content', () => {
    const input = `# Title

| A | B |
|---|---|
| 1 | 2 |
`;
    const output = WordTemplateExporter.preprocessMarkdownForWordExport(input);
    expect(output).toBe(input);
  });

  test('handles content with no HTML artifacts', () => {
    const input = 'Plain text paragraph.';
    const output = WordTemplateExporter.preprocessMarkdownForWordExport(input);
    expect(output).toBe(input);
  });

  test('preserves HTML artifacts inside fenced code blocks', () => {
    const input = `# Title

\`\`\`
<style>body{}</style>
<!-- comment -->
<div align="center">text</div>
\`\`\`

After code.
`;
    const output = WordTemplateExporter.preprocessMarkdownForWordExport(input);
    expect(output).toContain('<style>body{}</style>');
    expect(output).toContain('<!-- comment -->');
    expect(output).toContain('<div align="center">text</div>');
    expect(output).toContain('After code.');
  });

  test('preserves HTML artifacts inside inline code', () => {
    const input = 'Use `<div align="center">` for alignment.';
    const output = WordTemplateExporter.preprocessMarkdownForWordExport(input);
    expect(output).toContain('`<div align="center">`');
  });

  test('handles uppercase tags and unquoted attributes', () => {
    const input = `<DIV align=center>
Centered
</DIV>
`;
    const output = WordTemplateExporter.preprocessMarkdownForWordExport(input);
    expect(output).not.toContain('<DIV');
    expect(output).not.toContain('</DIV>');
    expect(output).toContain('Centered');
  });

  test('handles single-quoted attributes', () => {
    const input = `<div align='right'>Right</div>`;
    const output = WordTemplateExporter.preprocessMarkdownForWordExport(input);
    expect(output).not.toContain('<div');
    expect(output).not.toContain('</div>');
    expect(output).toContain('Right');
  });

  test('removes non-alignment div tags without leaving malformed HTML', () => {
    const input = `<div class="note">Note text</div>`;
    const output = WordTemplateExporter.preprocessMarkdownForWordExport(input);
    expect(output).not.toContain('<div');
    expect(output).not.toContain('</div>');
    expect(output).toContain('Note text');
  });

  test('returns non-string input unchanged', () => {
    expect(WordTemplateExporter.preprocessMarkdownForWordExport(null)).toBeNull();
    expect(WordTemplateExporter.preprocessMarkdownForWordExport(123)).toBe(123);
  });
});

describe('WordTemplateExporter.hasTemplateFile', () => {
  test('is false when no path is given and the bundled default template is absent', () => {
    // word_template.docx was removed from the repo (see git history); this
    // asserts the current, real state of the repo rather than assuming a
    // file that may or may not exist.
    const exporter = new WordTemplateExporter(null);
    const defaultExists = fs.existsSync(WordTemplateExporter.getDefaultTemplatePath());
    expect(exporter.hasTemplateFile()).toBe(defaultExists);
  });

  test('is false for a path that does not exist on disk', () => {
    const exporter = new WordTemplateExporter('/definitely/not/a/real/path/template.docx');
    expect(exporter.hasTemplateFile()).toBe(false);
  });

  test('is true for a path that does exist on disk', () => {
    const tmpFile = path.join(os.tmpdir(), `wt-exists-${Date.now()}.docx`);
    fs.writeFileSync(tmpFile, 'not a real docx, existence is all that matters here');
    try {
      const exporter = new WordTemplateExporter(tmpFile);
      expect(exporter.hasTemplateFile()).toBe(true);
    } finally {
      fs.unlinkSync(tmpFile);
    }
  });
});

describe('WordTemplateExporter.convert — graceful fallback with no template file', () => {
  let outputPath;

  afterEach(() => {
    if (outputPath && fs.existsSync(outputPath)) {
      fs.unlinkSync(outputPath);
    }
    outputPath = null;
  });

  test('does not throw ENOENT and produces a readable DOCX when the template path is missing', async () => {
    outputPath = path.join(os.tmpdir(), `wt-fallback-${Date.now()}.docx`);
    const exporter = new WordTemplateExporter('/definitely/not/a/real/path/template.docx', 3, null);

    await expect(exporter.convert('# Title\n\nSome paragraph text.', outputPath)).resolves.toBe(
      outputPath
    );

    expect(fs.existsSync(outputPath)).toBe(true);

    // The generated file must be a well-formed DOCX (zip) with the parts
    // Word requires, containing the markdown content.
    const zip = new PizZip(fs.readFileSync(outputPath));
    expect(zip.file('word/document.xml')).not.toBeNull();
    expect(zip.file('word/styles.xml')).not.toBeNull();
    expect(zip.file('word/numbering.xml')).not.toBeNull();

    const documentXml = zip.file('word/document.xml').asText();
    expect(documentXml).toContain('Title');
    expect(documentXml).toContain('Some paragraph text.');
    expect(documentXml).toContain('Heading1');
  });

  test('also degrades gracefully when templatePath is null and the default template is absent', async () => {
    outputPath = path.join(os.tmpdir(), `wt-fallback-null-${Date.now()}.docx`);
    const exporter = new WordTemplateExporter(null, 3, null);

    if (exporter.hasTemplateFile()) {
      // Environment happens to have a real default template on disk —
      // this test only asserts the fallback path, so skip in that case.
      return;
    }

    await expect(exporter.convert('Plain content.', outputPath)).resolves.toBe(outputPath);
    expect(fs.existsSync(outputPath)).toBe(true);
  });

  test('honors pageSettings (landscape) in the generated default document', async () => {
    outputPath = path.join(os.tmpdir(), `wt-fallback-landscape-${Date.now()}.docx`);
    const exporter = new WordTemplateExporter('/definitely/not/a/real/path/template.docx', 3, {
      size: 'a4',
      orientation: 'landscape',
    });

    await exporter.convert('Landscape content.', outputPath);

    const zip = new PizZip(fs.readFileSync(outputPath));
    const documentXml = zip.file('word/document.xml').asText();
    expect(documentXml).toContain('w:orient="landscape"');
    // A4 landscape swaps width/height relative to portrait (11906x16838).
    expect(documentXml).toContain('w:w="16838"');
    expect(documentXml).toContain('w:h="11906"');
  });

  test('still uses the real template file when one exists on disk (regression check)', async () => {
    // Build a tiny but valid docx fixture (using the same generator used
    // for the no-template fallback) to stand in for a "real" template, so
    // this test does not depend on any bundled fixture file existing.
    const templatePath = path.join(os.tmpdir(), `wt-fixture-template-${Date.now()}.docx`);
    const fixtureExporter = new WordTemplateExporter('/no/such/file.docx');
    const fixtureZip = fixtureExporter.buildDefaultDocumentZip(
      '<w:p><w:r><w:t>COVER</w:t></w:r></w:p>'
    );
    fs.writeFileSync(templatePath, fixtureZip.generate({ type: 'nodebuffer' }));

    outputPath = path.join(os.tmpdir(), `wt-with-template-${Date.now()}.docx`);
    try {
      const exporter = new WordTemplateExporter(templatePath, 3, null);
      expect(exporter.hasTemplateFile()).toBe(true);

      await exporter.convert('Body content.', outputPath);

      const zip = new PizZip(fs.readFileSync(outputPath));
      const documentXml = zip.file('word/document.xml').asText();
      // Content from the "template" (cover) and the new export both present.
      expect(documentXml).toContain('COVER');
      expect(documentXml).toContain('Body content.');
    } finally {
      fs.unlinkSync(templatePath);
    }
  });
});

describe('WordTemplateExporter — DOCX theme inheritance', () => {
  const DocxTheme = require('../src/main/DocxTheme');

  const TEMPLATE_DOCUMENT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>COVER MARKER</w:t></w:r></w:p>
    <w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr></w:p>
    <w:p><w:r><w:t>TOC MARKER</w:t></w:r></w:p>
    <w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr></w:p>
    <w:p><w:r><w:t>Template body</w:t></w:r></w:p>
  </w:body>
</w:document>`;

  const CUSTOM_THEME_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Custom">
  <a:themeElements>
    <a:clrScheme name="Custom">
      <a:dk1><a:sysClr val="windowText" lastClr="1A1A1A"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="222222"/></a:dk2>
      <a:lt2><a:srgbClr val="ECEFF3"/></a:lt2>
      <a:accent1><a:srgbClr val="1F4E79"/></a:accent1>
      <a:accent2><a:srgbClr val="2E75B6"/></a:accent2>
      <a:accent3><a:srgbClr val="70AD47"/></a:accent3>
      <a:accent4><a:srgbClr val="FFC000"/></a:accent4>
      <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
      <a:accent6><a:srgbClr val="ED7D31"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Custom">
      <a:majorFont><a:latin typeface="Georgia"/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/></a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>`;

  const CUSTOM_STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:rPr><w:color w:val="1F4E79"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:customStyle="1" w:styleId="Code">
    <w:name w:val="Code"/>
    <w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F0F0F0"/></w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/>
      <w:color w:val="222222"/>
      <w:sz w:val="18"/>
    </w:rPr>
  </w:style>
  <w:style w:type="table" w:styleId="TableGrid">
    <w:name w:val="Table Grid"/>
    <w:tblPr>
      <w:tblBorders>
        <w:top w:val="single" w:sz="4" w:space="0" w:color="2E75B6"/>
      </w:tblBorders>
    </w:tblPr>
  </w:style>
</w:styles>`;

  const THEMED_MARKDOWN = `# Heading One

Use \`inline\` code here.

| Name | Value |
|---|---|
| Alpha | 1 |

\`\`\`
const answer = 42;
\`\`\`

┌──────┐
│ Step → Next │
└──────┘`;

  const MINIMAL_CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

  const BASE_TEMPLATE_CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
  <Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
</Types>`;

  const BASE_TEMPLATE_FONT_TABLE_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:font w:name="Calibri"><w:embedRegular r:id="rIdFont1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></w:font>
  <w:font w:name="Georgia"/>
</w:fonts>
`;

  const BASE_TEMPLATE_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
  <Relationship Id="rIdFont1" Type="http://schemas.microsoft.com/office/2011/relationships/font" Target="fonts/Calibri.ttf"/>
  <Relationship Id="rIdFontTable" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/>
</Relationships>
`;

  const BASE_TEMPLATE_SETTINGS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:zoom w:percent="100"/>
</w:settings>
`;

  function writeTemplate(parts) {
    const templatePath = path.join(
      os.tmpdir(),
      `wt-theme-template-${Date.now()}-${Math.random().toString(36).slice(2)}.docx`
    );
    const zip = new PizZip();
    for (const [name, content] of Object.entries(parts)) {
      zip.file(name, content);
    }
    if (!parts['[Content_Types].xml']) {
      zip.file('[Content_Types].xml', MINIMAL_CONTENT_TYPES_XML);
    }
    fs.writeFileSync(templatePath, zip.generate({ type: 'nodebuffer' }));
    return templatePath;
  }

  function writeOutputPath(label) {
    return path.join(
      os.tmpdir(),
      `wt-theme-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}.docx`
    );
  }

  let tempFiles = [];

  afterEach(() => {
    for (const file of tempFiles) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    tempFiles = [];
  });

  function track(file) {
    tempFiles.push(file);
    return file;
  }

  test('inherits theme colours, active monospace fonts, and merges embedded fonts safely', async () => {
    const templatePath = track(
      writeTemplate({
        'word/document.xml': TEMPLATE_DOCUMENT_XML,
        'word/theme/theme1.xml': CUSTOM_THEME_XML,
        'word/styles.xml': CUSTOM_STYLES_XML,
        'word/fontTable.xml': BASE_TEMPLATE_FONT_TABLE_XML,
        'word/_rels/document.xml.rels': BASE_TEMPLATE_RELS_XML,
        'word/settings.xml': BASE_TEMPLATE_SETTINGS_XML,
        '[Content_Types].xml': BASE_TEMPLATE_CONTENT_TYPES_XML,
        'word/fonts/JetBrainsMono-Regular.ttf': 'EXISTING FONT BYTES',
      })
    );
    const outputPath = track(writeOutputPath('themed'));

    const exporter = new WordTemplateExporter(templatePath, 3, {
      size: 'letter',
      orientation: 'portrait',
    });
    await exporter.convert(THEMED_MARKDOWN, outputPath);

    const zip = new PizZip(fs.readFileSync(outputPath));
    const documentXml = zip.file('word/document.xml').asText();

    // Cover/TOC/template structure preserved; content inserted after page 2.
    expect(documentXml).toContain('COVER MARKER');
    expect(documentXml).toContain('TOC MARKER');
    expect(documentXml).toContain('Template body');
    expect(documentXml).toContain('Heading One');
    expect(documentXml).toContain('w:pgSz w:w="12240" w:h="15840" w:orient="portrait"');
    const coverIndex = documentXml.indexOf('COVER MARKER');
    const tocIndex = documentXml.indexOf('TOC MARKER');
    const contentIndex = documentXml.indexOf('Heading One');
    expect(coverIndex).toBeGreaterThan(-1);
    expect(tocIndex).toBeGreaterThan(coverIndex);
    expect(contentIndex).toBeGreaterThan(tocIndex);

    // Headings still use the template paragraph style (no inline overrides).
    const headingParagraph = documentXml.match(
      /<w:p>\s*<w:pPr>\s*<w:pStyle w:val="Heading1"\/>\s*<\/w:pPr>[\s\S]*?<\/w:p>/
    );
    expect(headingParagraph).not.toBeNull();
    expect(headingParagraph[0]).toContain('Heading One');
    expect(headingParagraph[0]).not.toContain('<w:color');
    expect(headingParagraph[0]).not.toContain('<w:rFonts');

    // Table borders use the TableGrid override; header uses accent + contrast text.
    const tblBorders = documentXml.match(/<w:tblBorders>[\s\S]*?<\/w:tblBorders>/)[0];
    expect(tblBorders.match(/w:color="2E75B6"/g)).toHaveLength(6);
    expect(tblBorders).not.toContain('F58220');
    const tcBorders = documentXml.match(/<w:tcBorders>[\s\S]*?<\/w:tcBorders>/g);
    expect(tcBorders.length).toBeGreaterThan(0);
    for (const border of tcBorders) {
      expect(border.match(/w:color="2E75B6"/g)).toHaveLength(4);
    }
    expect(documentXml).toContain('<w:shd w:val="clear" w:color="auto" w:fill="1F4E79"/>');
    expect(documentXml).toContain('<w:shd w:val="clear" w:color="auto" w:fill="FFFFFF"/>');
    expect(documentXml).toContain('<w:rPr><w:b/><w:color w:val="FFFFFF"/>');
    expect(documentXml).not.toContain('F58220');

    // Table geometry unchanged.
    expect(documentXml).toContain('<w:tblStyle w:val="TableGrid"/>');
    expect(documentXml).toContain('<w:tblW w:w="0" w:type="auto"/>');
    expect(documentXml).toContain('<w:tblLayout w:type="fixed"/>');
    expect(documentXml).toContain(
      '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>'
    );
    expect(documentXml).toContain('<w:gridCol w:w="4680"/>');
    expect(documentXml).toContain('<w:tcW w:w="4680" w:type="dxa"/>');
    expect(documentXml).toContain('<w:tcMar><w:top w:w="80" w:type="dxa"/>');
    expect(documentXml).toContain(
      '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>'
    );

    // Code block: template code shading, monospace font, explicit text colour.
    expect(documentXml).toContain('<w:shd w:val="clear" w:color="auto" w:fill="F0F0F0"/>');
    // One code-block paragraph plus three ASCII-art paragraphs share the shading.
    expect(documentXml.match(/w:fill="F0F0F0"/g)).toHaveLength(4);
    expect(documentXml).toContain(
      '<w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono" w:cs="JetBrains Mono"/>'
    );
    expect(documentXml).toContain('<w:color w:val="222222"/>');
    expect(documentXml).toContain(
      '<w:spacing w:before="120" w:after="120" w:line="240" w:lineRule="exact"/>'
    );
    expect(documentXml).toContain('<w:ind w:left="284" w:right="284"/>');
    expect(documentXml).toContain('<w:sz w:val="18"/>');
    expect(documentXml).toContain('<w:wordWrap w:val="0"/>');
    expect(documentXml).not.toContain('F5F5F5');
    expect(documentXml).not.toContain('Consolas');
    // Template proportional fonts (Georgia/Calibri) must never be used for
    // code, inline code or ASCII art.
    expect(documentXml).not.toContain('Georgia');
    expect(documentXml).not.toContain('Calibri');

    // Inline code uses the active monospace font and template colour at size 20.
    const inlineRun = documentXml.match(
      /<w:r><w:rPr><w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono"\/><w:color w:val="222222"\/><w:sz w:val="20"\/><\/w:rPr><w:t xml:space="preserve">inline<\/w:t><\/w:r>/
    );
    expect(inlineRun).not.toBeNull();

    // ASCII art stays monospace, keeps size 16, and arrows use the accent colour.
    const arrowRun = documentXml.match(
      /<w:r>\s*<w:rPr>[\s\S]*?<\/w:rPr>\s*<w:t xml:space="preserve">→<\/w:t>\s*<\/w:r>/
    );
    expect(arrowRun).not.toBeNull();
    expect(arrowRun[0]).toContain(
      'w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono" w:cs="JetBrains Mono"'
    );
    expect(arrowRun[0]).toContain('<w:color w:val="1F4E79"/>');
    expect(arrowRun[0]).toContain('<w:sz w:val="16"/>');
    expect(documentXml).toContain(
      '<w:spacing w:before="120" w:after="0" w:line="240" w:lineRule="exact"/>'
    );

    // Template theme/styles parts are preserved verbatim.
    expect(zip.file('word/theme/theme1.xml').asText()).toBe(CUSTOM_THEME_XML);
    expect(zip.file('word/styles.xml').asText()).toBe(CUSTOM_STYLES_XML);

    // Embedded monospace TTFs use a non-colliding name and leave the
    // template's existing font file untouched.
    expect(zip.file('word/fonts/JetBrainsMono-Regular.ttf').asText()).toBe('EXISTING FONT BYTES');
    expect(zip.file('word/fonts/JetBrainsMono-Regular-2.ttf')).not.toBeNull();
    expect(zip.file('word/fonts/JetBrainsMono-Bold.ttf')).not.toBeNull();

    // fontTable keeps existing entries and appends ours exactly once.
    const fontTableXml = zip.file('word/fontTable.xml').asText();
    expect(fontTableXml).toContain('w:name="Calibri"');
    expect(fontTableXml).toContain('w:name="Georgia"');
    expect(fontTableXml.match(/<w:font w:name="JetBrains Mono">/g)).toHaveLength(1);
    expect(fontTableXml).toContain('<w:embedRegular');
    expect(fontTableXml).toContain('<w:embedBold');

    // Relationships are appended with unique ids and no duplicates.
    const relsXml = zip.file('word/_rels/document.xml.rels').asText();
    expect(relsXml).toContain('Id="rIdStyles"');
    expect(relsXml).toContain('Id="rIdFont1"');
    expect(relsXml).toContain('Target="fonts/Calibri.ttf"');
    expect(relsXml.match(/Target="fontTable\.xml"/g)).toHaveLength(1);
    expect(relsXml.match(/Target="settings\.xml"/g)).toHaveLength(1);
    expect(relsXml).toContain('Target="fonts/JetBrainsMono-Regular-2.ttf"');
    expect(relsXml).toContain('Target="fonts/JetBrainsMono-Bold.ttf"');
    const relIds = [...relsXml.matchAll(/<Relationship[^>]*\bId="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(relIds).size).toBe(relIds.length);
    expect(relsXml.match(/Id="rIdFont1"/g)).toHaveLength(1);
    expect(relsXml).toContain('Id="rIdFont2"');
    expect(relsXml).toContain('Id="rIdFont3"');

    // Existing settings content is preserved while embedTrueTypeFonts is added.
    const settingsXml = zip.file('word/settings.xml').asText();
    expect(settingsXml).toContain('<w:zoom w:percent="100"/>');
    expect(settingsXml).toContain('<w:embedTrueTypeFonts/>');

    // Content types preserve existing overrides and add ours without duplicates.
    const contentTypesXml = zip.file('[Content_Types].xml').asText();
    expect(contentTypesXml.match(/PartName="\/word\/fontTable\.xml"/g)).toHaveLength(1);
    expect(contentTypesXml.match(/PartName="\/word\/settings\.xml"/g)).toHaveLength(1);
    expect(contentTypesXml).toContain('<Default Extension="ttf" ContentType="application/x-font-ttf"/>');
    expect(contentTypesXml).toContain('PartName="/word/fonts/JetBrainsMono-Regular-2.ttf"');
    expect(contentTypesXml).toContain('PartName="/word/fonts/JetBrainsMono-Bold.ttf"');
  });

  test('uses dark header text for a light accent colour', async () => {
    const lightTheme = CUSTOM_THEME_XML.replace(
      '<a:accent1><a:srgbClr val="1F4E79"/></a:accent1>',
      '<a:accent1><a:srgbClr val="FFD966"/></a:accent1>'
    );
    const templatePath = track(
      writeTemplate({
        'word/document.xml': TEMPLATE_DOCUMENT_XML,
        'word/theme/theme1.xml': lightTheme,
      })
    );
    const outputPath = track(writeOutputPath('light-accent'));

    const exporter = new WordTemplateExporter(templatePath, 3, null);
    await exporter.convert('| Name | Value |\n|---|---|\n| Alpha | 1 |', outputPath);

    const zip = new PizZip(fs.readFileSync(outputPath));
    const documentXml = zip.file('word/document.xml').asText();
    expect(documentXml).toContain('<w:shd w:val="clear" w:color="auto" w:fill="FFD966"/>');
    expect(documentXml).toContain('<w:rPr><w:b/><w:color w:val="1A1A1A"/>');
    expect(documentXml).not.toContain('<w:rPr><w:b/><w:color w:val="FFFFFF"/>');
    expect(documentXml).toContain('COVER MARKER');
  });

  test('uses Fira Code and embeds its TTFs when selected in monospace settings', async () => {
    const templatePath = track(
      writeTemplate({
        'word/document.xml': TEMPLATE_DOCUMENT_XML,
        'word/theme/theme1.xml': CUSTOM_THEME_XML,
        'word/styles.xml': CUSTOM_STYLES_XML,
      })
    );
    const outputPath = track(writeOutputPath('fira-code'));
    const exporter = new WordTemplateExporter(templatePath, 3, null, {
      monospaceFont: 'fira-code',
    });
    await exporter.convert(THEMED_MARKDOWN, outputPath);

    const zip = new PizZip(fs.readFileSync(outputPath));
    const documentXml = zip.file('word/document.xml').asText();
    expect(documentXml).toContain(
      '<w:rFonts w:ascii="Fira Code" w:hAnsi="Fira Code" w:cs="Fira Code"/>'
    );
    expect(documentXml).toContain('<w:rFonts w:ascii="Fira Code" w:hAnsi="Fira Code"/>');
    expect(documentXml).not.toContain('JetBrains Mono');
    expect(documentXml).not.toContain('Georgia');
    expect(documentXml).toContain('<w:shd w:val="clear" w:color="auto" w:fill="1F4E79"/>');
    expect(documentXml).toContain('w:color="2E75B6"');
    expect(documentXml).toContain('<w:color w:val="1F4E79"/>');

    expect(zip.file('word/fonts/FiraCode-Regular.ttf')).not.toBeNull();
    expect(zip.file('word/fonts/FiraCode-Bold.ttf')).not.toBeNull();
    const fontTableXml = zip.file('word/fontTable.xml').asText();
    expect(fontTableXml).toContain('<w:font w:name="Fira Code">');
    expect(fontTableXml).toContain('<w:embedRegular');
    expect(fontTableXml).toContain('<w:embedBold');
  });

  test('does not duplicate a monospace family already listed in the template fontTable', async () => {
    const existingFontTable = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:font w:name="Calibri"/>
  <w:font w:name="JetBrains Mono"><w:embedRegular r:id="rIdExisting" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></w:font>
</w:fonts>
`;
    const templatePath = track(
      writeTemplate({
        'word/document.xml': TEMPLATE_DOCUMENT_XML,
        'word/fontTable.xml': existingFontTable,
      })
    );
    const outputPath = track(writeOutputPath('existing-family'));
    const exporter = new WordTemplateExporter(templatePath, 3, null);
    await exporter.convert(THEMED_MARKDOWN, outputPath);

    const zip = new PizZip(fs.readFileSync(outputPath));
    const fontTableXml = zip.file('word/fontTable.xml').asText();
    expect(fontTableXml).toBe(existingFontTable);
    expect(fontTableXml.match(/w:name="JetBrains Mono"/g)).toHaveLength(1);
    expect(Object.keys(zip.files).some((name) => name.startsWith('word/fonts/'))).toBe(false);
    expect(zip.file('word/document.xml').asText()).toContain('JetBrains Mono');
  });

  test('falls back to a system monospace font and skips embedding when TTFs are unavailable', async () => {
    const getPathSpy = jest
      .spyOn(MonospaceFontConfig, 'getMonoFontTtfPath')
      .mockReturnValue(null);
    try {
      const templatePath = track(
        writeTemplate({
          'word/document.xml': TEMPLATE_DOCUMENT_XML,
          'word/theme/theme1.xml': CUSTOM_THEME_XML,
          'word/styles.xml': CUSTOM_STYLES_XML,
        })
      );
      const outputPath = track(writeOutputPath('no-ttf'));
      const exporter = new WordTemplateExporter(templatePath, 3, null);
      await exporter.convert(THEMED_MARKDOWN, outputPath);

      const fallbackFont = DocxTheme.getSystemMonospaceFallback(process.platform);
      expect(exporter.activeTheme.codeFont).toBe(fallbackFont);
      expect(exporter.activeTheme.asciiFont).toBe(fallbackFont);
      expect(exporter.activeTheme.inlineCodeFont).toBe(fallbackFont);
      expect(exporter.activeTheme.accentColor).toBe('1F4E79');

      const zip = new PizZip(fs.readFileSync(outputPath));
      const documentXml = zip.file('word/document.xml').asText();
      expect(documentXml).toContain(
        `<w:rFonts w:ascii="${fallbackFont}" w:hAnsi="${fallbackFont}" w:cs="${fallbackFont}"/>`
      );
      expect(documentXml).toContain(
        `<w:rFonts w:ascii="${fallbackFont}" w:hAnsi="${fallbackFont}"/><w:color w:val="222222"/><w:sz w:val="20"/>`
      );
      expect(documentXml).not.toContain('Georgia');
      expect(documentXml).toContain('<w:shd w:val="clear" w:color="auto" w:fill="1F4E79"/>');
      expect(documentXml).toContain('w:color="2E75B6"');
      expect(documentXml).toContain('<w:color w:val="1F4E79"/>');
      expect(Object.keys(zip.files).some((name) => name.startsWith('word/fonts/'))).toBe(false);
    } finally {
      getPathSpy.mockRestore();
    }
  });

  test('embedding failure is non-fatal and the export still succeeds', async () => {
    const embedSpy = jest
      .spyOn(DocxFontEmbedder, 'embedMergeSafe')
      .mockRejectedValue(new Error('embed boom'));
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const templatePath = track(
        writeTemplate({
          'word/document.xml': TEMPLATE_DOCUMENT_XML,
          'word/theme/theme1.xml': CUSTOM_THEME_XML,
          'word/styles.xml': CUSTOM_STYLES_XML,
        })
      );
      const outputPath = track(writeOutputPath('embed-failure'));
      const exporter = new WordTemplateExporter(templatePath, 3, null);
      await expect(exporter.convert(THEMED_MARKDOWN, outputPath)).resolves.toBe(outputPath);

      expect(fs.existsSync(outputPath)).toBe(true);
      const zip = new PizZip(fs.readFileSync(outputPath));
      const documentXml = zip.file('word/document.xml').asText();
      expect(documentXml).toContain('COVER MARKER');
      expect(documentXml).toContain(
        '<w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono" w:cs="JetBrains Mono"/>'
      );
      expect(Object.keys(zip.files).some((name) => name.startsWith('word/fonts/'))).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Monospace font embedding failed'),
        'embed boom'
      );
    } finally {
      embedSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  test('regression: template with no theme/styles yields the exact hardcoded defaults', async () => {
    const templatePath = track(
      writeTemplate({ 'word/document.xml': TEMPLATE_DOCUMENT_XML })
    );
    const outputPath = track(writeOutputPath('no-theme'));

    const exporter = new WordTemplateExporter(templatePath, 3, null);
    await exporter.convert(THEMED_MARKDOWN, outputPath);

    expect(exporter.activeTheme).toEqual(DocxTheme.DEFAULT_THEME);

    const zip = new PizZip(fs.readFileSync(outputPath));
    const documentXml = zip.file('word/document.xml').asText();

    expect(documentXml).toContain('COVER MARKER');
    // Table defaults.
    const tblBorders = documentXml.match(/<w:tblBorders>[\s\S]*?<\/w:tblBorders>/)[0];
    expect(tblBorders.match(/w:color="F58220"/g)).toHaveLength(6);
    expect(documentXml).toContain('<w:shd w:val="clear" w:color="auto" w:fill="F58220"/>');
    expect(documentXml).toContain('<w:shd w:val="clear" w:color="auto" w:fill="FFFFFF"/>');
    expect(documentXml).toContain('<w:rPr><w:b/><w:color w:val="FFFFFF"/>');
    // Code and ASCII use the active monospace family with default shading.
    expect(documentXml).toContain('<w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"/>');
    expect(documentXml).toContain(
      '<w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono" w:cs="JetBrains Mono"/>'
    );
    expect(documentXml).toContain(
      '<w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono"/><w:sz w:val="20"/>'
    );
    expect(documentXml).toContain('<w:color w:val="FF0000"/>');
    // No themed colours or proportional template fonts leak in.
    expect(documentXml).not.toContain('Consolas');
    expect(documentXml).not.toContain('Georgia');
    expect(documentXml).not.toContain('1F4E79');
    expect(documentXml).not.toContain('2E75B6');
    expect(documentXml).not.toContain('F0F0F0');
  });

  test('regression: no-template fallback output keeps hardcoded defaults', async () => {
    const outputPath = track(writeOutputPath('fallback-defaults'));
    const exporter = new WordTemplateExporter('/definitely/not/a/real/path/template.docx', 3, null);
    await exporter.convert(THEMED_MARKDOWN, outputPath);

    expect(exporter.activeTheme).toEqual(DocxTheme.DEFAULT_THEME);

    const zip = new PizZip(fs.readFileSync(outputPath));
    const documentXml = zip.file('word/document.xml').asText();
    const stylesXml = zip.file('word/styles.xml').asText();

    expect(documentXml).toContain(
      '<w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono" w:cs="JetBrains Mono"/>'
    );
    expect(documentXml).toContain('<w:color w:val="FF0000"/>');
    expect(documentXml).toContain('<w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"/>');
    expect(documentXml).toContain(
      '<w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono"/><w:sz w:val="20"/>'
    );
    expect(documentXml).not.toContain('Consolas');
    expect(stylesXml).toContain('w:ascii="Calibri"');
    expect(stylesXml).not.toContain('Georgia');
    expect(zip.file('word/fonts/JetBrainsMono-Regular.ttf')).not.toBeNull();
    expect(zip.file('word/fontTable.xml')).not.toBeNull();
  });

  test('inspectTemplateTheme returns a serialisable summary for themed templates only', () => {
    const themedPath = track(
      writeTemplate({
        'word/document.xml': TEMPLATE_DOCUMENT_XML,
        'word/theme/theme1.xml': CUSTOM_THEME_XML,
        'word/styles.xml': CUSTOM_STYLES_XML,
      })
    );
    const summary = WordTemplateExporter.inspectTemplateTheme(themedPath);
    expect(summary).toMatchObject({
      source: 'template',
      accentColor: '1F4E79',
      tableBorderColor: '2E75B6',
      headerTextColor: 'FFFFFF',
      codeShading: 'F0F0F0',
      codeTextColor: '222222',
      codeFont: 'JetBrains Mono',
      asciiFont: 'JetBrains Mono',
      arrowColor: '1F4E79',
      colors: { accent1: '1F4E79', lt1: 'FFFFFF', lt2: 'ECEFF3', dk1: '1A1A1A' },
      fonts: { major: 'Georgia', minor: 'Calibri' },
    });
    expect(JSON.parse(JSON.stringify(summary))).toEqual(summary);

    const firaSummary = WordTemplateExporter.inspectTemplateTheme(themedPath, {
      monospaceFont: 'fira-code',
    });
    expect(firaSummary.codeFont).toBe('Fira Code');
    expect(firaSummary.asciiFont).toBe('Fira Code');
    expect(firaSummary.inlineCodeFont).toBe('Fira Code');
    expect(firaSummary.accentColor).toBe('1F4E79');

    const plainPath = track(writeTemplate({ 'word/document.xml': TEMPLATE_DOCUMENT_XML }));
    expect(WordTemplateExporter.inspectTemplateTheme(plainPath)).toBeNull();
    expect(WordTemplateExporter.inspectTemplateTheme('/no/such/template.docx')).toBeNull();

    const invalidPath = path.join(os.tmpdir(), `wt-invalid-${Date.now()}.docx`);
    track(invalidPath);
    fs.writeFileSync(invalidPath, 'not a zip archive');
    expect(WordTemplateExporter.inspectTemplateTheme(invalidPath)).toBeNull();
  });
});

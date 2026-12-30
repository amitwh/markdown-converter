const fs = require('fs');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');
const DocxFontEmbedder = require('../src/main/DocxFontEmbedder');

describe('DocxFontEmbedder.embed', () => {
  const dir = path.join(
    os.tmpdir(),
    `docx-font-embedder-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  const docxPath = path.join(dir, 'in.docx');
  const fontPath = path.join(dir, 'fake.ttf');

  beforeAll(async () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fontPath, 'fake-ttf-data');
    const zip = new JSZip();
    zip.file(
      '[Content_Types].xml',
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>'
    );
    zip.file(
      '_rels/.rels',
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'
    );
    zip.file(
      'word/document.xml',
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/main"><w:body/></w:document>'
    );
    zip.file(
      'word/styles.xml',
      '<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/main"><w:style w:type="character" w:styleId="SourceCode"><w:name w:val="Source Code"/></w:style></w:styles>'
    );
    fs.writeFileSync(docxPath, await zip.generateAsync({ type: 'nodebuffer' }));
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('embeds TTF and patches fontTable.xml + styles.xml', async () => {
    const out = await DocxFontEmbedder.embed(docxPath, [
      { path: fontPath, family: 'JetBrains Mono', weight: 400 },
    ]);
    const zip = await JSZip.loadAsync(fs.readFileSync(out));
    expect(Object.keys(zip.files).some((f) => f.startsWith('word/fonts/'))).toBe(true);
    const fontTable = zip.file('word/fontTable.xml')
      ? await zip.file('word/fontTable.xml').async('string')
      : '';
    expect(fontTable).toContain('JetBrains Mono');
    expect(fontTable).toMatch(/<w:embedRegular/);
    const styles = await zip.file('word/styles.xml').async('string');
    expect(styles).toMatch(/<w:rFonts[^>]*w:ascii="JetBrains Mono"/);
  });

  test('is idempotent: running twice does not double-embed', async () => {
    const once = await DocxFontEmbedder.embed(docxPath, [
      { path: fontPath, family: 'JetBrains Mono', weight: 400 },
    ]);
    const twice = await DocxFontEmbedder.embed(once, [
      { path: fontPath, family: 'JetBrains Mono', weight: 400 },
    ]);
    const zip = await JSZip.loadAsync(fs.readFileSync(twice));
    const fontEntries = Object.keys(zip.files).filter((f) => /^word\/fonts\/[^/]+\.ttf$/.test(f));
    expect(fontEntries.length).toBe(1);
  });
});

describe('DocxFontEmbedder.embedMergeSafe', () => {
  const dir = path.join(
    os.tmpdir(),
    `docx-font-embedder-merge-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  const docxPath = path.join(dir, 'template.docx');
  const fontPath = path.join(dir, 'JetBrainsMono-Regular.ttf');
  const boldPath = path.join(dir, 'JetBrainsMono-Bold.ttf');
  let templateBuffer;

  const documentXml =
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/main"><w:body><w:p><w:r><w:t>COVER</w:t></w:r></w:p></w:body></w:document>';
  const stylesXml =
    '<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/main"><w:style w:type="character" w:styleId="SourceCode"><w:name w:val="Source Code"/></w:style></w:styles>';
  const existingFontTable =
    '<?xml version="1.0"?><w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/main"><w:font w:name="Calibri"/><w:font w:name="Georgia"/></w:fonts>';
  const contentTypes =
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/></Types>';
  const rels =
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdFontTable" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/><Relationship Id="rIdFont1" Type="http://schemas.microsoft.com/office/2011/relationships/font" Target="fonts/Calibri.ttf"/></Relationships>';

  beforeAll(async () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fontPath, 'fake-regular-ttf');
    fs.writeFileSync(boldPath, 'fake-bold-ttf');
    const zip = new JSZip();
    zip.file('[Content_Types].xml', contentTypes);
    zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>');
    zip.file('word/document.xml', documentXml);
    zip.file('word/styles.xml', stylesXml);
    zip.file('word/fontTable.xml', existingFontTable);
    zip.file('word/_rels/document.xml.rels', rels);
    zip.file('word/fonts/JetBrainsMono-Regular.ttf', 'existing-font-bytes');
    templateBuffer = await zip.generateAsync({ type: 'nodebuffer' });
  });

  beforeEach(() => fs.writeFileSync(docxPath, templateBuffer));

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('preserves existing fontTable, relationships, styles and settings while embedding', async () => {
    const out = await DocxFontEmbedder.embedMergeSafe(docxPath, [
      { path: fontPath, family: 'JetBrains Mono', weight: 400 },
      { path: boldPath, family: 'JetBrains Mono', weight: 700 },
    ]);
    const zip = await JSZip.loadAsync(fs.readFileSync(out));

    const fontTable = await zip.file('word/fontTable.xml').async('string');
    expect(fontTable).toContain('w:name="Calibri"');
    expect(fontTable).toContain('w:name="Georgia"');
    expect(fontTable.match(/<w:font w:name="JetBrains Mono">/g)).toHaveLength(1);
    expect(fontTable).toContain('<w:embedRegular');
    expect(fontTable).toContain('<w:embedBold');

    expect(await zip.file('word/styles.xml').async('string')).toBe(stylesXml);
    expect(await zip.file('word/document.xml').async('string')).toBe(documentXml);
    expect(await zip.file('word/fonts/JetBrainsMono-Regular.ttf').async('string')).toBe(
      'existing-font-bytes'
    );
    expect(zip.file('word/fonts/JetBrainsMono-Regular-2.ttf')).not.toBeNull();
    expect(zip.file('word/fonts/JetBrainsMono-Bold.ttf')).not.toBeNull();

    const relsXml = await zip.file('word/_rels/document.xml.rels').async('string');
    expect(relsXml).toContain('Id="rIdStyles"');
    expect(relsXml).toContain('Id="rIdFont1"');
    expect(relsXml.match(/Target="fontTable\.xml"/g)).toHaveLength(1);
    expect(relsXml.match(/Target="settings\.xml"/g)).toHaveLength(1);
    expect(relsXml).toContain('Target="fonts/JetBrainsMono-Regular-2.ttf"');
    expect(relsXml).toContain('Target="fonts/JetBrainsMono-Bold.ttf"');
    const ids = [...relsXml.matchAll(/<Relationship[^>]*\bId="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);

    const settingsXml = await zip.file('word/settings.xml').async('string');
    expect(settingsXml).toContain('<w:embedTrueTypeFonts/>');
    const ctXml = await zip.file('[Content_Types].xml').async('string');
    expect(ctXml.match(/PartName="\/word\/fontTable\.xml"/g)).toHaveLength(1);
    expect(ctXml.match(/PartName="\/word\/settings\.xml"/g)).toHaveLength(1);
    expect(ctXml).toContain('Extension="ttf"');
    expect(ctXml).toContain('PartName="/word/fonts/JetBrainsMono-Regular-2.ttf"');
    expect(ctXml).toContain('PartName="/word/fonts/JetBrainsMono-Bold.ttf"');
  });

  test('is idempotent for an already-listed monospace family', async () => {
    const once = await DocxFontEmbedder.embedMergeSafe(docxPath, [
      { path: fontPath, family: 'JetBrains Mono', weight: 400 },
    ]);
    const onceZip = await JSZip.loadAsync(fs.readFileSync(once));
    const firstFontTable = await onceZip.file('word/fontTable.xml').async('string');
    const firstRels = await onceZip.file('word/_rels/document.xml.rels').async('string');

    const twice = await DocxFontEmbedder.embedMergeSafe(once, [
      { path: fontPath, family: 'JetBrains Mono', weight: 400 },
    ]);
    const twiceZip = await JSZip.loadAsync(fs.readFileSync(twice));
    expect(await twiceZip.file('word/fontTable.xml').async('string')).toBe(firstFontTable);
    expect(await twiceZip.file('word/_rels/document.xml.rels').async('string')).toBe(firstRels);
    expect(firstFontTable.match(/<w:font w:name="JetBrains Mono">/g)).toHaveLength(1);
    const newFontFiles = Object.keys(twiceZip.files).filter((name) =>
      /^word\/fonts\/JetBrainsMono-(Regular-2|Bold)\.ttf$/.test(name)
    );
    // First pass included only the regular font; second pass adds none.
    expect(newFontFiles).toEqual(['word/fonts/JetBrainsMono-Regular-2.ttf']);
  });
});

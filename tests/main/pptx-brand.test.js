/**
 * @jest-environment node
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const JSZip = require('jszip');

const {
  BRAND,
  formatIstDate,
  applyBrandToPptx,
  buildTopBarShapeXml,
  buildLeftRuleShapeXml,
  buildFooterShapeXml,
} = require('../../src/main/PptxBrand');

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

const FIXED_DATE = new Date('2026-12-31T19:00:00Z');

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="xml" ContentType="application/xml"/></Types>';

const SLIDE_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>';

function presentationXml({
  sldSz = '<p:sldSz cx="9144000" cy="6858000" type="screen4x3"/>',
  notes = '<p:notesSz cx="6858000" cy="9144000"/>',
} = {}) {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<p:presentation ${NS}>` +
    '<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>' +
    `${sldSz}${notes}</p:presentation>`
  );
}

function themeXml({ major = 'Calibri Light', minor = 'Calibri' } = {}) {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme">' +
    '<a:themeElements>' +
    '<a:clrScheme name="Office">' +
    '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>' +
    '<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>' +
    '<a:dk2><a:srgbClr val="44546A"/></a:dk2>' +
    '<a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>' +
    '<a:accent1><a:srgbClr val="4472C4"/></a:accent1>' +
    '<a:accent2><a:srgbClr val="ED7D31"/></a:accent2>' +
    '<a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>' +
    '<a:accent4><a:srgbClr val="FFC000"/></a:accent4>' +
    '<a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>' +
    '<a:accent6><a:srgbClr val="70AD47"/></a:accent6>' +
    '<a:hlink><a:srgbClr val="0563C1"/></a:hlink>' +
    '<a:folHlink><a:srgbClr val="954F72"/></a:folHlink>' +
    '</a:clrScheme>' +
    '<a:fontScheme name="Office">' +
    `<a:majorFont><a:latin typeface="${major}" panose="020F0302020204030204"/>` +
    '<a:ea typeface=""/><a:cs typeface=""/></a:majorFont>' +
    `<a:minorFont><a:latin typeface="${minor}" panose="020F0502020204030204"/>` +
    '<a:ea typeface=""/><a:cs typeface=""/></a:minorFont>' +
    '</a:fontScheme>' +
    '<a:fmtScheme name="Office"><a:fillStyleLst/><a:lnStyleLst/>' +
    '<a:effectStyleLst/><a:bgFillStyleLst/></a:fmtScheme>' +
    '</a:themeElements><a:objectDefaults/></a:theme>'
  );
}

const GROUP_SHAPE =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>' +
  '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const TITLE_SLIDE =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  `<p:sld ${NS}><p:cSld><p:spTree>${GROUP_SHAPE}` +
  '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/>' +
  '<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>' +
  '<p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr/>' +
  '<p:txBody><a:bodyPr/><a:lstStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr>' +
  '</a:lstStyle><a:p><a:r><a:rPr lang="en-US" sz="3000">' +
  '<a:solidFill><a:srgbClr val="000000"/></a:solidFill>' +
  '<a:latin typeface="Calibri"/></a:rPr><a:t>Deck Title</a:t></a:r>' +
  '<a:endParaRPr lang="en-US" sz="3000" dirty="0"/></a:p></p:txBody></p:sp>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Subtitle 1"/>' +
  '<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>' +
  '<p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>' +
  '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Subtitle</a:t></a:r></a:p>' +
  '</p:txBody></p:sp>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="4" name="Existing Note"/><p:cNvSpPr/><p:nvPr/>' +
  '</p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r>' +
  '<a:rPr lang="en-US" sz="1200"/><a:t>Keep me</a:t></a:r></a:p></p:txBody></p:sp>' +
  '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';

const CONTENT_SLIDE =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  `<p:sld ${NS}><p:cSld><p:spTree>${GROUP_SHAPE}` +
  '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/>' +
  '<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>' +
  '<p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>' +
  '<p:spPr><a:xfrm><a:off x="914400" y="457200"/>' +
  '<a:ext cx="10000000" cy="800000"/></a:xfrm></p:spPr>' +
  '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r>' +
  '<a:rPr lang="en-US" sz="2800"/><a:t>Slide Title</a:t></a:r></a:p>' +
  '</p:txBody></p:sp>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content 1"/><p:cNvSpPr/>' +
  '<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>' +
  '<p:spPr><a:xfrm><a:off x="914400" y="1371600"/>' +
  '<a:ext cx="10000000" cy="4000000"/></a:xfrm></p:spPr>' +
  '<p:txBody><a:bodyPr/><a:lstStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr>' +
  '</a:lstStyle><a:p><a:pPr lvl="0"/><a:r>' +
  '<a:rPr lang="en-US" sz="1800" b="1" i="1">' +
  '<a:solidFill><a:srgbClr val="000000"/></a:solidFill>' +
  '<a:latin typeface="Calibri"/></a:rPr><a:t>Bullet one</a:t></a:r></a:p>' +
  '<a:p><a:pPr lvl="0"/><a:r><a:t>Bullet two</a:t></a:r></a:p></p:txBody></p:sp>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="4" name="Code Box"/>' +
  '<p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr/>' +
  '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r>' +
  '<a:rPr sz="1400"><a:latin typeface="Consolas"/></a:rPr>' +
  '<a:t>const x = 1;</a:t></a:r></a:p></p:txBody></p:sp>' +
  '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Table 1"/>' +
  '<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>' +
  '<p:xfrm><a:off x="914400" y="3000000"/><a:ext cx="6000000" cy="800000"/></p:xfrm>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">' +
  '<a:tbl><a:tr h="370840"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r>' +
  '<a:rPr lang="en-US" sz="1200"/><a:t>Cell text</a:t></a:r></a:p></a:txBody>' +
  '<a:tcPr/></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>' +
  '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';

function fullParts(overrides = {}) {
  return {
    '[Content_Types].xml': CONTENT_TYPES,
    'ppt/presentation.xml': presentationXml(),
    'ppt/theme/theme1.xml': themeXml(),
    'ppt/theme/theme2.xml': themeXml({ major: 'Cambria', minor: 'Georgia' }),
    'ppt/slides/slide1.xml': TITLE_SLIDE,
    'ppt/slides/slide2.xml': CONTENT_SLIDE,
    'ppt/slides/_rels/slide1.xml.rels': SLIDE_RELS,
    ...overrides,
  };
}

const tempDirs = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

async function buildPptx(parts) {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(parts)) {
    zip.file(name, content);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function writeFixture(parts) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pptx-brand-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'deck.pptx');
  await fs.promises.writeFile(file, await buildPptx(parts));
  return file;
}

async function readParts(filePath) {
  const buffer = await fs.promises.readFile(filePath);
  const zip = await JSZip.loadAsync(buffer);
  const parts = {};
  for (const [name, entry] of Object.entries(zip.files)) {
    if (!entry.dir) parts[name] = await entry.async('string');
  }
  return parts;
}

function getShapes(xml) {
  return xml.match(/<p:sp\b[\s\S]*?<\/p:sp>/g) || [];
}

function getShapeByName(xml, name) {
  return getShapes(xml).find((sp) => sp.includes(`name="${name}"`)) || null;
}

function getPlaceholderShape(xml, phType) {
  const re = new RegExp(`<p:ph\\b[^>]*\\btype="${phType}"`);
  return getShapes(xml).find((sp) => re.test(sp)) || null;
}

function getShapeIds(xml) {
  return [...xml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g)].map((match) => Number(match[1]));
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

describe('BRAND tokens', () => {
  test('exposes the ConcreteInfo palette', () => {
    expect(BRAND).toEqual({
      primary: 'E5461F',
      dark: 'C93A18',
      light: 'FF6B47',
      gray900: '1C1917',
      gray800: '292524',
      gray600: '57534E',
      gray500: '78716C',
      gray50: 'FAFBFC',
      info: '0E9FD8',
      success: '1A7A56',
      warning: 'EAB308',
    });
  });
});

describe('formatIstDate', () => {
  test('rolls over to the next day at the IST midnight boundary', () => {
    expect(formatIstDate(new Date('2026-12-31T19:00:00Z'))).toBe('01/01/2027');
    expect(formatIstDate(new Date('2026-12-31T18:29:59Z'))).toBe('31/12/2026');
  });

  test('formats a daytime instant in DD/MM/YYYY', () => {
    expect(formatIstDate(new Date('2026-06-15T06:30:00Z'))).toBe('15/06/2026');
  });

  test('defaults to today', () => {
    expect(formatIstDate()).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
  });
});

describe('XML shape builders', () => {
  test('buildTopBarShapeXml emits the brand top bar', () => {
    const xml = buildTopBarShapeXml(9);
    expect(xml).toContain('<p:cNvPr id="9" name="CI Brand Top Bar"/>');
    expect(xml).toContain('<a:off x="0" y="0"/>');
    expect(xml).toContain('<a:ext cx="12192000" cy="146050"/>');
    expect(xml).toContain('<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>');
    expect(xml).toContain('<a:solidFill><a:srgbClr val="E5461F"/></a:solidFill>');
    expect(xml).toContain('<a:ln><a:noFill/></a:ln>');
  });

  test('buildLeftRuleShapeXml emits the content left rule at the given offset', () => {
    const xml = buildLeftRuleShapeXml(5, 685800, 457200);
    expect(xml).toContain('<p:cNvPr id="5" name="CI Brand Rule"/>');
    expect(xml).toContain('<a:off x="685800" y="457200"/>');
    expect(xml).toContain('<a:ext cx="54864" cy="914400"/>');
    expect(xml).toContain('<a:solidFill><a:srgbClr val="E5461F"/></a:solidFill>');
    expect(xml).toContain('<a:ln><a:noFill/></a:ln>');
  });

  test('buildFooterShapeXml escapes text and uses footer geometry and typography', () => {
    const xml = buildFooterShapeXml(4, `A & B <C> "D" 'E'`);
    expect(xml).toContain('<p:cNvPr id="4" name="CI Brand Footer"/>');
    expect(xml).toContain('<a:off x="457200" y="6461760"/>');
    expect(xml).toContain('<a:ext cx="11247120" cy="274320"/>');
    expect(xml).toContain('<a:pPr algn="l"/>');
    expect(xml).toContain('A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos;');
    expect(xml).toContain('sz="900"');
    expect(xml).toContain('<a:srgbClr val="78716C"/>');
    expect(xml).toContain('<a:latin typeface="Inter"/>');
    expect(xml).toContain('<a:noFill/>');
  });
});

describe('applyBrandToPptx — presentation and themes', () => {
  test('sets 16:9 slide size, patches notes size and brand themes, preserving other parts', async () => {
    const file = await writeFixture(fullParts());
    const result = await applyBrandToPptx(file, { title: 'Deck', date: FIXED_DATE });
    expect(result).toBe(true);

    const parts = await readParts(file);
    const presentation = parts['ppt/presentation.xml'];
    expect(presentation).toContain('<p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>');
    expect(presentation).not.toContain('screen4x3');
    expect(presentation).toContain('<p:notesSz cx="6858000" cy="6858000"/>');

    const theme = parts['ppt/theme/theme1.xml'];
    expect(theme).toContain('<a:dk1><a:sysClr val="windowText" lastClr="1C1917"/></a:dk1>');
    expect(theme).toContain('<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>');
    expect(theme).toContain('<a:dk2><a:srgbClr val="1C1917"/></a:dk2>');
    expect(theme).toContain('<a:lt2><a:srgbClr val="FAFBFC"/></a:lt2>');
    expect(theme).toContain('<a:accent1><a:srgbClr val="E5461F"/></a:accent1>');
    expect(theme).toContain('<a:accent2><a:srgbClr val="0E9FD8"/></a:accent2>');
    expect(theme).toContain('<a:accent3><a:srgbClr val="1A7A56"/></a:accent3>');
    expect(theme).toContain('<a:accent4><a:srgbClr val="EAB308"/></a:accent4>');
    expect(theme).toContain('<a:accent5><a:srgbClr val="78716C"/></a:accent5>');
    expect(theme).toContain('<a:accent6><a:srgbClr val="C93A18"/></a:accent6>');
    expect(theme).toContain('<a:hlink><a:srgbClr val="0E9FD8"/></a:hlink>');
    expect(theme).toContain('<a:folHlink><a:srgbClr val="57534E"/></a:folHlink>');
    expect(theme).toContain('<a:latin typeface="Inter" panose="020F0302020204030204"/>');
    expect(theme).toContain('<a:latin typeface="Inter" panose="020F0502020204030204"/>');
    expect(theme).toContain('<a:ea typeface=""/>');
    expect(theme).toContain('<a:fmtScheme name="Office">');
    expect(theme).toContain('<a:objectDefaults/>');

    const theme2 = parts['ppt/theme/theme2.xml'];
    expect(theme2).toContain('<a:accent1><a:srgbClr val="E5461F"/></a:accent1>');
    expect(theme2).toContain('<a:latin typeface="Inter"');

    expect(parts['[Content_Types].xml']).toBe(CONTENT_TYPES);
    expect(parts['ppt/slides/_rels/slide1.xml.rels']).toBe(SLIDE_RELS);
  });

  test('handles missing theme and notes definitions', async () => {
    const file = await writeFixture({
      'ppt/presentation.xml': presentationXml({ notes: '' }),
      'ppt/slides/slide1.xml': CONTENT_SLIDE,
    });
    expect(await applyBrandToPptx(file, { date: FIXED_DATE })).toBe(true);

    const parts = await readParts(file);
    expect(parts['ppt/presentation.xml']).toContain(
      '<p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>'
    );
    expect(parts['ppt/presentation.xml']).not.toContain('<p:notesSz');
    expect(parts['ppt/slides/slide1.xml']).toContain('name="CI Brand Rule"');
    expect(parts['ppt/slides/slide1.xml']).toContain('name="CI Brand Footer"');
  });

  test('leaves notesSz unchanged when cy is absent', async () => {
    const file = await writeFixture({
      'ppt/presentation.xml': presentationXml({ notes: '<p:notesSz cx="6858000"/>' }),
      'ppt/slides/slide1.xml': CONTENT_SLIDE,
    });
    expect(await applyBrandToPptx(file, { date: FIXED_DATE })).toBe(true);
    expect((await readParts(file))['ppt/presentation.xml']).toContain('<p:notesSz cx="6858000"/>');
  });
});

describe('applyBrandToPptx — title slide', () => {
  test('adds white background, top bar, title/subtitle typography and footer', async () => {
    const file = await writeFixture(fullParts());
    await applyBrandToPptx(file, {
      title: 'R&D <Beta> "Deck"',
      date: FIXED_DATE,
    });
    const slide = (await readParts(file))['ppt/slides/slide1.xml'];

    expect(countOccurrences(slide, '<p:bg>')).toBe(1);
    expect(slide).toContain(
      '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>' +
        '<a:effectLst/></p:bgPr></p:bg>'
    );
    expect(slide).toMatch(/<p:cSld><p:bg>/);

    const topBar = getShapeByName(slide, 'CI Brand Top Bar');
    expect(topBar).not.toBeNull();
    expect(topBar).toContain('<p:cNvPr id="5" name="CI Brand Top Bar"/>');
    expect(topBar).toContain('<a:off x="0" y="0"/>');
    expect(topBar).toContain('<a:ext cx="12192000" cy="146050"/>');
    expect(topBar).toContain('<a:solidFill><a:srgbClr val="E5461F"/></a:solidFill>');
    expect(topBar).toContain('<a:ln><a:noFill/></a:ln>');
    expect(getShapeByName(slide, 'CI Brand Rule')).toBeNull();

    const titleShape = getPlaceholderShape(slide, 'ctrTitle');
    expect(titleShape).not.toBeNull();
    expect(titleShape).toContain('<a:t>Deck Title</a:t>');
    expect(titleShape).toMatch(/<a:rPr\b[^>]*\bsz="4400"[^>]*\bb="1"/);
    expect(titleShape).toContain('<a:solidFill><a:srgbClr val="1C1917"/></a:solidFill>');
    expect(titleShape).toContain('<a:latin typeface="Inter"/>');
    expect(titleShape).not.toContain('Calibri');
    expect(titleShape).toMatch(/<a:endParaRPr\b[^>]*\bsz="4400"/);
    expect(titleShape).toMatch(/<a:defRPr\b[^>]*\bsz="4400"/);

    const subtitleShape = getPlaceholderShape(slide, 'subTitle');
    expect(subtitleShape).not.toBeNull();
    expect(subtitleShape).toContain('<a:t>Subtitle</a:t>');
    expect(subtitleShape).toContain('<a:rPr lang="en-IN" sz="2000" b="0">');
    expect(subtitleShape).toContain('<a:solidFill><a:srgbClr val="C93A18"/></a:solidFill>');
    expect(subtitleShape).toContain('<a:latin typeface="Inter"/>');

    const note = getShapeByName(slide, 'Existing Note');
    expect(note).toContain('<a:t>Keep me</a:t>');
    expect(note).toContain('<a:rPr lang="en-US" sz="1200"/>');
    expect(note).not.toContain('Inter');

    const footer = getShapeByName(slide, 'CI Brand Footer');
    expect(footer).not.toBeNull();
    expect(footer).toContain('<p:cNvPr id="6" name="CI Brand Footer"/>');
    expect(footer).toContain('<a:off x="457200" y="6461760"/>');
    expect(footer).toContain('<a:ext cx="11247120" cy="274320"/>');
    expect(footer).toContain(
      'ConcreteInfo · R&amp;D &lt;Beta&gt; &quot;Deck&quot; · 01/01/2027 (IST)'
    );
    expect(footer).toContain('sz="900"');
    expect(footer).toContain('<a:srgbClr val="78716C"/>');
    expect(footer).toContain('<a:latin typeface="Inter"/>');
    expect(footer).toContain('<a:noFill/>');
  });

  test('detects a title slide by title + subTitle placeholders', async () => {
    const slideXml = TITLE_SLIDE.replace('type="ctrTitle"', 'type="title"');
    const file = await writeFixture({
      'ppt/presentation.xml': presentationXml(),
      'ppt/slides/slide1.xml': slideXml,
    });
    await applyBrandToPptx(file, { title: 'Deck', date: FIXED_DATE });
    const out = (await readParts(file))['ppt/slides/slide1.xml'];

    expect(out).toContain('<p:bg>');
    expect(getShapeByName(out, 'CI Brand Top Bar')).not.toBeNull();
    expect(getShapeByName(out, 'CI Brand Rule')).toBeNull();
    expect(getPlaceholderShape(out, 'title')).toMatch(/<a:rPr\b[^>]*\bsz="4400"/);
    expect(getPlaceholderShape(out, 'subTitle')).toMatch(/<a:rPr\b[^>]*\bsz="2000"/);
  });
});

describe('applyBrandToPptx — content slide', () => {
  test('adds the left rule, patches title/body typography, leaves code and tables alone', async () => {
    const file = await writeFixture(fullParts());
    await applyBrandToPptx(file, { title: 'Deck', date: FIXED_DATE });
    const slide = (await readParts(file))['ppt/slides/slide2.xml'];

    expect(slide).not.toContain('<p:bg>');
    expect(getShapeByName(slide, 'CI Brand Top Bar')).toBeNull();

    const rule = getShapeByName(slide, 'CI Brand Rule');
    expect(rule).not.toBeNull();
    expect(rule).toContain('<p:cNvPr id="7" name="CI Brand Rule"/>');
    expect(rule).toContain('<a:off x="685800" y="457200"/>');
    expect(rule).toContain('<a:ext cx="54864" cy="914400"/>');
    expect(rule).toContain('<a:solidFill><a:srgbClr val="E5461F"/></a:solidFill>');
    expect(rule).toContain('<a:ln><a:noFill/></a:ln>');

    const titleShape = getPlaceholderShape(slide, 'title');
    expect(titleShape).toContain('<a:t>Slide Title</a:t>');
    expect(titleShape).toMatch(/<a:rPr\b[^>]*\bsz="2400"[^>]*\bb="1"/);
    expect(titleShape).toContain('<a:solidFill><a:srgbClr val="1C1917"/></a:solidFill>');
    expect(titleShape).toContain('<a:latin typeface="Inter"/>');
    expect(titleShape).not.toContain('Calibri');

    const bodyShape = getPlaceholderShape(slide, 'body');
    expect(bodyShape).toContain('<a:t>Bullet one</a:t>');
    expect(bodyShape).toContain('<a:t>Bullet two</a:t>');
    expect(bodyShape).toMatch(/<a:rPr\b[^>]*lang="en-US"[^>]*sz="1100"[^>]*b="1"[^>]*i="1"/);
    expect(bodyShape).toContain('<a:solidFill><a:srgbClr val="292524"/></a:solidFill>');
    expect(bodyShape).not.toContain('val="000000"');
    expect(bodyShape).not.toContain('Calibri');
    expect(bodyShape).toContain(
      '<a:rPr lang="en-IN" sz="1100"><a:solidFill><a:srgbClr val="292524"/></a:solidFill>' +
        '<a:latin typeface="Inter"/></a:rPr><a:t>Bullet two</a:t>'
    );
    expect(bodyShape).toMatch(/<a:defRPr\b[^>]*\bsz="1100"/);

    const codeShape = getShapeByName(slide, 'Code Box');
    expect(codeShape).toContain('<a:rPr sz="1400"><a:latin typeface="Consolas"/></a:rPr>');
    expect(codeShape).toContain('<a:t>const x = 1;</a:t>');
    expect(codeShape).not.toContain('Inter');
    expect(codeShape).not.toContain('292524');

    expect(slide).toContain('<a:t>Cell text</a:t>');
    expect(slide).toContain('<a:rPr lang="en-US" sz="1200"/>');

    const footer = getShapeByName(slide, 'CI Brand Footer');
    expect(footer).toContain('<p:cNvPr id="8" name="CI Brand Footer"/>');
    expect(footer).toContain('ConcreteInfo · Deck · 01/01/2027 (IST)');
  });

  test('clamps the rule x position and falls back when no title placeholder exists', async () => {
    const clampedFile = await writeFixture({
      'ppt/presentation.xml': presentationXml(),
      'ppt/slides/slide1.xml': CONTENT_SLIDE.replace('x="914400"', 'x="274320"'),
    });
    await applyBrandToPptx(clampedFile, { date: FIXED_DATE });
    const clampedRule = getShapeByName(
      (await readParts(clampedFile))['ppt/slides/slide1.xml'],
      'CI Brand Rule'
    );
    expect(clampedRule).toContain('<a:off x="182880" y="457200"/>');

    const noTitleFile = await writeFixture({
      'ppt/presentation.xml': presentationXml(),
      'ppt/slides/slide1.xml': CONTENT_SLIDE.replace('type="title"', 'type="sldNum"'),
    });
    await applyBrandToPptx(noTitleFile, { date: FIXED_DATE });
    const fallbackRule = getShapeByName(
      (await readParts(noTitleFile))['ppt/slides/slide1.xml'],
      'CI Brand Rule'
    );
    expect(fallbackRule).toContain('<a:off x="182880" y="548640"/>');
  });
});

describe('applyBrandToPptx — footer options', () => {
  test('omits the title segment when title is empty and honours footerText', async () => {
    const fileA = await writeFixture({
      'ppt/presentation.xml': presentationXml(),
      'ppt/slides/slide1.xml': CONTENT_SLIDE,
    });
    await applyBrandToPptx(fileA, { date: FIXED_DATE });
    const footerA = getShapeByName(
      (await readParts(fileA))['ppt/slides/slide1.xml'],
      'CI Brand Footer'
    );
    expect(footerA).toContain('ConcreteInfo · 01/01/2027 (IST)');

    const fileB = await writeFixture({
      'ppt/presentation.xml': presentationXml(),
      'ppt/slides/slide1.xml': CONTENT_SLIDE,
    });
    await applyBrandToPptx(fileB, {
      title: 'Ignored',
      footerText: 'Custom & <Footer> "v1"',
      date: FIXED_DATE,
    });
    const footerB = getShapeByName(
      (await readParts(fileB))['ppt/slides/slide1.xml'],
      'CI Brand Footer'
    );
    expect(footerB).toContain('Custom &amp; &lt;Footer&gt; &quot;v1&quot;');
    expect(footerB).not.toContain('ConcreteInfo');
  });
});

describe('applyBrandToPptx — idempotency', () => {
  test('re-running produces identical XML with no duplicate brand shapes or ids', async () => {
    const file = await writeFixture(fullParts());
    const options = { title: 'Deck', date: FIXED_DATE };
    expect(await applyBrandToPptx(file, options)).toBe(true);
    const first = await readParts(file);

    expect(await applyBrandToPptx(file, options)).toBe(true);
    const second = await readParts(file);

    expect(second['ppt/presentation.xml']).toBe(first['ppt/presentation.xml']);
    expect(second['ppt/theme/theme1.xml']).toBe(first['ppt/theme/theme1.xml']);
    expect(second['ppt/theme/theme2.xml']).toBe(first['ppt/theme/theme2.xml']);
    expect(second['ppt/slides/slide1.xml']).toBe(first['ppt/slides/slide1.xml']);
    expect(second['ppt/slides/slide2.xml']).toBe(first['ppt/slides/slide2.xml']);

    const slide1 = second['ppt/slides/slide1.xml'];
    const slide2 = second['ppt/slides/slide2.xml'];
    expect(countOccurrences(slide1, 'name="CI Brand Top Bar"')).toBe(1);
    expect(countOccurrences(slide1, 'name="CI Brand Rule"')).toBe(0);
    expect(countOccurrences(slide1, 'name="CI Brand Footer"')).toBe(1);
    expect(countOccurrences(slide1, '<p:bg>')).toBe(1);
    expect(countOccurrences(slide2, 'name="CI Brand Rule"')).toBe(1);
    expect(countOccurrences(slide2, 'name="CI Brand Footer"')).toBe(1);

    for (const xml of [slide1, slide2]) {
      const ids = getShapeIds(xml);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  test('skips a slide that already has a shape named CI Brand Footer', async () => {
    const preBranded = TITLE_SLIDE.replace(
      '</p:spTree>',
      '<p:sp><p:nvSpPr><p:cNvPr id="9" name="CI Brand Footer"/>' +
        '<p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>' +
        '<a:lstStyle/><a:p><a:r><a:t>Pre-existing</a:t></a:r></a:p></p:txBody></p:sp>' +
        '</p:spTree>'
    );
    const file = await writeFixture({
      'ppt/presentation.xml': presentationXml(),
      'ppt/slides/slide1.xml': preBranded,
    });
    await applyBrandToPptx(file, { title: 'Deck', date: FIXED_DATE });
    const slide = (await readParts(file))['ppt/slides/slide1.xml'];

    expect(countOccurrences(slide, 'name="CI Brand Footer"')).toBe(1);
    expect(getShapeByName(slide, 'CI Brand Footer')).toContain('<a:t>Pre-existing</a:t>');
    expect(getShapeByName(slide, 'CI Brand Top Bar')).toContain(
      '<p:cNvPr id="10" name="CI Brand Top Bar"/>'
    );
  });
});

describe('applyBrandToPptx — I/O and failure handling', () => {
  test('returns false for missing files, invalid zips and zips without presentation.xml', async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pptx-brand-'));
    tempDirs.push(dir);

    expect(await applyBrandToPptx(path.join(dir, 'missing.pptx'))).toBe(false);

    const garbage = path.join(dir, 'garbage.pptx');
    await fs.promises.writeFile(garbage, 'not a zip archive');
    expect(await applyBrandToPptx(garbage)).toBe(false);

    const otherZip = path.join(dir, 'other.pptx');
    await fs.promises.writeFile(
      otherZip,
      await buildPptx({ 'word/document.xml': '<w:document/>' })
    );
    const before = await fs.promises.readFile(otherZip);
    expect(await applyBrandToPptx(otherZip)).toBe(false);
    expect(await fs.promises.readFile(otherZip)).toEqual(before);
  });

  test('accepts injected JSZip and fs implementations', async () => {
    const file = await writeFixture(fullParts());
    let reads = 0;
    let writes = 0;
    const fakeFs = {
      promises: {
        readFile: async (filePath) => {
          reads += 1;
          return fs.promises.readFile(filePath);
        },
        writeFile: async (filePath, data) => {
          writes += 1;
          return fs.promises.writeFile(filePath, data);
        },
      },
    };

    const result = await applyBrandToPptx(file, { date: FIXED_DATE }, { JSZip, fs: fakeFs });
    expect(result).toBe(true);
    expect(reads).toBe(1);
    expect(writes).toBe(1);
  });

  test('supports a callback-style injected fs', async () => {
    const file = await writeFixture(fullParts());
    const callbackFs = {
      readFile: (filePath, callback) => fs.readFile(filePath, callback),
      writeFile: (filePath, data, callback) => fs.writeFile(filePath, data, callback),
    };
    expect(await applyBrandToPptx(file, { date: FIXED_DATE }, { JSZip, fs: callbackFs })).toBe(
      true
    );
    const slide = (await readParts(file))['ppt/slides/slide1.xml'];
    expect(slide).toContain('name="CI Brand Footer"');
  });
});

const PANDOC = path.resolve(__dirname, '../../bin/linux/pandoc');
const PANDOC_AVAILABLE = fs.existsSync(PANDOC);

(PANDOC_AVAILABLE ? test : test.skip)(
  'brands a real PPTX generated by Pandoc and stays idempotent',
  async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pptx-brand-pandoc-'));
    tempDirs.push(dir);
    const md = path.join(dir, 'deck.md');
    const pptx = path.join(dir, 'deck.pptx');
    await fs.promises.writeFile(md, '# Deck Title\n\n## Slide Two\n\n- Bullet one\n- Bullet two\n');

    const run = spawnSync(PANDOC, [md, '-o', pptx], { encoding: 'utf8', timeout: 20000 });
    expect(run.status).toBe(0);

    const options = { title: 'Deck', date: FIXED_DATE };
    expect(await applyBrandToPptx(pptx, options)).toBe(true);
    const first = await readParts(pptx);

    expect(first['ppt/presentation.xml']).toContain(
      '<p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>'
    );
    expect(first['ppt/presentation.xml']).toMatch(
      /<p:notesSz\b[^>]*\bcx="6858000"[^>]*\bcy="6858000"/
    );
    expect(first['ppt/theme/theme1.xml']).toContain(
      '<a:accent1><a:srgbClr val="E5461F"/></a:accent1>'
    );
    expect(first['ppt/theme/theme1.xml']).toContain('<a:latin typeface="Inter"');

    const slide1 = first['ppt/slides/slide1.xml'];
    expect(slide1).toContain('name="CI Brand Rule"');
    expect(slide1).toContain('name="CI Brand Footer"');
    expect(slide1).toContain('<a:t>Deck Title</a:t>');
    expect(slide1).toContain('ConcreteInfo · Deck · 01/01/2027 (IST)');

    const slide2 = first['ppt/slides/slide2.xml'];
    expect(slide2).toContain('<a:t>Slide Two</a:t>');
    expect(slide2).toContain('<a:t>Bullet one</a:t>');
    const shapes = getShapes(slide2);
    const bodyShape = shapes.find((sp) => /<p:ph\b[^>]*\bidx="1"/.test(sp));
    expect(bodyShape).toBeDefined();
    expect(bodyShape).toContain('sz="1100"');
    expect(bodyShape).toContain('<a:srgbClr val="292524"/>');
    expect(bodyShape).toContain('<a:latin typeface="Inter"/>');
    expect(bodyShape).toContain('<a:t>Bullet one</a:t>');
    expect(bodyShape).toContain('<a:t>Bullet two</a:t>');

    expect(await applyBrandToPptx(pptx, options)).toBe(true);
    const second = await readParts(pptx);
    expect(second['ppt/slides/slide1.xml']).toBe(first['ppt/slides/slide1.xml']);
    expect(second['ppt/slides/slide2.xml']).toBe(first['ppt/slides/slide2.xml']);
    expect(countOccurrences(second['ppt/slides/slide2.xml'], 'name="CI Brand Footer"')).toBe(1);
  }
);

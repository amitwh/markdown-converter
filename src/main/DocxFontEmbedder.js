'use strict';

const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');

const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

function generatedRId(idx) {
  return `rIdFont${idx}`;
}

async function patchZipWithFonts(inputPath, fonts) {
  const buf = fs.readFileSync(inputPath);
  const zip = await JSZip.loadAsync(buf);
  const existingFontNames = new Set();

  // Detect prior embeds (idempotency: skip TTF files already present).
  for (const f of Object.keys(zip.files)) {
    if (zip.files[f].name && /^word\/fonts\//.test(zip.files[f].name)) {
      existingFontNames.add(path.basename(f));
    }
  }

  for (let i = 0; i < fonts.length; i++) {
    const { path: fontPath } = fonts[i];
    const fname = path.basename(fontPath);
    const wordPath = `word/fonts/${fname}`;
    if (!existingFontNames.has(fname)) {
      zip.file(wordPath, fs.readFileSync(fontPath));
      existingFontNames.add(fname);
    }
  }

  // Build/replace word/fontTable.xml so Word knows the family and where to
  // fetch the embedded TTF data.
  const fontTableXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/main">\n` +
    fonts
      .map(
        (f, i) =>
          `  <w:font w:name="${f.family}"><w:embedRegular r:id="${generatedRId(i)}" xmlns:r="${REL_NS}"/></w:font>`
      )
      .join('\n') +
    `\n</w:fonts>\n`;

  zip.file('word/fontTable.xml', fontTableXml);

  // Patch [Content_Types].xml — add Override for /word/fontTable.xml and each TTF.
  const ctPath = '[Content_Types].xml';
  let ct = await zip.file(ctPath).async('string');
  if (!ct.includes('PartName="/word/fontTable.xml"')) {
    ct = ct.replace(
      '</Types>',
      '<Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/></Types>'
    );
  }
  for (const f of fonts) {
    const ttfCt = 'application/x-font-ttf';
    const filePart = `/word/fonts/${path.basename(f.path)}`;
    if (!ct.includes(`PartName="${filePart}"`)) {
      ct = ct.replace(
        '</Types>',
        `<Override PartName="${filePart}" ContentType="${ttfCt}"/></Types>`
      );
    }
  }
  if (!ct.includes('Default Extension="ttf"')) {
    ct = ct.replace(
      '</Types>',
      '<Default Extension="ttf" ContentType="application/x-font-ttf"/></Types>'
    );
  }
  zip.file(ctPath, ct);

  // Patch word/_rels/document.xml.rels — relationships for fontTable + each font.
  const relsPath = 'word/_rels/document.xml.rels';
  if (!zip.files[relsPath]) {
    zip.file(
      relsPath,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}"/>`
    );
  }
  let rels = await zip.file(relsPath).async('string');
  if (!rels.includes('fontTable.xml')) {
    rels = rels.replace(
      '</Relationships>',
      `<Relationship Id="${generatedRId(fonts.length)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/></Relationships>`
    );
  }
  for (let i = 0; i < fonts.length; i++) {
    const fname = path.basename(fonts[i].path);
    if (!rels.includes(fname)) {
      rels = rels.replace(
        '</Relationships>',
        `<Relationship Id="${generatedRId(i)}" Type="http://schemas.microsoft.com/office/2011/relationships/font" Target="fonts/${fname}"/></Relationships>`
      );
    }
  }
  zip.file(relsPath, rels);

  // Patch word/styles.xml — bind SourceCode/VerbatimChar styles to the family.
  const stylesPath = 'word/styles.xml';
  if (zip.files[stylesPath]) {
    let styles = await zip.file(stylesPath).async('string');
    const family = fonts[0].family;
    if (!styles.includes(`w:ascii="${family}"`)) {
      styles = styles.replace(
        /(<w:style[^>]*w:styleId="(?:SourceCode|VerbatimChar)"[^>]*>)/,
        `$1<w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}" w:cs="${family}"/></w:rPr>`
      );
    }
    zip.file(stylesPath, styles);
  }

  const outBuf = await zip.generateAsync({ type: 'nodebuffer' });
  fs.writeFileSync(inputPath, outBuf);
  return inputPath;
}

// ---------------------------------------------------------------------------
// Merge-safe embedding (used by WordTemplateExporter): preserves existing
// fontTable entries, relationships, content types, settings and styles.xml.
// ---------------------------------------------------------------------------

const OFFICE_REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const FONT_REL_TYPE = 'http://schemas.microsoft.com/office/2011/relationships/font';
const FONT_TABLE_REL_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable';
const SETTINGS_REL_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';
const FONT_TABLE_CT =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml';
const SETTINGS_CT =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml';
const TTF_CT = 'application/x-font-ttf';

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getXmlAttr(tag, name) {
  if (typeof tag !== 'string') return null;
  const re = new RegExp(`(?:^|[\\s<])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = re.exec(tag);
  if (!match) return null;
  return match[1] !== undefined ? match[1] : match[2];
}

function normalizeRelationshipTarget(target) {
  return String(target || '')
    .trim()
    .replace(/^\.\//, '')
    .replace(/^\/word\//, '')
    .toLowerCase();
}

function collectRelationships(relsXml) {
  const ids = new Set();
  const targets = new Set();
  const re = /<Relationship\b[^>]*>/gi;
  let match;
  while ((match = re.exec(relsXml)) !== null) {
    const id = getXmlAttr(match[0], 'Id');
    const target = getXmlAttr(match[0], 'Target');
    if (id) ids.add(id);
    if (target) targets.add(normalizeRelationshipTarget(target));
  }
  return { ids, targets };
}

function makeUniqueRelId(usedIds, prefix = 'rIdFont') {
  let index = 1;
  while (usedIds.has(`${prefix}${index}`)) index++;
  const id = `${prefix}${index}`;
  usedIds.add(id);
  return id;
}

function uniqueFontPartBasename(zip, preferredBasename) {
  const candidate = `word/fonts/${preferredBasename}`;
  if (!zip.files[candidate]) return preferredBasename;

  const dotIndex = preferredBasename.lastIndexOf('.');
  const base = dotIndex > 0 ? preferredBasename.slice(0, dotIndex) : preferredBasename;
  const ext = dotIndex > 0 ? preferredBasename.slice(dotIndex) : '';
  let suffix = 2;
  while (zip.files[`word/fonts/${base}-${suffix}${ext}`]) suffix++;
  return `${base}-${suffix}${ext}`;
}

function appendBeforeClosingTag(xml, rootTag, content) {
  const closeRe = new RegExp(`</${rootTag}\\s*>`, 'i');
  if (closeRe.test(xml)) {
    return xml.replace(closeRe, `${content}</${rootTag}>`);
  }
  const selfClosingRe = new RegExp(`<${rootTag}\\b([^>]*)\\/>`, 'i');
  const selfClosing = selfClosingRe.exec(xml);
  if (selfClosing) {
    return xml.replace(selfClosingRe, `<${rootTag}${selfClosing[1]}>${content}</${rootTag}>`);
  }
  throw new Error(`Cannot append to ${rootTag}: closing tag not found`);
}

function extractFontTableFamilies(fontTableXml) {
  const families = new Set();
  const re = /<w:font\b[^>]*>/gi;
  let match;
  while ((match = re.exec(fontTableXml)) !== null) {
    const name = getXmlAttr(match[0], 'w:name');
    if (name) families.add(name.trim().toLowerCase());
  }
  return families;
}

function hasContentTypeOverride(contentTypesXml, partName) {
  const normalized = String(partName).toLowerCase();
  const re = /<Override\b[^>]*>/gi;
  let match;
  while ((match = re.exec(contentTypesXml)) !== null) {
    const name = getXmlAttr(match[0], 'PartName');
    if (name && name.trim().toLowerCase() === normalized) return true;
  }
  return false;
}

function hasDefaultExtension(contentTypesXml, extension) {
  const normalized = String(extension).toLowerCase();
  const re = /<Default\b[^>]*>/gi;
  let match;
  while ((match = re.exec(contentTypesXml)) !== null) {
    const ext = getXmlAttr(match[0], 'Extension');
    if (ext && ext.trim().toLowerCase() === normalized) return true;
  }
  return false;
}

async function embedMergeSafe(docxPath, fonts) {
  const inputFonts = Array.isArray(fonts)
    ? fonts.filter((font) => font && font.family && font.path)
    : [];
  if (inputFonts.length === 0) return docxPath;

  const zip = await JSZip.loadAsync(fs.readFileSync(docxPath));

  const fontTablePath = 'word/fontTable.xml';
  let fontTableXml = zip.files[fontTablePath]
    ? await zip.file(fontTablePath).async('string')
    : null;
  const listedFamilies = fontTableXml ? extractFontTableFamilies(fontTableXml) : new Set();

  const families = new Map();
  for (const font of inputFonts) {
    const family = String(font.family);
    if (listedFamilies.has(family.trim().toLowerCase())) continue;
    if (!families.has(family)) families.set(family, []);
    families.get(family).push(font);
  }
  if (families.size === 0) return docxPath;

  const relsPath = 'word/_rels/document.xml.rels';
  let relsXml = zip.files[relsPath]
    ? await zip.file(relsPath).async('string')
    : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}"></Relationships>\n`;
  const { ids: usedRelIds, targets: relTargets } = collectRelationships(relsXml);
  const relationshipAdditions = [];

  const newFontParts = [];
  const fontTableEntries = [];

  for (const [family, familyFonts] of families) {
    const embeds = [];
    for (const font of familyFonts) {
      const basename = uniqueFontPartBasename(zip, path.basename(font.path));
      const partPath = `word/fonts/${basename}`;
      zip.file(partPath, fs.readFileSync(font.path));
      newFontParts.push({ partPath, family, basename });

      const relId = makeUniqueRelId(usedRelIds, 'rIdFont');
      relationshipAdditions.push({
        id: relId,
        type: FONT_REL_TYPE,
        target: `fonts/${basename}`,
      });

      const embedTag = font.weight >= 600 ? 'embedBold' : 'embedRegular';
      embeds.push(
        `<w:${embedTag} r:id="${xmlEscape(relId)}" xmlns:r="${OFFICE_REL_NS}"/>`
      );
    }
    fontTableEntries.push(
      `<w:font w:name="${xmlEscape(family)}">${embeds.join('')}</w:font>`
    );
  }

  if (fontTableXml) {
    fontTableXml = appendBeforeClosingTag(fontTableXml, 'w:fonts', fontTableEntries.join(''));
  } else {
    fontTableXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `${fontTableEntries.join('')}</w:fonts>\n`;
  }
  zip.file(fontTablePath, fontTableXml);

  if (!relTargets.has('fonttable.xml')) {
    const relId = makeUniqueRelId(usedRelIds, 'rIdFontTable');
    relationshipAdditions.push({
      id: relId,
      type: FONT_TABLE_REL_TYPE,
      target: 'fontTable.xml',
    });
    relTargets.add('fonttable.xml');
  }

  // Ensure settings.xml enables embedded TrueType fonts. Preserve any
  // existing settings content; do not touch styles.xml.
  const settingsPath = 'word/settings.xml';
  if (zip.files[settingsPath]) {
    let settingsXml = await zip.file(settingsPath).async('string');
    if (!/<w:embedTrueTypeFonts\b/i.test(settingsXml)) {
      settingsXml = appendBeforeClosingTag(settingsXml, 'w:settings', '<w:embedTrueTypeFonts/>');
      zip.file(settingsPath, settingsXml);
    }
  } else {
    zip.file(
      settingsPath,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
        `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
        `<w:embedTrueTypeFonts/></w:settings>\n`
    );
  }
  if (!relTargets.has('settings.xml')) {
    const relId = makeUniqueRelId(usedRelIds, 'rIdSettings');
    relationshipAdditions.push({
      id: relId,
      type: SETTINGS_REL_TYPE,
      target: 'settings.xml',
    });
    relTargets.add('settings.xml');
  }

  if (relationshipAdditions.length > 0) {
    const additionsXml = relationshipAdditions
      .map(
        (rel) =>
          `<Relationship Id="${xmlEscape(rel.id)}" Type="${xmlEscape(rel.type)}" Target="${xmlEscape(rel.target)}"/>`
      )
      .join('');
    relsXml = appendBeforeClosingTag(relsXml, 'Relationships', additionsXml);
    zip.file(relsPath, relsXml);
  }

  const ctPath = '[Content_Types].xml';
  if (!zip.files[ctPath]) {
    throw new Error('DOCX is missing [Content_Types].xml');
  }
  let contentTypesXml = await zip.file(ctPath).async('string');
  const ctAdditions = [];
  if (!hasDefaultExtension(contentTypesXml, 'rels')) {
    ctAdditions.push(
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    );
  }
  if (!hasDefaultExtension(contentTypesXml, 'ttf')) {
    ctAdditions.push(`<Default Extension="ttf" ContentType="${TTF_CT}"/>`);
  }
  if (!hasContentTypeOverride(contentTypesXml, '/word/fontTable.xml')) {
    ctAdditions.push(
      `<Override PartName="/word/fontTable.xml" ContentType="${FONT_TABLE_CT}"/>`
    );
  }
  if (!hasContentTypeOverride(contentTypesXml, '/word/settings.xml')) {
    ctAdditions.push(`<Override PartName="/word/settings.xml" ContentType="${SETTINGS_CT}"/>`);
  }
  for (const part of newFontParts) {
    const partName = `/${part.partPath}`;
    if (!hasContentTypeOverride(contentTypesXml, partName)) {
      ctAdditions.push(`<Override PartName="${partName}" ContentType="${TTF_CT}"/>`);
    }
  }
  if (ctAdditions.length > 0) {
    contentTypesXml = appendBeforeClosingTag(contentTypesXml, 'Types', ctAdditions.join(''));
    zip.file(ctPath, contentTypesXml);
  }

  const outBuf = await zip.generateAsync({ type: 'nodebuffer' });
  fs.writeFileSync(docxPath, outBuf);
  return docxPath;
}

async function embed(docxPath, fonts) {
  return patchZipWithFonts(docxPath, fonts);
}

module.exports = { embed, embedMergeSafe };

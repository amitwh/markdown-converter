/**
 * PptxBrand — apply ConcreteInfo branding to Pandoc-generated PPTX decks.
 *
 * Pure XML patching over a JSZip archive: 16:9 slide size, brand theme colours
 * and Inter fonts, title/content slide typography, brand bars/rules and the
 * IST-dated footer. Existing slide content, rels and content types are left
 * untouched. Re-running is idempotent because brand shapes are detected by
 * name before insertion.
 */

const BRAND = {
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
};

const SLIDE_WIDTH = 12192000;
const SLIDE_HEIGHT = 6858000;
const TOP_BAR_HEIGHT = 146050;
const RULE_WIDTH = 54864;
const RULE_HEIGHT = 914400;
const RULE_GAP = 228600;
const RULE_MIN_X = 182880;
const DEFAULT_TITLE_Y = 548640;
const FOOTER_X = 457200;
const FOOTER_Y = 6461760;
const FOOTER_CX = 11247120;
const FOOTER_CY = 274320;

const THEME_COLORS = {
  dk1: BRAND.gray900,
  lt1: 'FFFFFF',
  dk2: BRAND.gray900,
  lt2: BRAND.gray50,
  accent1: BRAND.primary,
  accent2: BRAND.info,
  accent3: BRAND.success,
  accent4: BRAND.warning,
  accent5: BRAND.gray500,
  accent6: BRAND.dark,
  hlink: BRAND.info,
  folHlink: BRAND.gray600,
};

const TITLE_SLIDE_TITLE_SPEC = {
  sz: 4400,
  bold: true,
  color: BRAND.gray900,
  font: 'Inter',
};
const SUBTITLE_SPEC = { sz: 2000, bold: false, color: BRAND.dark, font: 'Inter' };
const CONTENT_TITLE_SPEC = { sz: 2400, bold: true, color: BRAND.gray900, font: 'Inter' };
const BODY_SPEC = { sz: 1100, color: BRAND.gray800, font: 'Inter' };

const WHITE_BACKGROUND_XML =
  '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>';

const IST_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/**
 * Format a date as DD/MM/YYYY in Asia/Kolkata (IST).
 */
function formatIstDate(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  const parts = IST_DATE_FORMATTER.formatToParts(value);
  const pick = (type) => {
    const part = parts.find((entry) => entry.type === type);
    return part ? part.value : '';
  };
  return `${pick('day')}/${pick('month')}/${pick('year')}`;
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function setXmlAttr(attrs, name, value) {
  const re = new RegExp(`(\\s${name}=")[^"]*(")`);
  if (re.test(attrs)) return attrs.replace(re, `$1${value}$2`);
  return `${attrs} ${name}="${value}"`;
}

function setTagAttr(tag, name, value) {
  const re = new RegExp(`(\\s${name}=")[^"]*(")`);
  if (re.test(tag)) return tag.replace(re, `$1${value}$2`);
  return tag.endsWith('/>')
    ? `${tag.slice(0, -2).replace(/\s+$/, '')} ${name}="${value}"/>`
    : `${tag.slice(0, -1).replace(/\s+$/, '')} ${name}="${value}">`;
}

function buildRectShapeXml(id, name, x, y, cx, cy, fill) {
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` +
    `<a:ln><a:noFill/></a:ln></p:spPr>` +
    `<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>`
  );
}

function buildTopBarShapeXml(id) {
  return buildRectShapeXml(
    id,
    'CI Brand Top Bar',
    0,
    0,
    SLIDE_WIDTH,
    TOP_BAR_HEIGHT,
    BRAND.primary
  );
}

function buildLeftRuleShapeXml(id, x = RULE_MIN_X, y = DEFAULT_TITLE_Y) {
  return buildRectShapeXml(id, 'CI Brand Rule', x, y, RULE_WIDTH, RULE_HEIGHT, BRAND.primary);
}

function buildFooterShapeXml(id, text) {
  const safeText = escapeXml(text);
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="CI Brand Footer"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${FOOTER_X}" y="${FOOTER_Y}"/>` +
    `<a:ext cx="${FOOTER_CX}" cy="${FOOTER_CY}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>` +
    `<a:ln><a:noFill/></a:ln></p:spPr>` +
    `<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="l"/>` +
    `<a:r><a:rPr lang="en-IN" sz="900">` +
    `<a:solidFill><a:srgbClr val="${BRAND.gray500}"/></a:solidFill>` +
    `<a:latin typeface="Inter"/></a:rPr><a:t>${safeText}</a:t></a:r></a:p></p:txBody></p:sp>`
  );
}

function buildFooterText(options) {
  if (options.footerText) return String(options.footerText);
  const date = formatIstDate(
    options.date === undefined || options.date === null ? new Date() : options.date
  );
  const title = options.title ? String(options.title) : '';
  return title ? `ConcreteInfo · ${title} · ${date} (IST)` : `ConcreteInfo · ${date} (IST)`;
}

function buildRPrXml(spec) {
  let attrs = ' lang="en-IN"';
  if (spec.sz !== undefined && spec.sz !== null) attrs += ` sz="${spec.sz}"`;
  if (spec.bold === true) attrs += ' b="1"';
  else if (spec.bold === false) attrs += ' b="0"';
  let inner = '';
  if (spec.color) inner += `<a:solidFill><a:srgbClr val="${spec.color}"/></a:solidFill>`;
  if (spec.font) inner += `<a:latin typeface="${spec.font}"/>`;
  return `<a:rPr${attrs}>${inner}</a:rPr>`;
}

function insertPropsChildren(inner, additions) {
  let prefix = '';
  const lnStart = inner.search(/<a:ln\b/);
  if (lnStart !== -1 && /^\s*$/.test(inner.slice(0, lnStart))) {
    const rest = inner.slice(lnStart);
    const openTag = rest.match(/^<a:ln\b[^>]*>/);
    if (openTag) {
      if (openTag[0].endsWith('/>')) {
        prefix = inner.slice(0, lnStart + openTag[0].length);
      } else {
        const closeIdx = rest.indexOf('</a:ln>');
        if (closeIdx !== -1) {
          prefix = inner.slice(0, lnStart + closeIdx + '</a:ln>'.length);
        }
      }
    }
  }
  return prefix + additions + inner.slice(prefix.length);
}

function patchPropElement(element, spec) {
  const openMatch = element.match(/^<([A-Za-z0-9:]+)\b([^>]*?)>/);
  if (!openMatch) return element;
  const tag = openMatch[1];
  let attrs = openMatch[2];
  let inner = '';
  const trimmedAttrs = attrs.replace(/\s+$/, '');
  if (trimmedAttrs.endsWith('/')) {
    attrs = trimmedAttrs.slice(0, -1).replace(/\s+$/, '');
  } else {
    attrs = trimmedAttrs;
    const closeIdx = element.lastIndexOf(`</${tag}>`);
    if (closeIdx !== -1) inner = element.slice(openMatch[0].length, closeIdx);
  }

  if (spec.sz !== undefined && spec.sz !== null) attrs = setXmlAttr(attrs, 'sz', String(spec.sz));
  if (spec.bold === true) attrs = setXmlAttr(attrs, 'b', '1');
  else if (spec.bold === false) attrs = setXmlAttr(attrs, 'b', '0');

  let additions = '';
  if (spec.color) {
    additions += `<a:solidFill><a:srgbClr val="${spec.color}"/></a:solidFill>`;
    inner = inner.replace(
      /<a:solidFill\b[^>]*\/>|<a:solidFill\b[^>]*>[\s\S]*?<\/a:solidFill>/g,
      ''
    );
  }
  if (spec.font) {
    additions += `<a:latin typeface="${spec.font}"/>`;
    inner = inner.replace(/<a:latin\b[^>]*\/>|<a:latin\b[^>]*>[\s\S]*?<\/a:latin>/g, '');
  }
  if (additions) inner = insertPropsChildren(inner, additions);
  return `<${tag}${attrs}>${inner}</${tag}>`;
}

function patchRun(runXml, spec) {
  const openMatch = runXml.match(/^<a:r\b[^>]*>/);
  if (!openMatch) return runXml;
  const open = openMatch[0];
  const close = '</a:r>';
  const inner = runXml.slice(open.length, runXml.length - close.length);
  const rprMatch = inner.match(/<a:rPr\b[^>]*>/);
  let patchedInner;
  if (!rprMatch) {
    const rpr = buildRPrXml(spec);
    const textIdx = inner.indexOf('<a:t');
    patchedInner =
      textIdx === -1 ? rpr + inner : inner.slice(0, textIdx) + rpr + inner.slice(textIdx);
  } else {
    const start = rprMatch.index;
    const openTag = rprMatch[0];
    let end = start + openTag.length;
    if (!openTag.endsWith('/>')) {
      const closeIdx = inner.indexOf('</a:rPr>', end);
      if (closeIdx !== -1) end = closeIdx + '</a:rPr>'.length;
    }
    const element = inner.slice(start, end);
    patchedInner = inner.slice(0, start) + patchPropElement(element, spec) + inner.slice(end);
  }
  return open + patchedInner + close;
}

function patchTxBody(txBody, spec) {
  let out = txBody.replace(/<a:r\b[^>]*>[\s\S]*?<\/a:r>/g, (run) => patchRun(run, spec));
  out = out.replace(
    /<a:endParaRPr\b[^>]*\/>|<a:endParaRPr\b[^>]*>[\s\S]*?<\/a:endParaRPr>/g,
    (element) => patchPropElement(element, spec)
  );
  out = out.replace(/<a:defRPr\b[^>]*\/>|<a:defRPr\b[^>]*>[\s\S]*?<\/a:defRPr>/g, (element) =>
    patchPropElement(element, spec)
  );
  return out;
}

function patchSpTextBody(spXml, spec) {
  return spXml.replace(/<p:txBody\b[^>]*>[\s\S]*?<\/p:txBody>/, (txBody) =>
    patchTxBody(txBody, spec)
  );
}

function getPlaceholderType(spXml) {
  const phMatch = spXml.match(/<p:ph\b[^>]*>/);
  if (!phMatch) return null;
  const typeMatch = phMatch[0].match(/\btype="([^"]*)"/);
  return typeMatch ? typeMatch[1] : 'obj';
}

function extractOffset(spXml) {
  const offMatch = spXml.match(/<a:off\b[^>]*>/);
  if (!offMatch) return null;
  const xMatch = offMatch[0].match(/\bx="(-?\d+)"/);
  const yMatch = offMatch[0].match(/\by="(-?\d+)"/);
  if (!xMatch || !yMatch) return null;
  return { x: Number(xMatch[1]), y: Number(yMatch[1]) };
}

function getMaxShapeId(xml) {
  let max = 0;
  const re = /<p:cNvPr\b[^>]*\bid="(\d+)"/g;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const id = Number(match[1]);
    if (id > max) max = id;
  }
  return max;
}

function isTitleSlideXml(xml) {
  return (
    /<p:ph\b[^>]*\btype="ctrTitle"/.test(xml) ||
    (/<p:ph\b[^>]*\btype="title"/.test(xml) && /<p:ph\b[^>]*\btype="subTitle"/.test(xml))
  );
}

function brandSlideXml(xml, options) {
  const titleSlide = isTitleSlideXml(xml);
  let out = xml;
  let titleOffset = null;

  out = out.replace(/<p:sp\b[\s\S]*?<\/p:sp>/g, (spXml) => {
    const phType = getPlaceholderType(spXml);
    if (!phType) return spXml;
    if (!titleOffset && (phType === 'title' || phType === 'ctrTitle')) {
      titleOffset = extractOffset(spXml);
    }
    let spec = null;
    if (titleSlide) {
      if (phType === 'ctrTitle' || phType === 'title') spec = TITLE_SLIDE_TITLE_SPEC;
      else if (phType === 'subTitle') spec = SUBTITLE_SPEC;
    } else if (phType === 'title') {
      spec = CONTENT_TITLE_SPEC;
    } else if (phType === 'body' || phType === 'obj') {
      spec = BODY_SPEC;
    }
    return spec ? patchSpTextBody(spXml, spec) : spXml;
  });

  if (titleSlide && !/<p:bg\b/.test(out)) {
    out = out.replace(/(<p:cSld\b[^>]*>)/, `$1${WHITE_BACKGROUND_XML}`);
  }

  let nextId = getMaxShapeId(out) + 1;
  const newShapes = [];
  if (titleSlide) {
    if (!out.includes('name="CI Brand Top Bar"')) {
      newShapes.push(buildTopBarShapeXml(nextId));
      nextId += 1;
    }
  } else if (!out.includes('name="CI Brand Rule"')) {
    const x = Math.max((titleOffset ? titleOffset.x : RULE_MIN_X) - RULE_GAP, RULE_MIN_X);
    const y = titleOffset ? titleOffset.y : DEFAULT_TITLE_Y;
    newShapes.push(buildLeftRuleShapeXml(nextId, x, y));
    nextId += 1;
  }
  if (!out.includes('name="CI Brand Footer"')) {
    newShapes.push(buildFooterShapeXml(nextId, buildFooterText(options)));
    nextId += 1;
  }
  if (newShapes.length > 0) {
    const closeIdx = out.lastIndexOf('</p:spTree>');
    if (closeIdx !== -1) {
      out = out.slice(0, closeIdx) + newShapes.join('') + out.slice(closeIdx);
    }
  }
  return out;
}

function patchPresentationXml(xml) {
  let out = xml.replace(
    /<p:sldSz\b[^>]*\/>|<p:sldSz\b[^>]*>\s*<\/p:sldSz>/,
    `<p:sldSz cx="${SLIDE_WIDTH}" cy="${SLIDE_HEIGHT}" type="screen16x9"/>`
  );
  out = out.replace(/<p:notesSz\b([^>]*)\/>/, (match, attrs) => {
    if (!/\bcy="/.test(attrs)) return match;
    return `<p:notesSz${attrs.replace(/\bcy="[^"]*"/, `cy="${SLIDE_HEIGHT}"`)}/>`;
  });
  return out;
}

function patchClrScheme(xml) {
  return xml.replace(/<a:clrScheme\b[^>]*>[\s\S]*?<\/a:clrScheme>/, (scheme) => {
    let out = scheme;
    for (const [key, hex] of Object.entries(THEME_COLORS)) {
      const blockRe = new RegExp(`<a:${key}(?=[\\s>])[^>]*>[\\s\\S]*?<\\/a:${key}>`);
      out = out.replace(blockRe, (block) => {
        let patched = block.replace(/<a:srgbClr\b[^>]*>/g, (tag) => setTagAttr(tag, 'val', hex));
        patched = patched.replace(/<a:sysClr\b[^>]*>/g, (tag) => setTagAttr(tag, 'lastClr', hex));
        return patched;
      });
    }
    return out;
  });
}

function patchFontScheme(xml) {
  let out = xml;
  for (const tag of ['majorFont', 'minorFont']) {
    const blockRe = new RegExp(`<a:${tag}\\b[^>]*>[\\s\\S]*?<\\/a:${tag}>`);
    out = out.replace(blockRe, (block) => {
      if (/<a:latin\b/.test(block)) {
        return block.replace(/<a:latin\b[^>]*>/, (latin) => setTagAttr(latin, 'typeface', 'Inter'));
      }
      return block.replace(new RegExp(`(<a:${tag}\\b[^>]*>)`), `$1<a:latin typeface="Inter"/>`);
    });
  }
  return out;
}

function patchThemeXml(xml) {
  return patchFontScheme(patchClrScheme(xml));
}

function wrapCallbackFs(fs) {
  return {
    readFile: (filePath) =>
      new Promise((resolve, reject) => {
        fs.readFile(filePath, (err, data) => (err ? reject(err) : resolve(data)));
      }),
    writeFile: (filePath, data) =>
      new Promise((resolve, reject) => {
        fs.writeFile(filePath, data, (err) => (err ? reject(err) : resolve()));
      }),
  };
}

function slideNumber(name) {
  const match = name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
  return match ? Number(match[1]) : 0;
}

/**
 * Brand an existing Pandoc-generated PPTX in place.
 *
 * @param {string} pptxPath Path to the .pptx file.
 * @param {{ title?: string, date?: Date, footerText?: string }} [options]
 * @param {{ JSZip?: object, fs?: object }} [io] Optional dependency overrides.
 * @returns {Promise<boolean>} true when patched, false when not a PPTX.
 */
async function applyBrandToPptx(pptxPath, options = {}, io = {}) {
  const fs = io.fs || require('fs');
  const JSZip = io.JSZip || require('jszip');
  const fsApi = fs.promises || wrapCallbackFs(fs);

  let data;
  try {
    data = await fsApi.readFile(pptxPath);
  } catch {
    return false;
  }

  let zip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    return false;
  }

  const presentationEntry = zip.file('ppt/presentation.xml');
  if (!presentationEntry) return false;

  zip.file('ppt/presentation.xml', patchPresentationXml(await presentationEntry.async('string')));

  const themeNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/theme\/theme\d+\.xml$/.test(name))
    .sort();
  for (const name of themeNames) {
    const entry = zip.file(name);
    if (!entry) continue;
    zip.file(name, patchThemeXml(await entry.async('string')));
  }

  const brandOptions = {
    title: options.title || '',
    date: options.date === undefined || options.date === null ? new Date() : options.date,
    footerText: options.footerText || '',
  };

  const slideNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => slideNumber(a) - slideNumber(b));
  for (const name of slideNames) {
    const entry = zip.file(name);
    if (!entry) continue;
    zip.file(name, brandSlideXml(await entry.async('string'), brandOptions));
  }

  const output = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  await fsApi.writeFile(pptxPath, output);
  return true;
}

module.exports = {
  BRAND,
  formatIstDate,
  applyBrandToPptx,
  buildTopBarShapeXml,
  buildLeftRuleShapeXml,
  buildFooterShapeXml,
};

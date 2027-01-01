/**
 * OpenDocument Presentation (.odp) writer — pure Node + JSZip, no LibreOffice
 * or Python required.
 *
 * The package follows the ODF 1.3 structure expected by presentation
 * applications:
 *   mimetype                  application/vnd.oasis.opendocument.presentation
 *   META-INF/manifest.xml     manifest entries for the package parts
 *   content.xml               slides (title + outline frames), automatic styles
 *   styles.xml                default fonts/styles, page layout, master page
 *   meta.xml                  title/author/subject/generator/IST timestamp
 *   settings.xml              minimal settings document
 *
 * Fidelity is intentionally text-first: Markdown slides become a title frame
 * plus an outline frame containing bullet lists (including ordered items,
 * whose markers are stripped), plain paragraphs and monospace code blocks.
 * Layout, themes, images and tables are not rendered as drawing objects —
 * table rows stay as paragraph text.
 *
 * @module OdpExporter
 */

const JSZip = require('jszip');

const MIMETYPE = 'application/vnd.oasis.opendocument.presentation';
const MAX_TOTAL_TEXT_CHARS = 2 * 1024 * 1024;
const MAX_SLIDES = 500;
const DEFAULT_MAX_SLIDES = 200;
const DEFAULT_AUTHOR = 'ConcreteInfo';
const DEFAULT_GENERATOR = 'MarkdownConverter';
const IST_OFFSET_MS = 330 * 60 * 1000; // +05:30
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>';

const ODF_NAMESPACES = [
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"',
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"',
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"',
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"',
  'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"',
  'xmlns:xlink="http://www.w3.org/1999/xlink"',
  'xmlns:dc="http://purl.org/dc/elements/1.1/"',
  'xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"',
  'xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"',
  'xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"',
  'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"',
  'xmlns:chart="urn:oasis:names:tc:opendocument:xmlns:chart:1.0"',
  'xmlns:dr3d="urn:oasis:names:tc:opendocument:xmlns:dr3d:1.0"',
  'xmlns:math="http://www.w3.org/1998/Math/MathML"',
  'xmlns:form="urn:oasis:names:tc:opendocument:xmlns:form:1.0"',
  'xmlns:script="urn:oasis:names:tc:opendocument:xmlns:script:1.0"',
  'xmlns:ooo="http://openoffice.org/2004/office"',
  'xmlns:oooow="http://openoffice.org/2004/writer"',
  'xmlns:oooform="http://openoffice.org/2004/form"',
  'xmlns:oool="http://openoffice.org/2004/layout"',
  'xmlns:dom="http://www.w3.org/2001/xml-events"',
  'xmlns:xforms="http://www.w3.org/2002/xforms"',
  'xmlns:xsd="http://www.w3.org/2001/XMLSchema"',
  'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
].join(' ');

const FONT_FACE_DECLS =
  '<office:font-face-decls>' +
  '<style:font-face style:name="Inter" svg:font-family="Inter" ' +
  'style:font-family-generic="swiss" style:font-pitch="variable"/>' +
  '<style:font-face style:name="Liberation Mono" svg:font-family="Liberation Mono" ' +
  'style:font-family-generic="modern" style:font-pitch="fixed"/>' +
  '</office:font-face-decls>';

const PAGE_LAYOUT_PROPERTIES =
  '<style:page-layout-properties fo:page-width="28cm" fo:page-height="15.75cm" ' +
  'style:print-orientation="landscape" fo:margin-top="0cm" fo:margin-bottom="0cm" ' +
  'fo:margin-left="0cm" fo:margin-right="0cm"/>';

/** Strip characters that are not legal in XML 1.0 (C0 controls except tab/LF/CR, DEL, FFFE/FFFF). */
function stripInvalidXmlChars(value) {
  return String(value ?? '').replace(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]/g,
    ''
  );
}

/** Escape plain text for XML content/attribute values and strip invalid control chars. */
function escapeXmlText(value) {
  return stripInvalidXmlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Alias for escapeXmlText. */
const xmlEscape = escapeXmlText;

/**
 * Clean common inline Markdown markers while keeping readable text:
 * `**bold**`/`__bold__` → bold, `*italic*`/`_italic_` → italic, `` `code` ``
 * → code, `[text](url)` → `text (url)`, `![alt](url)` → `alt (url)`.
 */
function cleanInlineMarkdown(text) {
  let out = String(text ?? '');
  out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt, url) =>
    alt ? `${alt} (${url})` : url
  );
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');
  out = out.replace(/\*\*\*([^*]+)\*\*\*/g, '$1');
  out = out.replace(/\*\*([^*]+)\*\*/g, '$1');
  out = out.replace(/__([^_]+)__/g, '$1');
  out = out.replace(/`([^`]+)`/g, '$1');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2');
  out = out.replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1$2');
  return out.trim();
}

function normalizeMarkdownSource(markdown) {
  return markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function assertSlideLevel(slideLevel, fnName) {
  if (!Number.isInteger(slideLevel) || slideLevel < 1 || slideLevel > 6) {
    throw new RangeError(`${fnName}: slideLevel must be an integer between 1 and 6`);
  }
}

function assertMaxSlides(maxSlides, fnName) {
  if (!Number.isInteger(maxSlides) || maxSlides < 1) {
    throw new RangeError(`${fnName}: maxSlides must be a positive integer`);
  }
}

/** Match a fenced-code opening line (``` or ~~~, up to three spaces indent). */
function matchFenceOpen(line) {
  const match = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) {
    return null;
  }
  // CommonMark: a backtick fence's info string may not contain backticks.
  if (match[1][0] === '`' && match[2].includes('`')) {
    return null;
  }
  return { char: match[1][0], length: match[1].length };
}

/** True when the line closes the currently open fence. */
function isFenceClose(line, fence) {
  const match = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
  return Boolean(match && match[1][0] === fence.char && match[1].length >= fence.length);
}

/** Match an ATX heading and return its level plus cleaned heading text (without trailing #s). */
function matchHeadingLine(line) {
  const match = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
  if (!match) {
    return null;
  }
  return { level: match[1].length, text: match[2].replace(/\s+#+\s*$/, '').trim() };
}

function isThematicBreak(line) {
  return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function emptyContentBucket() {
  return { bullets: [], paragraphs: [], codeBlocks: [] };
}

function emptySlide() {
  return { title: '', bullets: [], paragraphs: [], codeBlocks: [] };
}

function bucketHasContent(bucket) {
  return bucket.bullets.length > 0 || bucket.paragraphs.length > 0 || bucket.codeBlocks.length > 0;
}

/**
 * Parse Markdown into presentation slides.
 *
 * Behavior:
 * - Headings of level `slideLevel` (default `##`) start a new slide.
 * - A leading `# ` heading before the first slide is the presentation title
 *   and is not emitted as a slide (use `extractPresentationTitle` to read it).
 *   Any other non-slide heading becomes paragraph text.
 * - Content before the first slide (bullets/paragraphs/code) becomes a first
 *   slide with an empty title, so it is never silently dropped.
 * - `- `, `* `, `+ ` and ordered `1. ` / `1) ` lines become bullets with their
 *   markers stripped; contiguous plain lines are joined into one paragraph;
 *   fenced code blocks (``` or ~~~) are captured verbatim with fences removed.
 * - Inline Markdown markers are simplified (`**x**` → x, `[t](u)` → `t (u)`).
 * - CRLF/CR line endings and a leading BOM are normalized.
 * - At most `maxSlides` slides are returned; parsing stops once the cap is hit.
 * - Empty or whitespace-only Markdown returns `[]`.
 *
 * @param {string} markdown Markdown source.
 * @param {{ slideLevel?: number, maxSlides?: number }} [options]
 * @returns {Array<{ title: string, bullets: string[], paragraphs: string[], codeBlocks: string[] }>}
 */
function parseMarkdownSlides(markdown, options = {}) {
  if (typeof markdown !== 'string') {
    throw new TypeError('parseMarkdownSlides: markdown must be a string');
  }
  const { slideLevel = 2, maxSlides = DEFAULT_MAX_SLIDES } = options || {};
  assertSlideLevel(slideLevel, 'parseMarkdownSlides');
  assertMaxSlides(maxSlides, 'parseMarkdownSlides');

  const source = normalizeMarkdownSource(markdown);
  if (source.trim() === '') {
    return [];
  }

  const lines = source.split('\n');
  const slides = [];
  let current = null;
  let preamble = emptyContentBucket();
  let seenSlide = false;
  let titleSkipped = false;
  let fence = null;
  let codeLines = [];
  let paragraphLines = [];

  const targetBucket = () => (current ? current : preamble);

  const flushParagraph = () => {
    if (paragraphLines.length === 0) {
      return;
    }
    const text = cleanInlineMarkdown(paragraphLines.join(' '));
    paragraphLines = [];
    if (text) {
      targetBucket().paragraphs.push(text);
    }
  };

  const addPreambleSlide = () => {
    if (!bucketHasContent(preamble) || slides.length >= maxSlides) {
      preamble = emptyContentBucket();
      return;
    }
    slides.push({ title: '', ...preamble });
    preamble = emptyContentBucket();
  };

  for (const line of lines) {
    if (fence) {
      if (isFenceClose(line, fence)) {
        if (codeLines.length > 0) {
          targetBucket().codeBlocks.push(codeLines.join('\n'));
        }
        codeLines = [];
        fence = null;
      } else {
        codeLines.push(line);
      }
      continue;
    }

    const fenceOpen = matchFenceOpen(line);
    if (fenceOpen) {
      flushParagraph();
      fence = fenceOpen;
      codeLines = [];
      continue;
    }

    if (line.trim() === '') {
      flushParagraph();
      continue;
    }

    const heading = matchHeadingLine(line);
    if (heading) {
      flushParagraph();
      const headingText = cleanInlineMarkdown(heading.text);
      if (heading.level === slideLevel) {
        if (!seenSlide) {
          addPreambleSlide();
          seenSlide = true;
        }
        if (slides.length >= maxSlides) {
          break;
        }
        current = {
          title: headingText,
          bullets: [],
          paragraphs: [],
          codeBlocks: [],
        };
        slides.push(current);
        continue;
      }
      if (!seenSlide && heading.level === 1 && !titleSkipped && slideLevel > 1) {
        titleSkipped = true;
        continue;
      }
      if (headingText) {
        targetBucket().paragraphs.push(headingText);
      }
      continue;
    }

    if (isThematicBreak(line)) {
      flushParagraph();
      continue;
    }

    const unordered = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (unordered) {
      flushParagraph();
      const bullet = cleanInlineMarkdown(unordered[1]);
      if (bullet) {
        targetBucket().bullets.push(bullet);
      }
      continue;
    }

    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ordered) {
      flushParagraph();
      const bullet = cleanInlineMarkdown(ordered[1]);
      if (bullet) {
        targetBucket().bullets.push(bullet);
      }
      continue;
    }

    paragraphLines.push(line.trim());
  }

  if (fence && codeLines.length > 0) {
    targetBucket().codeBlocks.push(codeLines.join('\n'));
  }
  flushParagraph();

  if (!seenSlide) {
    addPreambleSlide();
  }

  return slides;
}

/**
 * Extract the presentation title from the first level-1 heading (`# …`)
 * appearing before the first slide heading (`slideLevel`). Returns `''` when
 * no such heading exists or when `slideLevel` is 1.
 *
 * @param {string} markdown Markdown source.
 * @param {{ slideLevel?: number }} [options]
 * @returns {string}
 */
function extractPresentationTitle(markdown, options = {}) {
  if (typeof markdown !== 'string') {
    throw new TypeError('extractPresentationTitle: markdown must be a string');
  }
  const { slideLevel = 2 } = options || {};
  assertSlideLevel(slideLevel, 'extractPresentationTitle');

  const source = normalizeMarkdownSource(markdown);
  if (source.trim() === '') {
    return '';
  }

  let fence = null;
  for (const line of source.split('\n')) {
    if (fence) {
      if (isFenceClose(line, fence)) {
        fence = null;
      }
      continue;
    }
    const fenceOpen = matchFenceOpen(line);
    if (fenceOpen) {
      fence = fenceOpen;
      continue;
    }
    const heading = matchHeadingLine(line);
    if (!heading) {
      continue;
    }
    if (heading.level === slideLevel) {
      return '';
    }
    if (heading.level === 1) {
      return cleanInlineMarkdown(heading.text);
    }
  }
  return '';
}

function normalizeStringArray(value, label) {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} must be an array of strings`);
  }
  return value.map((item, index) => {
    if (typeof item !== 'string') {
      throw new TypeError(`${label}[${index}] must be a string`);
    }
    return item;
  });
}

function normalizeSlide(slide, index, fnName) {
  if (slide === null || typeof slide !== 'object' || Array.isArray(slide)) {
    throw new TypeError(`${fnName}: slides[${index}] must be an object`);
  }
  const title = slide.title === undefined || slide.title === null ? '' : slide.title;
  if (typeof title !== 'string') {
    throw new TypeError(`${fnName}: slides[${index}].title must be a string`);
  }
  return {
    title,
    bullets: normalizeStringArray(slide.bullets, `${fnName}: slides[${index}].bullets`),
    paragraphs: normalizeStringArray(slide.paragraphs, `${fnName}: slides[${index}].paragraphs`),
    codeBlocks: normalizeStringArray(slide.codeBlocks, `${fnName}: slides[${index}].codeBlocks`),
  };
}

function countSlideText(slides) {
  let total = 0;
  for (const slide of slides) {
    total += slide.title.length;
    for (const bullet of slide.bullets) {
      total += bullet.length;
    }
    for (const paragraph of slide.paragraphs) {
      total += paragraph.length;
    }
    for (const code of slide.codeBlocks) {
      total += code.length;
    }
  }
  return total;
}

function assertTextBudget(slides, fnName) {
  if (countSlideText(slides) > MAX_TOTAL_TEXT_CHARS) {
    throw new RangeError(
      `${fnName}: slide text exceeds the ${MAX_TOTAL_TEXT_CHARS}-character limit`
    );
  }
}

function normalizeSlideList(slides, fnName) {
  if (!Array.isArray(slides)) {
    throw new TypeError(`${fnName}: slides must be an array`);
  }
  if (slides.length > MAX_SLIDES) {
    throw new RangeError(`${fnName}: slides cannot exceed ${MAX_SLIDES} entries`);
  }
  const normalized = slides.map((slide, index) => normalizeSlide(slide, index, fnName));
  assertTextBudget(normalized, fnName);
  return normalized;
}

function resolveDate(value, fnName) {
  if (value === undefined || value === null) {
    return new Date();
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new TypeError(`${fnName}: date must be a valid Date`);
    }
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  throw new TypeError(`${fnName}: date must be a valid Date or parseable date value`);
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** Format a Date as an IST (Asia/Kolkata, +05:30) ISO 8601 timestamp. */
function formatIstIso(date) {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return (
    `${ist.getUTCFullYear()}-${pad2(ist.getUTCMonth() + 1)}-${pad2(ist.getUTCDate())}` +
    `T${pad2(ist.getUTCHours())}:${pad2(ist.getUTCMinutes())}:${pad2(ist.getUTCSeconds())}+05:30`
  );
}

/**
 * Validate and resolve all inputs for `buildOdp`.
 * - `slides` takes priority over `markdown` when provided (both still validated).
 * - `title` defaults to `extractPresentationTitle(markdown)` when omitted.
 * - Zero slides produce a single slide carrying the presentation title (or an
 *   empty slide when there is no title) so the package always has one page.
 * - Total text + metadata is capped at 2 MiB.
 */
function normalizePresentationInput(options) {
  const fnName = 'buildOdp';
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`${fnName}: options must be an object`);
  }
  const {
    markdown,
    slides,
    title,
    author = DEFAULT_AUTHOR,
    subject = '',
    date = new Date(),
    generator = DEFAULT_GENERATOR,
  } = options;

  if (markdown !== undefined && markdown !== null && typeof markdown !== 'string') {
    throw new TypeError(`${fnName}: markdown must be a string`);
  }
  if (title !== undefined && title !== null && typeof title !== 'string') {
    throw new TypeError(`${fnName}: title must be a string`);
  }
  for (const [field, value] of [
    ['author', author],
    ['subject', subject],
    ['generator', generator],
  ]) {
    if (typeof value !== 'string') {
      throw new TypeError(`${fnName}: ${field} must be a string`);
    }
  }

  let resolvedSlides;
  if (slides !== undefined && slides !== null) {
    resolvedSlides = normalizeSlideList(slides, fnName);
  } else if (typeof markdown === 'string') {
    resolvedSlides = parseMarkdownSlides(markdown);
  } else {
    resolvedSlides = [];
  }

  let resolvedTitle = title;
  if (resolvedTitle === undefined || resolvedTitle === null) {
    resolvedTitle = typeof markdown === 'string' ? extractPresentationTitle(markdown) : '';
  }

  const resolvedDate = resolveDate(date, fnName);

  if (resolvedSlides.length === 0) {
    resolvedSlides = [{ title: resolvedTitle, ...emptyContentBucket() }];
  }

  const totalChars =
    countSlideText(resolvedSlides) +
    resolvedTitle.length +
    author.length +
    subject.length +
    generator.length;
  if (totalChars > MAX_TOTAL_TEXT_CHARS) {
    throw new RangeError(
      `${fnName}: presentation text exceeds the ${MAX_TOTAL_TEXT_CHARS}-character limit`
    );
  }

  return {
    slides: resolvedSlides,
    title: resolvedTitle,
    author,
    subject,
    date: resolvedDate,
    generator,
  };
}

/** Escape text and encode newlines as `<text:line-break/>` for a `<text:p>`. */
function escapeParagraphContent(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => escapeXmlText(line))
    .join('<text:line-break/>');
}

function renderSlideXml(slide, index) {
  const pageName = `Slide ${index + 1}`;
  const parts = [
    `<draw:page draw:name="${pageName}" draw:style-name="dp1" draw:master-page-name="Default">`,
  ];

  if (slide.title) {
    parts.push(
      '<draw:frame presentation:class="title" presentation:style-name="pr1" ' +
        'draw:layer="layout" svg:x="2cm" svg:y="1cm" svg:width="24cm" svg:height="2.5cm">' +
        `<draw:text-box><text:p>${escapeParagraphContent(slide.title)}</text:p></draw:text-box>` +
        '</draw:frame>'
    );
  }

  parts.push(
    '<draw:frame presentation:class="outline" presentation:style-name="pr2" ' +
      'draw:layer="layout" svg:x="2cm" svg:y="4cm" svg:width="24cm" svg:height="10cm">' +
      '<draw:text-box>'
  );

  if (slide.bullets.length > 0) {
    parts.push('<text:list>');
    for (const bullet of slide.bullets) {
      parts.push(
        `<text:list-item><text:p>${escapeParagraphContent(bullet)}</text:p></text:list-item>`
      );
    }
    parts.push('</text:list>');
  }

  for (const paragraph of slide.paragraphs) {
    parts.push(`<text:p>${escapeParagraphContent(paragraph)}</text:p>`);
  }

  for (const code of slide.codeBlocks) {
    parts.push(`<text:p text:style-name="PCode">${escapeParagraphContent(code)}</text:p>`);
  }

  parts.push('</draw:text-box></draw:frame>');
  parts.push('</draw:page>');
  return parts.join('');
}

function renderContentXml(slides) {
  return (
    XML_DECLARATION +
    `<office:document-content ${ODF_NAMESPACES} office:version="1.3">` +
    FONT_FACE_DECLS +
    '<office:automatic-styles>' +
    '<style:style style:name="dp1" style:family="drawing-page">' +
    '<style:drawing-page-properties presentation:background-visible="true" ' +
    'presentation:background-objects-visible="true"/>' +
    '</style:style>' +
    '<style:style style:name="pr1" style:family="presentation">' +
    '<style:paragraph-properties fo:text-align="center"/>' +
    '<style:text-properties style:font-name="Inter" fo:font-size="32pt" ' +
    'fo:font-weight="bold" fo:color="#1C1917"/>' +
    '</style:style>' +
    '<style:style style:name="pr2" style:family="presentation">' +
    '<style:paragraph-properties fo:text-align="start"/>' +
    '<style:text-properties style:font-name="Inter" fo:font-size="20pt" fo:color="#1C1917"/>' +
    '</style:style>' +
    `<style:page-layout style:name="pm1">${PAGE_LAYOUT_PROPERTIES}</style:page-layout>` +
    '</office:automatic-styles>' +
    '<office:body><office:presentation>' +
    slides.map((slide, index) => renderSlideXml(slide, index)).join('') +
    '</office:presentation></office:body>' +
    '</office:document-content>'
  );
}

/**
 * Build content.xml for the given slides. Empty slide arrays still emit a
 * single empty page so the document stays valid on its own.
 *
 * @param {{ slides?: Array<object> }} [options]
 * @returns {string}
 */
function buildContentXml(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('buildContentXml: options must be an object');
  }
  const rawSlides = options.slides === undefined ? [] : options.slides;
  const slides = normalizeSlideList(rawSlides, 'buildContentXml');
  const pages = slides.length > 0 ? slides : [emptySlide()];
  return renderContentXml(pages);
}

/** Build styles.xml: default paragraph styles, monospace code style, page layout and master page. */
function buildStylesXml() {
  return (
    XML_DECLARATION +
    `<office:document-styles ${ODF_NAMESPACES} office:version="1.3">` +
    FONT_FACE_DECLS +
    '<office:styles>' +
    '<style:default-style style:family="paragraph">' +
    '<style:paragraph-properties fo:line-height="100%" fo:margin-top="0cm" ' +
    'fo:margin-bottom="0.25cm"/>' +
    '<style:text-properties style:font-name="Inter" fo:font-family="Inter" ' +
    'style:font-family-generic="swiss" style:font-pitch="variable" ' +
    'fo:font-size="20pt" fo:color="#1C1917"/>' +
    '</style:default-style>' +
    '<style:default-style style:family="graphic">' +
    '<style:graphic-properties draw:stroke="none" draw:fill="none" ' +
    'style:run-through="foreground" style:wrap="none" style:vertical-pos="top" ' +
    'style:vertical-rel="baseline"/>' +
    '</style:default-style>' +
    '<style:style style:name="Standard" style:family="paragraph" style:class="text"/>' +
    '<style:style style:name="Outline" style:family="paragraph" ' +
    'style:parent-style-name="Standard" style:class="extra">' +
    '<style:paragraph-properties fo:margin-top="0.25cm" fo:margin-bottom="0.25cm"/>' +
    '</style:style>' +
    '<style:style style:name="PCode" style:family="paragraph" ' +
    'style:parent-style-name="Standard">' +
    '<style:text-properties style:font-name="Liberation Mono" ' +
    'fo:font-family="Liberation Mono" style:font-family-generic="modern" ' +
    'style:font-pitch="fixed" fo:font-size="12pt" fo:color="#1C1917"/>' +
    '</style:style>' +
    '</office:styles>' +
    '<office:automatic-styles>' +
    `<style:page-layout style:name="pm1">${PAGE_LAYOUT_PROPERTIES}</style:page-layout>` +
    '</office:automatic-styles>' +
    '<office:master-styles>' +
    '<style:master-page style:name="Default" style:page-layout-name="pm1"/>' +
    '</office:master-styles>' +
    '</office:document-styles>'
  );
}

/**
 * Build meta.xml with Dublin Core metadata and an IST (+05:30) ISO date.
 *
 * @param {{ title?: string, author?: string, subject?: string, date?: Date|string|number, generator?: string }} [options]
 * @returns {string}
 */
function buildMetaXml(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('buildMetaXml: options must be an object');
  }
  const {
    title = '',
    author = DEFAULT_AUTHOR,
    subject = '',
    date,
    generator = DEFAULT_GENERATOR,
  } = options;
  for (const [field, value] of [
    ['title', title],
    ['author', author],
    ['subject', subject],
    ['generator', generator],
  ]) {
    if (typeof value !== 'string') {
      throw new TypeError(`buildMetaXml: ${field} must be a string`);
    }
  }
  const iso = formatIstIso(resolveDate(date, 'buildMetaXml'));

  return (
    XML_DECLARATION +
    '<office:document-meta ' +
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
    'xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:xlink="http://www.w3.org/1999/xlink" ' +
    'office:version="1.3">' +
    '<office:meta>' +
    `<meta:generator>${escapeXmlText(generator)}</meta:generator>` +
    `<dc:title>${escapeXmlText(title)}</dc:title>` +
    `<dc:creator>${escapeXmlText(author)}</dc:creator>` +
    `<meta:initial-creator>${escapeXmlText(author)}</meta:initial-creator>` +
    `<dc:subject>${escapeXmlText(subject)}</dc:subject>` +
    `<meta:creation-date>${iso}</meta:creation-date>` +
    `<dc:date>${iso}</dc:date>` +
    '</office:meta>' +
    '</office:document-meta>'
  );
}

/** Build META-INF/manifest.xml for the package parts. */
function buildManifestXml() {
  const entry = (fullPath, mediaType, versionAttr = '') =>
    `<manifest:file-entry manifest:full-path="${fullPath}"${versionAttr} ` +
    `manifest:media-type="${mediaType}"/>`;
  return (
    XML_DECLARATION +
    '<manifest:manifest ' +
    'xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" ' +
    'manifest:version="1.3">' +
    entry('/', MIMETYPE, ' manifest:version="1.3"') +
    entry('content.xml', 'text/xml') +
    entry('styles.xml', 'text/xml') +
    entry('meta.xml', 'text/xml') +
    entry('settings.xml', 'text/xml') +
    '</manifest:manifest>'
  );
}

/** Build a minimal settings.xml document. */
function buildSettingsXml() {
  return (
    XML_DECLARATION +
    '<office:document-settings ' +
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
    'xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0" ' +
    'xmlns:ooo="http://openoffice.org/2004/office" ' +
    'office:version="1.3">' +
    '<office:settings>' +
    '<config:config-item-set config:name="ooo:configuration-settings">' +
    '<config:config-item config:name="EmbedFonts" config:type="boolean">false' +
    '</config:config-item>' +
    '</config:config-item-set>' +
    '</office:settings>' +
    '</office:document-settings>'
  );
}

async function renderOdpBuffer(presentation) {
  const { slides, title, author, subject, date, generator } = presentation;
  const zip = new JSZip();
  // ODF requires mimetype to be the first entry and stored uncompressed.
  zip.file('mimetype', MIMETYPE, { compression: 'STORE' });
  zip.file('META-INF/manifest.xml', buildManifestXml());
  zip.file('content.xml', buildContentXml({ slides }));
  zip.file('styles.xml', buildStylesXml());
  zip.file('meta.xml', buildMetaXml({ title, author, subject, date, generator }));
  zip.file('settings.xml', buildSettingsXml());
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

/**
 * Build an .odp presentation entirely in memory.
 *
 * @param {object} [options]
 * @param {string} [options.markdown] Markdown to parse into slides when `slides` is absent.
 * @param {Array<{title?: string, bullets?: string[], paragraphs?: string[], codeBlocks?: string[]}>} [options.slides] Pre-parsed slides (takes priority over `markdown`).
 * @param {string} [options.title] Presentation title (defaults to the leading `# ` heading when `markdown` is given).
 * @param {string} [options.author='ConcreteInfo']
 * @param {string} [options.subject='']
 * @param {Date|string|number} [options.date=new Date()] Metadata timestamp (normalized to IST +05:30 ISO).
 * @param {string} [options.generator='MarkdownConverter']
 * @returns {Promise<Buffer>} ODP zip bytes.
 */
async function buildOdp(options = {}) {
  const presentation = normalizePresentationInput(options);
  return renderOdpBuffer(presentation);
}

async function writeOutputFile(fsImpl, filePath, data) {
  if (fsImpl.promises && typeof fsImpl.promises.writeFile === 'function') {
    await fsImpl.promises.writeFile(filePath, data);
    return;
  }
  if (typeof fsImpl.writeFile === 'function') {
    await new Promise((resolve, reject) => {
      fsImpl.writeFile(filePath, data, (error) => (error ? reject(error) : resolve()));
    });
    return;
  }
  throw new TypeError('exportOdpFile: fsImpl.writeFile is required');
}

/**
 * Build an .odp presentation and write it to disk.
 *
 * Parent directories are not created; I/O errors propagate as rejections.
 * Invalid arguments throw clear TypeErrors/RangeErrors via `buildOdp`.
 *
 * @param {object} options Same as `buildOdp` plus `outputPath`.
 * @param {string} options.outputPath Destination file path (non-empty string).
 * @param {{ fsImpl?: object, pathImpl?: object }} [deps]
 * @returns {Promise<{ success: true, outputPath: string, slides: number, bytes: number }>}
 */
async function exportOdpFile(options, { fsImpl = require('fs'), pathImpl = require('path') } = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('exportOdpFile: options must be an object');
  }
  const { outputPath } = options;
  if (typeof outputPath !== 'string' || outputPath.trim() === '') {
    throw new TypeError('exportOdpFile: outputPath must be a non-empty string');
  }
  if (
    !fsImpl ||
    (typeof fsImpl.writeFile !== 'function' &&
      !(fsImpl.promises && typeof fsImpl.promises.writeFile === 'function'))
  ) {
    throw new TypeError('exportOdpFile: fsImpl.writeFile is required');
  }

  const presentation = normalizePresentationInput(options);
  const buffer = await renderOdpBuffer(presentation);
  const targetPath =
    pathImpl && typeof pathImpl.resolve === 'function' ? pathImpl.resolve(outputPath) : outputPath;
  await writeOutputFile(fsImpl, targetPath, buffer);

  return {
    success: true,
    outputPath,
    slides: presentation.slides.length,
    bytes: buffer.length,
  };
}

module.exports = {
  MIMETYPE,
  MAX_TOTAL_TEXT_CHARS,
  MAX_SLIDES,
  parseMarkdownSlides,
  extractPresentationTitle,
  escapeXmlText,
  xmlEscape,
  buildOdp,
  exportOdpFile,
  buildContentXml,
  buildStylesXml,
  buildMetaXml,
  buildManifestXml,
  buildSettingsXml,
};

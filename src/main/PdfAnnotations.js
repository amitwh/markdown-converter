/**
 * PDF Annotations, Visible Signatures & Redaction Module
 *
 * Pure main-process module (no Electron imports). Low-level functions accept
 * PDF bytes (`Buffer | Uint8Array`), throw `Error` on invalid input, and return
 * the updated PDF as `Uint8Array`. File-IO wrappers (`applyAnnotations`,
 * `redactPdfFile`) validate paths, read/write files, and return
 * `{ success, ... }` / `{ success: false, error }` objects following the
 * PDFOperations.js convention.
 *
 * Coordinate system: all `x`/`y`/`width`/`height` values are PDF user-space
 * points (1/72 inch) matching pdf-lib page coordinates — origin is BOTTOM-LEFT,
 * so `y` is measured upward from the bottom edge of the page. This differs from
 * screen/UI coordinates (top-left origin); callers must convert before calling.
 *
 * Doc-wide caveats:
 *  - Annotations are written as real PDF annotation dictionaries under each
 *    page's `/Annots` array, so `listAnnotations` sees them again.
 *  - `addSignatureImage` draws a VISIBLE signature image with a text label. It
 *    is NOT a cryptographic digital signature (no certificate, PKI or signature
 *    dictionary is created).
 *  - True redaction requires poppler's `pdftoppm` plus `sharp`; without them the
 *    module falls back to painting an opaque rectangle and reports that
 *    honestly through `canRasterizeRedaction` / `redactPdfFile`.
 *
 * @module PdfAnnotations
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const {
  PDFDocument,
  PDFName,
  PDFString,
  PDFHexString,
  StandardFonts,
  rgb,
} = require('@cantoo/pdf-lib');

const MAX_PDF_BYTES = 50 * 1024 * 1024; // 50 MB (matches main.js file limit)
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB signature image cap
const MAX_TEXT_LENGTH = 2000;
const RASTER_DPI = 150;

// ---------------------------------------------------------------------------
// Generic validation / conversion helpers
// ---------------------------------------------------------------------------

function asPdfBytes(pdfBytes) {
  if (!(pdfBytes instanceof Uint8Array)) {
    throw new Error('pdfBytes must be a Buffer or Uint8Array');
  }
  if (pdfBytes.length === 0) {
    throw new Error('pdfBytes must not be empty');
  }
  return pdfBytes;
}

function assertFiniteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${name} must be a finite number`);
  }
  return value;
}

function assertPositiveNumber(value, name) {
  assertFiniteNumber(value, name);
  if (value <= 0) {
    throw new Error(`${name} must be greater than 0`);
  }
  return value;
}

function assertRect({ x, y, width, height }) {
  assertFiniteNumber(x, 'x');
  assertFiniteNumber(y, 'y');
  assertPositiveNumber(width, 'width');
  assertPositiveNumber(height, 'height');
}

function validatePageNumber(page, pageCount) {
  if (!Number.isInteger(page) || page < 1 || page > pageCount) {
    throw new Error(
      `Invalid page ${page}: expected an integer between 1 and ${pageCount}`
    );
  }
}

function getPageOrThrow(pdf, page) {
  validatePageNumber(page, pdf.getPageCount());
  return pdf.getPage(page - 1);
}

function validateOptionalString(value, name, fallback = '') {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string') {
    throw new Error(`${name} must be a string`);
  }
  return value;
}

function validateContents(contents, { required, name = 'contents' } = {}) {
  if (contents === undefined || contents === null) {
    if (required) throw new Error(`${name} is required`);
    return '';
  }
  if (typeof contents !== 'string') {
    throw new Error(`${name} must be a string`);
  }
  if (required && contents.trim() === '') {
    throw new Error(`${name} must not be empty`);
  }
  if (contents.length > MAX_TEXT_LENGTH) {
    throw new Error(`${name} exceeds the ${MAX_TEXT_LENGTH}-character limit`);
  }
  return contents;
}

function parseHexColor(hex, name = 'color') {
  if (typeof hex !== 'string') {
    throw new Error(`${name} must be a 6-digit hex color string like #e5461f`);
  }
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) {
    throw new Error(`${name} must be a 6-digit hex color string like #e5461f`);
  }
  const int = parseInt(match[1], 16);
  return {
    r: ((int >> 16) & 0xff) / 255,
    g: ((int >> 8) & 0xff) / 255,
    b: (int & 0xff) / 255,
  };
}

/** Create a PDF text string; uses UTF-16 hex string when non-ASCII so Unicode survives. */
function pdfText(value) {
  const text = value === undefined || value === null ? '' : String(value);
  return /^[\x20-\x7e]*$/.test(text) ? PDFString.of(text) : PDFHexString.fromText(text);
}

function decodePdfText(context, object) {
  if (object === undefined || object === null) return '';
  const value = context.lookup(object);
  if (value === undefined || value === null) return '';
  if (typeof value.decodeText === 'function') {
    try {
      return value.decodeText();
    } catch {
      return String(value);
    }
  }
  if (typeof value.asString === 'function') {
    return String(value.asString()).replace(/^\//, '');
  }
  return String(value);
}

function normalizePdfName(value) {
  return String(value || '').replace(/^\//, '');
}

// ---------------------------------------------------------------------------
// Annotation dictionary helpers
// ---------------------------------------------------------------------------

/**
 * Return the page's /Annots array as a PDFArray, creating it when absent.
 * Mutating a looked-up array (even when stored via an indirect reference)
 * persists on save.
 */
function ensureAnnotsArray(pdf, page) {
  const raw = page.node.get(PDFName.of('Annots'));
  if (!raw) {
    const annots = pdf.context.obj([]);
    page.node.set(PDFName.of('Annots'), annots);
    return annots;
  }
  const annots = pdf.context.lookup(raw);
  if (!annots || typeof annots.asArray !== 'function') {
    throw new Error('Page /Annots entry is not a valid annotation array');
  }
  return annots;
}

function lookUpAnnotsArray(pdf, page) {
  const raw = page.node.get(PDFName.of('Annots'));
  if (!raw) return null;
  const annots = pdf.context.lookup(raw);
  if (!annots || typeof annots.asArray !== 'function') return null;
  return annots;
}

function appendAnnotation(pdf, page, annotationDict) {
  const annots = ensureAnnotsArray(pdf, page);
  const ref = pdf.context.register(annotationDict);
  annots.push(ref);
}

/**
 * Collect annotation entries in document order, skipping `/Link` annotations
 * (they are navigation links, not document markup). The order and per-page
 * filtering here is the exact ordering used by `listAnnotations` and by
 * `deleteAnnotation`'s `index`.
 */
function collectAnnotationEntries(pdf) {
  const entries = [];
  const pageCount = pdf.getPageCount();
  for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
    const annots = lookUpAnnotsArray(pdf, pdf.getPage(pageIndex));
    if (!annots) continue;
    const rawEntries = annots.asArray();
    rawEntries.forEach((rawEntry, rawIndex) => {
      const dict = pdf.context.lookup(rawEntry);
      if (!dict || typeof dict.keys !== 'function' || typeof dict.get !== 'function') {
        return;
      }
      const subtype = normalizePdfName(decodePdfText(pdf.context, dict.get(PDFName.of('Subtype'))));
      if (subtype === 'Link') return;
      entries.push({
        page: pageIndex + 1,
        pageIndex,
        rawIndex,
        dict,
        subtype,
      });
    });
  }
  return entries;
}

function mapAnnotationType(subtype) {
  if (subtype === 'Text') return 'note';
  if (subtype === 'Highlight') return 'highlight';
  if (subtype === 'Underline') return 'underline';
  return 'other';
}

function readRect(ctx, dict) {
  const rectObj = dict.get(PDFName.of('Rect'));
  if (!rectObj) return [0, 0, 0, 0];
  const rect = ctx.lookup(rectObj);
  if (!rect || typeof rect.asArray !== 'function') return [0, 0, 0, 0];
  const nums = rect
    .asArray()
    .map((item) => {
      const value = ctx.lookup(item);
      if (value && typeof value.asNumber === 'function') return value.asNumber();
      return Number(String(value));
    })
    .filter((n) => Number.isFinite(n));
  if (nums.length < 4) return [0, 0, 0, 0];
  const minX = Math.min(nums[0], nums[2]);
  const minY = Math.min(nums[1], nums[3]);
  const width = Math.abs(nums[2] - nums[0]);
  const height = Math.abs(nums[3] - nums[1]);
  return [minX, minY, width, height];
}

// ---------------------------------------------------------------------------
// 1. listAnnotations
// ---------------------------------------------------------------------------

/**
 * List annotations across all pages.
 *
 * @param {Buffer|Uint8Array} pdfBytes PDF file bytes
 * @returns {Promise<Array<{page: number, type: 'note'|'highlight'|'underline'|'other', contents: string, author: string, rect: [number, number, number, number]}>>}
 *   `page` is 1-based; `rect` is `[x, y, width, height]` in PDF points with a
 *   bottom-left origin. `/Link` annotations are skipped; `/Text` maps to
 *   `note`, `/Highlight` to `highlight`, `/Underline` to `underline`; `/Square`,
 *   `/FreeText` and any other annotation subtype map to `other`.
 */
async function listAnnotations(pdfBytes) {
  const bytes = asPdfBytes(pdfBytes);
  const pdf = await PDFDocument.load(bytes);
  return collectAnnotationEntries(pdf).map((entry) => ({
    page: entry.page,
    type: mapAnnotationType(entry.subtype),
    contents: decodePdfText(pdf.context, entry.dict.get(PDFName.of('Contents'))),
    author: decodePdfText(pdf.context, entry.dict.get(PDFName.of('T'))),
    rect: readRect(pdf.context, entry.dict),
  }));
}

// ---------------------------------------------------------------------------
// 2. addStickyNote
// ---------------------------------------------------------------------------

/**
 * Add a PDF `/Text` (sticky-note) annotation to a 1-based page.
 *
 * @param {Buffer|Uint8Array} pdfBytes PDF file bytes
 * @param {{page: number, x: number, y: number, width?: number, height?: number,
 *          contents: string, author?: string, color?: string}} options
 *   `x`/`y` are PDF points from the page's bottom-left corner; width/height
 *   default to 24. `contents` is required, non-empty and capped at 2000 chars.
 * @returns {Promise<Uint8Array>} updated PDF bytes
 */
async function addStickyNote(pdfBytes, options = {}) {
  const bytes = asPdfBytes(pdfBytes);
  const {
    page,
    x,
    y,
    width = 24,
    height = 24,
    contents,
    author,
    color = '#e5461f',
  } = options || {};

  const contentsText = validateContents(contents, { required: true });
  const authorText = validateOptionalString(author, 'author', '');
  const rectWidth = assertPositiveNumber(width, 'width');
  const rectHeight = assertPositiveNumber(height, 'height');
  assertFiniteNumber(x, 'x');
  assertFiniteNumber(y, 'y');
  const parsedColor = parseHexColor(color, 'color');

  const pdf = await PDFDocument.load(bytes);
  const targetPage = getPageOrThrow(pdf, page);

  const annotation = pdf.context.obj({
    Type: 'Annot',
    Subtype: 'Text',
    Rect: [x, y, x + rectWidth, y + rectHeight],
    Contents: pdfText(contentsText),
    T: pdfText(authorText),
    C: [parsedColor.r, parsedColor.g, parsedColor.b],
    F: 4,
    Name: 'Comment',
    Open: false,
  });
  appendAnnotation(pdf, targetPage, annotation);

  return pdf.save();
}

// ---------------------------------------------------------------------------
// 3. addHighlight (highlight / underline)
// ---------------------------------------------------------------------------

/**
 * Add a real `/Highlight` or `/Underline` markup annotation covering a rect.
 *
 * @param {Buffer|Uint8Array} pdfBytes PDF file bytes
 * @param {{page: number, x: number, y: number, width: number, height: number,
 *          type?: 'highlight'|'underline', contents?: string, author?: string,
 *          color?: string}} options
 *   `x`/`y` are PDF points from the bottom-left; QuadPoints are ordered
 *   upper-left, upper-right, lower-left, lower-right per the PDF spec.
 * @returns {Promise<Uint8Array>} updated PDF bytes
 */
async function addHighlight(pdfBytes, options = {}) {
  const bytes = asPdfBytes(pdfBytes);
  const {
    page,
    x,
    y,
    width,
    height,
    type = 'highlight',
    contents,
    author,
    color = '#ffd54a',
  } = options || {};

  if (type !== 'highlight' && type !== 'underline') {
    throw new Error('type must be "highlight" or "underline"');
  }
  assertRect({ x, y, width, height });
  const contentsText = validateContents(contents, { required: false });
  const authorText = validateOptionalString(author, 'author', '');
  const parsedColor = parseHexColor(color, 'color');

  const pdf = await PDFDocument.load(bytes);
  const targetPage = getPageOrThrow(pdf, page);

  const x1 = x;
  const x2 = x + width;
  const yBottom = y;
  const yTop = y + height;

  const fields = {
    Type: 'Annot',
    Subtype: type === 'underline' ? 'Underline' : 'Highlight',
    Rect: [x1, yBottom, x2, yTop],
    QuadPoints: [x1, yTop, x2, yTop, x1, yBottom, x2, yBottom],
    C: [parsedColor.r, parsedColor.g, parsedColor.b],
    T: pdfText(authorText),
    F: 4,
  };
  if (type === 'highlight') {
    fields.CA = 0.4;
  }
  if (contentsText.trim() !== '') {
    fields.Contents = pdfText(contentsText);
  }

  const annotation = pdf.context.obj(fields);
  appendAnnotation(pdf, targetPage, annotation);

  return pdf.save();
}

// ---------------------------------------------------------------------------
// 4. deleteAnnotation
// ---------------------------------------------------------------------------

/**
 * Delete one annotation from a page.
 *
 * Index semantics: `index` is 0-based within the annotation list for `page`
 * as returned by `listAnnotations` (i.e. in raw `/Annots` order with `/Link`
 * entries skipped). The raw array position is resolved internally so deleting
 * works even when links precede the target annotation.
 *
 * @param {Buffer|Uint8Array} pdfBytes PDF file bytes
 * @param {{page: number, index: number}} options
 * @returns {Promise<Uint8Array>} updated PDF bytes
 */
async function deleteAnnotation(pdfBytes, options = {}) {
  const bytes = asPdfBytes(pdfBytes);
  const { page, index } = options || {};

  const pdf = await PDFDocument.load(bytes);
  validatePageNumber(page, pdf.getPageCount());
  const pageEntries = collectAnnotationEntries(pdf).filter((entry) => entry.page === page);
  if (!Number.isInteger(index) || index < 0 || index >= pageEntries.length) {
    throw new Error(
      `Invalid annotation index ${index} on page ${page}: page has ${pageEntries.length} annotation(s)`
    );
  }

  const target = pageEntries[index];
  const targetPage = pdf.getPage(page - 1);
  const annots = lookUpAnnotsArray(pdf, targetPage);
  const keep = annots.asArray().filter((_, rawIndex) => rawIndex !== target.rawIndex);
  if (keep.length === 0) {
    targetPage.node.delete(PDFName.of('Annots'));
  } else {
    targetPage.node.set(PDFName.of('Annots'), pdf.context.obj(keep));
  }

  return pdf.save();
}

// ---------------------------------------------------------------------------
// 5. addSignatureImage (visible signature — NOT cryptographic)
// ---------------------------------------------------------------------------

function detectImageType(imageBytes, declaredType) {
  const bytes = imageBytes;
  const isPng =
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

  let declared = null;
  if (declaredType !== undefined && declaredType !== null && declaredType !== '') {
    if (typeof declaredType !== 'string') {
      throw new Error('imageType must be "png" or "jpg"');
    }
    const normalized = declaredType.toLowerCase();
    if (normalized === 'png') declared = 'png';
    else if (normalized === 'jpg' || normalized === 'jpeg') declared = 'jpg';
    else throw new Error('imageType must be "png" or "jpg"');
  }

  if (!isPng && !isJpeg) {
    throw new Error('imageBytes is not a valid PNG or JPEG image');
  }
  const actual = isPng ? 'png' : 'jpg';
  if (declared && declared !== actual) {
    throw new Error(`imageBytes does not match declared imageType "${declaredType}"`);
  }
  return actual;
}

function formatIstDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(date);
  const get = (type) => {
    const found = parts.find((part) => part.type === type);
    return found ? found.value : '';
  };
  return `${get('day')}/${get('month')}/${get('year')}`;
}

function sanitizeForStandardFont(text, font) {
  const supported =
    typeof font.getCharacterSet === 'function' ? new Set(font.getCharacterSet()) : null;
  return Array.from(text)
    .map((ch) => {
      const code = ch.codePointAt(0);
      if (code < 0x20) return ' ';
      if (supported && !supported.has(code)) return '?';
      if (!supported && code > 0xff) return '?';
      return ch;
    })
    .join('');
}

/**
 * Add a visible signature image plus a text label beneath it.
 *
 * IMPORTANT: this is a VISIBLE signature image (e.g. a scan of a wet
 * signature), NOT a cryptographic/digital signature. It provides no identity
 * verification, tamper evidence or certificate chain.
 *
 * @param {Buffer|Uint8Array} pdfBytes PDF file bytes
 * @param {{page: number, x: number, y: number, width: number, height: number,
 *          imageBytes: Buffer|Uint8Array, imageType?: 'png'|'jpg',
 *          signer?: string, label?: string, date?: string}} options
 *   `date` is an optional pre-formatted date string (defaults to today in IST
 *   as DD/MM/YYYY) so callers/tests can make the output deterministic.
 *   `imageType` is inferred from magic bytes when omitted and validated against
 *   the magic bytes when provided.
 * @returns {Promise<Uint8Array>} updated PDF bytes
 */
async function addSignatureImage(pdfBytes, options = {}) {
  const bytes = asPdfBytes(pdfBytes);
  const {
    page,
    x,
    y,
    width,
    height,
    imageBytes,
    imageType,
    signer,
    label = 'Digitally signed by',
    date,
  } = options || {};

  assertRect({ x, y, width, height });

  if (!(imageBytes instanceof Uint8Array)) {
    throw new Error('imageBytes must be a Buffer or Uint8Array');
  }
  if (imageBytes.length === 0) {
    throw new Error('imageBytes must not be empty');
  }
  if (imageBytes.length > MAX_IMAGE_BYTES) {
    throw new Error(`Signature image exceeds the ${MAX_IMAGE_BYTES / (1024 * 1024)} MB limit`);
  }
  const resolvedType = detectImageType(imageBytes, imageType);

  const signerText = validateOptionalString(signer, 'signer', '');
  const labelText = validateOptionalString(label, 'label', 'Digitally signed by');
  let dateText = date;
  if (dateText === undefined || dateText === null || dateText === '') {
    dateText = formatIstDate();
  } else if (typeof dateText !== 'string') {
    throw new Error('date must be a string');
  }

  const pdf = await PDFDocument.load(bytes);
  const targetPage = getPageOrThrow(pdf, page);

  let image;
  if (resolvedType === 'png') {
    image = await pdf.embedPng(imageBytes);
  } else {
    image = await pdf.embedJpg(imageBytes);
  }
  if (!image || !image.width || !image.height) {
    throw new Error('Signature image has zero dimensions');
  }

  targetPage.drawImage(image, { x, y, width, height });

  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const base = [labelText.trim(), signerText.trim()].filter(Boolean).join(' ');
  const caption = base ? `${base} on ${dateText}` : `Digitally signed on ${dateText}`;
  const safeCaption = sanitizeForStandardFont(caption, font);
  const captionY = y - 14 >= 2 ? y - 14 : y + height + 4;
  targetPage.drawText(safeCaption, {
    x,
    y: captionY,
    size: 10,
    font,
    color: rgb(0, 0, 0),
  });

  return pdf.save();
}

// ---------------------------------------------------------------------------
// 6. Redaction (opaque cover + best-effort true removal via page rasterization)
// ---------------------------------------------------------------------------

function loadSharp() {
  return require('sharp');
}

/**
 * Run an execFile-style command (cmd, args, opts, callback) as a Promise.
 */
function runCommand(runner, command, args, commandOptions) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (error, stdout, stderr) => {
      if (settled) return;
      settled = true;
      if (error) {
        error.stderr = stderr;
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    };
    try {
      runner(command, args, commandOptions, done);
    } catch (error) {
      done(error, '', '');
    }
  });
}

/**
 * Probe whether `pdftoppm` and `sharp` are usable for true redaction.
 * @returns {Promise<{available: boolean, pdftoppm: boolean, sharpFn: Function|null, reason: string|null}>}
 */
async function detectRasterTools(options = {}) {
  const runner = options.execFileImpl || execFile;
  let sharpFn = null;
  let sharpReason = null;
  if (options.sharp === false || options.sharp === null) {
    sharpReason = 'sharp is not available';
  } else if (typeof options.sharp === 'function') {
    sharpFn = options.sharp;
  } else {
    try {
      sharpFn = loadSharp();
    } catch (error) {
      sharpReason = `sharp could not be loaded: ${error.message}`;
    }
  }

  let sharpOk = false;
  if (sharpFn) {
    try {
      await sharpFn({
        create: { width: 1, height: 1, channels: 3, background: { r: 255, g: 255, b: 255 } },
      })
        .png()
        .toBuffer();
      sharpOk = true;
    } catch (error) {
      sharpReason = `sharp probe failed: ${error.message}`;
    }
  }

  let pdftoppmOk = false;
  let pdftoppmReason = null;
  try {
    await runCommand(runner, 'pdftoppm', ['-v'], { maxBuffer: 1024 * 1024 });
    pdftoppmOk = true;
  } catch (error) {
    pdftoppmReason =
      error && error.code === 'ENOENT'
        ? 'pdftoppm (poppler) is not installed or not on PATH'
        : `pdftoppm (poppler) is not available${error && error.message ? `: ${error.message}` : ''}`;
  }

  const available = sharpOk && pdftoppmOk;
  let reason = null;
  if (!available) {
    if (!sharpOk && !pdftoppmOk) {
      reason = `${pdftoppmReason || 'pdftoppm unavailable'}; ${sharpReason || 'sharp unavailable'}`;
    } else if (!pdftoppmOk) {
      reason = pdftoppmReason;
    } else {
      reason = sharpReason || 'sharp unavailable';
    }
  }
  return { available, pdftoppm: pdftoppmOk, sharpFn: sharpOk ? sharpFn : null, reason };
}

/**
 * Check whether true redaction (single-page rasterization via poppler
 * `pdftoppm` + `sharp`) is available in this environment.
 *
 * @param {{execFileImpl?: Function, sharp?: Function|false}} [options]
 *   `execFileImpl` follows the Node `child_process.execFile` callback
 *   signature (`(cmd, args, opts, cb)`) and can be injected in tests.
 * @returns {Promise<boolean>}
 */
async function canRasterizeRedaction(options = {}) {
  const tools = await detectRasterTools(options);
  return tools.available;
}

async function rasterizeRedactedPage(pdfBytes, options, tools) {
  const { page, x, y, width, height } = options;
  const dpi = options.dpi || RASTER_DPI;
  const fill = parseHexColor(options.fill || '#000000', 'fill');

  const sourceDoc = await PDFDocument.load(pdfBytes);
  const sourcePage = sourceDoc.getPage(page - 1);
  const rotation = sourcePage.getRotation();
  if (rotation && rotation.angle % 360 !== 0) {
    throw new Error('rasterization of rotated pages is not supported');
  }
  const { width: pageWidth, height: pageHeight } = sourcePage.getSize();
  if (!(pageWidth > 0) || !(pageHeight > 0)) {
    throw new Error('page has invalid dimensions for rasterization');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-redact-'));
  try {
    const inputPath = path.join(tmpDir, 'input.pdf');
    const outPrefix = path.join(tmpDir, 'page');
    fs.writeFileSync(inputPath, pdfBytes);

    await runCommand(
      tools.execFileImpl || execFile,
      'pdftoppm',
      [
        '-f',
        String(page),
        '-l',
        String(page),
        '-r',
        String(dpi),
        '-png',
        '-singlefile',
        inputPath,
        outPrefix,
      ],
      { maxBuffer: 10 * 1024 * 1024 }
    );

    const pngPath = `${outPrefix}.png`;
    if (!fs.existsSync(pngPath)) {
      throw new Error('pdftoppm produced no page image');
    }
    const rendered = fs.readFileSync(pngPath);
    const sharpFn = tools.sharpFn;
    const metadata = await sharpFn(rendered).metadata();
    if (!metadata.width || !metadata.height) {
      throw new Error('rendered page image has no dimensions');
    }

    // Convert the bottom-left PDF rect into top-left image pixels, clamped to
    // the rendered page bounds.
    const scaleX = metadata.width / pageWidth;
    const scaleY = metadata.height / pageHeight;
    const left = Math.max(0, Math.min(metadata.width, Math.round(x * scaleX)));
    const right = Math.max(
      0,
      Math.min(metadata.width, Math.round((x + width) * scaleX))
    );
    const top = Math.max(
      0,
      Math.min(metadata.height, Math.round(metadata.height - (y + height) * scaleY))
    );
    const bottom = Math.max(
      0,
      Math.min(metadata.height, Math.round(metadata.height - y * scaleY))
    );
    const rectWidth = Math.max(0, right - left);
    const rectHeight = Math.max(0, bottom - top);

    let finalPng = rendered;
    if (rectWidth > 0 && rectHeight > 0) {
      const fillInt = {
        r: Math.round(fill.r * 255),
        g: Math.round(fill.g * 255),
        b: Math.round(fill.b * 255),
        alpha: 1,
      };
      finalPng = await sharpFn(rendered)
        .composite([
          {
            input: {
              create: {
                width: rectWidth,
                height: rectHeight,
                channels: 4,
                background: fillInt,
              },
            },
            left,
            top,
          },
        ])
        .png()
        .toBuffer();
    }

    // Replace ONLY the redacted page with the rasterized image; all other
    // pages keep their original vector content.
    const outputDoc = await PDFDocument.load(pdfBytes);
    outputDoc.removePage(page - 1);
    const replacement = outputDoc.insertPage(page - 1, [pageWidth, pageHeight]);
    const embedded = await outputDoc.embedPng(finalPng);
    replacement.drawImage(embedded, {
      x: 0,
      y: 0,
      width: pageWidth,
      height: pageHeight,
    });

    return await outputDoc.save();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function redactionFallbackMessage(page, reason, { requested }) {
  if (!requested) {
    return `Covered the selected area on page ${page} with an opaque rectangle (true removal disabled; covered text remains selectable).`;
  }
  return `Covered the selected area on page ${page} with an opaque rectangle, but true text removal was unavailable (${reason}); covered text may still be selectable.`;
}

async function redactAreaDetailed(pdfBytes, options = {}) {
  const bytes = asPdfBytes(pdfBytes);
  const {
    page,
    x,
    y,
    width,
    height,
    fill = '#000000',
    trueRemoval = true,
  } = options || {};

  assertRect({ x, y, width, height });
  const parsedFill = parseHexColor(fill, 'fill');

  // Always paint an opaque rectangle as the baseline cover path.
  const coverDoc = await PDFDocument.load(bytes);
  const coverPage = getPageOrThrow(coverDoc, page);
  coverPage.drawRectangle({
    x,
    y,
    width,
    height,
    color: rgb(parsedFill.r, parsedFill.g, parsedFill.b),
    opacity: 1,
  });
  const coverBytes = await coverDoc.save();

  const requested = Boolean(trueRemoval);
  if (!requested) {
    return {
      bytes: coverBytes,
      trueRemoval: false,
      message: redactionFallbackMessage(page, null, { requested: false }),
    };
  }

  const tools = await detectRasterTools({
    execFileImpl: options.execFileImpl,
    sharp: options.sharp,
  });
  if (!tools.available) {
    return {
      bytes: coverBytes,
      trueRemoval: false,
      message: redactionFallbackMessage(page, tools.reason || 'tooling unavailable', {
        requested: true,
      }),
    };
  }

  try {
    const rasterBytes = await rasterizeRedactedPage(
      bytes,
      { page, x, y, width, height, fill, dpi: options.dpi },
      { ...tools, execFileImpl: options.execFileImpl }
    );
    return {
      bytes: rasterBytes,
      trueRemoval: true,
      message: `Rasterized page ${page} at ${options.dpi || RASTER_DPI} DPI and redacted the selected area (covered text is not selectable or copyable).`,
    };
  } catch (error) {
    return {
      bytes: coverBytes,
      trueRemoval: false,
      message: redactionFallbackMessage(page, error.message, { requested: true }),
    };
  }
}

/**
 * Redact a rectangular area on one page.
 *
 * Baseline behaviour paints an opaque rectangle over the area. When
 * `trueRemoval` is true (default) the module additionally attempts true
 * removal by rasterizing ONLY the target page at 150 DPI (via poppler
 * `pdftoppm` + `sharp`), compositing the opaque rectangle, and replacing that
 * page with an embedded PNG — other pages remain vector and the covered text
 * is no longer selectable. Because that page is replaced by its rendered image,
 * its vector text, annotations and links are flattened into the raster. If the
 * tooling is unavailable (or rasterization fails, e.g. rotated page), it falls
 * back to the painted rectangle only.
 *
 * Because this function returns bytes only, callers that need to know whether
 * true removal was actually applied should use `redactPdfFile` or
 * `applyAnnotations({ action: 'redact' })` (which return a `trueRemoval`
 * flag and an honest message), or probe `canRasterizeRedaction()` first.
 *
 * @param {Buffer|Uint8Array} pdfBytes PDF file bytes
 * @param {{page: number, x: number, y: number, width: number, height: number,
 *          fill?: string, trueRemoval?: boolean, execFileImpl?: Function,
 *          sharp?: Function|false, dpi?: number}} options
 * @returns {Promise<Uint8Array>} updated PDF bytes
 */
async function redactArea(pdfBytes, options = {}) {
  const result = await redactAreaDetailed(pdfBytes, options);
  return result.bytes;
}

// ---------------------------------------------------------------------------
// 7. File-IO operation wrappers
// ---------------------------------------------------------------------------

function assertInputFile(inputPath) {
  if (!inputPath || typeof inputPath !== 'string') {
    throw new Error('inputPath is required');
  }
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Input file not found: ${path.basename(inputPath)}`);
  }
  const stat = fs.statSync(inputPath);
  if (!stat.isFile()) {
    throw new Error(`Input path is not a file: ${path.basename(inputPath)}`);
  }
  if (stat.size === 0) {
    throw new Error(`Input file is empty: ${path.basename(inputPath)}`);
  }
  if (stat.size > MAX_PDF_BYTES) {
    throw new Error(
      `PDF file exceeds the ${MAX_PDF_BYTES / (1024 * 1024)} MB limit: ${path.basename(inputPath)}`
    );
  }
}

function resolveOutputPath(data) {
  const outputPath = data && data.outputPath;
  if (!outputPath || typeof outputPath !== 'string') {
    throw new Error('outputPath is required');
  }
  const inputPath = data.inputPath;
  if (inputPath && path.resolve(outputPath) === path.resolve(inputPath)) {
    if (data.overwrite !== true) {
      throw new Error(
        'outputPath must differ from inputPath (pass overwrite: true to overwrite the input file)'
      );
    }
  }
  return outputPath;
}

function readInputBytes(inputPath) {
  const bytes = fs.readFileSync(inputPath);
  if (!Buffer.from(bytes.subarray(0, 5)).toString('latin1').startsWith('%PDF-')) {
    throw new Error(`Input file is not a valid PDF: ${path.basename(inputPath)}`);
  }
  return bytes;
}

/**
 * Higher-level file wrapper for redaction.
 *
 * @param {{inputPath: string, outputPath: string, page: number, x: number,
 *          y: number, width: number, height: number, fill?: string,
 *          trueRemoval?: boolean, overwrite?: boolean,
 *          execFileImpl?: Function, sharp?: Function|false}} data
 * @returns {Promise<{success: boolean, trueRemoval: boolean, message?: string,
 *          outputPath?: string, error?: string}>}
 */
async function redactPdfFile(data = {}) {
  try {
    assertInputFile(data.inputPath);
    const outputPath = resolveOutputPath(data);
    const bytes = readInputBytes(data.inputPath);
    const result = await redactAreaDetailed(bytes, {
      page: data.page,
      x: data.x,
      y: data.y,
      width: data.width,
      height: data.height,
      fill: data.fill,
      trueRemoval: data.trueRemoval,
      execFileImpl: data.execFileImpl,
      sharp: data.sharp,
    });
    fs.writeFileSync(outputPath, result.bytes);
    return {
      success: true,
      trueRemoval: result.trueRemoval,
      message: result.message,
      outputPath,
    };
  } catch (error) {
    return { success: false, trueRemoval: false, error: error.message };
  }
}

/**
 * Dispatch annotations / signature / redaction actions with file IO.
 *
 * Actions:
 *  - `list` — returns `annotations` (no outputPath needed)
 *  - `add-note` — sticky note (`page, x, y, width?, height?, contents, author?, color?`)
 *  - `add-highlight` / `add-underline` — markup annotation (`page, x, y, width, height, contents?, author?, color?`)
 *  - `delete` — remove annotation (`page, index` as per `listAnnotations` order)
 *  - `sign` — visible signature image (`page, x, y, width, height, imagePath|imageBytes, imageType?, signer?, label?, date?`)
 *  - `redact` — opaque cover + best-effort true removal (`page, x, y, width, height, fill?, trueRemoval?`)
 *
 * Modifying actions require `outputPath`; if it resolves to `inputPath` the
 * caller must pass `overwrite: true`. Input PDFs are capped at 50 MB.
 *
 * @param {object} data
 * @returns {Promise<{success: boolean, message?: string,
 *          annotations?: Array<object>, trueRemoval?: boolean,
 *          outputPath?: string, error?: string}>}
 */
async function applyAnnotations(data = {}) {
  try {
    const action = data && data.action;
    if (!action || typeof action !== 'string') {
      throw new Error('action is required');
    }
    assertInputFile(data.inputPath);
    const inputBytes = () => readInputBytes(data.inputPath);

    switch (action) {
      case 'list': {
        const annotations = await listAnnotations(inputBytes());
        return {
          success: true,
          annotations,
          message: `Found ${annotations.length} annotation(s)`,
        };
      }
      case 'add-note': {
        const outputPath = resolveOutputPath(data);
        const bytes = await addStickyNote(inputBytes(), {
          page: data.page,
          x: data.x,
          y: data.y,
          width: data.width,
          height: data.height,
          contents: data.contents,
          author: data.author,
          color: data.color,
        });
        fs.writeFileSync(outputPath, bytes);
        return {
          success: true,
          outputPath,
          message: `Added sticky note annotation to page ${data.page}`,
        };
      }
      case 'add-highlight':
      case 'add-underline': {
        const outputPath = resolveOutputPath(data);
        const type = action === 'add-underline' ? 'underline' : 'highlight';
        const bytes = await addHighlight(inputBytes(), {
          page: data.page,
          x: data.x,
          y: data.y,
          width: data.width,
          height: data.height,
          type,
          contents: data.contents,
          author: data.author,
          color: data.color,
        });
        fs.writeFileSync(outputPath, bytes);
        return {
          success: true,
          outputPath,
          message: `Added ${type} annotation to page ${data.page}`,
        };
      }
      case 'delete': {
        const outputPath = resolveOutputPath(data);
        const bytes = await deleteAnnotation(inputBytes(), {
          page: data.page,
          index: data.index,
        });
        fs.writeFileSync(outputPath, bytes);
        return {
          success: true,
          outputPath,
          message: `Deleted annotation ${data.index} on page ${data.page}`,
        };
      }
      case 'sign': {
        const outputPath = resolveOutputPath(data);
        let imageBytes = data.imageBytes;
        if (!imageBytes && data.imagePath) {
          if (!fs.existsSync(data.imagePath)) {
            throw new Error(`Signature image not found: ${path.basename(data.imagePath)}`);
          }
          const stat = fs.statSync(data.imagePath);
          if (!stat.isFile()) {
            throw new Error(`Signature image path is not a file: ${path.basename(data.imagePath)}`);
          }
          if (stat.size > MAX_IMAGE_BYTES) {
            throw new Error(
              `Signature image exceeds the ${MAX_IMAGE_BYTES / (1024 * 1024)} MB limit`
            );
          }
          imageBytes = fs.readFileSync(data.imagePath);
        }
        if (!imageBytes) {
          throw new Error('imagePath or imageBytes is required for the sign action');
        }
        const bytes = await addSignatureImage(inputBytes(), {
          page: data.page,
          x: data.x,
          y: data.y,
          width: data.width,
          height: data.height,
          imageBytes,
          imageType: data.imageType,
          signer: data.signer,
          label: data.label,
          date: data.date,
        });
        fs.writeFileSync(outputPath, bytes);
        return {
          success: true,
          outputPath,
          message: `Added visible signature image to page ${data.page}`,
        };
      }
      case 'redact': {
        const outputPath = resolveOutputPath(data);
        const result = await redactAreaDetailed(inputBytes(), {
          page: data.page,
          x: data.x,
          y: data.y,
          width: data.width,
          height: data.height,
          fill: data.fill,
          trueRemoval: data.trueRemoval,
          execFileImpl: data.execFileImpl,
          sharp: data.sharp,
        });
        fs.writeFileSync(outputPath, result.bytes);
        return {
          success: true,
          outputPath,
          trueRemoval: result.trueRemoval,
          message: result.message,
        };
      }
      default:
        throw new Error(`Unknown action: ${action}`);
    }
  } catch (error) {
    return { success: false, error: error.message };
  }
}

module.exports = {
  MAX_PDF_BYTES,
  MAX_IMAGE_BYTES,
  MAX_TEXT_LENGTH,
  RASTER_DPI,
  listAnnotations,
  addStickyNote,
  addHighlight,
  deleteAnnotation,
  addSignatureImage,
  redactArea,
  canRasterizeRedaction,
  redactPdfFile,
  applyAnnotations,
  formatIstDate,
};

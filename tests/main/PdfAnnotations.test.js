/**
 * @jest-environment node
 *
 * Tests for PdfAnnotations.js — PDF annotations, visible signatures and
 * redaction. Uses real pdf-lib documents (no mocks of pdf-lib) so the raw
 * annotation dictionaries, content streams and embedded images are verified
 * end-to-end.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const {
  PDFDocument,
  PDFName,
  PDFString,
  PDFRawStream,
  decodePDFRawStream,
  StandardFonts,
  rgb,
} = require('@cantoo/pdf-lib');
const PdfAnnotations = require('../../src/main/PdfAnnotations');

const {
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
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
  MAX_TEXT_LENGTH,
} = PdfAnnotations;

// ---------------------------------------------------------------------------
// Test fixtures / helpers
// ---------------------------------------------------------------------------

async function createPdf({ pages = 2, texts = ['Secret Alpha', 'Keep Page Two'] } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([600, 800]);
    page.drawText(texts[i] || `Page ${i + 1}`, {
      x: 50,
      y: 700,
      size: 20,
      font,
      color: rgb(0, 0, 0),
    });
  }
  return Buffer.from(await doc.save());
}

async function makePng(width = 40, height = 20, background = { r: 255, g: 0, b: 0, alpha: 1 }) {
  return sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();
}

async function makeJpg(width = 40, height = 20) {
  return sharp({
    create: { width, height, channels: 3, background: { r: 10, g: 200, b: 30 } },
  })
    .jpeg()
    .toBuffer();
}

function decodeStreamContent(doc, contents) {
  if (!contents) return '';
  const items = typeof contents.asArray === 'function' ? contents.asArray() : [contents];
  const parts = [];
  for (const item of items) {
    const stream = doc.context.lookup(item);
    if (!stream) continue;
    let raw;
    if (stream instanceof PDFRawStream) {
      raw = decodePDFRawStream(stream).decode();
    } else if (typeof stream.getContents === 'function') {
      raw = stream.getContents();
    } else {
      continue;
    }
    parts.push(Buffer.from(raw).toString('latin1'));
  }
  return parts.join('\n');
}

async function getPageContent(pdfBytes, pageIndex = 0) {
  const doc = await PDFDocument.load(pdfBytes);
  const page = doc.getPage(pageIndex);
  const contents = typeof page.node.Contents === 'function' ? page.node.Contents() : page.node.get(PDFName.of('Contents'));
  return decodeStreamContent(doc, contents);
}

function extractDrawnText(content) {
  const out = [];
  const hexRe = /<([0-9A-Fa-f]+)>\s*Tj/g;
  let match;
  while ((match = hexRe.exec(content))) {
    out.push(Buffer.from(match[1], 'hex').toString('latin1'));
  }
  const literalRe = /\(((?:\\.|[^\\()])*)\)\s*Tj/g;
  while ((match = literalRe.exec(content))) {
    out.push(match[1].replace(/\\([()\\])/g, '$1'));
  }
  return out.join('\n');
}

function readField(doc, dict, key) {
  const value = dict.get(PDFName.of(key));
  if (value === undefined) return undefined;
  return doc.context.lookup(value);
}

function fieldName(doc, dict, key) {
  const value = readField(doc, dict, key);
  return value === undefined ? undefined : String(value);
}

function fieldNumber(doc, dict, key) {
  const value = readField(doc, dict, key);
  return value && typeof value.asNumber === 'function' ? value.asNumber() : undefined;
}

function fieldText(doc, dict, key) {
  const value = readField(doc, dict, key);
  if (!value) return '';
  return typeof value.decodeText === 'function' ? value.decodeText() : String(value);
}

function fieldNumberArray(doc, dict, key) {
  const value = readField(doc, dict, key);
  if (!value || typeof value.asArray !== 'function') return undefined;
  return value.asArray().map((entry) => {
    const looked = doc.context.lookup(entry);
    return looked && typeof looked.asNumber === 'function' ? looked.asNumber() : Number(String(looked));
  });
}

async function inspectAnnots(pdfBytes, pageIndex = 0) {
  const doc = await PDFDocument.load(pdfBytes);
  const page = doc.getPage(pageIndex);
  const raw = page.node.get(PDFName.of('Annots'));
  if (!raw) return [];
  const annots = doc.context.lookup(raw);
  if (!annots || typeof annots.asArray !== 'function') return [];
  return annots.asArray().map((entry) => {
    const dict = doc.context.lookup(entry);
    return {
      type: fieldName(doc, dict, 'Type'),
      subtype: fieldName(doc, dict, 'Subtype'),
      rect: fieldNumberArray(doc, dict, 'Rect'),
      quadPoints: fieldNumberArray(doc, dict, 'QuadPoints'),
      color: fieldNumberArray(doc, dict, 'C'),
      ca: fieldNumber(doc, dict, 'CA'),
      flags: fieldNumber(doc, dict, 'F'),
      name: fieldName(doc, dict, 'Name'),
      open: readField(doc, dict, 'Open') === undefined ? undefined : String(readField(doc, dict, 'Open')),
      contents: fieldText(doc, dict, 'Contents'),
      author: fieldText(doc, dict, 'T'),
    };
  });
}

async function getPageImageInfo(pdfBytes, pageIndex = 0) {
  const doc = await PDFDocument.load(pdfBytes);
  const page = doc.getPage(pageIndex);
  const resourcesRaw = page.node.get(PDFName.of('Resources'));
  if (!resourcesRaw) return null;
  const resources = doc.context.lookup(resourcesRaw);
  if (!resources || typeof resources.get !== 'function') return null;
  const xobjectsRaw = resources.get(PDFName.of('XObject'));
  if (!xobjectsRaw) return null;
  const xobjects = doc.context.lookup(xobjectsRaw);
  if (!xobjects || typeof xobjects.entries !== 'function') return null;

  for (const [key, ref] of xobjects.entries()) {
    const stream = doc.context.lookup(ref);
    if (!stream || !stream.dict) continue;
    const dict = stream.dict;
    const widthObj = dict.get(PDFName.of('Width'));
    const heightObj = dict.get(PDFName.of('Height'));
    const colorSpaceObj = dict.get(PDFName.of('ColorSpace'));
    let raw = Buffer.alloc(0);
    try {
      raw = Buffer.from(
        stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents()
      );
    } catch {
      raw = Buffer.alloc(0);
    }
    return {
      key: key.asString(),
      width: widthObj && typeof widthObj.asNumber === 'function' ? widthObj.asNumber() : Number(String(widthObj)),
      height: heightObj && typeof heightObj.asNumber === 'function' ? heightObj.asNumber() : Number(String(heightObj)),
      colorSpace: colorSpaceObj ? String(colorSpaceObj) : '',
      raw,
    };
  }
  return null;
}

function pixelAt(imageInfo, x, y) {
  let channels = 3;
  if (imageInfo.colorSpace.includes('Gray')) channels = 1;
  else if (imageInfo.colorSpace.includes('CMYK')) channels = 4;
  const index = (y * imageInfo.width + x) * channels;
  return Array.from(imageInfo.raw.subarray(index, index + channels));
}

async function getPageFontResources(pdfBytes, pageIndex = 0) {
  const doc = await PDFDocument.load(pdfBytes);
  const page = doc.getPage(pageIndex);
  const resourcesRaw = page.node.get(PDFName.of('Resources'));
  if (!resourcesRaw) return null;
  const resources = doc.context.lookup(resourcesRaw);
  if (!resources) return null;
  const fontRaw = resources.get(PDFName.of('Font'));
  if (!fontRaw) return null;
  const fonts = doc.context.lookup(fontRaw);
  return fonts && typeof fonts.entries === 'function' ? Array.from(fonts.entries()).length : 0;
}

function makeFailingRunner() {
  return (cmd, args, opts, cb) => {
    const error = new Error('spawn pdftoppm ENOENT');
    error.code = 'ENOENT';
    process.nextTick(() => cb(error, '', ''));
  };
}

async function makeFakePdftoppmRunner({ width = 1250, height = 1667, writeOutput = true } = {}) {
  const calls = [];
  const runner = (cmd, args, opts, cb) => {
    calls.push({ cmd, args });
    if (args.includes('-v')) {
      process.nextTick(() => cb(null, '', 'pdftoppm version 26.01.0'));
      return;
    }
    const outPrefix = args[args.length - 1];
    if (!writeOutput) {
      process.nextTick(() => cb(null, '', ''));
      return;
    }
    sharp({ create: { width, height, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } })
      .png()
      .toFile(`${outPrefix}.png`)
      .then(
        () => process.nextTick(() => cb(null, '', '')),
        (error) => process.nextTick(() => cb(error, '', ''))
      );
  };
  runner.calls = calls;
  return runner;
}

// ---------------------------------------------------------------------------
// 1. listAnnotations
// ---------------------------------------------------------------------------

describe('PdfAnnotations.listAnnotations', () => {
  it('returns an empty array for a PDF with no annotations', async () => {
    const bytes = await createPdf();
    await expect(listAnnotations(bytes)).resolves.toEqual([]);
  });

  it('lists a sticky note with 1-based page, mapped type, contents, author and [x,y,w,h] rect', async () => {
    const base = await createPdf();
    const annotated = await addStickyNote(base, {
      page: 2,
      x: 100,
      y: 200,
      width: 30,
      height: 40,
      contents: 'Please review this',
      author: 'Ravi',
    });
    const list = await listAnnotations(annotated);
    expect(list).toEqual([
      {
        page: 2,
        type: 'note',
        contents: 'Please review this',
        author: 'Ravi',
        rect: [100, 200, 30, 40],
      },
    ]);
  });

  it('maps /Highlight and /Underline to their types', async () => {
    const base = await createPdf();
    const withHighlight = await addHighlight(base, {
      page: 1,
      x: 10,
      y: 20,
      width: 100,
      height: 12,
      type: 'highlight',
      contents: 'Important',
      author: 'Asha',
    });
    const withBoth = await addHighlight(withHighlight, {
      page: 1,
      x: 10,
      y: 50,
      width: 80,
      height: 12,
      type: 'underline',
      author: 'Asha',
    });

    const list = await listAnnotations(withBoth);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ page: 1, type: 'highlight', contents: 'Important', author: 'Asha' });
    expect(list[1]).toMatchObject({ page: 1, type: 'underline', contents: '', author: 'Asha' });
  });

  it('maps /Square and /FreeText to other and skips /Link annotations', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    const link = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [10, 10, 200, 40],
    });
    const square = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Square',
      Rect: [20, 30, 80, 90],
      Contents: PDFString.of('Boxed'),
      T: PDFString.of('Alice'),
    });
    const freeText = doc.context.obj({
      Type: 'Annot',
      Subtype: 'FreeText',
      Rect: [5, 6, 25, 26],
      Contents: PDFString.of('Free text'),
      T: PDFString.of('Bob'),
    });
    page.node.set(
      PDFName.of('Annots'),
      doc.context.obj([
        doc.context.register(link),
        doc.context.register(square),
        doc.context.register(freeText),
      ])
    );
    const bytes = Buffer.from(await doc.save());

    const list = await listAnnotations(bytes);
    expect(list).toEqual([
      { page: 1, type: 'other', contents: 'Boxed', author: 'Alice', rect: [20, 30, 60, 60] },
      { page: 1, type: 'other', contents: 'Free text', author: 'Bob', rect: [5, 6, 20, 20] },
    ]);
  });

  it('lists annotations across multiple pages in document order', async () => {
    let bytes = await createPdf({ pages: 3 });
    bytes = await addStickyNote(bytes, { page: 3, x: 1, y: 2, contents: 'Third', author: 'C' });
    bytes = await addHighlight(bytes, { page: 1, x: 10, y: 10, width: 20, height: 5, author: 'A' });
    bytes = await addStickyNote(bytes, { page: 1, x: 5, y: 6, contents: 'First', author: 'B' });

    const list = await listAnnotations(bytes);
    expect(list.map((a) => a.page)).toEqual([1, 1, 3]);
    expect(list.map((a) => a.contents)).toEqual(['', 'First', 'Third']);
  });

  it('rejects invalid pdfBytes types', async () => {
    await expect(listAnnotations('not bytes')).rejects.toThrow(/Buffer or Uint8Array/);
    await expect(listAnnotations(new Uint8Array(0))).rejects.toThrow(/must not be empty/);
  });
});

// ---------------------------------------------------------------------------
// 2. addStickyNote
// ---------------------------------------------------------------------------

describe('PdfAnnotations.addStickyNote', () => {
  it('writes a PDF /Text annotation with the required dictionary fields', async () => {
    const base = await createPdf();
    const out = await addStickyNote(base, {
      page: 1,
      x: 50,
      y: 60,
      contents: 'hello',
      author: 'Me',
      color: '#e5461f',
    });
    expect(out).toBeInstanceOf(Uint8Array);

    const annots = await inspectAnnots(out, 0);
    expect(annots).toHaveLength(1);
    const [a] = annots;
    expect(a.type).toBe('/Annot');
    expect(a.subtype).toBe('/Text');
    expect(a.rect).toEqual([50, 60, 74, 84]);
    expect(a.contents).toBe('hello');
    expect(a.author).toBe('Me');
    expect(a.flags).toBe(4);
    expect(a.name).toBe('/Comment');
    expect(a.open).toBe('false');
    expect(a.color).toEqual([0xe5 / 255, 0x46 / 255, 0x1f / 255]);
  });

  it('uses default 24x24 size, empty author and brand color', async () => {
    const base = await createPdf();
    const out = await addStickyNote(base, { page: 1, x: 10, y: 20, contents: 'note' });
    const [a] = await inspectAnnots(out, 0);
    expect(a.rect).toEqual([10, 20, 34, 44]);
    expect(a.author).toBe('');
    expect(a.color).toEqual([0xe5 / 255, 0x46 / 255, 0x1f / 255]);
  });

  it('preserves page count and existing page text', async () => {
    const base = await createPdf();
    const beforeCount = (await PDFDocument.load(base)).getPageCount();
    const out = await addStickyNote(base, { page: 2, x: 10, y: 10, contents: 'note' });

    const loaded = await PDFDocument.load(out);
    expect(loaded.getPageCount()).toBe(beforeCount);
    expect(extractDrawnText(await getPageContent(out, 0))).toContain('Secret Alpha');
    expect(extractDrawnText(await getPageContent(out, 1))).toContain('Keep Page Two');
    expect(await listAnnotations(out)).toHaveLength(1);
  });

  it('appends to an existing annotation list instead of replacing it', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    const link = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 100, 30] });
    page.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(link)]));
    const base = Buffer.from(await doc.save());

    const first = await addStickyNote(base, { page: 1, x: 1, y: 1, contents: 'One' });
    const second = await addStickyNote(first, { page: 1, x: 2, y: 2, contents: 'Two' });

    const raw = await inspectAnnots(second, 0);
    expect(raw).toHaveLength(3);
    expect(raw[0].subtype).toBe('/Link');
    expect((await listAnnotations(second)).map((a) => a.contents)).toEqual(['One', 'Two']);
  });

  it('round-trips Unicode contents and author through listAnnotations', async () => {
    const base = await createPdf();
    const out = await addStickyNote(base, {
      page: 1,
      x: 1,
      y: 1,
      contents: 'समीक्षा करें — ₹100',
      author: 'Aüthor',
    });
    const [a] = await listAnnotations(out);
    expect(a.contents).toBe('समीक्षा करें — ₹100');
    expect(a.author).toBe('Aüthor');
  });

  it('rejects invalid page numbers', async () => {
    const base = await createPdf();
    await expect(addStickyNote(base, { page: 0, x: 0, y: 0, contents: 'x' })).rejects.toThrow(/Invalid page/);
    await expect(addStickyNote(base, { page: 3, x: 0, y: 0, contents: 'x' })).rejects.toThrow(/Invalid page/);
    await expect(addStickyNote(base, { page: 1.5, x: 0, y: 0, contents: 'x' })).rejects.toThrow(/Invalid page/);
  });

  it('rejects missing, empty, non-string and overlong contents', async () => {
    const base = await createPdf();
    await expect(addStickyNote(base, { page: 1, x: 0, y: 0 })).rejects.toThrow(/contents is required/);
    await expect(addStickyNote(base, { page: 1, x: 0, y: 0, contents: '   ' })).rejects.toThrow(/must not be empty/);
    await expect(addStickyNote(base, { page: 1, x: 0, y: 0, contents: 42 })).rejects.toThrow(/must be a string/);
    await expect(
      addStickyNote(base, { page: 1, x: 0, y: 0, contents: 'a'.repeat(MAX_TEXT_LENGTH + 1) })
    ).rejects.toThrow(/exceeds the 2000-character limit/);
  });

  it('accepts contents exactly at the 2000-character limit', async () => {
    const base = await createPdf();
    const longText = 'a'.repeat(MAX_TEXT_LENGTH);
    const out = await addStickyNote(base, { page: 1, x: 0, y: 0, contents: longText });
    const [a] = await listAnnotations(out);
    expect(a.contents).toBe(longText);
  });

  it('rejects invalid coordinates, dimensions and color', async () => {
    const base = await createPdf();
    await expect(
      addStickyNote(base, { page: 1, x: NaN, y: 0, contents: 'x' })
    ).rejects.toThrow(/x must be a finite number/);
    await expect(
      addStickyNote(base, { page: 1, x: 0, y: 0, width: 0, contents: 'x' })
    ).rejects.toThrow(/width must be greater than 0/);
    await expect(
      addStickyNote(base, { page: 1, x: 0, y: 0, height: -5, contents: 'x' })
    ).rejects.toThrow(/height must be greater than 0/);
    await expect(
      addStickyNote(base, { page: 1, x: 0, y: 0, contents: 'x', color: 'red' })
    ).rejects.toThrow(/hex color/);
  });
});

// ---------------------------------------------------------------------------
// 3. addHighlight / underline
// ---------------------------------------------------------------------------

describe('PdfAnnotations.addHighlight', () => {
  it('adds a /Highlight annotation with QuadPoints, color and 0.4 opacity', async () => {
    const base = await createPdf();
    const out = await addHighlight(base, {
      page: 1,
      x: 100,
      y: 200,
      width: 300,
      height: 40,
      contents: 'marked',
      author: 'Neha',
    });

    const [a] = await inspectAnnots(out, 0);
    expect(a.type).toBe('/Annot');
    expect(a.subtype).toBe('/Highlight');
    expect(a.rect).toEqual([100, 200, 400, 240]);
    expect(a.quadPoints).toEqual([100, 240, 400, 240, 100, 200, 400, 200]);
    expect(a.ca).toBe(0.4);
    expect(a.flags).toBe(4);
    expect(a.contents).toBe('marked');
    expect(a.author).toBe('Neha');
    expect(a.color).toEqual([1, 0xd5 / 255, 0x4a / 255]);

    const list = await listAnnotations(out);
    expect(list).toEqual([
      { page: 1, type: 'highlight', contents: 'marked', author: 'Neha', rect: [100, 200, 300, 40] },
    ]);
  });

  it('adds an /Underline annotation without opacity and omits empty contents', async () => {
    const base = await createPdf();
    const out = await addHighlight(base, {
      page: 2,
      x: 10,
      y: 30,
      width: 90,
      height: 14,
      type: 'underline',
      color: '#ff0000',
    });

    const [a] = await inspectAnnots(out, 1);
    expect(a.subtype).toBe('/Underline');
    expect(a.rect).toEqual([10, 30, 100, 44]);
    expect(a.quadPoints).toEqual([10, 44, 100, 44, 10, 30, 100, 30]);
    expect(a.ca).toBeUndefined();
    expect(a.contents).toBe('');
    expect(a.color).toEqual([1, 0, 0]);

    const list = await listAnnotations(out);
    expect(list).toEqual([{ page: 2, type: 'underline', contents: '', author: '', rect: [10, 30, 90, 14] }]);
  });

  it('includes contents when provided on an underline annotation', async () => {
    const base = await createPdf();
    const out = await addHighlight(base, {
      page: 1,
      x: 1,
      y: 2,
      width: 3,
      height: 4,
      type: 'underline',
      contents: 'underlined text',
    });
    const [a] = await listAnnotations(out);
    expect(a.type).toBe('underline');
    expect(a.contents).toBe('underlined text');
  });

  it('rejects invalid type, rect, contents and pdfBytes', async () => {
    const base = await createPdf();
    await expect(
      addHighlight(base, { page: 1, x: 0, y: 0, width: 10, height: 10, type: 'strike' })
    ).rejects.toThrow(/type must be "highlight" or "underline"/);
    await expect(
      addHighlight(base, { page: 1, x: 0, y: 0, width: 0, height: 10 })
    ).rejects.toThrow(/width must be greater than 0/);
    await expect(
      addHighlight(base, { page: 4, x: 0, y: 0, width: 10, height: 10 })
    ).rejects.toThrow(/Invalid page/);
    await expect(
      addHighlight(base, { page: 1, x: 0, y: 0, width: 10, height: 10, contents: 'z'.repeat(2001) })
    ).rejects.toThrow(/exceeds the 2000-character limit/);
    await expect(addHighlight(null, { page: 1 })).rejects.toThrow(/Buffer or Uint8Array/);
  });
});

// ---------------------------------------------------------------------------
// 4. deleteAnnotation
// ---------------------------------------------------------------------------

describe('PdfAnnotations.deleteAnnotation', () => {
  it('deletes by listAnnotations-order index and preserves remaining annotations', async () => {
    const base = await createPdf();
    let out = await addStickyNote(base, { page: 1, x: 1, y: 1, contents: 'First' });
    out = await addStickyNote(out, { page: 1, x: 2, y: 2, contents: 'Second' });
    out = await addHighlight(out, { page: 1, x: 3, y: 3, width: 10, height: 10, contents: 'Third' });
    out = await addStickyNote(out, { page: 2, x: 4, y: 4, contents: 'Page two' });

    const deleted = await deleteAnnotation(out, { page: 1, index: 1 });
    const list = await listAnnotations(deleted);
    expect(list).toEqual([
      { page: 1, type: 'note', contents: 'First', author: '', rect: [1, 1, 24, 24] },
      { page: 1, type: 'highlight', contents: 'Third', author: '', rect: [3, 3, 10, 10] },
      { page: 2, type: 'note', contents: 'Page two', author: '', rect: [4, 4, 24, 24] },
    ]);
    expect(extractDrawnText(await getPageContent(deleted, 0))).toContain('Secret Alpha');
  });

  it('resolves index against filtered entries when /Link annotations are present', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    const link = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 100, 30] });
    const note = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Text',
      Rect: [5, 5, 29, 29],
      Contents: PDFString.of('Real note'),
      T: PDFString.of('Me'),
    });
    page.node.set(
      PDFName.of('Annots'),
      doc.context.obj([doc.context.register(link), doc.context.register(note)])
    );
    const base = Buffer.from(await doc.save());

    expect(await listAnnotations(base)).toHaveLength(1);
    const deleted = await deleteAnnotation(base, { page: 1, index: 0 });
    expect(await listAnnotations(deleted)).toEqual([]);

    const raw = await inspectAnnots(deleted, 0);
    expect(raw).toHaveLength(1);
    expect(raw[0].subtype).toBe('/Link');
  });

  it('removes the /Annots entry cleanly when deleting the last annotation', async () => {
    const base = await createPdf();
    const withNote = await addStickyNote(base, { page: 1, x: 1, y: 1, contents: 'Only' });
    const empty = await deleteAnnotation(withNote, { page: 1, index: 0 });
    expect(await listAnnotations(empty)).toEqual([]);
    expect(await inspectAnnots(empty, 0)).toEqual([]);
    expect((await PDFDocument.load(empty)).getPageCount()).toBe(2);
  });

  it('rejects out-of-range index and invalid page', async () => {
    const base = await createPdf();
    const withNote = await addStickyNote(base, { page: 1, x: 1, y: 1, contents: 'Only' });
    await expect(deleteAnnotation(withNote, { page: 1, index: 1 })).rejects.toThrow(
      /Invalid annotation index 1 on page 1: page has 1 annotation/
    );
    await expect(deleteAnnotation(withNote, { page: 1, index: -1 })).rejects.toThrow(/Invalid annotation index/);
    await expect(deleteAnnotation(withNote, { page: 2, index: 0 })).rejects.toThrow(
      /Invalid annotation index 0 on page 2: page has 0 annotation/
    );
    await expect(deleteAnnotation(withNote, { page: 9, index: 0 })).rejects.toThrow(/Invalid page/);
    await expect(deleteAnnotation(withNote, { page: 1, index: 0.5 })).rejects.toThrow(/Invalid annotation index/);
  });
});

// ---------------------------------------------------------------------------
// 5. addSignatureImage
// ---------------------------------------------------------------------------

describe('PdfAnnotations.addSignatureImage', () => {
  it('draws a PNG signature image and a deterministic caption beneath it', async () => {
    const base = await createPdf();
    const png = await makePng(40, 20);
    const beforeContent = await getPageContent(base, 0);

    const out = await addSignatureImage(base, {
      page: 1,
      x: 100,
      y: 200,
      width: 120,
      height: 40,
      imageBytes: png,
      imageType: 'png',
      signer: 'Jane Doe',
      date: '01/01/2027',
    });

    const loaded = await PDFDocument.load(out);
    expect(loaded.getPageCount()).toBe(2);
    const afterContent = await getPageContent(out, 0);
    expect(afterContent.length).toBeGreaterThan(beforeContent.length);

    const imageInfo = await getPageImageInfo(out, 0);
    expect(imageInfo).not.toBeNull();
    expect(imageInfo.width).toBe(40);
    expect(imageInfo.height).toBe(20);
    expect(imageInfo.colorSpace).toContain('RGB');

    const drawn = extractDrawnText(afterContent);
    expect(drawn).toContain('Digitally signed by Jane Doe on 01/01/2027');

    // Original page text is still present and page 2 is untouched.
    expect(afterContent).toContain('Tj');
    const page2Before = await getPageContent(base, 1);
    const page2After = await getPageContent(out, 1);
    expect(page2After).toBe(page2Before);
  });

  it('embeds and draws a JPEG signature image (format inferred from magic bytes)', async () => {
    const base = await createPdf();
    const jpg = await makeJpg(60, 30);
    const out = await addSignatureImage(base, {
      page: 2,
      x: 20,
      y: 30,
      width: 100,
      height: 50,
      imageBytes: jpg,
      signer: 'A. Signer',
      date: '05/06/2027',
    });
    const imageInfo = await getPageImageInfo(out, 1);
    expect(imageInfo).not.toBeNull();
    expect(imageInfo.width).toBe(60);
    expect(imageInfo.height).toBe(30);
    expect(extractDrawnText(await getPageContent(out, 1))).toContain(
      'Digitally signed by A. Signer on 05/06/2027'
    );
    expect((await PDFDocument.load(out)).getPageCount()).toBe(2);
  });

  it('uses a custom label and defaults the date to DD/MM/YYYY in IST', async () => {
    const base = await createPdf();
    const out = await addSignatureImage(base, {
      page: 1,
      x: 10,
      y: 20,
      width: 80,
      height: 30,
      imageBytes: await makePng(20, 20),
      imageType: 'png',
      signer: 'Ravi',
      label: 'Signed by',
    });
    const drawn = extractDrawnText(await getPageContent(out, 0));
    expect(drawn).toContain('Signed by Ravi on ');
    expect(drawn).toMatch(/Signed by Ravi on \d{2}\/\d{2}\/\d{4}/);
  });

  it('does not throw for Unicode signer names that Helvetica cannot encode', async () => {
    const base = await createPdf();
    const out = await addSignatureImage(base, {
      page: 1,
      x: 10,
      y: 20,
      width: 80,
      height: 30,
      imageBytes: await makePng(20, 20),
      signer: 'रवि ₹',
      date: '01/01/2027',
    });
    const drawn = extractDrawnText(await getPageContent(out, 0));
    expect(drawn).toContain('Digitally signed by');
    expect(drawn).toContain('01/01/2027');
  });

  it('formatIstDate converts UTC instants into IST DD/MM/YYYY', () => {
    expect(formatIstDate(new Date('2027-01-01T10:00:00Z'))).toBe('01/01/2027');
    expect(formatIstDate(new Date('2027-01-01T20:00:00Z'))).toBe('02/01/2027');
    expect(formatIstDate(new Date('2027-12-31T18:29:00Z'))).toBe('31/12/2027');
    expect(formatIstDate(new Date('2027-12-31T18:30:00Z'))).toBe('01/01/2028');
  });

  it('rejects mismatched or unsupported image types', async () => {
    const base = await createPdf();
    const png = await makePng(10, 10);
    const opts = { page: 1, x: 0, y: 0, width: 10, height: 10 };
    await expect(addSignatureImage(base, { ...opts, imageBytes: png, imageType: 'jpg' })).rejects.toThrow(
      /does not match declared imageType/
    );
    await expect(addSignatureImage(base, { ...opts, imageBytes: png, imageType: 'gif' })).rejects.toThrow(
      /imageType must be "png" or "jpg"/
    );
    await expect(
      addSignatureImage(base, { ...opts, imageBytes: Buffer.from('GIF89a not an image'), imageType: 'png' })
    ).rejects.toThrow(/not a valid PNG or JPEG/);
  });

  it('rejects empty, oversized and corrupt image data', async () => {
    const base = await createPdf();
    const opts = { page: 1, x: 0, y: 0, width: 10, height: 10 };
    await expect(addSignatureImage(base, { ...opts, imageBytes: new Uint8Array(0) })).rejects.toThrow(
      /must not be empty/
    );
    const oversized = Buffer.alloc(MAX_IMAGE_BYTES + 1);
    await expect(addSignatureImage(base, { ...opts, imageBytes: oversized })).rejects.toThrow(
      /exceeds the 5 MB limit/
    );
    const fakePng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('garbage')]);
    await expect(addSignatureImage(base, { ...opts, imageBytes: fakePng, imageType: 'png' })).rejects.toThrow();
    await expect(
      addSignatureImage(base, { ...opts, imageBytes: 'notbytes' })
    ).rejects.toThrow(/Buffer or Uint8Array/);
  });

  it('rejects invalid page and rectangle', async () => {
    const base = await createPdf();
    const png = await makePng(10, 10);
    await expect(
      addSignatureImage(base, { page: 5, x: 0, y: 0, width: 10, height: 10, imageBytes: png })
    ).rejects.toThrow(/Invalid page/);
    await expect(
      addSignatureImage(base, { page: 1, x: 0, y: 0, width: 10, height: 0, imageBytes: png })
    ).rejects.toThrow(/height must be greater than 0/);
  });
});

// ---------------------------------------------------------------------------
// 6. Redaction
// ---------------------------------------------------------------------------

describe('PdfAnnotations redaction', () => {
  it('canRasterizeRedaction reports tooling truthfully', async () => {
    const fakeRunner = await makeFakePdftoppmRunner();
    await expect(canRasterizeRedaction({ execFileImpl: fakeRunner })).resolves.toBe(true);
    await expect(canRasterizeRedaction({ execFileImpl: makeFailingRunner() })).resolves.toBe(false);
    await expect(
      canRasterizeRedaction({ execFileImpl: fakeRunner, sharp: false })
    ).resolves.toBe(false);
  });

  it('redactArea with trueRemoval=false paints an opaque rectangle and keeps vector text', async () => {
    const base = await createPdf({ texts: ['Secret Alpha', 'Keep Page Two'] });
    const beforeContent = await getPageContent(base, 0);

    const out = await redactArea(base, {
      page: 1,
      x: 40,
      y: 680,
      width: 250,
      height: 60,
      fill: '#000000',
      trueRemoval: false,
    });

    expect(out).toBeInstanceOf(Uint8Array);
    const doc = await PDFDocument.load(out);
    expect(doc.getPageCount()).toBe(2);
    expect(doc.getPage(0).getSize()).toEqual({ width: 600, height: 800 });

    const afterContent = await getPageContent(out, 0);
    expect(afterContent).toMatch(/h\s+f/);
    // Underlying text stream is still present in the cover-only path.
    expect(extractDrawnText(afterContent)).toContain('Secret Alpha');
    expect(beforeContent.length).toBeLessThan(afterContent.length);
    expect(await getPageContent(out, 1)).toBe(await getPageContent(base, 1));
  });

  it('redactArea falls back to the painted cover when tooling is unavailable', async () => {
    const base = await createPdf();
    const out = await redactArea(base, {
      page: 1,
      x: 40,
      y: 680,
      width: 250,
      height: 60,
      trueRemoval: true,
      execFileImpl: makeFailingRunner(),
    });

    const doc = await PDFDocument.load(out);
    expect(doc.getPageCount()).toBe(2);
    const content = await getPageContent(out, 0);
    expect(extractDrawnText(content)).toContain('Secret Alpha');
    expect(content).toMatch(/h\s+f/);
    expect(await getPageImageInfo(out, 0)).toBeNull();
  });

  it('redactPdfFile returns trueRemoval=false with an honest fallback message', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfannot_'));
    try {
      const inputPath = path.join(tmpDir, 'in.pdf');
      const outputPath = path.join(tmpDir, 'out.pdf');
      fs.writeFileSync(inputPath, await createPdf());

      const result = await redactPdfFile({
        inputPath,
        outputPath,
        page: 1,
        x: 40,
        y: 680,
        width: 250,
        height: 60,
        trueRemoval: true,
        execFileImpl: makeFailingRunner(),
      });

      expect(result.success).toBe(true);
      expect(result.trueRemoval).toBe(false);
      expect(result.message).toMatch(/Covered the selected area on page 1/);
      expect(result.message).toMatch(/not installed|not available/);
      expect(result.message).toMatch(/may still be selectable/);
      expect(fs.existsSync(outputPath)).toBe(true);
      const bytes = fs.readFileSync(outputPath);
      expect(extractDrawnText(await getPageContent(bytes, 0))).toContain('Secret Alpha');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('redactPdfFile honours trueRemoval=false with a distinct message', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfannot_'));
    try {
      const inputPath = path.join(tmpDir, 'in.pdf');
      const outputPath = path.join(tmpDir, 'out.pdf');
      fs.writeFileSync(inputPath, await createPdf());

      const result = await redactPdfFile({
        inputPath,
        outputPath,
        page: 1,
        x: 40,
        y: 680,
        width: 250,
        height: 60,
        trueRemoval: false,
      });

      expect(result.success).toBe(true);
      expect(result.trueRemoval).toBe(false);
      expect(result.message).toMatch(/true removal disabled/);
      expect(result.message).toMatch(/remains selectable/);
      expect(await getPageImageInfo(fs.readFileSync(outputPath), 0)).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rasterizes only the redacted page and composites the opaque rect at the right position', async () => {
    const base = await createPdf({ texts: ['Secret Alpha', 'Keep Page Two'] });
    const page2Before = await getPageContent(base, 1);
    const runner = await makeFakePdftoppmRunner({ width: 1250, height: 1667 });

    const out = await redactArea(base, {
      page: 1,
      x: 100,
      y: 200,
      width: 300,
      height: 50,
      fill: '#000000',
      trueRemoval: true,
      execFileImpl: runner,
    });

    // Verify pdftoppm invocation args.
    expect(runner.calls[0]).toEqual({ cmd: 'pdftoppm', args: ['-v'] });
    expect(runner.calls[1].cmd).toBe('pdftoppm');
    expect(runner.calls[1].args.slice(0, 8)).toEqual(['-f', '1', '-l', '1', '-r', '150', '-png', '-singlefile']);

    const doc = await PDFDocument.load(out);
    expect(doc.getPageCount()).toBe(2);
    expect(doc.getPage(0).getSize()).toEqual({ width: 600, height: 800 });
    expect(doc.getPage(1).getSize()).toEqual({ width: 600, height: 800 });

    // Page 1 is now a raster image: no drawn text remains.
    const page1Content = await getPageContent(out, 0);
    expect(extractDrawnText(page1Content)).toBe('');
    expect(page1Content).toContain('Do');
    const imageInfo = await getPageImageInfo(out, 0);
    expect(imageInfo).not.toBeNull();
    expect(imageInfo.width).toBe(1250);
    expect(imageInfo.height).toBe(1667);

    // PDF rect (bottom-left): x 100..400, y 200..250 → pixels:
    // left 208, right 833, top 1146, bottom 1250.
    expect(pixelAt(imageInfo, 300, 1200)).toEqual([0, 0, 0]);
    expect(pixelAt(imageInfo, 208, 1146)).toEqual([0, 0, 0]);
    expect(pixelAt(imageInfo, 832, 1249)).toEqual([0, 0, 0]);
    expect(pixelAt(imageInfo, 300, 1100)).toEqual([255, 255, 255]);
    expect(pixelAt(imageInfo, 300, 1300)).toEqual([255, 255, 255]);
    expect(pixelAt(imageInfo, 100, 1200)).toEqual([255, 255, 255]);

    // Page 2 remains vector and byte-for-byte equivalent in its content stream.
    expect(await getPageContent(out, 1)).toBe(page2Before);
    expect(extractDrawnText(await getPageContent(out, 1))).toContain('Keep Page Two');
    expect(await getPageFontResources(out, 1)).toBeGreaterThan(0);
    expect(await getPageFontResources(out, 0)).toBeFalsy();
  });

  it('composites a custom fill color during rasterization', async () => {
    const base = await createPdf({ pages: 1, texts: ['Only Page'] });
    const runner = await makeFakePdftoppmRunner({ width: 600, height: 800 });
    const out = await redactArea(base, {
      page: 1,
      x: 100,
      y: 200,
      width: 300,
      height: 50,
      fill: '#e5461f',
      trueRemoval: true,
      execFileImpl: runner,
    });

    // Single-page document must still have one page after remove+insert.
    const doc = await PDFDocument.load(out);
    expect(doc.getPageCount()).toBe(1);
    const imageInfo = await getPageImageInfo(out, 0);
    expect(imageInfo.width).toBe(600);
    expect(imageInfo.height).toBe(800);
    // 600x800 image maps 1:1 to points: rect pixels left 100, top 800-250=550.
    expect(pixelAt(imageInfo, 200, 575)).toEqual([0xe5, 0x46, 0x1f]);
    expect(pixelAt(imageInfo, 50, 50)).toEqual([255, 255, 255]);
  });

  it('falls back honestly when pdftoppm succeeds but writes no output file', async () => {
    const base = await createPdf();
    const runner = await makeFakePdftoppmRunner({ writeOutput: false });
    const out = await redactArea(base, {
      page: 1,
      x: 10,
      y: 10,
      width: 50,
      height: 20,
      trueRemoval: true,
      execFileImpl: runner,
    });
    // Fallback cover keeps the original vector text.
    expect(extractDrawnText(await getPageContent(out, 0))).toContain('Secret Alpha');
    expect(await getPageImageInfo(out, 0)).toBeNull();
  });

  it('reports the no-image fallback reason through redactPdfFile', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfannot_'));
    try {
      const inputPath = path.join(tmpDir, 'in.pdf');
      const outputPath = path.join(tmpDir, 'out.pdf');
      fs.writeFileSync(inputPath, await createPdf());

      const result = await redactPdfFile({
        inputPath,
        outputPath,
        page: 1,
        x: 10,
        y: 10,
        width: 50,
        height: 20,
        trueRemoval: true,
        execFileImpl: await makeFakePdftoppmRunner({ writeOutput: false }),
      });

      expect(result.success).toBe(true);
      expect(result.trueRemoval).toBe(false);
      expect(result.message).toMatch(/produced no page image/);
      expect(result.message).toMatch(/may still be selectable/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects invalid page, rect and fill', async () => {
    const base = await createPdf();
    await expect(
      redactArea(base, { page: 0, x: 0, y: 0, width: 10, height: 10, trueRemoval: false })
    ).rejects.toThrow(/Invalid page/);
    await expect(
      redactArea(base, { page: 1, x: 0, y: 0, width: 0, height: 10, trueRemoval: false })
    ).rejects.toThrow(/width must be greater than 0/);
    await expect(
      redactArea(base, { page: 1, x: 0, y: 0, width: 10, height: 10, fill: 'black', trueRemoval: false })
    ).rejects.toThrow(/hex color/);
  });
});

// ---------------------------------------------------------------------------
// 7. applyAnnotations / redactPdfFile wrappers
// ---------------------------------------------------------------------------

describe('PdfAnnotations.applyAnnotations', () => {
  let tmpDir;
  let inputPath;
  let outputPath;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfannot_io_'));
    inputPath = path.join(tmpDir, 'in.pdf');
    outputPath = path.join(tmpDir, 'out.pdf');
    fs.writeFileSync(inputPath, await createPdf());
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('lists annotations from a file', async () => {
    const result = await applyAnnotations({ action: 'list', inputPath });
    expect(result).toEqual({
      success: true,
      annotations: [],
      message: 'Found 0 annotation(s)',
    });
  });

  it('adds a sticky note and writes the output file without modifying the input', async () => {
    const original = fs.readFileSync(inputPath);
    const result = await applyAnnotations({
      action: 'add-note',
      inputPath,
      outputPath,
      page: 1,
      x: 20,
      y: 30,
      contents: 'Via wrapper',
      author: 'UI',
    });

    expect(result.success).toBe(true);
    expect(result.outputPath).toBe(outputPath);
    expect(result.message).toMatch(/Added sticky note annotation to page 1/);
    expect(fs.readFileSync(inputPath).equals(original)).toBe(true);
    expect(fs.existsSync(outputPath)).toBe(true);

    const listed = await applyAnnotations({ action: 'list', inputPath: outputPath });
    expect(listed.success).toBe(true);
    expect(listed.annotations).toEqual([
      { page: 1, type: 'note', contents: 'Via wrapper', author: 'UI', rect: [20, 30, 24, 24] },
    ]);
  });

  it('adds highlight and underline annotations through their actions', async () => {
    const highlightOut = path.join(tmpDir, 'highlight.pdf');
    const highlightResult = await applyAnnotations({
      action: 'add-highlight',
      inputPath,
      outputPath: highlightOut,
      page: 1,
      x: 10,
      y: 20,
      width: 100,
      height: 20,
      contents: 'hl',
    });
    expect(highlightResult.success).toBe(true);
    expect((await applyAnnotations({ action: 'list', inputPath: highlightOut })).annotations[0].type).toBe(
      'highlight'
    );

    const underlineOut = path.join(tmpDir, 'underline.pdf');
    const underlineResult = await applyAnnotations({
      action: 'add-underline',
      inputPath,
      outputPath: underlineOut,
      page: 2,
      x: 10,
      y: 20,
      width: 100,
      height: 20,
    });
    expect(underlineResult.success).toBe(true);
    expect((await applyAnnotations({ action: 'list', inputPath: underlineOut })).annotations[0]).toMatchObject({
      page: 2,
      type: 'underline',
    });
  });

  it('deletes an annotation through the delete action', async () => {
    let bytes = await addStickyNote(fs.readFileSync(inputPath), {
      page: 1,
      x: 1,
      y: 1,
      contents: 'First',
    });
    bytes = await addStickyNote(bytes, { page: 1, x: 2, y: 2, contents: 'Second' });
    fs.writeFileSync(inputPath, bytes);

    const result = await applyAnnotations({ action: 'delete', inputPath, outputPath, page: 1, index: 0 });
    expect(result.success).toBe(true);
    expect(result.message).toMatch(/Deleted annotation 0 on page 1/);
    const listed = await applyAnnotations({ action: 'list', inputPath: outputPath });
    expect(listed.annotations.map((a) => a.contents)).toEqual(['Second']);
  });

  it('adds a signature image from imagePath through the sign action', async () => {
    const imagePath = path.join(tmpDir, 'sig.png');
    fs.writeFileSync(imagePath, await makePng(30, 15));

    const result = await applyAnnotations({
      action: 'sign',
      inputPath,
      outputPath,
      page: 1,
      x: 50,
      y: 100,
      width: 120,
      height: 40,
      imagePath,
      imageType: 'png',
      signer: 'Jane Doe',
      date: '01/01/2027',
    });

    expect(result.success).toBe(true);
    expect(result.message).toMatch(/Added visible signature image to page 1/);
    const outBytes = fs.readFileSync(outputPath);
    expect(await getPageImageInfo(outBytes, 0)).not.toBeNull();
    expect(extractDrawnText(await getPageContent(outBytes, 0))).toContain(
      'Digitally signed by Jane Doe on 01/01/2027'
    );
  });

  it('rejects the sign action without imagePath or imageBytes', async () => {
    const result = await applyAnnotations({
      action: 'sign',
      inputPath,
      outputPath,
      page: 1,
      x: 0,
      y: 0,
      width: 10,
      height: 10,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/imagePath or imageBytes is required/);
  });

  it('returns an error when the signature imagePath is missing', async () => {
    const result = await applyAnnotations({
      action: 'sign',
      inputPath,
      outputPath,
      page: 1,
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      imagePath: path.join(tmpDir, 'missing.png'),
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Signature image not found/);
  });

  it('redacts via the redact action and reports the trueRemoval flag', async () => {
    const fallback = await applyAnnotations({
      action: 'redact',
      inputPath,
      outputPath,
      page: 1,
      x: 40,
      y: 680,
      width: 250,
      height: 60,
      trueRemoval: true,
      execFileImpl: makeFailingRunner(),
    });
    expect(fallback.success).toBe(true);
    expect(fallback.trueRemoval).toBe(false);
    expect(fallback.message).toMatch(/may still be selectable/);

    const rasterOut = path.join(tmpDir, 'redacted.pdf');
    const raster = await applyAnnotations({
      action: 'redact',
      inputPath,
      outputPath: rasterOut,
      page: 1,
      x: 100,
      y: 200,
      width: 300,
      height: 50,
      trueRemoval: true,
      execFileImpl: await makeFakePdftoppmRunner({ width: 600, height: 800 }),
    });
    expect(raster.success).toBe(true);
    expect(raster.trueRemoval).toBe(true);
    expect(raster.message).toMatch(/not selectable or copyable/);
    expect(await getPageImageInfo(fs.readFileSync(rasterOut), 0)).not.toBeNull();
  });

  it('rejects outputPath equal to inputPath unless overwrite is true', async () => {
    const rejected = await applyAnnotations({
      action: 'add-note',
      inputPath,
      outputPath: inputPath,
      page: 1,
      x: 0,
      y: 0,
      contents: 'Thou shalt not silently overwrite',
    });
    expect(rejected.success).toBe(false);
    expect(rejected.error).toMatch(/outputPath must differ from inputPath/);

    const overwrite = await applyAnnotations({
      action: 'add-note',
      inputPath,
      outputPath: inputPath,
      overwrite: true,
      page: 1,
      x: 0,
      y: 0,
      contents: 'In-place note',
    });
    expect(overwrite.success).toBe(true);
    const listed = await applyAnnotations({ action: 'list', inputPath });
    expect(listed.annotations.map((a) => a.contents)).toEqual(['In-place note']);
  });

  it('requires outputPath for modifying actions', async () => {
    const result = await applyAnnotations({
      action: 'add-note',
      inputPath,
      page: 1,
      x: 0,
      y: 0,
      contents: 'no output',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/outputPath is required/);
  });

  it('rejects unknown actions, missing input files and non-PDF inputs', async () => {
    const unknown = await applyAnnotations({ action: 'explode', inputPath, outputPath });
    expect(unknown).toEqual({ success: false, error: 'Unknown action: explode' });

    const missing = await applyAnnotations({
      action: 'list',
      inputPath: path.join(tmpDir, 'nope.pdf'),
    });
    expect(missing.success).toBe(false);
    expect(missing.error).toMatch(/Input file not found: nope\.pdf/);

    const notPdfPath = path.join(tmpDir, 'not.pdf');
    fs.writeFileSync(notPdfPath, 'plain text, not a pdf');
    const notPdf = await applyAnnotations({ action: 'list', inputPath: notPdfPath });
    expect(notPdf.success).toBe(false);
    expect(notPdf.error).toMatch(/not a valid PDF/);

    const noAction = await applyAnnotations({ inputPath });
    expect(noAction).toEqual({ success: false, error: 'action is required' });

    const noInput = await applyAnnotations({ action: 'list' });
    expect(noInput.success).toBe(false);
    expect(noInput.error).toMatch(/inputPath is required/);
  });

  it('enforces the 50 MB PDF size limit', async () => {
    const bigPath = path.join(tmpDir, 'big.pdf');
    fs.writeFileSync(bigPath, '');
    fs.truncateSync(bigPath, MAX_PDF_BYTES + 1);

    const result = await applyAnnotations({ action: 'list', inputPath: bigPath });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/exceeds the 50 MB limit/);
  });

  it('wraps low-level validation errors as { success: false, error }', async () => {
    const result = await applyAnnotations({
      action: 'add-note',
      inputPath,
      outputPath,
      page: 1,
      x: 0,
      y: 0,
      contents: '',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/contents must not be empty/);
    expect(fs.existsSync(outputPath)).toBe(false);
  });

  it('redactPdfFile validates input/output paths and size', async () => {
    const missingInput = await redactPdfFile({
      inputPath: path.join(tmpDir, 'missing.pdf'),
      outputPath,
      page: 1,
      x: 0,
      y: 0,
      width: 10,
      height: 10,
    });
    expect(missingInput.success).toBe(false);
    expect(missingInput.trueRemoval).toBe(false);
    expect(missingInput.error).toMatch(/Input file not found/);

    const missingOutput = await redactPdfFile({
      inputPath,
      page: 1,
      x: 0,
      y: 0,
      width: 10,
      height: 10,
    });
    expect(missingOutput.success).toBe(false);
    expect(missingOutput.error).toMatch(/outputPath is required/);

    const samePath = await redactPdfFile({
      inputPath,
      outputPath: inputPath,
      page: 1,
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      trueRemoval: false,
    });
    expect(samePath.success).toBe(false);
    expect(samePath.error).toMatch(/outputPath must differ from inputPath/);
  });

  it('round-trips add, list, then delete end-to-end', async () => {
    const noteOut = path.join(tmpDir, 'note.pdf');
    const added = await applyAnnotations({
      action: 'add-note',
      inputPath,
      outputPath: noteOut,
      page: 2,
      x: 15,
      y: 25,
      contents: 'Round trip note',
      author: 'Tester',
    });
    expect(added.success).toBe(true);

    const listed = await applyAnnotations({ action: 'list', inputPath: noteOut });
    expect(listed.annotations).toHaveLength(1);
    expect(listed.annotations[0]).toMatchObject({
      page: 2,
      type: 'note',
      contents: 'Round trip note',
      author: 'Tester',
      rect: [15, 25, 24, 24],
    });

    const deletedOut = path.join(tmpDir, 'deleted.pdf');
    const deleted = await applyAnnotations({
      action: 'delete',
      inputPath: noteOut,
      outputPath: deletedOut,
      page: 2,
      index: 0,
    });
    expect(deleted.success).toBe(true);
    expect((await listAnnotations(fs.readFileSync(deletedOut)))).toEqual([]);
  });
});

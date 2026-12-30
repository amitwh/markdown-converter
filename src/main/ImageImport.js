'use strict';

/**
 * Image import helpers for the Insert Image dialog and paste/drop pipeline.
 *
 * Pure-ish module: no Electron imports, and `fs`, `path`, `sharp` and `now`
 * can be injected for unit tests. `sharp` loads lazily on first use so a
 * missing native binding never crashes the main process at boot.
 *
 * @module ImageImport
 */

const PathGuards = require('./PathGuards');

const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
// Base64 expands bytes by ~4/3; allow a little slack for a data-URL prefix
// and line wrapping. Decoded size is checked again after decoding.
const MAX_BASE64_LENGTH = Math.ceil(MAX_IMPORT_BYTES / 3) * 4 + 1024;

const ALLOWED_FORMATS = new Set(['auto', 'webp', 'png', 'jpeg']);
const SUPPORTED_INPUT_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif']);

const DEFAULT_OPTIONS = Object.freeze({
  maxWidth: 1200,
  quality: 80,
  format: 'auto',
});

let sharpModule = null;
let sharpLoadError = null;

function loadSharp() {
  if (sharpModule) return sharpModule;
  if (sharpLoadError) throw sharpLoadError;
  try {
    sharpModule = require('sharp');
    return sharpModule;
  } catch (error) {
    sharpLoadError = new Error(
      'Image processing is unavailable: the sharp library could not be loaded',
      { cause: error }
    );
    throw sharpLoadError;
  }
}

function parseIntegerOption(value, fallback, min, max, label) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string' && value.trim() === '') return fallback;
  let parsed;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string') {
    parsed = Number(value.trim());
  } else {
    throw new Error(`${label} must be an integer between ${min} and ${max}`);
  }
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${label} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function normalizeFormat(value) {
  if (value === undefined || value === null) return 'auto';
  if (typeof value !== 'string') {
    throw new Error('Format must be one of: auto, webp, png, jpeg');
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === '') return 'auto';
  if (!ALLOWED_FORMATS.has(normalized)) {
    throw new Error('Format must be one of: auto, webp, png, jpeg');
  }
  return normalized;
}

/**
 * Validate and normalise image import options.
 * @param {{maxWidth?: number|string, quality?: number|string, format?: string}} [options]
 * @returns {{maxWidth: number, quality: number, format: string}}
 */
function validateImportOptions(options) {
  if (options !== undefined && options !== null && typeof options !== 'object') {
    throw new Error('Import options must be an object');
  }
  const opts = options && typeof options === 'object' ? options : {};
  return {
    maxWidth: parseIntegerOption(opts.maxWidth, DEFAULT_OPTIONS.maxWidth, 16, 4000, 'Max width'),
    quality: parseIntegerOption(opts.quality, DEFAULT_OPTIONS.quality, 1, 100, 'Quality'),
    format: normalizeFormat(opts.format),
  };
}

/**
 * Turn an arbitrary file name into a safe output stem. Strips directory
 * components and the extension, lowercases, replaces non `[a-z0-9_-]` runs
 * with dashes, trims/collapses dashes, caps at 48 characters and falls back
 * to `'image'`. The result can never contain `/`, `\`, `..` or null bytes.
 * @param {string} name
 * @returns {string}
 */
function sanitizeFileStem(name) {
  if (typeof name !== 'string') return 'image';
  let value = name.replace(/\0/g, '');
  const segments = value.split(/[\\/]+/);
  value = segments[segments.length - 1] || '';
  const lastDot = value.lastIndexOf('.');
  if (lastDot > 0) value = value.slice(0, lastDot);
  value = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (value.length > 48) {
    value = value.slice(0, 48).replace(/^-+|-+$/g, '');
  }
  return value || 'image';
}

/**
 * Resolve the output extension for an input extension and target format.
 * `auto` keeps the normalised input extension (`jpeg` -> `jpg`).
 * @param {string} inputExt
 * @param {string} format
 * @returns {string}
 */
function outputExtensionFor(inputExt, format) {
  const normalizedFormat = normalizeFormat(format);
  const normalizedInput = PathGuards.normalizeImageExt(
    typeof inputExt === 'string' ? inputExt : ''
  );
  if (!normalizedInput) {
    throw new Error(`Unsupported image format: ${inputExt}`);
  }
  if (normalizedFormat === 'auto') {
    return normalizedInput === 'jpeg' ? 'jpg' : normalizedInput;
  }
  if (normalizedFormat === 'jpeg') return 'jpg';
  return normalizedFormat;
}

/**
 * Decode a base64 image payload (optionally a `data:image/...;base64,` URL),
 * enforcing the 25 MB decoded limit and basic base64 syntax before decoding.
 * @param {string} value
 * @returns {Buffer}
 */
function decodeBase64Image(value) {
  if (typeof value !== 'string') {
    throw new Error('Image data must be a base64 string');
  }
  let raw = value.trim();
  const prefixMatch = /^data:image\/[a-z0-9.+-]+;base64,/i.exec(raw);
  if (prefixMatch) raw = raw.slice(prefixMatch[0].length);
  if (raw.length === 0) throw new Error('Image data is empty');
  if (raw.length > MAX_BASE64_LENGTH) throw new Error('Image exceeds the 25MB limit');
  if (!/^[A-Za-z0-9+/=\s]+$/.test(raw)) throw new Error('Invalid image data');
  const compact = raw.replace(/\s+/g, '');
  if (compact.length === 0) throw new Error('Image data is empty');
  const buffer = Buffer.from(compact, 'base64');
  if (buffer.length === 0) throw new Error('Invalid image data');
  if (buffer.length > MAX_IMPORT_BYTES) throw new Error('Image exceeds the 25MB limit');
  return buffer;
}

/**
 * Generate a 160px-max PNG preview for a selected source image.
 * @param {{sourcePath: string, fs?: object, path?: object, sharp?: Function}} args
 * @returns {Promise<{dataUrl: string, width: number, height: number}>}
 */
async function createPreview({ sourcePath, fs: fsInjected, path: pathInjected, sharp } = {}) {
  const fsModule = fsInjected || require('fs');
  const pathModule = pathInjected || require('path');

  if (typeof sourcePath !== 'string' || sourcePath.trim().length === 0) {
    throw new Error('A source image path is required');
  }
  if (sourcePath.includes('\0')) {
    throw new Error('Invalid image path');
  }
  const ext = PathGuards.normalizeImageExt(pathModule.extname(sourcePath).slice(1));
  if (!ext) {
    throw new Error('Unsupported image type: use PNG, JPEG, GIF or WebP');
  }

  let stats;
  try {
    stats = fsModule.statSync(sourcePath);
  } catch {
    throw new Error('Image file was not found');
  }
  if (!stats || typeof stats.isFile !== 'function' || !stats.isFile()) {
    throw new Error('Selected path is not a file');
  }
  if (typeof stats.size === 'number' && stats.size > MAX_IMPORT_BYTES) {
    throw new Error('Image exceeds the 25MB limit');
  }

  const sh = sharp || loadSharp();

  let metadata;
  try {
    metadata = await sh(sourcePath).metadata();
  } catch {
    throw new Error('Could not read image data; the file may be unsupported or corrupted');
  }

  let thumbnail;
  try {
    thumbnail = await sh(sourcePath)
      .rotate()
      .resize({ width: 160, height: 160, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch (error) {
    throw new Error(`Could not generate image preview: ${error.message || 'processing failed'}`);
  }

  return {
    dataUrl: `data:image/png;base64,${thumbnail.toString('base64')}`,
    width: metadata.width,
    height: metadata.height,
  };
}

/**
 * Import an image buffer into `saveDir`: resize down to `maxWidth` when
 * larger (never upscale), re-encode per the requested format, and write a
 * timestamped, sanitised file name. Animated GIF/WebP and GIF with `auto`
 * format are written byte-for-byte to preserve animation/colour.
 * @param {object} args
 * @returns {Promise<{filename: string, absolutePath: string, relativePath: string, width: number, height: number, bytes: number, format: string}>}
 */
async function importImage({
  input,
  filename = 'image',
  saveDir,
  options,
  sharp,
  fs: fsInjected,
  path: pathInjected,
  now,
} = {}) {
  const fsModule = fsInjected || require('fs');
  const pathModule = pathInjected || require('path');

  if (!Buffer.isBuffer(input)) {
    throw new Error('Image data is required');
  }
  if (input.length === 0) {
    throw new Error('Image data is empty');
  }
  if (input.length > MAX_IMPORT_BYTES) {
    throw new Error('Image exceeds the 25MB limit');
  }
  if (typeof saveDir !== 'string' || saveDir.trim().length === 0 || saveDir.includes('\0')) {
    throw new Error('Invalid save directory');
  }

  const normalizedOptions = validateImportOptions(options);
  const sh = sharp || loadSharp();

  let metadata;
  try {
    metadata = await sh(input).metadata();
  } catch {
    throw new Error('Could not read image data; the file may be unsupported or corrupted');
  }

  const rawFormat =
    metadata && typeof metadata.format === 'string' ? metadata.format.toLowerCase() : '';
  const inputFormat = rawFormat === 'jpg' ? 'jpeg' : rawFormat;
  if (!SUPPORTED_INPUT_FORMATS.has(inputFormat)) {
    throw new Error(`Unsupported image format: ${rawFormat || 'unknown'}`);
  }

  const width = metadata.width;
  const height = metadata.height;
  const pages = Number(metadata.pages) > 1 ? Number(metadata.pages) : 1;
  const animated = pages > 1;

  if (animated && normalizedOptions.format !== 'auto') {
    throw new Error('Animated images cannot be converted to another format');
  }

  let outputBuffer;
  let outExt;
  let outWidth;
  let outHeight;

  const keepOriginalBytes =
    animated || (inputFormat === 'gif' && normalizedOptions.format === 'auto');

  if (keepOriginalBytes) {
    outExt = inputFormat === 'jpeg' ? 'jpg' : inputFormat;
    outputBuffer = input;
    outWidth = width;
    outHeight = height;
  } else {
    outExt = outputExtensionFor(inputFormat, normalizedOptions.format);
    let pipeline = sh(input);
    if (typeof width === 'number' && width > normalizedOptions.maxWidth) {
      pipeline = pipeline.resize({
        width: normalizedOptions.maxWidth,
        withoutEnlargement: true,
      });
    }
    if (outExt === 'webp') {
      pipeline = pipeline.webp({ quality: normalizedOptions.quality });
    } else if (outExt === 'png') {
      pipeline = pipeline.png({ compressionLevel: 9 });
    } else if (outExt === 'jpg' || outExt === 'jpeg') {
      pipeline = pipeline.jpeg({ quality: normalizedOptions.quality, mozjpeg: true });
    } else {
      throw new Error(`Unsupported output format: ${outExt}`);
    }

    let result;
    try {
      result = await pipeline.toBuffer({ resolveWithObject: true });
    } catch (error) {
      throw new Error(`Could not convert image: ${error.message || 'processing failed'}`);
    }
    outputBuffer = result && result.data;
    const info = (result && result.info) || {};
    if (!Buffer.isBuffer(outputBuffer) || outputBuffer.length === 0) {
      throw new Error('Image conversion produced no output');
    }
    outWidth = typeof info.width === 'number' ? info.width : width;
    outHeight = typeof info.height === 'number' ? info.height : height;
  }

  const stem = sanitizeFileStem(filename);
  const rawStamp = typeof now === 'function' ? now() : now !== undefined ? now : Date.now();
  const stamp = String(rawStamp).replace(/[^0-9A-Za-z_-]/g, '') || String(Date.now());
  const outputName = `${stem}-${stamp}.${outExt}`;
  const resolvedSaveDir = pathModule.resolve(saveDir);
  const absolutePath = PathGuards.safeJoinWithin(resolvedSaveDir, outputName);
  if (!absolutePath) {
    throw new Error('Could not resolve a safe output path');
  }

  try {
    fsModule.mkdirSync(resolvedSaveDir, { recursive: true });
    fsModule.writeFileSync(absolutePath, outputBuffer);
  } catch (error) {
    throw new Error(`Could not save image: ${error.code || error.message || 'write failed'}`);
  }

  return {
    filename: outputName,
    absolutePath,
    relativePath: `assets/${outputName}`,
    width: outWidth,
    height: outHeight,
    bytes: outputBuffer.length,
    format: outExt,
  };
}

module.exports = {
  MAX_IMPORT_BYTES,
  DEFAULT_OPTIONS,
  validateImportOptions,
  sanitizeFileStem,
  outputExtensionFor,
  decodeBase64Image,
  createPreview,
  importImage,
};

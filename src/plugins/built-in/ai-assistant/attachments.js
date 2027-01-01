/**
 * Chat attachment helpers for the AI Assistant panel (renderer side).
 *
 * Pure CommonJS helpers for validating, normalising and budgeting image
 * attachments and for preparing request history. The main process performs
 * its own authoritative validation (`src/main/AiAttachments.js`) before any
 * data reaches a provider.
 *
 * Canonical attachment shape:
 *   { id: string, name: string, mime: string, size: number, dataUrl: string }
 *
 * @module AiChatAttachments
 */

const MAX_ATTACHMENTS_PER_MESSAGE = 4;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_MESSAGE_ATTACHMENT_BYTES = 12 * 1024 * 1024;
const MAX_REQUEST_ATTACHMENT_BYTES = 16 * 1024 * 1024;
const MAX_REQUEST_ATTACHMENTS = 12;
const MAX_MESSAGE_WINDOW = 12;
const MAX_NAME_LENGTH = 100;
const DEFAULT_FALLBACK_TITLE = 'Image chat';

const ALLOWED_IMAGE_MIMES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

let idCounter = 0;

function newAttachmentId(now = Date.now()) {
  idCounter += 1;
  return `att_${Math.max(0, Math.floor(Number(now) || 0)).toString(36)}_${idCounter.toString(36)}`;
}

/** Approximate decoded byte size of a base64 data URL, or 0 when invalid. */
function estimateDataUrlBytes(dataUrl) {
  if (typeof dataUrl !== 'string') return 0;
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return 0;
  const base64 = dataUrl.slice(comma + 1).trim();
  if (!base64) return 0;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/** Linear base64 scan (avoids regexp stack overflow on multi-MB data URLs). */
function isValidBase64Payload(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  const len = value.length;
  let padding = 0;
  for (let i = 0; i < len; i++) {
    const code = value.charCodeAt(i);
    if (code === 61) {
      if (padding >= 2 || i < len - 2) return false;
      padding++;
      continue;
    }
    if (padding > 0) return false;
    const isUpper = code >= 65 && code <= 90;
    const isLower = code >= 97 && code <= 122;
    const isDigit = code >= 48 && code <= 57;
    const isPlus = code === 43;
    const isSlash = code === 47;
    if (!(isUpper || isLower || isDigit || isPlus || isSlash)) return false;
  }
  return true;
}

/** Parse and validate a base64 image data URL; returns null when invalid. */
function parseImageDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > MAX_ATTACHMENT_BYTES * 2) return null;
  if (!dataUrl.startsWith('data:')) return null;
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return null;
  const meta = dataUrl.slice(5, comma).toLowerCase();
  if (!meta.endsWith(';base64')) return null;
  const mime = meta.slice(0, meta.length - ';base64'.length);
  if (!ALLOWED_IMAGE_MIMES.includes(mime)) return null;
  const base64 = dataUrl.slice(comma + 1);
  if (!isValidBase64Payload(base64)) return null;
  const bytes = estimateDataUrlBytes(dataUrl);
  if (bytes <= 0 || bytes > MAX_ATTACHMENT_BYTES) return null;
  return { mime, bytes };
}

/** Filesystem-safe display name: basename, no control chars, capped length. */
function sanitizeAttachmentName(value) {
  const raw = typeof value === 'string' ? value : '';
  const base = raw.replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
  const cleaned = base.replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  if (!cleaned) return 'image';
  return cleaned.length > MAX_NAME_LENGTH ? cleaned.slice(0, MAX_NAME_LENGTH) : cleaned;
}

/**
 * Validate and canonicalise one attachment input.
 * Accepts either a file-like `{ name, type, size }` plus `dataUrl`, or a
 * persisted `{ id, name, mime, size, dataUrl }` shape.
 * @returns {{id:string,name:string,mime:string,size:number,dataUrl:string}|null}
 */
function createAttachment(input) {
  if (!input || typeof input !== 'object') return null;
  const parsed = parseImageDataUrl(input.dataUrl);
  if (!parsed) return null;
  const id =
    typeof input.id === 'string' && input.id.trim() && input.id.length <= 120
      ? input.id.trim()
      : newAttachmentId();
  return {
    id,
    name: sanitizeAttachmentName(input.name),
    mime: parsed.mime,
    size: parsed.bytes,
    dataUrl: input.dataUrl,
  };
}

/** Sanitize a persisted/requested attachment list (count + size caps). */
function normalizeAttachments(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  let total = 0;
  for (const raw of value) {
    if (result.length >= MAX_ATTACHMENTS_PER_MESSAGE) break;
    const attachment = createAttachment(raw);
    if (!attachment) continue;
    if (total + attachment.size > MAX_MESSAGE_ATTACHMENT_BYTES) continue;
    total += attachment.size;
    result.push(attachment);
  }
  return result;
}

function attachmentTotalBytes(attachments) {
  if (!Array.isArray(attachments)) return 0;
  return attachments.reduce(
    (sum, item) => sum + (item && Number.isFinite(item.size) ? item.size : 0),
    0
  );
}

/**
 * Check a browser File before reading it. Returns `{ ok, error?, message? }`.
 */
function validateImageFile(file) {
  if (!file || typeof file !== 'object') {
    return { ok: false, error: 'invalid_file', message: 'Choose an image file to attach.' };
  }
  const mime = typeof file.type === 'string' ? file.type.toLowerCase() : '';
  if (!ALLOWED_IMAGE_MIMES.includes(mime)) {
    return {
      ok: false,
      error: 'unsupported_type',
      message: 'Unsupported image type. Use PNG, JPEG, WebP or GIF.',
    };
  }
  const size = typeof file.size === 'number' && Number.isFinite(file.size) ? file.size : 0;
  if (size <= 0) {
    return { ok: false, error: 'empty_file', message: 'Image file is empty.' };
  }
  if (size > MAX_ATTACHMENT_BYTES) {
    return { ok: false, error: 'too_large', message: 'Image is too large (maximum 5 MB).' };
  }
  return { ok: true };
}

/** Human-readable byte size for attachment chips. */
function formatAttachmentSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Build the bounded chat history sent to the provider.
 *
 * Keeps the last `maxMessages` turns and includes image attachments from the
 * newest messages within an overall byte/count budget; attachments on older
 * messages are stripped so long chats cannot balloon a request.
 *
 * @param {Array<object>} messages
 * @param {object} [options]
 * @returns {Array<object>}
 */
function buildRequestMessages(messages, options = {}) {
  if (!Array.isArray(messages)) return [];
  const maxMessages = Number.isFinite(options.maxMessages)
    ? options.maxMessages
    : MAX_MESSAGE_WINDOW;
  const maxAttachments = Number.isFinite(options.maxAttachments)
    ? options.maxAttachments
    : MAX_REQUEST_ATTACHMENTS;
  const maxBytes = Number.isFinite(options.maxBytes)
    ? options.maxBytes
    : MAX_REQUEST_ATTACHMENT_BYTES;

  const sliced = messages.slice(-Math.max(1, maxMessages));
  const result = sliced.map((message) => {
    const base = {
      role: message && message.role,
      content: message && typeof message.content === 'string' ? message.content : '',
    };
    const attachments = normalizeAttachments(message && message.attachments);
    if (attachments.length) base.attachments = attachments;
    return base;
  });

  let keptCount = 0;
  let keptBytes = 0;
  for (let i = result.length - 1; i >= 0; i -= 1) {
    const message = result[i];
    if (!Array.isArray(message.attachments) || message.attachments.length === 0) continue;
    const kept = [];
    for (const attachment of message.attachments) {
      if (keptCount >= maxAttachments) break;
      if (keptBytes + attachment.size > maxBytes) break;
      kept.push(attachment);
      keptCount += 1;
      keptBytes += attachment.size;
    }
    if (kept.length === 0) {
      delete message.attachments;
      if (!message.content.trim()) message.content = '[Earlier image attachment omitted]';
    } else if (kept.length !== message.attachments.length) {
      message.attachments = kept;
    }
  }

  return result;
}

module.exports = {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MAX_REQUEST_ATTACHMENT_BYTES,
  MAX_REQUEST_ATTACHMENTS,
  MAX_MESSAGE_WINDOW,
  ALLOWED_IMAGE_MIMES,
  DEFAULT_FALLBACK_TITLE,
  newAttachmentId,
  estimateDataUrlBytes,
  parseImageDataUrl,
  sanitizeAttachmentName,
  createAttachment,
  normalizeAttachments,
  attachmentTotalBytes,
  validateImageFile,
  formatAttachmentSize,
  buildRequestMessages,
};

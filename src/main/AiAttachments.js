/**
 * Main-process validation and shaping for AI chat image attachments.
 *
 * The renderer validates attachments for UX, but this module is the trust
 * boundary: every request is re-validated (MIME, base64 data-URL shape, byte
 * caps, per-message and per-request limits, sanitized names) before it can
 * reach a provider. It also converts canonical attachment messages into the
 * OpenAI (image_url) and Anthropic (base64 image blocks) request shapes.
 *
 * Pure CommonJS with no Electron imports, so tests run directly.
 *
 * @module AiAttachments
 */

const MAX_ATTACHMENTS_PER_MESSAGE = 4;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_MESSAGE_ATTACHMENT_BYTES = 12 * 1024 * 1024;
const MAX_REQUEST_ATTACHMENT_BYTES = 16 * 1024 * 1024;
const MAX_REQUEST_ATTACHMENTS = 12;
const MAX_NAME_LENGTH = 100;

const ALLOWED_IMAGE_MIMES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

let idCounter = 0;

function newAttachmentId(now = Date.now()) {
  idCounter += 1;
  return `att_${Math.max(0, Math.floor(Number(now) || 0)).toString(36)}_${idCounter.toString(36)}`;
}

function estimateBase64Bytes(base64) {
  if (typeof base64 !== 'string' || !base64) return 0;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/**
 * Scan base64 characters linearly. Avoids a multi-megabyte anchored regex,
 * which can overflow the regexp stack on some V8 builds for images near the
 * 5 MB cap.
 */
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

/**
 * Parse and validate a base64 image data URL.
 * @returns {{mime:string, base64:string, bytes:number}|null}
 */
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
  const bytes = estimateBase64Bytes(base64);
  if (bytes <= 0 || bytes > MAX_ATTACHMENT_BYTES) return null;
  return { mime, base64, bytes };
}

function sanitizeAttachmentName(value) {
  const raw = typeof value === 'string' ? value : '';
  const base = raw.replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
  const cleaned = base.replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  if (!cleaned) return 'image';
  return cleaned.length > MAX_NAME_LENGTH ? cleaned.slice(0, MAX_NAME_LENGTH) : cleaned;
}

/** Validate one client attachment; returns normalized copy or error info. */
function validateAttachment(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, code: 'invalid_attachment', error: 'Attachment data is invalid.' };
  }
  const parsed = parseImageDataUrl(raw.dataUrl);
  if (!parsed) {
    return {
      ok: false,
      code: 'invalid_attachment',
      error:
        'Image attachment is invalid. Use PNG, JPEG, WebP or GIF up to 5 MB. It may be too large or use an unsupported format.',
    };
  }
  const id =
    typeof raw.id === 'string' && raw.id.trim() && raw.id.length <= 120
      ? raw.id.trim()
      : newAttachmentId();
  return {
    ok: true,
    attachment: {
      id,
      name: sanitizeAttachmentName(raw.name),
      mime: parsed.mime,
      size: parsed.bytes,
      dataUrl: raw.dataUrl,
    },
  };
}

/**
 * Validate and sanitize every message + attachment in a completion request.
 *
 * @param {*} messages
 * @returns {{ok:boolean, messages?:Array, attachmentCount?:number,
 *            attachmentBytes?:number, error?:string, code?:string}}
 */
function inspectRequest(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: false, code: 'no_messages', error: 'No messages provided.' };
  }

  let totalAttachments = 0;
  let totalBytes = 0;
  const sanitized = [];

  for (const raw of messages) {
    if (!raw || typeof raw !== 'object') {
      return {
        ok: false,
        code: 'invalid_message',
        error: 'Each message must be an object with a role and content.',
      };
    }
    const message = { role: raw.role, content: raw.content };
    if (raw.attachments !== undefined && raw.attachments !== null) {
      if (!Array.isArray(raw.attachments)) {
        return { ok: false, code: 'invalid_attachment', error: 'Attachment list is invalid.' };
      }
      const attachments = [];
      let messageBytes = 0;
      for (const entry of raw.attachments) {
        if (attachments.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
          return {
            ok: false,
            code: 'too_many_attachments',
            error: `Too many images in one message (maximum ${MAX_ATTACHMENTS_PER_MESSAGE}).`,
          };
        }
        const check = validateAttachment(entry);
        if (!check.ok) return check;
        messageBytes += check.attachment.size;
        if (messageBytes > MAX_MESSAGE_ATTACHMENT_BYTES) {
          return {
            ok: false,
            code: 'attachments_too_large',
            error: 'Images in one message exceed the 12 MB total limit.',
          };
        }
        attachments.push(check.attachment);
      }
      if (attachments.length > 0) {
        totalAttachments += attachments.length;
        totalBytes += messageBytes;
        if (totalAttachments > MAX_REQUEST_ATTACHMENTS) {
          return {
            ok: false,
            code: 'too_many_attachments',
            error: `Too many images in this request (maximum ${MAX_REQUEST_ATTACHMENTS}).`,
          };
        }
        if (totalBytes > MAX_REQUEST_ATTACHMENT_BYTES) {
          return {
            ok: false,
            code: 'attachments_too_large',
            error: 'Attached images exceed the 16 MB request limit.',
          };
        }
        message.attachments = attachments;
      }
    }
    sanitized.push(message);
  }

  return {
    ok: true,
    messages: sanitized,
    attachmentCount: totalAttachments,
    attachmentBytes: totalBytes,
  };
}

/** True when any message in the list carries at least one attachment. */
function hasAttachments(messages) {
  if (!Array.isArray(messages)) return false;
  return messages.some(
    (message) => message && Array.isArray(message.attachments) && message.attachments.length > 0
  );
}

/** Convert one message to OpenAI chat-completions content (text or parts). */
function toOpenAiMessage(message) {
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  if (attachments.length === 0) return { role: message.role, content: message.content };
  const parts = [];
  if (typeof message.content === 'string' && message.content.length > 0) {
    parts.push({ type: 'text', text: message.content });
  } else if (Array.isArray(message.content)) {
    parts.push(...message.content);
  }
  for (const attachment of attachments) {
    parts.push({ type: 'image_url', image_url: { url: attachment.dataUrl } });
  }
  return { role: message.role, content: parts };
}

/** Convert one message to Anthropic messages content (text + image blocks). */
function toAnthropicMessage(message) {
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  if (attachments.length === 0) return { role: message.role, content: message.content };
  const blocks = [];
  for (const attachment of attachments) {
    const parsed = parseImageDataUrl(attachment.dataUrl);
    if (!parsed) continue;
    blocks.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: parsed.mime,
        data: parsed.base64,
      },
    });
  }
  if (typeof message.content === 'string' && message.content.length > 0) {
    blocks.push({ type: 'text', text: message.content });
  } else if (Array.isArray(message.content)) {
    blocks.push(...message.content);
  }
  return { role: message.role, content: blocks };
}

function toOpenAiMessages(messages) {
  return (Array.isArray(messages) ? messages : []).map(toOpenAiMessage);
}

function toAnthropicMessages(messages) {
  return (Array.isArray(messages) ? messages : []).map(toAnthropicMessage);
}

module.exports = {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MAX_REQUEST_ATTACHMENT_BYTES,
  MAX_REQUEST_ATTACHMENTS,
  ALLOWED_IMAGE_MIMES,
  parseImageDataUrl,
  sanitizeAttachmentName,
  validateAttachment,
  inspectRequest,
  hasAttachments,
  toOpenAiMessage,
  toAnthropicMessage,
  toOpenAiMessages,
  toAnthropicMessages,
};

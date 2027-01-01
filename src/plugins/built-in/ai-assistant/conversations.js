/**
 * Conversation persistence helpers for the AI Assistant chat panel.
 *
 * Pure CommonJS — no DOM, no IPC, no Electron. The panel injects load/save
 * adapters; these helpers own the canonical conversation shape, sanitisation
 * caps, title derivation, search and immutable list mutations so the panel
 * stays thin and the rules are unit-testable on their own.
 *
 * Canonical shape:
 *   {
 *     id: string,
 *     title: string,
 *     messages: Array<{ role: 'user'|'assistant', content: string }>,
 *     createdAt: number (epoch ms),
 *     updatedAt: number (epoch ms)
 *   }
 *
 * @module AiConversations
 */

const {
  normalizeAttachments,
  MAX_ATTACHMENTS_PER_MESSAGE,
  DEFAULT_FALLBACK_TITLE,
} = require('./attachments');

const DEFAULT_TITLE = 'New chat';
const MAX_MESSAGES_PER_CONVERSATION = 200;
const MAX_CONVERSATIONS = 100;
const MAX_TITLE_LENGTH = 48;
const MAX_SUMMARY_LENGTH = 30000;

let idCounter = 0;

/** Monotonic fallback id: timestamp + counter + random suffix. */
function newConversationId(now = Date.now()) {
  idCounter += 1;
  const stamp = Math.max(0, Math.floor(Number(now) || 0)).toString(36);
  const random = Math.random().toString(36).slice(2, 8);
  return `conv_${stamp}_${idCounter.toString(36)}_${random}`;
}

/** Coerce a persisted timestamp (number or date string) to epoch ms. */
function toTimestamp(value, fallback = 0) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallback;
}

/** Trim a title, returning '' for non-strings/blank values. */
function normalizeTitle(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Map stored role spellings onto the two canonical roles. */
function normalizeRole(role) {
  if (typeof role !== 'string') return null;
  const lowered = role.trim().toLowerCase();
  if (lowered === 'user') return 'user';
  if (lowered === 'assistant' || lowered === 'ai' || lowered === 'model') return 'assistant';
  return null;
}

/** Sanitize a message list, dropping invalid entries and capping length. */
function normalizeMessages(value) {
  if (!Array.isArray(value)) return [];
  const messages = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const role = normalizeRole(raw.role);
    const content = typeof raw.content === 'string' ? raw.content : '';
    const attachments = normalizeAttachments(raw.attachments);
    if (!role || (!content.trim() && attachments.length === 0)) continue;
    const message = { role, content };
    if (attachments.length) {
      message.attachments = attachments.slice(0, MAX_ATTACHMENTS_PER_MESSAGE);
    }
    messages.push(message);
  }
  return messages.slice(-MAX_MESSAGES_PER_CONVERSATION);
}

function normalizeFolder(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  return cleaned.length > 1000 ? cleaned.slice(0, 1000) : cleaned;
}

/** Compacted-context summary (from /compact), trimmed and size-capped. */
function normalizeSummary(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed.length > MAX_SUMMARY_LENGTH
    ? `${trimmed.slice(0, MAX_SUMMARY_LENGTH - 1)}…`
    : trimmed;
}

/** Newest-updated first; deterministic tie-breaks on createdAt then id. */
function compareConversations(a, b) {
  const updatedDiff = (b.updatedAt || 0) - (a.updatedAt || 0);
  if (updatedDiff !== 0) return updatedDiff;
  const createdDiff = (b.createdAt || 0) - (a.createdAt || 0);
  if (createdDiff !== 0) return createdDiff;
  const aid = String(a.id || '');
  const bid = String(b.id || '');
  if (aid < bid) return -1;
  if (aid > bid) return 1;
  return 0;
}

/** Sanitize one persisted conversation; null when it is unusable. */
function normalizeConversation(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const messages = normalizeMessages(raw.messages);
  const createdAtRaw = toTimestamp(raw.createdAt, 0);
  const updatedAtRaw = toTimestamp(raw.updatedAt, 0);
  const conversation = {
    id,
    title: normalizeTitle(raw.title) || deriveTitle(messages),
    messages,
    createdAt: createdAtRaw || updatedAtRaw,
    updatedAt: updatedAtRaw || createdAtRaw,
  };
  const folder = normalizeFolder(raw.folder);
  if (folder) conversation.folder = folder;
  const summary = normalizeSummary(raw.summary);
  if (summary) conversation.summary = summary;
  return conversation;
}

/**
 * Create a canonical conversation.
 *
 * @param {object} [options]
 * @param {string} [options.id] Explicit id (generated when omitted/blank)
 * @param {string} [options.title] Explicit title (derived from messages when omitted)
 * @param {Array<object>} [options.messages] Initial messages
 * @param {number|string} [options.now] Deterministic timestamp for tests
 * @returns {{id:string,title:string,messages:Array,createdAt:number,updatedAt:number}}
 */
function createConversation({ id, title, messages = [], folder, summary, now } = {}) {
  const timestamp = toTimestamp(now, 0) || Date.now();
  const normalizedMessages = normalizeMessages(messages);
  const normalizedId =
    typeof id === 'string' && id.trim() ? id.trim() : newConversationId(timestamp);
  const conversation = {
    id: normalizedId,
    title: normalizeTitle(title) || deriveTitle(normalizedMessages),
    messages: normalizedMessages,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const normalizedFolder = normalizeFolder(folder);
  if (normalizedFolder) conversation.folder = normalizedFolder;
  const normalizedSummary = normalizeSummary(summary);
  if (normalizedSummary) conversation.summary = normalizedSummary;
  return conversation;
}

/**
 * Title derived from the first non-empty user message, single line and capped
 * at 48 characters including the trailing ellipsis.
 *
 * @param {Array<object>} messages
 * @param {string} [fallback]
 * @returns {string}
 */
function deriveTitle(messages, fallback = DEFAULT_TITLE) {
  const safeFallback = normalizeTitle(fallback) || DEFAULT_TITLE;
  if (!Array.isArray(messages)) return safeFallback;
  const first = messages.find(
    (message) =>
      message &&
      message.role === 'user' &&
      typeof message.content === 'string' &&
      message.content.trim()
  );
  if (!first) {
    const imageMessage = Array.isArray(messages)
      ? messages.find(
          (message) =>
            message &&
            message.role === 'user' &&
            Array.isArray(message.attachments) &&
            message.attachments.length > 0
        )
      : null;
    if (!imageMessage) return safeFallback;
    const firstName =
      imageMessage.attachments[0] && typeof imageMessage.attachments[0].name === 'string'
        ? imageMessage.attachments[0].name.trim()
        : '';
    const titleSource = firstName ? `Image: ${firstName}` : DEFAULT_FALLBACK_TITLE;
    return titleSource.length <= MAX_TITLE_LENGTH
      ? titleSource
      : `${titleSource.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`;
  }
  const singleLine = first.content.replace(/\s+/g, ' ').trim();
  if (!singleLine) return safeFallback;
  if (singleLine.length <= MAX_TITLE_LENGTH) return singleLine;
  return `${singleLine.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`;
}

/**
 * Sanitize a persisted conversation array: drop invalid entries, dedupe ids
 * (first occurrence wins), cap messages per conversation, sort newest-updated
 * first and keep at most 100 conversations.
 *
 * @param {*} value Persisted value (array expected)
 * @returns {Array<object>}
 */
function normalizeConversations(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const conversations = [];
  for (const raw of value) {
    const conversation = normalizeConversation(raw);
    if (!conversation || seen.has(conversation.id)) continue;
    seen.add(conversation.id);
    conversations.push(conversation);
  }
  conversations.sort(compareConversations);
  return conversations.slice(0, MAX_CONVERSATIONS);
}

/**
 * Case-insensitive search across conversation titles and message contents.
 * An empty query returns every conversation. Always sorted updatedAt desc.
 *
 * @param {Array<object>} conversations
 * @param {string} query
 * @returns {Array<object>} new sorted array
 */
function searchConversations(conversations, query) {
  if (!Array.isArray(conversations)) return [];
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const matches = conversations.filter((conversation) => {
    if (!conversation || typeof conversation !== 'object') return false;
    if (!needle) return true;
    const title = typeof conversation.title === 'string' ? conversation.title : '';
    if (title.toLowerCase().includes(needle)) return true;
    if (!Array.isArray(conversation.messages)) return false;
    return conversation.messages.some((message) => {
      if (!message) return false;
      if (typeof message.content === 'string' && message.content.toLowerCase().includes(needle)) {
        return true;
      }
      if (!Array.isArray(message.attachments)) return false;
      return message.attachments.some(
        (attachment) =>
          attachment &&
          typeof attachment.name === 'string' &&
          attachment.name.toLowerCase().includes(needle)
      );
    });
  });
  return matches.slice().sort(compareConversations);
}

/**
 * Replace a conversation by id, or prepend it when new. Returns a new array
 * sorted updatedAt desc without mutating the input.
 *
 * @param {Array<object>} conversations
 * @param {object} conversation
 * @returns {Array<object>}
 */
function upsertConversation(conversations, conversation) {
  const list = Array.isArray(conversations) ? conversations.slice() : [];
  if (
    !conversation ||
    typeof conversation !== 'object' ||
    typeof conversation.id !== 'string' ||
    !conversation.id
  ) {
    list.sort(compareConversations);
    return list;
  }
  const index = list.findIndex((entry) => entry && entry.id === conversation.id);
  if (index === -1) {
    list.unshift(conversation);
  } else {
    list[index] = conversation;
  }
  list.sort(compareConversations);
  return list;
}

/**
 * Remove a conversation by id. Returns a new array.
 *
 * @param {Array<object>} conversations
 * @param {string} id
 * @returns {Array<object>}
 */
function deleteConversation(conversations, id) {
  if (!Array.isArray(conversations)) return [];
  return conversations.filter((entry) => entry && entry.id !== id);
}

/**
 * Rename a conversation. Titles are trimmed and must be at least one
 * character; a blank title leaves the list unchanged. Returns a new array and
 * never mutates the input entries.
 *
 * @param {Array<object>} conversations
 * @param {string} id
 * @param {string} title
 * @returns {Array<object>}
 */
function renameConversation(conversations, id, title) {
  if (!Array.isArray(conversations)) return [];
  const trimmed = normalizeTitle(title);
  if (!id || !trimmed) return conversations.slice();
  return conversations.map((conversation) =>
    conversation && conversation.id === id ? { ...conversation, title: trimmed } : conversation
  );
}

/**
 * Produce a JSON-safe, normalized snapshot suitable for persistence. The
 * returned objects are fresh copies, so later in-memory edits cannot leak
 * into a save payload that is still being written.
 *
 * @param {Array<object>} conversations
 * @returns {Array<object>}
 */
function serializeConversations(conversations) {
  return normalizeConversations(conversations).map((conversation) => {
    const snapshot = {
      id: conversation.id,
      title: conversation.title,
      messages: conversation.messages.map((message) => {
        const persisted = {
          role: message.role,
          content: message.content,
        };
        if (Array.isArray(message.attachments) && message.attachments.length) {
          persisted.attachments = message.attachments.map((attachment) => ({ ...attachment }));
        }
        return persisted;
      }),
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
    };
    if (conversation.folder) snapshot.folder = conversation.folder;
    if (conversation.summary) snapshot.summary = conversation.summary;
    return snapshot;
  });
}

/**
 * Parse persisted JSON. Invalid JSON, non-array payloads and garbage entries
 * yield a sanitized array (never throws).
 *
 * @param {*} raw JSON string (or already-parsed array)
 * @returns {Array<object>}
 */
function parseConversationsJson(raw) {
  if (Array.isArray(raw)) return normalizeConversations(raw);
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    return normalizeConversations(JSON.parse(raw));
  } catch {
    return [];
  }
}

module.exports = {
  DEFAULT_TITLE,
  MAX_MESSAGES_PER_CONVERSATION,
  MAX_CONVERSATIONS,
  MAX_TITLE_LENGTH,
  MAX_SUMMARY_LENGTH,
  normalizeSummary,
  createConversation,
  normalizeConversations,
  deriveTitle,
  searchConversations,
  upsertConversation,
  deleteConversation,
  renameConversation,
  serializeConversations,
  parseConversationsJson,
};

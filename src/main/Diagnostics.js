'use strict';

/**
 * Opt-in, privacy-safe diagnostics capture pipeline.
 *
 * Diagnostics are OFF by default. Nothing is captured or persisted until the
 * user explicitly enables diagnostics through `setEnabled(true)`. Capture never
 * performs network I/O; `submitReport` is the only path that can call an
 * uploader and requires an explicit `consent: true` argument on every call.
 *
 * Privacy:
 *   - Events are sanitized before they enter the ring buffer (and again when
 *     loaded from a store that may have been edited or corrupted).
 *   - Sensitive context keys (passwords, tokens, API keys, cookies,
 *     credentials, etc.) are replaced with `[REDACTED]`.
 *   - Strings are scrubbed for emails, bearer tokens, common API key formats,
 *     long hex/base64-like tokens, URL credentials and user home directories.
 *   - Context is limited to plain objects, 3 levels deep, 20 keys per object
 *     and 500 characters per string. Messages are capped at 1000 characters
 *     and stacks at 4000.
 *   - `process.env` values and the machine hostname are never read.
 *
 * Persistence:
 *   - State is stored under `storageKey` as `{ enabled, events }` using the
 *     app store contract (`get`/`set`), a `Map`, or in-memory when omitted.
 *   - Store read/write failures and corrupt stored values are tolerated: the
 *     in-memory state remains authoritative and capture never throws.
 *   - Toggling diagnostics off keeps previously captured events (they are
 *     never uploaded automatically); use `clear()` to remove them.
 *
 * Timestamps are ISO 8601 in Asia/Kolkata (+05:30), matching the rest of the
 * main process.
 *
 * @module Diagnostics
 */

const DEFAULT_MAX_EVENTS = 100;
const DEFAULT_STORAGE_KEY = 'diagnostics';
const MAX_DEPTH = 3;
const MAX_KEYS = 20;
const MAX_STRING_LENGTH = 500;
const MAX_MESSAGE_LENGTH = 1000;
const MAX_STACK_LENGTH = 4000;
const MAX_META_LENGTH = 200;
const MAX_KEY_LENGTH = 200;
const MAX_UPLOAD_ERROR_LENGTH = 500;
const MAX_TIMESTAMP_LENGTH = 64;

const REDACTED = '[REDACTED]';
const EMAIL_MASK = '<email>';
const TRUNCATED = '[Truncated]';
const UNREADABLE = '[Unreadable]';
const UNSERIALIZABLE = '[Unserializable]';
const IST_OFFSET_MS = 330 * 60 * 1000; // +05:30

const ALLOWED_LEVELS = Object.freeze(['error', 'warn', 'info']);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SENSITIVE_EXACT_KEYS = new Set(['key', 'pwd', 'pin', 'auth', 'bearer', 'jwt', 'dsn']);
const SENSITIVE_KEY_PARTS = Object.freeze([
  'password',
  'passwd',
  'passphrase',
  'secret',
  'token',
  'apikey',
  'authorization',
  'cookie',
  'credential',
  'privatekey',
  'accesskey',
  'masterkey',
  'secretkey',
  'signingkey',
  'encryptionkey',
  'sessionkey',
]);

// Home paths are scrubbed before token patterns so a path containing an
// email-like segment cannot mask the username replacement.
const UNIX_HOME_PATTERN = /(?:\/home|\/Users)\/[^/\s"'<>]+/g;
const WINDOWS_HOME_PATTERN = /[A-Za-z]:[\\/]Users[\\/][^\\/\s"'<>]+/gi;
const URL_CREDENTIALS_PATTERN = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+)(?::([^/\s@]*))?@/gi;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g;
const SK_KEY_PATTERN = /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{6,}/g;
const GITHUB_PAT_PATTERN = /\bgithub_pat_[A-Za-z0-9_]{6,}\b/g;
const GITHUB_TOKEN_PATTERN = /\bgh[pousr]_[A-Za-z0-9]{6,}\b/g;
const AWS_KEY_PATTERN = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g;
const HEX_TOKEN_PATTERN = /\b[A-Fa-f0-9]{32,}\b/g;
// Base64-like matches are redacted only when mixed-case plus a digit/symbol,
// so long lowercase words and ordinary file paths are left intact.
const BASE64_LIKE_PATTERN = /(?<![A-Za-z0-9])([A-Za-z0-9+_-]{40,}={0,2})(?![A-Za-z0-9])/g;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function stripControlChars(value) {
  return String(value).replace(/[\u0000-\u001F\u007F]/g, '');
}

/** Strip control characters but keep newlines and tabs (for stack traces). */
function stripControlCharsPreserveLines(value) {
  return String(value)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

function truncate(value, maxLength) {
  const text = String(value);
  if (text.length <= maxLength) return text;
  if (maxLength <= 3) return text.slice(0, Math.max(0, maxLength));
  return `${text.slice(0, maxLength - 3)}...`;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toHomePathRegExp(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim().replace(/[\\/]+$/, '');
  if (trimmed.length < 2 || !/[\\/]/.test(trimmed)) return null;
  const pattern = trimmed.split(/[\\/]/).map(escapeRegExp).join('[\\\\/]+');
  if (!pattern) return null;
  return new RegExp(pattern, 'gi');
}

function collectHomePathRegExps(homeDir, paths) {
  const candidates = [];
  if (typeof homeDir === 'string') {
    candidates.push(homeDir);
  } else if (Array.isArray(homeDir)) {
    candidates.push(...homeDir);
  }
  if (typeof paths === 'string') {
    candidates.push(paths);
  } else if (Array.isArray(paths)) {
    candidates.push(...paths);
  }
  const patterns = [];
  for (const candidate of candidates) {
    const pattern = toHomePathRegExp(candidate);
    if (pattern) patterns.push(pattern);
  }
  return patterns;
}

function looksLikeSecretToken(token) {
  if (typeof token !== 'string') return false;
  const hasLower = /[a-z]/.test(token);
  const hasUpper = /[A-Z]/.test(token);
  const hasDigit = /[0-9]/.test(token);
  const hasSymbol = /[+=]/.test(token);
  return hasLower && hasUpper && (hasDigit || hasSymbol);
}

/**
 * Redact sensitive patterns from an arbitrary value and return a string.
 * Pure and side-effect free; `null` / `undefined` become `''`.
 *
 * `options.homeDir` (string or array) and `options.paths` (string or array)
 * add exact home-directory prefixes to replace with `~`. Even without them,
 * `/home/<user>`, `/Users/<user>` and `C:\Users\<user>` are replaced with `~`.
 *
 * @param {*} value
 * @param {{ homeDir?: string|string[], paths?: string|string[] }} [options]
 * @returns {string}
 */
function redactString(value, options = {}) {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string' ? value : String(value);
  if (!text) return text;

  const opts = options && typeof options === 'object' ? options : {};
  for (const pattern of collectHomePathRegExps(opts.homeDir, opts.paths)) {
    text = text.replace(pattern, '~');
  }
  // Windows drive paths run first so `C:/Users/x` is not partially matched by
  // the Unix pattern, which would leave a dangling `C:` prefix behind.
  text = text.replace(WINDOWS_HOME_PATTERN, '~');
  text = text.replace(UNIX_HOME_PATTERN, '~');

  text = text.replace(URL_CREDENTIALS_PATTERN, `$1${REDACTED}@`);
  text = text.replace(EMAIL_PATTERN, EMAIL_MASK);
  text = text.replace(BEARER_PATTERN, `Bearer ${REDACTED}`);
  text = text.replace(JWT_PATTERN, REDACTED);
  text = text.replace(SK_KEY_PATTERN, REDACTED);
  text = text.replace(GITHUB_PAT_PATTERN, REDACTED);
  text = text.replace(GITHUB_TOKEN_PATTERN, REDACTED);
  text = text.replace(AWS_KEY_PATTERN, REDACTED);
  text = text.replace(HEX_TOKEN_PATTERN, REDACTED);
  text = text.replace(BASE64_LIKE_PATTERN, (match, token) =>
    looksLikeSecretToken(token) ? REDACTED : match
  );

  return text;
}

function isSensitiveKey(key) {
  const normalized = String(key)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (!normalized) return false;
  if (SENSITIVE_EXACT_KEYS.has(normalized)) return true;
  return SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part));
}

function normalizeLimits(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const positiveInt = (value, fallback) =>
    Number.isInteger(value) && value > 0 ? value : fallback;
  return {
    maxDepth: positiveInt(opts.maxDepth, MAX_DEPTH),
    maxKeys: positiveInt(opts.maxKeys, MAX_KEYS),
    maxStringLength: positiveInt(opts.maxStringLength, MAX_STRING_LENGTH),
    homeDir: opts.homeDir,
    paths: opts.paths,
  };
}

function sanitizeContextString(value, limits) {
  const stripped = stripControlChars(value);
  return truncate(redactString(stripped, limits), limits.maxStringLength);
}

function sanitizeValue(value, depth, limits) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string') return sanitizeContextString(value, limits);
  if (type === 'number') return Number.isFinite(value) ? value : String(value);
  if (type === 'boolean') return value;
  if (type === 'bigint') return truncate(String(value), limits.maxStringLength);
  if (type === 'undefined') return undefined;
  if (type === 'function' || type === 'symbol') return UNSERIALIZABLE;

  if (Array.isArray(value)) {
    if (depth > limits.maxDepth) return TRUNCATED;
    const result = [];
    const length = Math.min(value.length, limits.maxKeys);
    for (let i = 0; i < length; i += 1) {
      let item;
      try {
        item = sanitizeValue(value[i], depth + 1, limits);
      } catch {
        item = UNREADABLE;
      }
      result.push(item === undefined ? null : item);
    }
    return result;
  }

  if (!isPlainObject(value)) return UNSERIALIZABLE;
  if (depth > limits.maxDepth) return TRUNCATED;
  return sanitizePlainObject(value, depth, limits);
}

function sanitizePlainObject(object, depth, limits) {
  const result = {};
  const keys = Object.keys(object);
  let count = 0;
  for (let i = 0; i < keys.length && count < limits.maxKeys; i += 1) {
    const rawKey = keys[i];
    const key = truncate(redactString(stripControlChars(rawKey), limits), MAX_KEY_LENGTH);
    if (!key || UNSAFE_KEYS.has(rawKey) || UNSAFE_KEYS.has(key)) continue;
    if (isSensitiveKey(key)) {
      result[key] = REDACTED;
      count += 1;
      continue;
    }
    let rawValue;
    try {
      rawValue = object[rawKey];
    } catch {
      result[key] = UNREADABLE;
      count += 1;
      continue;
    }
    const sanitized = sanitizeValue(rawValue, depth + 1, limits);
    if (sanitized === undefined) continue;
    result[key] = sanitized;
    count += 1;
  }
  return result;
}

/**
 * Sanitize an arbitrary context value into a JSON-safe plain object.
 * Non-plain roots (arrays, Dates, Maps, primitives, null) become `{}`; nested
 * non-plain objects become `[Unserializable]`. Sensitive keys are redacted
 * case-insensitively. Depth, key count and string length are bounded.
 *
 * @param {*} context
 * @param {{ homeDir?: string|string[], paths?: string|string[], maxDepth?: number, maxKeys?: number, maxStringLength?: number }} [options]
 * @returns {Object}
 */
function sanitizeContext(context, options = {}) {
  if (!isPlainObject(context)) return {};
  return sanitizePlainObject(context, 0, normalizeLimits(options));
}

function formatTimestamp(ms) {
  const shifted = new Date(ms + IST_OFFSET_MS);
  const pad = (value) => String(value).padStart(2, '0');
  return (
    `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}` +
    `T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}` +
    '+05:30'
  );
}

function createMemoryStore() {
  const data = new Map();
  return {
    get: (key) => (data.has(key) ? data.get(key) : undefined),
    set: (key, value) => {
      data.set(key, value);
    },
  };
}

function resolveStore(store) {
  if (store === undefined || store === null) return createMemoryStore();
  if (store instanceof Map) {
    return {
      get: (key) => (store.has(key) ? store.get(key) : undefined),
      set: (key, value) => {
        store.set(key, value);
      },
    };
  }
  if (typeof store.get === 'function' && typeof store.set === 'function') {
    return {
      get: (key) => store.get(key),
      set: (key, value) => store.set(key, value),
    };
  }
  return createMemoryStore();
}

function normalizeMaxEvents(value) {
  const numeric = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < 1) return DEFAULT_MAX_EVENTS;
  return Math.floor(numeric);
}

function normalizeStorageKey(value) {
  if (typeof value !== 'string') return DEFAULT_STORAGE_KEY;
  const trimmed = value.trim();
  return trimmed || DEFAULT_STORAGE_KEY;
}

function normalizeMeta(value, fallback) {
  if (value === undefined || value === null) return fallback;
  let text;
  if (typeof value === 'string') {
    text = value;
  } else if (typeof value === 'number' && Number.isFinite(value)) {
    text = String(value);
  } else if (typeof value === 'boolean') {
    text = String(value);
  } else {
    return fallback;
  }
  return truncate(redactString(stripControlChars(text)).trim(), MAX_META_LENGTH);
}

function normalizeLevel(level) {
  if (typeof level === 'string') {
    const lowered = level.toLowerCase();
    if (ALLOWED_LEVELS.includes(lowered)) return lowered;
  }
  return 'info';
}

function sanitizeTextField(value, maxLength, preserveLines, redactOptions) {
  const raw = value === null || value === undefined ? '' : String(value);
  const stripped = preserveLines ? stripControlCharsPreserveLines(raw) : stripControlChars(raw);
  return truncate(redactString(stripped, redactOptions), maxLength);
}

function describeError(error) {
  if (error === null || error === undefined) {
    return { message: 'Unknown error', stack: '' };
  }
  if (typeof error === 'string') {
    return { message: error || 'Unknown error', stack: '' };
  }
  if (error instanceof Error || Object.prototype.toString.call(error) === '[object Error]') {
    const name = typeof error.name === 'string' && error.name ? error.name : 'Error';
    const message = typeof error.message === 'string' && error.message ? error.message : name;
    const stack = typeof error.stack === 'string' ? error.stack : '';
    return { message, stack };
  }
  if (typeof error === 'object') {
    if (typeof error.message === 'string') {
      const fallbackName =
        typeof error.name === 'string' && error.name ? error.name : 'Unknown error';
      const message = error.message || fallbackName;
      const stack = typeof error.stack === 'string' ? error.stack : '';
      return { message, stack };
    }
    let message;
    try {
      message = JSON.stringify(error);
    } catch {
      message = String(error);
    }
    if (typeof message !== 'string' || !message) message = 'Unknown error';
    return { message, stack: '' };
  }
  return { message: String(error), stack: '' };
}

function describeMessage(message) {
  if (message === null || message === undefined) return '';
  if (typeof message === 'string') return message;
  if (message instanceof Error) return message.message || message.name || 'Error';
  if (typeof message === 'object') {
    try {
      const json = JSON.stringify(message);
      if (typeof json === 'string') return json;
    } catch {
      // fall through to String() below
    }
  }
  return String(message);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function deriveNextSeq(events) {
  let next = 0;
  for (const event of events) {
    const match = /-(\d+)$/.exec(event.id);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= next) next = value + 1;
  }
  return next;
}

/**
 * Create a diagnostics capture instance.
 *
 * @param {object} [options]
 * @param {{get: Function, set: Function}|Map} [options.store] Persistence store;
 *   omitted or invalid falls back to in-memory storage.
 * @param {string} [options.appVersion]
 * @param {string} [options.platform]
 * @param {() => number|Date} [options.now] Time source for timestamps/IDs.
 * @param {number} [options.maxEvents=100]
 * @param {string} [options.storageKey='diagnostics']
 * @param {Function|null} [options.uploader] Receives sanitized report payloads
 *   only when `submitReport({ consent: true })` is called while enabled.
 * @param {string|string[]} [options.homeDir] Extra home path prefixes to redact.
 * @param {string|string[]} [options.paths] Additional path prefixes to redact.
 * @param {Function|null} [options.idGenerator] `({ timestamp, seq, level }) => string`
 */
function createDiagnostics(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const {
    store: rawStore,
    appVersion = '',
    platform = process.platform,
    now = () => Date.now(),
    maxEvents: rawMaxEvents = DEFAULT_MAX_EVENTS,
    storageKey: rawStorageKey = DEFAULT_STORAGE_KEY,
    uploader = null,
    homeDir = '',
    paths = [],
    idGenerator = null,
  } = opts;

  const store = resolveStore(rawStore);
  const maxEvents = normalizeMaxEvents(rawMaxEvents);
  const storageKey = normalizeStorageKey(rawStorageKey);
  const appVersionValue = normalizeMeta(appVersion, '');
  const platformValue = normalizeMeta(platform, '');
  const uploaderFn = typeof uploader === 'function' ? uploader : null;
  const idGeneratorFn = typeof idGenerator === 'function' ? idGenerator : null;
  const nowFn = typeof now === 'function' ? now : () => Date.now();
  const redactOptions = { homeDir, paths };
  const contextLimits = {
    homeDir,
    paths,
    maxDepth: MAX_DEPTH,
    maxKeys: MAX_KEYS,
    maxStringLength: MAX_STRING_LENGTH,
  };

  function resolveNow() {
    let value;
    try {
      value = nowFn();
    } catch {
      value = Date.now();
    }
    if (value instanceof Date) value = value.getTime();
    return typeof value === 'number' && Number.isFinite(value) ? value : Date.now();
  }

  function normalizeStoredEvent(raw, index) {
    if (!isPlainObject(raw)) return null;
    if (typeof raw.message !== 'string' && typeof raw.stack !== 'string') return null;
    let id =
      typeof raw.id === 'string' && raw.id.trim()
        ? truncate(stripControlChars(raw.id.trim()), MAX_META_LENGTH)
        : '';
    if (!id) id = `evt-restored-${index}`;
    const rawTimestamp =
      typeof raw.timestamp === 'string' && raw.timestamp.trim()
        ? truncate(stripControlChars(raw.timestamp.trim()), MAX_TIMESTAMP_LENGTH)
        : '';
    const timestamp = rawTimestamp || formatTimestamp(resolveNow());
    const level = ALLOWED_LEVELS.includes(raw.level) ? raw.level : normalizeLevel(raw.level);
    return {
      id,
      timestamp,
      level,
      message: sanitizeTextField(
        typeof raw.message === 'string' ? raw.message : '',
        MAX_MESSAGE_LENGTH,
        false,
        redactOptions
      ),
      stack: sanitizeTextField(
        typeof raw.stack === 'string' ? raw.stack : '',
        MAX_STACK_LENGTH,
        true,
        redactOptions
      ),
      context: sanitizeContext(raw.context, contextLimits),
      appVersion:
        raw.appVersion === undefined
          ? appVersionValue
          : normalizeMeta(raw.appVersion, appVersionValue),
      platform:
        raw.platform === undefined ? platformValue : normalizeMeta(raw.platform, platformValue),
    };
  }

  function loadState() {
    let raw;
    try {
      raw = store.get(storageKey);
    } catch {
      raw = undefined;
    }
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch {
        raw = null;
      }
    }
    if (!isPlainObject(raw)) return { enabled: false, events: [] };
    const loadedEnabled = raw.enabled === true;
    const loadedEvents = [];
    if (Array.isArray(raw.events)) {
      for (let i = 0; i < raw.events.length; i += 1) {
        const event = normalizeStoredEvent(raw.events[i], i);
        if (event) loadedEvents.push(event);
      }
    }
    return { enabled: loadedEnabled, events: loadedEvents.slice(-maxEvents) };
  }

  const loaded = loadState();
  let enabled = loaded.enabled;
  let events = loaded.events;
  let seq = deriveNextSeq(events);

  const listeners = new Set();

  function notify(type) {
    if (listeners.size === 0) return;
    const payload = { type, enabled, eventCount: events.length };
    for (const listener of [...listeners]) {
      try {
        listener({ ...payload });
      } catch {
        // Change listeners must never break capture or persistence.
      }
    }
  }

  function persist() {
    const snapshot = { enabled, events: events.map(clone) };
    try {
      const result = store.set(storageKey, snapshot);
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
      return true;
    } catch {
      // Persistence failures are tolerated: in-memory state stays authoritative.
      return false;
    }
  }

  function nextEventId(timestampMs, level) {
    let id = '';
    if (idGeneratorFn) {
      try {
        const generated = idGeneratorFn({ timestamp: timestampMs, seq, level });
        if (typeof generated === 'string' && generated.trim()) id = generated.trim();
      } catch {
        id = '';
      }
    }
    if (!id) id = `evt-${timestampMs}-${seq}`;
    id = truncate(stripControlChars(id), MAX_META_LENGTH);
    seq += 1;
    return id || `evt-${timestampMs}-${seq}`;
  }

  function recordEvent(level, rawMessage, rawStack, rawContext) {
    const timestampMs = resolveNow();
    const event = {
      id: nextEventId(timestampMs, level),
      timestamp: formatTimestamp(timestampMs),
      level,
      message: sanitizeTextField(rawMessage, MAX_MESSAGE_LENGTH, false, redactOptions),
      stack: sanitizeTextField(rawStack, MAX_STACK_LENGTH, true, redactOptions),
      context: sanitizeContext(rawContext, contextLimits),
      appVersion: appVersionValue,
      platform: platformValue,
    };
    events.push(event);
    while (events.length > maxEvents) events.shift();
    persist();
    notify('capture');
    return clone(event);
  }

  /** True only after explicit `setEnabled(true)` consent. */
  function isEnabled() {
    return enabled;
  }

  /** Alias of `isEnabled()` for callers that treat the flag as consent. */
  function getConsent() {
    return enabled;
  }

  /**
   * Explicit consent toggle. Only the literal `true` enables capture; any
   * other value disables it. Toggling off keeps existing events and never
   * triggers an upload. Returns the new enabled state.
   */
  function setEnabled(value) {
    const next = value === true;
    const changed = next !== enabled;
    enabled = next;
    persist();
    if (changed) notify('toggle');
    return enabled;
  }

  /**
   * Capture an Error (or any thrown value) as a sanitized `error` event.
   * Returns the stored event copy, or `null` while diagnostics are disabled.
   */
  function captureError(error, context = {}) {
    if (!enabled) return null;
    const isErrorObject =
      error instanceof Error || Object.prototype.toString.call(error) === '[object Error]';
    if (
      error !== null &&
      typeof error === 'object' &&
      !isErrorObject &&
      typeof error.message !== 'string'
    ) {
      // Serialize arbitrary objects through the context sanitizer so embedded
      // sensitive keys (`password`, `token`, …) are redacted too.
      const safe = sanitizeContext(error, contextLimits);
      return recordEvent('error', JSON.stringify(safe), '', context);
    }
    let described;
    try {
      described = describeError(error);
    } catch {
      described = { message: 'Unknown error', stack: '' };
    }
    return recordEvent('error', described.message, described.stack, context);
  }

  /**
   * Capture a message event (`error` | `warn` | `info`; unknown levels fall
   * back to `info`). Returns the stored event copy, or `null` when disabled.
   */
  function captureMessage(message, optionsArg = {}) {
    if (!enabled) return null;
    const messageOptions = isPlainObject(optionsArg) ? optionsArg : {};
    const level = normalizeLevel(messageOptions.level);
    const text = isPlainObject(message)
      ? JSON.stringify(sanitizeContext(message, contextLimits))
      : describeMessage(message);
    return recordEvent(level, text, '', messageOptions.context);
  }

  /** Defensive copy of stored events, newest first. */
  function listEvents() {
    return events.slice().reverse().map(clone);
  }

  /** Remove all stored events (persisted) without changing enabled state. */
  function clear() {
    const cleared = events.length;
    events = [];
    persist();
    notify('clear');
    return cleared;
  }

  /** Human-readable text summary; events are newest first and sanitized. */
  function getReport() {
    const generatedAt = formatTimestamp(resolveNow());
    const listed = listEvents();
    const lines = [
      'MarkdownConverter Diagnostics Report',
      `Generated: ${generatedAt}`,
      `App Version: ${appVersionValue || 'unknown'}`,
      `Platform: ${platformValue || 'unknown'}`,
      `Diagnostics Enabled: ${enabled ? 'yes' : 'no'}`,
      `Event Count: ${events.length}`,
      '',
    ];
    if (listed.length === 0) {
      lines.push('No events recorded.');
    } else {
      listed.forEach((event, index) => {
        lines.push(`${index + 1}. [${event.level}] ${event.timestamp} (${event.id})`);
        lines.push(`Message: ${event.message}`);
        if (event.stack) {
          lines.push('Stack:');
          lines.push(event.stack);
        }
        lines.push(`Context: ${JSON.stringify(event.context)}`);
        lines.push('');
      });
    }
    return lines.join('\n');
  }

  /** JSON string `{ generatedAt, appVersion, platform, enabled, events }` (newest first). */
  function exportJson() {
    return JSON.stringify(
      {
        generatedAt: formatTimestamp(resolveNow()),
        appVersion: appVersionValue,
        platform: platformValue,
        enabled,
        events: listEvents(),
      },
      null,
      2
    );
  }

  /** `{ enabled, eventCount, maxEvents, oldest, newest }`; timestamps are ISO 8601. */
  function stats() {
    return {
      enabled,
      eventCount: events.length,
      maxEvents,
      oldest: events.length > 0 ? events[0].timestamp : null,
      newest: events.length > 0 ? events[events.length - 1].timestamp : null,
    };
  }

  /**
   * Manually submit the sanitized report to the configured uploader. Requires
   * diagnostics enabled, an uploader function, and `consent === true` on this
   * call. Never invoked automatically by capture or toggles. Failure reasons:
   * `disabled`, `no_uploader`, `no_consent`, `upload_failed`.
   */
  async function submitReport(submitOptions = {}) {
    const submitOpts = isPlainObject(submitOptions) ? submitOptions : {};
    if (!enabled) return { submitted: false, reason: 'disabled' };
    if (!uploaderFn) return { submitted: false, reason: 'no_uploader' };
    if (submitOpts.consent !== true) return { submitted: false, reason: 'no_consent' };
    const report = getReport();
    const json = exportJson();
    try {
      const result = await uploaderFn({
        report,
        json,
        appVersion: appVersionValue,
        platform: platformValue,
      });
      return { submitted: true, result };
    } catch (error) {
      let rawMessage = '';
      try {
        if (error && typeof error === 'object' && typeof error.message === 'string') {
          rawMessage = error.message;
        } else if (error !== null && error !== undefined) {
          rawMessage = String(error);
        }
      } catch {
        rawMessage = '';
      }
      const sanitized = truncate(
        redactString(stripControlChars(rawMessage), redactOptions),
        MAX_UPLOAD_ERROR_LENGTH
      );
      return {
        submitted: false,
        reason: 'upload_failed',
        error: sanitized || 'Upload failed',
      };
    }
  }

  /**
   * Subscribe to change notifications (`toggle`, `capture`, `clear`).
   * Returns an idempotent unsubscribe function.
   */
  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      listeners.delete(listener);
    };
  }

  return {
    isEnabled,
    getConsent,
    setEnabled,
    captureError,
    captureMessage,
    listEvents,
    clear,
    getReport,
    exportJson,
    stats,
    submitReport,
    subscribe,
  };
}

module.exports = {
  createDiagnostics,
  redactString,
  sanitizeContext,
};

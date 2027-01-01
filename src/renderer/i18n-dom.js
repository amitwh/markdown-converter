/**
 * DOM translator for the vanilla renderer (v5 M7.3).
 *
 * Translates static markup (text nodes and accessible attributes) and newly
 * inserted dialog/toast markup using an exact-match English→locale phrase map.
 * User content (editor, preview, code blocks, snippet/template bodies) is
 * explicitly skipped so documents are never mutated.
 *
 * Matching rules:
 * - Text nodes match when their trimmed content (internal whitespace collapsed
 *   to single spaces) is a phrase key. Leading/trailing whitespace is preserved.
 * - When no exact phrase matches, the same normalised body is tried against
 *   `phrases-hi-patterns.json`: anchored English templates with `{name}`
 *   placeholders. Literal parts are escaped; each placeholder captures
 *   minimally (`(.+?)`) and the captured value is substituted verbatim into
 *   the Hindi template. Patterns are bounded in count/length, and the most
 *   specific (longest literal text) matching pattern wins.
 * - Attribute values (`title`, `placeholder`, `aria-label`, `alt`) use the
 *   same exact-then-pattern lookup; surrounding whitespace is preserved.
 * - Only known phrases/patterns are rewritten. Unknown strings stay untouched.
 * - Originals are remembered in WeakMaps so switching back to English restores
 *   the exact source text/attributes, including after repeated locale switches.
 */

const DEFAULT_PHRASES = require('../i18n/phrases-hi.json');
const DEFAULT_PATTERNS = require('../i18n/phrases-hi-patterns.json');

const SKIP_SELECTOR = [
  'pre',
  'code',
  'kbd',
  'samp',
  'textarea',
  'script',
  'style',
  '.cm-editor',
  '.preview-content',
  '.mermaid',
  '.katex',
  '.pdf-canvas-container',
  '.repl-output',
  '.git-diff-view',
  '.git-log-graph',
  '.search-results',
  '.snippet-preview',
  '.template-manager-card',
  '[data-no-i18n]',
  'svg',
].join(', ');

const ATTRIBUTES = ['title', 'placeholder', 'aria-label', 'alt'];

const PLACEHOLDER_PATTERN = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const MAX_PATTERNS = 1000;
const MAX_PATTERN_LENGTH = 500;
const MAX_PATTERN_PLACEHOLDERS = 10;
const MAX_PATTERN_INPUT_LENGTH = 2000;

let currentLocale = 'en';
let phrases = DEFAULT_PHRASES || {};
let compiledPatterns = [];
let observer = null;
let observerOwner = null;
let pendingStart = null;
let translating = false;

const textState = new WeakMap();
const attrState = new WeakMap();

function hasOwnPhrase(key) {
  return Object.prototype.hasOwnProperty.call(phrases, key);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parsePatternTemplate(template) {
  const parts = [];
  const placeholders = [];
  PLACEHOLDER_PATTERN.lastIndex = 0;
  let lastIndex = 0;
  let match;
  while ((match = PLACEHOLDER_PATTERN.exec(template)) !== null) {
    parts.push(template.slice(lastIndex, match.index));
    placeholders.push(match[1]);
    lastIndex = match.index + match[0].length;
  }
  parts.push(template.slice(lastIndex));
  return { parts, placeholders };
}

function samePlaceholderSet(left, right) {
  if (left.length !== right.length) return false;
  const seen = new Set(left);
  if (seen.size !== right.length) return false;
  return right.every((name) => seen.has(name));
}

function normalizePatternEntries(source) {
  if (Array.isArray(source)) {
    return source
      .filter(
        (entry) =>
          entry &&
          typeof entry === 'object' &&
          typeof entry.pattern === 'string' &&
          typeof entry.translation === 'string'
      )
      .map((entry) => ({ pattern: entry.pattern, translation: entry.translation }));
  }
  if (source && typeof source === 'object') {
    return Object.keys(source)
      .filter((key) => typeof source[key] === 'string')
      .map((key) => ({ pattern: key, translation: source[key] }));
  }
  return [];
}

function compilePatternEntry(patternRaw, translationRaw, index) {
  if (typeof patternRaw !== 'string' || typeof translationRaw !== 'string') return null;
  const pattern = normalizeKey(patternRaw);
  const translation = translationRaw.trim();
  if (!pattern || !translation) return null;
  if (pattern.length > MAX_PATTERN_LENGTH) return null;

  const parsed = parsePatternTemplate(pattern);
  const placeholders = parsed.placeholders;
  if (placeholders.length === 0 || placeholders.length > MAX_PATTERN_PLACEHOLDERS) return null;
  if (new Set(placeholders).size !== placeholders.length) return null;
  // Reject adjacent placeholders: they create ambiguous, backtracking-prone splits.
  for (let i = 1; i < parsed.parts.length - 1; i++) {
    if (!parsed.parts[i]) return null;
  }
  const literalLength = parsed.parts.reduce((total, part) => total + part.length, 0);
  if (literalLength === 0) return null;

  const translated = parsePatternTemplate(translation);
  if (new Set(translated.placeholders).size !== translated.placeholders.length) return null;
  if (!samePlaceholderSet(placeholders, translated.placeholders)) return null;

  const regexSource = parsed.parts.map(escapeRegExp).join('(.+?)');
  let regex;
  try {
    regex = new RegExp(`^${regexSource}$`);
  } catch {
    return null;
  }

  const placeholderIndex = Object.create(null);
  placeholders.forEach((name, idx) => {
    placeholderIndex[name] = idx;
  });

  return {
    regex,
    translation,
    placeholderIndex,
    literalLength,
    patternLength: pattern.length,
    index,
    firstLiteral: parsed.parts[0] || '',
    lastLiteral: parsed.parts[parsed.parts.length - 1] || '',
    minLength: literalLength + placeholders.length,
  };
}

function compilePatterns(source) {
  const entries = normalizePatternEntries(source).slice(0, MAX_PATTERNS);
  const compiled = [];
  entries.forEach((entry, index) => {
    const item = compilePatternEntry(entry.pattern, entry.translation, index);
    if (item) compiled.push(item);
  });
  compiled.sort(
    (left, right) =>
      right.literalLength - left.literalLength ||
      right.patternLength - left.patternLength ||
      left.index - right.index
  );
  return compiled;
}

function translatePattern(body) {
  if (body.length > MAX_PATTERN_INPUT_LENGTH) return null;
  for (const pattern of compiledPatterns) {
    if (body.length < pattern.minLength) continue;
    if (pattern.firstLiteral && !body.startsWith(pattern.firstLiteral)) continue;
    if (pattern.lastLiteral && !body.endsWith(pattern.lastLiteral)) continue;
    const match = pattern.regex.exec(body);
    if (!match) continue;
    return pattern.translation.replace(PLACEHOLDER_PATTERN, (token, name) => {
      const idx = pattern.placeholderIndex[name];
      if (idx === undefined) return token;
      const value = match[idx + 1];
      return value === undefined ? '' : value;
    });
  }
  return null;
}

function translateBody(body) {
  if (hasOwnPhrase(body)) {
    const exact = phrases[body];
    if (typeof exact === 'string') return exact;
  }
  if (compiledPatterns.length > 0) {
    return translatePattern(body);
  }
  return null;
}

function localeIsEnglish(locale) {
  return !locale || String(locale).toLowerCase().startsWith('en');
}

function normalizeKey(value) {
  return value.replace(/\s+/g, ' ').trim();
}

function splitPadding(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const start = raw.indexOf(trimmed);
  return {
    leading: raw.slice(0, start),
    body: trimmed,
    trailing: raw.slice(start + trimmed.length),
  };
}

function parentElementOf(node) {
  return node.nodeType === 1 ? node : node.parentElement;
}

function isSkipped(node) {
  const el = parentElementOf(node);
  if (!el || typeof el.closest !== 'function') return false;
  return Boolean(el.closest(SKIP_SELECTOR));
}

function computeTarget(raw) {
  if (localeIsEnglish(currentLocale)) return raw;
  const parts = splitPadding(raw);
  if (!parts) return raw;
  const key = normalizeKey(parts.body);
  const translated = translateBody(key);
  if (typeof translated !== 'string') return raw;
  return `${parts.leading}${translated}${parts.trailing}`;
}

function translateTextNode(node) {
  const current = node.nodeValue;
  if (typeof current !== 'string') return;

  let state = textState.get(node);
  if (!state) {
    state = { original: current, applied: null };
    textState.set(node, state);
  } else if (current !== state.applied && current !== state.original) {
    // The app replaced this text while translated (or between locales).
    state.original = current;
    state.applied = null;
  }

  const target = computeTarget(state.original);

  state.applied = target === state.original ? null : target;
  if (current !== target) node.nodeValue = target;
}

function translateAttribute(el, attr) {
  const current = el.getAttribute(attr);
  if (current === null) return;

  let stateMap = attrState.get(el);
  if (!stateMap) {
    stateMap = Object.create(null);
    attrState.set(el, stateMap);
  }
  let state = stateMap[attr];
  if (!state) {
    state = { original: current, applied: null };
    stateMap[attr] = state;
  } else if (current !== state.applied && current !== state.original) {
    state.original = current;
    state.applied = null;
  }

  const target = computeTarget(state.original);

  state.applied = target === state.original ? null : target;
  if (current !== target) el.setAttribute(attr, target);
}

function translateAttributes(el) {
  if (!el || typeof el.getAttribute !== 'function') return;
  for (const attr of ATTRIBUTES) {
    if (el.hasAttribute(attr)) translateAttribute(el, attr);
  }
}

function walk(node) {
  if (!node) return;
  if (node.nodeType === 3) {
    if (!isSkipped(node)) translateTextNode(node);
    return;
  }
  if (node.nodeType !== 1) return;
  if (isSkipped(node)) return;
  translateAttributes(node);
  for (const child of Array.from(node.childNodes || [])) walk(child);
}

function translateTree(root = typeof document !== 'undefined' ? document.body : null) {
  if (!root) return;
  translating = true;
  try {
    walk(root);
  } finally {
    translating = false;
  }
}

function stopObserver() {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  observerOwner = null;
}

function cancelPendingStart() {
  if (pendingStart) {
    if (typeof document !== 'undefined') {
      document.removeEventListener('DOMContentLoaded', pendingStart.fn);
    }
    pendingStart = null;
  }
}

function handleMutations(mutations) {
  if (translating || localeIsEnglish(currentLocale)) return;
  translating = true;
  try {
    for (const mutation of mutations) {
      if (mutation.type === 'childList') {
        for (const node of mutation.addedNodes || []) walk(node);
      } else if (mutation.type === 'attributes') {
        const target = mutation.target;
        if (
          target &&
          target.nodeType === 1 &&
          typeof mutation.attributeName === 'string' &&
          !isSkipped(target)
        ) {
          translateAttribute(target, mutation.attributeName);
        }
      } else if (mutation.type === 'characterData') {
        const target = mutation.target;
        if (target && target.nodeType === 3 && !isSkipped(target)) {
          translateTextNode(target);
        }
      }
    }
  } finally {
    translating = false;
  }
}

function ensureObserver(owner) {
  if (observer || typeof MutationObserver === 'undefined') return;
  if (typeof document === 'undefined' || !document.body) return;
  observer = new MutationObserver(handleMutations);
  observerOwner = owner;
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ATTRIBUTES,
  });
}

function installDomTranslator(options = {}) {
  const safe = options && typeof options === 'object' ? options : {};
  const providedPhrases =
    safe.phrases && typeof safe.phrases === 'object' && !Array.isArray(safe.phrases)
      ? safe.phrases
      : null;
  phrases = providedPhrases || DEFAULT_PHRASES || {};
  const patternSource = Object.prototype.hasOwnProperty.call(safe, 'patterns')
    ? safe.patterns
    : DEFAULT_PATTERNS;
  compiledPatterns = compilePatterns(patternSource);
  currentLocale = typeof safe.locale === 'string' && safe.locale ? safe.locale : 'en';

  stopObserver();
  cancelPendingStart();

  const owner = { disconnected: false };

  const start = () => {
    pendingStart = null;
    if (owner.disconnected) return;
    ensureObserver(owner);
    translateTree(typeof document !== 'undefined' ? document.body : null);
  };

  if (typeof document !== 'undefined' && document.body) {
    start();
  } else if (typeof document !== 'undefined') {
    pendingStart = { fn: start, owner };
    document.addEventListener('DOMContentLoaded', start, { once: true });
  }

  return {
    setLocale(locale) {
      currentLocale = typeof locale === 'string' && locale ? locale : 'en';
      translateTree(typeof document !== 'undefined' ? document.body : null);
    },
    getLocale() {
      return currentLocale;
    },
    translateTree,
    disconnect() {
      owner.disconnected = true;
      if (pendingStart && pendingStart.owner === owner) cancelPendingStart();
      if (observerOwner === owner) stopObserver();
    },
  };
}

module.exports = {
  installDomTranslator,
  SKIP_SELECTOR,
  ATTRIBUTES,
};

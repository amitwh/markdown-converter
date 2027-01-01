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
 * - Attribute values (`title`, `placeholder`, `aria-label`, `alt`) match on
 *   their trimmed value; surrounding whitespace is preserved.
 * - Only exact known phrases are rewritten. Unknown strings stay untouched.
 * - Originals are remembered in WeakMaps so switching back to English restores
 *   the exact source text/attributes, including after repeated locale switches.
 */

const DEFAULT_PHRASES = require('../i18n/phrases-hi.json');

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

let currentLocale = 'en';
let phrases = DEFAULT_PHRASES || {};
let observer = null;
let observerOwner = null;
let pendingStart = null;
let translating = false;

const textState = new WeakMap();
const attrState = new WeakMap();

function hasOwnPhrase(key) {
  return Object.prototype.hasOwnProperty.call(phrases, key);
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

  let target = state.original;
  if (!localeIsEnglish(currentLocale)) {
    const parts = splitPadding(state.original);
    if (parts) {
      const key = normalizeKey(parts.body);
      if (hasOwnPhrase(key)) {
        const translated = phrases[key];
        if (typeof translated === 'string') {
          target = `${parts.leading}${translated}${parts.trailing}`;
        }
      }
    }
  }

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

  let target = state.original;
  if (!localeIsEnglish(currentLocale)) {
    const parts = splitPadding(state.original);
    if (parts) {
      const key = normalizeKey(parts.body);
      if (hasOwnPhrase(key)) {
        const translated = phrases[key];
        if (typeof translated === 'string') {
          target = `${parts.leading}${translated}${parts.trailing}`;
        }
      }
    }
  }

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

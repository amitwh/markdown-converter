/**
 * ASCII Art Studio — clipboard/output history helpers.
 *
 * Pure localStorage-backed history store used by src/renderer/ascii-controller.js.
 * Loaded as a plain script in src/ascii-generator.html (exposes
 * `window.ASCIIHistory`) and as CommonJS in tests.
 *
 * Invariants:
 *   - newest item first, capped at 20 items
 *   - consecutive duplicate outputs are collapsed
 *   - storage failures (quota, sandboxed localStorage, corrupt JSON) degrade
 *     to an empty / in-memory list instead of throwing
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ASCIIHistory = api;
})(
  typeof window !== 'undefined' ? window : typeof global !== 'undefined' ? global : this,
  function () {
    'use strict';

    const HISTORY_KEY = 'ascii-clipboard-history-v1';
    const MAX_ITEMS = 20;
    let idCounter = 0;

    function makeId(now, takenIds) {
      let id;
      do {
        idCounter += 1;
        id = `h-${now}-${idCounter}`;
      } while (takenIds && takenIds.has(id));
      return id;
    }

    function normalizeEntry(entry, index, takenIds) {
      let text = null;
      let id = null;
      let createdAt = 0;
      if (typeof entry === 'string') {
        text = entry;
      } else if (entry && typeof entry === 'object') {
        text = typeof entry.text === 'string' ? entry.text : null;
        id = typeof entry.id === 'string' && entry.id ? entry.id : null;
        createdAt = Number.isFinite(entry.createdAt) ? entry.createdAt : 0;
        if (text !== null && !id) id = `h-stored-${index}`;
      }
      if (typeof text !== 'string' || text.length === 0) return null;
      if (!id) id = `h-stored-${index}`;
      let uniqueId = id;
      let suffix = 1;
      while (takenIds.has(uniqueId)) {
        suffix += 1;
        uniqueId = `${id}-${suffix}`;
      }
      takenIds.add(uniqueId);
      return { id: uniqueId, text, createdAt };
    }

    /**
     * Read and sanitize history from a Storage-like object.
     * @param {Storage|null|undefined} storage
     * @param {{ key?: string, max?: number }} [options]
     * @returns {Array<{ id: string, text: string, createdAt: number }>}
     */
    function loadHistory(storage, options = {}) {
      const key = options.key || HISTORY_KEY;
      const max = Number.isInteger(options.max) && options.max > 0 ? options.max : MAX_ITEMS;
      if (!storage || typeof storage.getItem !== 'function') return [];
      let raw;
      try {
        raw = storage.getItem(key);
      } catch {
        return [];
      }
      if (!raw) return [];
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return [];
      }
      if (!Array.isArray(parsed)) return [];
      const out = [];
      const takenIds = new Set();
      let lastText = null;
      for (let i = 0; i < parsed.length && out.length < max; i++) {
        const item = normalizeEntry(parsed[i], i, takenIds);
        if (!item) continue;
        if (item.text === lastText) continue;
        lastText = item.text;
        out.push(item);
      }
      return out;
    }

    /**
     * Persist history to a Storage-like object. Never throws.
     * @returns {boolean} true when written
     */
    function saveHistory(storage, history, options = {}) {
      const key = options.key || HISTORY_KEY;
      if (!storage || typeof storage.setItem !== 'function') return false;
      try {
        storage.setItem(key, JSON.stringify(Array.isArray(history) ? history : []));
        return true;
      } catch {
        return false;
      }
    }

    /**
     * Prepend an output without mutating the input array.
     * Consecutive duplicates (same text as the current newest item) are
     * ignored; older duplicates are allowed.
     */
    function addHistoryItem(history, text, options = {}) {
      const base = Array.isArray(history) ? history.slice() : [];
      const max = Number.isInteger(options.max) && options.max > 0 ? options.max : MAX_ITEMS;
      if (typeof text !== 'string' || text.length === 0) return base;
      if (base.length && base[0] && base[0].text === text) return base;
      const now = Number.isFinite(options.now) ? options.now : Date.now();
      const takenIds = new Set(base.map((item) => item && item.id));
      const id =
        typeof options.id === 'string' && options.id && !takenIds.has(options.id)
          ? options.id
          : makeId(now, takenIds);
      const next = [{ id, text, createdAt: now }].concat(base);
      return next.slice(0, max);
    }

    function removeHistoryItem(history, id) {
      if (!Array.isArray(history)) return [];
      return history.filter((item) => !item || item.id !== id);
    }

    function clearHistory() {
      return [];
    }

    /** Short single-block preview for the history list. */
    function snippet(text, maxChars = 120) {
      if (typeof text !== 'string') return '';
      const max = Number.isInteger(maxChars) && maxChars > 0 ? maxChars : 120;
      const visible = text.replace(/^\n+/, '');
      if (visible.length <= max) return visible;
      return visible.slice(0, max) + '…';
    }

    /**
     * Stateful wrapper around the pure helpers. Persists on every mutation;
     * storage errors are swallowed so the UI still works in-memory.
     */
    function createHistoryStore(storage, options = {}) {
      const key = options.key || HISTORY_KEY;
      const max = Number.isInteger(options.max) && options.max > 0 ? options.max : MAX_ITEMS;
      const now = typeof options.now === 'function' ? options.now : () => Date.now();
      let items = loadHistory(storage, { key, max });

      function copy() {
        return items.map((item) => ({ ...item }));
      }

      return {
        list() {
          return copy();
        },
        add(text) {
          if (typeof text !== 'string' || text.length === 0) return copy();
          if (items.length && items[0] && items[0].text === text) return copy();
          items = addHistoryItem(items, text, { max, now: now() });
          saveHistory(storage, items, { key });
          return copy();
        },
        remove(id) {
          const next = removeHistoryItem(items, id);
          if (next.length !== items.length) {
            items = next;
            saveHistory(storage, items, { key });
          }
          return copy();
        },
        clear() {
          items = clearHistory();
          saveHistory(storage, items, { key });
          return copy();
        },
      };
    }

    return {
      HISTORY_KEY,
      MAX_ITEMS,
      loadHistory,
      saveHistory,
      addHistoryItem,
      removeHistoryItem,
      clearHistory,
      snippet,
      createHistoryStore,
    };
  }
);

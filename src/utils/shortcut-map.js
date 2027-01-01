/**
 * Customisable keyboard shortcut helpers (v5 M2.5).
 *
 * Pure CommonJS, Electron/DOM-free. Stores shortcuts as normalised chord
 * strings such as `Ctrl+Shift+P` or `Ctrl+Alt+ArrowUp`. A shortcut may have
 * multiple chords separated by spaces (sequential chords are not supported;
 * spaces separate alternative bindings only when explicitly provided).
 *
 * @module shortcut-map
 */

const MODIFIER_ALIASES = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  cmd: 'Meta',
  command: 'Meta',
  meta: 'Meta',
  super: 'Meta',
  win: 'Meta',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  mod: 'Ctrl',
};

const KEY_ALIASES = {
  esc: 'Escape',
  escape: 'Escape',
  enter: 'Enter',
  return: 'Enter',
  space: 'Space',
  spacebar: 'Space',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
};

/**
 * Parse a chord string into `{ ctrl, alt, shift, meta, key }` or null when
 * invalid. Requires exactly one non-modifier key.
 */
function parseShortcut(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const parts = trimmed.split('+').map((part) => part.trim());
  if (parts.some((part) => !part)) return null;
  let key = null;
  const mods = new Set();
  for (const raw of parts) {
    const lower = raw.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(MODIFIER_ALIASES, lower)) {
      mods.add(MODIFIER_ALIASES[lower]);
      continue;
    }
    if (key !== null) return null; // more than one non-modifier key
    if (Object.prototype.hasOwnProperty.call(KEY_ALIASES, lower)) {
      key = KEY_ALIASES[lower];
    } else if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(raw)) {
      key = raw.toUpperCase();
    } else if (/^[a-z0-9]$/i.test(raw)) {
      key = raw.length === 1 && /[a-z]/i.test(raw) ? raw.toUpperCase() : raw;
    } else if (
      ['comma', 'period', 'slash', 'backslash', 'minus', 'equal', 'plus', 'bracketleft', 'bracketright', 'semicolon', 'quote', 'backquote'].includes(
        lower
      )
    ) {
      key = raw;
    } else if (raw === '+' || raw === '-' || raw === ',' || raw === '.' || raw === '/' || raw === '[' || raw === ']' || raw === '`') {
      key = raw;
    } else {
      return null;
    }
  }
  if (key === null) return null;
  return {
    ctrl: mods.has('Ctrl'),
    alt: mods.has('Alt'),
    shift: mods.has('Shift'),
    meta: mods.has('Meta'),
    key,
  };
}

/** Format a parsed shortcut or string in canonical form. */
function formatShortcut(input) {
  const parsed = typeof input === 'string' ? parseShortcut(input) : input;
  if (!parsed || !parsed.key) return '';
  const parts = [];
  if (parsed.ctrl) parts.push('Ctrl');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  if (parsed.meta) parts.push('Meta');
  parts.push(parsed.key);
  return parts.join('+');
}

/** Normalise a shortcut string to canonical form, or null when invalid. */
function normalizeShortcut(input) {
  const parsed = parseShortcut(input);
  return parsed ? formatShortcut(parsed) : null;
}

/** True when two shortcut strings represent the same chord. */
function shortcutsEqual(a, b) {
  const na = normalizeShortcut(a);
  const nb = normalizeShortcut(b);
  return na !== null && na === nb;
}

/**
 * Default shortcut registry. Kept as data so the renderer/main menu can
 * render a settings UI and persist overrides by command id.
 */
const DEFAULT_SHORTCUTS = Object.freeze({
  'command-palette': { label: 'Command Palette', shortcut: 'Ctrl+Shift+P' },
  'quick-switcher': { label: 'Quick Switcher', shortcut: 'Ctrl+P' },
  'toggle-preview': { label: 'Toggle Preview', shortcut: 'Ctrl+Shift+V' },
  'new-file': { label: 'New File', shortcut: 'Ctrl+N' },
  'new-tab': { label: 'New Tab', shortcut: 'Ctrl+T' },
  'open-file': { label: 'Open File', shortcut: 'Ctrl+O' },
  'save': { label: 'Save', shortcut: 'Ctrl+S' },
  'close-tab': { label: 'Close Tab', shortcut: 'Ctrl+W' },
  'find': { label: 'Find & Replace', shortcut: 'Ctrl+F' },
  'zen-mode': { label: 'Toggle Zen Mode', shortcut: 'F11' },
  'inline-ai': { label: 'Inline AI Assist', shortcut: 'Ctrl+K' },
  'ascii-generator': { label: 'ASCII Art Generator', shortcut: 'Ctrl+Shift+A' },
  'flowchart-generator': { label: 'Flowchart Generator', shortcut: 'Ctrl+Alt+F' },
  'daily-note': { label: 'Today’s Daily Note', shortcut: 'Ctrl+Alt+D' },
  'quick-note': { label: 'Quick Note', shortcut: 'Ctrl+Alt+Q' },
  'add-comment': { label: 'Add Comment at Cursor', shortcut: 'Ctrl+Alt+M' },
  'next-comment': { label: 'Next Open Comment', shortcut: 'F8' },
  'writing-goal': { label: 'Set Writing Goal', shortcut: '' },
  'prompt-library': { label: 'AI Prompt Library', shortcut: '' },
  'lint-markdown': { label: 'Markdown Lint', shortcut: '' },
});

/**
 * Resolve effective shortcuts from persisted overrides.
 *
 * @param {object} [overrides] map of commandId -> shortcut string (or ''
 *   to clear a binding). Invalid/unknown entries are ignored.
 * @returns {{ [id: string]: { id, label, shortcut, defaultShortcut, customised } }}
 */
function resolveShortcuts(overrides = {}) {
  const safeOverrides =
    overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};
  const result = {};
  for (const [id, def] of Object.entries(DEFAULT_SHORTCUTS)) {
    const hasOverride = Object.prototype.hasOwnProperty.call(safeOverrides, id);
    let shortcut = def.shortcut;
    let customised = false;
    if (hasOverride) {
      const raw = safeOverrides[id];
      if (raw === '' || raw === null) {
        shortcut = '';
        customised = true;
      } else {
        const normalized = normalizeShortcut(raw);
        if (normalized !== null) {
          shortcut = normalized;
          customised = normalized !== def.shortcut;
        }
      }
    }
    result[id] = {
      id,
      label: def.label,
      shortcut,
      defaultShortcut: def.shortcut,
      customised,
    };
  }
  return result;
}

/**
 * Detect shortcut collisions in effective shortcuts.
 * @returns {Array<{ shortcut: string, ids: string[] }>}
 */
function findConflicts(entries = {}) {
  const byShortcut = new Map();
  for (const entry of Object.values(entries)) {
    if (!entry || !entry.shortcut) continue;
    const norm = normalizeShortcut(entry.shortcut);
    if (!norm) continue;
    if (!byShortcut.has(norm)) byShortcut.set(norm, []);
    byShortcut.get(norm).push(entry.id);
  }
  const conflicts = [];
  for (const [shortcut, ids] of byShortcut.entries()) {
    if (ids.length > 1) conflicts.push({ shortcut, ids: ids.sort() });
  }
  conflicts.sort((a, b) => a.shortcut.localeCompare(b.shortcut));
  return conflicts;
}

/**
 * Update one command override. Returns `{ overrides, error }`; rejects an
 * invalid chord or a chord already assigned to another command unless
 * `allowConflict` is true.
 */
function setShortcut(overrides, commandId, shortcut, { allowConflict = false } = {}) {
  const current =
    overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? { ...overrides } : {};
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_SHORTCUTS, commandId)) {
    return { overrides: current, error: 'Unknown command.' };
  }
  const raw = typeof shortcut === 'string' ? shortcut.trim() : '';
  if (raw === '') {
    current[commandId] = '';
    return { overrides: current, error: null };
  }
  const normalized = normalizeShortcut(raw);
  if (normalized === null) {
    return { overrides: current, error: 'Unrecognised shortcut combination.' };
  }
  if (!allowConflict) {
    const effective = resolveShortcuts(current);
    for (const [id, entry] of Object.entries(effective)) {
      if (id === commandId) continue;
      if (entry.shortcut && shortcutsEqual(entry.shortcut, normalized)) {
        return { overrides: current, error: `Shortcut already used by ${entry.label}.` };
      }
    }
  }
  current[commandId] = normalized;
  return { overrides: current, error: null };
}

/** Remove one override (or all overrides when commandId omitted). */
function resetShortcut(overrides, commandId) {
  const current =
    overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? { ...overrides } : {};
  if (commandId === undefined) return {};
  delete current[commandId];
  return current;
}

/**
 * True when a DOM KeyboardEvent matches a chord string. Uses `event.key`
 * case-insensitively and modifier flags.
 */
function matchesShortcut(event, shortcut) {
  if (!event) return false;
  const parsed = typeof shortcut === 'string' ? parseShortcut(shortcut) : shortcut;
  if (!parsed || !parsed.key) return false;
  const eventKey = typeof event.key === 'string' ? event.key : '';
  let keyMatch = eventKey.toLowerCase() === parsed.key.toLowerCase();
  if (!keyMatch && parsed.key === 'Space' && eventKey === ' ') keyMatch = true;
  if (!keyMatch) return false;
  return (
    Boolean(event.ctrlKey) === Boolean(parsed.ctrl) &&
    Boolean(event.altKey) === Boolean(parsed.alt) &&
    Boolean(event.shiftKey) === Boolean(parsed.shift) &&
    Boolean(event.metaKey) === Boolean(parsed.meta)
  );
}

module.exports = {
  DEFAULT_SHORTCUTS,
  parseShortcut,
  formatShortcut,
  normalizeShortcut,
  shortcutsEqual,
  resolveShortcuts,
  findConflicts,
  setShortcut,
  resetShortcut,
  matchesShortcut,
};

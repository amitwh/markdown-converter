/** @jest-environment node */

const {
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
} = require('../src/utils/shortcut-map');

describe('parseShortcut / formatShortcut', () => {
  test('normalises modifier aliases and key casing', () => {
    expect(normalizeShortcut('mod+shift+p')).toBe('Ctrl+Shift+P');
    expect(normalizeShortcut('cmd + alt + arrowdown')).toBe('Alt+Meta+ArrowDown');
    expect(normalizeShortcut('control+esc')).toBe('Ctrl+Escape');
    expect(normalizeShortcut('F8')).toBe('F8');
    expect(normalizeShortcut('ctrl+alt+f')).toBe('Ctrl+Alt+F');
    expect(formatShortcut(parseShortcut('shift+ctrl+a'))).toBe('Ctrl+Shift+A');
  });

  test('rejects malformed shortcuts', () => {
    expect(parseShortcut('')).toBeNull();
    expect(parseShortcut('Ctrl+')).toBeNull();
    expect(parseShortcut('Ctrl+Shift')).toBeNull();
    expect(parseShortcut('Ctrl+A+B')).toBeNull();
    expect(parseShortcut(null)).toBeNull();
    expect(normalizeShortcut('Ctrl+Banana')).toBeNull();
  });

  test('compares normalised shortcuts', () => {
    expect(shortcutsEqual('mod+p', 'Ctrl+P')).toBe(true);
    expect(shortcutsEqual('Ctrl+P', 'Ctrl+Shift+P')).toBe(false);
    expect(shortcutsEqual('invalid', 'Ctrl+P')).toBe(false);
  });
});

describe('resolveShortcuts / conflicts', () => {
  test('applies valid overrides and ignores invalid ones', () => {
    const resolved = resolveShortcuts({
      'quick-switcher': 'Ctrl+Shift+P',
      'new-tab': 'not a key',
      'find': '',
      'unknown-command': 'Ctrl+X',
    });
    expect(resolved['quick-switcher'].shortcut).toBe('Ctrl+Shift+P');
    expect(resolved['quick-switcher'].customised).toBe(true);
    expect(resolved['new-tab'].shortcut).toBe(DEFAULT_SHORTCUTS['new-tab'].shortcut);
    expect(resolved['find'].shortcut).toBe('');
    expect(resolved['find'].customised).toBe(true);
    expect(resolved['unknown-command']).toBeUndefined();
  });

  test('detects duplicate shortcuts', () => {
    const entries = resolveShortcuts({ 'new-tab': 'Ctrl+P' });
    expect(findConflicts(entries)).toEqual([{ shortcut: 'Ctrl+P', ids: ['new-tab', 'quick-switcher'] }]);
    expect(findConflicts(resolveShortcuts({}))).toEqual([]);
  });

  test('setShortcut validates command, chord, and conflicts', () => {
    expect(setShortcut({}, 'nope', 'Ctrl+X').error).toMatch(/Unknown command/);
    expect(setShortcut({}, 'new-tab', 'Ctrl+???').error).toMatch(/Unrecognised/);
    const conflict = setShortcut({}, 'new-tab', 'Ctrl+P');
    expect(conflict.error).toMatch(/already used by Quick Switcher/);
    expect(conflict.overrides).toEqual({});
    const allow = setShortcut({}, 'new-tab', 'Ctrl+P', { allowConflict: true });
    expect(allow.error).toBeNull();
    expect(allow.overrides['new-tab']).toBe('Ctrl+P');
    const cleared = setShortcut({}, 'new-tab', '');
    expect(cleared).toEqual({ overrides: { 'new-tab': '' }, error: null });
  });

  test('resetShortcut removes one override or all', () => {
    const overrides = { 'new-tab': 'Ctrl+Alt+N', 'find': 'Ctrl+Shift+F' };
    expect(resetShortcut(overrides, 'new-tab')).toEqual({ find: 'Ctrl+Shift+F' });
    expect(resetShortcut(overrides)).toEqual({});
  });
});

describe('matchesShortcut', () => {
  test('matches key and exact modifier flags', () => {
    const event = {
      key: 'p',
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      metaKey: false,
    };
    expect(matchesShortcut(event, 'Ctrl+Shift+P')).toBe(true);
    expect(matchesShortcut(event, 'Ctrl+P')).toBe(false);
    expect(matchesShortcut({ ...event, shiftKey: false }, 'Ctrl+Shift+P')).toBe(false);
    expect(matchesShortcut({ key: ' ', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, 'Space')).toBe(true);
    expect(matchesShortcut(null, 'Ctrl+P')).toBe(false);
  });
});

/** @jest-environment node */

const {
  renameWikiLinksInText,
  computeRenamePlan,
  applyRenamePlan,
  validateNewNoteName,
} = require('../src/utils/rename-refactor');

describe('renameWikiLinksInText', () => {
  test('rewrites plain, heading, alias and combined wiki links', () => {
    const text = [
      'See [[old-note]] and [[old-note#Section]] and [[old-note|Label]].',
      'Also [[old-note#Heading|Alias]] plus [[other-note]] unchanged.',
    ].join('\n');
    const result = renameWikiLinksInText(text, '/ws/old-note.md', '/ws/new-note.md');
    expect(result.replacements).toBe(4);
    expect(result.text).toContain('[[new-note]]');
    expect(result.text).toContain('[[new-note#Section]]');
    expect(result.text).toContain('[[new-note|Label]]');
    expect(result.text).toContain('[[new-note#Heading|Alias]]');
    expect(result.text).toContain('[[other-note]]');
  });

  test('matches case-insensitively and preserves extension style', () => {
    const result = renameWikiLinksInText(
      '[[Old-Note.md]] and [[OLD-NOTE]]',
      '/ws/old-note.md',
      '/ws/renamed.md'
    );
    expect(result.replacements).toBe(2);
    expect(result.text).toContain('[[renamed.md]]');
    expect(result.text).toContain('[[renamed]]');
  });

  test('leaves links inside fenced code and inline code untouched', () => {
    const text = [
      '[[old-note]] outside',
      '```md',
      '[[old-note]] in fence',
      '```',
      'Inline `[[old-note]]` untouched',
    ].join('\n');
    const result = renameWikiLinksInText(text, '/ws/old-note.md', '/ws/new-note.md');
    expect(result.replacements).toBe(1);
    expect(result.text).toContain('[[new-note]] outside');
    expect(result.text).toContain('[[old-note]] in fence');
    expect(result.text).toContain('`[[old-note]]`');
  });

  test('rewrites path-form links preserving relative path style', () => {
    const result = renameWikiLinksInText(
      '[[docs/old-note]]',
      '/ws/docs/old-note.md',
      '/ws/docs/new-note.md'
    );
    expect(result.text).toBe('[[docs/new-note]]');
    const absolute = renameWikiLinksInText(
      '[[/ws/docs/old-note.md]]',
      '/ws/docs/old-note.md',
      '/ws/docs/new-note.md'
    );
    expect(absolute.text).toBe('[[/ws/docs/new-note.md]]');
  });

  test('returns original text when nothing matches or input empty', () => {
    expect(renameWikiLinksInText('[[x]]', '/ws/a.md', '/ws/b.md')).toEqual({
      text: '[[x]]',
      replacements: 0,
    });
    expect(renameWikiLinksInText('', '/ws/a.md', '/ws/b.md')).toEqual({
      text: '',
      replacements: 0,
    });
    expect(renameWikiLinksInText(null, '/ws/a.md', '/ws/b.md').text).toBe('');
  });
});

describe('computeRenamePlan / applyRenamePlan', () => {
  const files = [
    { path: '/ws/old.md', text: '# Old\n\n[[other]]' },
    { path: '/ws/index.md', text: 'Links [[old]] and [[old|alias]]' },
    { path: '/ws/other.md', text: 'No links here' },
  ];

  test('collects only changed files and counts replacements', () => {
    const plan = computeRenamePlan(files, {
      oldPath: '/ws/old.md',
      newPath: '/ws/renamed.md',
    });
    expect(plan.totalReplacements).toBe(2);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0].path).toBe('/ws/index.md');
    expect(plan.updates[0].text).toBe('Links [[renamed]] and [[renamed|alias]]');
  });

  test('applyRenamePlan returns updated copies without mutating input', () => {
    const plan = computeRenamePlan(files, {
      oldPath: '/ws/old.md',
      newPath: '/ws/renamed.md',
    });
    const applied = applyRenamePlan(files, plan);
    expect(applied[1].text).toBe('Links [[renamed]] and [[renamed|alias]]');
    expect(files[1].text).toBe('Links [[old]] and [[old|alias]]');
    expect(applied[2]).toBe(files[2]);
  });

  test('no-op when paths equal and throws when paths missing', () => {
    expect(
      computeRenamePlan(files, { oldPath: '/ws/a.md', newPath: '/ws/a.md' })
    ).toEqual({ updates: [], totalReplacements: 0 });
    expect(() => computeRenamePlan(files, { oldPath: '/ws/a.md' })).toThrow();
  });

  test('normalizes Windows separators in input paths', () => {
    const plan = computeRenamePlan(
      [{ path: 'C:\\ws\\index.md', text: '[[old]]' }],
      { oldPath: 'C:\\ws\\old.md', newPath: 'C:\\ws\\new.md' }
    );
    expect(plan.updates[0].path).toBe('C:/ws/index.md');
    expect(plan.updates[0].text).toBe('[[new]]');
  });
});

describe('validateNewNoteName', () => {
  test('accepts plain names and adds .md when missing', () => {
    expect(validateNewNoteName('new-note')).toEqual({ valid: true, fileName: 'new-note.md' });
    expect(validateNewNoteName('notes.markdown')).toEqual({
      valid: true,
      fileName: 'notes.markdown',
    });
  });

  test('rejects empty, whitespace, separators and traversal', () => {
    for (const bad of ['', '   ', null, 'a/b', 'a\\b', '..', '../x', 'a..b', 'x\0y']) {
      expect(validateNewNoteName(bad).valid).toBe(false);
    }
  });

  test('rejects overly long names', () => {
    expect(validateNewNoteName('a'.repeat(210)).valid).toBe(false);
  });
});

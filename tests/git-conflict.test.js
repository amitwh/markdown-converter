const {
  CONFLICT_MARKERS,
  hasConflictMarkers,
  parseConflictMarkers,
  resolveConflictMarkers,
  summarizeConflicts,
} = require('../src/utils/git-conflict');

function simpleConflict() {
  return [
    'intro',
    '<<<<<<< HEAD',
    'ours line 1',
    'ours line 2',
    '=======',
    'theirs line 1',
    '>>>>>>> feature',
    'outro',
    '',
  ].join('\n');
}

describe('CONFLICT_MARKERS', () => {
  test('exposes standard git marker strings', () => {
    expect(CONFLICT_MARKERS).toEqual({
      START: '<<<<<<<',
      BASE: '|||||||',
      SEPARATOR: '=======',
      END: '>>>>>>>',
    });
  });
});

describe('hasConflictMarkers', () => {
  test('detects a complete two-way conflict', () => {
    expect(hasConflictMarkers(simpleConflict())).toBe(true);
  });

  test('detects a diff3 conflict with a base section', () => {
    const content = '<<<<<<< HEAD\nours\n||||||| base\ncommon\n=======\ntheirs\n>>>>>>> topic\n';
    expect(hasConflictMarkers(content)).toBe(true);
  });

  test('detects conflict markers in CRLF content', () => {
    const content = 'a\r\n<<<<<<< HEAD\r\no\r\n=======\r\nt\r\n>>>>>>> feat\r\nb\r\n';
    expect(hasConflictMarkers(content)).toBe(true);
  });

  test('detects conflicts whose marker lines have no label', () => {
    const content = '<<<<<<<\nours\n=======\ntheirs\n>>>>>>>\n';
    expect(hasConflictMarkers(content)).toBe(true);
  });

  test('requires start, separator and end markers', () => {
    expect(hasConflictMarkers('just text\n=======\n')).toBe(false);
    expect(hasConflictMarkers('<<<<<<< HEAD\nours\n=======\ntheirs\n')).toBe(false);
    expect(hasConflictMarkers('<<<<<<< HEAD\nours\n>>>>>>> feature\n')).toBe(false);
    expect(hasConflictMarkers('=======\n>>>>>>>\n')).toBe(false);
  });

  test('ignores markers that are indented or longer than seven characters', () => {
    expect(hasConflictMarkers('  <<<<<<< HEAD\no\n  =======\nt\n  >>>>>>> x\n')).toBe(false);
    expect(hasConflictMarkers('<<<<<<<<\no\n=======\nt\n>>>>>>>>\n')).toBe(false);
  });

  test('returns false for empty and non-string input', () => {
    expect(hasConflictMarkers('')).toBe(false);
    expect(hasConflictMarkers(null)).toBe(false);
    expect(hasConflictMarkers(undefined)).toBe(false);
    expect(hasConflictMarkers(42)).toBe(false);
  });
});

describe('parseConflictMarkers', () => {
  test('returns empty result for plain content', () => {
    expect(parseConflictMarkers('hello\nworld\n')).toEqual({
      eol: '\n',
      conflicts: [],
      malformed: [],
    });
  });

  test('returns empty result for empty or non-string content', () => {
    const empty = { eol: '\n', conflicts: [], malformed: [] };
    expect(parseConflictMarkers('')).toEqual(empty);
    expect(parseConflictMarkers(null)).toEqual(empty);
    expect(parseConflictMarkers(123)).toEqual(empty);
  });

  test('parses a two-way conflict with line numbers, labels and text', () => {
    const parsed = parseConflictMarkers(simpleConflict());
    expect(parsed.eol).toBe('\n');
    expect(parsed.malformed).toEqual([]);
    expect(parsed.conflicts).toHaveLength(1);

    const [conflict] = parsed.conflicts;
    expect(conflict).toEqual({
      startLine: 2,
      oursStartLine: 3,
      baseLine: null,
      separatorLine: 5,
      theirsStartLine: 6,
      endLine: 7,
      oursLabel: 'HEAD',
      baseLabel: '',
      theirsLabel: 'feature',
      oursLines: ['ours line 1', 'ours line 2'],
      theirsLines: ['theirs line 1'],
      baseLines: [],
      ours: 'ours line 1\nours line 2',
      theirs: 'theirs line 1',
      base: '',
      raw: [
        '<<<<<<< HEAD',
        'ours line 1',
        'ours line 2',
        '=======',
        'theirs line 1',
        '>>>>>>> feature',
      ].join('\n'),
    });
  });

  test('parses a diff3 conflict including the base section', () => {
    const content = [
      'before',
      '<<<<<<< HEAD',
      'ours',
      '||||||| merged common ancestors',
      'base line 1',
      'base line 2',
      '=======',
      'theirs',
      '>>>>>>> topic',
      'after',
    ].join('\n');
    const parsed = parseConflictMarkers(content);
    expect(parsed.malformed).toEqual([]);
    expect(parsed.conflicts).toHaveLength(1);

    const [conflict] = parsed.conflicts;
    expect(conflict.startLine).toBe(2);
    expect(conflict.oursStartLine).toBe(3);
    expect(conflict.baseLine).toBe(4);
    expect(conflict.separatorLine).toBe(7);
    expect(conflict.theirsStartLine).toBe(8);
    expect(conflict.endLine).toBe(9);
    expect(conflict.oursLabel).toBe('HEAD');
    expect(conflict.baseLabel).toBe('merged common ancestors');
    expect(conflict.theirsLabel).toBe('topic');
    expect(conflict.oursLines).toEqual(['ours']);
    expect(conflict.baseLines).toEqual(['base line 1', 'base line 2']);
    expect(conflict.theirsLines).toEqual(['theirs']);
    expect(conflict.base).toBe('base line 1\nbase line 2');
  });

  test('tolerates marker lines without labels', () => {
    const parsed = parseConflictMarkers('<<<<<<<\nours\n=======\ntheirs\n>>>>>>>\n');
    expect(parsed.conflicts).toHaveLength(1);
    const [conflict] = parsed.conflicts;
    expect(conflict.oursLabel).toBe('');
    expect(conflict.baseLabel).toBe('');
    expect(conflict.theirsLabel).toBe('');
    expect(conflict.oursLines).toEqual(['ours']);
    expect(conflict.theirsLines).toEqual(['theirs']);
  });

  test('detects CRLF files and preserves CRLF in joined strings', () => {
    const content = [
      'a',
      '<<<<<<< HEAD',
      'o1',
      'o2',
      '=======',
      't1',
      '>>>>>>> feat',
      'b',
      '',
    ].join('\r\n');
    const parsed = parseConflictMarkers(content);
    expect(parsed.eol).toBe('\r\n');
    expect(parsed.conflicts).toHaveLength(1);
    const [conflict] = parsed.conflicts;
    expect(conflict.oursLines).toEqual(['o1', 'o2']);
    expect(conflict.ours).toBe('o1\r\no2');
    expect(conflict.theirs).toBe('t1');
    expect(conflict.raw).toBe('<<<<<<< HEAD\r\no1\r\no2\r\n=======\r\nt1\r\n>>>>>>> feat');
  });

  test('parses multiple conflicts with accurate line numbers', () => {
    const content = [
      'a', // 1
      '<<<<<<< HEAD', // 2
      'o1', // 3
      '=======', // 4
      't1', // 5
      '>>>>>>> feat', // 6
      'middle', // 7
      '<<<<<<< HEAD', // 8
      'o2', // 9
      '||||||| base', // 10
      'b2', // 11
      '=======', // 12
      't2', // 13
      '>>>>>>> feat', // 14
      'z', // 15
    ].join('\n');
    const parsed = parseConflictMarkers(content);
    expect(parsed.malformed).toEqual([]);
    expect(parsed.conflicts).toHaveLength(2);

    const [first, second] = parsed.conflicts;
    expect(first.startLine).toBe(2);
    expect(first.endLine).toBe(6);
    expect(first.oursLines).toEqual(['o1']);
    expect(first.theirsLines).toEqual(['t1']);
    expect(first.baseLines).toEqual([]);

    expect(second.startLine).toBe(8);
    expect(second.baseLine).toBe(10);
    expect(second.separatorLine).toBe(12);
    expect(second.endLine).toBe(14);
    expect(second.oursLines).toEqual(['o2']);
    expect(second.baseLines).toEqual(['b2']);
    expect(second.theirsLines).toEqual(['t2']);
  });

  test('supports empty ours or theirs sections', () => {
    const parsed = parseConflictMarkers('a\n<<<<<<<\n=======\nb\n>>>>>>>\nc\n');
    expect(parsed.conflicts).toHaveLength(1);
    const [conflict] = parsed.conflicts;
    expect(conflict.oursLines).toEqual([]);
    expect(conflict.ours).toBe('');
    expect(conflict.theirsLines).toEqual(['b']);
  });

  test('ignores stray markers outside a conflict, including setext underlines', () => {
    const content = 'Title\n=======\nBody\n>>>>>>> stray\n||||||| stray\n';
    const parsed = parseConflictMarkers(content);
    expect(parsed.conflicts).toEqual([]);
    expect(parsed.malformed).toEqual([]);
  });

  test('reports an unclosed conflict at EOF as malformed', () => {
    const parsed = parseConflictMarkers('x\n<<<<<<< HEAD\nours\n=======\ntheirs\n');
    expect(parsed.conflicts).toEqual([]);
    expect(parsed.malformed).toEqual([{ line: 2, reason: 'Unclosed conflict marker' }]);
  });

  test('reports a missing separator as malformed', () => {
    const parsed = parseConflictMarkers('<<<<<<< HEAD\nours\n>>>>>>> feature\n');
    expect(parsed.conflicts).toEqual([]);
    expect(parsed.malformed).toEqual([{ line: 1, reason: 'Missing separator marker' }]);
  });

  test('reports a nested start marker as malformed and parses the inner conflict', () => {
    const content = [
      '<<<<<<< HEAD',
      'ours-a',
      '<<<<<<< HEAD',
      'ours-b',
      '=======',
      'theirs-b',
      '>>>>>>> feat',
    ].join('\n');
    const parsed = parseConflictMarkers(content);
    expect(parsed.malformed).toEqual([{ line: 1, reason: 'Unclosed conflict marker' }]);
    expect(parsed.conflicts).toHaveLength(1);
    expect(parsed.conflicts[0].startLine).toBe(3);
    expect(parsed.conflicts[0].oursLines).toEqual(['ours-b']);
    expect(parsed.conflicts[0].theirsLines).toEqual(['theirs-b']);
  });

  test('reports duplicate separators and unexpected base markers as malformed', () => {
    const duplicateSep = parseConflictMarkers(
      '<<<<<<< HEAD\na\n=======\nb\n=======\nc\n>>>>>>> x\n'
    );
    expect(duplicateSep.conflicts).toEqual([]);
    expect(duplicateSep.malformed).toEqual([{ line: 1, reason: 'Duplicate separator marker' }]);

    const duplicateBase = parseConflictMarkers(
      '<<<<<<< HEAD\na\n||||||| base\nb\n||||||| base2\nc\n=======\nd\n>>>>>>> x\n'
    );
    expect(duplicateBase.conflicts).toEqual([]);
    expect(duplicateBase.malformed).toEqual([{ line: 1, reason: 'Unexpected base marker' }]);
  });

  test('never throws on malformed content', () => {
    expect(() => parseConflictMarkers('<<<<<<< HEAD\n')).not.toThrow();
    expect(() => parseConflictMarkers('=======\n>>>>>>>\n|||||||\n')).not.toThrow();
  });
});

describe('resolveConflictMarkers', () => {
  test('keeps ours lines', () => {
    expect(resolveConflictMarkers(simpleConflict(), 'ours')).toBe(
      'intro\nours line 1\nours line 2\noutro\n'
    );
  });

  test('keeps theirs lines', () => {
    expect(resolveConflictMarkers(simpleConflict(), 'theirs')).toBe(
      'intro\ntheirs line 1\noutro\n'
    );
  });

  test('keeps both blocks with ours first by default', () => {
    expect(resolveConflictMarkers(simpleConflict(), 'both')).toBe(
      'intro\nours line 1\nours line 2\ntheirs line 1\noutro\n'
    );
  });

  test('supports a both separator and reversed order', () => {
    expect(resolveConflictMarkers(simpleConflict(), 'both', { bothSeparator: '---' })).toBe(
      'intro\nours line 1\nours line 2\n---\ntheirs line 1\noutro\n'
    );
    expect(
      resolveConflictMarkers(simpleConflict(), 'both', {
        bothSeparator: '---\n***',
        bothOursFirst: false,
      })
    ).toBe('intro\ntheirs line 1\n---\n***\nours line 1\nours line 2\noutro\n');
  });

  test('ignores non-object options', () => {
    expect(resolveConflictMarkers(simpleConflict(), 'both', null)).toBe(
      'intro\nours line 1\nours line 2\ntheirs line 1\noutro\n'
    );
  });

  test('returns conflict-free content byte-for-byte unchanged', () => {
    const plain = 'line 1\r\nline 2\r\n';
    expect(resolveConflictMarkers(plain, 'ours')).toBe(plain);
    expect(resolveConflictMarkers(plain, 'theirs')).toBe(plain);
    expect(resolveConflictMarkers(plain, 'both')).toBe(plain);

    const setext = 'Title\n=======\nBody\n';
    expect(resolveConflictMarkers(setext, 'ours')).toBe(setext);

    const noTrailingNewline = 'alpha\nbeta';
    expect(resolveConflictMarkers(noTrailingNewline, 'theirs')).toBe(noTrailingNewline);
  });

  test('preserves CRLF line endings when resolving', () => {
    const content = [
      'a',
      '<<<<<<< HEAD',
      'o1',
      'o2',
      '=======',
      't1',
      '>>>>>>> feat',
      'b',
      '',
    ].join('\r\n');
    expect(resolveConflictMarkers(content, 'ours')).toBe(['a', 'o1', 'o2', 'b', ''].join('\r\n'));
    expect(resolveConflictMarkers(content, 'theirs')).toBe(['a', 't1', 'b', ''].join('\r\n'));
  });

  test('preserves trailing newline presence and absence', () => {
    const withNewline = '<<<<<<< HEAD\no\n=======\nt\n>>>>>>> x\n';
    expect(resolveConflictMarkers(withNewline, 'ours')).toBe('o\n');
    expect(resolveConflictMarkers(withNewline, 'theirs')).toBe('t\n');

    const withoutNewline = '<<<<<<< HEAD\no\n=======\nt\n>>>>>>> x';
    expect(resolveConflictMarkers(withoutNewline, 'ours')).toBe('o');
    expect(resolveConflictMarkers(withoutNewline, 'theirs')).toBe('t');
  });

  test('resolves multiple conflicts and diff3 blocks', () => {
    const content = [
      'a',
      '<<<<<<< HEAD',
      'o1',
      '=======',
      't1',
      '>>>>>>> feat',
      'middle',
      '<<<<<<< HEAD',
      'o2',
      '||||||| base',
      'b2',
      '=======',
      't2',
      '>>>>>>> feat',
      'z',
    ].join('\n');
    expect(resolveConflictMarkers(content, 'ours')).toBe('a\no1\nmiddle\no2\nz');
    expect(resolveConflictMarkers(content, 'theirs')).toBe('a\nt1\nmiddle\nt2\nz');
  });

  test('handles empty ours and theirs sections', () => {
    const content = 'a\n<<<<<<<\n=======\nb\n>>>>>>>\nc\n';
    expect(resolveConflictMarkers(content, 'ours')).toBe('a\nc\n');
    expect(resolveConflictMarkers(content, 'theirs')).toBe('a\nb\nc\n');
    expect(resolveConflictMarkers(content, 'both')).toBe('a\nb\nc\n');
  });

  test('resolves a conflict that occupies the whole file', () => {
    expect(resolveConflictMarkers('<<<<<<< HEAD\no\n=======\nt\n>>>>>>> x\n', 'theirs')).toBe(
      't\n'
    );
  });

  test('throws on invalid strategies', () => {
    expect(() => resolveConflictMarkers(simpleConflict(), 'union')).toThrow(/Invalid strategy/);
    expect(() => resolveConflictMarkers(simpleConflict(), 'OURS')).toThrow(/Invalid strategy/);
    expect(() => resolveConflictMarkers(simpleConflict(), undefined)).toThrow(/Invalid strategy/);
    expect(() => resolveConflictMarkers('plain', 'merge')).toThrow(/Invalid strategy/);
  });

  test('throws on malformed conflict markers to avoid data loss', () => {
    expect(() => resolveConflictMarkers('<<<<<<< HEAD\nours\n', 'ours')).toThrow(
      'Malformed conflict markers'
    );
    expect(() => resolveConflictMarkers('<<<<<<< HEAD\nours\n>>>>>>> feature\n', 'theirs')).toThrow(
      'Malformed conflict markers'
    );
    expect(() => resolveConflictMarkers('a\n<<<<<<< HEAD\no\n=======\nt\n', 'both')).toThrow(
      'Malformed conflict markers'
    );
    expect(() =>
      resolveConflictMarkers('<<<<<<< HEAD\na\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> x\n', 'ours')
    ).toThrow('Malformed conflict markers');
  });

  test('throws a TypeError for non-string content', () => {
    expect(() => resolveConflictMarkers(null, 'ours')).toThrow(TypeError);
  });
});

describe('summarizeConflicts', () => {
  test('returns zeros for plain content', () => {
    expect(summarizeConflicts('plain\n')).toEqual({
      count: 0,
      oursLines: 0,
      theirsLines: 0,
      baseLines: 0,
      malformedCount: 0,
    });
  });

  test('counts lines across multiple conflicts including diff3 base lines', () => {
    const content = [
      '<<<<<<< HEAD',
      'o1',
      'o2',
      '=======',
      't1',
      '>>>>>>> feat',
      'x',
      '<<<<<<< HEAD',
      'o3',
      '||||||| base',
      'b1',
      '=======',
      't2',
      't3',
      '>>>>>>> feat',
    ].join('\n');
    expect(summarizeConflicts(content)).toEqual({
      count: 2,
      oursLines: 3,
      theirsLines: 3,
      baseLines: 1,
      malformedCount: 0,
    });
  });

  test('reports malformed blocks without counting them as conflicts', () => {
    expect(summarizeConflicts('<<<<<<< HEAD\no\n=======\nt\n')).toEqual({
      count: 0,
      oursLines: 0,
      theirsLines: 0,
      baseLines: 0,
      malformedCount: 1,
    });

    const mixed = [
      '<<<<<<< HEAD',
      'broken',
      '<<<<<<< HEAD',
      'o',
      '=======',
      't',
      '>>>>>>> feat',
    ].join('\n');
    expect(summarizeConflicts(mixed)).toEqual({
      count: 1,
      oursLines: 1,
      theirsLines: 1,
      baseLines: 0,
      malformedCount: 1,
    });
  });

  test('handles non-string input', () => {
    expect(summarizeConflicts(null)).toEqual({
      count: 0,
      oursLines: 0,
      theirsLines: 0,
      baseLines: 0,
      malformedCount: 0,
    });
  });
});

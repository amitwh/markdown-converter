const {
  parseGitGraphLog,
  parseDecorations,
  branchNameFromDecoration,
  buildGraphSummary,
} = require('../src/utils/git-graph');

const US = '\x1f';

function commitLine(graph, hash, date, author, decorations, subject) {
  return `${graph}${hash}${US}${date}${US}${author}${US}${decorations}${US}${subject}`;
}

describe('parseGitGraphLog', () => {
  test('parses commit lines and skips graph-only continuation lines', () => {
    const text = [
      `* 1a2b3c4${US}2027-01-01${US}Alice${US} (HEAD -> master, tag: v1.0, origin/master)${US}Initial commit`,
      `* 5d6e7f8${US}2027-01-02${US}Bob${US}${US}Second commit`,
      '|\\',
      `| * 9a0b1c2${US}2027-01-03${US}Carol${US} (feature/x)${US}Feature work`,
      '|/',
      `* 3c4d5e6${US}2027-01-04${US}Alice${US} (HEAD)${US}Detached`,
      `* | aabbccd${US}2027-01-05${US}Dave${US}${US}Side branch`,
    ].join('\n');

    const entries = parseGitGraphLog(text);
    expect(entries).toHaveLength(5);

    expect(entries[0]).toEqual({
      graph: '*',
      hash: '1a2b3c4',
      date: '2027-01-01',
      author: 'Alice',
      decorations: ['HEAD -> master', 'tag: v1.0', 'origin/master'],
      subject: 'Initial commit',
    });
    expect(entries[1]).toEqual({
      graph: '*',
      hash: '5d6e7f8',
      date: '2027-01-02',
      author: 'Bob',
      decorations: [],
      subject: 'Second commit',
    });
    expect(entries[2]).toEqual({
      graph: '| *',
      hash: '9a0b1c2',
      date: '2027-01-03',
      author: 'Carol',
      decorations: ['feature/x'],
      subject: 'Feature work',
    });
    expect(entries[3].graph).toBe('*');
    expect(entries[3].decorations).toEqual(['HEAD']);
    expect(entries[4].graph).toBe('* |');
    expect(entries[4].subject).toBe('Side branch');
  });

  test('supports 40-character and uppercase hashes', () => {
    const fullHash = '0123456789abcdef0123456789abcdef01234567';
    const text = [
      commitLine('* ', fullHash, '2027-02-01', 'Alice', '', 'Full hash'),
      commitLine('* ', 'ABCDEF1234567', '2027-02-02', 'Bob', '', 'Upper hash'),
    ].join('\n');
    const entries = parseGitGraphLog(text);
    expect(entries).toHaveLength(2);
    expect(entries[0].hash).toBe(fullHash);
    expect(entries[1].hash).toBe('ABCDEF1234567');
  });

  test('keeps unit separators that appear inside a subject', () => {
    const line = `* abcdef1${US}2027-01-01${US}Alice${US}${US}part one${US}part two`;
    const entries = parseGitGraphLog(line);
    expect(entries).toHaveLength(1);
    expect(entries[0].subject).toBe(`part one${US}part two`);
  });

  test('handles CRLF line endings and blank lines', () => {
    const text = [
      commitLine('* ', 'abcdef1', '2027-01-01', 'Alice', '', 'First'),
      '',
      commitLine('* ', 'abcdef2', '2027-01-02', 'Bob', '', 'Second'),
    ].join('\r\n');
    const entries = parseGitGraphLog(text);
    expect(entries).toHaveLength(2);
    expect(entries[1].subject).toBe('Second');
  });

  test('skips lines without a separator, valid hash, or complete fields', () => {
    const text = [
      '|\\',
      '|/',
      `not a commit${US}2027-01-01${US}Alice${US}${US}Subject`,
      `* short${US}2027-01-01${US}Alice${US}${US}Subject`,
      `* abcdef1${US}2027-01-01${US}Alice`,
      commitLine('* ', 'abcdef1', '2027-01-01', 'Alice', '', 'Valid'),
    ].join('\n');
    const entries = parseGitGraphLog(text);
    expect(entries).toHaveLength(1);
    expect(entries[0].subject).toBe('Valid');
  });

  test('returns an empty array for empty and non-string input', () => {
    expect(parseGitGraphLog('')).toEqual([]);
    expect(parseGitGraphLog(null)).toEqual([]);
    expect(parseGitGraphLog(undefined)).toEqual([]);
    expect(parseGitGraphLog(42)).toEqual([]);
  });
});

describe('parseDecorations', () => {
  test('strips parentheses and splits comma-separated decorations', () => {
    expect(parseDecorations(' (HEAD -> master, tag: v1, origin/master)')).toEqual([
      'HEAD -> master',
      'tag: v1',
      'origin/master',
    ]);
  });

  test('handles single decorations, empty values and non-strings', () => {
    expect(parseDecorations(' (HEAD)')).toEqual(['HEAD']);
    expect(parseDecorations(' ()')).toEqual([]);
    expect(parseDecorations('')).toEqual([]);
    expect(parseDecorations('   ')).toEqual([]);
    expect(parseDecorations(null)).toEqual([]);
    expect(parseDecorations(undefined)).toEqual([]);
  });

  test('parses decorations without surrounding parentheses', () => {
    expect(parseDecorations('master, origin/master')).toEqual(['master', 'origin/master']);
    expect(parseDecorations('tag: v2.0')).toEqual(['tag: v2.0']);
  });
});

describe('branchNameFromDecoration', () => {
  test('classifies head decorations', () => {
    expect(branchNameFromDecoration('HEAD -> master')).toEqual({ type: 'head', name: 'master' });
    expect(branchNameFromDecoration('HEAD -> feature/x')).toEqual({
      type: 'head',
      name: 'feature/x',
    });
    expect(branchNameFromDecoration('HEAD')).toEqual({ type: 'head', name: 'HEAD' });
  });

  test('classifies tags', () => {
    expect(branchNameFromDecoration('tag: v1.0')).toEqual({ type: 'tag', name: 'v1.0' });
    expect(branchNameFromDecoration('refs/tags/v2')).toEqual({ type: 'tag', name: 'v2' });
  });

  test('classifies remote and local branches', () => {
    expect(branchNameFromDecoration('origin/master')).toEqual({
      type: 'remote',
      name: 'origin/master',
    });
    expect(branchNameFromDecoration('origin/feature/x')).toEqual({
      type: 'remote',
      name: 'origin/feature/x',
    });
    expect(branchNameFromDecoration('master')).toEqual({ type: 'local', name: 'master' });
    expect(branchNameFromDecoration('feature/foo')).toEqual({
      type: 'local',
      name: 'feature/foo',
    });
    expect(branchNameFromDecoration('refs/heads/release/1.0')).toEqual({
      type: 'local',
      name: 'release/1.0',
    });
    expect(branchNameFromDecoration('refs/remotes/origin/main')).toEqual({
      type: 'remote',
      name: 'origin/main',
    });
  });

  test('honours a custom remote name list', () => {
    expect(branchNameFromDecoration('upstream/main', ['origin', 'upstream'])).toEqual({
      type: 'remote',
      name: 'upstream/main',
    });
    expect(branchNameFromDecoration('upstream/main')).toEqual({
      type: 'local',
      name: 'upstream/main',
    });
  });

  test('classifies other refs and invalid input', () => {
    expect(branchNameFromDecoration('refs/stash')).toEqual({
      type: 'other',
      name: 'refs/stash',
    });
    expect(branchNameFromDecoration('')).toEqual({ type: 'other', name: '' });
    expect(branchNameFromDecoration('   ')).toEqual({ type: 'other', name: '' });
    expect(branchNameFromDecoration(null)).toEqual({ type: 'other', name: '' });
    expect(branchNameFromDecoration(undefined)).toEqual({ type: 'other', name: '' });
  });
});

describe('buildGraphSummary', () => {
  const entries = [
    {
      graph: '*',
      hash: '1a2b3c4',
      date: '2027-01-01',
      author: 'Alice',
      decorations: ['HEAD -> master', 'origin/master'],
      subject: 'Initial',
    },
    {
      graph: '| *',
      hash: '9a0b1c2',
      date: '2027-01-02',
      author: 'Bob',
      decorations: ['feature/x'],
      subject: 'Feature',
    },
    {
      graph: '*',
      hash: '3c4d5e6',
      date: '2027-01-03',
      author: 'Alice',
      decorations: [],
      subject: 'Follow-up',
    },
  ];

  test('returns count, head and unique authors', () => {
    expect(buildGraphSummary(entries)).toEqual({
      count: 3,
      head: { hash: '1a2b3c4', branch: 'master' },
      authors: ['Alice', 'Bob'],
    });
  });

  test('returns a detached HEAD branch name', () => {
    const summary = buildGraphSummary([
      {
        graph: '*',
        hash: 'abcdef1',
        date: '2027-01-01',
        author: 'Alice',
        decorations: ['HEAD'],
        subject: 'Detached',
      },
    ]);
    expect(summary.head).toEqual({ hash: 'abcdef1', branch: 'HEAD' });
  });

  test('returns null head when no entry is decorated with HEAD', () => {
    const summary = buildGraphSummary([entries[1]]);
    expect(summary.head).toBeNull();
  });

  test('handles empty and invalid input', () => {
    expect(buildGraphSummary([])).toEqual({ count: 0, head: null, authors: [] });
    expect(buildGraphSummary(null)).toEqual({ count: 0, head: null, authors: [] });
  });
});

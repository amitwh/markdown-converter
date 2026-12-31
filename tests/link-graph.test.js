/** @jest-environment node */

const { buildLinkGraph, resolveWikiTarget, extractWikiLinks } = require('../src/utils/link-graph');

describe('link-graph', () => {
  describe('extractWikiLinks', () => {
    it('extracts target, alias and heading trimmed, preserving duplicates', () => {
      const text =
        '[[ Note ]] [[Target|Alias]] [[Page#Heading]] [[Page#Heading 2|Label]] [[Plain]] [[Plain]]';
      expect(extractWikiLinks(text)).toEqual([
        { target: 'Note' },
        { target: 'Target', alias: 'Alias' },
        { target: 'Page', heading: 'Heading' },
        { target: 'Page', heading: 'Heading 2', alias: 'Label' },
        { target: 'Plain' },
        { target: 'Plain' },
      ]);
    });

    it('ignores links inside fenced code and inline code', () => {
      const text = [
        'real [[A]]',
        '```md',
        '[[Fenced]]',
        '```',
        '~~~',
        '[[Tilde]]',
        '~~~',
        'inline `[[Inline]]` and ``[[Double]]`` then [[B]]',
      ].join('\n');
      expect(extractWikiLinks(text).map((l) => l.target)).toEqual(['A', 'B']);
    });

    it('skips empty targets, escaped links and absent optional parts', () => {
      expect(extractWikiLinks('[[   ]] [[ok#]] [[ok|]] \\[[Escaped]]')).toEqual([{ target: 'ok' }]);
    });

    it('returns [] for empty or non-string input', () => {
      expect(extractWikiLinks('')).toEqual([]);
      expect(extractWikiLinks('no links')).toEqual([]);
      expect(extractWikiLinks(null)).toEqual([]);
    });
  });

  describe('resolveWikiTarget', () => {
    const files = [
      'root/note.md',
      'root/docs/guide.md',
      'root/docs/deep/guide.markdown',
      'root/sub/unique.md',
      'root/a/dup.md',
      'root/b/dup.md',
      'root/Odd Case.md',
      'root/plain',
    ];

    it('resolves relative to the source file directory', () => {
      expect(resolveWikiTarget('guide', files, 'root/docs/index.md')).toBe('root/docs/guide.md');
      expect(resolveWikiTarget('../note', files, 'root/docs/index.md')).toBe('root/note.md');
      expect(resolveWikiTarget('./note.md', files, 'root/docs/index.md')).toBe('root/note.md');
    });

    it('resolves exact path matches', () => {
      expect(resolveWikiTarget('root/note.md', files)).toBe('root/note.md');
      expect(resolveWikiTarget('root/docs/guide', files)).toBe('root/docs/guide.md');
      expect(resolveWikiTarget('root/plain', files)).toBe('root/plain');
    });

    it('resolves path without extension', () => {
      expect(resolveWikiTarget('root/docs/guide', files, 'elsewhere/x.md')).toBe(
        'root/docs/guide.md'
      );
    });

    it('matches basename case-insensitively and without extension', () => {
      expect(resolveWikiTarget('odd case', files)).toBe('root/Odd Case.md');
      expect(resolveWikiTarget('NOTE.md', files)).toBe('root/note.md');
    });

    it('resolves unique suffix matches', () => {
      expect(resolveWikiTarget('sub/unique', files)).toBe('root/sub/unique.md');
      expect(resolveWikiTarget('sub/unique.md', files)).toBe('root/sub/unique.md');
      expect(resolveWikiTarget('docs/deep/guide', files)).toBe('root/docs/deep/guide.markdown');
      expect(resolveWikiTarget('missing/unique.md', ['root/sub/unique.md'])).toBeNull();
    });

    it('resolves ambiguity deterministically: shortest then lexicographic', () => {
      expect(resolveWikiTarget('dup', files)).toBe('root/a/dup.md');
      const sameLength = ['z/dir/note.md', 'a/dir/note.md'];
      expect(resolveWikiTarget('dir/note', sameLength)).toBe('a/dir/note.md');
    });

    it('accepts object file entries and string entries', () => {
      const objects = [{ path: 'dir\\note.md' }, { path: 'other.md' }];
      expect(resolveWikiTarget('note', objects)).toBe('dir/note.md');
      expect(resolveWikiTarget('other', ['dir/note.md', 'other.md'])).toBe('other.md');
    });

    it('returns null for missing, empty or non-string targets', () => {
      expect(resolveWikiTarget('missing', files)).toBeNull();
      expect(resolveWikiTarget('', files)).toBeNull();
      expect(resolveWikiTarget(null, files)).toBeNull();
      expect(resolveWikiTarget('note', [])).toBeNull();
      expect(resolveWikiTarget('note', null)).toBeNull();
    });
  });

  describe('buildLinkGraph', () => {
    const files = [
      { path: 'b.md', text: '[[a]] [[a|again]] [[missing]] [[sub/c#h|C]]' },
      { path: 'a.md', text: '[[b]] [[a]] [[missing]] [[missing]]' },
      { path: 'sub\\c.md', text: '# no links' },
    ];

    it('builds sorted nodes with stem labels', () => {
      const graph = buildLinkGraph(files);
      expect(graph.nodes).toEqual([
        { id: 'a.md', label: 'a', path: 'a.md' },
        { id: 'b.md', label: 'b', path: 'b.md' },
        { id: 'sub/c.md', label: 'c', path: 'sub/c.md' },
      ]);
    });

    it('merges duplicate links into edges with counts, sorted by source then target', () => {
      const graph = buildLinkGraph(files);
      expect(graph.edges).toEqual([
        { source: 'a.md', target: 'b.md', count: 1 },
        { source: 'b.md', target: 'a.md', count: 2 },
        { source: 'b.md', target: 'sub/c.md', count: 1 },
      ]);
    });

    it('builds backlinks from edges, sorted, only for linked targets', () => {
      const graph = buildLinkGraph(files);
      expect(graph.backlinks).toEqual({
        'a.md': ['b.md'],
        'b.md': ['a.md'],
        'sub/c.md': ['b.md'],
      });
    });

    it('collects deterministic unique unresolved links and honours includeUnresolved', () => {
      const graph = buildLinkGraph(files);
      expect(graph.unresolved).toEqual([
        { source: 'a.md', target: 'missing' },
        { source: 'b.md', target: 'missing' },
      ]);
      expect(buildLinkGraph(files, { includeUnresolved: false }).unresolved).toEqual([]);
    });

    it('excludes self-links from edges, backlinks and unresolved', () => {
      const graph = buildLinkGraph([{ path: 'solo.md', text: '[[solo]] and [[solo.md]]' }]);
      expect(graph.nodes).toHaveLength(1);
      expect(graph.edges).toEqual([]);
      expect(graph.unresolved).toEqual([]);
      expect(graph.backlinks).toEqual({});
    });

    it('resolves relative links from each source directory and ignores code', () => {
      const graph = buildLinkGraph([
        { path: 'docs/one.md', text: '[[two]] `[[fake]]`\n```\n[[fake2]]\n```' },
        { path: 'docs/two.md', text: '' },
        { path: 'two.md', text: '' },
      ]);
      expect(graph.edges).toEqual([{ source: 'docs/one.md', target: 'docs/two.md', count: 1 }]);
      expect(graph.unresolved).toEqual([]);
    });

    it('supports title labels and custom getLabel', () => {
      const input = [
        { path: 'notes/a.md', title: 'Note A', text: '' },
        { path: 'notes/b.md', text: '' },
      ];
      expect(buildLinkGraph(input).nodes.map((n) => n.label)).toEqual(['Note A', 'b']);
      const graph = buildLinkGraph(input, {
        getLabel: (file) => `Label:${file.path}`,
      });
      expect(graph.nodes.map((n) => n.label)).toEqual(['Label:notes/a.md', 'Label:notes/b.md']);
      // Empty getLabel result falls back to title/stem.
      expect(buildLinkGraph(input, { getLabel: () => '' }).nodes[0].label).toBe('Note A');
    });

    it('ignores invalid entries, keeps first duplicate path and normalizes paths', () => {
      const graph = buildLinkGraph([
        { path: 'dir\\file.md', text: '# first' },
        { path: 'dir/file.md', text: '[[other]]' },
        { path: 'other.md', text: '' },
        { path: 42, text: '' },
        null,
        { text: 'no path' },
      ]);
      expect(graph.nodes.map((n) => n.path)).toEqual(['dir/file.md', 'other.md']);
      expect(graph.edges).toEqual([]);
    });

    it('returns empty structures for empty or non-array input', () => {
      expect(buildLinkGraph([])).toEqual({
        nodes: [],
        edges: [],
        unresolved: [],
        backlinks: {},
      });
      expect(buildLinkGraph(null)).toEqual({
        nodes: [],
        edges: [],
        unresolved: [],
        backlinks: {},
      });
    });
  });
});

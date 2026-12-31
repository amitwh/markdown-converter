/** @jest-environment node */

const {
  normalizeTag,
  isValidTag,
  extractInlineTags,
  extractFrontmatterTags,
  extractTags,
  buildTagIndex,
} = require('../src/utils/tags');

describe('tags', () => {
  describe('isValidTag', () => {
    it('accepts letters, numbers, underscores, hyphens and nested slashes', () => {
      expect(isValidTag('project')).toBe(true);
      expect(isValidTag('project_alpha')).toBe(true);
      expect(isValidTag('area-51')).toBe(true);
      expect(isValidTag('work/project/sub-task')).toBe(true);
      expect(isValidTag('v2')).toBe(true);
      expect(isValidTag('#prefixed')).toBe(true);
    });

    it('accepts unicode letters', () => {
      expect(isValidTag('café')).toBe(true);
      expect(isValidTag('日本語')).toBe(true);
      expect(isValidTag('проект')).toBe(true);
    });

    it('enforces the 1..64 character length window', () => {
      expect(isValidTag('a')).toBe(true);
      expect(isValidTag('a'.repeat(64))).toBe(true);
      expect(isValidTag('a'.repeat(65))).toBe(false);
    });

    it('rejects malformed characters, slashes, pure numbers and hex colors', () => {
      expect(isValidTag('')).toBe(false);
      expect(isValidTag(null)).toBe(false);
      expect(isValidTag(42)).toBe(false);
      expect(isValidTag('#')).toBe(false);
      expect(isValidTag('has space')).toBe(false);
      expect(isValidTag('trailing/')).toBe(false);
      expect(isValidTag('/leading')).toBe(false);
      expect(isValidTag('a//b')).toBe(false);
      expect(isValidTag('C++')).toBe(false);
      expect(isValidTag('123')).toBe(false);
      expect(isValidTag('#42')).toBe(false);
      expect(isValidTag('fff')).toBe(false);
      expect(isValidTag('aabbcc')).toBe(false);
      expect(isValidTag('aabbccdd')).toBe(false);
    });
  });

  describe('normalizeTag', () => {
    it('trims, strips the leading # and lowercases', () => {
      expect(normalizeTag('  #Project/Alpha ')).toBe('project/alpha');
      expect(normalizeTag('CAFÉ')).toBe('café');
      expect(normalizeTag('#Straße')).toBe('straße');
    });

    it('returns empty for non-strings', () => {
      expect(normalizeTag(null)).toBe('');
      expect(normalizeTag(7)).toBe('');
    });
  });

  describe('extractInlineTags', () => {
    it('extracts unique normalized tags sorted alphabetically', () => {
      const text = 'Notes on #Zeta and #alpha, plus #Alpha again.';
      expect(extractInlineTags(text)).toEqual(['alpha', 'zeta']);
    });

    it('ignores fenced code blocks (backtick and tilde, unclosed included)', () => {
      const text = [
        'before #real',
        '```js',
        'const x = "#fake";',
        '```',
        '~~~',
        'tilde #alsoFake',
        '~~~',
        'after #unclosed',
        '```',
        '#hidden',
      ].join('\n');
      expect(extractInlineTags(text)).toEqual(['real', 'unclosed']);
    });

    it('ignores single and multi-backtick inline code spans', () => {
      expect(extractInlineTags('use `#fake` but #real and ``#alsoFake `` end')).toEqual(['real']);
    });

    it('ignores http(s) URLs including fragments', () => {
      const text =
        'see https://example.com/page#section and http://x.test/a#b, then #real and [link](https://a.b/#c)';
      expect(extractInlineTags(text)).toEqual(['real']);
    });

    it('does not treat heading markers as tags', () => {
      expect(extractInlineTags('# Heading\n## Subheading\ntext')).toEqual([]);
      expect(extractInlineTags('# Heading with #topic')).toEqual(['topic']);
    });

    it('requires a non-word boundary before # and ignores escapes/entities', () => {
      const text = 'C# and abc#tag and &#123; and \\#escaped but (#paren) and #line-start';
      expect(extractInlineTags(text)).toEqual(['line-start', 'paren']);
    });

    it('matches unicode tags', () => {
      expect(extractInlineTags('talking about #café and #日本語.')).toEqual(['café', '日本語']);
    });

    it('trims trailing punctuation from tag bodies and rejects invalid interiors', () => {
      expect(extractInlineTags('#foo/bar/ and #baz- and #bad//tag and #x and #fff.')).toEqual([
        'baz',
        'foo/bar',
        'x',
      ]);
    });

    it('skips YAML frontmatter so YAML comments are not scanned as tags', () => {
      const text = ['---', 'tags: [frontmatteronly]', '# yaml comment', '---', 'body #inline'].join(
        '\n'
      );
      expect(extractInlineTags(text)).toEqual(['inline']);
    });

    it('returns [] for empty or tagless input', () => {
      expect(extractInlineTags('')).toEqual([]);
      expect(extractInlineTags('no tags here')).toEqual([]);
      expect(extractInlineTags(null)).toEqual([]);
    });
  });

  describe('extractFrontmatterTags', () => {
    it('parses inline bracket lists with mixed quotes', () => {
      const text = '---\ntags: [alpha, "Beta", \'gamma/delta\']\n---\nbody';
      expect(extractFrontmatterTags(text)).toEqual(['alpha', 'beta', 'gamma/delta']);
    });

    it('parses comma-separated and single values, including singular tag:', () => {
      expect(extractFrontmatterTags('---\ntags: one, two, #Three\n---\n')).toEqual([
        'one',
        'three',
        'two',
      ]);
      expect(extractFrontmatterTags('---\ntag: solo\n---\n')).toEqual(['solo']);
    });

    it('parses indented and flush block lists', () => {
      const text = [
        '---',
        'title: Doc',
        'tags:',
        '  - alpha',
        '  - "Beta"',
        '  - 123',
        '  - "has space"',
        'tag:',
        '- gamma',
        '---',
        'body',
      ].join('\n');
      expect(extractFrontmatterTags(text)).toEqual(['alpha', 'beta', 'gamma']);
    });

    it('returns [] when frontmatter is absent or unclosed', () => {
      expect(extractFrontmatterTags('tags: [alpha]')).toEqual([]);
      expect(extractFrontmatterTags('---\ntags: [alpha]\nbody')).toEqual([]);
      expect(extractFrontmatterTags(null)).toEqual([]);
    });
  });

  describe('extractTags', () => {
    it('unions frontmatter and inline tags, normalized unique sorted', () => {
      const text = [
        '---',
        'tags: [Alpha, Projects/One]',
        '---',
        'Body #beta and #ALPHA and #projects/one.',
      ].join('\n');
      expect(extractTags(text)).toEqual(['alpha', 'beta', 'projects/one']);
    });
  });

  describe('buildTagIndex', () => {
    it('builds tag→paths, file→tags and counts sorted deterministically', () => {
      const index = buildTagIndex([
        { path: 'notes/b.md', text: '---\ntags: [work]\n---\n#shared #work' },
        { path: 'notes/a.md', text: '#shared #alpha' },
      ]);
      expect(index.tags).toEqual({
        alpha: ['notes/a.md'],
        shared: ['notes/a.md', 'notes/b.md'],
        work: ['notes/b.md'],
      });
      expect(index.files).toEqual({
        'notes/a.md': ['alpha', 'shared'],
        'notes/b.md': ['shared', 'work'],
      });
      expect(index.counts).toEqual({ alpha: 1, shared: 2, work: 1 });
    });

    it('ignores invalid entries, normalizes backslashes and keeps first duplicate', () => {
      const index = buildTagIndex([
        { path: 'dir\\file.md', text: '#first' },
        { path: 'dir/file.md', text: '#second' },
        { path: 12, text: '#bad' },
        null,
        { path: 'notags.md', text: 'plain' },
        { path: 'nontext.md', text: 99 },
      ]);
      expect(index.files).toEqual({
        'dir/file.md': ['first'],
        'nontext.md': [],
        'notags.md': [],
      });
      expect(index.tags).toEqual({ first: ['dir/file.md'] });
      expect(index.counts).toEqual({ first: 1 });
    });

    it('returns empty structures for non-array input', () => {
      expect(buildTagIndex(null)).toEqual({ tags: {}, files: {}, counts: {} });
      expect(buildTagIndex([])).toEqual({ tags: {}, files: {}, counts: {} });
    });
  });
});

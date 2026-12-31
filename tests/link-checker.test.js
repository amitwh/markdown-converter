/** @jest-environment node */

const {
  checkLinks,
  checkWorkspaceLinks,
  summarizeDocument,
  extractLinks,
  classifyLink,
} = require('../src/utils/link-checker');

describe('extractLinks', () => {
  test('extracts inline links and images with line, column and index', () => {
    const text = 'Intro\n\nA [link](https://example.com) and ![alt](pic.png) here.';
    const links = extractLinks(text);
    expect(links).toEqual([
      {
        kind: 'link',
        text: 'link',
        url: 'https://example.com',
        line: 3,
        column: 3,
        index: text.indexOf('[link]'),
      },
      {
        kind: 'image',
        text: 'alt',
        url: 'pic.png',
        line: 3,
        column: 35,
        index: text.indexOf('![alt]'),
      },
    ]);
  });

  test('skips fenced code blocks and inline code', () => {
    const text = [
      '[before](a.md)',
      '```md',
      '[fenced](b.md)',
      '![fenced img](c.png)',
      '```',
      'Inline `[code](d.md)` and ``[double](e.md)`` ignored.',
      '~~~',
      '[tilde](f.md)',
      '~~~',
      '[after](g.md)',
    ].join('\n');
    const urls = extractLinks(text).map((l) => l.url);
    expect(urls).toEqual(['a.md', 'g.md']);
  });

  test('supports URLs containing parentheses and optional titles', () => {
    const text = [
      '[wiki](https://en.wikipedia.org/wiki/Foo_(bar))',
      '[dbl](a.md "A title")',
      "[sgl](b.md 'B title')",
      '[par](c.md (C title))',
      '[angle](<dir with space/x.md> "Spaced")',
    ].join('\n');
    expect(extractLinks(text).map((l) => l.url)).toEqual([
      'https://en.wikipedia.org/wiki/Foo_(bar)',
      'a.md',
      'b.md',
      'c.md',
      'dir with space/x.md',
    ]);
  });

  test('extracts reference link definitions but ignores footnote definitions', () => {
    const text = [
      'Body',
      '',
      '[ref]: https://example.com/docs "Docs"',
      '[local]: ./guide.md',
      '[^1]: A footnote, not a link definition',
    ].join('\n');
    const links = extractLinks(text);
    expect(links).toEqual([
      {
        kind: 'link',
        text: 'ref',
        url: 'https://example.com/docs',
        line: 3,
        column: 1,
        index: text.indexOf('[ref]'),
      },
      {
        kind: 'link',
        text: 'local',
        url: './guide.md',
        line: 4,
        column: 1,
        index: text.indexOf('[local]'),
      },
    ]);
  });

  test('skips escaped links, handles nested brackets and skips frontmatter', () => {
    const text = [
      '---',
      'link: "[meta](ignored.md)"',
      '---',
      '\\[escaped](nope.md) [a [b] c](nested.md)',
    ].join('\n');
    const links = extractLinks(text);
    expect(links.map((l) => [l.text, l.url])).toEqual([['a [b] c', 'nested.md']]);
  });

  test('returns an empty array for empty or non-string input', () => {
    expect(extractLinks('')).toEqual([]);
    expect(extractLinks(null)).toEqual([]);
    expect(extractLinks(undefined)).toEqual([]);
    expect(extractLinks('no links here')).toEqual([]);
  });
});

describe('classifyLink', () => {
  test('classifies external, anchor, mailto and data URLs', () => {
    expect(classifyLink('https://example.com/a')).toEqual({
      type: 'external',
      target: 'https://example.com/a',
    });
    expect(classifyLink('HTTP://example.com')).toEqual({
      type: 'external',
      target: 'HTTP://example.com',
    });
    expect(classifyLink('#section-1')).toEqual({ type: 'anchor', target: 'section-1' });
    expect(classifyLink('mailto:me@example.com')).toEqual({
      type: 'mailto',
      target: 'me@example.com',
    });
    expect(classifyLink('data:image/png;base64,AAAA')).toEqual({
      type: 'data',
      target: 'data:image/png;base64,AAAA',
    });
  });

  test('classifies absolute POSIX and Windows paths', () => {
    expect(classifyLink('/etc/hosts')).toEqual({ type: 'absolute', target: '/etc/hosts' });
    expect(classifyLink('C:\\docs\\a.md')).toEqual({
      type: 'absolute',
      target: 'C:\\docs\\a.md',
    });
    expect(classifyLink('D:/docs/a.md')).toEqual({ type: 'absolute', target: 'D:/docs/a.md' });
  });

  test('classifies relative paths, unknown schemes and empty input', () => {
    expect(classifyLink('./guide.md')).toEqual({ type: 'relative', target: './guide.md' });
    expect(classifyLink('guide.md')).toEqual({ type: 'relative', target: 'guide.md' });
    expect(classifyLink('ftp://example.com/file')).toEqual({
      type: 'other',
      target: 'ftp://example.com/file',
    });
    expect(classifyLink('')).toEqual({ type: 'other', target: '' });
    expect(classifyLink(null)).toEqual({ type: 'other', target: '' });
  });
});

describe('checkLinks', () => {
  test('gives external, mailto and data links their statuses and counts', () => {
    const text =
      '[a](https://example.com) [b](http://example.org) [c](mailto:x@y.z) [d](data:text/plain,hi)';
    const result = checkLinks(text);
    expect(result.links.map((l) => l.status)).toEqual(['external', 'external', 'mailto', 'data']);
    expect(result.broken).toEqual([]);
    expect(result.counts).toEqual({
      total: 4,
      external: 2,
      relative: 0,
      anchors: 0,
      mailto: 1,
      data: 1,
      broken: 0,
    });
  });

  test('validates anchors against GitHub-style heading slugs', () => {
    const text = [
      '# Hello, World!',
      '## Use `npm`',
      '## Café',
      '## Section',
      '## Section',
      '',
      '[ok](#hello-world)',
      '[code](#use-npm)',
      '[cafe](#caf%C3%A9)',
      '[dup](#section-1)',
      '[case](#Hello-World)',
    ].join('\n');
    const result = checkLinks(text);
    expect(result.broken).toEqual([]);
    expect(result.counts.anchors).toBe(5);
  });

  test('marks anchors as broken when the heading is missing', () => {
    const text = '# Title\n\n[bad](#missing-heading) [empty](#)';
    const result = checkLinks(text);
    expect(result.links[0]).toMatchObject({
      url: '#missing-heading',
      status: 'anchor',
      broken: true,
      reason: 'Missing heading',
    });
    expect(result.links[1]).toMatchObject({ url: '#', status: 'anchor', broken: false });
    expect(result.broken).toHaveLength(1);
    expect(result.counts).toMatchObject({ total: 2, anchors: 2, broken: 1 });
  });

  test('ignores headings inside fenced code when validating anchors', () => {
    const text = ['```md', '# Fake Heading', '```', '', '[x](#fake-heading)'].join('\n');
    const result = checkLinks(text);
    expect(result.broken).toHaveLength(1);
    expect(result.broken[0].reason).toBe('Missing heading');
  });

  test('leaves relative links unverified when no fileExists is supplied', () => {
    const result = checkLinks('[a](./a.md) [b](b.md) [c](/abs.md)', { docPath: '/docs/doc.md' });
    expect(result.links.map((l) => l.status)).toEqual(['relative', 'relative', 'relative']);
    expect(result.broken).toEqual([]);
    expect(result.counts).toMatchObject({ total: 3, relative: 3, broken: 0 });
  });

  test('checks relative links with fileExists, decoding URLs and stripping query/fragment', () => {
    const seen = [];
    const result = checkLinks(
      '[ok](./target%20file.md?x=1#part) [bad](./missing.md) [up](../docs/guide.md)',
      {
        docPath: '/notes/sub/doc.md',
        fileExists: (p) => {
          seen.push(p);
          return p === '/notes/sub/target file.md' || p === '/notes/docs/guide.md';
        },
      }
    );
    expect(seen).toEqual([
      '/notes/sub/target file.md',
      '/notes/sub/missing.md',
      '/notes/docs/guide.md',
    ]);
    expect(result.links.map((l) => l.status)).toEqual(['ok', 'broken', 'ok']);
    expect(result.links[1]).toMatchObject({ broken: true, reason: 'File not found' });
    expect(result.broken).toHaveLength(1);
    expect(result.counts).toMatchObject({ total: 3, relative: 3, broken: 1 });
  });

  test('uses a custom resolvePath with the URL and docPath', () => {
    const resolvePath = jest.fn((url) => `/mapped/${url.replace(/^\.\//, '')}`);
    const fileExists = jest.fn((p) => p === '/mapped/a.md');
    const result = checkLinks('[a](./a.md) [b](./b.md)', {
      docPath: '/docs/doc.md',
      resolvePath,
      fileExists,
    });
    expect(resolvePath).toHaveBeenCalledWith('./a.md', '/docs/doc.md');
    expect(fileExists).toHaveBeenCalledWith('/mapped/a.md');
    expect(result.links.map((l) => l.status)).toEqual(['ok', 'broken']);
  });

  test('resolves absolute paths against fileExists and defaults to cwd without docPath', () => {
    const seen = [];
    const result = checkLinks('[abs](/etc/doc.md) [rel](rel.md)', {
      fileExists: (p) => {
        seen.push(p);
        return p === '/etc/doc.md';
      },
    });
    expect(seen[0]).toBe('/etc/doc.md');
    expect(seen[1].endsWith('/rel.md')).toBe(true);
    expect(result.links[0].status).toBe('ok');
  });

  test('marks unknown schemes as unknown and keeps link order deterministic', () => {
    const text = '[first](a.md)\n[scheme](ftp://x/y)\n[last](#nope)\n';
    const result = checkLinks(text);
    expect(result.links.map((l) => [l.url, l.status])).toEqual([
      ['a.md', 'relative'],
      ['ftp://x/y', 'unknown'],
      ['#nope', 'anchor'],
    ]);
    expect(result.links.map((l) => l.line)).toEqual([1, 2, 3]);
  });
});

describe('checkWorkspaceLinks', () => {
  test('resolves exact paths, extension variations and index files', () => {
    const files = [
      { path: '/ws/a.md', text: '[exact](b.md) [ext](guide) [index](sub)' },
      { path: '/ws/b.md', text: 'B' },
      { path: '/ws/guide.md', text: 'G' },
      { path: '/ws/sub/index.md', text: 'Index' },
    ];
    const result = checkWorkspaceLinks(files);
    expect(result.totalLinks).toBe(3);
    expect(result.broken).toEqual([]);
    expect(result.files['/ws/a.md'].links.map((l) => l.status)).toEqual(['ok', 'ok', 'ok']);
  });

  test('accepts bare basename, case-insensitive paths and reports missing files', () => {
    const files = [
      { path: '/ws/notes/a.md', text: '[bare](other.md) [case](CASE.md) [missing](nope.md)' },
      { path: '/ws/deep/other.md', text: 'O' },
      { path: '/ws/notes/case.md', text: 'C' },
    ];
    const result = checkWorkspaceLinks(files);
    const links = result.files['/ws/notes/a.md'].links;
    expect(links.map((l) => l.status)).toEqual(['ok', 'ok', 'broken']);
    expect(links[2].reason).toBe('File not found');
    expect(result.totalBroken).toBe(1);
    expect(result.broken[0]).toEqual({
      source: '/ws/notes/a.md',
      url: 'nope.md',
      line: 1,
      column: links[2].column,
      reason: 'File not found',
    });
  });

  test('checks anchors inside workspace files and sorts broken entries deterministically', () => {
    const files = [
      {
        path: '/ws/b.md',
        text: '# B\n\n[bad](#gone)\n[also](missing.md)',
      },
      { path: '/ws/a.md', text: '# A\n[m](nothing.md) [m2](nothing2.md)' },
    ];
    const result = checkWorkspaceLinks(files);
    expect(result.totalLinks).toBe(4);
    expect(result.totalBroken).toBe(4);
    expect(result.broken).toEqual([
      {
        source: '/ws/a.md',
        url: 'nothing.md',
        line: 2,
        column: 1,
        reason: 'File not found',
      },
      {
        source: '/ws/a.md',
        url: 'nothing2.md',
        line: 2,
        column: 17,
        reason: 'File not found',
      },
      {
        source: '/ws/b.md',
        url: '#gone',
        line: 3,
        column: 1,
        reason: 'Missing heading',
      },
      {
        source: '/ws/b.md',
        url: 'missing.md',
        line: 4,
        column: 1,
        reason: 'File not found',
      },
    ]);
  });

  test('returns empty results for empty or malformed workspace input', () => {
    expect(checkWorkspaceLinks([])).toEqual({
      files: {},
      broken: [],
      totalLinks: 0,
      totalBroken: 0,
    });
    expect(checkWorkspaceLinks(null)).toEqual({
      files: {},
      broken: [],
      totalLinks: 0,
      totalBroken: 0,
    });
    expect(checkWorkspaceLinks([null, { path: 42 }, { path: '' }])).toEqual({
      files: {},
      broken: [],
      totalLinks: 0,
      totalBroken: 0,
    });
  });

  test('normalizes Windows-style workspace paths and skips external links', () => {
    const files = [
      { path: 'C:\\ws\\a.md', text: '[b](b.md) [web](https://example.com)' },
      { path: 'C:\\ws\\b.md', text: 'B' },
    ];
    const result = checkWorkspaceLinks(files);
    expect(Object.keys(result.files)).toEqual(['C:/ws/a.md', 'C:/ws/b.md']);
    expect(result.totalLinks).toBe(2);
    expect(result.totalBroken).toBe(0);
    expect(result.files['C:/ws/a.md'].links.map((l) => l.status)).toEqual(['ok', 'external']);
  });
});

describe('summarizeDocument', () => {
  test('computes words, chars, lines, headings, paragraphs and reading time', () => {
    const text = '# Title\n\nHello world today.\n\nSecond paragraph here.\n';
    const summary = summarizeDocument(text);
    expect(summary.words).toBe(7);
    expect(summary.chars).toBe(text.length);
    expect(summary.lines).toBe(6);
    expect(summary.headings).toBe(1);
    expect(summary.paragraphs).toBe(2);
    expect(summary.readingTimeMinutes).toBe(1);
    expect(summary.frontmatterKeys).toEqual([]);
  });

  test('counts code blocks, links, images, tables and tasks', () => {
    const text = [
      '# Doc',
      '',
      '[a](https://example.com) and ![img](pic.png)',
      '',
      '- [ ] open task',
      '- [x] done task',
      '',
      '| Name | Value |',
      '| ---- | ----- |',
      '| one  | two   |',
      '',
      '```js',
      'const x = 1;',
      '```',
      '',
      '~~~',
      'tilde block',
      '~~~',
    ].join('\n');
    const summary = summarizeDocument(text);
    expect(summary.codeBlocks).toBe(2);
    expect(summary.links).toBe(1);
    expect(summary.images).toBe(1);
    expect(summary.tables).toBe(1);
    expect(summary.tasks).toBe(2);
  });

  test('extracts frontmatter keys and excludes frontmatter from prose counts', () => {
    const text = [
      '---',
      'title: My Note',
      'tags:',
      '  - nested',
      'draft: false',
      '---',
      '# Heading',
      '',
      'Body text.',
    ].join('\n');
    const summary = summarizeDocument(text);
    expect(summary.frontmatterKeys).toEqual(['title', 'tags', 'draft']);
    expect(summary.words).toBe(3);
    expect(summary.headings).toBe(1);
  });

  test('handles empty documents and custom reading speed', () => {
    expect(summarizeDocument('')).toMatchObject({
      words: 0,
      chars: 0,
      lines: 0,
      headings: 0,
      paragraphs: 0,
      codeBlocks: 0,
      links: 0,
      images: 0,
      tables: 0,
      tasks: 0,
      readingTimeMinutes: 0,
      frontmatterKeys: [],
    });
    const longText = Array.from({ length: 100 }, () => 'word').join(' ');
    expect(summarizeDocument(longText, { wordsPerMinute: 100 }).readingTimeMinutes).toBe(1);
    expect(summarizeDocument(longText, { wordsPerMinute: 50 }).readingTimeMinutes).toBe(2);
    expect(summarizeDocument(null).words).toBe(0);
  });
});

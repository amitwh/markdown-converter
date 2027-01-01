/**
 * @jest-environment node
 *
 * Context builder tests: chunk selection/ranking, query tokenisation,
 * deterministic ordering, chunk splitting with line numbers, budget trimming,
 * formatting and malformed input handling.
 */

const {
  buildContext,
  selectRelevantChunks,
  formatContextBlocks,
  truncateToBudget,
  parseFrontMatter,
  extractQueryTerms,
  extractQueryTags,
} = require('../src/ai-assist/context-builder');

function doc(path, text, extra = {}) {
  return { path, text, ...extra };
}

describe('selectRelevantChunks — ranking and scoring', () => {
  test('ranks chunks containing query terms and skips unrelated chunks', () => {
    const documents = [
      doc('/docs/a.md', 'The project uses stainless steel fixings.\n\nUnrelated filler text.'),
      doc('/docs/b.md', 'Concrete curing requires adequate moisture and time.'),
      doc('/docs/c.md', 'Concrete curing schedules depend on ambient temperature.'),
    ];

    const chunks = selectRelevantChunks('concrete curing', documents);

    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((chunk) => chunk.path !== '/docs/a.md')).toBe(true);
    expect(chunks[0].path).toBe('/docs/b.md');
    expect(chunks[0].startLine).toBe(1);
    expect(chunks[0].text).toContain('Concrete curing');
    expect(chunks[0].score).toBeGreaterThan(0);
  });

  test('rewards exact phrases over scattered term matches', () => {
    const documents = [
      doc('/docs/a.md', 'Post tensioning improves slab span capacity.'),
      doc('/docs/b.md', 'Post placement happens before tensioning work begins.'),
    ];

    const chunks = selectRelevantChunks('post tensioning', documents);

    expect(chunks.map((chunk) => chunk.path)).toEqual(['/docs/a.md', '/docs/b.md']);
    expect(chunks[0].score - chunks[1].score).toBeGreaterThanOrEqual(3);
  });

  test('weights repeated term occurrences higher than a single mention', () => {
    const documents = [
      doc('/docs/a.md', 'mortar mortar mortar mortar'),
      doc('/docs/b.md', 'mortar mentioned once'),
    ];

    const chunks = selectRelevantChunks('mortar', documents);

    expect(chunks.map((chunk) => chunk.path)).toEqual(['/docs/a.md', '/docs/b.md']);
    expect(chunks[0].score).toBeGreaterThan(chunks[1].score);
  });

  test('applies a title match bonus', () => {
    const documents = [
      doc('/notes/waterproofing.md', 'Apply membrane to the roof deck.'),
      doc('/notes/other.md', 'Waterproofing details live in this paragraph.'),
    ];

    const chunks = selectRelevantChunks('waterproofing', documents);

    expect(chunks.map((chunk) => chunk.path)).toEqual([
      '/notes/waterproofing.md',
      '/notes/other.md',
    ]);
    expect(chunks[0].score).toBeGreaterThan(chunks[1].score);
  });

  test('applies a path match bonus even when the title does not match', () => {
    const documents = [
      doc('/guides/mortar-notes.md', 'Mixing instructions only.', { title: 'Masonry guide' }),
    ];

    const chunks = selectRelevantChunks('mortar', documents);

    expect(chunks).toHaveLength(1);
    expect(chunks[0].path).toBe('/guides/mortar-notes.md');
    expect(chunks[0].score).toBeGreaterThan(0);
  });

  test('filters stopwords and short tokens from the query', () => {
    const documents = [doc('/docs/a.md', 'The and of the concrete are here.')];

    expect(selectRelevantChunks('the and of this', documents)).toEqual([]);
    expect(selectRelevantChunks('to be in ai', documents)).toEqual([]);
  });

  test('returns no chunks for empty, missing or all-stopword queries', () => {
    const documents = [doc('/docs/a.md', 'concrete mortar')];

    expect(selectRelevantChunks('', documents)).toEqual([]);
    expect(selectRelevantChunks('   ', documents)).toEqual([]);
    expect(selectRelevantChunks(null, documents)).toEqual([]);
    expect(selectRelevantChunks('the and of', documents)).toEqual([]);
  });

  test('returns no chunks when nothing scores above zero', () => {
    const documents = [doc('/docs/a.md', 'concrete mortar')];

    expect(selectRelevantChunks('quantum entanglement', documents)).toEqual([]);
  });

  test('is deterministic and breaks score ties by path then line', () => {
    const documents = [
      doc('/docs/b.md', 'topic appears here'),
      doc('/docs/a.md', 'topic appears here'),
    ];

    const first = selectRelevantChunks('topic', documents);
    const second = selectRelevantChunks('topic', documents);
    expect(second).toEqual(first);
    expect(first.map((chunk) => chunk.path)).toEqual(['/docs/a.md', '/docs/b.md']);

    const lineDoc = [doc('/docs/a.md', 'topic first\n\ntopic second')];
    const byLine = selectRelevantChunks('topic', lineDoc);
    expect(byLine.map((chunk) => chunk.startLine)).toEqual([1, 3]);
  });

  test('respects maxChunks and the default cap of six', () => {
    const documents = Array.from({ length: 9 }, (_, index) =>
      doc(`/docs/${index}.md`, 'sharedtopic details')
    );

    const defaultResult = selectRelevantChunks('sharedtopic', documents);
    expect(defaultResult).toHaveLength(6);
    expect(defaultResult.map((chunk) => chunk.path)).toEqual([
      '/docs/0.md',
      '/docs/1.md',
      '/docs/2.md',
      '/docs/3.md',
      '/docs/4.md',
      '/docs/5.md',
    ]);

    expect(selectRelevantChunks('sharedtopic', documents, { maxChunks: 3 })).toHaveLength(3);
    expect(selectRelevantChunks('sharedtopic', documents, { maxChunks: 0 })).toEqual([]);
  });
});

describe('selectRelevantChunks — chunking and input normalisation', () => {
  test('splits paragraphs on blank lines and preserves start line numbers', () => {
    const text = [
      'Alpha intro paragraph.',
      '',
      'Beta second paragraph line 3',
      'continues on line 4.',
      '',
      '# Gamma heading',
      'Gamma body here.',
    ].join('\n');

    const chunks = selectRelevantChunks('beta', [doc('/docs/notes.md', text)]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].startLine).toBe(3);
    expect(chunks[0].text).toBe('Beta second paragraph line 3\ncontinues on line 4.');

    const headingChunks = selectRelevantChunks('gamma', [doc('/docs/notes.md', text)]);
    expect(headingChunks).toHaveLength(1);
    expect(headingChunks[0].startLine).toBe(6);
    expect(headingChunks[0].text).toBe('# Gamma heading\nGamma body here.');
  });

  test('starts a new chunk on markdown headings even without a blank line', () => {
    const text = ['Prior section text', '# Heading', 'After heading text'].join('\n');

    const before = selectRelevantChunks('prior', [doc('/docs/a.md', text)]);
    expect(before).toHaveLength(1);
    expect(before[0].startLine).toBe(1);
    expect(before[0].text).toBe('Prior section text');

    const after = selectRelevantChunks('heading', [doc('/docs/a.md', text)]);
    expect(after).toHaveLength(1);
    expect(after[0].startLine).toBe(2);
    expect(after[0].text).toBe('# Heading\nAfter heading text');
  });

  test('splits oversized lines and paragraphs into chunks of at most 800 chars', () => {
    const longLine = 'longword '.repeat(200);
    const chunks = selectRelevantChunks('longword', [doc('/docs/long.md', longLine)]);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(800);
      expect(chunk.startLine).toBe(1);
    }

    const multiLine = Array.from(
      { length: 40 },
      (_, index) => `longword line ${index} ${'filler '.repeat(5)}`
    ).join('\n');
    const paragraphChunks = selectRelevantChunks('longword', [doc('/docs/lines.md', multiLine)]);
    expect(paragraphChunks.length).toBeGreaterThan(1);
    for (const chunk of paragraphChunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(800);
    }
    expect(paragraphChunks[0].startLine).toBe(1);
    expect(paragraphChunks[1].startLine).toBeGreaterThan(1);
  });

  test('accepts {path, content} documents and skips malformed entries', () => {
    const documents = [
      null,
      42,
      'not a document',
      {},
      { path: '/docs/empty.md' },
      { path: '/docs/blank.md', text: '   ' },
      { path: '/docs/z.md', content: 'topic content from alias' },
      { text: 'topic without a path' },
    ];

    const chunks = selectRelevantChunks('topic', documents);

    expect(chunks.map((chunk) => chunk.path)).toEqual(['', '/docs/z.md']);
    const contentChunk = chunks.find((chunk) => chunk.path === '/docs/z.md');
    expect(contentChunk.text).toBe('topic content from alias');
  });

  test('handles null, non-array and malformed options without throwing', () => {
    const documents = [doc('/docs/a.md', 'topic text')];

    expect(selectRelevantChunks('topic', null)).toEqual([]);
    expect(selectRelevantChunks('topic', 'nope')).toEqual([]);
    expect(selectRelevantChunks('topic', documents, null)).toHaveLength(1);
    expect(selectRelevantChunks('topic', documents, { maxChunks: -1 })).toEqual([]);
    expect(selectRelevantChunks('topic', documents, { maxChunks: 'abc' })).toHaveLength(1);
  });

  test('does not mutate its inputs and ignores prototype-pollution keys', () => {
    const documents = [
      doc('/docs/a.md', 'topic one\n\ntopic two'),
      doc('/docs/b.md', 'other text'),
    ];
    const snapshot = JSON.parse(JSON.stringify(documents));

    selectRelevantChunks('topic', documents, { maxChunks: 5 });
    expect(documents).toEqual(snapshot);

    const evil = JSON.parse(
      '{"path":"/docs/evil.md","text":"topic","__proto__":{"polluted":true}}'
    );
    const chunks = selectRelevantChunks('topic', [evil]);
    expect(chunks).toHaveLength(1);
    expect({}.polluted).toBeUndefined();
    expect(Object.prototype.polluted).toBeUndefined();
  });

  test('returns all expected chunk fields', () => {
    const chunks = selectRelevantChunks('topic', [
      doc('/docs/a.md', 'topic text', { title: 'A title' }),
    ]);

    expect(chunks[0]).toEqual({
      path: '/docs/a.md',
      title: 'A title',
      startLine: 1,
      text: 'topic text',
      score: expect.any(Number),
    });
  });
});

describe('formatContextBlocks', () => {
  test('formats blocks with source headers and separators', () => {
    const blocks = [
      { path: '/a.md', startLine: 3, text: 'hello' },
      { path: '/b.md', startLine: 1, text: 'world' },
    ];

    expect(formatContextBlocks(blocks)).toBe(
      '[Source: /a.md (line 3)]\nhello\n\n---\n\n[Source: /b.md (line 1)]\nworld'
    );
  });

  test('returns an empty string for empty or invalid input and skips empty blocks', () => {
    expect(formatContextBlocks([])).toBe('');
    expect(formatContextBlocks(null)).toBe('');
    expect(formatContextBlocks('nope')).toBe('');
    expect(formatContextBlocks([null, { path: '/a.md', startLine: 1, text: '' }])).toBe('');
  });
});

describe('truncateToBudget', () => {
  const blocks = [
    { path: '/a.md', title: 'A', startLine: 2, text: 'alpha beta gamma', score: 2 },
    { path: '/b.md', title: 'B', startLine: 5, text: 'delta epsilon zeta', score: 1 },
  ];

  test('returns all blocks unchanged when they fit the budget', () => {
    const full = formatContextBlocks(blocks);
    const result = truncateToBudget(blocks, full.length + 100);

    expect(result.truncated).toBe(false);
    expect(result.blocks).toEqual(blocks);
    expect(result.blocks).not.toBe(blocks);
    expect(result.text).toBe(full);
    expect(result.totalChars).toBe(full.length);
  });

  test('trims the last block text cleanly to fit the budget', () => {
    const firstFormatted = formatContextBlocks([blocks[0]]);
    const secondHeader = '[Source: /b.md (line 5)]\n';
    const budget = firstFormatted.length + '\n\n---\n\n'.length + secondHeader.length + 5;

    const result = truncateToBudget(blocks, budget);

    expect(result.truncated).toBe(true);
    expect(result.totalChars).toBeLessThanOrEqual(budget);
    expect(result.text.length).toBe(result.totalChars);
    expect(result.blocks).toHaveLength(2);
    expect(result.blocks[0]).toEqual(blocks[0]);
    expect(result.blocks[1].text).toBe('delta');
    expect(result.blocks[1].text.length).toBeLessThan(blocks[1].text.length);
    expect('delta epsilon zeta'.startsWith(result.blocks[1].text)).toBe(true);
  });

  test('drops trailing blocks that do not fit while keeping earlier ones', () => {
    const firstFormatted = formatContextBlocks([blocks[0]]);
    const result = truncateToBudget(blocks, firstFormatted.length + 3);

    expect(result.truncated).toBe(true);
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]).toEqual(blocks[0]);
    expect(result.text).toBe(firstFormatted);
  });

  test('always preserves at least one block even for a tiny budget', () => {
    const result = truncateToBudget(blocks, 5);

    expect(result.truncated).toBe(true);
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]).toEqual(blocks[0]);
    expect(result.text).toContain('alpha beta gamma');
  });

  test('handles empty input and does not mutate blocks', () => {
    expect(truncateToBudget([], 100)).toEqual({
      blocks: [],
      text: '',
      totalChars: 0,
      truncated: false,
    });
    expect(truncateToBudget(null, 100).blocks).toEqual([]);

    const snapshot = JSON.parse(JSON.stringify(blocks));
    truncateToBudget(blocks, 80);
    expect(blocks).toEqual(snapshot);
  });
});

describe('buildContext', () => {
  test('packs ranked blocks with citations and the formatted text', () => {
    const documents = [
      doc('/docs/a.md', 'Concrete mortar mixing ratios\n\nUnrelated filler'),
      doc('/docs/b.md', 'Mortar curing requires water.'),
    ];

    const result = buildContext('mortar curing', documents);

    expect(result.blocks.map((block) => block.path)).toEqual(['/docs/b.md', '/docs/a.md']);
    expect(result.citations).toEqual(['/docs/b.md:1', '/docs/a.md:1']);
    expect(result.text).toContain('[Source: /docs/b.md (line 1)]');
    expect(result.text).toContain('Mortar curing requires water.');
    expect(result.text).toContain('\n\n---\n\n');
    expect(result.totalChars).toBe(result.text.length);
    expect(result.truncated).toBe(false);
  });

  test('returns an empty context when nothing is relevant', () => {
    const result = buildContext('quantum entanglement', [doc('/docs/a.md', 'concrete mortar')]);

    expect(result).toEqual({
      blocks: [],
      text: '',
      totalChars: 0,
      citations: [],
      truncated: false,
    });
  });

  test('returns an empty context for empty queries and empty document lists', () => {
    expect(buildContext('', [doc('/docs/a.md', 'concrete')])).toEqual({
      blocks: [],
      text: '',
      totalChars: 0,
      citations: [],
      truncated: false,
    });
    expect(buildContext('concrete', [])).toEqual({
      blocks: [],
      text: '',
      totalChars: 0,
      citations: [],
      truncated: false,
    });
    expect(buildContext('concrete', null).blocks).toEqual([]);
  });

  test('caps each chunk at maxDocChars and flags truncation', () => {
    const longParagraph = `Mortar paragraph one ${'filler '.repeat(20)}`;
    const secondParagraph = `Mortar paragraph two ${'filler '.repeat(20)}`;
    const documents = [doc('/docs/a.md', `${longParagraph}\n\n${secondParagraph}`)];

    const result = buildContext('mortar', documents, { maxDocChars: 20 });

    expect(result.blocks.length).toBeGreaterThan(0);
    for (const block of result.blocks) {
      expect(block.text.length).toBeLessThanOrEqual(20);
    }
    expect(result.truncated).toBe(true);
    expect(result.citations).toEqual(
      result.blocks.map((block) => `${block.path}:${block.startLine}`)
    );
  });

  test('fits blocks within maxChars and flags truncation', () => {
    const documents = Array.from({ length: 5 }, (_, index) =>
      doc(`/docs/${index}.md`, `Mortar details ${'filler '.repeat(30)}`)
    );

    const result = buildContext('mortar', documents, { maxChars: 150 });

    expect(result.truncated).toBe(true);
    expect(result.totalChars).toBeLessThanOrEqual(150);
    expect(result.text.length).toBeLessThanOrEqual(150);
    expect(result.blocks.length).toBeGreaterThanOrEqual(1);
    expect(result.blocks[0].path).toBe('/docs/0.md');
    expect(result.citations.length).toBe(result.blocks.length);
  });

  test('enforces maxChunks before budgeting', () => {
    const documents = Array.from({ length: 5 }, (_, index) =>
      doc(`/docs/${index}.md`, 'mortar details')
    );

    const result = buildContext('mortar', documents, { maxChunks: 2 });
    expect(result.blocks).toHaveLength(2);
    expect(result.citations).toHaveLength(2);
  });

  test('does not mutate documents or options', () => {
    const documents = [doc('/docs/a.md', 'mortar details')];
    const options = { maxChars: 1000, maxChunks: 4, maxDocChars: 100 };
    const docsSnapshot = JSON.parse(JSON.stringify(documents));
    const optionsSnapshot = JSON.parse(JSON.stringify(options));

    buildContext('mortar', documents, options);

    expect(documents).toEqual(docsSnapshot);
    expect(options).toEqual(optionsSnapshot);
  });
});

describe('context-builder v5 — front matter, headings, code fences and tags', () => {
  test('parses front matter tags/title and preserves original line numbers', () => {
    const fm = parseFrontMatter('---\ntitle: "Roof Report"\ntags: [Roofing, concrete]\n---\n# Body\ntext');
    expect(fm.title).toBe('Roof Report');
    expect(fm.tags).toEqual(['roofing', 'concrete']);
    expect(fm.offsetLines).toBe(4);
    expect(fm.lines[0]).toBe('# Body');

    const inlineBlock = parseFrontMatter('---\ntags:\n  - steel\n  - rebar\n---\nBody');
    expect(inlineBlock.tags).toEqual(['steel', 'rebar']);

    const plain = parseFrontMatter('# No front matter');
    expect(plain.tags).toEqual([]);
    expect(plain.offsetLines).toBe(0);
  });

  test('skips front matter in chunks and makes tags searchable', () => {
    const text = ['---', 'tags: [roofing, waterproofing]', '---', '', '# Notes', '', 'Apply membrane.'].join('\n');
    const tagHit = selectRelevantChunks('roofing', [doc('/docs/a.md', text)]);
    expect(tagHit.length).toBeGreaterThanOrEqual(1);
    expect(tagHit[0].startLine).toBe(5);
    expect(tagHit[0].heading).toBe('Notes');
    expect(tagHit[0].tags).toEqual(['roofing', 'waterproofing']);
    expect(tagHit.every((c) => !c.text.includes('tags: ['))).toBe(true);

    const hashHit = selectRelevantChunks('#waterproofing', [doc('/docs/a.md', text)]);
    expect(hashHit.length).toBeGreaterThanOrEqual(1);
    expect(hashHit[0].tags).toContain('waterproofing');
  });

  test('keeps fenced code blocks together across blank lines and heading-like lines', () => {
    const text = [
      'Intro',
      '',
      '```js',
      '# not a heading',
      '',
      'const value = 1;',
      '```',
      '',
      'After code',
    ].join('\n');
    const codeChunks = selectRelevantChunks('const value', [doc('/docs/code.md', text)]);
    expect(codeChunks).toHaveLength(1);
    expect(codeChunks[0].startLine).toBe(3);
    expect(codeChunks[0].text).toContain('# not a heading');
    expect(codeChunks[0].text).toContain('const value = 1;');
    expect(codeChunks[0].text).toContain('```');
    expect(codeChunks[0].text).not.toContain('After code');

    const afterChunks = selectRelevantChunks('After code', [doc('/docs/code.md', text)]);
    expect(afterChunks[0].startLine).toBe(9);
    expect(afterChunks[0].text).toBe('After code');
  });

  test('attaches heading metadata and includes it in formatted source headers', () => {
    const text = ['# Curing', '', 'Keep concrete moist.', '', '## Strength', '', 'Test at 28 days.'].join('\n');
    const chunks = selectRelevantChunks('strength test', [doc('/docs/a.md', text)]);
    expect(chunks[0].heading).toBe('Strength');
    expect(chunks[0].startLine).toBe(5);
    const formatted = formatContextBlocks([chunks[0]]);
    expect(formatted).toContain('[Source: /docs/a.md (line 5) — Strength]');
  });

  test('extractQueryTerms and extractQueryTags handle facets and malformed input', () => {
    expect(extractQueryTerms('What about #Roofing mortar?')).toEqual(['roofing', 'mortar']);
    expect(extractQueryTags('roofing #Waterproofing #roofing')).toEqual(['waterproofing', 'roofing']);
    expect(extractQueryTags(null)).toEqual([]);
    expect(extractQueryTerms(undefined)).toEqual([]);
  });

  test('heading match adds a bonus over body-only matches', () => {
    const docs = [
      doc('/docs/a.md', '# Waterproofing\nApply membrane to roof deck.'),
      doc('/docs/b.md', 'General notes.\n\nWaterproofing is mentioned in body text.'),
    ];
    const hits = selectRelevantChunks('waterproofing', docs);
    expect(hits[0].path).toBe('/docs/a.md');
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
  });
});

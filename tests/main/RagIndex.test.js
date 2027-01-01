/**
 * @jest-environment node
 *
 * Persistent local RAG index tests: incremental indexing and reuse, pruning,
 * base64 vector round-trips, hybrid/lexical/local queries, front-matter tag
 * filters, extra active documents, Office/PDF extractor hooks, corrupt index
 * recovery and status/clear.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const RagIndex = require('../../src/main/RagIndex');

function makeWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-'));
  const indexPath = path.join(root, '.index', 'rag-index.json');
  return { root, indexPath };
}

afterEach(() => {
  // tests clean up their own dirs
});

describe('RagIndex vectors and index persistence', () => {
  test('round-trips Float32 vectors through base64', () => {
    const original = new Float32Array([0, 0.25, -1.5, 3.25]);
    const encoded = RagIndex.encodeVector(original);
    const decoded = RagIndex.decodeVector(encoded);
    expect(decoded).toBeInstanceOf(Float32Array);
    expect(Array.from(decoded)).toEqual(Array.from(original));
    expect(RagIndex.decodeVector('not-valid')).toBeNull();
    expect(RagIndex.encodeVector('nope')).toBe('');
  });

  test('loads empty on missing or corrupt index files', () => {
    const { root, indexPath } = makeWorkspace();
    try {
      expect(RagIndex.loadIndex(indexPath)).toEqual({ version: 1, folders: {} });
      fs.mkdirSync(path.dirname(indexPath), { recursive: true });
      fs.writeFileSync(indexPath, '{ broken json');
      expect(RagIndex.loadIndex(indexPath)).toEqual({ version: 1, folders: {} });
      fs.writeFileSync(indexPath, JSON.stringify({ version: 99, folders: {} }));
      expect(RagIndex.loadIndex(indexPath)).toEqual({ version: 1, folders: {} });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('RagIndex.indexFolder', () => {
  test('indexes markdown/text files, persists vectors, and reuses unchanged files', async () => {
    const { root, indexPath } = makeWorkspace();
    try {
      const docA = path.join(root, 'alpha.md');
      const docB = path.join(root, 'nested', 'beta.md');
      fs.mkdirSync(path.dirname(docB), { recursive: true });
      fs.writeFileSync(
        docA,
        ['---', 'title: Alpha Notes', 'tags: [concrete, notes]', '---', '', '# Curing', '', 'Concrete curing requires moisture.'].join('\n')
      );
      fs.writeFileSync(docB, '# Rust\n\nAsync Rust tasks use a runtime.');

      const first = await RagIndex.indexFolder({
        dir: root,
        indexPath,
        extractors: { office: async () => '', pdf: async () => '' },
      });
      expect(first.stats.files).toBe(2);
      expect(first.stats.indexedFiles).toBe(2);
      expect(first.stats.reusedFiles).toBe(0);
      expect(first.stats.chunks).toBeGreaterThanOrEqual(2);
      expect(fs.existsSync(indexPath)).toBe(true);

      const stored = RagIndex.loadIndex(indexPath);
      const fileA = stored.folders[root].files[docA];
      expect(fileA.chunks.length).toBeGreaterThan(0);
      expect(fileA.chunks[0].vector).toMatch(/^[A-Za-z0-9+/=]+$/);
      expect(fileA.chunks.some((c) => c.tags && c.tags.includes('concrete'))).toBe(true);

      const second = await RagIndex.indexFolder({ dir: root, indexPath });
      expect(second.stats.indexedFiles).toBe(0);
      expect(second.stats.reusedFiles).toBe(2);
      expect(second.stats.removedFiles).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('re-indexes a changed file and prunes a deleted one', async () => {
    const { root, indexPath } = makeWorkspace();
    try {
      const docA = path.join(root, 'a.md');
      const docB = path.join(root, 'b.md');
      fs.writeFileSync(docA, 'original text about waterproofing');
      fs.writeFileSync(docB, 'temporary file about waterproofing');

      await RagIndex.indexFolder({ dir: root, indexPath });
      fs.writeFileSync(docA, 'updated text about mortar strength and waterproofing details');
      fs.unlinkSync(docB);

      const result = await RagIndex.indexFolder({ dir: root, indexPath });
      expect(result.stats.indexedFiles).toBe(1);
      expect(result.stats.reusedFiles).toBe(0);
      expect(result.stats.removedFiles).toBe(1);
      expect(result.stats.files).toBe(1);
      const stored = RagIndex.loadIndex(indexPath);
      expect(Object.keys(stored.folders[root].files)).toEqual([docA]);
      expect(stored.folders[root].files[docA].chunks[0].text).toContain('mortar strength');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('uses injected Office/PDF extractors and records extraction errors safely', async () => {
    const { root, indexPath } = makeWorkspace();
    try {
      const oldOffice = path.join(root, 'report.docx');
      const badPdf = path.join(root, 'broken.pdf');
      fs.writeFileSync(oldOffice, 'placeholder-office-bytes');
      fs.writeFileSync(badPdf, 'not-a-pdf');
      const calls = [];
      const result = await RagIndex.indexFolder({
        dir: root,
        indexPath,
        extractors: {
          office: async (filePath) => {
            calls.push(['office', filePath]);
            return '# Report\n\nConcrete strength report findings.';
          },
          pdf: async () => {
            calls.push(['pdf']);
            throw new Error('pdf parse failed');
          },
        },
      });
      expect(result.stats.indexedFiles).toBe(2);
      expect(result.stats.errors).toBe(1);
      expect(calls.map((c) => c[0]).sort()).toEqual(['office', 'pdf']);
      const stored = RagIndex.loadIndex(indexPath);
      expect(stored.folders[root].files[oldOffice].chunks.length).toBeGreaterThan(0);
      expect(stored.folders[root].files[badPdf].chunks).toEqual([]);
      expect(stored.folders[root].files[badPdf].error).toContain('pdf parse failed');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('RagIndex.query', () => {
  async function setup() {
    const { root, indexPath } = makeWorkspace();
    fs.writeFileSync(
      path.join(root, 'waterproofing.md'),
      [
        '---',
        'tags: [roofing, concrete]',
        '---',
        '',
        '# Waterproofing',
        '',
        'Apply a bitumen membrane to the roof deck before casting.',
        '',
        '# Mortar',
        '',
        'Cement mortar ratio 1:4 for general pointing.',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(root, 'other.md'),
      '# Scheduling\n\nWeekly schedule for site inspections.'
    );
    fs.writeFileSync(path.join(root, 'data.json'), '{"project":"tower","stage":"foundation"}');
    return { root, indexPath };
  }

  test('returns hybrid hits with line numbers, headings, tags and offsets', async () => {
    const { root, indexPath } = await setup();
    try {
      const result = await RagIndex.query({
        dir: root,
        indexPath,
        query: 'bitumen roof membrane',
        engine: 'hybrid',
        topK: 3,
      });
      expect(result.stats.engine).toBe('hybrid');
      expect(result.chunks.length).toBeGreaterThan(0);
      const top = result.chunks[0];
      expect(top.filePath).toBe(path.join(root, 'waterproofing.md'));
      expect(top.startLine).toBeGreaterThan(1);
      expect(top.heading).toBe('Waterproofing');
      expect(top.tags).toEqual(['roofing', 'concrete']);
      expect(top.offset).toBeGreaterThan(0);
      expect(top.snippet).toContain('bitumen');
      expect(top.score).toBeGreaterThan(0);
      expect(top.embeddingScore).toBeGreaterThanOrEqual(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('supports tag, extension and recency filters', async () => {
    const { root, indexPath } = await setup();
    try {
      const tagged = await RagIndex.query({
        dir: root,
        indexPath,
        query: 'concrete',
        filters: { tags: ['roofing'] },
      });
      expect(tagged.chunks.length).toBeGreaterThan(0);
      expect(tagged.chunks.every((c) => c.tags.includes('roofing'))).toBe(true);

      const onlyJson = await RagIndex.query({
        dir: root,
        indexPath,
        query: 'foundation tower',
        filters: { extensions: ['json'] },
      });
      expect(onlyJson.chunks.length).toBeGreaterThan(0);
      expect(onlyJson.chunks.every((c) => c.path.endsWith('.json'))).toBe(true);

      const future = await RagIndex.query({
        dir: root,
        indexPath,
        query: 'concrete',
        filters: { since: Date.now() + 86400000 },
      });
      expect(future.chunks).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('hybrid, lexical and local engines behave differently and safely', async () => {
    const { root, indexPath } = await setup();
    try {
      const lexical = await RagIndex.query({ dir: root, indexPath, query: 'bitumen', engine: 'lexical' });
      expect(lexical.stats.engine).toBe('lexical');
      expect(lexical.chunks.length).toBeGreaterThan(0);
      expect(lexical.chunks[0].embeddingScore).toBe(0);

      const local = await RagIndex.query({ dir: root, indexPath, query: 'bitumen', engine: 'local-hash' });
      expect(local.stats.engine).toBe('local');
      expect(local.chunks.length).toBeGreaterThan(0);
      expect(local.chunks[0].lexicalScore).toBe(0);

      const fallback = await RagIndex.query({ dir: root, indexPath, query: 'bitumen', engine: 'unknown-engine' });
      expect(fallback.stats.engine).toBe('hybrid');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('extra active documents replace indexed chunks of the same path', async () => {
    const { root, indexPath } = await setup();
    try {
      const activePath = path.join(root, 'waterproofing.md');
      const result = await RagIndex.query({
        dir: root,
        indexPath,
        query: 'unsaved graphene additive',
        extraDocuments: [
          {
            path: activePath,
            title: 'waterproofing.md',
            text: '# Draft\n\nUnsaved graphene additive notes for membrane testing.',
          },
        ],
      });
      expect(result.chunks.length).toBeGreaterThan(0);
      expect(result.chunks.filter((c) => c.path === activePath).every((c) => c.extra)).toBe(true);
      expect(result.chunks.some((c) => c.text.includes('graphene additive'))).toBe(true);
      expect(result.chunks.some((c) => c.text.includes('bitumen membrane'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('returns empty results for empty query or missing index, and persists across reloads', async () => {
    const { root, indexPath } = await setup();
    try {
      expect((await RagIndex.query({ dir: root, indexPath, query: '   ' })).chunks).toEqual([]);
      await RagIndex.query({ dir: root, indexPath, query: 'bitumen' });
      const status = RagIndex.getStatus({ dir: root, indexPath });
      expect(status.files).toBe(3);
      expect(status.chunks).toBeGreaterThan(0);
      const cleared = RagIndex.clear({ dir: root, indexPath });
      expect(cleared).toBe(true);
      expect(RagIndex.getStatus({ dir: root, indexPath }).files).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('RagIndex — neural embedder hook and exclusions', () => {
  test('indexes and queries with an injected embedder backend', async () => {
    const { root, indexPath } = makeWorkspace();
    try {
      fs.writeFileSync(path.join(root, 'a.md'), '# Roof\n\nApply membrane to roof deck.');
      const embedder = jest.fn(async (texts) =>
        texts.map((text) => [text.includes('membrane') || text.includes('waterproof') ? 1 : 0, 0.5])
      );
      const first = await RagIndex.query({
        dir: root,
        indexPath,
        query: 'waterproof roof',
        engine: 'hybrid',
        embedder,
        embeddingBackend: 'local-gguf',
      });
      expect(first.stats.embeddingBackend).toBe('local-gguf');
      expect(first.chunks.length).toBeGreaterThan(0);
      expect(embedder).toHaveBeenCalled();
      const stored = RagIndex.loadIndex(indexPath);
      expect(stored.folders[root].files[path.join(root, 'a.md')].embeddingBackend).toBe(
        'local-gguf'
      );

      const second = await RagIndex.query({
        dir: root,
        indexPath,
        query: 'roof membrane',
        engine: 'hybrid',
        embedder,
        embeddingBackend: 'local-gguf',
      });
      expect(second.stats.reusedFiles).toBe(1);
      expect(second.stats.indexedFiles).toBe(0);
      expect(second.stats.embeddingBackend).toBe('local-gguf');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('falls back to local-hash when the embedder fails at query time', async () => {
    const { root, indexPath } = makeWorkspace();
    try {
      fs.writeFileSync(path.join(root, 'a.md'), 'Concrete curing requires moisture.');
      const embedder = jest
        .fn()
        .mockResolvedValueOnce([[1, 0, 0]])
        .mockRejectedValue(new Error('local model unavailable'));
      const result = await RagIndex.query({
        dir: root,
        indexPath,
        query: 'concrete curing moisture',
        engine: 'hybrid',
        embedder,
        embeddingBackend: 'local-gguf',
      });
      expect(result.stats.embeddingBackend).toBe('local-hash');
      expect(result.stats.embeddingWarning).toContain('local model unavailable');
      expect(result.chunks.length).toBeGreaterThan(0);
      const stored = RagIndex.loadIndex(indexPath);
      expect(stored.folders[root].files[path.join(root, 'a.md')].embeddingBackend).toBe(
        'local-hash'
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('excludes configured folders/file patterns from indexing', async () => {
    const { root, indexPath } = makeWorkspace();
    try {
      fs.mkdirSync(path.join(root, 'private'), { recursive: true });
      fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(root, 'private', 'secret.md'), 'confidential mortar budget');
      fs.writeFileSync(path.join(root, 'docs', 'public.md'), 'public mortar notes');
      fs.writeFileSync(path.join(root, 'draft-notes.md'), 'draft mortar notes');
      const result = await RagIndex.query({
        dir: root,
        indexPath,
        query: 'mortar',
        excludedPatterns: ['private/**', 'draft-*.md'],
      });
      expect(result.chunks.length).toBeGreaterThan(0);
      expect(result.chunks.every((c) => !c.path.includes('private'))).toBe(true);
      expect(result.chunks.every((c) => !c.path.endsWith('draft-notes.md'))).toBe(true);
      expect(result.chunks.some((c) => c.path.endsWith('public.md'))).toBe(true);
      expect(result.stats.excludedFiles).toBe(2);
      expect(RagIndex.compileExclusions(['# comment', 'private/*', 'draft-?.md'])).toHaveLength(2);
      expect(RagIndex.isExcludedPath('/x/private/a.md', '/x', RagIndex.compileExclusions(['private/**']))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

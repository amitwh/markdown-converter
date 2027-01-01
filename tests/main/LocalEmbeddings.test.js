/**
 * @jest-environment node
 *
 * LocalEmbeddings tests — tokenisation, deterministic hashing embeddings,
 * cosine similarity, local rank(), hybrid lexical+embedding rank(), and the
 * SemanticEngine integration (getEngine('local') / 'local-hash:<dims>').
 */
const LocalEmbeddings = require('../../src/main/LocalEmbeddings');
const WorkspaceSearch = require('../../src/main/WorkspaceSearch');
const SemanticEngine = require('../../src/main/SemanticEngine');

const {
  DEFAULT_DIMENSIONS,
  MAX_DIMENSIONS,
  MIN_DIMENSIONS,
  STOPWORDS,
  tokenizeForEmbedding,
  hashEmbedText,
  embedTexts,
  cosineSimilarity,
  createLocalEmbeddingEngine,
  hybridRank,
  createHybridEmbeddingEngine,
} = LocalEmbeddings;

function norm(vec) {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  return Math.sqrt(sum);
}

describe('tokenizeForEmbedding', () => {
  test('lowercases and keeps Unicode words and numbers', () => {
    expect(tokenizeForEmbedding('Café NAÏVE 日本語 2027')).toEqual([
      'café',
      'naïve',
      '日本語',
      '2027',
    ]);
  });

  test('splits on punctuation and keeps underscores inside tokens', () => {
    expect(tokenizeForEmbedding('hello, world! foo-bar_baz')).toEqual([
      'hello',
      'world',
      'foo',
      'bar_baz',
    ]);
  });

  test('drops single-character tokens by default', () => {
    expect(tokenizeForEmbedding('a I go x1')).toEqual(['go', 'x1']);
    expect(tokenizeForEmbedding('a I go x1', { removeStopwords: false })).toEqual(['go', 'x1']);
  });

  test('filters English stopwords by default and keeps them when disabled', () => {
    expect(tokenizeForEmbedding('the quick brown fox and the lazy dog')).toEqual([
      'quick',
      'brown',
      'fox',
      'lazy',
      'dog',
    ]);
    expect(tokenizeForEmbedding('the quick brown fox', { removeStopwords: false })).toEqual([
      'the',
      'quick',
      'brown',
      'fox',
    ]);
    expect(STOPWORDS.has('the')).toBe(true);
  });

  test('preserves number tokens that meet the minimum length', () => {
    expect(tokenizeForEmbedding('release 4 point 19 in 2027')).toEqual([
      'release',
      'point',
      '19',
      '2027',
    ]);
  });

  test('returns an empty array for empty or non-string input', () => {
    expect(tokenizeForEmbedding('')).toEqual([]);
    expect(tokenizeForEmbedding('   ')).toEqual([]);
    expect(tokenizeForEmbedding(null)).toEqual([]);
    expect(tokenizeForEmbedding(undefined)).toEqual([]);
    expect(tokenizeForEmbedding(42)).toEqual([]);
    expect(tokenizeForEmbedding({})).toEqual([]);
  });

  test('caps input length at maxChars', () => {
    const text = 'word '.repeat(10) + 'tailword';
    expect(tokenizeForEmbedding(text, { maxChars: 20 })).toEqual(['word', 'word', 'word', 'word']);
  });
});

describe('hashEmbedText', () => {
  test('is deterministic and returns a unit-norm Float32Array', () => {
    const a = hashEmbedText('rust async programming with tokio');
    const b = hashEmbedText('rust async programming with tokio');
    expect(a).toBeInstanceOf(Float32Array);
    expect(a.length).toBe(DEFAULT_DIMENSIONS);
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(norm(a)).toBeCloseTo(1, 5);
  });

  test('returns a zero vector for empty and stopword-only text', () => {
    for (const text of ['', '   ', null, 'the and of the', 'a an is']) {
      const vec = hashEmbedText(text);
      expect(vec.length).toBe(DEFAULT_DIMENSIONS);
      expect(norm(vec)).toBe(0);
    }
  });

  test('respects dimension overrides and clamps out-of-range values', () => {
    expect(hashEmbedText('rust async', { dimensions: 256 }).length).toBe(256);
    expect(hashEmbedText('rust async', { dimensions: 10 }).length).toBe(MIN_DIMENSIONS);
    expect(hashEmbedText('rust async', { dimensions: 99999 }).length).toBe(MAX_DIMENSIONS);
    expect(hashEmbedText('rust async', { dimensions: 'nope' }).length).toBe(DEFAULT_DIMENSIONS);
  });

  test('similarity orders exact > related > partial > unrelated', () => {
    const query = hashEmbedText('rust async tokio');
    const exact = hashEmbedText('rust async tokio');
    const related = hashEmbedText('rust async runtime tokio');
    const partial = hashEmbedText('rust guide');
    const unrelated = hashEmbedText('banana bread recipe');

    const sExact = cosineSimilarity(query, exact);
    const sRelated = cosineSimilarity(query, related);
    const sPartial = cosineSimilarity(query, partial);
    const sUnrelated = cosineSimilarity(query, unrelated);

    expect(sExact).toBeCloseTo(1, 5);
    expect(sRelated).toBeGreaterThan(sPartial);
    expect(sPartial).toBeGreaterThan(sUnrelated);
    expect(sUnrelated).toBeLessThanOrEqual(0);
  });

  test('bigrams distinguish token order while unigrams do not', () => {
    const bigramSim = cosineSimilarity(hashEmbedText('rust async'), hashEmbedText('async rust'));
    const unigramSim = cosineSimilarity(
      hashEmbedText('rust async', { ngramRange: [1, 1] }),
      hashEmbedText('async rust', { ngramRange: [1, 1] })
    );
    const bigramOnlySim = cosineSimilarity(
      hashEmbedText('rust async', { ngramRange: [2, 2] }),
      hashEmbedText('async rust', { ngramRange: [2, 2] })
    );
    expect(unigramSim).toBeCloseTo(1, 5);
    expect(bigramSim).toBeLessThan(1);
    expect(bigramOnlySim).toBe(0);
  });

  test('signed hashing produces mixed signs; unsigned hashing is non-negative', () => {
    const text = 'rust async tokio runtime compiler cargo borrow checker lifetime ownership';
    const signed = hashEmbedText(text);
    const unsigned = hashEmbedText(text, { useSignedHashing: false });

    expect(Array.from(signed).some((v) => v < 0)).toBe(true);
    expect(Array.from(unsigned).every((v) => v >= 0)).toBe(true);
    expect(Array.from(signed)).not.toEqual(Array.from(unsigned));
    expect(norm(signed)).toBeCloseTo(1, 5);
    expect(norm(unsigned)).toBeCloseTo(1, 5);
  });

  test('sublinear term weighting dampens repeated-token dominance', () => {
    const once = hashEmbedText('rust async');
    const repeated = hashEmbedText('rust rust rust rust async');
    // Repeated term has weight 1 + ln(4) ≈ 2.386 vs 1, so 'rust' grows but the
    // similarity to the single-occurrence text stays well above zero.
    const sim = cosineSimilarity(once, repeated);
    expect(sim).toBeGreaterThan(0);
    expect(sim).toBeLessThan(1);
  });

  test('guards long inputs by capping processed characters', () => {
    // Beyond MAX_INPUT_CHARS the tail token must not influence the vector.
    const head = 'rust async ';
    const text = head + 'filler '.repeat(5000) + 'uniquetail';
    const capped = hashEmbedText(text);
    const truncated = hashEmbedText(text.slice(0, LocalEmbeddings.MAX_INPUT_CHARS));
    expect(Array.from(capped)).toEqual(Array.from(truncated));
  });
});

describe('embedTexts', () => {
  test('embeds each text with the shared options', () => {
    const vectors = embedTexts(['rust async', '', 'the and'], { dimensions: 128 });
    expect(vectors).toHaveLength(3);
    for (const vec of vectors) {
      expect(vec).toBeInstanceOf(Float32Array);
      expect(vec.length).toBe(128);
    }
    expect(norm(vectors[0])).toBeCloseTo(1, 5);
    expect(norm(vectors[1])).toBe(0);
    expect(norm(vectors[2])).toBe(0);
  });

  test('returns an empty array for non-array input', () => {
    expect(embedTexts(null)).toEqual([]);
    expect(embedTexts('rust')).toEqual([]);
  });
});

describe('cosineSimilarity', () => {
  test('handles identical, orthogonal and opposite vectors', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 6);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 6);
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1, 6);
  });

  test('returns 0 for zero vectors, mismatched lengths and invalid input', () => {
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity(null, [1, 0])).toBe(0);
    expect(cosineSimilarity([1, 0], undefined)).toBe(0);
  });
});

describe('createLocalEmbeddingEngine', () => {
  test('exposes the documented shape and embedding helpers', () => {
    const engine = createLocalEmbeddingEngine();
    expect(engine.name).toBe('local-hash');
    expect(engine.isNeural).toBe(false);
    expect(engine.isLocalEmbedding).toBe(true);
    expect(engine.dimensions).toBe(DEFAULT_DIMENSIONS);
    expect(typeof engine.embed).toBe('function');
    expect(typeof engine.embedMany).toBe('function');
    expect(typeof engine.rank).toBe('function');

    const vec = engine.embed('rust async');
    expect(vec).toBeInstanceOf(Float32Array);
    expect(vec.length).toBe(DEFAULT_DIMENSIONS);
    expect(Array.from(engine.embedMany(['rust async', 'banana bread'])[0])).toEqual(
      Array.from(vec)
    );
  });

  test('supports dimension overrides on the engine', () => {
    const engine = createLocalEmbeddingEngine({ dimensions: 256 });
    expect(engine.dimensions).toBe(256);
    expect(engine.embed('rust async').length).toBe(256);
  });

  test('rank returns WorkspaceSearch-shaped, score-ordered hits', async () => {
    const engine = createLocalEmbeddingEngine();
    const chunks = [
      { path: 'unrelated.md', content: 'banana bread baking recipe', mtimeMs: 1 },
      { path: 'related.md', content: 'rust async runtime with tokio', mtimeMs: 2, offset: 10 },
      { path: 'exact.md', content: 'rust async tokio', mtimeMs: 3 },
    ];
    const hits = await engine.rank('rust async tokio', chunks);
    expect(hits.map((h) => h.filePath)).toEqual(['exact.md', 'related.md']);
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
    expect(hits[0].score).toBeGreaterThan(0);

    const first = hits.find((h) => h.filePath === 'related.md');
    expect(first).toMatchObject({ mtimeMs: 2, offset: 10 });
    expect(typeof first.snippet).toBe('string');
    expect(first.snippet).toContain('rust');
    expect(first.matchedTerms).toEqual(['rust', 'async', 'tokio']);
  });

  test('snippet centers around the first query token found in content', async () => {
    const engine = createLocalEmbeddingEngine();
    const content = 'lorem ipsum dolor '.repeat(10) + 'alpha beta finish here';
    const hits = await engine.rank('alpha beta', [{ path: 'a.md', content }]);
    expect(hits).toHaveLength(1);
    expect(hits[0].snippet).toContain('alpha');
    // Match is far from the start, so the snippet is prefixed with an ellipsis.
    expect(hits[0].snippet.startsWith('…')).toBe(true);
  });

  test('filters out chunks with non-positive similarity and stopword-only content', async () => {
    const engine = createLocalEmbeddingEngine();
    const hits = await engine.rank('rust', [
      { path: 'empty.md', content: 'the and of the' },
      { path: 'unrelated.md', content: 'cats dogs' },
      { path: 'missing.md' },
      null,
    ]);
    expect(hits).toEqual([]);
  });

  test('handles empty question and empty/invalid chunks', async () => {
    const engine = createLocalEmbeddingEngine();
    const chunk = { path: 'a.md', content: 'rust async' };
    expect(await engine.rank('', [chunk])).toEqual([]);
    expect(await engine.rank('   ', [chunk])).toEqual([]);
    expect(await engine.rank(null, [chunk])).toEqual([]);
    expect(await engine.rank('rust', [])).toEqual([]);
    expect(await engine.rank('rust', null)).toEqual([]);
    expect(await engine.rank('the and of', [{ path: 'a.md', content: 'the and of' }])).toEqual([]);
  });

  test('accepts both path and filePath on chunks', async () => {
    const engine = createLocalEmbeddingEngine({ dimensions: 512 });
    const hits = await engine.rank('rust async', [
      { filePath: 'b.md', content: 'rust async' },
      { path: 'a.md', content: 'rust async' },
      { path: '', filePath: 'c.md', content: 'rust async' },
    ]);
    expect(hits.map((h) => h.filePath)).toEqual(['a.md', 'b.md', 'c.md']);
  });

  test('breaks score ties deterministically by filePath then offset', async () => {
    const engine = createLocalEmbeddingEngine({ dimensions: 512 });
    const hits = await engine.rank('rust async', [
      { path: 'z.md', content: 'rust async' },
      { path: 'a.md', content: 'rust async' },
      { path: 'm.md', content: 'rust async' },
    ]);
    expect(hits.map((h) => h.filePath)).toEqual(['a.md', 'm.md', 'z.md']);

    const offsetHits = await engine.rank('rust async', [
      { path: 'same.md', content: 'rust async', offset: 20 },
      { path: 'same.md', content: 'rust async', offset: 5 },
    ]);
    expect(offsetHits.map((h) => h.offset)).toEqual([5, 20]);
  });

  test('truncates chunk content to maxChunkChars for embedding and snippet', async () => {
    const long = 'rust async tokio runtime extra '.repeat(10);
    const shortEngine = createLocalEmbeddingEngine({ dimensions: 2048, maxChunkChars: 50 });
    const fullEngine = createLocalEmbeddingEngine({ dimensions: 2048 });

    const [shortHit] = await shortEngine.rank('rust', [{ path: 'a.md', content: long }]);
    const [manualHit] = await fullEngine.rank('rust', [
      { path: 'a.md', content: long.slice(0, 50) },
    ]);
    expect(shortHit.score).toBeCloseTo(manualHit.score, 6);
    // Truncated content is flagged with a trailing ellipsis in the snippet.
    expect(shortHit.snippet.endsWith('…')).toBe(true);

    // A query token appearing only after the truncation point is ignored.
    const tail = 'filler '.repeat(20) + 'needle';
    expect(await shortEngine.rank('needle', [{ path: 'a.md', content: tail }])).toEqual([]);
  });
});

describe('hybrid ranking', () => {
  test('combines normalized lexical score with embedding cosine similarity', async () => {
    const question = 'rust async tokio';
    const chunks = [
      { path: 'a.md', content: 'rust async tokio runtime', mtimeMs: 0 },
      { path: 'b.md', content: 'rust only here', mtimeMs: 0 },
    ];
    const local = createLocalEmbeddingEngine({ dimensions: 384 });
    const lexical = WorkspaceSearch.search({ query: question, files: chunks, limit: 2 });
    const maxLexical = Math.max(...lexical.map((h) => h.score));
    const hits = await hybridRank(question, chunks, {
      dimensions: 384,
      lexicalWeight: 0.5,
      embeddingWeight: 0.5,
    });

    expect(hits.map((h) => h.filePath)).toEqual(['a.md', 'b.md']);
    for (const hit of hits) {
      const chunk = chunks.find((c) => c.path === hit.filePath);
      const lexHit = lexical.find((h) => h.filePath === hit.filePath);
      const expected =
        0.5 * (lexHit.score / maxLexical) +
        0.5 * cosineSimilarity(local.embed(question), local.embed(chunk.content));
      expect(hit.score).toBeCloseTo(expected, 6);
    }
  });

  test('lexical match can dominate when lexicalWeight is higher', async () => {
    const lexicalSearch = () => [
      { filePath: 'lex.md', score: 10, snippet: 'lex', matchedTerms: ['rust'] },
    ];
    const chunks = [
      { path: 'lex.md', content: 'banana bread unrelated' },
      { path: 'emb.md', content: 'rust async tokio runtime' },
    ];
    const hits = await hybridRank('rust async tokio', chunks, {
      lexicalSearch,
      lexicalWeight: 0.9,
      embeddingWeight: 0.1,
    });
    expect(hits.map((h) => h.filePath)).toEqual(['lex.md', 'emb.md']);
    expect(hits[0].score).toBeCloseTo(0.9, 6);
    expect(hits[1].score).toBeLessThanOrEqual(0.1);
  });

  test('semantic re-ranking distinguishes chunks with equal lexical scores', async () => {
    const lexicalSearch = () => [
      { filePath: 'weak.md', score: 1, snippet: 'weak lex', matchedTerms: ['rust'] },
      { filePath: 'strong.md', score: 1, snippet: 'strong lex', matchedTerms: ['rust'] },
    ];
    const chunks = [
      { path: 'weak.md', content: 'rust unrelated filler prose' },
      { path: 'strong.md', content: 'rust async tokio runtime' },
    ];
    const hits = await hybridRank('rust async tokio', chunks, {
      lexicalSearch,
      lexicalWeight: 0.5,
      embeddingWeight: 0.5,
    });
    expect(hits.map((h) => h.filePath)).toEqual(['strong.md', 'weak.md']);
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
  });

  test('weights select a pure lexical or pure embedding ranking', async () => {
    const chunks = [
      { path: 'a.md', content: 'rust async tokio runtime' },
      { path: 'b.md', content: 'rust only here' },
    ];
    const pureLexical = await hybridRank('rust async tokio', chunks, {
      lexicalWeight: 1,
      embeddingWeight: 0,
    });
    expect(pureLexical[0].score).toBeCloseTo(1, 6);

    const local = createLocalEmbeddingEngine();
    const pureEmbedding = await hybridRank('rust async tokio', chunks, {
      lexicalWeight: 0,
      embeddingWeight: 1,
    });
    expect(pureEmbedding[0].score).toBeCloseTo(
      cosineSimilarity(local.embed('rust async tokio'), local.embed('rust async tokio runtime')),
      6
    );
  });

  test('unions lexical and embedding candidates and prefers lexical snippets', async () => {
    const lexicalSearch = () => [
      { filePath: 'a.md', score: 4, snippet: 'lexical snippet for a', matchedTerms: ['rust'] },
    ];
    const chunks = [
      { path: 'a.md', content: 'rust async' },
      { path: 'b.md', content: 'rust tokio runtime' },
    ];
    const hits = await hybridRank('rust async', chunks, { lexicalSearch });
    expect(hits.map((h) => h.filePath).sort()).toEqual(['a.md', 'b.md']);
    const aHit = hits.find((h) => h.filePath === 'a.md');
    expect(aHit.snippet).toBe('lexical snippet for a');
    expect(aHit.matchedTerms).toEqual(['rust']);
    const bHit = hits.find((h) => h.filePath === 'b.md');
    expect(bHit.snippet).toContain('rust');
  });

  test('returns [] for empty question or chunks', async () => {
    const chunks = [{ path: 'a.md', content: 'rust async' }];
    expect(await hybridRank('', chunks)).toEqual([]);
    expect(await hybridRank('   ', chunks)).toEqual([]);
    expect(await hybridRank('rust', [])).toEqual([]);
    expect(await hybridRank('rust', null)).toEqual([]);
    expect(await hybridRank(null, chunks)).toEqual([]);
  });

  test('createHybridEmbeddingEngine exposes the documented shape', async () => {
    const engine = createHybridEmbeddingEngine({ dimensions: 256 });
    expect(engine.name).toBe('hybrid');
    expect(engine.isNeural).toBe(false);
    expect(engine.isLocalEmbedding).toBe(true);
    expect(engine.dimensions).toBe(256);
    const hits = await engine.rank('rust async tokio', [
      { path: 'a.md', content: 'rust async tokio runtime' },
      { path: 'b.md', content: 'banana bread' },
    ]);
    expect(hits.map((h) => h.filePath)).toEqual(['a.md']);
    expect(hits[0].score).toBeGreaterThan(0);
  });
});

describe('SemanticEngine integration', () => {
  test("getEngine('local') returns the local hashing engine", async () => {
    const engine = await SemanticEngine.getEngine('local');
    expect(engine.name).toBe('local-hash');
    expect(engine.isNeural).toBe(false);
    expect(engine.isLocalEmbedding).toBe(true);
    expect(engine.dimensions).toBe(DEFAULT_DIMENSIONS);
    const hits = await engine.rank('rust async tokio', [
      { path: 'a.md', content: 'rust async tokio runtime', mtimeMs: 1 },
      { path: 'b.md', content: 'banana bread recipe', mtimeMs: 2 },
    ]);
    expect(hits).toHaveLength(1);
    expect(hits[0].filePath).toBe('a.md');
  });

  test("getEngine accepts 'local-hash' and 'hashing' aliases", async () => {
    for (const name of ['local-hash', 'hashing']) {
      const engine = await SemanticEngine.getEngine(name);
      expect(engine.name).toBe('local-hash');
      expect(engine.isLocalEmbedding).toBe(true);
    }
  });

  test("getEngine('local-hash:256') parses the dimensions override", async () => {
    const engine = await SemanticEngine.getEngine('local-hash:256');
    expect(engine.name).toBe('local-hash');
    expect(engine.dimensions).toBe(256);
    expect(engine.embed('rust async').length).toBe(256);
  });

  test('localEngine() helper forwards options and clamps dimensions', () => {
    expect(SemanticEngine.localEngine({ dimensions: 128 }).dimensions).toBe(128);
    expect(SemanticEngine.localEngine({ dimensions: 8 }).dimensions).toBe(MIN_DIMENSIONS);
  });

  test("getEngine('hybrid') returns the hybrid engine", async () => {
    const engine = await SemanticEngine.getEngine('hybrid');
    expect(engine.name).toBe('hybrid');
    expect(engine.isNeural).toBe(false);
    const hits = await engine.rank('rust async', [
      { path: 'a.md', content: 'rust async runtime' },
      { path: 'b.md', content: 'banana bread' },
    ]);
    expect(hits.map((h) => h.filePath)).toEqual(['a.md']);
  });

  test('existing tf-idf / unknown / transformers fallback behavior is unchanged', async () => {
    const tfidf = await SemanticEngine.getEngine('tf-idf');
    expect(tfidf.name).toBe('tf-idf');
    expect(tfidf.isNeural).toBe(false);

    const unknown = await SemanticEngine.getEngine('not-a-real-engine');
    expect(unknown.name).toBe('tf-idf');

    const transformers = await SemanticEngine.getEngine('transformers', { allowRemote: false });
    expect(transformers.name).toBe('tf-idf');
    expect(transformers.isNeural).toBe(false);
  });
});

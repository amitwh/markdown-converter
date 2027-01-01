/**
 * Local embeddings — dependency-free, deterministic feature hashing.
 *
 * Provides a zero-install dense-vector embedding path for DocQA / semantic
 * search when `@xenova/transformers` is unavailable (or undesired): text is
 * tokenised, expanded into word n-grams, hashed into a fixed-width vector
 * with FNV-1a, weighted with sublinear TF, signed to dampen collisions and
 * L2-normalised. No model download, no network, no native deps.
 *
 * This is lexical feature hashing, not a learned semantic model: two texts
 * score high only when they share tokens/n-grams (or collide into the same
 * bucket). It is intentionally the graceful fallback tier below the neural
 * engine and alongside TF-IDF.
 *
 * Pure CommonJS + pure functions (except thin engine wrappers). Deterministic
 * across runs/platforms; safe for long inputs (capped).
 *
 * @module LocalEmbeddings
 */

const { search } = require('./WorkspaceSearch');

const DEFAULT_DIMENSIONS = 384;
const MIN_DIMENSIONS = 64;
const MAX_DIMENSIONS = 4096;
const MAX_INPUT_CHARS = 20000;
const DEFAULT_NGRAM_RANGE = [1, 2];
const DEFAULT_MAX_CHUNK_CHARS = 2000;
const SCORE_EPSILON = 1e-6;
const SNIPPET_RADIUS = 60;
const SNIPPET_FALLBACK_CHARS = 160;

/**
 * Small built-in English stopword list (articles, pronouns, prepositions,
 * conjunctions, auxiliaries, question words). Filtering is opt-out via
 * `removeStopwords: false`. Numbers are never stopwords.
 */
const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'being',
  'but',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'doing',
  'for',
  'from',
  'had',
  'has',
  'have',
  'having',
  'he',
  'her',
  'here',
  'hers',
  'him',
  'his',
  'how',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'just',
  'me',
  'my',
  'no',
  'nor',
  'not',
  'of',
  'off',
  'on',
  'once',
  'only',
  'or',
  'other',
  'our',
  'ours',
  'out',
  'over',
  'own',
  'same',
  'she',
  'should',
  'so',
  'some',
  'such',
  'than',
  'that',
  'the',
  'their',
  'theirs',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'to',
  'too',
  'under',
  'until',
  'up',
  'very',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'whom',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
  'yours',
]);

/** Clamp/validate dimensions to the supported range. */
function normalizeDimensions(dimensions) {
  const n = Number(dimensions);
  if (!Number.isFinite(n)) return DEFAULT_DIMENSIONS;
  return Math.max(MIN_DIMENSIONS, Math.min(MAX_DIMENSIONS, Math.floor(n)));
}

/** Validate an n-gram range as [minN, maxN] integers within 1..3. */
function normalizeNgramRange(ngramRange) {
  if (!Array.isArray(ngramRange) || ngramRange.length < 2) return DEFAULT_NGRAM_RANGE.slice();
  const min = Math.floor(Number(ngramRange[0]));
  const max = Math.floor(Number(ngramRange[1]));
  if (!Number.isFinite(min) || !Number.isFinite(max)) return DEFAULT_NGRAM_RANGE.slice();
  const lo = Math.max(1, Math.min(3, min));
  const hi = Math.max(lo, Math.min(3, max));
  return [lo, hi];
}

/**
 * Tokenize text for embedding.
 *
 * Unicode-aware: lowercases first, then extracts runs of letters, numbers
 * and underscore (`\p{L}\p{N}_`). Tokens are kept only when their length is
 * at least `minLength` (default 2), and English stopwords are dropped unless
 * `removeStopwords: false`. Numbers are preserved as tokens. Input is capped
 * at `maxChars` characters (default 20000) to bound work on huge documents.
 *
 * @param {string} text
 * @param {object} [options]
 * @param {boolean} [options.removeStopwords=true]
 * @param {number} [options.minLength=2]
 * @param {number} [options.maxChars=MAX_INPUT_CHARS]
 * @returns {string[]}
 */
function tokenizeForEmbedding(
  text,
  { removeStopwords = true, minLength = 2, maxChars = MAX_INPUT_CHARS } = {}
) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const cap =
    Number.isFinite(Number(maxChars)) && maxChars > 0 ? Math.floor(maxChars) : MAX_INPUT_CHARS;
  const slice = text.length > cap ? text.slice(0, cap) : text;
  const min = Number.isFinite(Number(minLength)) && minLength > 0 ? Math.floor(minLength) : 0;
  const raw = slice.toLowerCase().match(/[\p{L}\p{N}_]+/gu);
  if (!raw) return [];
  const tokens = [];
  for (const token of raw) {
    if (token.length < min) continue;
    if (removeStopwords && STOPWORDS.has(token)) continue;
    tokens.push(token);
  }
  return tokens;
}

/** FNV-1a 32-bit hash of a string → unsigned 32-bit integer. */
function fnv1a32(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Count n-gram features in a token list, respecting [minN, maxN].
 * Feature keys for n >= 2 are the tokens joined by a space; unigram keys are
 * the bare token (tokens never contain spaces, so namespaces cannot clash).
 */
function countFeatures(tokens, ngramRange) {
  const counts = new Map();
  if (tokens.length === 0) return counts;
  const [minN, maxN] = normalizeNgramRange(ngramRange);
  for (let n = minN; n <= maxN; n++) {
    if (n > tokens.length) break;
    for (let i = 0; i + n <= tokens.length; i++) {
      const feature = n === 1 ? tokens[i] : tokens.slice(i, i + n).join(' ');
      counts.set(feature, (counts.get(feature) || 0) + 1);
    }
  }
  return counts;
}

/**
 * Hash `text` into an L2-normalised Float32Array embedding.
 *
 * Feature hashing with FNV-1a 32-bit: word n-grams (default unigrams +
 * bigrams) are counted, weighted by sublinear TF (1 + log(count)), mapped to
 * a bucket in [0, dimensions) and signed via a second hash so collisions
 * between unrelated features tend to cancel instead of inflating similarity.
 * Returns a zero vector when the text has no usable tokens.
 *
 * @param {string} text
 * @param {object} [options]
 * @param {number} [options.dimensions=384] clamped to 64..4096
 * @param {[number, number]} [options.ngramRange=[1,2]]
 * @param {boolean} [options.useSignedHashing=true]
 * @param {boolean} [options.removeStopwords=true]
 * @returns {Float32Array}
 */
function hashEmbedText(
  text,
  {
    dimensions = DEFAULT_DIMENSIONS,
    ngramRange = DEFAULT_NGRAM_RANGE,
    useSignedHashing = true,
    removeStopwords = true,
  } = {}
) {
  const dims = normalizeDimensions(dimensions);
  const vec = new Float32Array(dims);
  const tokens = tokenizeForEmbedding(text, { removeStopwords });
  if (tokens.length === 0) return vec;

  const counts = countFeatures(tokens, ngramRange);
  for (const [feature, count] of counts) {
    const bucket = fnv1a32(feature) % dims;
    const sign = useSignedHashing ? (fnv1a32(`${feature}\u0000sign`) & 1 ? -1 : 1) : 1;
    const weight = 1 + Math.log(count);
    vec[bucket] += sign * weight;
  }

  let norm = 0;
  for (let i = 0; i < dims; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < dims; i++) vec[i] /= norm;
  }
  return vec;
}

/**
 * Embed multiple texts with the same options.
 *
 * @param {string[]} texts
 * @param {object} [options] same options as hashEmbedText
 * @returns {Float32Array[]}
 */
function embedTexts(texts, options = {}) {
  if (!Array.isArray(texts)) return [];
  return texts.map((text) => hashEmbedText(text, options));
}

/**
 * Cosine similarity between two vectors, clamped to [-1, 1].
 * Returns 0 for zero vectors, mismatched lengths, or non-array input.
 *
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 * @returns {number}
 */
function cosineSimilarity(a, b) {
  if (!a || !b || typeof a.length !== 'number' || typeof b.length !== 'number') return 0;
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  const sim = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  if (sim > 1) return 1;
  if (sim < -1) return -1;
  return sim;
}

/**
 * Build a one-line snippet: around the first query token found in the
 * content, or the first 160 chars with an ellipsis when no token matches.
 */
function buildSnippet(content, queryTokens, wasTruncated = false) {
  if (!content) return '';
  const lower = content.toLowerCase();
  for (const token of queryTokens) {
    const idx = lower.indexOf(token);
    if (idx >= 0) {
      const start = Math.max(0, idx - SNIPPET_RADIUS);
      const end = Math.min(content.length, idx + token.length + SNIPPET_RADIUS);
      let snippet = content.slice(start, end).replace(/\s+/g, ' ').trim();
      if (start > 0) snippet = '…' + snippet;
      if (end < content.length || wasTruncated) snippet += '…';
      return snippet;
    }
  }
  const head = content.slice(0, SNIPPET_FALLBACK_CHARS).replace(/\s+/g, ' ').trim();
  return `${head}…`;
}

/** Chunk content/path accessors tolerant to both `path` and `filePath`. */
function chunkPath(chunk) {
  if (!chunk) return '';
  return chunk.path || chunk.filePath || '';
}

function chunkContent(chunk) {
  return chunk && typeof chunk.content === 'string' ? chunk.content : '';
}

function clampMaxChunkChars(maxChunkChars) {
  const n = Number(maxChunkChars);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_CHUNK_CHARS;
}

/**
 * Query tokens that actually occur in `content` (in question order).
 */
function matchedQueryTokens(tokens, content) {
  if (!content || tokens.length === 0) return [];
  const lower = content.toLowerCase();
  return tokens.filter((token) => lower.indexOf(token) >= 0);
}

/**
 * Create a local hashing embedding engine with the SemanticEngine-compatible
 * interface plus `embed` / `embedMany` helpers.
 *
 * `rank(question, chunks)` returns WorkspaceSearch-shaped hits:
 * `{ filePath, snippet, score, mtimeMs, offset, matchedTerms? }`, sorted by
 * score descending, then filePath ascending, then offset ascending. Chunks
 * with non-positive cosine similarity are filtered out. Each chunk's content
 * is truncated to `maxChunkChars` before embedding; snippets note truncation.
 *
 * @param {object} [options]
 * @param {number} [options.dimensions=384]
 * @param {[number, number]} [options.ngramRange=[1,2]]
 * @param {number} [options.maxChunkChars=2000]
 * @param {boolean} [options.removeStopwords=true]
 * @returns {object} engine
 */
function createLocalEmbeddingEngine({
  dimensions = DEFAULT_DIMENSIONS,
  ngramRange = DEFAULT_NGRAM_RANGE,
  maxChunkChars = DEFAULT_MAX_CHUNK_CHARS,
  removeStopwords = true,
} = {}) {
  const dims = normalizeDimensions(dimensions);
  const range = normalizeNgramRange(ngramRange);
  const maxChunk = clampMaxChunkChars(maxChunkChars);
  const embedOptions = { dimensions: dims, ngramRange: range, removeStopwords };

  function embed(text) {
    return hashEmbedText(text, embedOptions);
  }

  function embedMany(texts) {
    return embedTexts(texts, embedOptions);
  }

  async function rank(question, chunks) {
    if (!Array.isArray(chunks) || chunks.length === 0) return [];
    if (typeof question !== 'string' || question.trim().length === 0) return [];

    const queryVec = embed(question);
    const queryTokens = tokenizeForEmbedding(question, { removeStopwords });
    const hits = [];

    for (const chunk of chunks) {
      if (!chunk || typeof chunk !== 'object') continue;
      const content = chunkContent(chunk);
      if (!content) continue;
      const wasTruncated = content.length > maxChunk;
      const sliced = wasTruncated ? content.slice(0, maxChunk) : content;
      const score = cosineSimilarity(queryVec, embed(sliced));
      if (!(score > SCORE_EPSILON)) continue;

      const hit = {
        filePath: chunkPath(chunk),
        snippet: buildSnippet(sliced, queryTokens, wasTruncated),
        score,
        mtimeMs: chunk.mtimeMs ?? 0,
        offset: chunk.offset ?? 0,
      };
      const matchedTerms = matchedQueryTokens(queryTokens, sliced);
      if (matchedTerms.length > 0) hit.matchedTerms = matchedTerms;
      hits.push(hit);
    }

    hits.sort(
      (a, b) =>
        b.score - a.score ||
        (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0) ||
        a.offset - b.offset
    );
    return hits;
  }

  return {
    name: 'local-hash',
    isNeural: false,
    isLocalEmbedding: true,
    dimensions: dims,
    embed,
    embedMany,
    rank,
  };
}

/**
 * Hybrid ranking: combine normalised lexical scores from WorkspaceSearch
 * (or an injected `lexicalSearch`) with local embedding cosine similarity.
 *
 * Lexical scores are divided by the best lexical score in the batch (0..1);
 * embedding scores are cosine similarity clipped to 0..1. Candidates are the
 * union of lexical hits and positive-similarity embedding hits. Final score =
 * lexicalWeight * normLexical + embeddingWeight * cosine. Hits with a final
 * score at or below epsilon are dropped; results sort by score desc, then
 * filePath asc, then offset asc. Snippets prefer the lexical snippet (which
 * highlights the exact matched term), falling back to the embedding snippet.
 *
 * @param {string} question
 * @param {Array<{path?:string, filePath?:string, content:string, mtimeMs?:number, offset?:number}>} chunks
 * @param {object} [options]
 * @param {Function} [options.lexicalSearch] defaults to WorkspaceSearch.search
 * @param {number} [options.dimensions=384]
 * @param {[number, number]} [options.ngramRange=[1,2]]
 * @param {number} [options.maxChunkChars=2000]
 * @param {boolean} [options.removeStopwords=true]
 * @param {number} [options.lexicalWeight=0.5]
 * @param {number} [options.embeddingWeight=0.5]
 * @returns {Promise<Array>} WorkspaceSearch-shaped hits
 */
async function hybridRank(
  question,
  chunks,
  {
    lexicalSearch = search,
    dimensions = DEFAULT_DIMENSIONS,
    ngramRange = DEFAULT_NGRAM_RANGE,
    maxChunkChars = DEFAULT_MAX_CHUNK_CHARS,
    removeStopwords = true,
    lexicalWeight = 0.5,
    embeddingWeight = 0.5,
  } = {}
) {
  if (!Array.isArray(chunks) || chunks.length === 0) return [];
  if (typeof question !== 'string' || question.trim().length === 0) return [];

  const local = createLocalEmbeddingEngine({
    dimensions,
    ngramRange,
    maxChunkChars,
    removeStopwords,
  });
  const queryTokens = tokenizeForEmbedding(question, { removeStopwords });

  const localHits = await local.rank(question, chunks);
  const embeddingByPath = new Map();
  const localHitByPath = new Map();
  for (const hit of localHits) {
    const prev = embeddingByPath.get(hit.filePath) ?? 0;
    if (hit.score > prev) embeddingByPath.set(hit.filePath, hit.score);
    if (!localHitByPath.has(hit.filePath)) localHitByPath.set(hit.filePath, hit);
  }

  let lexicalHits = [];
  if (typeof lexicalSearch === 'function') {
    const files = chunks.map((chunk) => ({
      ...chunk,
      path: chunkPath(chunk),
    }));
    const raw = lexicalSearch({ query: question, files, limit: chunks.length });
    if (Array.isArray(raw)) lexicalHits = raw;
  }
  const lexicalByPath = new Map();
  let maxLexical = 0;
  for (const hit of lexicalHits) {
    const prev = lexicalByPath.get(hit.filePath);
    if (!prev || hit.score > prev.score) lexicalByPath.set(hit.filePath, hit);
    if (hit.score > maxLexical) maxLexical = hit.score;
  }

  const lw = Number.isFinite(Number(lexicalWeight)) ? Number(lexicalWeight) : 0.5;
  const ew = Number.isFinite(Number(embeddingWeight)) ? Number(embeddingWeight) : 0.5;
  const maxChunk = clampMaxChunkChars(maxChunkChars);
  const hits = [];

  for (const chunk of chunks) {
    if (!chunk || typeof chunk !== 'object') continue;
    const content = chunkContent(chunk);
    if (!content) continue;
    const filePath = chunkPath(chunk);
    const lexicalHit = lexicalByPath.get(filePath) || null;
    const rawEmbedding = embeddingByPath.get(filePath) ?? 0;
    if (!lexicalHit && rawEmbedding <= 0) continue;

    const normLexical = lexicalHit && maxLexical > 0 ? lexicalHit.score / maxLexical : 0;
    const normEmbedding = Math.max(0, Math.min(1, rawEmbedding));
    const score = lw * normLexical + ew * normEmbedding;
    if (!(score > SCORE_EPSILON)) continue;

    const wasTruncated = content.length > maxChunk;
    const sliced = wasTruncated ? content.slice(0, maxChunk) : content;
    const localHit = localHitByPath.get(filePath);
    const snippet =
      lexicalHit && typeof lexicalHit.snippet === 'string' && lexicalHit.snippet.length > 0
        ? lexicalHit.snippet
        : localHit && typeof localHit.snippet === 'string'
          ? localHit.snippet
          : buildSnippet(sliced, queryTokens, wasTruncated);

    const hit = {
      filePath,
      snippet,
      score,
      mtimeMs: chunk.mtimeMs ?? 0,
      offset: chunk.offset ?? 0,
    };
    const matchedTerms =
      lexicalHit && Array.isArray(lexicalHit.matchedTerms)
        ? lexicalHit.matchedTerms
        : matchedQueryTokens(queryTokens, sliced);
    if (matchedTerms.length > 0) hit.matchedTerms = matchedTerms;
    hits.push(hit);
  }

  hits.sort(
    (a, b) =>
      b.score - a.score ||
      (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0) ||
      a.offset - b.offset
  );
  return hits;
}

/**
 * Create a hybrid engine (lexical WorkspaceSearch + local embeddings).
 *
 * @param {object} [options] see hybridRank
 * @returns {object} engine
 */
function createHybridEmbeddingEngine(options = {}) {
  const dimensions = normalizeDimensions(options.dimensions ?? DEFAULT_DIMENSIONS);
  return {
    name: 'hybrid',
    isNeural: false,
    isLocalEmbedding: true,
    dimensions,
    rank(question, chunks) {
      return hybridRank(question, chunks, options);
    },
  };
}

module.exports = {
  DEFAULT_DIMENSIONS,
  MIN_DIMENSIONS,
  MAX_DIMENSIONS,
  MAX_INPUT_CHARS,
  DEFAULT_NGRAM_RANGE,
  DEFAULT_MAX_CHUNK_CHARS,
  SCORE_EPSILON,
  STOPWORDS,
  tokenizeForEmbedding,
  hashEmbedText,
  embedTexts,
  cosineSimilarity,
  createLocalEmbeddingEngine,
  hybridRank,
  createHybridEmbeddingEngine,
};

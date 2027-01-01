/**
 * Persistent local RAG index — incremental folder indexing with hybrid
 * lexical + deterministic local-hash embedding retrieval.
 *
 * Index layout on disk (`<userData>/rag-index.json`):
 *   { version: 1, folders: { [dir]: { updatedAt, files: {
 *       [filePath]: { mtimeMs, size, title, chunks: [{ startLine, heading?,
 *                     tags?, text, vector: base64 Float32 }] } } } } }
 *
 * Files are reused while mtime + size are unchanged; deleted files are
 * pruned; vectors are stored compactly as little-endian Float32 base64.
 * No network, no neural model, no external dependency — the embedding tier
 * is the same dependency-free feature hashing used by LocalEmbeddings.
 *
 * @module RagIndex
 */

const fs = require('fs');
const pathUtil = require('path');
const { listWorkspaceFiles } = require('../quick-switcher/workspace-file-lister');
const {
  chunkDocument,
  extractQueryTerms,
  extractQueryTags,
  tokenize,
  scoreChunk,
} = require('../ai-assist/context-builder');
const {
  hashEmbedText,
  cosineSimilarity,
  DEFAULT_DIMENSIONS,
  SCORE_EPSILON,
} = require('./LocalEmbeddings');

const INDEX_VERSION = 1;
const DEFAULT_ENGINE = 'hybrid';
const LEXICAL_WEIGHT = 0.55;
const EMBEDDING_WEIGHT = 0.45;
const MAX_CHUNKS_PER_FILE = 300;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_OFFICE_BYTES = 25 * 1024 * 1024;
const MAX_PDF_BYTES = 50 * 1024 * 1024;
const MAX_EXTRA_DOCS = 5;
const MAX_EXTRA_DOC_CHARS = 250000;
const MAX_QUERY_CHARS = 4000;
const DEFAULT_TOP_K = 8;
const MAX_TOP_K = 50;
const DEFAULT_MAX_FILES = 1500;

const TEXT_EXTENSIONS = [
  '.md',
  '.markdown',
  '.mdx',
  '.txt',
  '.rst',
  '.org',
  '.adoc',
  '.html',
  '.htm',
  '.csv',
  '.json',
  '.yml',
  '.yaml',
  '.xml',
];
const OFFICE_EXTENSIONS = ['.docx', '.pptx', '.xlsx', '.odt', '.odp', '.ods'];
const PDF_EXTENSIONS = ['.pdf'];
const RAG_EXTENSIONS = [...TEXT_EXTENSIONS, ...OFFICE_EXTENSIONS, ...PDF_EXTENSIONS];

function emptyIndex() {
  return { version: INDEX_VERSION, folders: {} };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Load an index from disk, tolerating missing/corrupt files. */
function loadIndex(indexPath, fsImpl = fs) {
  if (typeof indexPath !== 'string' || !indexPath) return emptyIndex();
  try {
    if (!fsImpl.existsSync(indexPath)) return emptyIndex();
    const raw = JSON.parse(fsImpl.readFileSync(indexPath, 'utf-8'));
    if (!isPlainObject(raw) || raw.version !== INDEX_VERSION || !isPlainObject(raw.folders)) {
      return emptyIndex();
    }
    const folders = {};
    for (const [dir, entry] of Object.entries(raw.folders)) {
      if (!isPlainObject(entry) || !isPlainObject(entry.files)) continue;
      const files = {};
      for (const [filePath, fileEntry] of Object.entries(entry.files)) {
        if (!isPlainObject(fileEntry) || !Array.isArray(fileEntry.chunks)) continue;
        files[filePath] = {
          mtimeMs: Number(fileEntry.mtimeMs) || 0,
          size: Number(fileEntry.size) || 0,
          title: typeof fileEntry.title === 'string' ? fileEntry.title : '',
          error: typeof fileEntry.error === 'string' ? fileEntry.error : '',
          embeddingBackend:
            typeof fileEntry.embeddingBackend === 'string' && fileEntry.embeddingBackend
              ? fileEntry.embeddingBackend
              : 'local-hash',
          chunks: fileEntry.chunks
            .filter(
              (c) =>
                isPlainObject(c) &&
                typeof c.text === 'string' &&
                Number.isFinite(Number(c.startLine)) &&
                typeof c.vector === 'string'
            )
            .map((c) => {
              const chunk = {
                startLine: Math.max(1, Math.floor(Number(c.startLine) || 1)),
                offset: Math.max(0, Math.floor(Number(c.offset) || 0)),
                text: c.text,
                vector: c.vector,
              };
              if (typeof c.heading === 'string' && c.heading) chunk.heading = c.heading;
              if (Array.isArray(c.tags) && c.tags.length) {
                chunk.tags = c.tags.map((t) => String(t).toLowerCase());
              }
              return chunk;
            }),
        };
      }
      folders[dir] = {
        updatedAt: Number(entry.updatedAt) || 0,
        files,
      };
    }
    return { version: INDEX_VERSION, folders };
  } catch {
    return emptyIndex();
  }
}

/** Persist the index atomically (temp file + rename). Returns boolean. */
function saveIndex(indexPath, index, fsImpl = fs) {
  if (typeof indexPath !== 'string' || !indexPath) return false;
  try {
    const dir = pathUtil.dirname(indexPath);
    if (!fsImpl.existsSync(dir)) fsImpl.mkdirSync(dir, { recursive: true });
    const tmp = `${indexPath}.${process.pid}.tmp`;
    fsImpl.writeFileSync(tmp, JSON.stringify(index), 'utf-8');
    fsImpl.renameSync(tmp, indexPath);
    return true;
  } catch {
    return false;
  }
}

/** Encode a Float32 vector as base64 (little-endian bytes). */
function encodeVector(vector) {
  if (!(vector instanceof Float32Array) && !Array.isArray(vector)) return '';
  const values = vector instanceof Float32Array ? vector : new Float32Array(vector);
  if (!values.length) return '';
  const buf = Buffer.alloc(values.length * 4);
  for (let i = 0; i < values.length; i += 1) buf.writeFloatLE(values[i], i * 4);
  return buf.toString('base64');
}

/** Decode a base64 Float32 vector; returns null on malformed input. */
function decodeVector(encoded) {
  if (typeof encoded !== 'string' || !encoded) return null;
  try {
    const buf = Buffer.from(encoded, 'base64');
    if (!buf.length || buf.length % 4 !== 0) return null;
    const vec = new Float32Array(buf.length / 4);
    for (let i = 0; i < vec.length; i += 1) vec[i] = buf.readFloatLE(i * 4);
    return vec;
  } catch {
    return null;
  }
}

function decodeEntities(text) {
  return String(text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function htmlToText(html) {
  return decodeEntities(
    String(html)
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

function extensionOf(filePath) {
  return pathUtil.extname(String(filePath || '')).toLowerCase();
}

async function extractTextForFile(filePath, { fsImpl, extractors, size }) {
  const ext = extensionOf(filePath);
  if (TEXT_EXTENSIONS.includes(ext)) {
    if (size > MAX_FILE_BYTES) return '';
    const raw = fsImpl.readFileSync(filePath, 'utf-8');
    return ext === '.html' || ext === '.htm' ? htmlToText(raw) : raw;
  }
  if (OFFICE_EXTENSIONS.includes(ext)) {
    if (size > MAX_OFFICE_BYTES) return '';
    const fn = extractors && typeof extractors.office === 'function' ? extractors.office : null;
    if (!fn) return '';
    const out = await fn(filePath);
    return typeof out === 'string' ? out : '';
  }
  if (PDF_EXTENSIONS.includes(ext)) {
    if (size > MAX_PDF_BYTES) return '';
    const fn = extractors && typeof extractors.pdf === 'function' ? extractors.pdf : null;
    if (!fn) return '';
    const out = await fn(filePath);
    return typeof out === 'string' ? out : '';
  }
  return '';
}

function isHashedBackend(backend) {
  return !backend || backend === 'local-hash';
}

async function buildFileEntry(filePath, text, title, { embedder = null, embeddingBackend = 'local-hash' } = {}) {
  const chunks = chunkDocument({ path: filePath, title, text }).slice(0, MAX_CHUNKS_PER_FILE);
  const backend = isHashedBackend(embeddingBackend) ? 'local-hash' : embeddingBackend;
  let vectors = null;
  if (backend !== 'local-hash') {
    if (typeof embedder !== 'function') {
      throw new Error(`Embedding backend ${backend} is not available.`);
    }
    vectors = await embedder(chunks.map((chunk) => chunk.text));
    if (!Array.isArray(vectors) || vectors.length !== chunks.length) {
      throw new Error(`Embedding backend ${backend} returned ${Array.isArray(vectors) ? vectors.length : 0} vectors for ${chunks.length} chunks.`);
    }
  }
  const out = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const vector =
      backend === 'local-hash'
        ? hashEmbedText(chunk.text, { dimensions: DEFAULT_DIMENSIONS })
        : vectors[i];
    if (!vector || typeof vector.length !== 'number' || vector.length === 0) continue;
    const entry = {
      startLine: chunk.startLine,
      offset: charOffsetForLine(text, chunk.startLine),
      text: chunk.text,
      vector: encodeVector(vector),
      vectorBackend: backend,
    };
    if (chunk.heading) entry.heading = chunk.heading;
    if (chunk.tags && chunk.tags.length) entry.tags = chunk.tags.slice();
    out.push(entry);
  }
  return { chunks: out, embeddingBackend: backend };
}

/** Compile user glob patterns (one per line/array entry) into matchers. */
function compileExclusions(patterns) {
  if (!patterns) return [];
  const list = Array.isArray(patterns)
    ? patterns
    : String(patterns).split(/\r?\n|,/);
  const matchers = [];
  for (const raw of list) {
    let pattern = String(raw || '').trim();
    if (!pattern || pattern.startsWith('#')) continue;
    pattern = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!pattern) continue;
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    const glob = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
    try {
      matchers.push(new RegExp(`^${glob}$`, 'i'));
    } catch {
      // ignore malformed pattern
    }
  }
  return matchers;
}

function isExcludedPath(filePath, dir, matchers) {
  if (!matchers || !matchers.length) return false;
  const rel = String(filePath || '')
    .slice(String(dir || '').length)
    .replace(/^[\\/]+/, '')
    .replace(/\\/g, '/');
  const base = pathUtil.basename(String(filePath || ''));
  return matchers.some((re) => re.test(rel) || re.test(base));
}

/**
 * Incrementally index (or re-index) a folder.
 *
 * @param {object} params
 * @param {string} params.dir folder root
 * @param {string} params.indexPath on-disk index path (optional — in-memory only)
 * @param {object} [params.fsImpl] injectable fs
 * @param {() => number} [params.now]
 * @param {{office?: Function, pdf?: Function}} [params.extractors]
 * @param {number} [params.maxFiles]
 * @param {object} [params.index] optional preloaded index (mutated copy)
 * @returns {Promise<{entry: object, stats: object, persisted: boolean}>}
 */
async function indexFolder({
  dir,
  indexPath,
  fsImpl = fs,
  now = () => Date.now(),
  extractors = {},
  maxFiles = DEFAULT_MAX_FILES,
  index: preloadedIndex,
  embedder = null,
  embeddingBackend = null,
  excludedPatterns = null,
} = {}) {
  if (typeof dir !== 'string' || !dir) {
    return {
      entry: { updatedAt: 0, files: {} },
      stats: { files: 0, chunks: 0, indexedFiles: 0, reusedFiles: 0, removedFiles: 0, errors: 0 },
      persisted: false,
    };
  }
  const index = preloadedIndex || loadIndex(indexPath, fsImpl);
  const previous = index.folders[dir] || { updatedAt: 0, files: {} };
  const previousFiles = previous.files;
  const files = {};
  let listed = [];
  try {
    listed = listWorkspaceFiles(dir, {
      extensions: RAG_EXTENSIONS,
      maxResults: Math.max(1, Math.floor(maxFiles) || DEFAULT_MAX_FILES),
      io: { fs: fsImpl, pathUtil },
    });
  } catch {
    listed = [];
  }
  const exclusionMatchers = compileExclusions(excludedPatterns);
  let excludedFiles = 0;
  if (exclusionMatchers.length) {
    const before = listed.length;
    listed = listed.filter((item) => !isExcludedPath(item.path, dir, exclusionMatchers));
    excludedFiles = before - listed.length;
  }

  let indexedFiles = 0;
  let reusedFiles = 0;
  let removedFiles = 0;
  let errors = 0;
  let chunkCount = 0;

  for (const item of listed) {
    const filePath = item.path;
    let stat;
    try {
      stat = fsImpl.statSync(filePath);
    } catch {
      continue;
    }
    const existing = previousFiles[filePath];
    const previousBackend =
      existing && typeof existing.embeddingBackend === 'string' && existing.embeddingBackend
        ? existing.embeddingBackend
        : 'local-hash';
    const targetBackend =
      embeddingBackend && typeof embeddingBackend === 'string'
        ? isHashedBackend(embeddingBackend)
          ? 'local-hash'
          : embeddingBackend
        : previousBackend;
    const backendMatches = !embeddingBackend || previousBackend === targetBackend;
    if (
      existing &&
      existing.mtimeMs === stat.mtimeMs &&
      existing.size === stat.size &&
      Array.isArray(existing.chunks) &&
      backendMatches
    ) {
      files[filePath] = existing;
      reusedFiles += 1;
      chunkCount += existing.chunks.length;
      continue;
    }
    const title = item.name || pathUtil.basename(filePath);
    try {
      const text = await extractTextForFile(filePath, { fsImpl, extractors, size: stat.size });
      const built = await buildFileEntry(filePath, text, title, {
        embedder,
        embeddingBackend: targetBackend,
      });
      files[filePath] = {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        title,
        error: '',
        embeddingBackend: built.embeddingBackend,
        chunks: built.chunks,
      };
      chunkCount += built.chunks.length;
      indexedFiles += 1;
    } catch (err) {
      errors += 1;
      files[filePath] = {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        title,
        error: err && err.message ? err.message : 'extract failed',
        embeddingBackend: targetBackend,
        chunks: [],
      };
      indexedFiles += 1;
    }
  }

  for (const oldPath of Object.keys(previousFiles)) {
    if (!Object.prototype.hasOwnProperty.call(files, oldPath)) removedFiles += 1;
  }

  const changed =
    indexedFiles > 0 ||
    removedFiles > 0 ||
    Object.keys(files).length !== Object.keys(previousFiles).length ||
    listed.length !== Object.keys(previousFiles).length;

  const entry = { updatedAt: changed || !previous.updatedAt ? now() : previous.updatedAt, files };
  index.folders[dir] = entry;
  if (changed && indexPath) saveIndex(indexPath, index, fsImpl);

  return {
    entry,
    stats: {
      files: Object.keys(files).length,
      chunks: chunkCount,
      indexedFiles,
      reusedFiles,
      removedFiles,
      excludedFiles,
      errors,
    },
    persisted: Boolean(changed && indexPath),
  };
}

function collapseWhitespace(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function charOffsetForLine(text, startLine) {
  const lines = String(text || '').split(/\r\n|\r|\n/);
  let offset = 0;
  const target = Math.max(1, Math.min(lines.length, Number(startLine) || 1));
  for (let i = 0; i < target - 1; i += 1) offset += lines[i].length + 1;
  return offset;
}

function buildSnippet(text, queryTokens, maxLength = 200) {
  const collapsed = collapseWhitespace(text);
  if (collapsed.length <= maxLength) return collapsed;
  const lower = collapsed.toLowerCase();
  let hit = -1;
  for (const token of queryTokens) {
    const idx = lower.indexOf(token);
    if (idx >= 0 && (hit < 0 || idx < hit)) hit = idx;
  }
  if (hit < 0) return `${collapsed.slice(0, maxLength - 1).trim()}…`;
  const start = Math.max(0, hit - 60);
  const slice = collapsed.slice(start, start + maxLength).trim();
  return `${start > 0 ? '…' : ''}${slice}${start + maxLength < collapsed.length ? '…' : ''}`;
}

function normalizeEngine(name) {
  const key = typeof name === 'string' ? name.trim().toLowerCase() : '';
  if (key === 'lexical' || key === 'tf-idf' || key === 'tfidf') return 'lexical';
  if (key === 'local' || key === 'local-hash' || key === 'hashing' || key === 'semantic') {
    return 'local';
  }
  if (key === 'neural' || key === 'local-gguf' || key === 'gguf') return 'neural';
  return DEFAULT_ENGINE;
}

function matchesFilters(chunk, filter) {
  if (!filter || typeof filter !== 'object') return true;
  const tags = Array.isArray(filter.tags)
    ? filter.tags.map((t) => String(t).replace(/^#/, '').toLowerCase()).filter(Boolean)
    : [];
  if (tags.length) {
    const chunkTags = new Set((chunk.tags || []).map((t) => String(t).toLowerCase()));
    if (!tags.some((t) => chunkTags.has(t))) return false;
  }
  if (Array.isArray(filter.extensions) && filter.extensions.length) {
    const exts = filter.extensions.map((e) =>
      String(e)
        .toLowerCase()
        .replace(/^\./, '')
    );
    const ext = extensionOf(chunk.path || chunk.filePath).replace(/^\./, '');
    if (!exts.includes(ext)) return false;
  }
  if (Number.isFinite(filter.since) && chunk.mtimeMs < filter.since) return false;
  if (Number.isFinite(filter.until) && chunk.mtimeMs > filter.until) return false;
  return true;
}

async function extraDocumentCandidates(
  extraDocuments,
  titleFallback = 'Current Document',
  { embedder = null, embeddingBackend = 'local-hash' } = {}
) {
  if (!Array.isArray(extraDocuments)) return { chunks: [], replacedPaths: new Set() };
  const replacedPaths = new Set();
  const candidates = [];
  const backend = isHashedBackend(embeddingBackend) ? 'local-hash' : embeddingBackend;
  for (const doc of extraDocuments.slice(0, MAX_EXTRA_DOCS)) {
    if (!isPlainObject(doc)) continue;
    const rawText = typeof doc.text === 'string' ? doc.text : '';
    if (!rawText.trim()) continue;
    const text = rawText.length > MAX_EXTRA_DOC_CHARS ? rawText.slice(0, MAX_EXTRA_DOC_CHARS) : rawText;
    const filePath = typeof doc.path === 'string' && doc.path ? doc.path : '';
    const title =
      typeof doc.title === 'string' && doc.title.trim()
        ? doc.title.trim()
        : filePath
          ? pathUtil.basename(filePath)
          : titleFallback;
    if (filePath) replacedPaths.add(filePath);
    const docChunks = chunkDocument({ path: filePath || 'current-document.md', title, text }).slice(
      0,
      MAX_CHUNKS_PER_FILE
    );
    let vectors = null;
    if (backend !== 'local-hash' && typeof embedder === 'function' && docChunks.length) {
      try {
        vectors = await embedder(docChunks.map((chunk) => chunk.text));
      } catch {
        vectors = null;
      }
    }
    for (let i = 0; i < docChunks.length; i += 1) {
      const chunk = docChunks[i];
      let vector = null;
      let vectorBackend = 'local-hash';
      if (backend !== 'local-hash' && vectors && vectors[i] && vectors[i].length) {
        vector = vectors[i];
        vectorBackend = backend;
      } else {
        vector = hashEmbedText(chunk.text, { dimensions: DEFAULT_DIMENSIONS });
      }
      candidates.push({
        filePath: chunk.path,
        title: chunk.title,
        startLine: chunk.startLine,
        offset: charOffsetForLine(text, chunk.startLine),
        text: chunk.text,
        heading: chunk.heading,
        tags: chunk.tags,
        vector,
        vectorBackend,
        mtimeMs: 0,
        extra: true,
      });
    }
  }
  return { chunks: candidates, replacedPaths };
}

function candidatesForStats({ entry, extra, filters }) {
  const candidates = [];
  for (const [filePath, fileEntry] of Object.entries(entry.files || {})) {
    if (extra.replacedPaths.has(filePath)) continue;
    for (const chunk of fileEntry.chunks || []) {
      candidates.push({
        filePath,
        title: fileEntry.title || pathUtil.basename(filePath),
        startLine: chunk.startLine,
        offset: chunk.offset || 0,
        text: chunk.text,
        heading: chunk.heading,
        tags: chunk.tags,
        vector: chunk.vector,
        vectorBackend:
          typeof fileEntry.embeddingBackend === 'string' && fileEntry.embeddingBackend
            ? fileEntry.embeddingBackend
            : 'local-hash',
        mtimeMs: fileEntry.mtimeMs || 0,
        extra: false,
      });
    }
  }
  for (const chunk of extra.chunks) candidates.push(chunk);
  return filters ? candidates.filter((chunk) => matchesFilters(chunk, filters)) : candidates;
}

/**
 * Query the folder index. Incrementally refreshes changed files first, adds
 * any supplied unsaved documents (replacing matching indexed paths), then
 * ranks chunks with the chosen engine.
 *
 * @param {object} params
 * @param {string} params.dir
 * @param {string} params.query
 * @param {string} [params.engine] 'hybrid' (default) | 'lexical' | 'local'
 * @param {number} [params.topK]
 * @param {Array<{path?:string,title?:string,text:string}>} [params.extraDocuments]
 * @param {object} [params.filters] `{tags?: string[], extensions?: string[], since?: number, until?: number}`
 * @returns {Promise<{chunks: Array, stats: object}>}
 */
async function query({
  dir,
  query: rawQuery,
  engine: engineName,
  topK = DEFAULT_TOP_K,
  extraDocuments = [],
  filters = null,
  indexPath,
  fsImpl = fs,
  now = () => Date.now(),
  extractors = {},
  maxFiles = DEFAULT_MAX_FILES,
  embedder = null,
  embeddingBackend = null,
  excludedPatterns = null,
} = {}) {
  const question = typeof rawQuery === 'string' ? rawQuery.trim().slice(0, MAX_QUERY_CHARS) : '';
  const engine = normalizeEngine(engineName);
  const limit = Math.max(1, Math.min(MAX_TOP_K, Math.floor(Number(topK) || DEFAULT_TOP_K)));
  if (!question || typeof dir !== 'string' || !dir) {
    return {
      chunks: [],
      stats: {
        files: 0,
        chunks: 0,
        indexedFiles: 0,
        reusedFiles: 0,
        queriedChunks: 0,
        engine,
        embeddingBackend: isHashedBackend(embeddingBackend) ? 'local-hash' : embeddingBackend,
      },
    };
  }
  let activeBackend =
    engine === 'lexical'
      ? 'local-hash'
      : isHashedBackend(embeddingBackend)
        ? 'local-hash'
        : embeddingBackend;
  let activeEmbedder = activeBackend !== 'local-hash' ? embedder : null;
  let backendWarning = '';
  if (activeBackend !== 'local-hash' && typeof activeEmbedder !== 'function') {
    backendWarning = `Embedding backend ${activeBackend} unavailable; using local-hash embeddings.`;
    activeBackend = 'local-hash';
    activeEmbedder = null;
  }

  let { entry, stats } = await indexFolder({
    dir,
    indexPath,
    fsImpl,
    now,
    extractors,
    maxFiles,
    embedder: activeEmbedder,
    embeddingBackend: engine === 'lexical' ? null : activeBackend,
    excludedPatterns,
  });

  let extra = await extraDocumentCandidates(extraDocuments, 'Current Document', {
    embedder: activeEmbedder,
    embeddingBackend: activeBackend,
  });
  const candidates = [];
  for (const [filePath, fileEntry] of Object.entries(entry.files)) {
    if (extra.replacedPaths.has(filePath)) continue;
    for (const chunk of fileEntry.chunks || []) {
      candidates.push({
        filePath,
        title: fileEntry.title || pathUtil.basename(filePath),
        startLine: chunk.startLine,
        offset: chunk.offset || 0,
        text: chunk.text,
        heading: chunk.heading,
        tags: chunk.tags,
        vector: chunk.vector,
        vectorBackend:
          typeof fileEntry.embeddingBackend === 'string' && fileEntry.embeddingBackend
            ? fileEntry.embeddingBackend
            : 'local-hash',
        mtimeMs: fileEntry.mtimeMs || 0,
        extra: false,
      });
    }
  }
  for (const chunk of extra.chunks) candidates.push(chunk);

  const filteredCandidates = filters
    ? candidates.filter((chunk) => matchesFilters(chunk, filters))
    : candidates;
  if (!filteredCandidates.length) {
    return {
      chunks: [],
      stats: {
        ...stats,
        queriedChunks: 0,
        engine,
        embeddingBackend: activeBackend,
        ...(backendWarning ? { embeddingWarning: backendWarning } : {}),
      },
    };
  }

  const queryTerms = extractQueryTerms(question);
  const queryTags = extractQueryTags(question);
  const normalizedQuery = question.toLowerCase().replace(/\s+/g, ' ').trim();
  const phraseTokens = normalizedQuery.split(' ').filter(Boolean);
  const phrase = phraseTokens.length >= 2 ? normalizedQuery : '';
  const queryTokens = tokenize(question);

  let queryVec = null;
  if (activeBackend !== 'local-hash' && typeof activeEmbedder === 'function') {
    try {
      const vecs = await activeEmbedder([question]);
      if (Array.isArray(vecs) && vecs[0] && vecs[0].length) queryVec = vecs[0];
    } catch (error) {
      backendWarning = `Embedding backend ${activeBackend} failed (${error && error.message ? error.message : 'error'}); using local-hash embeddings.`;
      activeBackend = 'local-hash';
      activeEmbedder = null;
      // Rebuild/reuse the folder index for hashed vectors if needed.
      const rebuilt = await indexFolder({
        dir,
        indexPath,
        fsImpl,
        now,
        extractors,
        maxFiles,
        embedder: null,
        embeddingBackend: 'local-hash',
        excludedPatterns,
      });
      entry = rebuilt.entry;
      stats = rebuilt.stats;
      extra = await extraDocumentCandidates(extraDocuments, 'Current Document', {
        embedder: null,
        embeddingBackend: 'local-hash',
      });
    }
  }
  if (!queryVec) {
    queryVec = hashEmbedText(question, { dimensions: DEFAULT_DIMENSIONS });
  }
  const useLexical = engine === 'hybrid' || engine === 'lexical';
  const useEmbedding = engine === 'hybrid' || engine === 'local' || engine === 'neural';

  // Recompute candidates when the index was rebuilt after an embedder error.
  const finalCandidates = filters
    ? candidatesForStats({ entry, extra, filters })
    : candidatesForStats({ entry, extra, filters: null });

  const scored = [];
  let maxLexical = 0;
  for (const candidate of finalCandidates) {
    const lexicalRaw = useLexical
      ? scoreChunk(
          {
            path: candidate.filePath,
            title: candidate.title,
            heading: candidate.heading || '',
            tags: candidate.tags || [],
            text: candidate.text,
          },
          queryTerms,
          phrase,
          queryTags
        )
      : 0;
    if (lexicalRaw > maxLexical) maxLexical = lexicalRaw;
    scored.push({ candidate, lexicalRaw, embeddingRaw: 0 });
  }

  for (const item of scored) {
    if (!useEmbedding) continue;
    const cand = item.candidate;
    let vec = null;
    const chunkBackend = cand.vectorBackend || 'local-hash';
    if (chunkBackend === activeBackend) {
      vec =
        Buffer.isBuffer(cand.vector) || cand.vector instanceof Float32Array
          ? cand.vector
          : decodeVector(cand.vector);
    } else if (activeBackend === 'local-hash') {
      vec = hashEmbedText(cand.text, { dimensions: DEFAULT_DIMENSIONS });
    }
    if (!vec || !vec.length) continue;
    const cosine = Math.max(0, Math.min(1, cosineSimilarity(queryVec, vec)));
    item.embeddingRaw = cosine;
  }

  const hits = [];
  for (const item of scored) {
    const normLexical = maxLexical > 0 ? item.lexicalRaw / maxLexical : 0;
    const cosine = item.embeddingRaw;
    let finalScore = 0;
    if (engine === 'lexical') finalScore = normLexical;
    else if (engine === 'local' || engine === 'neural') finalScore = cosine;
    else finalScore = LEXICAL_WEIGHT * normLexical + EMBEDDING_WEIGHT * cosine;

    const hasSignal =
      (useLexical && item.lexicalRaw > 0) || (useEmbedding && cosine > SCORE_EPSILON);
    if (!hasSignal || !(finalScore > SCORE_EPSILON)) continue;

    const c = item.candidate;
    hits.push({
      filePath: c.filePath,
      path: c.filePath,
      title: c.title,
      startLine: c.startLine,
      offset: c.offset || 0,
      heading: c.heading || '',
      tags: c.tags || [],
      text: c.text,
      snippet: buildSnippet(c.text, queryTokens),
      score: finalScore,
      lexicalScore: normLexical,
      embeddingScore: cosine,
      mtimeMs: c.mtimeMs || 0,
      extra: Boolean(c.extra),
    });
  }

  hits.sort(
    (a, b) =>
      b.score - a.score ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
      a.startLine - b.startLine
  );

  return {
    chunks: hits.slice(0, limit),
    stats: {
      ...stats,
      queriedChunks: finalCandidates.length,
      engine,
      embeddingBackend: activeBackend,
      ...(backendWarning ? { embeddingWarning: backendWarning } : {}),
    },
  };
}

/** Read index metadata for a folder without refreshing it. */
function getStatus({ dir, indexPath, fsImpl = fs } = {}) {
  const index = loadIndex(indexPath, fsImpl);
  if (typeof dir !== 'string' || !dir) {
    const folders = Object.keys(index.folders).length;
    let files = 0;
    let chunks = 0;
    for (const entry of Object.values(index.folders)) {
      files += Object.keys(entry.files).length;
      for (const f of Object.values(entry.files)) chunks += (f.chunks || []).length;
    }
    return { folders, files, chunks, updatedAt: 0 };
  }
  const entry = index.folders[dir];
  if (!entry) return { dir, files: 0, chunks: 0, updatedAt: 0 };
  let chunks = 0;
  for (const f of Object.values(entry.files)) chunks += (f.chunks || []).length;
  return {
    dir,
    files: Object.keys(entry.files).length,
    chunks,
    updatedAt: entry.updatedAt || 0,
  };
}

/** Remove a folder (or all folders) from the on-disk index. */
function clear({ dir, indexPath, fsImpl = fs } = {}) {
  const index = loadIndex(indexPath, fsImpl);
  if (typeof dir === 'string' && dir) {
    delete index.folders[dir];
  } else {
    index.folders = {};
  }
  return saveIndex(indexPath, index, fsImpl);
}

module.exports = {
  INDEX_VERSION,
  DEFAULT_ENGINE,
  RAG_EXTENSIONS,
  TEXT_EXTENSIONS,
  OFFICE_EXTENSIONS,
  PDF_EXTENSIONS,
  MAX_FILE_BYTES,
  MAX_OFFICE_BYTES,
  MAX_PDF_BYTES,
  MAX_CHUNKS_PER_FILE,
  MAX_EXTRA_DOCS,
  MAX_EXTRA_DOC_CHARS,
  MAX_QUERY_CHARS,
  DEFAULT_TOP_K,
  emptyIndex,
  loadIndex,
  saveIndex,
  encodeVector,
  decodeVector,
  htmlToText,
  indexFolder,
  query,
  getStatus,
  clear,
  normalizeEngine,
  matchesFilters,
  compileExclusions,
  isExcludedPath,
  isHashedBackend,
};

/**
 * Document-aware context builder for AI chat (RAG-lite).
 *
 * Pure, Electron/DOM-free helpers that split documents into paragraph-sized
 * chunks, rank them against a query with a small TF + bonus scorer, and pack
 * the best blocks into a character budget for use as a chat system prompt.
 * All functions are deterministic and never mutate their inputs.
 *
 * @module ContextBuilder
 */

const DEFAULT_MAX_CHUNKS = 6;
const DEFAULT_MAX_CHARS = 6000;
const DEFAULT_MAX_DOC_CHARS = 2000;
const MAX_CHUNK_CHARS = 800;
const SEPARATOR = '\n\n---\n\n';
const PHRASE_BONUS = 3;
const TITLE_BONUS = 2;
const PATH_BONUS = 1;
const HEADING_BONUS = 2;
const TAG_BONUS = 3;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;

// Common English function words that carry no retrieval signal. Words of
// length <= 2 are filtered separately, so only 3+ letter entries matter here.
const STOPWORDS = new Set([
  'about',
  'after',
  'again',
  'all',
  'also',
  'and',
  'any',
  'are',
  'because',
  'been',
  'before',
  'being',
  'between',
  'both',
  'but',
  'can',
  'could',
  'did',
  'does',
  'doing',
  'during',
  'each',
  'for',
  'from',
  'had',
  'has',
  'have',
  'here',
  'how',
  'however',
  'into',
  'its',
  'just',
  'may',
  'might',
  'more',
  'most',
  'must',
  'not',
  'only',
  'onto',
  'other',
  'our',
  'out',
  'over',
  'own',
  'per',
  'same',
  'shall',
  'should',
  'some',
  'such',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'too',
  'under',
  'upon',
  'very',
  'via',
  'was',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
]);

/** Lowercase alphanumeric tokens (no punctuation). */
function tokenize(text) {
  return String(text === null || text === undefined ? '' : text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Unique meaningful query terms after stopword/length filtering. */
function extractQueryTerms(query) {
  const seen = new Set();
  const terms = [];
  for (const token of tokenize(query)) {
    if (token.length <= 2 || STOPWORDS.has(token) || seen.has(token)) continue;
    seen.add(token);
    terms.push(token);
  }
  return terms;
}

/** Extract `#tag` facets from a query (lowercased, without the hash). */
function extractQueryTags(query) {
  if (typeof query !== 'string') return [];
  const tags = [];
  const seen = new Set();
  const re = /#([A-Za-z0-9_-]+)/g;
  let match;
  while ((match = re.exec(query)) !== null) {
    const tag = match[1].toLowerCase();
    if (!seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

/**
 * Parse YAML-style front matter at the top of a Markdown document.
 * Supports `title:` and inline/block `tags:` lists. Returns the body lines
 * with their original 1-based line offset preserved.
 */
function parseFrontMatter(text) {
  const raw = String(text === null || text === undefined ? '' : text);
  const lines = raw.split(/\r\n|\r|\n/);
  if (!lines.length || lines[0].trim() !== '---') {
    return { lines, offsetLines: 0, title: '', tags: [] };
  }
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---' || lines[i].trim() === '...') {
      end = i;
      break;
    }
  }
  if (end < 0) return { lines, offsetLines: 0, title: '', tags: [] };
  let title = '';
  const tags = [];
  let inTagList = false;
  for (let i = 1; i < end; i += 1) {
    const line = lines[i];
    const titleMatch = /^\s*title\s*:\s*(.+?)\s*$/.exec(line);
    if (titleMatch) {
      title = titleMatch[1].replace(/^['"]|['"]$/g, '').trim();
      continue;
    }
    const tagsInline = /^\s*tags\s*:\s*\[(.*)\]\s*$/.exec(line);
    if (tagsInline) {
      for (const part of tagsInline[1].split(',')) {
        const tag = part.trim().replace(/^['"]|['"]$/g, '').toLowerCase();
        if (tag && !tags.includes(tag)) tags.push(tag);
      }
      inTagList = false;
      continue;
    }
    const tagsStart = /^\s*tags\s*:\s*$/.exec(line);
    if (tagsStart) {
      inTagList = true;
      continue;
    }
    if (inTagList) {
      const item = /^\s*-\s*(.+?)\s*$/.exec(line);
      if (item) {
        const tag = item[1].replace(/^['"]|['"]$/g, '').toLowerCase();
        if (tag && !tags.includes(tag)) tags.push(tag);
      } else if (line.trim()) {
        inTagList = false;
      }
    }
  }
  return { lines: lines.slice(end + 1), offsetLines: end + 1, title, tags };
}

/** Best-effort filename for a document path without pulling in Node's `path`. */
function basename(filePath) {
  if (!filePath) return '';
  const parts = String(filePath).split(/[\\/]/);
  return parts[parts.length - 1] || String(filePath);
}

/** Normalize `{path, title?, text|content}` entries, dropping malformed ones. */
function normalizeDocuments(documents) {
  if (!Array.isArray(documents)) return [];
  const normalized = [];
  for (const doc of documents) {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) continue;
    const path = typeof doc.path === 'string' ? doc.path : '';
    let text = typeof doc.text === 'string' ? doc.text : '';
    if (!text && typeof doc.content === 'string') text = doc.content;
    if (!text || !text.trim()) continue;
    const title =
      typeof doc.title === 'string' && doc.title.trim() ? doc.title.trim() : basename(path);
    normalized.push({ path, title, text });
  }
  return normalized;
}

function isHeadingLine(line) {
  return /^\s{0,3}#{1,6}(\s|$)/.test(line);
}

/**
 * Split a document into paragraph/section chunks (~800 chars max).
 * Front matter is parsed for tags/title and skipped; blank lines and
 * Markdown headings start a new chunk outside fenced code blocks; headings
 * and tags are carried as metadata on each chunk. Each chunk keeps the
 * 1-based line number where it starts in the original document.
 */
function chunkDocument(doc) {
  const parsed = parseFrontMatter(doc.text);
  const lines = parsed.lines;
  const lineBase = parsed.offsetLines;
  const docTags = parsed.tags;
  const chunks = [];
  let buffer = [];
  let bufferLength = 0;
  let startLine = 1;
  let currentHeading = '';
  let inFence = false;
  let fenceMarker = '';

  function flush() {
    if (!buffer.length) return;
    const text = buffer.join('\n').replace(/\s+$/, '');
    if (text.trim()) {
      const chunk = { path: doc.path, title: doc.title, startLine, text };
      if (currentHeading) chunk.heading = currentHeading;
      if (docTags.length) chunk.tags = docTags.slice();
      chunks.push(chunk);
    }
    buffer = [];
    bufferLength = 0;
  }

  function pushLine(line, lineNumber) {
    const pieces = [];
    let rest = line;
    while (rest.length > MAX_CHUNK_CHARS) {
      pieces.push(rest.slice(0, MAX_CHUNK_CHARS));
      rest = rest.slice(MAX_CHUNK_CHARS);
    }
    pieces.push(rest);

    for (const piece of pieces) {
      const addition = buffer.length ? 1 + piece.length : piece.length;
      if (buffer.length && bufferLength + addition > MAX_CHUNK_CHARS) {
        flush();
      }
      if (!buffer.length) startLine = lineNumber;
      buffer.push(piece);
      bufferLength += buffer.length === 1 ? piece.length : 1 + piece.length;
      if (bufferLength >= MAX_CHUNK_CHARS) flush();
    }
  }

  lines.forEach((line, index) => {
    const lineNumber = index + 1 + lineBase;
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const marker = fence[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker && /^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) {
        inFence = false;
      }
      pushLine(line, lineNumber);
      return;
    }
    if (inFence) {
      // Blank lines and heading-like lines inside fenced code belong to the
      // code block; keep them in the same chunk.
      pushLine(line, lineNumber);
      return;
    }
    if (!line.trim()) {
      flush();
      return;
    }
    if (isHeadingLine(line)) {
      flush();
      currentHeading = line.replace(/^\s{0,3}#{1,6}\s*/, '').trim();
      pushLine(line, lineNumber);
      return;
    }
    pushLine(line, lineNumber);
  });
  flush();

  return chunks;
}

/** Score one chunk against the query terms, phrase, title/path, heading and tags. */
function scoreChunk(chunk, queryTerms, phrase, queryTags = []) {
  const queryTermSet = new Set(queryTerms);
  const counts = new Map();
  for (const token of tokenize(chunk.text)) {
    if (queryTermSet.has(token)) counts.set(token, (counts.get(token) || 0) + 1);
  }

  if (Array.isArray(chunk.tags) && chunk.tags.length) {
    for (const tag of chunk.tags) {
      for (const token of tokenize(tag)) {
        if (queryTermSet.has(token)) counts.set(token, (counts.get(token) || 0) + 1);
      }
    }
  }

  let score = 0;
  for (const term of queryTerms) {
    const tf = counts.get(term) || 0;
    if (tf > 0) score += 1 + Math.log(tf);
  }

  if (phrase) {
    const haystack = chunk.text.toLowerCase().replace(/\s+/g, ' ');
    if (haystack.includes(phrase)) score += PHRASE_BONUS;
  }

  if (queryTerms.length) {
    const titleTokens = new Set(tokenize(chunk.title));
    const pathTokens = new Set(tokenize(chunk.path));
    const headingTokens = new Set(tokenize(chunk.heading || ''));
    for (const term of queryTerms) {
      if (titleTokens.has(term)) score += TITLE_BONUS;
      else if (headingTokens.has(term)) score += HEADING_BONUS;
      else if (pathTokens.has(term)) score += PATH_BONUS;
    }
  }

  if (queryTags.length && Array.isArray(chunk.tags) && chunk.tags.length) {
    const chunkTags = new Set(chunk.tags.map((t) => String(t).toLowerCase()));
    for (const tag of queryTags) {
      if (chunkTags.has(tag)) score += TAG_BONUS;
    }
  }

  return score;
}

function compareChunks(a, b) {
  if (b.score !== a.score) return b.score - a.score;
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  if (a.startLine !== b.startLine) return a.startLine - b.startLine;
  return 0;
}

function toNonNegativeInt(value, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

/** Trim text to a character budget, preferring a newline/word boundary. */
function clampText(text, maxChars) {
  if (!Number.isFinite(maxChars)) return text;
  const limit = Math.max(0, Math.floor(maxChars));
  if (text.length <= limit) return text;
  if (limit === 0) return '';
  const slice = text.slice(0, limit);
  const breakAt = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf(' '));
  const cut = breakAt > Math.floor(limit / 2) ? breakAt : limit;
  return slice.slice(0, cut).replace(/\s+$/, '');
}

/**
 * Select the highest-scoring document chunks for a query.
 *
 * @param {string} query
 * @param {Array<{path:string,title?:string,text?:string,content?:string}>} documents
 * @param {{maxChunks?:number}} [options]
 * @returns {Array<{path:string,title:string,startLine:number,text:string,score:number}>}
 */
function selectRelevantChunks(query, documents, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const maxChunks = toNonNegativeInt(opts.maxChunks, DEFAULT_MAX_CHUNKS);
  if (maxChunks === 0) return [];

  const queryTerms = extractQueryTerms(query);
  if (!queryTerms.length) return [];

  const queryTags = extractQueryTags(query);
  const normalizedQuery = String(query === null || query === undefined ? '' : query)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  const phraseTokens = normalizedQuery.split(' ').filter(Boolean);
  const phrase = phraseTokens.length >= 2 ? normalizedQuery : '';

  const scored = [];
  for (const doc of normalizeDocuments(documents)) {
    for (const chunk of chunkDocument(doc)) {
      const score = scoreChunk(chunk, queryTerms, phrase, queryTags);
      if (score > 0) scored.push({ ...chunk, score });
    }
  }

  scored.sort(compareChunks);
  return scored.slice(0, maxChunks);
}

function blockHeader(block) {
  const path = typeof block.path === 'string' ? block.path : '';
  const line = Number.isFinite(block.startLine) ? block.startLine : 1;
  const heading =
    typeof block.heading === 'string' && block.heading.trim() ? ` — ${block.heading.trim()}` : '';
  return `[Source: ${path} (line ${line})${heading}]\n`;
}

/**
 * Render blocks as a deterministic markdown-ish context block:
 * `[Source: path (line N)]\n<text>` joined by `\n\n---\n\n`.
 */
function formatContextBlocks(blocks) {
  if (!Array.isArray(blocks)) return '';
  const parts = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (typeof block.text !== 'string' || block.text.length === 0) continue;
    parts.push(formatBlock(block));
  }
  return parts.join(SEPARATOR);
}

function formatBlock(block) {
  return `${blockHeader(block)}${block.text}`;
}

/**
 * Fit blocks into a character budget, trimming the last block's text cleanly.
 * Always preserves at least one block when any renderable block was supplied.
 *
 * @param {Array} blocks
 * @param {number} maxChars
 * @returns {{blocks:Array, text:string, totalChars:number, truncated:boolean}}
 */
function truncateToBudget(blocks, maxChars) {
  const list = Array.isArray(blocks)
    ? blocks.filter(
        (block) =>
          block &&
          typeof block === 'object' &&
          typeof block.text === 'string' &&
          block.text.length > 0
      )
    : [];
  if (!list.length) {
    return { blocks: [], text: '', totalChars: 0, truncated: false };
  }

  const fullText = formatContextBlocks(list);
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : Infinity;
  if (fullText.length <= limit) {
    return {
      blocks: list.map((block) => ({ ...block })),
      text: fullText,
      totalChars: fullText.length,
      truncated: false,
    };
  }

  const kept = [];
  let currentLength = 0;
  let truncated = false;
  for (const block of list) {
    const separator = kept.length ? SEPARATOR : '';
    const blockString = formatBlock(block);
    if (currentLength + separator.length + blockString.length <= limit) {
      kept.push({ ...block });
      currentLength += separator.length + blockString.length;
      continue;
    }

    truncated = true;
    const header = blockHeader(block);
    const remaining = limit - currentLength - separator.length - header.length;
    if (remaining > 0) {
      const trimmedText = clampText(block.text, remaining);
      if (trimmedText.length > 0) {
        kept.push({ ...block, text: trimmedText });
        currentLength += separator.length + formatBlock({ ...block, text: trimmedText }).length;
      }
    }
    break;
  }

  if (!kept.length) {
    // Budget is smaller than one header (or left no room for text): keep the
    // first block intact so callers always receive usable context.
    kept.push({ ...list[0] });
  }

  const text = formatContextBlocks(kept);
  return { blocks: kept, text, totalChars: text.length, truncated };
}

/**
 * Build a budgeted, citable context pack for a query.
 *
 * @param {string} query
 * @param {Array} documents
 * @param {{maxChars?:number,maxChunks?:number,maxDocChars?:number}} [options]
 * @returns {{blocks:Array,text:string,totalChars:number,citations:string[],truncated:boolean}}
 */
function buildContext(query, documents, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const maxChars = toNonNegativeInt(opts.maxChars, DEFAULT_MAX_CHARS);
  const maxChunks = toNonNegativeInt(opts.maxChunks, DEFAULT_MAX_CHUNKS);
  const maxDocChars = toNonNegativeInt(opts.maxDocChars, DEFAULT_MAX_DOC_CHARS);

  const selected = selectRelevantChunks(query, documents, { ...opts, maxChunks });
  let truncated = false;
  const capped = [];
  for (const chunk of selected) {
    const text = clampText(chunk.text, maxDocChars);
    if (text !== chunk.text) truncated = true;
    if (!text) continue;
    capped.push({ ...chunk, text });
  }
  if (capped.length < selected.length) truncated = true;

  const budgeted = truncateToBudget(capped, maxChars);
  return {
    blocks: budgeted.blocks,
    text: budgeted.text,
    totalChars: budgeted.totalChars,
    citations: budgeted.blocks.map((block) => `${block.path}:${block.startLine}`),
    truncated: truncated || budgeted.truncated,
  };
}

module.exports = {
  buildContext,
  selectRelevantChunks,
  formatContextBlocks,
  truncateToBudget,
  chunkDocument,
  parseFrontMatter,
  extractQueryTerms,
  extractQueryTags,
  scoreChunk,
  tokenize,
  MAX_CHUNK_CHARS,
};

/**
 * Tag extraction and indexing for the local knowledge base.
 *
 * Tags come from two places:
 *  - inline `#tag` markers in the body (outside code, URLs and frontmatter)
 *  - YAML frontmatter `tags:` / `tag:` (inline list, comma list or block list)
 *
 * Pure string processing — no DOM, no IO, no Electron — so the renderer and
 * tests can both use it.
 *
 * Identity rules (documented once here, enforced by isValidTag/normalizeTag):
 *  - a tag is 1..64 chars of letters/numbers (Unicode allowed), then
 *    letters/numbers/_/-/, with no leading/trailing slash and no `//`
 *  - at least one letter is required, so `#123` (an issue number) is not a tag
 *  - 3/6/8-character hex color tokens (`#fff`, `#aabbcc`) are rejected to keep
 *    CSS colors out of the tag index
 *  - identity is lowercased without the leading `#` (normalizeTag)
 *
 * @module Tags
 */

const TAG_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}_/-]*$/u;
const HEX_COLOR_PATTERN = /^(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const MAX_TAG_LENGTH = 64;

// Inline scan: body starts with a letter/number, then allows word chars,
// slash and hyphen. The leading boundary rejects word chars, `&` (HTML
// entities), `#` (heading markers / `##tag`) and `\` (escaped `\#tag`).
const INLINE_TAG_REGEX = /(^|[^\p{L}\p{N}_&#\\])#([\p{L}\p{N}][\p{L}\p{N}_/-]*)/gu;

const URL_REGEX = /https?:\/\/[^\s<>"'`)\]]+/gi;

/** Compare two strings for deterministic sorting. */
function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Normalize a filesystem path to forward slashes, collapsing `.`/`..` and
 * duplicate separators. Keeps leading `/` and Windows drive prefixes.
 *
 * @param {string} raw
 * @returns {string}
 */
function normalizePath(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const slashed = trimmed.replace(/\\/g, '/');
  const driveMatch = /^[A-Za-z]:\//.exec(slashed);
  const drive = driveMatch ? driveMatch[0] : '';
  const rest = drive ? slashed.slice(drive.length) : slashed;
  const isAbsolute = !drive && rest.startsWith('/');
  const stack = [];
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbsolute && !drive) {
        stack.push('..');
      }
      continue;
    }
    stack.push(part);
  }
  return (drive || (isAbsolute ? '/' : '')) + stack.join('/');
}

/**
 * Strip a leading `#` and lowercase the tag, returning its identity.
 *
 * @param {string} tag
 * @returns {string}
 */
function normalizeTag(tag) {
  if (typeof tag !== 'string') return '';
  return tag.trim().replace(/^#+/, '').toLowerCase();
}

/**
 * Validate a tag (an optional leading `#` is tolerated).
 *
 * @param {string} tag
 * @returns {boolean}
 */
function isValidTag(tag) {
  if (typeof tag !== 'string') return false;
  const body = tag.trim().replace(/^#/, '');
  if (body.length < 1 || body.length > MAX_TAG_LENGTH) return false;
  if (!TAG_PATTERN.test(body)) return false;
  if (!/\p{L}/u.test(body)) return false; // reject purely numeric tags (#123)
  if (HEX_COLOR_PATTERN.test(body)) return false; // reject #fff / #aabbcc
  if (body.endsWith('/')) return false;
  if (body.includes('//')) return false;
  return true;
}

/** Normalize CRLF/CR to \n so index arithmetic stays consistent. */
function normalizeNewlines(text) {
  return text.replace(/\r\n?/g, '\n');
}

/**
 * Remove fenced code blocks (``` / ~~~), preserving line count.
 */
function stripFencedCode(text) {
  const lines = text.split('\n');
  const out = [];
  let fenceChar = null;
  let fenceLen = 0;
  for (const line of lines) {
    if (fenceChar) {
      const close = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        fenceChar = null;
      }
      out.push('');
      continue;
    }
    const open = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fenceChar = open[1][0];
      fenceLen = open[1].length;
      out.push('');
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

/**
 * Remove inline code spans (single or multi-backtick), preserving length.
 */
function stripInlineCode(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (text[i] !== '`') {
      out += text[i];
      i++;
      continue;
    }
    let run = 0;
    while (i + run < n && text[i + run] === '`') run++;
    let search = i + run;
    let closeAt = -1;
    while (search < n) {
      if (text[search] === '`') {
        let closeRun = 0;
        while (search + closeRun < n && text[search + closeRun] === '`') closeRun++;
        if (closeRun === run) {
          closeAt = search;
          break;
        }
        search += closeRun;
      } else {
        search++;
      }
    }
    if (closeAt === -1) {
      out += text.slice(i, i + run);
      i += run;
      continue;
    }
    const end = closeAt + run;
    out += text.slice(i, end).replace(/[^\n]/g, ' ');
    i = end;
  }
  return out;
}

/**
 * Parse YAML frontmatter lines, or null when absent/unclosed.
 *
 * @param {string} text
 * @returns {string[]|null}
 */
function frontmatterLines(text) {
  if (typeof text !== 'string') return null;
  const lines = normalizeNewlines(text).split('\n');
  if (lines.length < 2 || !/^---[ \t]*$/.test(lines[0])) return null;
  for (let i = 1; i < lines.length; i++) {
    if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[i])) return lines.slice(1, i);
  }
  return null;
}

/** Blank the leading frontmatter block so its YAML comments aren't scanned. */
function stripFrontmatter(text) {
  const lines = text.split('\n');
  if (lines.length < 2 || !/^---[ \t]*$/.test(lines[0])) return text;
  for (let i = 1; i < lines.length; i++) {
    if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[i])) {
      const head = lines
        .slice(0, i + 1)
        .join('\n')
        .replace(/[^\n]/g, ' ');
      return head + text.slice(head.length);
    }
  }
  return text;
}

/**
 * Extract unique normalized inline `#tags` from markdown body text.
 *
 * Ignores fenced code, inline code, http(s) URLs, YAML frontmatter and
 * escaped `\#tag`; heading markers (`# Heading`) never match because a tag
 * must be `#` followed immediately by a letter/number.
 *
 * @param {string} text
 * @returns {string[]} normalized tags, sorted
 */
function extractInlineTags(text) {
  if (typeof text !== 'string' || !text.includes('#')) return [];
  let cleaned = normalizeNewlines(text);
  cleaned = stripFrontmatter(cleaned);
  cleaned = stripFencedCode(cleaned);
  cleaned = stripInlineCode(cleaned);
  cleaned = cleaned.replace(URL_REGEX, (match) => match.replace(/[^\n]/g, ' '));

  const tags = new Set();
  let match;
  INLINE_TAG_REGEX.lastIndex = 0;
  while ((match = INLINE_TAG_REGEX.exec(cleaned)) !== null) {
    const body = match[2].replace(/[/-]+$/, '');
    if (body && isValidTag(body)) tags.add(normalizeTag(body));
  }
  return [...tags].sort(compareStrings);
}

/** Remove one layer of matching single/double quotes. */
function stripQuotes(value) {
  const trimmed = String(value === null || value === undefined ? '' : value).trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/** Split a comma-separated list, respecting quoted sections and `[...]`. */
function splitListValue(value) {
  let inner = String(value || '').trim();
  if (inner.startsWith('[')) {
    const end = inner.lastIndexOf(']');
    inner = end > 0 ? inner.slice(0, end + 1) : inner;
    inner = inner.slice(1, end > 0 ? -1 : undefined);
  }
  const parts = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      current += ch;
      if (ch === quote && inner[i - 1] !== '\\') quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.map(stripQuotes).filter(Boolean);
}

/** Add a single raw tag value to the set if valid. */
function addRawTag(raw, set) {
  const clean = stripQuotes(raw);
  if (clean && isValidTag(clean)) set.add(normalizeTag(clean));
}

/**
 * Extract unique normalized tags from YAML frontmatter (`tags:` or `tag:`).
 *
 * Supports `[a, b]`, comma-separated `a, b`, a single value, and block lists
 * (`- item`). Quoted entries are unwrapped. Invalid tags are ignored.
 *
 * @param {string} text
 * @returns {string[]} normalized tags, sorted
 */
function extractFrontmatterTags(text) {
  const lines = frontmatterLines(text);
  if (!lines) return [];
  const tags = new Set();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const keyMatch = /^([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:[ \t]*(.*)$/.exec(line);
    if (!keyMatch) continue;
    const key = keyMatch[1].toLowerCase();
    if (key !== 'tags' && key !== 'tag') continue;
    const value = keyMatch[2].trim();

    if (value) {
      const parts = value.includes(',') || value.startsWith('[') ? splitListValue(value) : [value];
      for (const part of parts) addRawTag(part, tags);
      continue;
    }

    // Block list: following `- item` lines
    let j = i + 1;
    while (j < lines.length) {
      const item = /^[ \t]*-[ \t]+(.+?)[ \t]*$/.exec(lines[j]);
      if (!item) break;
      addRawTag(item[1], tags);
      j++;
    }
    i = j - 1;
  }

  return [...tags].sort(compareStrings);
}

/**
 * Union of inline and frontmatter tags, normalized unique sorted.
 *
 * @param {string} text
 * @returns {string[]}
 */
function extractTags(text) {
  const tags = new Set([...extractFrontmatterTags(text), ...extractInlineTags(text)]);
  return [...tags].sort(compareStrings);
}

/**
 * Build a tag index over `{ path, text }` files.
 *
 * Invalid entries are ignored. Duplicate normalized paths keep the first
 * occurrence. Every valid file appears under `files` (possibly with `[]`).
 *
 * @param {Array<{path: string, text: string}>} files
 * @returns {{tags: Record<string,string[]>, files: Record<string,string[]>, counts: Record<string,number>}}
 */
function buildTagIndex(files) {
  const byTag = new Map();
  const byFile = new Map();
  if (!Array.isArray(files)) return { tags: {}, files: {}, counts: {} };

  for (const entry of files) {
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry.path !== 'string') continue;
    const filePath = normalizePath(entry.path);
    if (!filePath || byFile.has(filePath)) continue;
    const text = typeof entry.text === 'string' ? entry.text : '';
    const fileTags = extractTags(text);
    byFile.set(filePath, fileTags);
    for (const tag of fileTags) {
      if (!byTag.has(tag)) byTag.set(tag, []);
      byTag.get(tag).push(filePath);
    }
  }

  const tags = {};
  const counts = {};
  for (const tag of [...byTag.keys()].sort(compareStrings)) {
    const paths = byTag.get(tag).sort(compareStrings);
    tags[tag] = paths;
    counts[tag] = paths.length;
  }
  const sortedFiles = {};
  for (const filePath of [...byFile.keys()].sort(compareStrings)) {
    sortedFiles[filePath] = byFile.get(filePath);
  }
  return { tags, files: sortedFiles, counts };
}

module.exports = {
  normalizeTag,
  isValidTag,
  extractInlineTags,
  extractFrontmatterTags,
  extractTags,
  buildTagIndex,
};

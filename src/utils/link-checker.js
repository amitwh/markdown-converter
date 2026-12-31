/**
 * Link checking and document metadata inspection for Markdown.
 *
 * Pure string/array processing — no DOM, no Electron — so the main process,
 * the renderer and Jest can all use it. The default workspace resolver uses
 * POSIX path normalisation only; callers can inject their own resolver and
 * existence test.
 *
 * @module LinkChecker
 */

const path = require('path');
const { computeStats } = require('./writing-stats');

const POSIX = path.posix;

/** Compare two strings for deterministic sorting. */
function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Normalize CRLF/CR to \n so offsets match the original text. */
function normalizeNewlines(text) {
  const value = text === null || text === undefined ? '' : text;
  return String(value).replace(/\r\n?/g, '\n');
}

/** Replace every character except newlines with a space, preserving length. */
function blankPreservingNewlines(chunk) {
  return chunk.replace(/[^\n]/g, ' ');
}

/** Return the closing frontmatter line index, or -1 when absent/unclosed. */
function frontmatterEnd(lines) {
  if (lines.length < 2 || !/^---[ \t]*$/.test(lines[0])) return -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[i])) return i;
  }
  return -1;
}

/** Blank the leading YAML frontmatter block, preserving offsets. */
function stripFrontmatter(text) {
  const lines = text.split('\n');
  const end = frontmatterEnd(lines);
  if (end === -1) return text;
  for (let i = 0; i <= end; i++) {
    lines[i] = blankPreservingNewlines(lines[i]);
  }
  return lines.join('\n');
}

/**
 * Blank fenced code blocks (``` / ~~~), preserving character offsets and
 * newlines so line/column arithmetic stays valid.
 */
function stripFencedCode(text) {
  const lines = text.split('\n');
  let fenceChar = null;
  let fenceLen = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fenceChar) {
      const close = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      lines[i] = blankPreservingNewlines(line);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        fenceChar = null;
      }
      continue;
    }
    const open = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fenceChar = open[1][0];
      fenceLen = open[1].length;
      lines[i] = blankPreservingNewlines(line);
    }
  }
  return lines.join('\n');
}

/** Blank inline code spans, preserving offsets. */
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
    out += blankPreservingNewlines(text.slice(i, end));
    i = end;
  }
  return out;
}

/** Build line-start offsets for line/column lookup. */
function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

/** Convert a string index to 1-based line and column. */
function positionAt(index, lineStarts) {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high + 1) / 2);
    if (lineStarts[mid] <= index) low = mid;
    else high = mid - 1;
  }
  return { line: low + 1, column: index - lineStarts[low] + 1 };
}

/** Remove CommonMark backslash escapes from a link destination. */
function unescapeDestination(value) {
  return String(value).replace(/\\([\\`*_{}[\]()#+\-.!~])/g, '$1');
}

/** Decode a percent-encoded string, leaving malformed input untouched. */
function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Strip `#fragment` and `?query` from a link URL. */
function stripQueryFragment(url) {
  const value = url === null || url === undefined ? '' : url;
  let s = String(value);
  const hash = s.indexOf('#');
  if (hash >= 0) s = s.slice(0, hash);
  const query = s.indexOf('?');
  if (query >= 0) s = s.slice(0, query);
  return s;
}

/**
 * Parse the destination portion of an inline link starting at the `(`.
 * Supports nested parentheses and an optional title (`"…"`, `'…'`, `(…)`).
 *
 * @returns {{url: string, end: number}|null}
 */
function parseDestination(text, openParenIndex) {
  const n = text.length;
  let j = openParenIndex + 1;
  while (j < n && /[ \t]/.test(text[j])) j++;

  let url = '';
  if (text[j] === '<') {
    const close = text.indexOf('>', j + 1);
    if (close === -1) return null;
    url = text.slice(j + 1, close);
    j = close + 1;
  } else {
    const start = j;
    let depth = 0;
    while (j < n) {
      const ch = text[j];
      if (ch === '\\' && j + 1 < n) {
        j += 2;
        continue;
      }
      if (ch === '\n') break;
      if (ch === '(') {
        depth++;
        j++;
        continue;
      }
      if (ch === ')') {
        if (depth === 0) break;
        depth--;
        j++;
        continue;
      }
      if (depth === 0 && /[ \t]/.test(ch)) break;
      j++;
    }
    url = text.slice(start, j);
  }

  let k = j;
  while (k < n && /[ \t]/.test(text[k])) k++;

  const titleOpen = text[k];
  if (titleOpen === '"' || titleOpen === "'" || titleOpen === '(') {
    const titleClose = titleOpen === '(' ? ')' : titleOpen;
    let m = k + 1;
    let found = false;
    while (m < n) {
      if (text[m] === '\\') {
        m += 2;
        continue;
      }
      if (text[m] === titleClose) {
        found = true;
        break;
      }
      if (text[m] === '\n') break;
      m++;
    }
    if (!found) return null;
    k = m + 1;
    while (k < n && /[ \t]/.test(text[k])) k++;
  }

  if (text[k] !== ')') return null;
  return { url: unescapeDestination(url.trim()), end: k + 1 };
}

/** Find the matching closing `]` for a label starting at `openIndex`. */
function findLabelEnd(text, openIndex) {
  let depth = 0;
  for (let j = openIndex; j < text.length; j++) {
    const ch = text[j];
    if (ch === '\\') {
      j++;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return j;
    }
  }
  return -1;
}

/**
 * Extract inline images/links and reference definitions from Markdown.
 * Code spans, fenced code blocks and frontmatter are ignored.
 *
 * @param {string} text
 * @returns {Array<{kind:'link'|'image', text:string, url:string, line:number, column:number, index:number}>}
 */
function extractLinks(text) {
  const normalized = normalizeNewlines(text);
  const masked = stripInlineCode(stripFencedCode(stripFrontmatter(normalized)));
  const lineStarts = buildLineStarts(normalized);
  const found = [];

  let i = 0;
  const n = masked.length;
  while (i < n) {
    const ch = masked[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    let isImage = false;
    let bracketIndex = -1;
    if (ch === '!' && masked[i + 1] === '[') {
      isImage = true;
      bracketIndex = i + 1;
    } else if (ch === '[') {
      bracketIndex = i;
    }
    if (bracketIndex === -1) {
      i++;
      continue;
    }

    const labelEnd = findLabelEnd(masked, bracketIndex);
    if (labelEnd === -1 || masked[labelEnd + 1] !== '(') {
      i++;
      continue;
    }
    const dest = parseDestination(masked, labelEnd + 1);
    if (!dest) {
      i++;
      continue;
    }

    const pos = positionAt(i, lineStarts);
    found.push({
      kind: isImage ? 'image' : 'link',
      text: normalized.slice(bracketIndex + 1, labelEnd).trim(),
      url: dest.url,
      line: pos.line,
      column: pos.column,
      index: i,
    });
    i = dest.end;
  }

  // Reference link definitions: `[id]: url "optional title"` at line start.
  const refPattern =
    /^ {0,3}\[([^\]\n]+)\]:[ \t]*(<[^>\n]*>|\S+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/;
  const refLines = masked.split('\n');
  let offset = 0;
  for (const line of refLines) {
    const match = refPattern.exec(line);
    if (match && !match[1].startsWith('^')) {
      let url = match[2];
      if (url.startsWith('<') && url.endsWith('>')) url = url.slice(1, -1);
      const index = offset + line.indexOf('[');
      const pos = positionAt(index, lineStarts);
      found.push({
        kind: 'link',
        text: match[1],
        url: unescapeDestination(url),
        line: pos.line,
        column: pos.column,
        index,
      });
    }
    offset += line.length + 1;
  }

  found.sort((a, b) => a.index - b.index);
  return found;
}

/**
 * Classify a link URL into external/anchor/mailto/data/absolute/relative/other.
 *
 * `target` is the meaningful destination: the fragment for anchors (without
 * `#`), the address for mailto (without `mailto:`), and the trimmed URL
 * otherwise.
 *
 * @param {string} url
 * @returns {{type:'external'|'anchor'|'mailto'|'data'|'absolute'|'relative'|'other', target:string}}
 */
function classifyLink(url) {
  const raw = typeof url === 'string' ? url.trim() : '';
  if (!raw) return { type: 'other', target: '' };
  if (raw.startsWith('#')) return { type: 'anchor', target: raw.slice(1) };
  if (/^mailto:/i.test(raw)) return { type: 'mailto', target: raw.slice(7) };
  if (/^data:/i.test(raw)) return { type: 'data', target: raw };
  if (/^https?:\/\//i.test(raw)) return { type: 'external', target: raw };
  if (/^[A-Za-z]:[\\/]/.test(raw)) return { type: 'absolute', target: raw };
  if (raw.startsWith('/')) return { type: 'absolute', target: raw };
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw)) return { type: 'other', target: raw };
  return { type: 'relative', target: raw };
}

/** GitHub-style heading slugger (lowercase, punctuation stripped, spaces → -). */
function slugifyHeading(text) {
  return String(text)
    .trim()
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*~]/g, '')
    .replace(/[^\p{L}\p{N}\-_\s]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

/** Collect GitHub-style slugs for every ATX heading (with duplicate suffixes). */
function collectHeadingSlugs(text) {
  const normalized = normalizeNewlines(text);
  const masked = stripFencedCode(stripFrontmatter(normalized));
  const slugs = new Set();
  const occurrences = new Map();
  for (const line of masked.split('\n')) {
    const match = /^ {0,3}#{1,6}(?:[ \t]+(.*)|[ \t]*)$/.exec(line);
    if (!match) continue;
    const content = (match[1] || '').replace(/[ \t]+#+[ \t]*$/, '').trim();
    const base = slugifyHeading(content);
    if (!base) continue;
    const seen = occurrences.get(base) || 0;
    occurrences.set(base, seen + 1);
    slugs.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return slugs;
}

/** Normalize a filesystem path to forward slashes, collapsing `.`/`..`. */
function normalizeWorkspacePath(raw) {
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
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop();
      else if (!isAbsolute && !drive) stack.push('..');
      continue;
    }
    stack.push(part);
  }
  return (drive || (isAbsolute ? '/' : '')) + stack.join('/');
}

/** Default working directory for resolving relative links without docPath. */
function defaultCwd() {
  if (typeof process !== 'undefined' && typeof process.cwd === 'function') {
    return normalizeWorkspacePath(process.cwd());
  }
  return '';
}

/** Default link resolver relative to the document (or cwd). */
function defaultResolvePath(url, docPath, type) {
  const local = safeDecode(stripQueryFragment(url));
  if (type === 'absolute') {
    return normalizeWorkspacePath(local);
  }
  if (!local) return normalizeWorkspacePath(docPath || '');
  const normalizedDoc = normalizeWorkspacePath(docPath || '');
  const baseDir = normalizedDoc ? POSIX.dirname(normalizedDoc) : defaultCwd();
  if (local.startsWith('/') || /^[A-Za-z]:[\\/]/.test(local)) {
    return normalizeWorkspacePath(local);
  }
  return normalizeWorkspacePath(POSIX.join(baseDir, local.replace(/\\/g, '/')));
}

/**
 * Extract and validate every Markdown link in a document.
 *
 * @param {string} text Markdown source
 * @param {object} [options]
 * @param {(path:string)=>boolean} [options.fileExists] Existence test for local links
 * @param {(url:string, docPath:string|undefined)=>string} [options.resolvePath] Custom resolver
 * @param {string} [options.docPath] Active document path
 */
function checkLinks(text, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const docPath = typeof opts.docPath === 'string' ? opts.docPath : undefined;
  const hasFileExists = typeof opts.fileExists === 'function';
  const resolve = typeof opts.resolvePath === 'function' ? opts.resolvePath : null;

  const extracted = extractLinks(text);
  let headingSlugs = null;

  const links = extracted.map((link) => {
    const cls = classifyLink(link.url);
    const result = {
      ...link,
      type: cls.type,
      target: cls.target,
      status: 'unknown',
      broken: false,
    };

    if (cls.type === 'external') {
      result.status = 'external';
    } else if (cls.type === 'mailto') {
      result.status = 'mailto';
    } else if (cls.type === 'data') {
      result.status = 'data';
    } else if (cls.type === 'anchor') {
      result.status = 'anchor';
      if (cls.target) {
        if (!headingSlugs) headingSlugs = collectHeadingSlugs(text);
        const fragment = safeDecode(cls.target);
        const matches = headingSlugs.has(fragment) || headingSlugs.has(slugifyHeading(fragment));
        if (!matches) {
          result.broken = true;
          result.reason = 'Missing heading';
        }
      }
    } else if (cls.type === 'relative' || cls.type === 'absolute') {
      if (!hasFileExists) {
        result.status = 'relative';
      } else {
        const resolved = resolve
          ? resolve(link.url, docPath)
          : defaultResolvePath(link.url, docPath, cls.type);
        if (opts.fileExists(resolved)) {
          result.status = 'ok';
        } else {
          result.status = 'broken';
          result.broken = true;
          result.reason = 'File not found';
        }
      }
    } else {
      result.status = 'unknown';
    }
    return result;
  });

  const counts = {
    total: links.length,
    external: 0,
    relative: 0,
    anchors: 0,
    mailto: 0,
    data: 0,
    broken: 0,
  };
  const broken = [];
  for (const link of links) {
    if (link.type === 'external') counts.external++;
    else if (link.type === 'relative' || link.type === 'absolute') counts.relative++;
    else if (link.type === 'anchor') counts.anchors++;
    else if (link.type === 'mailto') counts.mailto++;
    else if (link.type === 'data') counts.data++;
    if (link.broken) {
      counts.broken++;
      broken.push(link);
    }
  }

  return { links, broken, counts };
}

/** Basename of a normalized forward-slash path. */
function basename(filePath) {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? filePath : filePath.slice(idx + 1);
}

/** True when the final path segment looks like it has an extension. */
function hasExtension(filePath) {
  return /\.[^/.]+$/.test(basename(filePath));
}

/**
 * Check relative links across a workspace of in-memory files.
 *
 * Resolution matches the exact normalized path, then (for extensionless
 * targets) `<target>.md` and `<target>/index.md`, then case-insensitive
 * path matches and bare-target basename matches. Broken entries are sorted
 * deterministically.
 *
 * @param {Array<{path:string, text:string}>} files
 * @returns {{files:Object, broken:Array, totalLinks:number, totalBroken:number}}
 */
function checkWorkspaceLinks(files) {
  const list = Array.isArray(files) ? files : [];

  const normalizedFiles = [];
  const seenPaths = new Set();
  for (const file of list) {
    if (!file || typeof file.path !== 'string') continue;
    const filePath = normalizeWorkspacePath(file.path);
    if (!filePath || seenPaths.has(filePath)) continue;
    seenPaths.add(filePath);
    normalizedFiles.push({
      path: filePath,
      text: typeof file.text === 'string' ? file.text : '',
    });
  }
  normalizedFiles.sort((a, b) => compareStrings(a.path, b.path));

  const pathSet = new Set(normalizedFiles.map((f) => f.path));
  const lowerPathMap = new Map();
  const lowerBasenames = new Map();
  for (const file of normalizedFiles) {
    lowerPathMap.set(file.path.toLowerCase(), file.path);
    const lowerBase = basename(file.path).toLowerCase();
    if (!lowerBasenames.has(lowerBase)) lowerBasenames.set(lowerBase, []);
    lowerBasenames.get(lowerBase).push(file.path);
  }
  for (const matches of lowerBasenames.values()) matches.sort(compareStrings);

  /** Return the first existing workspace path among candidates, or null. */
  function findWorkspaceMatch(resolved, bareTarget) {
    const candidates = [];
    const add = (candidate) => {
      if (candidate && !candidates.includes(candidate)) candidates.push(candidate);
    };
    add(resolved);
    if (!hasExtension(resolved)) {
      add(resolved + '.md');
      add(resolved + '/index.md');
    }
    if (bareTarget) {
      const base = basename(bareTarget);
      const variants = [base];
      if (!hasExtension(base)) variants.push(base + '.md');
      for (const variant of variants) {
        const matches = lowerBasenames.get(variant.toLowerCase());
        if (matches) for (const match of matches) add(match);
      }
    }
    for (const candidate of candidates) {
      if (pathSet.has(candidate)) return candidate;
    }
    for (const candidate of candidates) {
      const actual = lowerPathMap.get(candidate.toLowerCase());
      if (actual) return actual;
    }
    return null;
  }

  function workspaceResolver(url, docPath) {
    const stripped = stripQueryFragment(url);
    const target = safeDecode(stripped);
    const isBare = !stripped.includes('/') && !stripped.includes('\\');
    let resolved;
    if (!target) {
      resolved = normalizeWorkspacePath(docPath || '');
    } else if (target.startsWith('/') || /^[A-Za-z]:[\\/]/.test(target)) {
      resolved = normalizeWorkspacePath(target);
    } else {
      const dir = POSIX.dirname(normalizeWorkspacePath(docPath || ''));
      resolved = normalizeWorkspacePath(
        POSIX.join(dir === '.' ? '' : dir, target.replace(/\\/g, '/'))
      );
    }
    return findWorkspaceMatch(resolved, isBare ? target : null) || resolved;
  }

  function workspaceExists(candidate) {
    return pathSet.has(normalizeWorkspacePath(candidate));
  }

  const perFile = {};
  const broken = [];
  let totalLinks = 0;

  for (const file of normalizedFiles) {
    const result = checkLinks(file.text, {
      docPath: file.path,
      resolvePath: workspaceResolver,
      fileExists: workspaceExists,
    });
    perFile[file.path] = result;
    totalLinks += result.links.length;
    for (const link of result.broken) {
      broken.push({
        source: file.path,
        url: link.url,
        line: link.line,
        column: link.column,
        reason: link.reason || 'Broken link',
      });
    }
  }

  broken.sort(
    (a, b) =>
      compareStrings(a.source, b.source) ||
      a.line - b.line ||
      a.column - b.column ||
      compareStrings(a.url, b.url)
  );

  return {
    files: perFile,
    broken,
    totalLinks,
    totalBroken: broken.length,
  };
}

/** Extract top-level keys from the leading YAML frontmatter block. */
function extractFrontmatterKeys(text) {
  const lines = normalizeNewlines(text).split('\n');
  const end = frontmatterEnd(lines);
  if (end === -1) return [];
  const keys = [];
  for (let i = 1; i < end; i++) {
    const match = /^([A-Za-z0-9_-]+)[ \t]*:/.exec(lines[i]);
    if (match) keys.push(match[1]);
  }
  return keys;
}

/** Count fenced code blocks in frontmatter-stripped text. */
function countCodeBlocks(text) {
  const lines = text.split('\n');
  let fenceChar = null;
  let fenceLen = 0;
  let count = 0;
  for (const line of lines) {
    if (fenceChar) {
      const close = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        fenceChar = null;
      }
      continue;
    }
    const open = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fenceChar = open[1][0];
      fenceLen = open[1].length;
      count++;
    }
  }
  return count;
}

/** Count ATX headings. */
function countHeadings(masked) {
  let count = 0;
  for (const line of masked.split('\n')) {
    if (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)) count++;
  }
  return count;
}

const TABLE_DELIMITER = /^[ \t]*\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$/;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

/** Count GFM tables (one per delimiter row preceded by a pipe-bearing header). */
function countTables(lines) {
  let count = 0;
  for (let i = 1; i < lines.length; i++) {
    if (!TABLE_DELIMITER.test(lines[i])) continue;
    const header = lines[i - 1];
    if (header && header.includes('|') && header.trim() !== '') count++;
  }
  return count;
}

/** Count task list items (`- [ ]` / `- [x]`). */
function countTasks(masked) {
  let count = 0;
  for (const line of masked.split('\n')) {
    if (/^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+/.test(line)) count++;
  }
  return count;
}

/** Count blank-line-separated prose blocks, ignoring headings/HRs/tables. */
function countParagraphs(masked) {
  const lines = masked.split('\n');
  let paragraphs = 0;
  let block = [];

  const flush = () => {
    if (block.length === 0) return;
    const nonEmpty = block.filter((line) => line.trim() !== '');
    const isTableBlock = nonEmpty.length > 0 && nonEmpty.every((line) => line.includes('|'));
    if (nonEmpty.length > 0 && !isTableBlock) paragraphs++;
    block = [];
  };

  for (const line of lines) {
    if (line.trim() === '' || /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line) || THEMATIC_BREAK.test(line)) {
      flush();
      continue;
    }
    block.push(line);
  }
  flush();
  return paragraphs;
}

/**
 * Summarize a Markdown document for the metadata inspector.
 *
 * @param {string} text Markdown source
 * @param {object} [options]
 * @param {number} [options.wordsPerMinute=220] Reading speed
 * @returns {{
 *   words:number, chars:number, lines:number, headings:number, paragraphs:number,
 *   codeBlocks:number, links:number, images:number, tables:number, tasks:number,
 *   readingTimeMinutes:number, frontmatterKeys:string[]
 * }}
 */
function summarizeDocument(text, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const normalized = normalizeNewlines(text);
  const body = stripFrontmatter(normalized);
  const fencedMasked = stripFencedCode(body);
  const extracted = extractLinks(normalized);

  // Count prose words with the existing writing-stats stripper, ignoring frontmatter.
  const words = computeStats(body).wordCount;
  const wpm =
    typeof opts.wordsPerMinute === 'number' && opts.wordsPerMinute > 0 ? opts.wordsPerMinute : 220;

  let links = 0;
  let images = 0;
  for (const link of extracted) {
    if (link.kind === 'image') images++;
    else links++;
  }

  return {
    words,
    chars: normalized.length,
    lines: normalized.length === 0 ? 0 : normalized.split('\n').length,
    headings: countHeadings(fencedMasked),
    paragraphs: countParagraphs(fencedMasked),
    codeBlocks: countCodeBlocks(body),
    links,
    images,
    tables: countTables(fencedMasked.split('\n')),
    tasks: countTasks(fencedMasked),
    readingTimeMinutes: words === 0 ? 0 : Math.ceil(words / wpm),
    frontmatterKeys: extractFrontmatterKeys(normalized),
  };
}

module.exports = {
  checkLinks,
  checkWorkspaceLinks,
  summarizeDocument,
  extractLinks,
  classifyLink,
};

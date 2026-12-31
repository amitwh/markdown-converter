/**
 * Wiki-link graph data for the local knowledge base.
 *
 * Parses `[[target]]`, `[[target|alias]]` and `[[target#heading]]` links
 * (skipping fenced code and inline code), resolves each target against a
 * flat file list and assembles nodes/edges/backlinks for the graph view.
 *
 * Pure string processing — no DOM, no IO, no Electron — so the renderer and
 * tests can both use it.
 *
 * Resolution order (first tier with a match wins):
 *   1. relative to the source file's directory (with/without .md/.markdown)
 *   2. exact path match
 *   3. path without markdown extension match
 *   4. basename/title match, case-insensitive (slash-free targets only)
 *   5. unique suffix match (`sub/note` → `vault/sub/note.md`), case-insensitive
 *
 * When a tier matches several files the winner is deterministic: shortest
 * path first, then lexicographic. Missing targets resolve to `null`.
 *
 * @module LinkGraph
 */

const WIKI_LINK_REGEX = /\[\[([^\]#|]+)(?:#([^\]|]*))?(?:\|([^\]]+))?\]\]/g;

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

/** Basename of a normalized path. */
function basename(filePath) {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? filePath : filePath.slice(idx + 1);
}

/** Strip a trailing `.md` / `.markdown` extension. */
function stripMarkdownExt(filePath) {
  return filePath.replace(/\.(md|markdown)$/i, '');
}

/** Filename stem (basename without markdown extension). */
function stemOf(filePath) {
  return stripMarkdownExt(basename(filePath));
}

/** Directory portion of a normalized path, with trailing slash (or ''). */
function dirOf(filePath) {
  const idx = filePath.lastIndexOf('/');
  if (idx === -1) return '';
  if (idx === 0) return '/';
  return filePath.slice(0, idx + 1);
}

/** Join a directory and a target, resolving `..` and absolute targets. */
function joinDir(dir, target) {
  if (!dir) return normalizePath(target);
  if (target.startsWith('/') || /^[A-Za-z]:\//.test(target)) return normalizePath(target);
  return normalizePath(`${dir}${target}`);
}

/** Does the target's basename carry any extension? */
function hasExtension(target) {
  return /\.[^/.]+$/.test(basename(target));
}

/** Remove fenced code blocks (``` / ~~~), preserving line count. */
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

/** Remove inline code spans (single or multi-backtick), preserving length. */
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
 * Extract wiki-links from markdown in document order (duplicates preserved).
 *
 * Links inside fenced/inline code and backslash-escaped `\[[...]]` are
 * skipped. Targets/aliases/headings are trimmed; empty alias/heading keys
 * are omitted.
 *
 * @param {string} text
 * @returns {Array<{target: string, alias?: string, heading?: string}>}
 */
function extractWikiLinks(text) {
  if (typeof text !== 'string' || !text.includes('[[')) return [];
  const normalized = text.replace(/\r\n?/g, '\n');
  const cleaned = stripInlineCode(stripFencedCode(normalized));
  const links = [];
  WIKI_LINK_REGEX.lastIndex = 0;
  let match;
  while ((match = WIKI_LINK_REGEX.exec(cleaned)) !== null) {
    let backslashes = 0;
    for (let k = match.index - 1; k >= 0 && cleaned[k] === '\\'; k--) backslashes++;
    if (backslashes % 2 === 1) continue;

    const target = match[1].trim();
    if (!target) continue;
    const link = { target };
    // Group order: 1 = target, 2 = heading, 3 = alias.
    const heading = match[2] === undefined ? '' : match[2].trim();
    const alias = match[3] === undefined ? '' : match[3].trim();
    if (alias) link.alias = alias;
    if (heading) link.heading = heading;
    links.push(link);
  }
  return links;
}

/** Normalize a mixed string/object file list to unique sorted paths. */
function normalizeFilePaths(files) {
  const paths = [];
  const seen = new Set();
  if (!Array.isArray(files)) return paths;
  for (const item of files) {
    let rawPath;
    if (typeof item === 'string') rawPath = item;
    else if (item && typeof item === 'object' && typeof item.path === 'string') rawPath = item.path;
    else continue;
    const filePath = normalizePath(rawPath);
    if (!filePath || seen.has(filePath)) continue;
    seen.add(filePath);
    paths.push(filePath);
  }
  return paths;
}

/** Pick the deterministic winner: shortest path, then lexicographic. */
function pickBest(matches) {
  if (!matches || matches.length === 0) return null;
  return matches.slice().sort((a, b) => a.length - b.length || compareStrings(a, b))[0];
}

/**
 * Resolve a wiki target against a list of files.
 *
 * @param {string} target Wiki target (trimmed or not)
 * @param {Array<string|{path: string}>} files Candidate files
 * @param {string} [fromPath] Source document path, for relative resolution
 * @returns {string|null} Normalized matched path, or null
 */
function resolveWikiTarget(target, files, fromPath) {
  if (typeof target !== 'string') return null;
  const cleanTarget = normalizePath(target);
  if (!cleanTarget) return null;
  const paths = normalizeFilePaths(files);
  if (paths.length === 0) return null;

  const variants = [cleanTarget];
  if (!hasExtension(cleanTarget)) {
    variants.push(`${cleanTarget}.md`, `${cleanTarget}.markdown`);
  }

  // 1. Relative to the source file's directory.
  const sourceDir = typeof fromPath === 'string' ? dirOf(normalizePath(fromPath)) : '';
  if (sourceDir) {
    const relative = variants.map((variant) => joinDir(sourceDir, variant));
    let found = paths.filter((filePath) => relative.includes(filePath));
    if (found.length === 0) {
      const lower = relative.map((p) => p.toLowerCase());
      found = paths.filter((filePath) => lower.includes(filePath.toLowerCase()));
    }
    if (found.length > 0) return pickBest(found);
  }

  // 2. Exact path match (case-sensitive, then case-insensitive).
  let found = paths.filter((filePath) => variants.includes(filePath));
  if (found.length === 0) {
    const lower = variants.map((p) => p.toLowerCase());
    found = paths.filter((filePath) => lower.includes(filePath.toLowerCase()));
  }
  if (found.length > 0) return pickBest(found);

  // 3. Path without markdown extension match.
  const targetStem = stripMarkdownExt(cleanTarget);
  found = paths.filter((filePath) => stripMarkdownExt(filePath) === targetStem);
  if (found.length === 0) {
    const lowerStem = targetStem.toLowerCase();
    found = paths.filter((filePath) => stripMarkdownExt(filePath).toLowerCase() === lowerStem);
  }
  if (found.length > 0) return pickBest(found);

  // 4. Basename/title match (case-insensitive), slash-free targets only.
  if (!cleanTarget.includes('/')) {
    const lowerStem = targetStem.toLowerCase();
    found = paths.filter((filePath) => stemOf(filePath).toLowerCase() === lowerStem);
    if (found.length > 0) return pickBest(found);
  }

  // 5. Unique suffix match anywhere in the path.
  const suffixTarget = targetStem.replace(/^\/+/, '').toLowerCase();
  if (suffixTarget) {
    found = paths.filter((filePath) => {
      const stem = stripMarkdownExt(filePath).toLowerCase();
      return stem === suffixTarget || stem.endsWith(`/${suffixTarget}`);
    });
    if (found.length > 0) return pickBest(found);
  }

  return null;
}

/**
 * Build graph data from `{ path, text, title? }` files.
 *
 * - Duplicate normalized paths keep the first occurrence.
 * - Links inside code are ignored.
 * - Self-links are excluded from edges, backlinks and unresolved.
 * - Multiple links between the same pair merge into one edge with `count`.
 * - `unresolved` is unique per (source, target) and included by default;
 *   `options.includeUnresolved === false` empties it.
 * - `backlinks` only lists targets that have at least one incoming link.
 * - Labels: `options.getLabel(file)` → `file.title` → filename stem.
 *
 * @param {Array<{path: string, text: string, title?: string}>} files
 * @param {{getLabel?: Function, includeUnresolved?: boolean}} [options]
 * @returns {{
 *   nodes: Array<{id: string, label: string, path: string}>,
 *   edges: Array<{source: string, target: string, count: number}>,
 *   unresolved: Array<{source: string, target: string}>,
 *   backlinks: Record<string, string[]>
 * }}
 */
function buildLinkGraph(files, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const includeUnresolved = opts.includeUnresolved !== false;
  const getLabel = typeof opts.getLabel === 'function' ? opts.getLabel : null;

  const entries = [];
  const seenPaths = new Set();
  if (Array.isArray(files)) {
    for (const raw of files) {
      if (!raw || typeof raw !== 'object' || typeof raw.path !== 'string') continue;
      const path = normalizePath(raw.path);
      if (!path || seenPaths.has(path)) continue;
      seenPaths.add(path);
      entries.push({ ...raw, path });
    }
  }
  entries.sort((a, b) => compareStrings(a.path, b.path));
  const allPaths = entries.map((entry) => entry.path);

  const nodes = entries.map((file) => {
    let label = '';
    if (getLabel) {
      const custom = getLabel(file);
      if (typeof custom === 'string' && custom.trim()) label = custom.trim();
    }
    if (!label && typeof file.title === 'string' && file.title.trim()) {
      label = file.title.trim();
    }
    if (!label) label = stemOf(file.path);
    return { id: file.path, label, path: file.path };
  });

  // source -> target -> occurrence count
  const edgeCounts = new Map();
  // source -> Set<target> for unresolved links
  const unresolvedBySource = new Map();

  for (const file of entries) {
    const text = typeof file.text === 'string' ? file.text : '';
    const links = extractWikiLinks(text);
    for (const link of links) {
      const resolved = resolveWikiTarget(link.target, allPaths, file.path);
      if (!resolved) {
        if (!includeUnresolved) continue;
        if (!unresolvedBySource.has(file.path)) unresolvedBySource.set(file.path, new Set());
        unresolvedBySource.get(file.path).add(link.target);
        continue;
      }
      if (resolved === file.path) continue; // self-link: excluded
      if (!edgeCounts.has(file.path)) edgeCounts.set(file.path, new Map());
      const targets = edgeCounts.get(file.path);
      targets.set(resolved, (targets.get(resolved) || 0) + 1);
    }
  }

  const edges = [];
  for (const [source, targets] of edgeCounts) {
    for (const [target, count] of targets) {
      edges.push({ source, target, count });
    }
  }
  edges.sort((a, b) => compareStrings(a.source, b.source) || compareStrings(a.target, b.target));

  const unresolved = [];
  for (const [source, targets] of unresolvedBySource) {
    for (const target of targets) unresolved.push({ source, target });
  }
  unresolved.sort(
    (a, b) => compareStrings(a.source, b.source) || compareStrings(a.target, b.target)
  );

  const backlinkMap = new Map();
  for (const edge of edges) {
    if (!backlinkMap.has(edge.target)) backlinkMap.set(edge.target, new Set());
    backlinkMap.get(edge.target).add(edge.source);
  }
  const backlinks = {};
  for (const target of [...backlinkMap.keys()].sort(compareStrings)) {
    backlinks[target] = [...backlinkMap.get(target)].sort(compareStrings);
  }

  return { nodes, edges, unresolved, backlinks };
}

module.exports = {
  buildLinkGraph,
  resolveWikiTarget,
  extractWikiLinks,
};

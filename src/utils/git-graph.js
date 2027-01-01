/**
 * Pure git history-graph parser (v5 M6.1).
 *
 * Parses the output of:
 *
 *   git log --graph --decorate --date=short \
 *     --pretty=format:%h%x1f%ad%x1f%an%x1f%d%x1f%s
 *
 * Each `--graph` output line starts with ASCII graph columns (e.g. `| * `),
 * followed by the commit hash and unit-separator-delimited fields. Merge
 * continuation lines (`|\`, `|/`, etc.) contain no separator and are skipped;
 * only commit lines become entries.
 *
 * No Node/DOM dependencies — safe in renderer, main and tests.
 *
 * @module git-graph
 */

const FIELD_SEPARATOR = '\x1f';
const HASH_TAIL_RE = /([0-9a-f]{7,40})$/i;

/**
 * Split a `%d` decoration field into individual decorations.
 * `' (HEAD -> master, tag: v1, origin/master)'` -> `['HEAD -> master', 'tag: v1', 'origin/master']`
 *
 * @param {string} raw
 * @returns {string[]}
 */
function parseDecorations(raw) {
  if (typeof raw !== 'string') return [];
  let text = raw.trim();
  if (text.startsWith('(') && text.endsWith(')')) text = text.slice(1, -1).trim();
  if (!text) return [];
  return text
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/**
 * Parse graph-prefixed `git log` output into commit entries.
 *
 * `graph` holds the graph columns before the hash with trailing whitespace
 * trimmed (e.g. `'| *'`, `'* |'`, `'*'`).
 *
 * @param {string} text
 * @returns {Array<{graph:string, hash:string, date:string, author:string,
 *   decorations:string[], subject:string}>}
 */
function parseGitGraphLog(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const entries = [];
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    if (!line) continue;
    const sepIndex = line.indexOf(FIELD_SEPARATOR);
    if (sepIndex === -1) continue;

    const before = line.slice(0, sepIndex);
    const hashMatch = HASH_TAIL_RE.exec(before);
    if (!hashMatch) continue;

    const fields = line.slice(sepIndex + 1).split(FIELD_SEPARATOR);
    if (fields.length < 4) continue;

    entries.push({
      graph: before.slice(0, hashMatch.index).trimEnd(),
      hash: hashMatch[1],
      date: fields[0],
      author: fields[1],
      decorations: parseDecorations(fields[2]),
      subject: fields.slice(3).join(FIELD_SEPARATOR),
    });
  }

  return entries;
}

/**
 * Classify a single decoration string for UI rendering.
 *
 * `remotes` lists remote names used to recognise short remote decorations
 * (`origin/master`) because git `%d` does not distinguish them from local
 * branch names containing a slash (`feature/x`). Defaults to `['origin']`.
 *
 * @param {string} decoration
 * @param {string[]} [remotes]
 * @returns {{type:'head'|'local'|'remote'|'tag'|'other', name:string}}
 */
function branchNameFromDecoration(decoration, remotes = ['origin']) {
  if (typeof decoration !== 'string') return { type: 'other', name: '' };
  const value = decoration.trim();
  if (!value) return { type: 'other', name: '' };

  if (value.startsWith('HEAD -> ')) {
    const name = value.slice('HEAD -> '.length).trim();
    return { type: 'head', name: name || 'HEAD' };
  }
  if (value === 'HEAD') return { type: 'head', name: 'HEAD' };

  if (value.startsWith('tag: ')) {
    return { type: 'tag', name: value.slice('tag: '.length).trim() };
  }
  if (value.startsWith('refs/heads/')) {
    return { type: 'local', name: value.slice('refs/heads/'.length) };
  }
  if (value.startsWith('refs/remotes/')) {
    return { type: 'remote', name: value.slice('refs/remotes/'.length) };
  }
  if (value.startsWith('refs/tags/')) {
    return { type: 'tag', name: value.slice('refs/tags/'.length) };
  }
  if (value.startsWith('refs/')) {
    return { type: 'other', name: value };
  }

  const remoteList = Array.isArray(remotes) ? remotes : [];
  for (const remote of remoteList) {
    if (typeof remote === 'string' && remote.length > 0 && value.startsWith(`${remote}/`)) {
      return { type: 'remote', name: value };
    }
  }

  return { type: 'local', name: value };
}

/**
 * Summarise parsed graph entries for a history header.
 *
 * @param {Array<object>} entries result of `parseGitGraphLog`
 * @returns {{count:number, head:{hash:string, branch:string}|null, authors:string[]}}
 */
function buildGraphSummary(entries) {
  const list = Array.isArray(entries) ? entries : [];
  let head = null;
  const authors = new Set();

  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry.author === 'string' && entry.author) authors.add(entry.author);
    if (head || !Array.isArray(entry.decorations)) continue;

    for (const decoration of entry.decorations) {
      const parsed = branchNameFromDecoration(decoration);
      if (parsed.type === 'head') {
        head = { hash: entry.hash || '', branch: parsed.name };
        break;
      }
    }
  }

  return { count: list.length, head, authors: Array.from(authors) };
}

module.exports = {
  parseGitGraphLog,
  parseDecorations,
  branchNameFromDecoration,
  buildGraphSummary,
};

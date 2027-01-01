/**
 * Pure git merge-conflict marker parser and resolver (v5 M6.1).
 *
 * Recognises standard two-way conflict blocks:
 *
 *   <<<<<<< HEAD
 *   ours
 *   =======
 *   theirs
 *   >>>>>>> feature
 *
 * and diff3 blocks that carry a base section:
 *
 *   <<<<<<< HEAD
 *   ours
 *   ||||||| merged common ancestors
 *   base
 *   =======
 *   theirs
 *   >>>>>>> feature
 *
 * No Node/DOM dependencies — safe in renderer, main and tests.
 *
 * Line numbers are 1-based. `parseConflictMarkers` returns
 * `{ eol, conflicts, malformed }`; each conflict exposes the original line
 * arrays (`oursLines`, `theirsLines`, `baseLines`) plus EOL-joined convenience
 * strings (`ours`, `theirs`, `base`) and `raw` (marker block, markers
 * included). `base`/`baseLines` are empty when there is no diff3 section.
 * Malformed input never throws; it is reported in `malformed` as
 * `{ line, reason }` where `line` is the `<<<<<<<` line that began the broken
 * block. Marker lines outside a conflict block are ignored so Markdown setext
 * heading underlines (`=======`) are not mistaken for malformed markers.
 *
 * @module git-conflict
 */

const CONFLICT_MARKERS = Object.freeze({
  START: '<<<<<<<',
  BASE: '|||||||',
  SEPARATOR: '=======',
  END: '>>>>>>>',
});

const START_RE = /^<{7}(?:\s|$)/;
const BASE_RE = /^\|{7}(?:\s|$)/;
const SEPARATOR_RE = /^={7}$/;
const END_RE = /^>{7}(?:\s|$)/;

const VALID_STRATEGIES = ['ours', 'theirs', 'both'];

function detectEol(content) {
  return content.includes('\r\n') ? '\r\n' : '\n';
}

function extractLabel(line) {
  return line.slice(7).trim();
}

/**
 * Parse all conflict blocks in `content`.
 *
 * @param {string} content file text
 * @returns {{eol:string, conflicts:Array<object>, malformed:Array<{line:number,reason:string}>}}
 */
function parseConflictMarkers(content) {
  /** @type {{eol:string, conflicts:Array<object>, malformed:Array<{line:number,reason:string}>}} */
  const empty = { eol: '\n', conflicts: [], malformed: [] };
  if (typeof content !== 'string' || content.length === 0) return empty;

  const eol = detectEol(content);
  const lines = content.split(/\r?\n/);
  const conflicts = [];
  const malformed = [];

  let candidate = null;
  let state = 'outside'; // outside | ours | base | theirs

  const abort = (reason) => {
    if (candidate) malformed.push({ line: candidate.startLine, reason });
    candidate = null;
    state = 'outside';
  };

  const begin = (lineNo, line) => {
    candidate = {
      startLine: lineNo,
      separatorLine: null,
      baseLine: null,
      endLine: null,
      oursLabel: extractLabel(line),
      theirsLabel: '',
      baseLabel: '',
      oursLines: [],
      theirsLines: [],
      baseLines: [],
    };
    state = 'ours';
  };

  const finish = (lineNo, line) => {
    candidate.endLine = lineNo;
    candidate.theirsLabel = extractLabel(line);
    const rawLines = lines.slice(candidate.startLine - 1, lineNo);
    conflicts.push({
      startLine: candidate.startLine,
      oursStartLine: candidate.startLine + 1,
      baseLine: candidate.baseLine,
      separatorLine: candidate.separatorLine,
      theirsStartLine: candidate.separatorLine + 1,
      endLine: candidate.endLine,
      oursLabel: candidate.oursLabel,
      baseLabel: candidate.baseLabel,
      theirsLabel: candidate.theirsLabel,
      oursLines: candidate.oursLines,
      theirsLines: candidate.theirsLines,
      baseLines: candidate.baseLines,
      ours: candidate.oursLines.join(eol),
      theirs: candidate.theirsLines.join(eol),
      base: candidate.baseLines.join(eol),
      raw: rawLines.join(eol),
    });
    candidate = null;
    state = 'outside';
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;
    const isStart = START_RE.test(line);

    if (state === 'outside') {
      if (isStart) begin(lineNo, line);
      continue;
    }

    if (isStart) {
      abort('Unclosed conflict marker');
      begin(lineNo, line);
      continue;
    }

    if (BASE_RE.test(line)) {
      if (state === 'ours') {
        candidate.baseLine = lineNo;
        candidate.baseLabel = extractLabel(line);
        state = 'base';
      } else {
        abort('Unexpected base marker');
      }
      continue;
    }

    if (SEPARATOR_RE.test(line)) {
      if (state === 'ours' || state === 'base') {
        candidate.separatorLine = lineNo;
        state = 'theirs';
      } else {
        abort('Duplicate separator marker');
      }
      continue;
    }

    if (END_RE.test(line)) {
      if (state === 'theirs') finish(lineNo, line);
      else abort('Missing separator marker');
      continue;
    }

    if (state === 'ours') candidate.oursLines.push(line);
    else if (state === 'base') candidate.baseLines.push(line);
    else candidate.theirsLines.push(line);
  }

  if (candidate) abort('Unclosed conflict marker');

  return { eol, conflicts, malformed };
}

/**
 * True when `content` contains at least one complete conflict block
 * (start, separator and end markers all present).
 *
 * @param {string} content
 * @returns {boolean}
 */
function hasConflictMarkers(content) {
  return parseConflictMarkers(content).conflicts.length > 0;
}

/**
 * Resolve all conflict blocks using `ours`, `theirs` or `both`.
 *
 * Files without conflicts are returned byte-for-byte unchanged. Files with
 * conflicts are rebuilt using the detected EOL. Malformed conflict content
 * throws `Error('Malformed conflict markers')` rather than risking silent
 * data loss; an unknown strategy throws `Error('Invalid strategy: ...')`.
 *
 * @param {string} content
 * @param {'ours'|'theirs'|'both'} strategy
 * @param {{bothSeparator?:string, bothOursFirst?:boolean}} [options]
 * @returns {string}
 */
function resolveConflictMarkers(content, strategy, options = {}) {
  if (!VALID_STRATEGIES.includes(strategy)) {
    throw new Error(`Invalid strategy: ${String(strategy)}`);
  }
  if (typeof content !== 'string') {
    throw new TypeError('content must be a string');
  }

  const parsed = parseConflictMarkers(content);
  if (parsed.malformed.length > 0) {
    throw new Error('Malformed conflict markers');
  }
  if (parsed.conflicts.length === 0) return content;

  const opts = options && typeof options === 'object' ? options : {};
  const bothSeparator = typeof opts.bothSeparator === 'string' ? opts.bothSeparator : '';
  const bothOursFirst = opts.bothOursFirst !== false;
  const separatorLines = bothSeparator.length > 0 ? bothSeparator.split(/\r?\n/) : [];

  const lines = content.split(/\r?\n/);
  const out = [];
  let cursor = 0;

  for (const conflict of parsed.conflicts) {
    const startIdx = conflict.startLine - 1;
    const endIdx = conflict.endLine - 1;
    out.push(...lines.slice(cursor, startIdx));

    let replacement;
    if (strategy === 'ours') {
      replacement = conflict.oursLines;
    } else if (strategy === 'theirs') {
      replacement = conflict.theirsLines;
    } else {
      replacement = bothOursFirst
        ? [...conflict.oursLines, ...separatorLines, ...conflict.theirsLines]
        : [...conflict.theirsLines, ...separatorLines, ...conflict.oursLines];
    }
    out.push(...replacement);
    cursor = endIdx + 1;
  }
  out.push(...lines.slice(cursor));

  return out.join(parsed.eol);
}

/**
 * Aggregate line counts across all parsed conflict blocks.
 *
 * @param {string} content
 * @returns {{count:number, oursLines:number, theirsLines:number, baseLines:number, malformedCount:number}}
 */
function summarizeConflicts(content) {
  const parsed = parseConflictMarkers(content);
  let oursLines = 0;
  let theirsLines = 0;
  let baseLines = 0;
  for (const conflict of parsed.conflicts) {
    oursLines += conflict.oursLines.length;
    theirsLines += conflict.theirsLines.length;
    baseLines += conflict.baseLines.length;
  }
  return {
    count: parsed.conflicts.length,
    oursLines,
    theirsLines,
    baseLines,
    malformedCount: parsed.malformed.length,
  };
}

module.exports = {
  CONFLICT_MARKERS,
  hasConflictMarkers,
  parseConflictMarkers,
  resolveConflictMarkers,
  summarizeConflicts,
};

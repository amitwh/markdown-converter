/**
 * Pure unified-diff parser for the Git panel (v5 M6.1).
 *
 * Splits `git diff` output into per-file blocks and per-hunk records so the
 * UI can render hunk-level "Stage" / "Discard" actions and reconstruct an
 * exact patch for `git apply`.
 *
 * No Node/DOM dependencies — safe in renderer, main and tests.
 *
 * @module git-diff-parser
 */

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/** Parse a hunk header line into line ranges. */
function parseHunkHeader(line) {
  const match = HUNK_HEADER_RE.exec(String(line || ''));
  if (!match) return null;
  return {
    oldStart: Number(match[1]),
    oldLines: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newLines: match[4] === undefined ? 1 : Number(match[4]),
    section: (match[5] || '').trim(),
  };
}

function filePathFromHeader(headerLine) {
  // `diff --git a/old b/new` — take the b/ side (prefer b/... token).
  const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(headerLine || '');
  if (match) return { oldPath: match[1], newPath: match[2] };
  const quoted = /^diff --git "a\/(.+?)" "b\/(.+?)"$/.exec(headerLine || '');
  if (quoted) return { oldPath: quoted[1], newPath: quoted[2] };
  return { oldPath: '', newPath: '' };
}

/**
 * Parse unified diff text into files and hunks.
 *
 * @param {string} diffText
 * @returns {Array<{oldPath:string,newPath:string,path:string,headerLines:string[],
 *   binary:boolean,hunks:Array<{index:number,header:string,lines:string[],
 *   oldStart:number,oldLines:number,newStart:number,newLines:number,section:string}>}>}
 */
function parseUnifiedDiff(diffText) {
  if (typeof diffText !== 'string' || diffText.length === 0) return [];
  const endsWithNewline = diffText.endsWith('\n');
  const lines = diffText.split('\n');
  if (endsWithNewline) lines.pop(); // drop the empty trailing element only

  const files = [];
  let current = null;
  let currentHunk = null;
  let hunkRemaining = null; // { old, new }

  const finishFile = () => {
    if (!current) return;
    currentHunk = null;
    files.push(current);
  };
  const finishHunk = () => {
    if (current && currentHunk) current.hunks.push(currentHunk);
    currentHunk = null;
    hunkRemaining = null;
  };

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      finishHunk();
      finishFile();
      const { oldPath, newPath } = filePathFromHeader(line);
      current = {
        oldPath,
        newPath,
        path: newPath || oldPath,
        headerLines: [line],
        binary: false,
        hunks: [],
      };
      continue;
    }
    if (!current) {
      // Diff without a `diff --git` header (single-file `git diff --no-index`).
      current = {
        oldPath: '',
        newPath: '',
        path: '',
        headerLines: [],
        binary: false,
        hunks: [],
      };
    }
    if (line.startsWith('@@ ')) {
      finishHunk();
      const parsed = parseHunkHeader(line);
      if (!parsed) {
        current.headerLines.push(line);
        continue;
      }
      currentHunk = {
        index: current.hunks.length,
        header: line,
        lines: [],
        ...parsed,
      };
      hunkRemaining = {
        old: parsed.oldLines,
        new: parsed.newLines,
      };
      continue;
    }
    if (currentHunk && hunkRemaining) {
      const tag = line[0];
      if (tag === '\\') {
        // "\ No newline at end of file" belongs to the hunk but consumes none.
        currentHunk.lines.push(line);
        continue;
      }
      if (tag === ' ' || tag === '+' || tag === '-') {
        currentHunk.lines.push(line);
        if (tag === ' ' && hunkRemaining.old > 0 && hunkRemaining.new > 0) {
          hunkRemaining.old -= 1;
          hunkRemaining.new -= 1;
        } else if (tag === '-' && hunkRemaining.old > 0) {
          hunkRemaining.old -= 1;
        } else if (tag === '+' && hunkRemaining.new > 0) {
          hunkRemaining.new -= 1;
        }
        if (hunkRemaining.old <= 0 && hunkRemaining.new <= 0) {
          // Hunk complete; the next expected line is another @@ or file.
          hunkRemaining = null;
        }
        continue;
      }
      // Unexpected non-hunk line ends the active hunk.
      finishHunk();
    }
    if (currentHunk) {
      // Hunk ended by counts but still inside hunk state? closing line.
      finishHunk();
    }
    if (
      line.startsWith('Binary files ') ||
      line.startsWith('GIT binary patch') ||
      line === 'Binary files differ'
    ) {
      current.binary = true;
    }
    current.headerLines.push(line);
    if (line.startsWith('--- ')) {
      current.oldPath = line.slice(4).replace(/^a\//, '');
    } else if (line.startsWith('+++ ')) {
      const next = line.slice(4).replace(/^b\//, '');
      if (next !== '/dev/null') current.newPath = next;
      if (!current.path) current.path = current.newPath || current.oldPath;
    }
  }
  finishHunk();
  finishFile();
  return files;
}

/**
 * Reconstruct a patch fragment for one hunk (file headers + hunk).
 * @param {object} file parsed file entry
 * @param {object} hunk parsed hunk entry
 * @returns {string}
 */
function buildHunkPatch(file, hunk) {
  if (!file || !hunk) return '';
  const header = Array.isArray(file.headerLines) ? file.headerLines : [];
  const lines = [...header, hunk.header, ...(Array.isArray(hunk.lines) ? hunk.lines : [])];
  // Trailing empty header lines can come from blank separators; drop only
  // trailing blanks after the final hunk line.
  while (lines.length > 0 && lines[lines.length - 1] === '' && hunk.lines.length === 0) {
    lines.pop();
  }
  return `${lines.join('\n')}\n`;
}

/** Count added/removed lines for a hunk. */
function hunkStats(hunk) {
  let additions = 0;
  let deletions = 0;
  for (const line of (hunk && hunk.lines) || []) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }
  return { additions, deletions };
}

module.exports = { parseUnifiedDiff, parseHunkHeader, buildHunkPatch, hunkStats };

/**
 * Pure Markdown block helpers for Phase 3 rich editing:
 * GFM task-list scanning/toggling, table emission and callout blocks.
 *
 * No DOM access; consumed by the renderer and unit tests.
 */

// GFM task list item: up to 3 leading spaces, bullet or ordered marker,
// one or more spaces, then [ ], [x] or [X] followed by whitespace or EOL.
const TASK_ITEM_RE = /^( {0,3})([-*+]|\d{1,9}[.)])( +)\[([ xX])\](?:\s|$)/;

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

const CALLOUT_TYPES = Object.freeze(['note', 'tip', 'warning', 'danger', 'info']);
const TABLE_ALIGNMENTS = Object.freeze(['left', 'center', 'right']);
const ALIGNMENT_SEPARATORS = Object.freeze({
  left: ':---',
  center: ':---:',
  right: '---:',
});

/**
 * Parse a fenced-code marker line (0-3 spaces, ``` or ~~~, optional info).
 * @param {string} line
 * @returns {{char: string, len: number, rest: string}|null}
 */
function parseFenceLine(line) {
  const match = FENCE_RE.exec(line);
  if (!match) return null;
  return { char: match[1][0], len: match[1].length, rest: match[2] };
}

/**
 * Iterate lines while preserving each line's 0-based start offset for both
 * LF and CRLF input. Trailing `\r` is excluded from the line content/offset.
 * @param {string} markdown
 * @param {(line: string, start: number, index: number) => void} callback
 */
function forEachLine(markdown, callback) {
  let start = 0;
  let index = 0;
  const length = markdown.length;
  while (start <= length) {
    const newline = markdown.indexOf('\n', start);
    if (newline === -1) {
      callback(markdown.slice(start), start, index);
      break;
    }
    let end = newline;
    if (end > start && markdown[end - 1] === '\r') end -= 1;
    callback(markdown.slice(start, end), start, index);
    start = newline + 1;
    index += 1;
  }
}

/**
 * Find GFM task list items, skipping fenced code blocks and indented code.
 * @param {string} markdown
 * @returns {Array<{line: number, checked: boolean, checkboxOffset: number}>}
 */
function findTaskListLines(markdown) {
  if (typeof markdown !== 'string' || !markdown) return [];
  const tasks = [];
  let fence = null;

  forEachLine(markdown, (line, _start, index) => {
    if (fence) {
      const match = parseFenceLine(line);
      if (
        match &&
        match.char === fence.char &&
        match.len >= fence.len &&
        match.rest.trim() === ''
      ) {
        fence = null;
      }
      return;
    }

    const fenceLine = parseFenceLine(line);
    if (fenceLine) {
      fence = { char: fenceLine.char, len: fenceLine.len };
      return;
    }

    // Four or more leading spaces form an indented code block.
    if (/^ {4,}/.test(line)) return;

    const match = TASK_ITEM_RE.exec(line);
    if (!match) return;
    tasks.push({
      line: index,
      checked: match[4] !== ' ',
      checkboxOffset: match[1].length + match[2].length + match[3].length,
    });
  });

  return tasks;
}

/**
 * Document start offset of a 0-based line index (LF or CRLF aware).
 * @param {string} markdown
 * @param {number} targetLine
 * @returns {number}
 */
function getLineStartOffset(markdown, targetLine) {
  let start = 0;
  let index = 0;
  while (index < targetLine) {
    const newline = markdown.indexOf('\n', start);
    if (newline === -1) return start;
    start = newline + 1;
    index += 1;
  }
  return start;
}

/**
 * Build a CodeMirror change object toggling the Nth task list item.
 * @param {string} markdown
 * @param {number} taskOrdinal 0-based index into findTaskListLines()
 * @returns {{from: number, to: number, insert: string}|null}
 */
function getTaskToggleEdit(markdown, taskOrdinal) {
  if (typeof markdown !== 'string') return null;
  if (!Number.isInteger(taskOrdinal) || taskOrdinal < 0) return null;
  const tasks = findTaskListLines(markdown);
  if (taskOrdinal >= tasks.length) return null;

  const task = tasks[taskOrdinal];
  const lineStart = getLineStartOffset(markdown, task.line);
  const from = lineStart + task.checkboxOffset + 1;
  return {
    from,
    to: from + 1,
    insert: task.checked ? ' ' : 'x',
  };
}

/**
 * Return markdown with the Nth task list item toggled. Invalid ordinals
 * return the original markdown unchanged.
 * @param {string} markdown
 * @param {number} taskOrdinal
 * @returns {string}
 */
function toggleTaskListItem(markdown, taskOrdinal) {
  const edit = getTaskToggleEdit(markdown, taskOrdinal);
  if (!edit) return markdown;
  return markdown.slice(0, edit.from) + edit.insert + markdown.slice(edit.to);
}

/**
 * Normalise one table cell: trim, convert newlines to <br>, escape pipes.
 * @param {unknown} value
 * @returns {string}
 */
function normalizeTableCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return text
    .trim()
    .replace(/\r\n|\r|\n/g, '<br>')
    .replace(/\|/g, '\\|');
}

/**
 * Build a GFM markdown table from a grid of cell values.
 * @param {Array<Array<unknown>>} grid
 * @param {{hasHeader?: boolean, alignment?: 'left'|'center'|'right'}} [options]
 * @returns {string}
 */
function buildMarkdownTable(grid, options = {}) {
  if (!Array.isArray(grid) || grid.length === 0) {
    throw new Error('Table grid must contain at least one row');
  }
  const { hasHeader = true, alignment = 'left' } = options || {};
  if (!TABLE_ALIGNMENTS.includes(alignment)) {
    throw new Error(`Invalid table alignment: ${alignment}`);
  }

  let colCount = 0;
  for (const row of grid) {
    if (!Array.isArray(row)) {
      throw new Error('Table grid rows must be arrays');
    }
    if (row.length > colCount) colCount = row.length;
  }
  if (colCount === 0) {
    throw new Error('Table grid must contain at least one column');
  }

  const rows = grid.map((row) => {
    const cells = row.map(normalizeTableCell);
    while (cells.length < colCount) cells.push('');
    return cells;
  });

  const headerRow = hasHeader ? rows[0] : Array.from({ length: colCount }, () => '');
  const bodyRows = hasHeader ? rows.slice(1) : rows;
  const formatRow = (cells) => `| ${cells.join(' | ')} |`;
  const separator = formatRow(
    Array.from({ length: colCount }, () => ALIGNMENT_SEPARATORS[alignment])
  );

  return [formatRow(headerRow), separator, ...bodyRows.map(formatRow)].join('\n');
}

/**
 * Build an admonition block: :::type\ncontent\n:::.
 * @param {string} type note|tip|warning|danger|info (case-insensitive)
 * @param {string} content
 * @returns {string}
 */
function buildCallout(type, content) {
  if (typeof type !== 'string') throw new Error('Invalid callout type');
  const normalized = type.trim().toLowerCase();
  if (!CALLOUT_TYPES.includes(normalized)) {
    throw new Error(`Invalid callout type: ${type}`);
  }
  const text = content === null || content === undefined ? '' : String(content).trim();
  return `:::${normalized}\n${text}\n:::`;
}

module.exports = {
  TASK_ITEM_RE,
  CALLOUT_TYPES,
  TABLE_ALIGNMENTS,
  findTaskListLines,
  getTaskToggleEdit,
  toggleTaskListItem,
  buildMarkdownTable,
  buildCallout,
};

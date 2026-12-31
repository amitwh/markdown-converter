/**
 * Pure Markdown lint engine for v5 (M2.3).
 *
 * Electron-free and browser-reusable: no Node APIs and no DOM access.
 *
 * Masking strategy:
 * - Fenced code blocks (``` / ~~~, up to 3 leading spaces) are masked before
 *   any prose rule runs. Only the unclosed-fence rule (MD003) reports on them.
 * - Inline code spans (matched backtick runs) are masked in-place with spaces
 *   of the same length so reported columns stay aligned with the source line.
 * - Indented code blocks (4+ spaces) are not detected and remain lintable.
 *
 * Known limitations:
 * - MD007 is a deterministic parity heuristic, not a CommonMark emphasis
 *   parser: adjacent asterisk runs are tokenised into `**` markers (runs of
 *   two) and `*` markers (odd remainder), and a line is reported when either
 *   marker count is odd. Inline code, link destinations, autolinks, bare URLs
 *   and escaped `\*` are ignored; runs touching only whitespace (bullets,
 *   thematic breaks, arithmetic) are not counted. Underscore emphasis is not
 *   checked; structurally balanced input such as `*a**b*` can be reported,
 *   nested emphasis with even counts is not reported, and HTML attributes are
 *   not parsed.
 * - MD009 only recognises pipe separator rows composed of `-`, `:`, `|` and
 *   spaces. Rows containing other characters (e.g. `| --x |`) are treated as
 *   table body rows.
 * - MD011 skips pure URL lines, pure markdown link/image lines and reference
 *   link definitions, but does not exempt table rows or headings.
 * - MD013 tracks one contiguous list block; ordered list items and indented
 *   continuation lines stay inside it, while blank lines, unindented
 *   paragraphs, thematic breaks and fenced code end it.
 */

const MD001 = 'MD001-heading-increment';
const MD002 = 'MD002-multiple-h1';
const MD003 = 'MD003-unclosed-code-fence';
const MD004 = 'MD004-trailing-whitespace';
const MD005 = 'MD005-heading-surround';
const MD006 = 'MD006-list-surround';
const MD007 = 'MD007-unclosed-inline-emphasis';
const MD008 = 'MD008-broken-link';
const MD009 = 'MD009-table-separator';
const MD010 = 'MD010-task-list-spacing';
const MD011 = 'MD011-line-too-long';
const MD012 = 'MD012-no-trailing-newline';
const MD013 = 'MD013-list-marker-inconsistent';

const DEFAULT_MAX_LINE_LENGTH = 120;

const LINT_RULES = Object.freeze({
  [MD001]: Object.freeze({
    severity: 'warning',
    title: 'Heading level increment',
    description:
      'Heading levels should increase by at most one level at a time (ATX headings only).',
  }),
  [MD002]: Object.freeze({
    severity: 'warning',
    title: 'Multiple H1 headings',
    description: 'A document should contain only one H1 heading; each extra H1 is reported.',
  }),
  [MD003]: Object.freeze({
    severity: 'error',
    title: 'Unclosed code fence',
    description: 'A fenced code block is opened but never closed before the end of the file.',
  }),
  [MD004]: Object.freeze({
    severity: 'warning',
    title: 'Trailing whitespace',
    description: 'Non-code lines should not end with spaces or tabs.',
  }),
  [MD005]: Object.freeze({
    severity: 'warning',
    title: 'Heading surrounding blank line',
    description: 'ATX headings should be preceded and followed by a blank line.',
  }),
  [MD006]: Object.freeze({
    severity: 'warning',
    title: 'List surrounding blank line',
    description: 'Lists should be separated from adjacent paragraph lines by a blank line.',
  }),
  [MD007]: Object.freeze({
    severity: 'warning',
    title: 'Unbalanced emphasis marker',
    description:
      'A line contains an odd number of asterisk emphasis markers outside code and URLs.',
  }),
  [MD008]: Object.freeze({
    severity: 'warning',
    title: 'Broken link',
    description: 'An inline markdown link has an empty URL.',
  }),
  [MD009]: Object.freeze({
    severity: 'warning',
    title: 'Table separator row',
    description:
      'A GFM pipe table separator row has invalid cells or a different column count than its header.',
  }),
  [MD010]: Object.freeze({
    severity: 'warning',
    title: 'Task list spacing',
    description: 'A task list checkbox should be followed by a space or end of line.',
  }),
  [MD011]: Object.freeze({
    severity: 'info',
    title: 'Line too long',
    description: 'A non-code line exceeds the configured maximum line length.',
  }),
  [MD012]: Object.freeze({
    severity: 'info',
    title: 'Missing trailing newline',
    description: 'A non-empty file should end with a newline.',
  }),
  [MD013]: Object.freeze({
    severity: 'warning',
    title: 'Inconsistent list marker',
    description:
      'Unordered list items at the same indent within a list block should use the same marker.',
  }),
});

/**
 * Coerce the options argument into a normalized shape.
 * @param {object} options
 * @returns {{maxLineLength: number, disabled: Record<string, boolean>}}
 */
function normalizeOptions(options) {
  const opts = options && typeof options === 'object' ? options : {};
  let maxLineLength = DEFAULT_MAX_LINE_LENGTH;
  if (opts.maxLineLength !== undefined) {
    if (typeof opts.maxLineLength === 'number' && Number.isFinite(opts.maxLineLength)) {
      maxLineLength = opts.maxLineLength;
    }
  }
  const disabled = opts.rules && typeof opts.rules === 'object' ? opts.rules : {};
  return { maxLineLength, disabled };
}

/**
 * Split text into line records that preserve exact offsets. The trailing
 * `\r` of a CRLF terminator is excluded from line content and end offset.
 * @param {string} text
 * @returns {Array<{text: string, start: number, end: number, terminator: string}>}
 */
function splitLines(text) {
  const lines = [];
  let start = 0;
  const length = text.length;
  while (start <= length) {
    const newline = text.indexOf('\n', start);
    if (newline === -1) {
      lines.push({ text: text.slice(start, length), start, end: length, terminator: '' });
      break;
    }
    let end = newline;
    let terminator = '\n';
    if (end > start && text[end - 1] === '\r') {
      end -= 1;
      terminator = '\r\n';
    }
    lines.push({ text: text.slice(start, end), start, end, terminator });
    start = newline + 1;
  }
  return lines;
}

/**
 * Detect the newline style used by the first line break in the document.
 * @param {string} text
 * @returns {string}
 */
function detectEol(text) {
  const index = text.indexOf('\n');
  return index > 0 && text[index - 1] === '\r' ? '\r\n' : '\n';
}

/**
 * Count leading spaces/tabs.
 * @param {string} line
 * @returns {number}
 */
function leadingWhitespaceLength(line) {
  const match = /^[ \t]*/.exec(line);
  return match ? match[0].length : 0;
}

/**
 * Identify fenced code lines (fence markers and their contents) and detect an
 * unclosed fence at EOF.
 * @param {Array<{text: string}>} lines
 * @returns {{code: boolean[], unclosed: ({lineIndex: number, indent: number}|null)}}
 */
function analyzeFences(lines) {
  const code = new Array(lines.length).fill(false);
  let open = null;

  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i].text;
    if (!open) {
      const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
      if (match) {
        const fence = match[1];
        const rest = match[2];
        // CommonMark: a backtick fence info string may not contain backticks.
        if (!(fence[0] === '`' && rest.includes('`'))) {
          open = {
            char: fence[0],
            len: fence.length,
            lineIndex: i,
            indent: leadingWhitespaceLength(text),
          };
          code[i] = true;
        }
      }
    } else {
      code[i] = true;
      const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text);
      if (match && match[1][0] === open.char && match[1].length >= open.len) {
        open = null;
      }
    }
  }

  return { code, unclosed: open };
}

/**
 * Whether a character position is preceded by an odd number of backslashes.
 * @param {string} text
 * @param {number} index
 * @returns {boolean}
 */
function isEscapedAt(text, index) {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) count += 1;
  return count % 2 === 1;
}

/**
 * Replace matched spans with equal-length runs of spaces so column offsets
 * remain valid.
 * @param {string} line
 * @param {RegExp[]} regexes
 * @returns {string}
 */
function maskPatterns(line, regexes) {
  let result = line;
  for (const regex of regexes) {
    result = result.replace(regex, (match) => ' '.repeat(match.length));
  }
  return result;
}

/**
 * Mask inline code spans (matched backtick runs) with spaces.
 * @param {string} line
 * @returns {string}
 */
function maskInlineCode(line) {
  const chars = line.split('');
  let i = 0;
  while (i < line.length) {
    if (line[i] === '`' && !isEscapedAt(line, i)) {
      let run = 0;
      while (line[i + run] === '`') run += 1;
      let j = i + run;
      let close = -1;
      while (j < line.length) {
        if (line[j] === '`') {
          let closeRun = 0;
          while (line[j + closeRun] === '`') closeRun += 1;
          if (closeRun === run) {
            close = j;
            break;
          }
          j += closeRun;
        } else {
          j += 1;
        }
      }
      if (close !== -1) {
        for (let k = i; k < close + run; k += 1) chars[k] = ' ';
        i = close + run;
        continue;
      }
      i += run;
      continue;
    }
    i += 1;
  }
  return chars.join('');
}

/**
 * Mask escaped asterisks (`\*` preceded by an odd backslash run).
 * @param {string} line
 * @returns {string}
 */
function maskEscapedStars(line) {
  const chars = line.split('');
  let i = 0;
  while (i < line.length) {
    if (line[i] === '\\') {
      let run = 0;
      while (line[i + run] === '\\') run += 1;
      if (run % 2 === 1 && line[i + run] === '*') {
        chars[i + run - 1] = ' ';
        chars[i + run] = ' ';
      }
      i += run;
    } else {
      i += 1;
    }
  }
  return chars.join('');
}

/**
 * Analyze asterisk emphasis markers on a (code-masked) line. Only runs that
 * touch a non-whitespace character are considered emphasis candidates, which
 * naturally ignores bullets (`* item`), thematic breaks and arithmetic (`a * b`).
 * Each run is tokenised as floor(len / 2) `**` markers plus len % 2 `*` markers.
 * @param {string} line
 * @returns {{doubleCount: number, singleCount: number, firstIndex: number}}
 */
function analyzeAsterisks(line) {
  let doubleCount = 0;
  let singleCount = 0;
  let firstIndex = -1;
  let i = 0;
  while (i < line.length) {
    if (line[i] !== '*') {
      i += 1;
      continue;
    }
    const start = i;
    while (i < line.length && line[i] === '*') i += 1;
    const len = i - start;
    const left = start > 0 ? line[start - 1] : '';
    const right = i < line.length ? line[i] : '';
    const adjacent = (left !== '' && !/\s/.test(left)) || (right !== '' && !/\s/.test(right));
    if (adjacent) {
      doubleCount += Math.floor(len / 2);
      singleCount += len % 2;
      if (firstIndex === -1) firstIndex = start;
    }
  }
  return { doubleCount, singleCount, firstIndex };
}

const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;
const THEMATIC_BREAK_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const UNORDERED_ITEM_RE = /^([ \t]*)([-*+])([ \t]+)(?=\S|$)/;
const LIST_ITEM_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(?=\S|$)/;
const TASK_ITEM_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)\[([ xX])\](?=\S)/;
const PURE_URL_LINE_RE = /^<?(?:https?:\/\/|ftp:\/\/|mailto:)[^\s>]*>?$/i;
const PURE_LINK_LINE_RE = /^!?\[[^\]]*\]\([^)]*\)$/;
const REF_DEF_LINE_RE = /^\[[^\]]+\]:\s+\S+$/;

/**
 * Parse an ATX heading line.
 * @param {string} line
 * @returns {{level: number, indent: number}|null}
 */
function parseHeading(line) {
  const match = HEADING_RE.exec(line);
  if (!match) return null;
  return { level: match[1].length, indent: leadingWhitespaceLength(line) };
}

/**
 * Whether a line is a list item (ordered or unordered), excluding thematic breaks.
 * @param {string} line
 * @returns {boolean}
 */
function isListItemLine(line) {
  if (THEMATIC_BREAK_RE.test(line)) return false;
  return LIST_ITEM_RE.test(line);
}

/**
 * Conservative paragraph-line test used by MD006: unindented, non-heading,
 * non-list, non-thematic-break content.
 * @param {string} line
 * @returns {boolean}
 */
function isParagraphLine(line) {
  if (!/^\S/.test(line)) return false;
  if (THEMATIC_BREAK_RE.test(line)) return false;
  if (HEADING_RE.test(line)) return false;
  if (LIST_ITEM_RE.test(line)) return false;
  return true;
}

/**
 * Split a GFM table row into trimmed cells, honouring leading/trailing pipes
 * and escaped pipes.
 * @param {string} row
 * @returns {string[]}
 */
function splitTableCells(row) {
  let text = row.replace(/\\\|/g, '\u0000').trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  return text.split('|').map((cell) => cell.trim());
}

/**
 * Whether a line looks like a table separator row.
 * @param {string} line
 * @returns {boolean}
 */
function isSeparatorLike(line) {
  return (
    line.includes('|') && line.includes('-') && line.trim() !== '' && /^[ \t|:\-]+$/.test(line)
  );
}

/**
 * Width of leading indentation (tabs count as four columns).
 * @param {string} indent
 * @returns {number}
 */
function indentWidth(indent) {
  let width = 0;
  for (const char of indent) width += char === '\t' ? 4 : 1;
  return width;
}

/**
 * Human-readable message for an issue rule. Keeps issue creation terse.
 * @param {object} collector
 * @param {string} ruleId
 * @param {object} fields
 */
function addIssue(collector, ruleId, fields) {
  if (collector.disabled[ruleId] === false) return;
  const meta = LINT_RULES[ruleId];
  const issue = {
    rule: ruleId,
    severity: meta.severity,
    message: fields.message,
    line: fields.line,
    column: fields.column,
    endLine: fields.endLine === undefined ? fields.line : fields.endLine,
  };
  if (fields.fix) issue.fix = fields.fix;
  collector.issues.push(issue);
}

/**
 * Run every rule over the parsed document.
 * @param {string} text
 * @param {Array<{text: string, start: number, end: number, terminator: string}>} lines
 * @param {boolean[]} code
 * @param {({lineIndex: number, indent: number}|null)} unclosed
 * @param {number} maxLineLength
 * @param {Record<string, boolean>} disabled
 * @returns {Array<object>}
 */
function collectIssues(text, lines, code, unclosed, maxLineLength, disabled) {
  const collector = { issues: [], disabled };
  const lastIndex = lines.length - 1;
  const eol = detectEol(text);

  const masked = lines.map((line, index) =>
    code[index] ? ' '.repeat(line.text.length) : maskInlineCode(line.text)
  );

  const isBlank = (index) => lines[index].text.trim() === '';

  // MD003 — unclosed code fence.
  if (unclosed) {
    addIssue(collector, MD003, {
      message: 'Code fence is opened but never closed before end of file',
      line: unclosed.lineIndex + 1,
      column: unclosed.indent + 1,
    });
  }

  // MD001 / MD002 — heading increment and multiple H1.
  let previousHeadingLevel = null;
  let firstH1Line = null;
  for (let i = 0; i < lines.length; i += 1) {
    if (code[i]) continue;
    const heading = parseHeading(lines[i].text);
    if (!heading) continue;

    if (previousHeadingLevel !== null && heading.level > previousHeadingLevel + 1) {
      addIssue(collector, MD001, {
        message: `Heading level jumps from H${previousHeadingLevel} to H${heading.level}`,
        line: i + 1,
        column: heading.indent + 1,
      });
    }
    previousHeadingLevel = heading.level;

    if (heading.level === 1) {
      if (firstH1Line === null) {
        firstH1Line = i + 1;
      } else {
        addIssue(collector, MD002, {
          message: `Document has more than one H1 heading (first at line ${firstH1Line})`,
          line: i + 1,
          column: heading.indent + 1,
        });
      }
    }
  }

  // MD004 — trailing whitespace on non-code lines.
  for (let i = 0; i < lines.length; i += 1) {
    if (code[i]) continue;
    const line = lines[i];
    const match = /[ \t]+$/.exec(line.text);
    if (!match) continue;
    addIssue(collector, MD004, {
      message: 'Line has trailing whitespace',
      line: i + 1,
      column: match.index + 1,
      fix: {
        start: line.start + match.index,
        end: line.start + line.text.length,
        replacement: '',
      },
    });
  }

  // MD005 — heading surrounding blank lines.
  for (let i = 0; i < lines.length; i += 1) {
    if (code[i]) continue;
    const line = lines[i];
    const heading = parseHeading(line.text);
    if (!heading) continue;

    if (i > 0 && !isBlank(i - 1)) {
      addIssue(collector, MD005, {
        message: 'Heading should be preceded by a blank line',
        line: i + 1,
        column: heading.indent + 1,
        fix: {
          start: line.start,
          end: line.start,
          replacement: line.terminator || eol,
        },
      });
    }

    if (i < lastIndex && !isBlank(i + 1)) {
      addIssue(collector, MD005, {
        message: 'Heading should be followed by a blank line',
        line: i + 1,
        column: line.text.length + 1,
        fix: {
          start: line.end,
          end: line.end,
          replacement: line.terminator || eol,
        },
      });
    }
  }

  // MD006 — list surrounding blank lines.
  for (let i = 0; i < lines.length; i += 1) {
    if (code[i]) continue;
    const line = lines[i];
    if (!isListItemLine(line.text)) continue;

    const previousIsList = i > 0 && !code[i - 1] && isListItemLine(lines[i - 1].text);
    const nextIsList = i + 1 < lines.length && !code[i + 1] && isListItemLine(lines[i + 1].text);

    if (
      !previousIsList &&
      i > 0 &&
      !code[i - 1] &&
      !isBlank(i - 1) &&
      isParagraphLine(lines[i - 1].text)
    ) {
      addIssue(collector, MD006, {
        message: 'List should be preceded by a blank line',
        line: i + 1,
        column: leadingWhitespaceLength(line.text) + 1,
      });
    }

    if (
      !nextIsList &&
      i + 1 < lines.length &&
      !code[i + 1] &&
      !isBlank(i + 1) &&
      isParagraphLine(lines[i + 1].text)
    ) {
      addIssue(collector, MD006, {
        message: 'List should be followed by a blank line',
        line: i + 1,
        column: line.text.length + 1,
      });
    }
  }

  // MD007 — unbalanced inline emphasis (deterministic parity heuristic).
  for (let i = 0; i < lines.length; i += 1) {
    if (code[i]) continue;
    let analysisLine = maskPatterns(masked[i], [
      /\]\([^)\n]*\)/g,
      /<[^>\n]*>/g,
      /(?:https?|ftp):\/\/[^\s<>()]+/gi,
      /mailto:[^\s<>()]+/gi,
    ]);
    analysisLine = maskEscapedStars(analysisLine);
    const { doubleCount, singleCount, firstIndex } = analyzeAsterisks(analysisLine);
    if (doubleCount % 2 === 1 || singleCount % 2 === 1) {
      addIssue(collector, MD007, {
        message: 'Unbalanced emphasis markers (odd number of asterisk markers)',
        line: i + 1,
        column: firstIndex + 1,
      });
    }
  }

  // MD008 — inline link with an empty URL.
  for (let i = 0; i < lines.length; i += 1) {
    if (code[i]) continue;
    const lineText = masked[i];
    const linkRe = /\[[^\]\n]*\]\(\s*\)/g;
    let match;
    while ((match = linkRe.exec(lineText)) !== null) {
      if (isEscapedAt(lineText, match.index)) continue;
      addIssue(collector, MD008, {
        message: 'Link has an empty URL',
        line: i + 1,
        column: match.index + 1,
      });
    }
  }

  // MD009 — GFM pipe table separator row.
  for (let i = 1; i < lines.length; i += 1) {
    if (code[i] || code[i - 1]) continue;
    const current = masked[i];
    const previous = masked[i - 1];
    if (!isSeparatorLike(current)) continue;
    if (!previous.includes('|') || previous.trim() === '') continue;
    if (isSeparatorLike(previous)) continue;

    const separatorCells = splitTableCells(current);
    const headerCells = splitTableCells(previous);
    const problems = [];

    if (separatorCells.length !== headerCells.length) {
      problems.push(
        `Table separator has ${separatorCells.length} columns but the header has ${headerCells.length}`
      );
    }
    const invalidIndex = separatorCells.findIndex((cell) => !/^:?-+:?$/.test(cell));
    if (invalidIndex !== -1) {
      problems.push(`Table separator cell ${invalidIndex + 1} has invalid dashes`);
    }
    if (problems.length > 0) {
      addIssue(collector, MD009, {
        message: problems.join('; '),
        line: i + 1,
        column: 1,
      });
    }
  }

  // MD010 — task list checkbox spacing.
  for (let i = 0; i < lines.length; i += 1) {
    if (code[i]) continue;
    const line = lines[i];
    const match = TASK_ITEM_RE.exec(line.text);
    if (!match) continue;
    const insertOffset = line.start + match[0].length;
    addIssue(collector, MD010, {
      message: 'Task list item should have a space after the checkbox',
      line: i + 1,
      column: match[0].length + 1,
      fix: {
        start: insertOffset,
        end: insertOffset,
        replacement: ' ',
      },
    });
  }

  // MD011 — line too long (non-code lines; pure URLs/links skipped).
  if (maxLineLength > 0) {
    for (let i = 0; i < lines.length; i += 1) {
      if (code[i]) continue;
      const line = lines[i];
      const length = line.text.length;
      if (length <= maxLineLength) continue;
      const trimmed = line.text.trim();
      if (
        PURE_URL_LINE_RE.test(trimmed) ||
        PURE_LINK_LINE_RE.test(trimmed) ||
        REF_DEF_LINE_RE.test(trimmed)
      ) {
        continue;
      }
      addIssue(collector, MD011, {
        message: `Line length ${length} exceeds maximum ${maxLineLength}`,
        line: i + 1,
        column: 1,
      });
    }
  }

  // MD012 — missing trailing newline.
  if (text.length > 0 && !text.endsWith('\n')) {
    const lastLine = lines[lastIndex];
    addIssue(collector, MD012, {
      message: 'File should end with a newline',
      line: lines.length,
      column: lastLine.text.length + 1,
      fix: {
        start: text.length,
        end: text.length,
        replacement: eol,
      },
    });
  }

  // MD013 — inconsistent unordered list markers within a contiguous block.
  let blockMarkers = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (code[i] || THEMATIC_BREAK_RE.test(line.text)) {
      blockMarkers = null;
      continue;
    }
    const match = UNORDERED_ITEM_RE.exec(line.text);
    if (match) {
      if (!blockMarkers) blockMarkers = new Map();
      const indent = match[1];
      const marker = match[2];
      const key = indentWidth(indent);
      if (!blockMarkers.has(key)) {
        blockMarkers.set(key, { marker, reported: false });
        continue;
      }
      const canonical = blockMarkers.get(key);
      if (marker !== canonical.marker && !canonical.reported) {
        canonical.reported = true;
        const markerOffset = line.start + indent.length;
        addIssue(collector, MD013, {
          message: `Unordered list marker '${marker}' does not match '${canonical.marker}'`,
          line: i + 1,
          column: indent.length + 1,
          fix: {
            start: markerOffset,
            end: markerOffset + 1,
            replacement: canonical.marker,
          },
        });
      }
      continue;
    }
    // Ordered items and indented continuation lines stay within the same block.
    if (LIST_ITEM_RE.test(line.text) || /^[ \t]+\S/.test(line.text)) {
      continue;
    }
    blockMarkers = null;
  }

  return collector.issues;
}

/**
 * Compare issues deterministically by line, column, then rule id.
 * @param {object} a
 * @param {object} b
 * @returns {number}
 */
function compareIssues(a, b) {
  if (a.line !== b.line) return a.line - b.line;
  if (a.column !== b.column) return a.column - b.column;
  if (a.rule < b.rule) return -1;
  if (a.rule > b.rule) return 1;
  return 0;
}

/**
 * Summarize issues by severity.
 * @param {Array<object>} issues
 * @returns {{errors: number, warnings: number, infos: number, total: number}}
 */
function lintSummary(issues) {
  const list = Array.isArray(issues) ? issues : [];
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const issue of list) {
    if (!issue || typeof issue !== 'object') continue;
    if (issue.severity === 'error') errors += 1;
    else if (issue.severity === 'warning') warnings += 1;
    else if (issue.severity === 'info') infos += 1;
  }
  return { errors, warnings, infos, total: errors + warnings + infos };
}

/**
 * Lint a Markdown document.
 *
 * @param {string} input Markdown source; non-string values are treated as ''.
 * @param {object} [options]
 * @param {number} [options.maxLineLength=120] Maximum non-code line length; 0 disables MD011.
 * @param {Record<string, boolean>} [options.rules] Set a rule id to false to disable it.
 * @returns {{issues: Array<object>, summary: {errors: number, warnings: number, infos: number, total: number}}}
 */
function lintMarkdown(input, options = {}) {
  const text = typeof input === 'string' ? input : '';
  const { maxLineLength, disabled } = normalizeOptions(options);
  if (text.length === 0) {
    return { issues: [], summary: lintSummary([]) };
  }

  const lines = splitLines(text);
  const { code, unclosed } = analyzeFences(lines);
  const issues = collectIssues(text, lines, code, unclosed, maxLineLength, disabled);
  issues.sort(compareIssues);
  return { issues, summary: lintSummary(issues) };
}

/**
 * Apply a single issue fix using its exact character offsets. Returns a new
 * string; invalid offsets or a malformed fix return the original text unchanged.
 *
 * @param {string} text
 * @param {{fix?: {start: number, end: number, replacement: string}}} issue
 * @returns {string}
 */
function applyLintFix(text, issue) {
  if (typeof text !== 'string' || !issue || typeof issue !== 'object' || !issue.fix) {
    return text;
  }
  const { start, end, replacement } = issue.fix;
  if (!Number.isInteger(start) || !Number.isInteger(end) || typeof replacement !== 'string') {
    return text;
  }
  if (start < 0 || end < start || end > text.length) {
    return text;
  }
  return text.slice(0, start) + replacement + text.slice(end);
}

module.exports = { lintMarkdown, applyLintFix, lintSummary, LINT_RULES };

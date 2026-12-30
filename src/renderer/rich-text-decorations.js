/**
 * Live rich text styling for the CodeMirror 6 editor.
 *
 * `findRichSpans(text)` is a pure scanner for the rich inline syntaxes
 * (`==highlight==`, `[text]{.red|color=#hex}`, `~sub~`, `^sup^`, `++underline++`).
 * The exported `richTextDecorations` ViewPlugin decorates only visible ranges,
 * leaving the markdown delimiters visible.
 */

const { Decoration, ViewPlugin } = require('@codemirror/view');
const { RangeSetBuilder } = require('@codemirror/state');
const {
  isValidColorName,
  isValidHexColor,
  normalizeColorSpec,
} = require('../markdown/rich-extensions');

const MAX_RICH_SPANS = 500;

const HIGHLIGHT_AT = /==(?!=)((?:(?!==)[^\n])+?)==(?!=)/y;
const COLOR_AT = /\[([^\[\]\n]+)\]\{([^{}\n]+)\}/y;
const SUB_AT = /~(?!~)([^~\n]+?)~(?!~)/y;
const SUP_AT = /\^(?!\^)([^\^\n]+?)\^(?!\^)/y;
const UNDERLINE_AT = /\+\+([^+\n]+?)\+\+/y;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function parseFenceLine(line) {
  const match = FENCE_RE.exec(line);
  if (!match) return null;
  return { char: match[1][0], len: match[1].length, rest: match[2] };
}

/**
 * Find a closing backtick run of exactly `count` backticks on the same line.
 * @returns {number} index of the closing run, or -1
 */
function findClosingBackticks(line, start, count) {
  let i = start;
  while (i < line.length) {
    if (line[i] !== '`') {
      i++;
      continue;
    }
    let run = 1;
    while (line[i + run] === '`') run++;
    if (run === count) return i;
    i += run;
  }
  return -1;
}

function scanLineSpans(line, offset, spans) {
  let pos = 0;
  while (pos < line.length && spans.length < MAX_RICH_SPANS) {
    const ch = line[pos];

    if (ch === '\\') {
      pos += 2;
      continue;
    }

    if (ch === '`') {
      let ticks = 1;
      while (line[pos + ticks] === '`') ticks++;
      const close = findClosingBackticks(line, pos + ticks, ticks);
      if (close !== -1) {
        pos = close + ticks;
      } else {
        pos += ticks;
      }
      continue;
    }

    if (ch === '=') {
      // Delimiter runs adjacent to another '=' (===, ====) are not highlights.
      if (pos > 0 && line[pos - 1] === '=') {
        pos++;
        continue;
      }
      HIGHLIGHT_AT.lastIndex = pos;
      const match = HIGHLIGHT_AT.exec(line);
      if (match) {
        spans.push({
          from: offset + pos,
          to: offset + pos + match[0].length,
          type: 'highlight',
        });
        pos += match[0].length;
        continue;
      }
      pos++;
      continue;
    }

    if (ch === '[') {
      COLOR_AT.lastIndex = pos;
      const match = COLOR_AT.exec(line);
      if (match) {
        const spec = normalizeColorSpec(match[2]);
        if (spec) {
          spans.push({
            from: offset + pos,
            to: offset + pos + match[0].length,
            type: 'color',
            color: spec.name || spec.hex,
          });
          pos += match[0].length;
          continue;
        }
      }
      pos++;
      continue;
    }

    if (ch === '+') {
      UNDERLINE_AT.lastIndex = pos;
      const match = UNDERLINE_AT.exec(line);
      if (match) {
        spans.push({
          from: offset + pos,
          to: offset + pos + match[0].length,
          type: 'underline',
        });
        pos += match[0].length;
        continue;
      }
      pos++;
      continue;
    }

    if (ch === '^') {
      SUP_AT.lastIndex = pos;
      const match = SUP_AT.exec(line);
      if (match) {
        spans.push({
          from: offset + pos,
          to: offset + pos + match[0].length,
          type: 'sup',
        });
        pos += match[0].length;
        continue;
      }
      pos++;
      continue;
    }

    if (ch === '~') {
      // Do not start subscript inside a GFM strikethrough (~~text~~) run.
      if (pos > 0 && line[pos - 1] === '~') {
        pos++;
        continue;
      }
      SUB_AT.lastIndex = pos;
      const match = SUB_AT.exec(line);
      if (match) {
        spans.push({
          from: offset + pos,
          to: offset + pos + match[0].length,
          type: 'sub',
        });
        pos += match[0].length;
        continue;
      }
      pos++;
      continue;
    }

    pos++;
  }
}

/**
 * Find rich text spans in markdown text.
 *
 * Fenced code blocks (``` or ~~~), inline code spans, escaped characters and
 * malformed/unclosed constructs are skipped. Offsets cover the full construct
 * (including delimiters) as character indices into `text`.
 *
 * @param {string} text
 * @returns {Array<{from: number, to: number, type: string, color?: string}>}
 */
function findRichSpans(text) {
  if (typeof text !== 'string' || !text) return [];
  const spans = [];
  const lines = text.split('\n');
  let offset = 0;
  let fence = null;

  for (const line of lines) {
    if (spans.length >= MAX_RICH_SPANS) break;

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
      offset += line.length + 1;
      continue;
    }

    const fenceLine = parseFenceLine(line);
    if (fenceLine) {
      fence = { char: fenceLine.char, len: fenceLine.len };
      offset += line.length + 1;
      continue;
    }

    scanLineSpans(line, offset, spans);
    offset += line.length + 1;
  }

  return spans;
}

/**
 * Fence state entering a 1-based document line (for viewport-limited scanning).
 */
function fenceStateBefore(doc, lineNumber) {
  let fence = null;
  for (let n = 1; n < lineNumber; n++) {
    const line = doc.line(n).text;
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
    } else {
      const fenceLine = parseFenceLine(line);
      if (fenceLine) fence = { char: fenceLine.char, len: fenceLine.len };
    }
  }
  return fence;
}

/**
 * Content range inside a full-construct span (delimiters stay undecorated).
 */
function getInnerRange(lineText, span) {
  if (span.type === 'highlight' || span.type === 'underline') {
    return { from: span.from + 2, to: span.to - 2 };
  }
  if (span.type === 'sub' || span.type === 'sup') {
    return { from: span.from + 1, to: span.to - 1 };
  }
  if (span.type === 'color') {
    const closeIdx = lineText.indexOf(']{', span.from);
    if (closeIdx > span.from + 1 && closeIdx < span.to) {
      return { from: span.from + 1, to: closeIdx };
    }
  }
  return null;
}

const highlightMark = Decoration.mark({ class: 'cm-rich-highlight' });
const subMark = Decoration.mark({ class: 'cm-rich-sub' });
const supMark = Decoration.mark({ class: 'cm-rich-sup' });
const underlineMark = Decoration.mark({ class: 'cm-rich-underline' });

function decorationForSpan(span) {
  switch (span.type) {
    case 'highlight':
      return highlightMark;
    case 'sub':
      return subMark;
    case 'sup':
      return supMark;
    case 'underline':
      return underlineMark;
    case 'color': {
      const color = typeof span.color === 'string' ? span.color.toLowerCase() : '';
      if (isValidColorName(color)) {
        return Decoration.mark({ class: `cm-rich-color cm-rich-color-${color}` });
      }
      if (isValidHexColor(span.color)) {
        return Decoration.mark({
          class: 'cm-rich-color cm-rich-color-custom',
          attributes: { style: `color:${color}` },
        });
      }
      return null;
    }
    default:
      return null;
  }
}

function buildRichDecorations(view) {
  const builder = new RangeSetBuilder();
  const doc = view.state.doc;

  for (const range of view.visibleRanges) {
    const startLine = doc.lineAt(range.from).number;
    const endLine = doc.lineAt(range.to).number;
    let fence = fenceStateBefore(doc, startLine);

    for (let n = startLine; n <= endLine; n++) {
      const line = doc.line(n);

      if (fence) {
        const match = parseFenceLine(line.text);
        if (
          match &&
          match.char === fence.char &&
          match.len >= fence.len &&
          match.rest.trim() === ''
        ) {
          fence = null;
        }
        continue;
      }

      const fenceLine = parseFenceLine(line.text);
      if (fenceLine) {
        fence = { char: fenceLine.char, len: fenceLine.len };
        continue;
      }

      const spans = findRichSpans(line.text);
      for (const span of spans) {
        const inner = getInnerRange(line.text, span);
        if (!inner || inner.to <= inner.from) continue;
        const decoration = decorationForSpan(span);
        if (!decoration) continue;
        builder.add(line.from + inner.from, line.from + inner.to, decoration);
      }
    }
  }

  return builder.finish();
}

const richTextDecorations = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = buildRichDecorations(view);
    }

    update(update) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildRichDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations }
);

module.exports = {
  findRichSpans,
  richTextDecorations,
};

/**
 * Structured document comparison for the Document Compare review mode.
 *
 * Pure main-process module (no Electron imports). File extraction is injected
 * by main.js (`officeToMarkdown` for DOCX/ODT/PPTX/XLSX, `pdfExtractText` with
 * `preserveLines` for PDF) so unit tests can exercise comparison logic with
 * injected extractors and temporary files.
 *
 * Produces:
 *  - paragraph/list/code/blockquote-level changes (LCS on normalized blocks)
 *  - moved blocks and moved top-level sections
 *  - heading additions/removals/changes
 *  - table row and table-cell-level differences
 *  - metadata comparisons (title, pages, words)
 *  - a review plan so accept/reject decisions can merge a revised document
 *  - a Markdown review report (exported by the dialog)
 *
 * @module DocumentCompare
 */

const fs = require('fs');
const path = require('path');

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_BLOCKS_PER_DOC = 4000;
const LCS_CELL_LIMIT = 4_000_000;
const REPORT_SNIPPET_LIMIT = 800;
const IST_OFFSET_MINUTES = 330;

const MARKDOWN_EXTS = new Set(['.md', '.markdown', '.mdown', '.mkd']);
const TEXT_EXTS = new Set([
  '.txt',
  '.text',
  '.log',
  '.csv',
  '.tsv',
  '.json',
  '.xml',
  '.yml',
  '.yaml',
  '.rst',
  '.adoc',
  '.org',
]);
const OFFICE_EXTS = new Set(['.docx', '.odt', '.pptx', '.xlsx', '.ods', '.odp']);
const PDF_EXTS = new Set(['.pdf']);

function normalizeWhitespace(text) {
  return String(text || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function markerKey(kind, text) {
  return `${kind}:${normalizeWhitespace(text)}`;
}

function stripListMarker(line) {
  return String(line || '').replace(/^(\s*)([-*+]|\d+[.)])\s+/, '$1');
}

function parseTableRow(line) {
  let row = String(line || '').trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  const cells = [];
  let current = '';
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (ch === '\\' && row[i + 1] === '|') {
      current += '|';
      i++;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparator(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed || !trimmed.includes('-')) return false;
  if (!/^[|\s:-]+$/.test(trimmed)) return false;
  return trimmed
    .split('|')
    .filter((part) => part.trim() !== '')
    .every((part) => /^\s*:?-{2,}:?\s*$/.test(part));
}

function isTableLine(line) {
  return typeof line === 'string' && line.includes('|') && line.trim() !== '';
}

function rowsToBlock(rows, startLine, rawLines) {
  const normalized = rows
    .map((row) => row.map((cell) => normalizeWhitespace(cell)).join(' | '))
    .join('\n');
  return {
    kind: 'table',
    text: rawLines.join('\n'),
    normalized,
    rows,
    rowCount: rows.length,
    startLine,
    endLine: startLine + rawLines.length - 1,
  };
}

/**
 * Split Markdown/text into comparable blocks.
 *
 * @param {string} text
 * @param {{ kind?: string }} [options] `kind` may be `pdf` (paragraph-only
 *   extraction) or `text`/`markdown`/`docx`.
 */
function parseBlocks(text, options = {}) {
  const source = String(text || '')
    .replace(/^\ufeff/, '')
    .replace(/\r\n?/g, '\n');
  const kind = options.kind || 'markdown';
  const blocks = [];
  const lines = source.split('\n');

  if (kind === 'pdf') {
    let lineNo = 0;
    let paragraphLines = [];
    let startLine = 1;
    const flushParagraph = () => {
      const joined = paragraphLines.join('\n').trim();
      const rawLines = paragraphLines.slice();
      paragraphLines = [];
      if (!joined) return;
      blocks.push({
        kind: 'paragraph',
        text: joined,
        normalized: normalizeWhitespace(joined),
        startLine,
        endLine: startLine + rawLines.length - 1,
        rawLines,
      });
    };
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      lineNo = idx + 1;
      if (!line.trim()) {
        flushParagraph();
        continue;
      }
      if (!paragraphLines.length) startLine = lineNo;
      paragraphLines.push(line);
    }
    flushParagraph();
    // PDF text often arrives as one long page chunk without blank lines.
    // Split overly long chunks on line boundaries so paragraph review stays useful.
    const splitBlocks = [];
    for (const block of blocks) {
      if (block.text.length > 700 && block.rawLines.length > 1) {
        let current = [];
        let currentStart = block.startLine;
        const flush = () => {
          if (!current.length) return;
          const joined = current.join('\n').trim();
          if (joined) {
            splitBlocks.push({
              kind: 'paragraph',
              text: joined,
              normalized: normalizeWhitespace(joined),
              startLine: currentStart,
              endLine: currentStart + current.length - 1,
              rawLines: current.slice(),
            });
          }
          current = [];
        };
        for (let i = 0; i < block.rawLines.length; i++) {
          const line = block.rawLines[i];
          if (!line.trim()) {
            flush();
            continue;
          }
          if (!current.length) currentStart = block.startLine + i;
          current.push(line);
        }
        flush();
      } else {
        splitBlocks.push(block);
      }
    }
    return splitBlocks.slice(0, MAX_BLOCKS_PER_DOC);
  }

  let paragraphLines = [];
  let paragraphStart = 1;

  const flushParagraph = () => {
    const joined = paragraphLines.join('\n').trim();
    const rawLines = paragraphLines.slice();
    paragraphLines = [];
    if (!joined) return;
    blocks.push({
      kind: 'paragraph',
      text: joined,
      normalized: normalizeWhitespace(joined),
      startLine: paragraphStart,
      endLine: paragraphStart + rawLines.length - 1,
      rawLines,
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    // Fenced code block.
    const fence = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      flushParagraph();
      const fenceMarker = fence[1][0];
      const fenceLength = fence[1].length;
      const codeLines = [line];
      let j = i + 1;
      for (; j < lines.length; j++) {
        codeLines.push(lines[j]);
        const close = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[j]);
        if (close && close[1][0] === fenceMarker && close[1].length >= fenceLength) break;
      }
      const raw = codeLines.join('\n');
      blocks.push({
        kind: 'code',
        text: raw,
        normalized: raw.replace(/\s+$/g, ''),
        startLine: lineNo,
        endLine: Math.min(j + 1, lines.length),
        rawLines: codeLines,
        language: fence[2].trim(),
      });
      i = j;
      continue;
    }

    // Blank line ends a paragraph.
    if (!line.trim()) {
      flushParagraph();
      continue;
    }

    // ATX heading.
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      flushParagraph();
      blocks.push({
        kind: 'heading',
        level: heading[1].length,
        text: heading[2].trim(),
        rawLine: line,
        normalized: `h${heading[1].length}:${normalizeWhitespace(heading[2])}`,
        startLine: lineNo,
        endLine: lineNo,
      });
      continue;
    }

    // Setext heading (single or double underline).
    if (i + 1 < lines.length && /^(=+|-+)\s*$/.test(lines[i + 1]) && line.trim()) {
      flushParagraph();
      const level = lines[i + 1].trim().startsWith('=') ? 1 : 2;
      blocks.push({
        kind: 'heading',
        level,
        text: line.trim(),
        rawLine: line,
        normalized: `h${level}:${normalizeWhitespace(line)}`,
        startLine: lineNo,
        endLine: lineNo + 1,
      });
      i++;
      continue;
    }

    // Table: current line plus separator row.
    const nextLine = i + 1 < lines.length ? lines[i + 1] : '';
    if (isTableLine(line) && isTableSeparator(nextLine)) {
      flushParagraph();
      const rawLines = [line, nextLine];
      const rows = [parseTableRow(line)];
      let j = i + 2;
      for (; j < lines.length; j++) {
        if (!lines[j].trim()) break;
        if (!lines[j].includes('|')) break;
        rawLines.push(lines[j]);
        rows.push(parseTableRow(lines[j]));
      }
      blocks.push(rowsToBlock(rows, lineNo, rawLines));
      i = j - 1;
      continue;
    }

    // Horizontal rule.
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
      flushParagraph();
      blocks.push({
        kind: 'hr',
        text: line.trim(),
        normalized: 'hr',
        startLine: lineNo,
        endLine: lineNo,
        rawLines: [line],
      });
      continue;
    }

    // Blockquote: collect consecutive quoted lines.
    if (/^\s{0,3}>/.test(line)) {
      flushParagraph();
      const quoteLines = [];
      let j = i;
      for (; j < lines.length; j++) {
        if (!/^\s{0,3}>/.test(lines[j])) break;
        quoteLines.push(lines[j]);
      }
      const stripped = quoteLines.map((entry) => entry.replace(/^\s{0,3}>\s?/, '')).join('\n');
      blocks.push({
        kind: 'blockquote',
        text: stripped.trim(),
        normalized: normalizeWhitespace(stripped),
        startLine: lineNo,
        endLine: j,
        rawLines: quoteLines,
      });
      i = j - 1;
      continue;
    }

    // List item.
    const listMatch = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (listMatch) {
      flushParagraph();
      const indent = Math.floor(listMatch[1].replace(/\t/g, '  ').length / 2);
      const ordered = /\d/.test(listMatch[2]);
      const content = listMatch[3].trim();
      blocks.push({
        kind: 'list',
        text: stripListMarker(line).trim(),
        rawLine: line,
        normalized: `li:${indent}:${ordered ? 'ol' : 'ul'}:${normalizeWhitespace(content)}`,
        startLine: lineNo,
        endLine: lineNo,
      });
      continue;
    }

    // Definition-list line (`Term: definition` style) is ordinary text here.
    if (!paragraphLines.length) paragraphStart = lineNo;
    paragraphLines.push(line);
  }
  flushParagraph();
  return blocks.slice(0, MAX_BLOCKS_PER_DOC);
}

function blockRaw(block) {
  if (block.kind === 'heading') return block.rawLine;
  if (block.rawLine) return block.rawLine;
  if (Array.isArray(block.rawLines)) return block.rawLines.join('\n');
  return block.text;
}

function greedyOps(aKeys, bKeys) {
  const n = aKeys.length;
  const m = bKeys.length;
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m && aKeys[i] === bKeys[j]) {
    ops.push({ type: 'equal', ai: i, bi: j });
    i++;
    j++;
  }
  const tail = [];
  let ia = n - 1;
  let ib = m - 1;
  while (ia >= i && ib >= j && aKeys[ia] === bKeys[ib]) {
    tail.unshift({ type: 'equal', ai: ia, bi: ib });
    ia--;
    ib--;
  }
  for (let k = i; k <= ia; k++) ops.push({ type: 'delete', ai: k });
  for (let k = j; k <= ib; k++) ops.push({ type: 'insert', bi: k });
  for (const op of tail) ops.push(op);
  return { ops, approximate: true };
}

function lcsOps(aKeys, bKeys) {
  const n = aKeys.length;
  const m = bKeys.length;
  if (n === 0) return { ops: bKeys.map((_, bi) => ({ type: 'insert', bi })), approximate: false };
  if (m === 0) {
    return { ops: aKeys.map((_, ai) => ({ type: 'delete', ai })), approximate: false };
  }
  if (n * m > LCS_CELL_LIMIT) return greedyOps(aKeys, bKeys);
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        aKeys[i] === bKeys[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (aKeys[i] === bKeys[j]) {
      ops.push({ type: 'equal', ai: i, bi: j });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: 'delete', ai: i });
      i++;
    } else {
      ops.push({ type: 'insert', bi: j });
      j++;
    }
  }
  while (i < n) ops.push({ type: 'delete', ai: i++ });
  while (j < m) ops.push({ type: 'insert', bi: j++ });
  return { ops, approximate: false };
}

function tokenSet(text) {
  return new Set(
    normalizeWhitespace(text)
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
  );
}

function blockSimilarity(a, b) {
  const setA = tokenSet(a.text || '');
  const setB = tokenSet(b.text || '');
  if (!setA.size && !setB.size) return 1;
  if (!setA.size || !setB.size) return 0;
  let shared = 0;
  for (const token of setA) {
    if (setB.has(token)) shared++;
  }
  return shared / (setA.size + setB.size - shared);
}

function alignRun(aList, bList, blocksA, blocksB) {
  const n = aList.length;
  const m = bList.length;
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const choice = Array.from({ length: n + 1 }, () => new Int8Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      let best = dp[i + 1][j];
      let move = 1; // remove A[i]
      if (dp[i][j + 1] > best) {
        best = dp[i][j + 1];
        move = 2; // add B[j]
      }
      const blockA = blocksA[aList[i]];
      const blockB = blocksB[bList[j]];
      if (blockA.kind === blockB.kind) {
        const similar = blockSimilarity(blockA, blockB);
        if (similar >= 0.25 || blockA.kind === 'table') {
          const score = 1 + similar + dp[i + 1][j + 1];
          if (score > best) {
            best = score;
            move = 3; // pair as changed
          }
        }
      }
      dp[i][j] = best;
      choice[i][j] = move;
    }
  }
  const steps = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i === n) {
      steps.push({ type: 'add', bi: bList[j++] });
      continue;
    }
    if (j === m) {
      steps.push({ type: 'remove', ai: aList[i++] });
      continue;
    }
    const move = choice[i][j];
    if (move === 3) {
      steps.push({ type: 'pair', ai: aList[i++], bi: bList[j++] });
    } else if (move === 2) {
      steps.push({ type: 'add', bi: bList[j++] });
    } else {
      steps.push({ type: 'remove', ai: aList[i++] });
    }
  }
  return steps;
}

function rowKey(row) {
  return row.map((cell) => normalizeWhitespace(cell)).join('\u0001');
}

function diffTableRows(oldRows, newRows) {
  const oldKeys = oldRows.map(rowKey);
  const newKeys = newRows.map(rowKey);
  const { ops, approximate } = lcsOps(oldKeys, newKeys);
  const cellChanges = [];
  let rowsAdded = 0;
  let rowsRemoved = 0;
  let rowsChanged = 0;
  const runs = [];
  let run = null;
  for (const op of ops) {
    if (op.type === 'equal') {
      if (run) {
        runs.push(run);
        run = null;
      }
    } else {
      if (!run) run = { deletes: [], inserts: [] };
      if (op.type === 'delete') run.deletes.push(op.ai);
      else run.inserts.push(op.bi);
    }
  }
  if (run) runs.push(run);
  for (const current of runs) {
    const max = Math.max(current.deletes.length, current.inserts.length);
    for (let k = 0; k < max; k++) {
      const oldIndex = current.deletes[k];
      const newIndex = current.inserts[k];
      if (oldIndex !== undefined && newIndex !== undefined) {
        const oldRow = oldRows[oldIndex];
        const newRow = newRows[newIndex];
        if (oldRow.length === newRow.length) {
          rowsChanged++;
          const columnCount = Math.max(oldRow.length, newRow.length);
          for (let col = 0; col < columnCount; col++) {
            const oldCell = oldRow[col] ?? '';
            const newCell = newRow[col] ?? '';
            if (normalizeWhitespace(oldCell) !== normalizeWhitespace(newCell)) {
              cellChanges.push({
                row: newIndex + 1,
                column: col + 1,
                oldCell,
                newCell,
              });
            }
          }
        } else {
          rowsRemoved++;
          rowsAdded++;
        }
      } else if (oldIndex !== undefined) {
        rowsRemoved++;
      } else if (newIndex !== undefined) {
        rowsAdded++;
      }
    }
  }
  return { rowsAdded, rowsRemoved, rowsChanged, cellChanges, approximate };
}

function normaliseBlockKindsForMove(block) {
  if (block.kind === 'heading') return `heading:${block.level}:${normalizeWhitespace(block.text)}`;
  if (block.kind === 'table') return `table:${block.normalized}`;
  return markerKey(block.kind, block.text);
}

function extractTitle(blocks) {
  const heading = blocks.find((block) => block.kind === 'heading');
  if (heading) return heading.text;
  const first = blocks.find((block) => block.kind !== 'hr' && block.text);
  if (!first) return '';
  return normalizeWhitespace(first.text).slice(0, 120);
}

function buildSections(blocks) {
  const headingBlocks = blocks.filter((block) => block.kind === 'heading');
  if (!headingBlocks.length) return { sections: [], preamble: blocks };
  const minLevel = Math.min(...headingBlocks.map((block) => block.level));
  const sections = [];
  let current = null;
  const preamble = [];
  for (const block of blocks) {
    if (block.kind === 'heading' && block.level === minLevel) {
      current = {
        heading: block.text,
        normalizedHeading: normalizeWhitespace(block.text).toLowerCase(),
        startLine: block.startLine,
        bodyKeys: [],
      };
      sections.push(current);
    } else if (current) {
      if (block.kind !== 'hr') current.bodyKeys.push(block.normalized);
    } else {
      preamble.push(block);
    }
  }
  for (const section of sections) {
    section.signature = `${section.normalizedHeading}|${section.bodyKeys.join('\n')}`;
    delete section.bodyKeys;
  }
  return { sections, preamble };
}

function detectMovedSections(blocksA, blocksB) {
  const { sections: oldSections } = buildSections(blocksA);
  const { sections: newSections } = buildSections(blocksB);
  if (!oldSections.length || !newSections.length) return [];
  const oldMap = new Map();
  oldSections.forEach((section, index) => {
    if (!oldMap.has(section.signature)) oldMap.set(section.signature, []);
    oldMap.get(section.signature).push({ section, index });
  });
  const matched = [];
  newSections.forEach((section, newIndex) => {
    const bucket = oldMap.get(section.signature);
    if (!bucket || !bucket.length) return;
    const match = bucket.shift();
    if (match.index === newIndex) return;
    matched.push({
      signature: section.signature,
      heading: section.heading,
      oldIndex: match.index,
      newIndex,
      fromLine: match.section.startLine,
      toLine: section.startLine,
    });
  });
  if (matched.length < 2) {
    // A single moved section still counts if its position changed.
    return matched.map((entry) => ({
      heading: entry.heading,
      oldPosition: entry.oldIndex + 1,
      newPosition: entry.newIndex + 1,
      fromLine: entry.fromLine,
      toLine: entry.toLine,
    }));
  }
  // Sections whose relative order is preserved were not really moved; compare
  // old-order vs new-order sequences with LCS on signatures.
  const oldOrder = matched.slice().sort((a, b) => a.oldIndex - b.oldIndex);
  const newOrder = matched.slice().sort((a, b) => a.newIndex - b.newIndex);
  const oldKeys = oldOrder.map((entry) => `${entry.oldIndex}:${entry.signature}`);
  const newKeys = newOrder.map((entry) => `${entry.oldIndex}:${entry.signature}`);
  const { ops } = lcsOps(oldKeys, newKeys);
  const stayed = new Set();
  for (const op of ops) {
    if (op.type === 'equal') stayed.add(oldKeys[op.ai]);
  }
  return matched
    .filter((entry) => !stayed.has(`${entry.oldIndex}:${entry.signature}`))
    .map((entry) => ({
      heading: entry.heading,
      oldPosition: entry.oldIndex + 1,
      newPosition: entry.newIndex + 1,
      fromLine: entry.fromLine,
      toLine: entry.toLine,
    }));
}

function formatIstDisplay(date = new Date()) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MINUTES * 60 * 1000);
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = shifted.getUTCFullYear();
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min} (IST)`;
}

/**
 * Compare two extracted document texts.
 *
 * @param {object} docA `{ text, kind, path, name, pages }`
 * @param {object} docB
 * @param {{ decisions?: object, now?: Date }} [options]
 */
function compareTexts(docA, docB, options = {}) {
  const blocksA = parseBlocks(docA.text, { kind: docA.kind });
  const blocksB = parseBlocks(docB.text, { kind: docB.kind });
  const keysA = blocksA.map((block) => block.normalized);
  const keysB = blocksB.map((block) => block.normalized);
  const { ops, approximate } = lcsOps(keysA, keysB);

  const blocksAResult = blocksA.map((block) => ({ ...block }));
  const blocksBResult = blocksB.map((block) => ({ ...block }));

  // Split into runs between equal ops.
  const segments = [];
  let currentRun = null;
  for (const op of ops) {
    if (op.type === 'equal') {
      if (currentRun) {
        segments.push(currentRun);
        currentRun = null;
      }
      segments.push({ type: 'equal', ai: op.ai, bi: op.bi });
    } else {
      if (!currentRun) currentRun = { type: 'run', a: [], b: [] };
      if (op.type === 'delete') currentRun.a.push(op.ai);
      else currentRun.b.push(op.bi);
    }
  }
  if (currentRun) segments.push(currentRun);

  // Identify moved blocks: unmatched blocks with identical content on both sides.
  const movedQueue = new Map();
  for (const segment of segments) {
    if (segment.type !== 'run') continue;
    for (const ai of segment.a) {
      const key = normaliseBlockKindsForMove(blocksAResult[ai]);
      if (!movedQueue.has(key)) movedQueue.set(key, []);
      movedQueue.get(key).push(ai);
    }
  }
  const moved = [];
  const movedSourceA = new Map();
  const movedTargetB = new Map();
  let changeCounter = 0;
  const nextId = () => `chg-${++changeCounter}`;
  for (const segment of segments) {
    if (segment.type !== 'run') continue;
    for (const bi of segment.b) {
      const key = normaliseBlockKindsForMove(blocksBResult[bi]);
      const bucket = movedQueue.get(key);
      if (!bucket || !bucket.length) continue;
      const ai = bucket.shift();
      const id = nextId();
      movedSourceA.set(ai, id);
      movedTargetB.set(bi, id);
      moved.push({
        id,
        type: 'moved',
        kind: blocksBResult[bi].kind === 'heading' ? 'heading' : blocksBResult[bi].kind,
        text: blocksBResult[bi].text,
        fromLine: blocksAResult[ai].startLine,
        toLine: blocksBResult[bi].startLine,
      });
    }
  }

  const paragraphs = [];
  const headings = [];
  const tables = [];
  const notesA = new Array(blocksA.length);
  const notesB = new Array(blocksB.length);
  const changeEntries = [];

  const describeBlock = (block, side) => ({
    raw: blockRaw(block),
    text:
      block.kind === 'heading'
        ? block.text
        : block.kind === 'table'
          ? block.text
          : block.text.trim(),
    line: block.startLine,
    kind: block.kind,
    level: block.level,
    side,
  });

  const addChange = (entry) => {
    if (entry.kind === 'heading') headings.push(entry);
    else if (entry.kind === 'table') tables.push(entry);
    else paragraphs.push(entry);
    changeEntries.push(entry);
  };

  for (const segment of segments) {
    if (segment.type === 'run') {
      const aRemaining = segment.a.filter((ai) => !movedSourceA.has(ai));
      const bRemaining = segment.b.filter((bi) => !movedTargetB.has(bi));
      const steps = alignRun(aRemaining, bRemaining, blocksAResult, blocksBResult);
      for (const step of steps) {
        if (step.type === 'pair') {
          const oldBlock = blocksAResult[step.ai];
          const newBlock = blocksBResult[step.bi];
          const id = nextId();
          notesA[step.ai] = { id, side: 'old' };
          notesB[step.bi] = { id, side: 'new' };
          const entry = {
            id,
            type: 'changed',
            kind: oldBlock.kind,
            oldText: describeBlock(oldBlock, 'old').text,
            newText: describeBlock(newBlock, 'new').text,
            oldRaw: describeBlock(oldBlock, 'old').raw,
            newRaw: describeBlock(newBlock, 'new').raw,
            oldLine: oldBlock.startLine,
            newLine: newBlock.startLine,
          };
          if (oldBlock.kind === 'heading') {
            entry.oldLevel = oldBlock.level;
            entry.newLevel = newBlock.level;
          }
          if (oldBlock.kind === 'table') {
            const diff = diffTableRows(oldBlock.rows, newBlock.rows);
            entry.rowsAdded = diff.rowsAdded;
            entry.rowsRemoved = diff.rowsRemoved;
            entry.rowsChanged = diff.rowsChanged;
            entry.cellChanges = diff.cellChanges;
            entry.oldRows = oldBlock.rows;
            entry.newRows = newBlock.rows;
          }
          addChange(entry);
        } else if (step.type === 'remove') {
          const oldBlock = blocksAResult[step.ai];
          const id = nextId();
          notesA[step.ai] = { id, side: 'old' };
          addChange({
            id,
            type: 'removed',
            kind: oldBlock.kind,
            oldText: describeBlock(oldBlock, 'old').text,
            oldRaw: describeBlock(oldBlock, 'old').raw,
            oldLine: oldBlock.startLine,
          });
        } else if (step.type === 'add') {
          const newBlock = blocksBResult[step.bi];
          const id = nextId();
          notesB[step.bi] = { id, side: 'new' };
          addChange({
            id,
            type: 'added',
            kind: newBlock.kind,
            newText: describeBlock(newBlock, 'new').text,
            newRaw: describeBlock(newBlock, 'new').raw,
            newLine: newBlock.startLine,
          });
        }
      }
    }
  }

  // Move notes for the merge plan.
  for (const [ai, id] of movedSourceA) notesA[ai] = { id, side: 'old' };
  for (const [bi, id] of movedTargetB) notesB[bi] = { id, side: 'new' };

  // Moved section detection (top-level headings with identical bodies).
  const sectionsMoved = detectMovedSections(blocksAResult, blocksBResult);

  const titleA = extractTitle(blocksAResult);
  const titleB = extractTitle(blocksBResult);
  const metadataChanges = [];
  if (titleA !== titleB) {
    metadataChanges.push({
      label: 'Title',
      oldValue: titleA || '(none)',
      newValue: titleB || '(none)',
    });
  }
  if (Number.isFinite(docA.pages) && Number.isFinite(docB.pages) && docA.pages !== docB.pages) {
    metadataChanges.push({
      label: 'Page count',
      oldValue: String(docA.pages),
      newValue: String(docB.pages),
    });
  }
  if (docA.kind !== docB.kind) {
    metadataChanges.push({ label: 'Format', oldValue: docA.kind, newValue: docB.kind });
  }
  const wordsA = countWords(docA.text);
  const wordsB = countWords(docB.text);
  if (wordsA !== wordsB) {
    metadataChanges.push({ label: 'Words', oldValue: String(wordsA), newValue: String(wordsB) });
  }

  // Merge plan: reading order using old blocks before new blocks within a change run.
  const mergePlan = [];
  for (const segment of segments) {
    if (segment.type === 'equal') {
      const block = blocksBResult[segment.bi];
      mergePlan.push({
        side: 'equal',
        raw: blockRaw(block),
        aIndex: segment.ai,
        bIndex: segment.bi,
      });
    } else {
      for (const ai of segment.a) {
        const note = notesA[ai];
        mergePlan.push({
          side: 'old',
          raw: blockRaw(blocksAResult[ai]),
          changeId: note ? note.id : null,
          aIndex: ai,
        });
      }
      for (const bi of segment.b) {
        const note = notesB[bi];
        mergePlan.push({
          side: 'new',
          raw: blockRaw(blocksBResult[bi]),
          changeId: note ? note.id : null,
          bIndex: bi,
        });
      }
    }
  }

  const headingCounts = { added: 0, removed: 0, changed: 0 };
  const tableCounts = { added: 0, removed: 0, changed: 0, cellsChanged: 0 };
  const paragraphCounts = { added: 0, removed: 0, changed: 0, moved: 0 };
  for (const entry of paragraphs) {
    if (entry.type === 'added') paragraphCounts.added++;
    else if (entry.type === 'removed') paragraphCounts.removed++;
    else if (entry.type === 'changed') paragraphCounts.changed++;
  }
  for (const entry of headings) {
    if (entry.type === 'added') headingCounts.added++;
    else if (entry.type === 'removed') headingCounts.removed++;
    else if (entry.type === 'changed') headingCounts.changed++;
  }
  for (const entry of tables) {
    if (entry.type === 'added') tableCounts.added++;
    else if (entry.type === 'removed') tableCounts.removed++;
    else if (entry.type === 'changed') {
      tableCounts.changed++;
      tableCounts.cellsChanged += Array.isArray(entry.cellChanges) ? entry.cellChanges.length : 0;
    }
  }
  for (const entry of moved) {
    if (entry.kind === 'heading') continue;
    if (entry.kind === 'table') continue;
    paragraphCounts.moved++;
  }

  const approximateFlag = Boolean(approximate);
  const identical =
    changeEntries.length === 0 &&
    moved.length === 0 &&
    sectionsMoved.length === 0 &&
    metadataChanges.length === 0;

  const result = {
    success: true,
    identical,
    approximate: approximateFlag,
    truncated: blocksA.length >= MAX_BLOCKS_PER_DOC || blocksB.length >= MAX_BLOCKS_PER_DOC,
    files: {
      a: {
        path: docA.path || '',
        name: docA.name || '',
        kind: docA.kind || '',
        words: wordsA,
        characters: String(docA.text || '').length,
        blocks: blocksA.length,
        headings: blocksA.filter((block) => block.kind === 'heading').length,
        tables: blocksA.filter((block) => block.kind === 'table').length,
        pages: Number.isFinite(docA.pages) ? docA.pages : null,
      },
      b: {
        path: docB.path || '',
        name: docB.name || '',
        kind: docB.kind || '',
        words: wordsB,
        characters: String(docB.text || '').length,
        blocks: blocksB.length,
        headings: blocksB.filter((block) => block.kind === 'heading').length,
        tables: blocksB.filter((block) => block.kind === 'table').length,
        pages: Number.isFinite(docB.pages) ? docB.pages : null,
      },
    },
    summary: {
      headings: headingCounts,
      paragraphs: paragraphCounts,
      tables: tableCounts,
      movedBlocks: moved.length,
      movedSections: sectionsMoved.length,
      totalChanges:
        headings.length + paragraphs.length + tables.length + moved.length + sectionsMoved.length,
    },
    metadataChanges,
    headings,
    paragraphs,
    moved,
    tables,
    sectionsMoved,
    generatedAt: formatIstDisplay(options.now instanceof Date ? options.now : new Date()),
  };

  if (options.decisions && typeof options.decisions === 'object') {
    result.mergedMarkdown = buildMergedFromPlan(mergePlan, options.decisions);
  }
  return result;
}

function buildMergedFromPlan(mergePlan, decisions) {
  const include = (entry) => {
    if (entry.side === 'equal') return true;
    const decision = entry.changeId ? decisions[entry.changeId] : undefined;
    if (entry.side === 'old') return decision !== 'accept';
    return decision === 'accept';
  };
  const parts = mergePlan.filter(include).map((entry) => entry.raw);
  return `${parts
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()}\n`;
}

function countWords(text) {
  const matches = String(text || '')
    .trim()
    .match(/\S+/g);
  return matches ? matches.length : 0;
}

function resolveKind(ext) {
  if (MARKDOWN_EXTS.has(ext)) return 'markdown';
  if (TEXT_EXTS.has(ext)) return 'text';
  if (OFFICE_EXTS.has(ext)) return 'office';
  if (PDF_EXTS.has(ext)) return 'pdf';
  return '';
}

/**
 * Read a document's text for comparison.
 *
 * @param {string} inputPath
 * @param {{ fsImpl?: object, pathImpl?: object, officeToMarkdown?: Function,
 *           pdfExtractText?: Function, getPdfPageCount?: Function,
 *           maxBytes?: number }} [options]
 * @returns {Promise<{ text: string, kind: string, path: string, name: string, pages?: number }>}
 */
async function extractDocument(inputPath, options = {}) {
  const fsImpl = options.fsImpl || fs;
  const pathImpl = options.pathImpl || path;
  if (typeof inputPath !== 'string' || !inputPath.trim()) {
    throw new Error('A document path is required.');
  }
  const resolvedPath = pathImpl.resolve(inputPath);
  let stat;
  try {
    stat = fsImpl.statSync(resolvedPath);
  } catch {
    throw new Error(`File not found: ${pathImpl.basename(inputPath)}`);
  }
  if (!stat.isFile()) throw new Error(`Not a file: ${pathImpl.basename(inputPath)}`);
  const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : MAX_FILE_BYTES;
  if (stat.size > maxBytes) {
    throw new Error(
      `File is larger than the ${Math.round(maxBytes / 1024 / 1024)} MB comparison limit`
    );
  }
  const ext = pathImpl.extname(resolvedPath).toLowerCase();
  const category = resolveKind(ext);
  if (!category) {
    throw new Error(
      `Unsupported format for review compare: ${ext || '(no extension)'}. Supported: Markdown, text, DOCX, ODT, PPTX, XLSX, PDF.`
    );
  }
  const name = pathImpl.basename(resolvedPath);
  if (category === 'markdown' || category === 'text') {
    const text = fsImpl.readFileSync(resolvedPath, 'utf-8');
    return { text, kind: category, path: resolvedPath, name };
  }
  if (category === 'office') {
    if (typeof options.officeToMarkdown !== 'function') {
      throw new Error('Office extraction is unavailable.');
    }
    const result = await options.officeToMarkdown(resolvedPath);
    if (!result || result.success !== true) {
      throw new Error(
        result && result.error ? result.error : `Could not extract text from ${name}`
      );
    }
    return { text: result.markdown || '', kind: 'docx', path: resolvedPath, name };
  }
  if (typeof options.pdfExtractText !== 'function') {
    throw new Error('PDF text extraction is unavailable.');
  }
  const result = await options.pdfExtractText({ inputPath: resolvedPath, preserveLines: true });
  if (!result || result.success !== true) {
    throw new Error(result && result.error ? result.error : `Could not extract text from ${name}`);
  }
  let pages;
  if (typeof options.getPdfPageCount === 'function') {
    try {
      pages = await options.getPdfPageCount(resolvedPath);
    } catch {
      pages = undefined;
    }
  }
  return { text: result.text || '', kind: 'pdf', path: resolvedPath, name, pages };
}

/**
 * Compare two documents end to end.
 */
async function compareDocuments(pathA, pathB, options = {}) {
  const docA = await extractDocument(pathA, options);
  const docB = await extractDocument(pathB, options);
  return compareTexts(docA, docB, options);
}

function truncateForReport(text, limit = REPORT_SNIPPET_LIMIT) {
  const value = String(text || '');
  if (value.length <= limit) return value;
  return `${value.slice(0, limit).trimEnd()}… (truncated, ${value.length} characters total)`;
}

function decisionLabel(decisions, id) {
  const value = decisions && decisions[id];
  if (value === 'accept') return 'Accepted';
  if (value === 'reject') return 'Rejected';
  return 'Pending';
}

function quoteBlock(text) {
  return String(text || '')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

function fencedBlock(text) {
  const content = truncateForReport(text);
  let maxRun = 0;
  const runs = content.match(/`+/g) || [];
  for (const run of runs) maxRun = Math.max(maxRun, run.length);
  const fence = '`'.repeat(Math.max(3, maxRun + 1));
  return `${fence}text\n${content}\n${fence}`;
}

/**
 * Build a Markdown review report for a comparison result.
 *
 * @param {object} result Return value of compareTexts / compareDocuments.
 * @param {{ [changeId: string]: 'accept'|'reject' }} [decisions]
 */
function buildReviewReport(result, decisions = {}) {
  const data = result && typeof result === 'object' ? result : {};
  const files = data.files || { a: {}, b: {} };
  const lines = [];
  lines.push('# Document Review Report', '');
  lines.push('| | |', '|---|---|');
  lines.push(
    `| **File A (original)** | \`${files.a.name || '(unknown)'}\` — ${files.a.kind || 'document'}, ${files.a.words ?? 0} words${files.a.pages ? `, ${files.a.pages} pages` : ''} |`
  );
  lines.push(
    `| **File B (revised)** | \`${files.b.name || '(unknown)'}\` — ${files.b.kind || 'document'}, ${files.b.words ?? 0} words${files.b.pages ? `, ${files.b.pages} pages` : ''} |`
  );
  lines.push(`| **Generated** | ${data.generatedAt || formatIstDisplay(new Date())} |`);
  lines.push(
    `| **Verdict** | ${data.identical ? 'No differences detected' : 'Differences detected'} |`
  );
  lines.push('');

  const summary = data.summary || {};
  const headingCounts = summary.headings || {};
  const paragraphCounts = summary.paragraphs || {};
  const tableCounts = summary.tables || {};
  lines.push('## Summary', '');
  lines.push('| Area | Added | Removed | Changed | Other |', '|---|---|---|---|---|');
  lines.push(
    `| Headings | ${headingCounts.added || 0} | ${headingCounts.removed || 0} | ${headingCounts.changed || 0} | — |`
  );
  lines.push(
    `| Paragraphs / blocks | ${paragraphCounts.added || 0} | ${paragraphCounts.removed || 0} | ${paragraphCounts.changed || 0} | ${paragraphCounts.moved || 0} moved |`
  );
  lines.push(
    `| Tables | ${tableCounts.added || 0} | ${tableCounts.removed || 0} | ${tableCounts.changed || 0} | ${tableCounts.cellsChanged || 0} cells changed |`
  );
  lines.push(`| Moved sections | — | — | — | ${summary.movedSections || 0} |`);
  lines.push('');
  if (data.approximate) {
    lines.push(
      '> [!NOTE]',
      '> The documents are large; block alignment used an approximate matching strategy for the changed regions.',
      ''
    );
  }
  if (data.truncated) {
    lines.push(
      '> [!WARNING]',
      '> One of the documents exceeds the comparison block limit; only the first 4,000 blocks were compared.',
      ''
    );
  }

  const metadataChanges = data.metadataChanges || [];
  if (metadataChanges.length) {
    lines.push('## Metadata changes', '');
    lines.push('| Field | File A | File B |', '|---|---|---|');
    for (const change of metadataChanges) {
      lines.push(`| ${change.label} | ${change.oldValue} | ${change.newValue} |`);
    }
    lines.push('');
  }

  const headings = data.headings || [];
  if (headings.length) {
    lines.push('## Heading changes', '');
    for (const change of headings) {
      const status = decisionLabel(decisions, change.id);
      if (change.type === 'changed') {
        lines.push(
          `- **${change.id}** (${status}) — Changed (line ${change.oldLine} → ${change.newLine}): \`${change.oldText}\` → \`${change.newText}\``
        );
      } else if (change.type === 'added') {
        lines.push(
          `- **${change.id}** (${status}) — Added (line ${change.newLine}): \`${change.newText}\``
        );
      } else if (change.type === 'removed') {
        lines.push(
          `- **${change.id}** (${status}) — Removed (line ${change.oldLine}): \`${change.oldText}\``
        );
      } else if (change.type === 'moved') {
        lines.push(
          `- **${change.id}** (${status}) — Moved: \`${change.text}\` (line ${change.fromLine} → ${change.toLine})`
        );
      }
    }
    lines.push('');
  }

  const movedBlocks = (data.moved || []).filter((entry) => entry.kind !== 'heading');
  if (movedBlocks.length) {
    lines.push('## Moved blocks', '');
    for (const entry of movedBlocks) {
      const status = decisionLabel(decisions, entry.id);
      lines.push(
        `- **${entry.id}** (${status}) — ${entry.kind} moved from line ${entry.fromLine} to line ${entry.toLine}: ${quoteBlock(truncateForReport(entry.text, 200))}`
      );
    }
    lines.push('');
  }

  const movedSections = data.sectionsMoved || [];
  if (movedSections.length) {
    lines.push('## Moved sections', '');
    for (const section of movedSections) {
      lines.push(
        `- \`${section.heading}\` moved from position ${section.oldPosition} to ${section.newPosition} (line ${section.fromLine} → ${section.toLine})`
      );
    }
    lines.push('');
  }

  const paragraphs = data.paragraphs || [];
  if (paragraphs.length) {
    lines.push('## Paragraph changes', '');
    for (const change of paragraphs) {
      const status = decisionLabel(decisions, change.id);
      if (change.type === 'changed') {
        lines.push(`### ${change.id} — Changed (${status})`, '');
        lines.push(`Line ${change.oldLine} → ${change.newLine}.`, '');
        lines.push('**Original:**', '', quoteBlock(truncateForReport(change.oldText)), '');
        lines.push('**Revised:**', '', quoteBlock(truncateForReport(change.newText)), '');
      } else if (change.type === 'added') {
        lines.push(`### ${change.id} — Added (${status})`, '');
        lines.push(`Line ${change.newLine}.`, '');
        lines.push('**Added:**', '', quoteBlock(truncateForReport(change.newText)), '');
      } else if (change.type === 'removed') {
        lines.push(`### ${change.id} — Removed (${status})`, '');
        lines.push(`Line ${change.oldLine}.`, '');
        lines.push('**Removed:**', '', quoteBlock(truncateForReport(change.oldText)), '');
      } else if (change.type === 'moved') {
        lines.push(`### ${change.id} — Moved (${status})`, '');
        lines.push(`Line ${change.fromLine} → ${change.toLine}.`, '');
        lines.push(quoteBlock(truncateForReport(change.text)), '');
      }
    }
  }

  const tables = data.tables || [];
  if (tables.length) {
    lines.push('## Table changes', '');
    for (const change of tables) {
      const status = decisionLabel(decisions, change.id);
      if (change.type === 'changed') {
        lines.push(
          `### ${change.id} — Table changed (${status})`,
          '',
          `Line ${change.oldLine} → ${change.newLine}. Rows added: ${change.rowsAdded || 0}, rows removed: ${change.rowsRemoved || 0}, rows changed: ${change.rowsChanged || 0}.`,
          ''
        );
        const cells = Array.isArray(change.cellChanges) ? change.cellChanges : [];
        if (cells.length) {
          lines.push('| Row | Column | Original | Revised |', '|---|---|---|---|');
          for (const cell of cells) {
            lines.push(
              `| ${cell.row} | ${cell.column} | \`${String(cell.oldCell).replace(/\|/g, '\\|')}\` | \`${String(cell.newCell).replace(/\|/g, '\\|')}\` |`
            );
          }
          lines.push('');
        }
      } else if (change.type === 'added') {
        lines.push(`### ${change.id} — Table added (${status})`, '');
        lines.push(`Line ${change.newLine}.`, '', fencedBlock(change.newText), '');
      } else if (change.type === 'removed') {
        lines.push(`### ${change.id} — Table removed (${status})`, '');
        lines.push(`Line ${change.oldLine}.`, '', fencedBlock(change.oldText), '');
      } else if (change.type === 'moved') {
        lines.push(`### ${change.id} — Table moved (${status})`, '');
        lines.push(`Line ${change.fromLine} → ${change.toLine}.`, '');
      }
    }
  }

  const allChanges = [...headings, ...paragraphs, ...tables, ...(data.moved || [])];
  if (allChanges.length) {
    lines.push('## Review decisions', '');
    lines.push('| ID | Type | Kind | Decision |', '|---|---|---|---|');
    for (const change of allChanges) {
      lines.push(
        `| ${change.id} | ${change.type} | ${change.kind || ''} | ${decisionLabel(decisions, change.id)} |`
      );
    }
    lines.push('');
  }

  if (data.identical) {
    lines.push('No differences were found between the two documents.', '');
  }

  lines.push(
    '---',
    `Generated by ConcreteInfo PageWeaver — ${data.generatedAt || formatIstDisplay(new Date())}`,
    ''
  );
  return lines.join('\n');
}

module.exports = {
  parseBlocks,
  compareTexts,
  compareDocuments,
  extractDocument,
  buildReviewReport,
  buildMergedFromPlan,
  detectMovedSections,
  diffTableRows,
  formatIstDisplay,
  countWords,
  MAX_FILE_BYTES,
  MAX_BLOCKS_PER_DOC,
};

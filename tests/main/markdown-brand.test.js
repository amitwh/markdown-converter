/**
 * @jest-environment node
 */
const {
  formatIstDate,
  hasCiFrontBlock,
  buildFrontBlock,
  normalizeCodeFences,
  applyMarkdownBrand,
} = require('../../src/main/MarkdownBrand');

const FENCE = '```';
const TILDE = '~~~';
const FIXED_DATE = new Date('2026-12-31T10:00:00Z');

function defaultFrontBlock(dateText = '31/12/2026') {
  return [
    '| | |',
    '|---|---|',
    '| **Doc type** | Converted Document |',
    '| **Status** | Draft |',
    '| **Version** | v1.0 |',
    `| **Date** | ${dateText} (IST) |`,
    '| **Owner** | ConcreteInfo |',
    '| **Applies to** | — |',
    '',
    `> Converted to Markdown on ${dateText} (IST).`,
  ].join('\n');
}

describe('MarkdownBrand — IST dates', () => {
  test('formats DD/MM/YYYY in IST and rolls over at 18:30 UTC', () => {
    expect(formatIstDate(new Date('2026-12-31T10:00:00Z'))).toBe('31/12/2026');
    expect(formatIstDate(new Date('2026-12-31T18:29:59Z'))).toBe('31/12/2026');
    expect(formatIstDate(new Date('2026-12-31T18:30:00Z'))).toBe('01/01/2027');
    expect(formatIstDate(new Date('2026-12-31T23:59:00Z'))).toBe('01/01/2027');
  });
});

describe('MarkdownBrand — buildFrontBlock', () => {
  test('builds the standard block with defaults', () => {
    expect(buildFrontBlock({ date: FIXED_DATE })).toBe(defaultFrontBlock());
  });

  test('supports custom metadata and a custom purpose', () => {
    const block = buildFrontBlock({
      title: 'Ignored Heading',
      docType: 'Report',
      status: 'Active',
      version: 'v2.3',
      date: FIXED_DATE,
      owner: 'QA Team',
      appliesTo: 'markdown-converter',
      purpose: 'Records the conversion QA findings.',
    });
    expect(block).toContain('| **Doc type** | Report |');
    expect(block).toContain('| **Status** | Active |');
    expect(block).toContain('| **Version** | v2.3 |');
    expect(block).toContain('| **Date** | 31/12/2026 (IST) |');
    expect(block).toContain('| **Owner** | QA Team |');
    expect(block).toContain('| **Applies to** | markdown-converter |');
    expect(block.endsWith('> Records the conversion QA findings.')).toBe(true);
    expect(block).not.toContain('Ignored Heading');
  });

  test('escapes pipes and strips newlines from cell values', () => {
    const block = buildFrontBlock({
      date: FIXED_DATE,
      owner: 'A | B',
      appliesTo: 'Repo One | Repo Two\nsecond line',
    });
    expect(block).toContain('| **Owner** | A \\| B |');
    expect(block).toContain('| **Applies to** | Repo One \\| Repo Two second line |');
    expect(block.split('\n').length).toBe(10);
  });

  test('uses an IST boundary date and the default purpose date', () => {
    const block = buildFrontBlock({ date: new Date('2026-12-31T19:00:00Z') });
    expect(block).toContain('| **Date** | 01/01/2027 (IST) |');
    expect(block).toContain('> Converted to Markdown on 01/01/2027 (IST).');
    expect(block).not.toContain('31/12/2026');
  });
});

describe('MarkdownBrand — normalizeCodeFences', () => {
  test('tags bare backtick fences as text and leaves closing fences alone', () => {
    const input = [FENCE, 'plain text', FENCE].join('\n');
    const output = [FENCE + 'text', 'plain text', FENCE].join('\n');
    expect(normalizeCodeFences(input)).toBe(output);
  });

  test('leaves tagged fences and their content untouched', () => {
    const input = [FENCE + 'js', 'const x = 1;', FENCE].join('\n');
    expect(normalizeCodeFences(input)).toBe(input);
  });

  test('handles multiple blocks and mixed tagged/bare fences', () => {
    const input = [
      FENCE,
      'first',
      FENCE,
      '',
      FENCE + 'bash',
      'ls -la',
      FENCE,
      '',
      FENCE,
      'third',
      FENCE,
    ].join('\n');
    const expected = [
      FENCE + 'text',
      'first',
      FENCE,
      '',
      FENCE + 'bash',
      'ls -la',
      FENCE,
      '',
      FENCE + 'text',
      'third',
      FENCE,
    ].join('\n');
    expect(normalizeCodeFences(input)).toBe(expected);
  });

  test('tags bare tilde fences and leaves tagged tilde fences untouched', () => {
    const bare = [TILDE, 'box', TILDE].join('\n');
    expect(normalizeCodeFences(bare)).toBe([TILDE + 'text', 'box', TILDE].join('\n'));
    const tagged = [TILDE + 'python', 'print(1)', TILDE].join('\n');
    expect(normalizeCodeFences(tagged)).toBe(tagged);
  });

  test('preserves indentation on openings and closings', () => {
    const input = ['  ' + FENCE, '  indented code', '  ' + FENCE].join('\n');
    const expected = ['  ' + FENCE + 'text', '  indented code', '  ' + FENCE].join('\n');
    expect(normalizeCodeFences(input)).toBe(expected);
  });

  test('does not touch fences inside inline code', () => {
    const inline = '`' + FENCE + '` and `' + TILDE + TILDE + TILDE + '`';
    expect(normalizeCodeFences(inline)).toBe(inline);
    const lineWithInlineCode = [FENCE + 'js' + FENCE, '  ' + TILDE + 'yaml' + TILDE].join('\n');
    expect(normalizeCodeFences(lineWithInlineCode)).toBe(lineWithInlineCode);
  });

  test('leaves fences inside a code block as content', () => {
    const longFence = '````';
    const input = [longFence + 'markdown', 'example:', FENCE, 'nested?', FENCE, longFence].join(
      '\n'
    );
    expect(normalizeCodeFences(input)).toBe(input);
  });

  test('respects longer closing fences', () => {
    const input = ['````', 'content', '```', 'still content', '````'].join('\n');
    const expected = ['````text', 'content', '```', 'still content', '````'].join('\n');
    expect(normalizeCodeFences(input)).toBe(expected);
  });

  test('preserves CRLF line endings', () => {
    const input = FENCE + '\r\nplain\r\n' + FENCE + '\r\n';
    const expected = FENCE + 'text\r\nplain\r\n' + FENCE + '\r\n';
    expect(normalizeCodeFences(input)).toBe(expected);
  });

  test('returns non-string or empty input unchanged', () => {
    expect(normalizeCodeFences('')).toBe('');
    expect(normalizeCodeFences(null)).toBeNull();
    expect(normalizeCodeFences(42)).toBe(42);
  });
});

describe('MarkdownBrand — hasCiFrontBlock', () => {
  test('detects the standard front-block', () => {
    expect(hasCiFrontBlock('# Title\n\n' + defaultFrontBlock())).toBe(true);
  });

  test('allows spacing variants around pipes and bold markers', () => {
    expect(hasCiFrontBlock('# Title\n| **Doc type**|Report |')).toBe(true);
    expect(hasCiFrontBlock('# Title\n\n**Doc type**\n')).toBe(true);
    expect(hasCiFrontBlock('# Title\n|**Doc type**|Report|')).toBe(true);
  });

  test('returns false for ordinary documents and non-strings', () => {
    expect(hasCiFrontBlock('# Title\n\nJust content.')).toBe(false);
    expect(hasCiFrontBlock('| **Owner** | ConcreteInfo |')).toBe(false);
    expect(hasCiFrontBlock(null)).toBe(false);
    expect(hasCiFrontBlock({})).toBe(false);
  });

  test('only scans the top of the document', () => {
    const filler = Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n');
    expect(hasCiFrontBlock(filler + '\n| **Doc type** | Report |')).toBe(false);
  });

  test('ignores markers inside fenced code examples', () => {
    const doc = ['# Title', '', FENCE + 'markdown', '| **Doc type** | Example |', FENCE].join('\n');
    expect(hasCiFrontBlock(doc)).toBe(false);
  });
});

describe('MarkdownBrand — applyMarkdownBrand', () => {
  test('returns non-string input unchanged', () => {
    const obj = { a: 1 };
    expect(applyMarkdownBrand(null)).toBeNull();
    expect(applyMarkdownBrand(undefined)).toBeUndefined();
    expect(applyMarkdownBrand(42)).toBe(42);
    expect(applyMarkdownBrand(obj)).toBe(obj);
  });

  test('prepends a title and front-block when no H1 exists', () => {
    const body = 'Just a paragraph.\n\n- item one\n- item two\n';
    const output = applyMarkdownBrand(body, { date: FIXED_DATE });
    expect(output.startsWith('# Untitled Document\n\n' + defaultFrontBlock() + '\n\n')).toBe(true);
    expect(output.endsWith(body)).toBe(true);
    expect((output.match(/^# /gm) || []).length).toBe(1);
  });

  test('uses options.title for the prepended heading', () => {
    const output = applyMarkdownBrand('Body text.', {
      title: 'Quarterly Report',
      date: FIXED_DATE,
    });
    expect(output.startsWith('# Quarterly Report\n\n' + defaultFrontBlock())).toBe(true);
  });

  test('escapes pipes in a generated title', () => {
    const output = applyMarkdownBrand('Body text.', {
      title: 'Options | Trade-offs',
      date: FIXED_DATE,
    });
    expect(output.startsWith('# Options \\| Trade-offs\n\n')).toBe(true);
  });

  test('keeps a leading H1 and inserts the front-block immediately after it', () => {
    const output = applyMarkdownBrand('# My **Title**\n\nIntro paragraph.\n', {
      date: FIXED_DATE,
    });
    expect(output.startsWith('# My **Title**\n\n' + defaultFrontBlock() + '\n\n')).toBe(true);
    expect(output.endsWith('Intro paragraph.\n')).toBe(true);
    expect((output.match(/^# /gm) || []).length).toBe(1);
    expect(output.indexOf('# My **Title**')).toBeLessThan(output.indexOf('| **Doc type** |'));
    expect(output.indexOf('| **Doc type** |')).toBeLessThan(output.indexOf('Intro paragraph.'));
  });

  test('inserts after the first H1 even when content precedes it', () => {
    const input = 'Leading context.\n\n# Later Title\n\nBody paragraph.\n';
    const output = applyMarkdownBrand(input, { date: FIXED_DATE });
    expect(output.startsWith('Leading context.\n\n# Later Title\n\n' + defaultFrontBlock())).toBe(
      true
    );
    expect(output.indexOf('Body paragraph.')).toBeGreaterThan(output.indexOf('> Converted to'));
    expect((output.match(/^# /gm) || []).length).toBe(1);
  });

  test('ignores an H1-like comment inside a code fence', () => {
    const input = [FENCE + 'bash', '# not a heading', FENCE, '', 'Paragraph.'].join('\n');
    const output = applyMarkdownBrand(input, { date: FIXED_DATE });
    expect(output.startsWith('# Untitled Document\n\n' + defaultFrontBlock())).toBe(true);
    expect(output).toContain(FENCE + 'bash\n# not a heading\n' + FENCE);
  });

  test('does not duplicate an existing CI front-block but still normalizes fences', () => {
    const existing = [
      '# Existing Doc',
      '',
      '| | |',
      '|---|---|',
      '| **Doc type** | Report |',
      '| **Status** | Active |',
      '',
      '> Existing purpose.',
      '',
      'Body.',
      '',
      FENCE,
      'plain',
      FENCE,
      '',
    ].join('\n');
    const output = applyMarkdownBrand(existing, {
      date: FIXED_DATE,
      docType: 'Plan',
      purpose: 'Should not be used.',
    });
    expect((output.match(/\*\*Doc type\*\*/g) || []).length).toBe(1);
    expect(output).toContain('| **Doc type** | Report |');
    expect(output).not.toContain('Should not be used.');
    expect(output).toContain(FENCE + 'text\nplain\n' + FENCE);
    expect(output).toBe(normalizeCodeFences(existing));
  });

  test('detects a spacing variant front-block and avoids duplicates', () => {
    const existing = '# Doc\n\n| **Doc type**|Plan |\n\nBody.\n';
    const output = applyMarkdownBrand(existing, { date: FIXED_DATE });
    expect((output.match(/\*\*Doc type\*\*/g) || []).length).toBe(1);
    expect(output).toBe(existing);
  });

  test('supports metadata options and sourceName fallback', () => {
    const custom = applyMarkdownBrand('Body.', {
      title: 'Custom',
      docType: 'Report',
      status: 'Active',
      version: 'v2.0',
      owner: 'QA | Team',
      appliesTo: 'Repo | Sub',
      purpose: 'Custom purpose.',
      date: FIXED_DATE,
    });
    expect(custom).toContain('| **Doc type** | Report |');
    expect(custom).toContain('| **Status** | Active |');
    expect(custom).toContain('| **Version** | v2.0 |');
    expect(custom).toContain('| **Owner** | QA \\| Team |');
    expect(custom).toContain('| **Applies to** | Repo \\| Sub |');
    expect(custom).toContain('> Custom purpose.');

    const fromSource = applyMarkdownBrand('Body.', {
      date: FIXED_DATE,
      sourceName: 'converted.docx',
    });
    expect(fromSource).toContain('| **Applies to** | converted.docx |');
  });

  test('uses the IST date in the front-block and default purpose', () => {
    const output = applyMarkdownBrand('Body.', { date: new Date('2026-12-31T19:00:00Z') });
    expect(output).toContain('| **Date** | 01/01/2027 (IST) |');
    expect(output).toContain('> Converted to Markdown on 01/01/2027 (IST).');
    expect(output).not.toContain('31/12/2026');
  });

  test('preserves headings, tables, tagged code and inline content', () => {
    const body = [
      '## 1. Overview',
      '',
      '| Item | Qty |',
      '|------|-----|',
      '| Cement | 10 |',
      '',
      FENCE + 'js',
      'const total = 10;',
      FENCE,
      '',
      'Run `npm test`.',
      '',
    ].join('\n');
    const input = '# Conversion Report\n\n' + body;
    const output = applyMarkdownBrand(input, { date: FIXED_DATE });
    expect(output).toContain('# Conversion Report');
    expect(output).toContain(body);
    expect(output).toContain(FENCE + 'js\nconst total = 10;\n' + FENCE);
    expect(output).not.toContain(FENCE + 'js' + 'text');
  });

  test('normalizes bare fences in the content', () => {
    const input = '# Doc\n\n' + FENCE + '\nascii\n' + FENCE + '\n';
    const output = applyMarkdownBrand(input, { date: FIXED_DATE });
    expect(output).toContain(FENCE + 'text\nascii\n' + FENCE);
    expect(output).toBe(
      '# Doc\n\n' + defaultFrontBlock() + '\n\n' + FENCE + 'text\nascii\n' + FENCE + '\n'
    );
  });

  test('preserves CRLF line endings end to end', () => {
    const input = ['# Title', '', 'Body.', '', FENCE, 'code', FENCE, ''].join('\r\n');
    const output = applyMarkdownBrand(input, { date: FIXED_DATE });
    expect(output).toContain('\r\n');
    expect(output.replace(/\r\n/g, '')).not.toContain('\n');
    expect(output.startsWith('# Title\r\n\r\n| | |\r\n|---|---|\r\n')).toBe(true);
    expect(output).toContain(FENCE + 'text\r\ncode\r\n' + FENCE + '\r\n');
  });

  test('is deterministic for fixed inputs', () => {
    const input = '# Doc\n\nBody\n';
    const first = applyMarkdownBrand(input, { date: FIXED_DATE });
    const second = applyMarkdownBrand(input, { date: FIXED_DATE });
    expect(first).toBe(second);
  });

  test('handles empty documents gracefully', () => {
    const output = applyMarkdownBrand('', { date: FIXED_DATE });
    expect(output).toBe('# Untitled Document\n\n' + defaultFrontBlock());
  });
});

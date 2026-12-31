/** @jest-environment node */

const { lintMarkdown, applyLintFix, lintSummary, LINT_RULES } = require('../src/markdown/lint');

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

const CLEAN_DOC = [
  '# Title',
  '',
  '## Section',
  '',
  'A paragraph with normal text.',
  '',
  '- first item',
  '- second item',
  '',
  '```js',
  'const value = 1;',
  '```',
  '',
  'Closing paragraph.',
  '',
].join('\n');

function issuesFor(result, ruleId) {
  return result.issues.filter((issue) => issue.rule === ruleId);
}

describe('markdown lint engine — public API', () => {
  test('exports the required functions and a complete frozen rule registry', () => {
    expect(typeof lintMarkdown).toBe('function');
    expect(typeof applyLintFix).toBe('function');
    expect(typeof lintSummary).toBe('function');
    expect(Object.isFrozen(LINT_RULES)).toBe(true);

    const ids = Object.keys(LINT_RULES);
    expect(ids).toEqual([
      MD001,
      MD002,
      MD003,
      MD004,
      MD005,
      MD006,
      MD007,
      MD008,
      MD009,
      MD010,
      MD011,
      MD012,
      MD013,
    ]);
    for (const id of ids) {
      expect(['error', 'warning', 'info']).toContain(LINT_RULES[id].severity);
      expect(LINT_RULES[id].title.length).toBeGreaterThan(0);
      expect(LINT_RULES[id].description.length).toBeGreaterThan(0);
    }
    expect(LINT_RULES[MD003].severity).toBe('error');
    expect(LINT_RULES[MD011].severity).toBe('info');
    expect(LINT_RULES[MD012].severity).toBe('info');
  });

  test('returns no issues for a clean document', () => {
    const result = lintMarkdown(CLEAN_DOC);
    expect(result.issues).toEqual([]);
    expect(result.summary).toEqual({ errors: 0, warnings: 0, infos: 0, total: 0 });
  });

  test('handles empty, null, undefined and non-string input gracefully', () => {
    for (const input of ['', null, undefined, 42, {}, []]) {
      const result = lintMarkdown(input);
      expect(result.issues).toEqual([]);
      expect(result.summary).toEqual({ errors: 0, warnings: 0, infos: 0, total: 0 });
    }
    expect(lintMarkdown('abc\n', null).issues).toEqual([]);
  });

  test('produces issues with the documented shape and valid fix bounds', () => {
    const text = 'text   \n# H\n### Jump\n- [ ]task\n\n[a]()\n\n| A | B |\n| --- |\n';
    const result = lintMarkdown(text);
    expect(result.issues.length).toBeGreaterThan(0);

    for (const issue of result.issues) {
      expect(typeof issue.rule).toBe('string');
      expect(LINT_RULES[issue.rule]).toBeDefined();
      expect(issue.severity).toBe(LINT_RULES[issue.rule].severity);
      expect(typeof issue.message).toBe('string');
      expect(Number.isInteger(issue.line)).toBe(true);
      expect(issue.line).toBeGreaterThanOrEqual(1);
      expect(Number.isInteger(issue.column)).toBe(true);
      expect(issue.column).toBeGreaterThanOrEqual(1);
      expect(issue.endLine).toBe(issue.line);
      if (issue.fix) {
        expect(Number.isInteger(issue.fix.start)).toBe(true);
        expect(Number.isInteger(issue.fix.end)).toBe(true);
        expect(typeof issue.fix.replacement).toBe('string');
        expect(issue.fix.start).toBeGreaterThanOrEqual(0);
        expect(issue.fix.end).toBeGreaterThanOrEqual(issue.fix.start);
        expect(issue.fix.end).toBeLessThanOrEqual(text.length);
      }
    }
  });

  test('sorts issues deterministically by line, column and rule id', () => {
    const text = 'text\n## H2\n#### H4\n';
    const result = lintMarkdown(text);
    const signature = result.issues.map((issue) => [issue.line, issue.column, issue.rule]);

    expect(signature).toEqual([
      [2, 1, MD005],
      [2, 6, MD005],
      [3, 1, MD001],
      [3, 1, MD005],
    ]);
  });
});

describe('MD001 heading increment', () => {
  test('flags a heading level jump with accurate position', () => {
    const result = lintMarkdown('# One\n\n### Three\n');
    const issues = issuesFor(result, MD001);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      severity: 'warning',
      line: 3,
      column: 1,
      endLine: 3,
    });
    expect(issues[0].message).toContain('H1');
    expect(issues[0].message).toContain('H3');
  });

  test('allows increments of one and descending levels', () => {
    expect(issuesFor(lintMarkdown('# One\n\n## Two\n\n### Three\n'), MD001)).toEqual([]);
    expect(issuesFor(lintMarkdown('### Three\n\n# One\n'), MD001)).toEqual([]);
  });

  test('ignores headings inside fenced code blocks', () => {
    const text = '# One\n\n```\n### Not a heading\n```\n';
    expect(issuesFor(lintMarkdown(text), MD001)).toEqual([]);
  });
});

describe('MD002 multiple H1', () => {
  test('reports every H1 after the first', () => {
    const text = '# First\n\n## Sub\n\n# Second\n\n# Third\n';
    const issues = issuesFor(lintMarkdown(text), MD002);
    expect(issues.map((issue) => [issue.line, issue.column])).toEqual([
      [5, 1],
      [7, 1],
    ]);
    expect(issues[0].message).toContain('line 1');
  });

  test('does not count H1 inside fenced code and accepts a single H1', () => {
    const text = '# First\n\n```\n# Not a heading\n```\n';
    expect(issuesFor(lintMarkdown(text), MD002)).toEqual([]);
  });
});

describe('MD003 unclosed code fence', () => {
  test('reports an unclosed fence as an error on the opening line', () => {
    const text = 'text\n\n```js\nconst a = 1;\n';
    const issues = issuesFor(lintMarkdown(text), MD003);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: 'error', line: 3, column: 1 });
    expect(issues[0].fix).toBeUndefined();
  });

  test('reports the indentation column of the opening fence', () => {
    const issues = issuesFor(lintMarkdown('  ~~~\ncode\n'), MD003);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 1, column: 3 });
  });

  test('accepts matching fences and rejects mismatched fence characters', () => {
    expect(issuesFor(lintMarkdown('```\ncode\n```\n'), MD003)).toEqual([]);
    expect(issuesFor(lintMarkdown('~~~\ncode\n~~~\n'), MD003)).toEqual([]);

    const mismatched = issuesFor(lintMarkdown('~~~\ncode\n```\n'), MD003);
    expect(mismatched).toHaveLength(1);
    expect(mismatched[0].line).toBe(1);
  });
});

describe('MD004 trailing whitespace', () => {
  test('flags trailing spaces and tabs and removes only the whitespace', () => {
    const text = 'hello  \nworld\t\n';
    const result = lintMarkdown(text);
    const issues = issuesFor(result, MD004);
    expect(issues.map((issue) => [issue.line, issue.column])).toEqual([
      [1, 6],
      [2, 6],
    ]);
    expect(applyLintFix(text, issues[0])).toBe('hello\nworld\t\n');
    expect(applyLintFix(text, issues[1])).toBe('hello  \nworld\n');
  });

  test('preserves CRLF terminators when applying the fix', () => {
    const text = 'hello  \r\nworld\r\n';
    const issue = issuesFor(lintMarkdown(text), MD004)[0];
    expect(issue).toMatchObject({ line: 1, column: 6 });
    expect(applyLintFix(text, issue)).toBe('hello\r\nworld\r\n');
  });

  test('ignores trailing whitespace inside and on fenced code lines', () => {
    const text = '```js   \ncode   \n```\n';
    expect(issuesFor(lintMarkdown(text), MD004)).toEqual([]);
  });
});

describe('MD005 heading surrounding blank lines', () => {
  test('inserts a blank line after a heading and reports the end column', () => {
    const text = '# Title\ntext\n';
    const issues = issuesFor(lintMarkdown(text), MD005);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 1, column: 8 });
    expect(applyLintFix(text, issues[0])).toBe('# Title\n\ntext\n');
  });

  test('inserts a blank line before a heading', () => {
    const text = 'text\n# Title\n';
    const issues = issuesFor(lintMarkdown(text), MD005);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 2, column: 1 });
    expect(applyLintFix(text, issues[0])).toBe('text\n\n# Title\n');
  });

  test('fixes both sides across recomputation and preserves CRLF', () => {
    const text = 'text\n## Sub\ntext\n';
    const issues = issuesFor(lintMarkdown(text), MD005);
    expect(issues).toHaveLength(2);
    const afterBefore = applyLintFix(text, issues[0]);
    expect(afterBefore).toBe('text\n\n## Sub\ntext\n');
    const followUp = issuesFor(lintMarkdown(afterBefore), MD005);
    expect(followUp).toHaveLength(1);
    expect(applyLintFix(afterBefore, followUp[0])).toBe('text\n\n## Sub\n\ntext\n');

    const beforeCrlf = 'text\r\n# Title\r\n';
    const beforeIssue = issuesFor(lintMarkdown(beforeCrlf), MD005)[0];
    expect(applyLintFix(beforeCrlf, beforeIssue)).toBe('text\r\n\r\n# Title\r\n');

    const afterCrlf = '# Title\r\ntext\r\n';
    const afterIssue = issuesFor(lintMarkdown(afterCrlf), MD005)[0];
    expect(applyLintFix(afterCrlf, afterIssue)).toBe('# Title\r\n\r\ntext\r\n');
  });

  test('skips start and end of file and accepts blank-line padding', () => {
    expect(issuesFor(lintMarkdown('# Title\n'), MD005)).toEqual([]);
    expect(issuesFor(lintMarkdown('# Title\n\nText\n'), MD005)).toEqual([]);

    const atEnd = lintMarkdown('text\n# Title');
    expect(issuesFor(atEnd, MD005)).toHaveLength(1);
    expect(issuesFor(atEnd, MD005)[0].line).toBe(2);
  });

  test('ignores heading-like text inside fenced code', () => {
    expect(issuesFor(lintMarkdown('```\n# not heading\ntext\n```\n'), MD005)).toEqual([]);
  });
});

describe('MD006 list surrounding blank lines', () => {
  test('flags a list preceded by a paragraph without a blank line', () => {
    const text = 'Paragraph text.\n- item\n';
    const issues = issuesFor(lintMarkdown(text), MD006);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 2, column: 1 });
    expect(issues[0].message).toBe('List should be preceded by a blank line');
  });

  test('flags a list followed by a paragraph without a blank line', () => {
    const text = '- item\ntext after\n';
    const issues = issuesFor(lintMarkdown(text), MD006);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 1, column: 7 });
    expect(issues[0].message).toBe('List should be followed by a blank line');
  });

  test('reports both sides for a list sandwiched between paragraphs', () => {
    const text = 'before\n- item\nafter\n';
    const issues = issuesFor(lintMarkdown(text), MD006);
    expect(issues.map((issue) => [issue.line, issue.column])).toEqual([
      [2, 1],
      [2, 7],
    ]);
  });

  test('accepts blank lines around lists and ordered lists', () => {
    expect(issuesFor(lintMarkdown('before\n\n- item\n\nafter\n'), MD006)).toEqual([]);

    const ordered = '- first\n\n1. one\n2. two\n\nafter\n';
    expect(issuesFor(lintMarkdown(ordered), MD006)).toEqual([]);
  });

  test('flags ordered lists adjacent to paragraphs', () => {
    const text = 'para\n1. one\n2. two\nafter\n';
    const issues = issuesFor(lintMarkdown(text), MD006);
    expect(issues.map((issue) => [issue.line, issue.column])).toEqual([
      [2, 1],
      [3, 7],
    ]);
  });

  test('does not false-positive on indented continuation lines', () => {
    const text = 'before\n- item\n  continued text\n';
    const issues = issuesFor(lintMarkdown(text), MD006);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 2, column: 1 });
  });

  test('does not treat headings or fenced code as adjacent paragraph lines', () => {
    expect(issuesFor(lintMarkdown('## Heading\n- item\n'), MD006)).toEqual([]);
    expect(issuesFor(lintMarkdown('```\npara\n- item\n```\n'), MD006)).toEqual([]);
    expect(issuesFor(lintMarkdown('```\ncode\n```\n- item\n'), MD006)).toEqual([]);
  });
});

describe('MD007 unbalanced inline emphasis', () => {
  test('flags unclosed single and double asterisk markers', () => {
    const single = issuesFor(lintMarkdown('This is *unclosed\n'), MD007);
    expect(single).toHaveLength(1);
    expect(single[0]).toMatchObject({ line: 1, column: 9 });

    const double = issuesFor(lintMarkdown('This is **unclosed\n'), MD007);
    expect(double).toHaveLength(1);
    expect(double[0]).toMatchObject({ line: 1, column: 9 });

    const mixed = issuesFor(lintMarkdown('Unclosed **bold* here\n'), MD007);
    expect(mixed).toHaveLength(1);
    expect(mixed[0]).toMatchObject({ line: 1, column: 10 });
  });

  test('accepts balanced emphasis combinations', () => {
    const text = '**bold** and *italic* and ***both*** and a*b*c\n';
    expect(issuesFor(lintMarkdown(text), MD007)).toEqual([]);
  });

  test('ignores inline code spans, fenced code and URLs', () => {
    expect(issuesFor(lintMarkdown('Use `*unclosed` and `**bold` here.\n'), MD007)).toEqual([]);
    expect(issuesFor(lintMarkdown('```\n*unclosed\n**bold\n```\n'), MD007)).toEqual([]);
    expect(
      issuesFor(lintMarkdown('See https://example.com/a*b and https://example.com/*x*\n'), MD007)
    ).toEqual([]);
    expect(issuesFor(lintMarkdown('See [link](https://example.com/*x*)\n'), MD007)).toEqual([]);
  });

  test('ignores escaped markers, bullets, thematic breaks and arithmetic', () => {
    expect(issuesFor(lintMarkdown('Escaped \\*star\n'), MD007)).toEqual([]);
    expect(issuesFor(lintMarkdown('* bullet item\n'), MD007)).toEqual([]);
    expect(issuesFor(lintMarkdown('***\n'), MD007)).toEqual([]);
    expect(issuesFor(lintMarkdown('2 * 3 = 6\n'), MD007)).toEqual([]);
  });

  test('reports each unbalanced line independently with accurate columns', () => {
    const text = 'a*b\n\n**bold**\n\nc**d*\n';
    const issues = issuesFor(lintMarkdown(text), MD007);
    expect(issues.map((issue) => [issue.line, issue.column])).toEqual([
      [1, 2],
      [5, 2],
    ]);
  });
});

describe('MD008 broken links', () => {
  test('flags links with empty or whitespace-only destinations', () => {
    const text = 'See [docs]() for more.\n';
    const issues = issuesFor(lintMarkdown(text), MD008);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 1, column: 5 });

    const spaced = issuesFor(lintMarkdown('See [docs](   ) for more.\n'), MD008);
    expect(spaced).toHaveLength(1);
    expect(spaced[0]).toMatchObject({ line: 1, column: 5 });
  });

  test('reports multiple links on one line in order', () => {
    const issues = issuesFor(lintMarkdown('[a]() [b]( )\n'), MD008);
    expect(issues.map((issue) => [issue.line, issue.column])).toEqual([
      [1, 1],
      [1, 7],
    ]);
  });

  test('accepts valid links and ignores code spans, fences and escaped brackets', () => {
    expect(issuesFor(lintMarkdown('[docs](https://example.com)\n'), MD008)).toEqual([]);
    expect(issuesFor(lintMarkdown('Use `[x]()` syntax\n'), MD008)).toEqual([]);
    expect(issuesFor(lintMarkdown('```\n[x]()\n```\n'), MD008)).toEqual([]);
    expect(issuesFor(lintMarkdown('Not a link \\[x]()\n'), MD008)).toEqual([]);
  });
});

describe('MD009 table separator rows', () => {
  test('flags a column count mismatch on the separator row', () => {
    const text = '| A | B |\n| --- |\n';
    const issues = issuesFor(lintMarkdown(text), MD009);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 2, column: 1, endLine: 2 });
    expect(issues[0].message).toContain('1 columns');
    expect(issues[0].message).toContain('2');
  });

  test('flags separator rows with invalid dashes', () => {
    const text = '| A | B |\n| --- | -- -- |\n';
    const issues = issuesFor(lintMarkdown(text), MD009);
    expect(issues).toHaveLength(1);
    expect(issues[0].line).toBe(2);
    expect(issues[0].message).toContain('cell 2');
    expect(issues[0].message).toContain('invalid dashes');
  });

  test('flags empty separator cells and colon-only cells', () => {
    expect(issuesFor(lintMarkdown('| A | B |\n| --- | |\n'), MD009)).toHaveLength(1);
    expect(issuesFor(lintMarkdown('| A | B |\n| : | --- |\n'), MD009)).toHaveLength(1);
  });

  test('accepts valid GFM tables with and without leading pipes', () => {
    const aligned = '| A | B |\n| :--- | ---: |\n| 1 | 2 |\n';
    expect(issuesFor(lintMarkdown(aligned), MD009)).toEqual([]);

    const unaligned = 'A | B\n--- | ---\n';
    expect(issuesFor(lintMarkdown(unaligned), MD009)).toEqual([]);

    const single = '| A |\n| --- |\n';
    expect(issuesFor(lintMarkdown(single), MD009)).toEqual([]);
  });

  test('does not flag setext headings, plain text or code-fenced tables', () => {
    expect(issuesFor(lintMarkdown('Title\n---\n'), MD009)).toEqual([]);
    expect(issuesFor(lintMarkdown('text\n--- | ---\n'), MD009)).toEqual([]);
    expect(issuesFor(lintMarkdown('```\n| A | B |\n| --- |\n```\n'), MD009)).toEqual([]);
  });

  test('ignores pipes inside inline code in the header row', () => {
    const text = '| `a|b` | C |\n| --- | --- |\n';
    expect(issuesFor(lintMarkdown(text), MD009)).toEqual([]);
  });
});

describe('MD010 task list spacing', () => {
  test('flags missing space after unchecked and checked boxes and inserts one', () => {
    const text = '- [ ]todo\n- [x]done\n';
    const result = lintMarkdown(text);
    const issues = issuesFor(result, MD010);
    expect(issues.map((issue) => [issue.line, issue.column])).toEqual([
      [1, 6],
      [2, 6],
    ]);
    expect(applyLintFix(text, issues[0])).toBe('- [ ] todo\n- [x]done\n');
    expect(applyLintFix(text, issues[1])).toBe('- [ ]todo\n- [x] done\n');

    let fixed = applyLintFix(text, issues[0]);
    const remaining = issuesFor(lintMarkdown(fixed), MD010);
    expect(remaining).toHaveLength(1);
    fixed = applyLintFix(fixed, remaining[0]);
    expect(fixed).toBe('- [ ] todo\n- [x] done\n');
    expect(issuesFor(lintMarkdown(fixed), MD010)).toEqual([]);
  });

  test('accepts checkboxes followed by a space or end of line', () => {
    expect(issuesFor(lintMarkdown('- [ ] todo\n- [x] done\n'), MD010)).toEqual([]);
    expect(issuesFor(lintMarkdown('- [ ]\n'), MD010)).toEqual([]);
    expect(issuesFor(lintMarkdown('- [ ]\ttext\n'), MD010)).toEqual([]);
  });

  test('handles ordered, nested and CRLF task items', () => {
    const ordered = issuesFor(lintMarkdown('1. [x]task\n'), MD010);
    expect(ordered).toHaveLength(1);
    expect(ordered[0]).toMatchObject({ line: 1, column: 7 });

    const nested = issuesFor(lintMarkdown('  - [ ]task\n'), MD010);
    expect(nested).toHaveLength(1);
    expect(nested[0]).toMatchObject({ line: 1, column: 8 });

    const crlf = '- [ ]todo\r\n';
    const issue = issuesFor(lintMarkdown(crlf), MD010)[0];
    expect(applyLintFix(crlf, issue)).toBe('- [ ] todo\r\n');
  });

  test('ignores task-like text inside fenced code', () => {
    expect(issuesFor(lintMarkdown('```\n- [ ]todo\n- [x]done\n```\n'), MD010)).toEqual([]);
  });
});

describe('MD011 line too long', () => {
  test('flags lines over the default 120 character limit as info', () => {
    const long = lintMarkdown(`${'a'.repeat(121)}\n`);
    const issues = issuesFor(long, MD011);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: 'info', line: 1, column: 1 });
    expect(issues[0].message).toContain('121');
    expect(issues[0].message).toContain('120');

    expect(issuesFor(lintMarkdown(`${'a'.repeat(120)}\n`), MD011)).toEqual([]);
  });

  test('honours a custom maxLineLength and disables when set to 0', () => {
    const flagged = issuesFor(lintMarkdown('abcdefghijk\n', { maxLineLength: 10 }), MD011);
    expect(flagged).toHaveLength(1);
    expect(flagged[0].message).toContain('10');

    expect(issuesFor(lintMarkdown('abcdefghij\n', { maxLineLength: 10 }), MD011)).toEqual([]);
    expect(issuesFor(lintMarkdown(`${'a'.repeat(500)}\n`, { maxLineLength: 0 }), MD011)).toEqual(
      []
    );
  });

  test('skips pure URL lines, pure markdown links and reference definitions', () => {
    const longUrl = `https://example.com/${'a'.repeat(150)}`;
    expect(issuesFor(lintMarkdown(`${longUrl}\n`), MD011)).toEqual([]);
    expect(issuesFor(lintMarkdown(`<${longUrl}>\n`), MD011)).toEqual([]);
    expect(issuesFor(lintMarkdown(`[text](${longUrl})\n`), MD011)).toEqual([]);
    expect(issuesFor(lintMarkdown(`[id]: ${longUrl}\n`), MD011)).toEqual([]);
  });

  test('ignores fenced code and excludes CR from CRLF line length', () => {
    const fenced = `\`\`\`\n${'x'.repeat(200)}\n\`\`\`\n`;
    expect(issuesFor(lintMarkdown(fenced), MD011)).toEqual([]);
    expect(issuesFor(lintMarkdown(`${'a'.repeat(120)}\r\n`), MD011)).toEqual([]);
    expect(issuesFor(lintMarkdown(`${'a'.repeat(121)}\r\n`), MD011)).toHaveLength(1);
  });

  test('still flags long headings and long table rows', () => {
    const heading = issuesFor(lintMarkdown(`# ${'a'.repeat(120)}\n`), MD011);
    expect(heading).toHaveLength(1);

    const tableRow = issuesFor(lintMarkdown(`| ${'a'.repeat(130)} |\n`), MD011);
    expect(tableRow).toHaveLength(1);
  });
});

describe('MD012 no trailing newline', () => {
  test('flags a missing final newline and appends one', () => {
    const text = '# Title';
    const result = lintMarkdown(text);
    const issues = issuesFor(result, MD012);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: 'info', line: 1, column: 8 });
    expect(applyLintFix(text, issues[0])).toBe('# Title\n');
  });

  test('reports the last line for multi-line content', () => {
    const text = 'a\nb';
    const issue = issuesFor(lintMarkdown(text), MD012)[0];
    expect(issue).toMatchObject({ line: 2, column: 2 });
    expect(applyLintFix(text, issue)).toBe('a\nb\n');
  });

  test('appends the file newline style for CRLF documents', () => {
    const text = 'a\r\nb';
    const issue = issuesFor(lintMarkdown(text), MD012)[0];
    expect(issue).toMatchObject({ line: 2, column: 2 });
    expect(applyLintFix(text, issue)).toBe('a\r\nb\r\n');
  });

  test('does not flag files that end with a newline or empty input', () => {
    expect(issuesFor(lintMarkdown('a\n'), MD012)).toEqual([]);
    expect(issuesFor(lintMarkdown('a\r\n'), MD012)).toEqual([]);
    expect(issuesFor(lintMarkdown(''), MD012)).toEqual([]);
  });
});

describe('MD013 inconsistent list markers', () => {
  test('flags the first mixed marker and replaces it with the first marker', () => {
    const text = '- one\n* two\n';
    const result = lintMarkdown(text);
    const issues = issuesFor(result, MD013);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 2, column: 1 });
    expect(issues[0].message).toContain('*');
    expect(issues[0].message).toContain('-');
    expect(applyLintFix(text, issues[0])).toBe('- one\n- two\n');
  });

  test('reports only the first mixed line per indent until recomputed', () => {
    const text = '- one\n* two\n+ three\n';
    const issues = issuesFor(lintMarkdown(text), MD013);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 2, column: 1 });

    const fixed = applyLintFix(text, issues[0]);
    expect(fixed).toBe('- one\n- two\n+ three\n');
    const followUp = issuesFor(lintMarkdown(fixed), MD013);
    expect(followUp).toHaveLength(1);
    expect(followUp[0]).toMatchObject({ line: 3, column: 1 });
  });

  test('tracks indent levels independently and preserves indentation in fixes', () => {
    const text = '- one\n  * nested\n  - nested two\n';
    const issues = issuesFor(lintMarkdown(text), MD013);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 3, column: 3 });
    expect(applyLintFix(text, issues[0])).toBe('- one\n  * nested\n  * nested two\n');
  });

  test('keeps the block across ordered items and indented continuation lines', () => {
    const ordered = issuesFor(lintMarkdown('- one\n1. ordered\n* two\n'), MD013);
    expect(ordered).toHaveLength(1);
    expect(ordered[0]).toMatchObject({ line: 3, column: 1 });

    const continuation = issuesFor(lintMarkdown('- one\n  continuation\n* two\n'), MD013);
    expect(continuation).toHaveLength(1);
    expect(continuation[0]).toMatchObject({ line: 3, column: 1 });
  });

  test('treats blank lines, unindented paragraphs and thematic breaks as block boundaries', () => {
    expect(issuesFor(lintMarkdown('- one\n\n* two\n'), MD013)).toEqual([]);
    expect(issuesFor(lintMarkdown('- one\n\nparagraph\n\n* two\n'), MD013)).toEqual([]);
    expect(issuesFor(lintMarkdown('- one\n---\n* two\n'), MD013)).toEqual([]);
    expect(issuesFor(lintMarkdown('```\n- one\n* two\n```\n'), MD013)).toEqual([]);
  });

  test('also checks task list markers and fixes the marker character', () => {
    const text = '- [ ] one\n* [x] two\n';
    const issues = issuesFor(lintMarkdown(text), MD013);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 2, column: 1 });
    expect(applyLintFix(text, issues[0])).toBe('- [ ] one\n- [x] two\n');
  });
});

describe('masking, CRLF handling and combined behaviour', () => {
  test('masks fenced code blocks for every prose rule', () => {
    const text = [
      '# Title',
      '',
      '```md',
      '### Jump   ',
      '- [ ]task',
      '* mixed',
      '- mixed',
      'Broken [x]()',
      '*unclosed',
      'x'.repeat(150),
      '```',
      '',
      'Done.',
      '',
    ].join('\n');
    expect(lintMarkdown(text).issues).toEqual([]);
  });

  test('masks tilde fences and multi-backtick inline code spans', () => {
    const fenced = '~~~\n*unclosed\n[x]()\n- [ ]task\n~~~\n';
    expect(lintMarkdown(fenced).issues).toEqual([]);
    expect(lintMarkdown('Use ``*unclosed`` and `[x]()` here.\n').issues).toEqual([]);
  });

  test('reports accurate line numbers and preserves CRLF in fixes', () => {
    const text = '# Title\r\n\r\nText  \r\n\r\n- [ ]task\r\n';
    const result = lintMarkdown(text);
    expect(result.issues.map((issue) => [issue.rule, issue.line, issue.column])).toEqual([
      [MD004, 3, 5],
      [MD010, 5, 6],
    ]);
    expect(applyLintFix(text, result.issues[0])).toBe('# Title\r\n\r\nText\r\n\r\n- [ ]task\r\n');
    expect(applyLintFix(text, result.issues[1])).toBe(
      '# Title\r\n\r\nText  \r\n\r\n- [ ] task\r\n'
    );
  });

  test('supports disabling individual rules without affecting others', () => {
    const text = 'x   \n# H\ntext\n';
    const all = lintMarkdown(text);
    expect(issuesFor(all, MD004)).toHaveLength(1);
    expect(issuesFor(all, MD005)).toHaveLength(2);

    const noTrailing = lintMarkdown(text, {
      rules: { [MD004]: false },
    });
    expect(issuesFor(noTrailing, MD004)).toEqual([]);
    expect(issuesFor(noTrailing, MD005)).toHaveLength(2);

    const noHeading = lintMarkdown(text, {
      rules: { [MD005]: false },
    });
    expect(issuesFor(noHeading, MD005)).toEqual([]);
    expect(issuesFor(noHeading, MD004)).toHaveLength(1);

    const unclosed = '```\ncode\n';
    expect(issuesFor(lintMarkdown(unclosed), MD003)).toHaveLength(1);
    expect(lintMarkdown(unclosed, { rules: { [MD003]: false } }).issues).toEqual([]);
  });
});

describe('applyLintFix and lintSummary', () => {
  test('applies removals and insertions without mutating the input', () => {
    const text = 'abc  \n';
    const issue = issuesFor(lintMarkdown(text), MD004)[0];
    const fixed = applyLintFix(text, issue);
    expect(fixed).toBe('abc\n');
    expect(text).toBe('abc  \n');

    expect(applyLintFix('abc', { fix: { start: 1, end: 1, replacement: '-' } })).toBe('a-bc');
    expect(applyLintFix('abc', { fix: { start: 0, end: 3, replacement: 'xyz' } })).toBe('xyz');
    expect(applyLintFix('abc', { fix: { start: 3, end: 3, replacement: '!' } })).toBe('abc!');
  });

  test('returns the original text for malformed or out-of-bounds fixes', () => {
    const text = 'abc  \n';
    const issue = issuesFor(lintMarkdown(text), MD004)[0];
    const invalidIssues = [
      null,
      undefined,
      {},
      { fix: null },
      { fix: { start: -1, end: 1, replacement: '' } },
      { fix: { start: 2, end: 1, replacement: '' } },
      { fix: { start: 0, end: 99, replacement: '' } },
      { fix: { start: 0.5, end: 1, replacement: '' } },
      { fix: { start: 0, end: 1, replacement: 42 } },
      { fix: { start: '0', end: 1, replacement: '' } },
    ];
    for (const invalid of invalidIssues) {
      expect(applyLintFix(text, invalid)).toBe(text);
    }
    expect(applyLintFix(null, issue)).toBeNull();
    expect(applyLintFix(123, issue)).toBe(123);
  });

  test('summarizes issues by severity', () => {
    expect(
      lintSummary([
        { severity: 'error' },
        { severity: 'warning' },
        { severity: 'info' },
        { severity: 'warning' },
      ])
    ).toEqual({ errors: 1, warnings: 2, infos: 1, total: 4 });
    expect(lintSummary([])).toEqual({ errors: 0, warnings: 0, infos: 0, total: 0 });
    expect(lintSummary(null)).toEqual({ errors: 0, warnings: 0, infos: 0, total: 0 });
    expect(lintSummary('not an array')).toEqual({
      errors: 0,
      warnings: 0,
      infos: 0,
      total: 0,
    });
  });

  test('lintMarkdown summary matches its issues', () => {
    const warningAndInfo = lintMarkdown('x   ');
    expect(warningAndInfo.summary).toEqual({
      errors: 0,
      warnings: 1,
      infos: 1,
      total: 2,
    });
    expect(warningAndInfo.summary).toEqual(lintSummary(warningAndInfo.issues));

    const errorOnly = lintMarkdown('```\ncode\n');
    expect(errorOnly.summary).toEqual({
      errors: 1,
      warnings: 0,
      infos: 0,
      total: 1,
    });
  });
});

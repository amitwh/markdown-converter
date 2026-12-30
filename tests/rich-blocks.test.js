/**
 * @jest-environment node
 *
 * Pure block helpers for Phase 3: task list scanning/toggling, GFM table
 * emission and callout blocks. The marked parity test renders real HTML and
 * compares rendered checkboxes with findTaskListLines().
 */

const { marked } = require('marked');
const {
  TASK_ITEM_RE,
  CALLOUT_TYPES,
  TABLE_ALIGNMENTS,
  findTaskListLines,
  getTaskToggleEdit,
  toggleTaskListItem,
  buildMarkdownTable,
  buildCallout,
} = require('../src/markdown/rich-blocks');

describe('TASK_ITEM_RE', () => {
  test('matches task markers with up to three leading spaces', () => {
    expect(TASK_ITEM_RE.test('- [ ] item')).toBe(true);
    expect(TASK_ITEM_RE.test('* [x] item')).toBe(true);
    expect(TASK_ITEM_RE.test('+ [X] item')).toBe(true);
    expect(TASK_ITEM_RE.test('1. [ ] item')).toBe(true);
    expect(TASK_ITEM_RE.test('10) [x] item')).toBe(true);
    expect(TASK_ITEM_RE.test('   - [ ] nested')).toBe(true);
    expect(TASK_ITEM_RE.test('    - [ ] indented')).toBe(false);
    expect(TASK_ITEM_RE.test('- [ ]no-space')).toBe(false);
    expect(TASK_ITEM_RE.test('- item')).toBe(false);
  });
});

describe('findTaskListLines', () => {
  test('finds unchecked, lowercase and uppercase checked items and markers', () => {
    const md = ['- [ ] first', '* [x] second', '+ [X] third', '1. [ ] fourth', '2) [x] fifth'].join(
      '\n'
    );
    expect(findTaskListLines(md)).toEqual([
      { line: 0, checked: false, checkboxOffset: 2 },
      { line: 1, checked: true, checkboxOffset: 2 },
      { line: 2, checked: true, checkboxOffset: 2 },
      { line: 3, checked: false, checkboxOffset: 3 },
      { line: 4, checked: true, checkboxOffset: 3 },
    ]);
  });

  test('includes nested task items and computes offsets with indentation', () => {
    const md = ['- [ ] parent', '  - [x] child', '    - [ ] too deep'].join('\n');
    expect(findTaskListLines(md)).toEqual([
      { line: 0, checked: false, checkboxOffset: 2 },
      { line: 1, checked: true, checkboxOffset: 4 },
    ]);
  });

  test('skips indented code and lines without a valid checkbox', () => {
    const md = [
      '    - [ ] indented code',
      '- plain item',
      '- [y] invalid marker',
      '- [] empty marker',
      '- [ ] valid',
    ].join('\n');
    expect(findTaskListLines(md)).toEqual([{ line: 4, checked: false, checkboxOffset: 2 }]);
  });

  test('skips backtick fences with info strings', () => {
    const md = ['- [ ] before', '```markdown', '- [ ] inside backticks', '```', '- [x] after'].join(
      '\n'
    );
    expect(findTaskListLines(md)).toEqual([
      { line: 0, checked: false, checkboxOffset: 2 },
      { line: 4, checked: true, checkboxOffset: 2 },
    ]);
  });

  test('skips tilde fences until a matching closing fence', () => {
    const md = [
      '~~~js',
      '- [ ] inside one',
      '~~~',
      '~~~',
      '- [ ] inside two',
      '~~~',
      '- [x] after',
    ].join('\n');
    expect(findTaskListLines(md)).toEqual([{ line: 6, checked: true, checkboxOffset: 2 }]);
  });

  test('a longer opening fence is not closed by a shorter run', () => {
    const md = ['````', '- [ ] inside', '```', '- [ ] still inside', '````', '- [ ] outside'].join(
      '\n'
    );
    expect(findTaskListLines(md)).toEqual([{ line: 5, checked: false, checkboxOffset: 2 }]);
  });

  test('handles CRLF line endings and checkbox offsets', () => {
    const md = '- [ ] one\r\n  - [x] two\r\n- [X] three';
    expect(findTaskListLines(md)).toEqual([
      { line: 0, checked: false, checkboxOffset: 2 },
      { line: 1, checked: true, checkboxOffset: 4 },
      { line: 2, checked: true, checkboxOffset: 2 },
    ]);
  });

  test('returns an empty array for empty or non-string input', () => {
    expect(findTaskListLines('')).toEqual([]);
    expect(findTaskListLines(null)).toEqual([]);
    expect(findTaskListLines(undefined)).toEqual([]);
  });
});

describe('getTaskToggleEdit and toggleTaskListItem', () => {
  test('unchecked → checked uses lowercase x at the exact offsets', () => {
    const md = '- [ ] first\n- [ ] second';
    expect(getTaskToggleEdit(md, 0)).toEqual({ from: 3, to: 4, insert: 'x' });
    expect(getTaskToggleEdit(md, 1)).toEqual({ from: 15, to: 16, insert: 'x' });
    expect(toggleTaskListItem(md, 0)).toBe('- [x] first\n- [ ] second');
    expect(toggleTaskListItem(md, 1)).toBe('- [ ] first\n- [x] second');
  });

  test('checked and uppercase X → unchecked inserts a space', () => {
    const md = '- [x] first\n- [X] second';
    expect(getTaskToggleEdit(md, 0)).toEqual({ from: 3, to: 4, insert: ' ' });
    expect(getTaskToggleEdit(md, 1)).toEqual({ from: 15, to: 16, insert: ' ' });
    expect(toggleTaskListItem(md, 0)).toBe('- [ ] first\n- [X] second');
    expect(toggleTaskListItem(md, 1)).toBe('- [x] first\n- [ ] second');
  });

  test('second task offsets are correct in a CRLF document', () => {
    const md = '- [ ] one\r\n  - [x] two\r\n- [X] three';
    expect(getTaskToggleEdit(md, 1)).toEqual({ from: 16, to: 17, insert: ' ' });
    expect(getTaskToggleEdit(md, 2)).toEqual({ from: 27, to: 28, insert: ' ' });
    expect(toggleTaskListItem(md, 1)).toBe('- [ ] one\r\n  - [ ] two\r\n- [X] three');
    expect(toggleTaskListItem(md, 0)).toBe('- [x] one\r\n  - [x] two\r\n- [X] three');
  });

  test('task items inside fenced code blocks do not shift ordinals', () => {
    const md = '```\n- [ ] fake\n```\n- [ ] real';
    expect(getTaskToggleEdit(md, 0)).toEqual({ from: 22, to: 23, insert: 'x' });
    expect(toggleTaskListItem(md, 0)).toBe('```\n- [ ] fake\n```\n- [x] real');
  });

  test('invalid ordinals return null and leave markdown unchanged', () => {
    const md = '- [ ] one';
    [-1, 1, 99, 1.5, NaN, '0', null, undefined].forEach((ordinal) => {
      expect(getTaskToggleEdit(md, ordinal)).toBeNull();
      expect(toggleTaskListItem(md, ordinal)).toBe(md);
    });
    expect(getTaskToggleEdit(null, 0)).toBeNull();
    expect(toggleTaskListItem(null, 0)).toBeNull();
  });
});

describe('marked parity', () => {
  test('rendered checkboxes match findTaskListLines order and checked state', () => {
    const md = [
      '- [ ] first',
      '  - [x] nested',
      '1. [X] ordered',
      '- plain item',
      '```js',
      '- [ ] fenced out',
      '```',
      '~~~',
      '- [ ] tilde out',
      '~~~',
      '- [ ] last',
    ].join('\n');

    const tasks = findTaskListLines(md);
    const html = marked.parse(md);
    const checkboxTags = html.match(/<input\b[^>]*type="checkbox"[^>]*>/g) || [];

    expect(tasks).toHaveLength(4);
    expect(checkboxTags).toHaveLength(tasks.length);

    const renderedChecked = checkboxTags.map((tag) => /\bchecked\b/.test(tag));
    expect(renderedChecked).toEqual(tasks.map((task) => task.checked));
    expect(tasks.map((task) => task.checked)).toEqual([false, true, true, false]);
  });
});

describe('buildMarkdownTable', () => {
  test('builds a basic table with a header row', () => {
    expect(
      buildMarkdownTable([
        ['Name', 'Role'],
        ['Alice', 'Dev'],
      ])
    ).toBe('| Name | Role |\n| :--- | :--- |\n| Alice | Dev |');
  });

  test('emits center and right alignment separators', () => {
    const grid = [
      ['A', 'B'],
      ['1', '2'],
    ];
    expect(buildMarkdownTable(grid, { alignment: 'center' })).toBe(
      '| A | B |\n| :---: | :---: |\n| 1 | 2 |'
    );
    expect(buildMarkdownTable(grid, { alignment: 'right' })).toBe(
      '| A | B |\n| ---: | ---: |\n| 1 | 2 |'
    );
  });

  test('hasHeader: false emits an empty header row and all rows in the body', () => {
    expect(
      buildMarkdownTable(
        [
          ['A', 'B'],
          ['C', 'D'],
        ],
        { hasHeader: false }
      )
    ).toBe('|  |  |\n| :--- | :--- |\n| A | B |\n| C | D |');
  });

  test('pads ragged rows with empty cells', () => {
    expect(buildMarkdownTable([['H1', 'H2', 'H3'], ['a'], ['b', 'c']])).toBe(
      '| H1 | H2 | H3 |\n| :--- | :--- | :--- |\n| a |  |  |\n| b | c |  |'
    );
  });

  test('trims cells, escapes pipes and converts newlines to <br>', () => {
    expect(
      buildMarkdownTable([
        [' Title ', 'A|B'],
        [' line1\nline2 ', ' c\r\nd '],
      ])
    ).toBe('| Title | A\\|B |\n| :--- | :--- |\n| line1<br>line2 | c<br>d |');
  });

  test('handles null/undefined cells as empty strings', () => {
    expect(buildMarkdownTable([[null, undefined]])).toBe('|  |  |\n| :--- | :--- |');
  });

  test('throws for empty grids, rows without columns or invalid alignment', () => {
    expect(() => buildMarkdownTable([])).toThrow();
    expect(() => buildMarkdownTable([[]])).toThrow();
    expect(() => buildMarkdownTable([['A']], { alignment: 'justify' })).toThrow();
    expect(() => buildMarkdownTable('not-a-grid')).toThrow();
    expect(() => buildMarkdownTable([['A'], 'not-a-row'])).toThrow();
    expect(TABLE_ALIGNMENTS).toEqual(['left', 'center', 'right']);
  });
});

describe('buildCallout', () => {
  test('builds all five callout types in lowercase', () => {
    CALLOUT_TYPES.forEach((type) => {
      expect(buildCallout(type, 'Body text')).toBe(`:::${type}\nBody text\n:::`);
    });
  });

  test('normalises uppercase and surrounding whitespace in the type', () => {
    expect(buildCallout('WARNING', 'Careful')).toBe(':::warning\nCareful\n:::');
    expect(buildCallout(' Tip ', 'Helpful')).toBe(':::tip\nHelpful\n:::');
  });

  test('trims content while preserving internal newlines', () => {
    expect(buildCallout('note', '  Line 1\nLine 2  ')).toBe(':::note\nLine 1\nLine 2\n:::');
  });

  test('empty content yields a blank body line', () => {
    expect(buildCallout('info', '')).toBe(':::info\n\n:::');
    expect(buildCallout('danger', '   ')).toBe(':::danger\n\n:::');
    expect(buildCallout('note', null)).toBe(':::note\n\n:::');
  });

  test('throws for invalid or non-string types', () => {
    ['error', 'warning extra', '', null, undefined, 42].forEach((type) => {
      expect(() => buildCallout(type, 'Body')).toThrow();
    });
  });
});

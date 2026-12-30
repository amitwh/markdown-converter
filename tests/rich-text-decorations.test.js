/**
 * @jest-environment jsdom
 *
 * Pure rich-span scanner and CodeMirror 6 decoration plugin tests.
 */

const { EditorState } = require('@codemirror/state');
const { EditorView } = require('@codemirror/view');
const { findRichSpans, richTextDecorations } = require('../src/renderer/rich-text-decorations');

describe('findRichSpans', () => {
  test('returns empty array for empty or non-string input', () => {
    expect(findRichSpans('')).toEqual([]);
    expect(findRichSpans(null)).toEqual([]);
    expect(findRichSpans(undefined)).toEqual([]);
  });

  test('finds highlight spans with full-construct offsets', () => {
    const spans = findRichSpans('a ==hi== b');
    expect(spans).toEqual([{ from: 2, to: 8, type: 'highlight' }]);
  });

  test('finds palette colour spans and lower-cases the name', () => {
    expect(findRichSpans('[red]{.red}')).toEqual([
      { from: 0, to: 11, type: 'color', color: 'red' },
    ]);
    expect(findRichSpans('x [y]{.BLUE} z')).toEqual([
      { from: 2, to: 12, type: 'color', color: 'blue' },
    ]);
  });

  test('finds custom hex colour spans', () => {
    expect(findRichSpans('[a]{color=#e5461f}')).toEqual([
      { from: 0, to: 18, type: 'color', color: '#e5461f' },
    ]);
    expect(findRichSpans('[a]{color=#ABC}')).toEqual([
      { from: 0, to: 15, type: 'color', color: '#abc' },
    ]);
  });

  test('finds sub, sup and underline spans', () => {
    const text = 'H~2~O x^2^ ++u++';
    const spans = findRichSpans(text);
    expect(spans).toEqual([
      { from: 1, to: 4, type: 'sub' },
      { from: 7, to: 10, type: 'sup' },
      { from: 11, to: 16, type: 'underline' },
    ]);
  });

  test('finds multiple constructs on the same line in order', () => {
    const spans = findRichSpans('==a== and [b]{.green} plus ~c~');
    expect(spans.map((span) => span.type)).toEqual(['highlight', 'color', 'sub']);
    expect(spans[1].color).toBe('green');
  });

  test('ignores spans inside fenced code blocks with backticks and tildes', () => {
    const text = [
      '==out==',
      '```',
      '==inside== [x]{.red} ~sub~',
      '```',
      '~~~',
      '==inside tilde==',
      '~~~',
      '==after==',
    ].join('\n');
    const spans = findRichSpans(text);
    expect(spans).toHaveLength(2);
    expect(text.slice(spans[0].from, spans[0].to)).toBe('==out==');
    expect(text.slice(spans[1].from, spans[1].to)).toBe('==after==');
  });

  test('ignores inline code spans and escaped markers', () => {
    const spans = findRichSpans('`==code==` and \\==escaped== and ==real==');
    expect(spans).toHaveLength(1);
    expect(spans[0].type).toBe('highlight');
  });

  test('ignores malformed and invalid constructs', () => {
    const malformed = [
      '==unclosed',
      '===triple===',
      '====quad====',
      '[x]{.chartreuse}',
      '[x]{color=#12}',
      '[x]{color=#ggg}',
      '[x]{color=javascript:alert(1)}',
      '~unclosed',
      '^unclosed',
      '++unclosed',
      '~~strike~~',
    ].join(' ');
    expect(findRichSpans(malformed)).toEqual([]);
  });

  test('ignores ~ inside GFM strikethrough but finds adjacent subscript', () => {
    const spans = findRichSpans('~~strike~~ and ~sub~');
    expect(spans).toEqual([{ from: 15, to: 20, type: 'sub' }]);
  });

  test('caps results at 500 spans', () => {
    const text = Array.from({ length: 600 }, () => '==x==').join(' ');
    const spans = findRichSpans(text);
    expect(spans).toHaveLength(500);
    expect(spans[499].type).toBe('highlight');
  });
});

describe('richTextDecorations plugin', () => {
  function mountEditor(doc) {
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    const view = new EditorView({
      state: EditorState.create({ doc, extensions: [richTextDecorations] }),
      parent,
    });
    return { parent, view };
  }

  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('decorates inner content while keeping delimiters visible', () => {
    const { parent, view } = mountEditor('a ==hi== b [red]{.red} ++u++ ~s~ ^p^');
    try {
      const highlight = parent.querySelector('.cm-rich-highlight');
      expect(highlight).not.toBeNull();
      expect(highlight.textContent).toBe('hi');
      expect(parent.querySelector('.cm-rich-color-red').textContent).toBe('red');
      expect(parent.querySelector('.cm-rich-underline').textContent).toBe('u');
      expect(parent.querySelector('.cm-rich-sub').textContent).toBe('s');
      expect(parent.querySelector('.cm-rich-sup').textContent).toBe('p');
      expect(parent.textContent).toContain('==hi==');
      expect(parent.textContent).toContain('[red]{.red}');
    } finally {
      view.destroy();
    }
  });

  test('applies inline style for custom hex colours', () => {
    const { parent, view } = mountEditor('[custom]{color=#abc}');
    try {
      const span = parent.querySelector('.cm-rich-color-custom');
      expect(span).not.toBeNull();
      expect(span.textContent).toBe('custom');
      expect(span.style.color).toBe('rgb(170, 187, 204)');
    } finally {
      view.destroy();
    }
  });

  test('does not decorate inside fenced code blocks', () => {
    const { parent, view } = mountEditor('```\n==code==\n```\n==text==');
    try {
      const marks = parent.querySelectorAll('.cm-rich-highlight');
      expect(marks).toHaveLength(1);
      expect(marks[0].textContent).toBe('text');
    } finally {
      view.destroy();
    }
  });
});

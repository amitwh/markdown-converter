/** @jest-environment node */

const {
  parseFrontmatter,
  serializeFrontmatter,
  updateFrontmatter,
  validateFrontmatter,
  hasFrontmatter,
  formatFrontmatterValue,
} = require('../src/markdown/frontmatter');

describe('parseFrontmatter', () => {
  test('returns defaults when the document has no frontmatter', () => {
    const doc = '# Heading\n\nSome text with --- inside.\n';
    const parsed = parseFrontmatter(doc);

    expect(parsed.hasFrontmatter).toBe(false);
    expect(parsed.frontmatter).toBeNull();
    expect(parsed.raw).toBe('');
    expect(parsed.body).toBe(doc);
    expect(parsed.bodyOffset).toBe(0);
    expect(parsed.delimiter).toBeNull();
    expect(parsed.lineEnding).toBe('\n');
    expect(parsed.errors).toEqual([]);
  });

  test('parses mapping scalars: strings, booleans, numbers, null and empty', () => {
    const doc = [
      '---',
      'title: Hello world',
      'draft: true',
      'published: false',
      'count: 42',
      'ratio: 3.5',
      'negative: -7',
      'exponent: 1e3',
      'empty:',
      'nothing: null',
      'tilde: ~',
      'quoted_num: "42"',
      '---',
      'body',
    ].join('\n');

    const parsed = parseFrontmatter(doc);

    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.errors).toEqual([]);
    expect(parsed.delimiter).toBe('---');
    expect(parsed.frontmatter).toEqual({
      title: 'Hello world',
      draft: true,
      published: false,
      count: 42,
      ratio: 3.5,
      negative: -7,
      exponent: 1000,
      empty: null,
      nothing: null,
      tilde: null,
      quoted_num: '42',
    });
    expect(parsed.body).toBe('body');
  });

  test('parses quoted strings with colons, hashes and escapes', () => {
    const doc =
      '---\n' +
      'url: "https://example.com/a#frag"\n' +
      "label: 'a: b # c'\n" +
      'plain_hash: a#b\n' +
      'commented: value # trailing comment\n' +
      "single: 'it''s fine'\n" +
      'escaped: "line1\\nline2\\t\\"quoted\\" \\\\ end"\n' +
      '---\n';

    const parsed = parseFrontmatter(doc);

    expect(parsed.errors).toEqual([]);
    expect(parsed.frontmatter).toEqual({
      url: 'https://example.com/a#frag',
      label: 'a: b # c',
      plain_hash: 'a#b',
      commented: 'value',
      single: "it's fine",
      escaped: 'line1\nline2\t"quoted" \\ end',
    });
  });

  test('strips inline comments only when # follows whitespace', () => {
    const parsed = parseFrontmatter('---\na: 1 # one\nb: x#y\nc: true # yes\n---\n');

    expect(parsed.errors).toEqual([]);
    expect(parsed.frontmatter).toEqual({ a: 1, b: 'x#y', c: true });
  });

  test('parses inline arrays of mixed scalars', () => {
    const doc = [
      '---',
      'tags: [alpha, beta]',
      "mixed: [1, true, null, 'quoted, with comma']",
      'empty: []',
      'with_comment: [a, b] # trailing comment',
      '---',
    ].join('\n');

    const parsed = parseFrontmatter(doc);

    expect(parsed.errors).toEqual([]);
    expect(parsed.frontmatter).toEqual({
      tags: ['alpha', 'beta'],
      mixed: [1, true, null, 'quoted, with comma'],
      empty: [],
      with_comment: ['a', 'b'],
    });
  });

  test('treats quotes inside the middle of an inline array item as literal', () => {
    const parsed = parseFrontmatter('---\nnames: [it\'s, "a, b", ok]\n---\n');

    expect(parsed.errors).toEqual([]);
    expect(parsed.frontmatter).toEqual({ names: ["it's", 'a, b', 'ok'] });
  });

  test('parses indented block lists and leaves a key with no items as null', () => {
    const doc = [
      '---',
      'authors:',
      '  - Alice',
      "  - 'Bob: Jr'",
      '  - 3',
      'empty_list:',
      'next: value',
      '---',
      'body',
    ].join('\n');

    const parsed = parseFrontmatter(doc);

    expect(parsed.errors).toEqual([]);
    expect(parsed.frontmatter).toEqual({
      authors: ['Alice', 'Bob: Jr', 3],
      empty_list: null,
      next: 'value',
    });
  });

  test('skips comment-only and blank lines inside frontmatter', () => {
    const parsed = parseFrontmatter('---\n# leading comment\n\ntitle: T\n# note\n---\nbody');

    expect(parsed.errors).toEqual([]);
    expect(parsed.frontmatter).toEqual({ title: 'T' });
    expect(parsed.body).toBe('body');
  });

  test('accepts keys containing dots, dashes and underscores', () => {
    const parsed = parseFrontmatter('---\na.b-c_d: 1\n_private: 2\n---\n');

    expect(parsed.errors).toEqual([]);
    expect(parsed.frontmatter).toEqual({ 'a.b-c_d': 1, _private: 2 });
  });

  test('parses CRLF documents and reports the CRLF line ending', () => {
    const doc = '---\r\ntitle: Hi\r\ntags:\r\n  - one\r\n  - two\r\n---\r\nLine 1\r\nLine 2\r\n';
    const parsed = parseFrontmatter(doc);

    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.lineEnding).toBe('\r\n');
    expect(parsed.raw).toBe('title: Hi\r\ntags:\r\n  - one\r\n  - two\r\n');
    expect(parsed.frontmatter).toEqual({ title: 'Hi', tags: ['one', 'two'] });
    expect(parsed.body).toBe('Line 1\r\nLine 2\r\n');
    expect(parsed.bodyOffset).toBe(doc.indexOf('Line 1'));
    expect(parsed.errors).toEqual([]);
    expect('---\r\n' + parsed.raw + parsed.delimiter + '\r\n' + parsed.body).toBe(doc);
  });

  test('reports malformed lines in errors but keeps parsed keys', () => {
    const doc = '---\ntitle: Good\nnot a mapping\n: missing key\n---\nbody';
    const parsed = parseFrontmatter(doc);

    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.frontmatter).toEqual({ title: 'Good' });
    expect(parsed.errors).toHaveLength(2);
    expect(parsed.errors[0].line).toBe(3);
    expect(parsed.errors[0].message).toMatch(/Malformed/);
    expect(parsed.errors[1].line).toBe(4);
    expect(parsed.body).toBe('body');
  });

  test('reports unterminated quotes and arrays without throwing', () => {
    const doc = '---\na: "broken\nb: [1, 2\nc: ok\n---\nbody';
    const parsed = parseFrontmatter(doc);

    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.errors).toHaveLength(2);
    expect(parsed.errors[0].message).toMatch(/Unterminated double-quoted/);
    expect(parsed.errors[1].message).toMatch(/Unterminated inline array/);
  });

  test('reports an unclosed opening delimiter and returns the whole document as body', () => {
    const doc = '---\ntitle: Hi\nbody without closing delimiter';
    const parsed = parseFrontmatter(doc);

    expect(parsed.hasFrontmatter).toBe(false);
    expect(parsed.frontmatter).toBeNull();
    expect(parsed.raw).toBe('');
    expect(parsed.body).toBe(doc);
    expect(parsed.bodyOffset).toBe(0);
    expect(parsed.delimiter).toBeNull();
    expect(parsed.errors).toEqual([
      { line: 1, message: 'Unclosed frontmatter delimiter: missing closing --- or ...' },
    ]);
  });

  test('reports a lone opening delimiter at EOF as unclosed', () => {
    const parsed = parseFrontmatter('---');

    expect(parsed.hasFrontmatter).toBe(false);
    expect(parsed.body).toBe('---');
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0].line).toBe(1);
  });

  test('accepts ... as closing delimiter and records it', () => {
    const doc = '---\ntitle: T\n...\nbody';
    const parsed = parseFrontmatter(doc);

    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.delimiter).toBe('...');
    expect(parsed.frontmatter).toEqual({ title: 'T' });
    expect(parsed.body).toBe('body');
    expect('---\n' + parsed.raw + parsed.delimiter + '\n' + parsed.body).toBe(doc);
  });

  test('allows trailing whitespace on the opening and closing delimiter lines', () => {
    const doc = '---   \ntitle: T\n---  \nbody';
    const parsed = parseFrontmatter(doc);

    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.frontmatter).toEqual({ title: 'T' });
    expect(parsed.body).toBe('body');
  });

  test('preserves body exactly, including later rules, CRLF lines and trailing spaces', () => {
    const body = '\n## Heading\r\n\r\n---\r\nend  \n\n';
    const doc = '---\ntitle: X\n---\n' + body;
    const parsed = parseFrontmatter(doc);

    expect(parsed.body).toBe(body);
    expect(parsed.bodyOffset).toBe(doc.length - body.length);
    expect(doc.slice(parsed.bodyOffset)).toBe(body);
  });

  test('handles a closing delimiter at EOF without a trailing newline', () => {
    const doc = '---\ntitle: T\n---';
    const parsed = parseFrontmatter(doc);

    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.frontmatter).toEqual({ title: 'T' });
    expect(parsed.body).toBe('');
    expect(parsed.bodyOffset).toBe(doc.length);
  });

  test('does not treat a horizontal rule later in the document as frontmatter', () => {
    const doc = '# Title\n\n---\n\nNot frontmatter\n\n---\n';
    const parsed = parseFrontmatter(doc);

    expect(parsed.hasFrontmatter).toBe(false);
    expect(parsed.frontmatter).toBeNull();
    expect(parsed.body).toBe(doc);
    expect(parsed.errors).toEqual([]);
    expect(hasFrontmatter(doc)).toBe(false);
  });

  test('does not treat a longer opening line like ---- as a delimiter', () => {
    const doc = '----\ntitle: T\n----\nbody';
    const parsed = parseFrontmatter(doc);

    expect(parsed.hasFrontmatter).toBe(false);
    expect(parsed.errors).toEqual([]);
    expect(parsed.body).toBe(doc);
  });

  test('handles a leading UTF-8 BOM and keeps bodyOffset relative to the original text', () => {
    const doc = '\uFEFF---\ntitle: Hi\n---\nbody';
    const parsed = parseFrontmatter(doc);

    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.frontmatter).toEqual({ title: 'Hi' });
    expect(parsed.raw).toBe('title: Hi\n');
    expect(parsed.body).toBe('body');
    expect(parsed.bodyOffset).toBe(doc.indexOf('body'));
    expect(doc.slice(parsed.bodyOffset)).toBe('body');
    expect(parsed.errors).toEqual([]);
  });

  test('hasFrontmatter is a boolean shorthand for well-formed frontmatter', () => {
    expect(hasFrontmatter('---\na: 1\n---\nbody')).toBe(true);
    expect(hasFrontmatter('just text')).toBe(false);
    expect(hasFrontmatter('---\na: 1')).toBe(false);
  });

  test('throws when given a non-string', () => {
    expect(() => parseFrontmatter(null)).toThrow(TypeError);
  });

  test('ignores list items without a preceding key and reports them', () => {
    const parsed = parseFrontmatter('---\n  - orphan\ntitle: T\n---\n');
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0].line).toBe(2);
    expect(parsed.frontmatter).toEqual({ title: 'T' });
  });

  test('reports nested collections but keeps parsing', () => {
    const parsed = parseFrontmatter('---\na: [[1, 2]]\nb: ok\n---\n');
    expect(parsed.frontmatter.b).toBe('ok');
    expect(parsed.errors.some((e) => /Nested collections/.test(e.message))).toBe(true);
  });

  test('stores a __proto__ key as an own property without polluting the prototype', () => {
    const parsed = parseFrontmatter('---\n__proto__: polluted\nsafe: yes\n---\n');

    expect(parsed.frontmatter.safe).toBe('yes');
    expect(Object.prototype.hasOwnProperty.call(parsed.frontmatter, '__proto__')).toBe(true);
    expect({}.polluted).toBeUndefined();
    expect(Object.getPrototypeOf(parsed.frontmatter)).toBe(Object.prototype);
  });
});

describe('serializeFrontmatter and formatFrontmatterValue', () => {
  test('formats plain and unsafe strings with quoting and escaping', () => {
    expect(formatFrontmatterValue('plain')).toBe('plain');
    expect(formatFrontmatterValue('simple value')).toBe('simple value');
    expect(formatFrontmatterValue('has: colon')).toBe("'has: colon'");
    expect(formatFrontmatterValue('tag#1')).toBe("'tag#1'");
    expect(formatFrontmatterValue('a, b')).toBe("'a, b'");
    expect(formatFrontmatterValue("it's")).toBe("'it''s'");
    expect(formatFrontmatterValue('true')).toBe("'true'");
    expect(formatFrontmatterValue('42')).toBe("'42'");
    expect(formatFrontmatterValue(' leading')).toBe("' leading'");
    expect(formatFrontmatterValue('trailing ')).toBe("'trailing '");
    expect(formatFrontmatterValue('')).toBe("''");
  });

  test('formats non-string scalars, arrays and nested objects', () => {
    expect(formatFrontmatterValue(null)).toBe('null');
    expect(formatFrontmatterValue(undefined)).toBe('null');
    expect(formatFrontmatterValue(true)).toBe('true');
    expect(formatFrontmatterValue(false)).toBe('false');
    expect(formatFrontmatterValue(12.5)).toBe('12.5');
    expect(formatFrontmatterValue(['a', 'b, c', 2, null])).toBe("[a, 'b, c', 2, null]");
    expect(formatFrontmatterValue({ a: 1 })).toBe('\'{"a":1}\'');
  });

  test('serializes an object in insertion order with default LF delimiters', () => {
    expect(serializeFrontmatter({ b: 2, a: 'x' })).toBe('---\nb: 2\na: x\n---\n');
  });

  test('supports custom line ending and closing delimiter', () => {
    expect(serializeFrontmatter({ b: 2, a: 'x' }, { lineEnding: '\r\n', delimiter: '...' })).toBe(
      '---\r\nb: 2\r\na: x\r\n...\r\n'
    );
  });

  test('returns an empty string for an empty object or only undefined values', () => {
    expect(serializeFrontmatter({})).toBe('');
    expect(serializeFrontmatter({ a: undefined, b: undefined })).toBe('');
  });

  test('round-trips every supported value through serialize and parse', () => {
    const original = {
      title: 'Hello: world # note',
      draft: false,
      count: 3,
      ratio: -1.5,
      empty: null,
      tags: ['a', 'b, c', "it's", 'true', '123', ''],
      simple: 'plain value',
      date: '2026-12-31',
      multiline: 'line 1\nline 2\ttab',
      'a.b-c_d': [1, 2, 3],
    };

    const block = serializeFrontmatter(original);
    expect(block.startsWith('---\n')).toBe(true);
    expect(block.endsWith('---\n')).toBe(true);

    const parsed = parseFrontmatter(block + '\nbody');
    expect(parsed.errors).toEqual([]);
    expect(parsed.frontmatter).toEqual(original);
    expect(parsed.body).toBe('\nbody');
  });

  test('throws when serializing a non-object', () => {
    expect(() => serializeFrontmatter(null)).toThrow(TypeError);
    expect(() => serializeFrontmatter([])).toThrow(TypeError);
  });
});

describe('updateFrontmatter', () => {
  test('sets, adds and removes keys in existing frontmatter', () => {
    const doc = '---\ntitle: Old\ntags: [a]\nkeep: yes\n---\n\nBody text\n';
    const updated = updateFrontmatter(doc, {
      title: 'New',
      added: 'value',
      tags: undefined,
      empty: null,
    });

    expect(updated).toBe(
      '---\ntitle: New\nkeep: yes\nadded: value\nempty: null\n---\n\nBody text\n'
    );
    expect(doc).toBe('---\ntitle: Old\ntags: [a]\nkeep: yes\n---\n\nBody text\n');
  });

  test('preserves the body exactly when updating existing frontmatter', () => {
    const body = '\n# Title\r\n\r\n---\r\nend  \n';
    const doc = '---\ntitle: Old\n---\n' + body;
    const updated = updateFrontmatter(doc, { title: 'New' });

    expect(updated).toBe('---\ntitle: New\n---\n' + body);
  });

  test('preserves a CRLF line ending and the original ... delimiter', () => {
    const doc = '---\r\ntitle: Old\r\n---\r\nBody\r\n';
    const crlf = updateFrontmatter(doc, { title: 'New' });
    expect(crlf).toBe('---\r\ntitle: New\r\n---\r\nBody\r\n');

    const dotted = '---\ntitle: Old\n...\nBody\n';
    expect(updateFrontmatter(dotted, { title: 'New' })).toBe('---\ntitle: New\n...\nBody\n');
  });

  test('keeps the closing delimiter newline state when the document ended without a newline', () => {
    expect(updateFrontmatter('---\ntitle: Old\n---', { title: 'New' })).toBe(
      '---\ntitle: New\n---'
    );
  });

  test('removes the frontmatter block when all keys are removed', () => {
    const updated = updateFrontmatter('---\ntitle: Old\n---\nBody\n', { title: undefined });
    expect(updated).toBe('Body\n');
  });

  test('prepends a new block followed by a blank line when no frontmatter exists', () => {
    const updated = updateFrontmatter('# Doc\n\nBody\n', { title: 'New', tags: ['a'] });

    expect(updated).toBe('---\ntitle: New\ntags: [a]\n---\n\n# Doc\n\nBody\n');
  });

  test('uses CRLF for a new block when the document uses CRLF', () => {
    const updated = updateFrontmatter('# Doc\r\n\r\nBody\r\n', { title: 'New' });
    expect(updated).toBe('---\r\ntitle: New\r\n---\r\n\r\n# Doc\r\n\r\nBody\r\n');
  });

  test('leaves the document unchanged when the patch has no defined keys', () => {
    const doc = '# Doc\n';
    expect(updateFrontmatter(doc, {})).toBe(doc);
    expect(updateFrontmatter(doc, { title: undefined })).toBe(doc);

    const emptyBlock = '---\n---\nBody\n';
    expect(updateFrontmatter(emptyBlock, { title: undefined })).toBe(emptyBlock);
    expect(updateFrontmatter(emptyBlock, { title: 'New' })).toBe('---\ntitle: New\n---\nBody\n');
  });

  test('returns just the block for an empty document and handles a BOM', () => {
    expect(updateFrontmatter('', { title: 'New' })).toBe('---\ntitle: New\n---\n');

    const withBom = updateFrontmatter('\uFEFF# Doc\n', { title: 'New' });
    expect(withBom).toBe('\uFEFF---\ntitle: New\n---\n\n# Doc\n');
  });

  test('does not mutate the patch or parsed values', () => {
    const patch = { title: 'New', remove: undefined };
    const snapshot = { ...patch };
    updateFrontmatter('---\ntitle: Old\nremove: x\n---\nbody', patch);
    expect(patch).toEqual(snapshot);
  });

  test('throws on invalid inputs', () => {
    expect(() => updateFrontmatter(null, {})).toThrow(TypeError);
    expect(() => updateFrontmatter('text', null)).toThrow(TypeError);
  });
});

describe('validateFrontmatter', () => {
  test('accepts supported scalar and array values, including date-like strings', () => {
    const result = validateFrontmatter({
      title: 'Hello',
      date: '2026-12-31',
      draft: false,
      count: 4,
      ratio: 1.25,
      empty: null,
      tags: ['a', 'b', 1, true, null],
      'a.b-c_d': 'ok',
    });

    expect(result).toEqual({ valid: true, errors: [] });
  });

  test('reports invalid keys and value types', () => {
    const result = validateFrontmatter({
      'bad key': 'x',
      nested: { a: 1 },
      deep: [['a']],
      fn: () => {},
      undef: undefined,
      nan: Number.NaN,
    });

    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => e.key)).toEqual([
      'bad key',
      'nested',
      'deep',
      'fn',
      'undef',
      'nan',
    ]);
    expect(result.errors.every((e) => typeof e.message === 'string')).toBe(true);
  });

  test('reports non-object input', () => {
    expect(validateFrontmatter(null)).toEqual({
      valid: false,
      errors: [{ message: 'Frontmatter must be a plain object' }],
    });
    expect(validateFrontmatter([]).valid).toBe(false);
    expect(validateFrontmatter('text').valid).toBe(false);
  });

  test('handles a __proto__ key without prototype pollution', () => {
    const object = JSON.parse('{"__proto__": "x"}');
    const result = validateFrontmatter(object);
    expect(result.valid).toBe(true);
    expect({}.x).toBeUndefined();
  });
});

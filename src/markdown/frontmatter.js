/**
 * Pure front-matter helpers for Markdown documents (v5 foundation, M2.4).
 *
 * Electron-free, DOM-free CommonJS; safe to require from the main process,
 * renderer, tests or a browser bundle (no Node built-ins are used).
 *
 * Delimiters
 * ----------
 * Front matter is recognised only at the very start of the document (an
 * optional UTF-8 BOM may precede it). The opening line must be exactly `---`
 * (trailing spaces/tabs and CRLF are tolerated); the closing line is either
 * `---` or `...` (again with optional trailing whitespace/CR). Documents that
 * merely contain a later horizontal rule `---` are not treated as having
 * front matter.
 *
 * `raw` is the exact text between the opening line ending and the start of the
 * closing delimiter line (so it includes the closing line's preceding line
 * ending). `body` is the exact substring after the closing delimiter line's
 * line ending (or the empty string when the closing line ends the file).
 * Consequently, for LF input, `openingLine + raw + closingLine + newline + body`
 * reconstructs the document (the BOM, if any, sits before the opening line).
 * `bodyOffset` is the index of `body` within the original input.
 *
 * Supported YAML subset
 * ---------------------
 * - `key: value` mappings with keys matching `[A-Za-z0-9_.-]+`.
 * - Plain strings, single-quoted strings (`''` escapes a quote), double-quoted
 *   strings (basic backslash escapes: `\\ \" \/ \b \f \n \r \t`), booleans
 *   (`true`/`false`), numbers (integer/float/exponent), `null`/`~`, inline
 *   arrays `[a, b, "c"]`, and indented block lists (`key:\n  - item`).
 * - An empty value (`key:`) parses as `null`.
 * - Inline comments starting with `#` are stripped from plain scalars only
 *   when the `#` is preceded by whitespace. Comment-only (`#`) and blank lines
 *   are skipped.
 * - Unterminated quotes/arrays, nested collections, and lines that are not
 *   mappings or list items are reported in `errors`; parsing continues and
 *   all successfully parsed keys are returned.
 *
 * Known limitations (documented, by design for a dependency-free parser)
 * ----------------------------------------------------------------------
 * - Comment lines, quoting style, indentation and key order from the source
 *   are not preserved by `updateFrontmatter`/`serializeFrontmatter`; comments
 *   are dropped on rewrite.
 * - Block scalars (`|`, `>`), flow mappings (`{a: b}`), anchors, tags,
 *   multi-line plain scalars and nested collections are not parsed.
 * - Duplicate keys: the last occurrence wins.
 * - `formatFrontmatterValue` serialises nested plain objects (and nested
 *   arrays inside arrays) as single-quoted JSON text, which parses back as a
 *   string; `validateFrontmatter` rejects such values.
 */

const KEY_RE = /^[A-Za-z0-9_.-]+$/;
const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const PLAIN_UNSAFE_START = /^[\s'"\[\]{}#&*!|>%@`?,:-]/;
const SINGLE_LINE_ENDING = '\n';
const CRLF_LINE_ENDING = '\r\n';

const SINGLE_ESCAPES = Object.freeze({
  n: '\n',
  r: '\r',
  t: '\t',
  b: '\b',
  f: '\f',
  '"': '"',
  '\\': '\\',
  '/': '/',
});

/**
 * @param {*} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return Object.prototype.toString.call(value) === '[object Object]';
}

/**
 * Define a key without invoking the `__proto__` setter, so untrusted
 * front-matter cannot alter the parsed object's prototype.
 * @param {object} target
 * @param {string} key
 * @param {*} value
 */
function setOwnKey(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Detect the first line ending used in `text` (defaults to LF).
 * @param {string} text
 * @returns {'\n'|'\r\n'}
 */
function detectLineEnding(text) {
  const lf = text.indexOf('\n');
  if (lf !== -1 && lf > 0 && text[lf - 1] === '\r') return CRLF_LINE_ENDING;
  return SINGLE_LINE_ENDING;
}

/**
 * Strip a trailing CR from a line body.
 * @param {string} line
 * @returns {string}
 */
function stripCR(line) {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/**
 * Split the raw front-matter text into logical lines (CR stripped).
 * `raw` always ends at a line boundary, so a trailing empty element is dropped.
 * @param {string} raw
 * @returns {string[]}
 */
function rawLines(raw) {
  if (raw === '') return [];
  const lines = raw.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.map(stripCR);
}

/**
 * Remove a trailing `#` comment that follows whitespace in a plain scalar.
 * @param {string} text
 * @returns {string}
 */
function stripPlainComment(text) {
  for (let i = 1; i < text.length; i += 1) {
    if (text[i] === '#' && (text[i - 1] === ' ' || text[i - 1] === '\t')) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text;
}

/**
 * Validate there is only whitespace/comment text after a closing quote or `]`.
 * @param {string} rest
 * @param {Array<{line: number, message: string}>} errors
 * @param {number} line
 */
function checkTrailing(rest, errors, line) {
  if (rest === '' || /^(?:[ \t]*#.*)?$/.test(rest)) return;
  errors.push({
    line,
    message: `Unexpected text after quoted value on line ${line}: ${rest.trim()}`,
  });
}

/**
 * Parse a single-quoted scalar (`'...'` with `''` escapes).
 * @param {string} s trimmed scalar starting with `'`
 * @param {Array<{line: number, message: string}>} errors
 * @param {number} line
 * @returns {string}
 */
function parseSingleQuoted(s, errors, line) {
  let out = '';
  for (let i = 1; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "'") {
      if (s[i + 1] === "'") {
        out += "'";
        i += 1;
        continue;
      }
      checkTrailing(s.slice(i + 1), errors, line);
      return out;
    }
    out += ch;
  }
  errors.push({ line, message: `Unterminated single-quoted string on line ${line}` });
  return out;
}

/**
 * Parse a double-quoted scalar with basic backslash escapes.
 * @param {string} s trimmed scalar starting with `"`
 * @param {Array<{line: number, message: string}>} errors
 * @param {number} line
 * @returns {string}
 */
function parseDoubleQuoted(s, errors, line) {
  let out = '';
  for (let i = 1; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\') {
      i += 1;
      if (i >= s.length) break;
      const next = s[i];
      if (next === 'u') {
        const hex = s.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
          continue;
        }
      }
      out += Object.prototype.hasOwnProperty.call(SINGLE_ESCAPES, next)
        ? SINGLE_ESCAPES[next]
        : next;
      continue;
    }
    if (ch === '"') {
      checkTrailing(s.slice(i + 1), errors, line);
      return out;
    }
    out += ch;
  }
  errors.push({ line, message: `Unterminated double-quoted string on line ${line}` });
  return out;
}

/**
 * Parse a quoted scalar when `s` starts with `'` or `"`.
 * @param {string} s
 * @param {Array<{line: number, message: string}>} errors
 * @param {number} line
 * @returns {string}
 */
function parseQuoted(s, errors, line) {
  return s[0] === "'" ? parseSingleQuoted(s, errors, line) : parseDoubleQuoted(s, errors, line);
}

/**
 * Parse a scalar (quoted string, boolean, number, null or plain string).
 * Inline collections are handled by `parseValue`.
 * @param {string} input
 * @param {Array<{line: number, message: string}>} errors
 * @param {number} line
 * @returns {string|number|boolean|null}
 */
function parseScalar(input, errors, line) {
  const s = input.trim();
  if (s === '') return null;
  if (s[0] === "'" || s[0] === '"') return parseQuoted(s, errors, line);

  const plain = stripPlainComment(s);
  if (plain === '') return null;
  if (plain === 'true') return true;
  if (plain === 'false') return false;
  if (plain === 'null' || plain === 'Null' || plain === 'NULL' || plain === '~') return null;
  if (NUMBER_RE.test(plain)) return Number(plain);
  return plain;
}

/**
 * Parse an inline array `[a, b, "c"]`.
 * @param {string} s trimmed value starting with `[`
 * @param {Array<{line: number, message: string}>} errors
 * @param {number} line
 * @returns {Array}
 */
function parseInlineArray(s, errors, line) {
  const items = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let closed = false;
  let i = 1;

  for (; i < s.length; i += 1) {
    const ch = s[i];
    if (inSingle) {
      current += ch;
      if (ch === "'") {
        if (s[i + 1] === "'") {
          current += "'";
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (inDouble) {
      current += ch;
      if (ch === '\\' && i + 1 < s.length) {
        current += s[i + 1];
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'" && current.trim() === '') {
      inSingle = true;
      current += ch;
      continue;
    }
    if (ch === '"' && current.trim() === '') {
      inDouble = true;
      current += ch;
      continue;
    }
    if (ch === ',') {
      items.push(current);
      current = '';
      continue;
    }
    if (ch === ']') {
      items.push(current);
      closed = true;
      break;
    }
    current += ch;
  }

  if (!closed) {
    errors.push({ line, message: `Unterminated inline array on line ${line}` });
    return [];
  }

  checkTrailing(s.slice(i + 1), errors, line);

  const result = [];
  for (const itemRaw of items) {
    const item = itemRaw.trim();
    if (item === '') continue;
    if (item[0] === '[' || item[0] === '{') {
      errors.push({
        line,
        message: `Nested collections are not supported in frontmatter on line ${line}`,
      });
      result.push(item);
      continue;
    }
    result.push(parseScalar(item, errors, line));
  }
  return result;
}

/**
 * Parse a mapping/list value (empty or `#`-only values become null).
 * @param {string} raw
 * @param {Array<{line: number, message: string}>} errors
 * @param {number} line
 * @returns {*}
 */
function parseValue(raw, errors, line) {
  const s = raw.trim();
  if (s === '' || s[0] === '#') return null;
  if (s[0] === '[') return parseInlineArray(s, errors, line);
  return parseScalar(s, errors, line);
}

/**
 * Parse the front-matter body lines into an object, collecting errors.
 * @param {string[]} lines
 * @param {Array<{line: number, message: string}>} errors
 * @returns {object}
 */
function parseMappingLines(lines, errors) {
  const result = {};
  let pendingListKey = null;

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const lineNumber = index + 2; // line 1 is the opening delimiter

    if (raw.trim() === '' || /^[ \t]*#/.test(raw)) continue;

    const listMatch = /^([ \t]+)-(?:[ \t]+(.*))?$/.exec(raw);
    if (listMatch) {
      if (pendingListKey === null) {
        errors.push({
          line: lineNumber,
          message: `List item without a preceding key on line ${lineNumber}`,
        });
        continue;
      }
      if (!Array.isArray(result[pendingListKey])) {
        setOwnKey(result, pendingListKey, []);
      }
      result[pendingListKey].push(parseValue(listMatch[2] || '', errors, lineNumber));
      continue;
    }

    if (/^[ \t]/.test(raw)) {
      errors.push({
        line: lineNumber,
        message: `Unexpected indentation on line ${lineNumber}`,
      });
      pendingListKey = null;
      continue;
    }

    const match = /^([A-Za-z0-9_.-]+):(.*)$/.exec(raw);
    if (!match) {
      errors.push({
        line: lineNumber,
        message: `Malformed frontmatter line ${lineNumber}: expected "key: value"`,
      });
      pendingListKey = null;
      continue;
    }

    const key = match[1];
    const rest = match[2];
    if (rest.trim() === '' || rest.trim()[0] === '#') {
      setOwnKey(result, key, null);
      pendingListKey = key;
      continue;
    }
    setOwnKey(result, key, parseValue(rest, errors, lineNumber));
    pendingListKey = null;
  }

  return result;
}

/**
 * Parse YAML-ish front matter from the start of a Markdown document.
 *
 * @param {string} text
 * @returns {{
 *   hasFrontmatter: boolean,
 *   frontmatter: object|null,
 *   raw: string,
 *   body: string,
 *   bodyOffset: number,
 *   delimiter: '---'|'...'|null,
 *   lineEnding: '\n'|'\r\n',
 *   errors: Array<{line: number, message: string}>
 * }}
 */
function parseFrontmatter(text) {
  if (typeof text !== 'string') {
    throw new TypeError('parseFrontmatter expects a string');
  }

  const errors = [];
  const bomLength = text.startsWith('\uFEFF') ? 1 : 0;
  const content = bomLength ? text.slice(1) : text;
  const lineEnding = detectLineEnding(content);

  const noFrontmatter = () => ({
    hasFrontmatter: false,
    frontmatter: null,
    raw: '',
    body: text,
    bodyOffset: 0,
    delimiter: null,
    lineEnding,
    errors,
  });

  const firstNewline = content.indexOf('\n');
  const firstLine =
    firstNewline === -1 ? stripCR(content) : stripCR(content.slice(0, firstNewline));

  if (!/^---[ \t]*$/.test(firstLine)) {
    return noFrontmatter();
  }

  if (firstNewline === -1) {
    errors.push({
      line: 1,
      message: 'Unclosed frontmatter delimiter: missing closing --- or ...',
    });
    return noFrontmatter();
  }

  const contentStart = firstNewline + 1;
  let pos = contentStart;
  let closingLineEnd = -1;
  let delimiter = null;

  while (pos <= content.length) {
    const newline = content.indexOf('\n', pos);
    const lineEnd = newline === -1 ? content.length : newline;
    const lineText = stripCR(content.slice(pos, lineEnd));
    const closing = /^(---|\.\.\.)[ \t]*$/.exec(lineText);
    if (closing) {
      delimiter = closing[1];
      closingLineEnd = newline === -1 ? content.length : newline + 1;
      break;
    }
    if (newline === -1) break;
    pos = newline + 1;
  }

  if (delimiter === null) {
    errors.push({
      line: 1,
      message: 'Unclosed frontmatter delimiter: missing closing --- or ...',
    });
    return noFrontmatter();
  }

  const raw = content.slice(contentStart, pos);
  const frontmatter = parseMappingLines(rawLines(raw), errors);
  const bodyOffset = bomLength + closingLineEnd;

  return {
    hasFrontmatter: true,
    frontmatter,
    raw,
    body: text.slice(bodyOffset),
    bodyOffset,
    delimiter,
    lineEnding,
    errors,
  };
}

/**
 * True when the document starts with a well-formed front-matter block.
 * @param {string} text
 * @returns {boolean}
 */
function hasFrontmatter(text) {
  return parseFrontmatter(text).hasFrontmatter;
}

/**
 * Single-quote a string for YAML (`'` becomes `''`).
 * @param {string} value
 * @returns {string}
 */
function quoteString(value) {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Double-quote a string containing control characters or line breaks, using
 * `\n`, `\t`, `\uXXXX` escapes so it stays on one line and round-trips.
 * @param {string} value
 * @returns {string}
 */
function doubleQuoteString(value) {
  let out = '"';
  for (const ch of value) {
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (ch === '\u007f' || ch.codePointAt(0) < 0x20) {
      out += `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
    } else {
      out += ch;
    }
  }
  return `${out}"`;
}

/**
 * Whether a string can be emitted as a plain YAML scalar and parse back as
 * the same string without quoting.
 * @param {string} value
 * @returns {boolean}
 */
function isSafePlainString(value) {
  if (value === '') return false;
  if (/^\s|\s$/.test(value)) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  if (/[:#,]/.test(value)) return false;
  if (/['"]/.test(value)) return false;
  if (PLAIN_UNSAFE_START.test(value)) return false;
  if (/^(?:true|false|null|~)$/i.test(value)) return false;
  if (NUMBER_RE.test(value)) return false;
  return true;
}

/**
 * Format a non-collection value as a YAML scalar.
 * @param {*} value
 * @returns {string}
 */
function formatScalar(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : quoteString(String(value));
  }
  if (typeof value === 'string') {
    if (/[\u0000-\u001f\u007f]/.test(value)) return doubleQuoteString(value);
    return isSafePlainString(value) ? value : quoteString(value);
  }
  if (typeof value === 'object') {
    return quoteString(JSON.stringify(value));
  }
  return quoteString(String(value));
}

/**
 * Format an array item; nested collections become quoted JSON text.
 * @param {*} item
 * @returns {string}
 */
function formatArrayItem(item) {
  if (Array.isArray(item) || isPlainObject(item)) {
    return quoteString(JSON.stringify(item));
  }
  return formatScalar(item);
}

/**
 * Format a supported front-matter value for serialisation.
 * - strings are emitted plain when safe, otherwise single-quoted (`'` -> `''`);
 *   strings containing control characters or line breaks are double-quoted with
 *   escapes so they stay on one line and round-trip
 * - booleans, finite numbers, `null`, arrays of scalars are handled
 * - `undefined` formats as `null`
 * - nested plain objects (and arrays within arrays) are serialised as
 *   single-quoted JSON text; they parse back as strings, and
 *   `validateFrontmatter` rejects them.
 *
 * @param {*} value
 * @returns {string}
 */
function formatFrontmatterValue(value) {
  if (Array.isArray(value)) {
    return `[${value.map(formatArrayItem).join(', ')}]`;
  }
  return formatScalar(value);
}

/**
 * Serialise an object as a front-matter block.
 *
 * Keys keep the object's own insertion order. Keys whose value is `undefined`
 * are skipped. An object with no serialisable keys returns `''`.
 * The returned block includes the trailing line ending after the closing
 * delimiter, e.g. `---\nkey: value\n---\n`.
 *
 * @param {object} object
 * @param {{lineEnding?: '\n'|'\r\n', delimiter?: '---'|'...'}} [options]
 * @returns {string}
 */
function serializeFrontmatter(object, options = {}) {
  if (!isPlainObject(object)) {
    throw new TypeError('serializeFrontmatter expects a plain object');
  }
  const lineEnding =
    options.lineEnding === CRLF_LINE_ENDING ? CRLF_LINE_ENDING : SINGLE_LINE_ENDING;
  const delimiter = options.delimiter === '...' ? '...' : '---';
  const keys = Object.keys(object).filter((key) => object[key] !== undefined);
  if (keys.length === 0) return '';

  const lines = keys.map((key) => `${key}: ${formatFrontmatterValue(object[key])}`);
  return ['---', ...lines, delimiter].join(lineEnding) + lineEnding;
}

/**
 * Merge a patch into a document's front matter without mutating either input.
 *
 * - `patch[key] === undefined` removes the key; `null` sets the key to null.
 * - Existing front matter: the merged object is re-serialised, preserving the
 *   document's original closing delimiter (`---` or `...`) and line ending, and
 *   the body is appended byte-for-byte. If every key is removed the block is
 *   dropped and only the body remains.
 * - No front matter: a new block is prepended followed by a blank line
 *   (`---\n...\n---\n\n` + text). A patch with no defined keys leaves the
 *   document untouched. An empty document yields the block alone.
 * - A leading UTF-8 BOM is preserved.
 *
 * @param {string} text
 * @param {object} patch
 * @returns {string}
 */
function updateFrontmatter(text, patch) {
  if (typeof text !== 'string') {
    throw new TypeError('updateFrontmatter expects a string');
  }
  if (!isPlainObject(patch)) {
    throw new TypeError('updateFrontmatter expects a plain object patch');
  }

  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const content = bom ? text.slice(1) : text;
  const parsed = parseFrontmatter(text);

  if (!parsed.hasFrontmatter) {
    const entries = Object.keys(patch).filter((key) => patch[key] !== undefined);
    if (entries.length === 0) return text;
    const object = {};
    for (const key of entries) setOwnKey(object, key, patch[key]);
    const lineEnding = detectLineEnding(content);
    const block = serializeFrontmatter(object, { lineEnding });
    if (block === '') return text;
    return bom + block + (content.length > 0 ? lineEnding + content : '');
  }

  const merged = {};
  for (const key of Object.keys(parsed.frontmatter)) {
    setOwnKey(merged, key, parsed.frontmatter[key]);
  }
  for (const key of Object.keys(patch)) {
    if (patch[key] === undefined) {
      delete merged[key];
    } else {
      setOwnKey(merged, key, patch[key]);
    }
  }

  const { delimiter, lineEnding, body } = parsed;
  if (Object.keys(merged).length === 0) {
    // An already-empty block with an undefined-only patch is left untouched;
    // removing the last remaining key drops the block entirely.
    return Object.keys(parsed.frontmatter).length === 0 ? text : bom + body;
  }

  let block = serializeFrontmatter(merged, { lineEnding, delimiter });
  const hadTrailingNewline = body.length > 0 || /[\r\n]$/.test(content);
  if (!hadTrailingNewline && block.endsWith(lineEnding)) {
    block = block.slice(0, -lineEnding.length);
  }
  return bom + block + body;
}

/**
 * Check whether a value is a scalar allowed in front matter.
 * @param {*} value
 * @returns {boolean}
 */
function isAllowedScalar(value) {
  if (value === null) return true;
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  return false;
}

/**
 * Validate a front-matter object's shape, keys and value types.
 * Allowed values: string (including date-like strings), finite number,
 * boolean, null, or an array of those scalars.
 *
 * @param {object} object
 * @returns {{valid: boolean, errors: Array<{key?: string, message: string}>}}
 */
function validateFrontmatter(object) {
  const errors = [];
  if (!isPlainObject(object)) {
    return { valid: false, errors: [{ message: 'Frontmatter must be a plain object' }] };
  }

  for (const key of Object.keys(object)) {
    if (!KEY_RE.test(key)) {
      errors.push({
        key,
        message: `Invalid frontmatter key "${key}": use only A-Za-z0-9_.-`,
      });
      continue;
    }
    const value = object[key];
    if (Array.isArray(value)) {
      if (!value.every(isAllowedScalar)) {
        errors.push({
          key,
          message: `Invalid value for frontmatter key "${key}": array items must be scalars`,
        });
      }
    } else if (!isAllowedScalar(value)) {
      errors.push({
        key,
        message: `Invalid value for frontmatter key "${key}": unsupported type`,
      });
    }
  }

  return { valid: errors.length === 0, errors };
}

module.exports = {
  parseFrontmatter,
  serializeFrontmatter,
  updateFrontmatter,
  validateFrontmatter,
  hasFrontmatter,
  formatFrontmatterValue,
};

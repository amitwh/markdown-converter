/**
 * Pure translator: Visio (.vsdx) page → flow model.
 *
 * Reads a .vsdx OOXML archive with JSZip (works in Node and in the sandboxed
 * flowchart renderer — no Node fs, no DOM) and produces the same model
 * consumed by `loadFlowModel()` in `src/flowchart-editor/model.js`:
 *
 *   node: { id, shapeId, kind, label, x, y, width, height, fillColor?, strokeColor? }
 *   edge: { id, fromNodeId, toNodeId, kind, label, strokeColor? }
 *
 * Node `shapeId` values match `src/flowchart-editor/shapes.js` (`process`,
 * `startEnd`, `decision`, `document`, `data`, `subprocess`, `database`,
 * `manualInput`, `delay`); `kind` carries the closest Mermaid kind.
 * Edge kinds are `solid` / `dotted` / `thick`.
 *
 * Pages (multi-page import):
 *   - `visio/pages/pages.xml` supplies the ordered `<Page>` list with display
 *     names (`Name`, falling back to `NameU`). Each page's `<Rel r:id="…"/>`
 *     resolves through `visio/pages/_rels/pages.xml.rels` to its `pageN.xml`
 *     part when the relationship target exists; otherwise pages fall back to
 *     the next unused `visio/pages/pageM.xml` in order.
 *   - When pages.xml is absent or unusable, pages are the numerically sorted
 *     `visio/pages/pageN.xml` entries (display name `Page N`).
 *   - `fromVsdx(bytes, options)` imports page index 0 by default. Pass
 *     `options.pageIndex` (0-based integer) or `options.pageName` (matches the
 *     display name or `NameU`, exact first then case-insensitive) to pick
 *     another page. `pageIndex` wins when both are supplied. The result
 *     carries `pageIndex`, `pageCount`, `pageName` and `pageNames`.
 *   - `listVsdxPages(bytes)` enumerates `{ pages: [{ index, name, fileName }],
 *     errors, warnings }` without reading/importing page shapes; `fileName` is
 *     the part name relative to `visio/pages/` (e.g. `page1.xml`).
 *
 * Supported subset:
 *   - Shapes with direct `<Cell N="PinX" V="…"/>` cells (real Visio) or the
 *     `<XForm><PinX>…</PinX></XForm>` layout written by
 *     `flowchart-vsdx-export.js`, so exports round-trip.
 *   - Geometry in Visio inches (origin bottom-left, Y up) converted to editor
 *     pixels at 72 px/in with Y flipped using the page height (page sheet,
 *     else pages.xml/document.xml, else 11 in).
 *   - Style: `FillForegnd` / `FillPattern`, `LineColor` / `LinePattern`,
 *     the exporter's `<Fill Foreground="…"/>`, Visio `RGB(...)` /
 *     `THEMEGUARD(RGB(...))` values and the document.xml `Colors` index table.
 *   - Shape kind heuristics from `visio/masters/masters.xml` master names and
 *     the shape's `NameU` / `Name` (Decision, Start/End/Terminator, Database/
 *     Cylinder, Document, Data, Delay, Manual Input, Subprocess, Process).
 *   - Groups: a group with a recognised flow master name, or with its own
 *     label, becomes a single node (label falls back to child text); an
 *     unlabelled group wrapper is flattened with its child offset applied.
 *   - Connectors: 1-D shapes with `BeginX`/`BeginY`/`EndX`/`EndY` (or
 *     "Dynamic connector" names). Endpoints resolve from `<Connects>` glue
 *     records (`FromSheet` connector → `ToSheet` shape) with a nearest-node
 *     fallback for Begin/End coordinates; exporter-style `<Connect>` records
 *     between node shapes import as direct edges.
 *
 * Limitations (by design):
 *   - No DOM/DOMParser: a small tolerant XML tokenizer handles comments,
 *     CDATA, processing instructions, entities, arbitrary attribute order and
 *     nesting.
 *   - Only the selected page's shapes/connectors; stencil masters, layers,
 *     themes, embedded images, text formatting and sub-shape geometry are not
 *     read.
 *   - No zlib dependency of our own: JSZip handles ZIP decompression.
 *   - Caps: MAX_NODES shapes, MAX_EDGES connectors, MAX_ZIP_ENTRIES archive
 *     entries, MAX_XML_CHARS per XML part, MAX_GROUP_DEPTH nesting.
 *
 * Never throws: fatal problems return `{ nodes: [], edges: [], errors: [msg],
 * warnings: [], pageIndex, pageCount, pageName, pageNames }`; recoverable
 * skips are listed in `warnings`.
 *
 * @module flowchart-vsdx-import
 */

'use strict';

const JSZip = require('jszip');

const PX_PER_INCH = 72;
const DEFAULT_PAGE_HEIGHT_IN = 11;
const DEFAULT_NODE_WIDTH = 120;
const DEFAULT_NODE_HEIGHT = 60;
const MAX_NODES = 2000;
const MAX_EDGES = 4000;
const MAX_ZIP_ENTRIES = 5000;
const MAX_XML_CHARS = 10 * 1024 * 1024;
const MAX_GROUP_DEPTH = 10;
const MAX_ENDPOINT_DISTANCE = 120;
const MAX_WARNINGS = 100;

const NON_BINARY_ERROR = 'VSDX input must be a Uint8Array, ArrayBuffer, or Buffer.';
const EMPTY_INPUT_ERROR = 'Empty VSDX input.';
const NOT_ZIP_ERROR = 'Not a VSDX file — expected a ZIP archive.';
const CORRUPT_ERROR = 'Invalid or corrupt VSDX archive.';
const TOO_MANY_ENTRIES_ERROR = 'VSDX archive has too many entries.';
const NO_PAGE_ERROR = 'No Visio page XML found in the VSDX archive.';
const PAGE_TOO_LARGE_ERROR = 'Visio page XML exceeds the supported size limit.';
const MALFORMED_PAGE_ERROR = 'Invalid or malformed Visio page XML.';
const NO_SHAPES_ERROR = 'No shapes found in the Visio page.';
const INVALID_PAGE_INDEX_ERROR = 'Page index must be a non-negative integer.';

const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

const XML_ENTITIES = Object.assign(Object.create(null), {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
});

// Default Visio colour indices (ColourEntry IX) when document.xml is absent.
const DEFAULT_COLOR_INDEX = Object.assign(Object.create(null), {
  0: '#000000',
  1: '#ffffff',
  2: '#ff0000',
  3: '#00ff00',
  4: '#0000ff',
  5: '#ffff00',
  6: '#ff00ff',
  7: '#00ffff',
});

const PROCESS_KIND = { shapeId: 'process', kind: 'process' };
const DECISION_KIND = { shapeId: 'decision', kind: 'decision' };
const START_END_KIND = { shapeId: 'startEnd', kind: 'terminator' };
const DATABASE_KIND = { shapeId: 'database', kind: 'process' };
const DOCUMENT_KIND = { shapeId: 'document', kind: 'document' };
const DATA_KIND = { shapeId: 'data', kind: 'process' };
const SUBPROCESS_KIND = { shapeId: 'subprocess', kind: 'subroutine' };
const MANUAL_INPUT_KIND = { shapeId: 'manualInput', kind: 'process' };
const DELAY_KIND = { shapeId: 'delay', kind: 'process' };

// ---------------------------------------------------------------------------
// Binary helpers
// ---------------------------------------------------------------------------

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input && Object.prototype.toString.call(input) === '[object ArrayBuffer]') {
    try {
      return new Uint8Array(input);
    } catch {
      return null;
    }
  }
  return null;
}

function hasZipSignature(bytes) {
  if (!bytes || bytes.length < 4) return false;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return (
    (bytes[2] === 0x03 && bytes[3] === 0x04) ||
    (bytes[2] === 0x05 && bytes[3] === 0x06) ||
    (bytes[2] === 0x07 && bytes[3] === 0x08)
  );
}

function containsAscii(bytes, needle) {
  const length = needle.length;
  if (!length || bytes.length < length) return false;
  const first = needle.charCodeAt(0);
  const limit = bytes.length - length;
  for (let i = 0; i <= limit; i += 1) {
    if (bytes[i] !== first) continue;
    let matched = true;
    for (let j = 1; j < length; j += 1) {
      if (bytes[i + j] !== needle.charCodeAt(j)) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

/**
 * Quick check for a .vsdx archive: ZIP signature plus a Visio pages entry
 * name in the raw bytes (ZIP central-directory names are stored as plain
 * ASCII for standard archives). Rejects non-binary input.
 *
 * @param {Uint8Array|ArrayBuffer|Buffer} input
 * @returns {boolean}
 */
function isVsdxBytes(input) {
  const bytes = toUint8Array(input);
  if (!bytes || !hasZipSignature(bytes)) return false;
  return containsAscii(bytes, 'visio/pages/page') || containsAscii(bytes, 'visio\\pages\\page');
}

/**
 * @param {string} name - filename or path
 * @returns {boolean}
 */
function isVsdxFilename(name) {
  if (typeof name !== 'string') return false;
  return /\.vsdx$/i.test(name.trim());
}

// ---------------------------------------------------------------------------
// Small tolerant XML parser (no DOM)
// ---------------------------------------------------------------------------

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function decodeNumericEntity(body) {
  const isHex = body[1] === 'x' || body[1] === 'X';
  const digits = isHex ? body.slice(2) : body.slice(1);
  const code = parseInt(digits, isHex ? 16 : 10);
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return null;
  try {
    return String.fromCodePoint(code);
  } catch {
    return null;
  }
}

function decodeXmlEntities(text) {
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body[0] === '#') {
      const decoded = decodeNumericEntity(body);
      return decoded === null ? match : decoded;
    }
    const lower = body.toLowerCase();
    return hasOwn(XML_ENTITIES, lower) ? XML_ENTITIES[lower] : match;
  });
}

function localName(name) {
  const text = String(name || '');
  const colon = text.lastIndexOf(':');
  return (colon >= 0 ? text.slice(colon + 1) : text).toLowerCase();
}

function tokenizeXml(source) {
  const tokens = [];
  const len = source.length;
  let pos = 0;

  while (pos < len) {
    const lt = source.indexOf('<', pos);
    if (lt === -1) {
      if (pos < len) tokens.push({ type: 'text', value: decodeXmlEntities(source.slice(pos)) });
      break;
    }
    if (lt > pos) {
      tokens.push({ type: 'text', value: decodeXmlEntities(source.slice(pos, lt)) });
    }
    pos = lt;

    if (source.startsWith('<!--', pos)) {
      const end = source.indexOf('-->', pos + 4);
      if (end === -1) break;
      pos = end + 3;
      continue;
    }

    if (source.startsWith('<![CDATA[', pos)) {
      const end = source.indexOf(']]>', pos + 9);
      if (end === -1) break;
      tokens.push({ type: 'text', value: source.slice(pos + 9, end) });
      pos = end + 3;
      continue;
    }

    if (source.startsWith('<?', pos) || source.startsWith('<!', pos)) {
      const end = source.indexOf('>', pos + 2);
      if (end === -1) break;
      pos = end + 1;
      continue;
    }

    if (source[pos + 1] === '/') {
      let p = pos + 2;
      let name = '';
      while (p < len && /[A-Za-z0-9:_.-]/.test(source[p])) {
        name += source[p];
        p += 1;
      }
      const end = source.indexOf('>', p);
      if (end === -1) break;
      if (name) tokens.push({ type: 'close', name: localName(name) });
      pos = end + 1;
      continue;
    }

    let p = pos + 1;
    let name = '';
    while (p < len && /[A-Za-z0-9:_.-]/.test(source[p])) {
      name += source[p];
      p += 1;
    }
    if (!name) {
      pos += 1;
      continue;
    }

    const attrs = Object.create(null);
    let selfClosing = false;
    let closed = false;

    while (p < len) {
      while (p < len && /\s/.test(source[p])) p += 1;
      if (p >= len) break;
      if (source[p] === '>') {
        p += 1;
        closed = true;
        break;
      }
      if (source[p] === '/' && source[p + 1] === '>') {
        selfClosing = true;
        p += 2;
        closed = true;
        break;
      }
      if (source[p] === '/') {
        p += 1;
        continue;
      }

      let attrName = '';
      while (p < len && !/[\s=/>]/.test(source[p])) {
        attrName += source[p];
        p += 1;
      }
      if (!attrName) {
        p += 1;
        continue;
      }
      while (p < len && /\s/.test(source[p])) p += 1;

      let rawValue = '';
      if (source[p] === '=') {
        p += 1;
        while (p < len && /\s/.test(source[p])) p += 1;
        const quote = source[p];
        if (quote === '"' || quote === "'") {
          p += 1;
          const start = p;
          while (p < len && source[p] !== quote) p += 1;
          rawValue = source.slice(start, p);
          if (p < len && source[p] === quote) p += 1;
        } else {
          const start = p;
          while (
            p < len &&
            !/[\s>]/.test(source[p]) &&
            !(source[p] === '/' && source[p + 1] === '>')
          ) {
            p += 1;
          }
          rawValue = source.slice(start, p);
        }
      }

      const key = attrName.toLowerCase();
      if (!UNSAFE_KEYS.has(key)) attrs[key] = decodeXmlEntities(rawValue);
    }

    if (!closed) break;
    tokens.push({ type: 'open', name: localName(name), attrs, selfClosing });
    pos = p;
  }

  return tokens;
}

function buildXmlTree(tokens) {
  const roots = [];
  const stack = [];

  for (const token of tokens) {
    if (token.type === 'open') {
      const node = {
        local: token.name,
        attrs: token.attrs,
        children: [],
        content: [],
      };
      const parent = stack.length ? stack[stack.length - 1] : null;
      if (parent) {
        parent.children.push(node);
        parent.content.push({ element: node });
      } else {
        roots.push(node);
      }
      if (!token.selfClosing) stack.push(node);
    } else if (token.type === 'close') {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].local === token.name) {
          stack.length = i;
          break;
        }
      }
    } else if (token.type === 'text' && stack.length) {
      stack[stack.length - 1].content.push({ text: token.value });
    }
  }

  return roots;
}

function parseXmlTree(text) {
  try {
    const source = String(text === null || text === undefined ? '' : text).replace(/^\uFEFF/, '');
    if (!source.trim()) return null;
    const roots = buildXmlTree(tokenizeXml(source));
    return roots.length ? roots : null;
  } catch {
    return null;
  }
}

function attr(node, name) {
  if (!node || !node.attrs) return '';
  const value = node.attrs[String(name).toLowerCase()];
  return typeof value === 'string' ? value : '';
}

function collectText(node) {
  if (!node) return '';
  let out = '';
  const stack = [node];
  while (stack.length) {
    const item = stack.pop();
    if (typeof item === 'string') {
      out += item;
      continue;
    }
    for (let i = item.content.length - 1; i >= 0; i -= 1) {
      const entry = item.content[i];
      if (hasOwn(entry, 'text')) stack.push(entry.text);
      else if (entry.element) stack.push(entry.element);
    }
  }
  return out;
}

function collectDescendants(roots, local) {
  const results = [];
  const initial = Array.isArray(roots) ? roots : [roots];
  const stack = [];
  for (let i = initial.length - 1; i >= 0; i -= 1) stack.push(initial[i]);
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;
    if (node.local === local) results.push(node);
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      stack.push(node.children[i]);
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// Values, geometry, colours
// ---------------------------------------------------------------------------

function normalizeKey(value) {
  return String(value === null || value === undefined ? '' : value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function nameTags(raw) {
  const tokens = String(raw || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return { tokens, joined: tokens.join('') };
}

function parseLength(raw) {
  if (raw === null || raw === undefined) return null;
  let text = String(raw).trim();
  if (!text) return null;
  text = text.replace(/\s*(?:in|inches|inch|in\.)$/i, '').trim();
  if (!text) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function normalizeLabel(raw) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .trim();
}

function normalizeHex(raw) {
  const match = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(String(raw || '').trim());
  if (!match) return null;
  const hex = match[1].toLowerCase();
  if (hex.length === 3) return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  return `#${hex}`;
}

function colorFromRaw(raw, colorTable) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;
  if (text.startsWith('#')) return normalizeHex(text);
  const rgb = /rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/i.exec(text);
  if (rgb) {
    const toHex = (component) =>
      Math.max(0, Math.min(255, Number(component)))
        .toString(16)
        .padStart(2, '0');
    return `#${toHex(rgb[1])}${toHex(rgb[2])}${toHex(rgb[3])}`;
  }
  // The exporter writes bare six-digit hex in <Fill Foreground="FFFFFF"/>.
  if (/^[0-9a-fA-F]{6}$/.test(text)) return `#${text.toLowerCase()}`;
  if (/^\d+$/.test(text) && colorTable) {
    const key = String(Number(text));
    if (hasOwn(colorTable, key)) return colorTable[key];
  }
  return null;
}

function buildColorTable(documentXml) {
  const table = Object.assign(Object.create(null), DEFAULT_COLOR_INDEX);
  const tree = documentXml ? parseXmlTree(documentXml) : null;
  if (!tree) return table;
  for (const entry of collectDescendants(tree, 'colorentry')) {
    const ix = attr(entry, 'ix').trim();
    if (!ix || !/^\d+$/.test(ix)) continue;
    const color = normalizeHex(attr(entry, 'rgb'));
    if (color) table[String(Number(ix))] = color;
  }
  return table;
}

function parseMasters(xml) {
  const map = new Map();
  const tree = xml ? parseXmlTree(xml) : null;
  if (!tree) return map;
  for (const master of collectDescendants(tree, 'master')) {
    const id = attr(master, 'id').trim();
    if (!id) continue;
    map.set(id, {
      nameU: attr(master, 'nameu').trim(),
      name: attr(master, 'name').trim(),
    });
  }
  return map;
}

function extractPageHeight(roots) {
  if (!roots || !roots.length) return null;
  for (const cell of collectDescendants(roots, 'cell')) {
    if (normalizeKey(attr(cell, 'n')) === 'pageheight') {
      const value = parseLength(attr(cell, 'v'));
      if (value !== null && value > 0) return value;
    }
  }
  for (const element of collectDescendants(roots, 'pageheight')) {
    const raw = attr(element, 'v') || collectText(element).trim();
    const value = parseLength(raw);
    if (value !== null && value > 0) return value;
  }
  return null;
}

function geometryFromCells(cells) {
  const pinX = parseLength(cells.get('pinx'));
  const pinY = parseLength(cells.get('piny'));
  if (pinX === null || pinY === null) return null;
  let width = parseLength(cells.get('width'));
  if (width === null || !(width > 0)) width = DEFAULT_NODE_WIDTH / PX_PER_INCH;
  let height = parseLength(cells.get('height'));
  if (height === null || !(height > 0)) height = DEFAULT_NODE_HEIGHT / PX_PER_INCH;
  let locPinX = parseLength(cells.get('locpinx'));
  if (locPinX === null) locPinX = width / 2;
  let locPinY = parseLength(cells.get('locpiny'));
  if (locPinY === null) locPinY = height / 2;
  return { pinX, pinY, width, height, locPinX, locPinY };
}

// ---------------------------------------------------------------------------
// Shape analysis
// ---------------------------------------------------------------------------

function collectShapeCells(shapeNode) {
  const cells = new Map();
  const put = (name, value) => {
    const key = normalizeKey(name);
    if (!key || UNSAFE_KEYS.has(key)) return;
    if (value === null || value === undefined) return;
    const text = String(value).trim();
    if (!text) return;
    cells.set(key, text);
  };

  for (const child of shapeNode.children) {
    if (child.local === 'cell') {
      put(attr(child, 'n'), attr(child, 'v'));
    } else if (child.local === 'xform') {
      // Exporter dialect: <XForm><PinX Unit="IN">2.5</PinX>…
      for (const xc of child.children) {
        if (xc.local === 'cell') {
          put(attr(xc, 'n'), attr(xc, 'v'));
        } else {
          const text = collectText(xc).trim();
          if (text) put(xc.local, text);
        }
      }
    } else if (child.local === 'section' && normalizeKey(attr(child, 'n')) === 'xform') {
      for (const sc of child.children) {
        if (sc.local === 'cell') {
          put(attr(sc, 'n'), attr(sc, 'v'));
        } else if (sc.local === 'row') {
          for (const rc of sc.children) {
            if (rc.local === 'cell') put(attr(rc, 'n'), attr(rc, 'v'));
          }
        }
      }
    } else if (
      child.local === 'pinx' ||
      child.local === 'piny' ||
      child.local === 'width' ||
      child.local === 'height' ||
      child.local === 'locpinx' ||
      child.local === 'locpiny'
    ) {
      const text = collectText(child).trim();
      if (text) put(child.local, text);
    }
  }

  return cells;
}

function nestedShapeNodes(shapeNode) {
  const out = [];
  for (const child of shapeNode.children) {
    if (child.local !== 'shapes') continue;
    for (const nested of child.children) {
      if (nested.local === 'shape') out.push(nested);
    }
  }
  return out;
}

function shapeNames(shapeNode, masterMap) {
  const names = [];
  const add = (value) => {
    if (typeof value === 'string' && value.trim()) names.push(value.trim());
  };
  const masterId = attr(shapeNode, 'master').trim();
  if (masterId && masterMap.has(masterId)) {
    const master = masterMap.get(masterId);
    add(master.nameU);
    add(master.name);
  }
  add(attr(shapeNode, 'nameu'));
  add(attr(shapeNode, 'name'));
  return names;
}

function readShapeInfo(shapeNode, masterMap) {
  const textNode = shapeNode.children.find((child) => child.local === 'text');
  const text = textNode ? normalizeLabel(collectText(textNode)) : '';
  let fillForeground = '';
  for (const child of shapeNode.children) {
    if (child.local !== 'fill') continue;
    const foreground = attr(child, 'foreground') || attr(child, 'foregnd');
    if (foreground) fillForeground = foreground;
  }
  return {
    id: attr(shapeNode, 'id').trim(),
    cells: collectShapeCells(shapeNode),
    names: shapeNames(shapeNode, masterMap),
    text,
    fillForeground,
    nested: nestedShapeNodes(shapeNode),
  };
}

function kindFromName(raw) {
  if (typeof raw !== 'string') return null;
  const { tokens, joined } = nameTags(raw);
  if (!tokens.length) return null;
  const hasToken = (...list) => list.some((token) => tokens.includes(token));
  const hasJoined = (...list) => list.some((part) => joined.includes(part));

  if (hasJoined('decision', 'diamond', 'rhombus')) return DECISION_KIND;
  if (hasToken('terminator', 'start', 'end', 'begin', 'finish', 'oval') || hasJoined('startend')) {
    return START_END_KIND;
  }
  if (hasJoined('database', 'cylinder', 'datastore')) return DATABASE_KIND;
  if (hasJoined('delay')) return DELAY_KIND;
  if (hasJoined('manualinput') || hasToken('manual')) return MANUAL_INPUT_KIND;
  if (hasJoined('document')) return DOCUMENT_KIND;
  if (hasJoined('subprocess', 'subroutine', 'predefinedprocess')) return SUBPROCESS_KIND;
  if (hasToken('data', 'parallelogram') || hasJoined('inputoutput')) return DATA_KIND;
  if (hasJoined('process')) return PROCESS_KIND;
  return null;
}

function kindFromNames(names) {
  for (const name of names) {
    const mapped = kindFromName(name);
    if (mapped) return mapped;
  }
  return null;
}

function isConnectorInfo(info) {
  const beginX = parseLength(info.cells.get('beginx'));
  const beginY = parseLength(info.cells.get('beginy'));
  const endX = parseLength(info.cells.get('endx'));
  const endY = parseLength(info.cells.get('endy'));
  if (beginX !== null && beginY !== null && endX !== null && endY !== null) return true;
  return info.names.some((name) => nameTags(name).joined.includes('dynamicconnector'));
}

function collectChildLabels(shapeNodes) {
  const parts = [];
  for (const node of shapeNodes) {
    const textNode = node.children.find((child) => child.local === 'text');
    if (!textNode) continue;
    const label = normalizeLabel(collectText(textNode));
    if (label) parts.push(label);
  }
  return parts.join(' ').trim();
}

function sanitizeShapeId(raw) {
  if (typeof raw !== 'string') return '';
  let id = raw.trim();
  if (!id) return '';
  id = id.replace(/[^A-Za-z0-9_.-]/g, '_');
  id = id.replace(/__proto__/gi, 'proto');
  if (UNSAFE_KEYS.has(id)) id = `shape_${id}`;
  return id;
}

function uniqueId(base, used) {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let suffix = 2;
  while (used.has(`${base}_${suffix}`)) suffix += 1;
  const id = `${base}_${suffix}`;
  used.add(id);
  return id;
}

// ---------------------------------------------------------------------------
// Model building
// ---------------------------------------------------------------------------

function warn(ctx, message) {
  if (ctx.warnings.length >= MAX_WARNINGS) return;
  ctx.warnings.push(message);
}

function addNode(ctx, info, mapped, offsetX, offsetY, label) {
  if (ctx.nodes.length >= MAX_NODES) {
    if (!ctx.nodeLimitHit) {
      ctx.nodeLimitHit = true;
      warn(ctx, `Shape limit (${MAX_NODES}) reached; remaining shapes were skipped.`);
    }
    return;
  }

  const geometry = geometryFromCells(info.cells);
  if (!geometry) {
    warn(ctx, `Skipped shape "${info.id || '?'}": missing PinX/PinY geometry.`);
    return;
  }

  const centerXIn = offsetX + geometry.pinX - geometry.locPinX + geometry.width / 2;
  const centerYIn = offsetY + geometry.pinY - geometry.locPinY + geometry.height / 2;
  const width = Math.max(1, Math.round(geometry.width * PX_PER_INCH));
  const height = Math.max(1, Math.round(geometry.height * PX_PER_INCH));
  const centerX = centerXIn * PX_PER_INCH;
  const centerY = (ctx.pageHeight - centerYIn) * PX_PER_INCH;

  const base = info.id ? `n_${sanitizeShapeId(info.id)}` : `n_auto_${ctx.nodeSeq++}`;
  const id = uniqueId(base, ctx.usedNodeIds);

  const node = {
    id,
    shapeId: mapped.shapeId,
    kind: mapped.kind,
    label: normalizeLabel(label),
    x: Math.round(centerX - width / 2),
    y: Math.round(centerY - height / 2),
    width,
    height,
  };

  const fillPattern = parseLength(info.cells.get('fillpattern'));
  if (fillPattern === 0) {
    node.fillColor = 'none';
  } else {
    const fillRaw = info.cells.has('fillforegnd')
      ? info.cells.get('fillforegnd')
      : info.fillForeground;
    const fillColor = colorFromRaw(fillRaw, ctx.colorTable);
    if (fillColor) node.fillColor = fillColor;
  }

  const linePattern = parseLength(info.cells.get('linepattern'));
  if (linePattern === 0) {
    node.strokeColor = 'none';
  } else {
    const strokeColor = colorFromRaw(info.cells.get('linecolor'), ctx.colorTable);
    if (strokeColor) node.strokeColor = strokeColor;
  }

  ctx.nodes.push(node);
  if (info.id && !ctx.nodeIdByShapeId.has(info.id)) {
    ctx.nodeIdByShapeId.set(info.id, id);
  }
}

function processShape(shapeNode, offsetX, offsetY, depth, ctx) {
  if (depth > MAX_GROUP_DEPTH) {
    warn(ctx, `Skipped deeply nested group at depth ${depth}.`);
    return;
  }

  const info = readShapeInfo(shapeNode, ctx.masterMap);

  if (isConnectorInfo(info)) {
    ctx.connectors.push({ id: info.id, info, offsetX, offsetY });
    if (info.id) ctx.connectorIds.add(info.id);
    return;
  }

  if (info.nested.length > 0) {
    const recognized = kindFromNames(info.names);
    if (recognized) {
      addNode(
        ctx,
        info,
        recognized,
        offsetX,
        offsetY,
        info.text || collectChildLabels(info.nested)
      );
      return;
    }
    if (info.text) {
      // A labelled shape that wraps sub-shapes is a composite (subprocess).
      addNode(ctx, info, SUBPROCESS_KIND, offsetX, offsetY, info.text);
      return;
    }

    const geometry = geometryFromCells(info.cells);
    let nextX = offsetX;
    let nextY = offsetY;
    if (geometry) {
      nextX = offsetX + (geometry.pinX - geometry.locPinX);
      nextY = offsetY + (geometry.pinY - geometry.locPinY);
    } else {
      warn(ctx, `Skipped group offset for shape "${info.id || '?'}": missing geometry.`);
    }
    for (const child of info.nested) {
      processShape(child, nextX, nextY, depth + 1, ctx);
    }
    return;
  }

  const mapped = kindFromNames(info.names) || PROCESS_KIND;
  addNode(ctx, info, mapped, offsetX, offsetY, info.text);
}

function collectConnects(root) {
  const connects = [];
  for (const connectsNode of collectDescendants([root], 'connects')) {
    for (const connectNode of connectsNode.children) {
      if (connectNode.local === 'connect') connects.push(connectNode);
    }
  }
  return connects;
}

function resolveEndpointByProximity(cells, which, connector, ctx) {
  const xIn = parseLength(cells.get(`${which}x`));
  const yIn = parseLength(cells.get(`${which}y`));
  if (xIn === null || yIn === null) return null;
  const px = (connector.offsetX + xIn) * PX_PER_INCH;
  const py = (ctx.pageHeight - (connector.offsetY + yIn)) * PX_PER_INCH;
  let bestId = null;
  let bestDistanceSq = Infinity;
  for (const node of ctx.nodes) {
    const dx =
      px < node.x ? node.x - px : px > node.x + node.width ? px - (node.x + node.width) : 0;
    const dy =
      py < node.y ? node.y - py : py > node.y + node.height ? py - (node.y + node.height) : 0;
    const distanceSq = dx * dx + dy * dy;
    if (distanceSq < bestDistanceSq) {
      bestDistanceSq = distanceSq;
      bestId = node.id;
    }
  }
  if (bestId === null || bestDistanceSq > MAX_ENDPOINT_DISTANCE * MAX_ENDPOINT_DISTANCE) {
    return null;
  }
  return bestId;
}

function addEdge(ctx, options) {
  if (ctx.edges.length >= MAX_EDGES) {
    if (!ctx.edgeLimitHit) {
      ctx.edgeLimitHit = true;
      warn(ctx, `Connector limit (${MAX_EDGES}) reached; remaining connectors were skipped.`);
    }
    return null;
  }
  const id = uniqueId(options.baseId, ctx.usedEdgeIds);
  const edge = {
    id,
    fromNodeId: options.fromNodeId,
    toNodeId: options.toNodeId,
    kind: options.kind || 'solid',
    label: options.label || '',
  };
  if (options.strokeColor) edge.strokeColor = options.strokeColor;
  ctx.edges.push(edge);
  return edge;
}

function buildEdges(root, ctx) {
  const glue = new Map();
  const direct = [];

  for (const connectNode of collectConnects(root)) {
    const fromSheet = attr(connectNode, 'fromsheet').trim();
    const toSheet = attr(connectNode, 'tosheet').trim();
    if (!fromSheet || !toSheet) continue;

    if (ctx.connectorIds.has(fromSheet)) {
      let entry = glue.get(fromSheet);
      if (!entry) {
        entry = { source: '', target: '' };
        glue.set(fromSheet, entry);
      }
      const fromCell = attr(connectNode, 'fromcell').trim().toLowerCase();
      const fromPart = attr(connectNode, 'frompart').trim();
      const isBegin = fromCell.includes('begin') || fromPart === '9';
      const isEnd = fromCell.includes('end') || fromPart === '12';
      if (isEnd && !isBegin) {
        if (!entry.target) entry.target = toSheet;
      } else if (isBegin) {
        if (!entry.source) entry.source = toSheet;
      } else if (!entry.source) {
        entry.source = toSheet;
      } else if (!entry.target) {
        entry.target = toSheet;
      }
    } else if (ctx.nodeIdByShapeId.has(fromSheet) && ctx.nodeIdByShapeId.has(toSheet)) {
      direct.push({ from: fromSheet, to: toSheet });
    }
  }

  // Exporter-style <Connect> records glue node shapes directly.
  for (const link of direct) {
    const fromNodeId = ctx.nodeIdByShapeId.get(link.from);
    const toNodeId = ctx.nodeIdByShapeId.get(link.to);
    if (!fromNodeId || !toNodeId || fromNodeId === toNodeId) continue;
    addEdge(ctx, {
      baseId: `e_connect_${ctx.edgeSeq++}`,
      fromNodeId,
      toNodeId,
      kind: 'solid',
      label: '',
    });
  }

  for (const connector of ctx.connectors) {
    const info = connector.info;
    const glueEntry = (connector.id && glue.get(connector.id)) || { source: '', target: '' };
    let sourceNodeId = glueEntry.source ? ctx.nodeIdByShapeId.get(glueEntry.source) : null;
    let targetNodeId = glueEntry.target ? ctx.nodeIdByShapeId.get(glueEntry.target) : null;
    if (!sourceNodeId) {
      sourceNodeId = resolveEndpointByProximity(info.cells, 'begin', connector, ctx);
    }
    if (!targetNodeId) {
      targetNodeId = resolveEndpointByProximity(info.cells, 'end', connector, ctx);
    }
    if (!sourceNodeId || !targetNodeId || sourceNodeId === targetNodeId) {
      warn(ctx, `Skipped connector "${connector.id || '?'}": could not resolve endpoints.`);
      continue;
    }

    const linePattern = parseLength(info.cells.get('linepattern'));
    const lineWeight = parseLength(info.cells.get('lineweight'));
    let kind = 'solid';
    if (linePattern !== null && linePattern >= 2) kind = 'dotted';
    else if (lineWeight !== null && lineWeight >= 0.03) kind = 'thick';
    const strokeColor = colorFromRaw(info.cells.get('linecolor'), ctx.colorTable);
    const baseId = connector.id ? `e_${sanitizeShapeId(connector.id)}` : `e_auto_${ctx.edgeSeq++}`;

    addEdge(ctx, {
      baseId,
      fromNodeId: sourceNodeId,
      toNodeId: targetNodeId,
      kind,
      label: info.text,
      strokeColor: strokeColor || null,
    });
  }
}

// ---------------------------------------------------------------------------
// Archive reading
// ---------------------------------------------------------------------------

function fail(message, extra) {
  const result = {
    nodes: [],
    edges: [],
    errors: [message],
    warnings: [],
    pageIndex: null,
    pageCount: 0,
    pageName: '',
    pageNames: [],
  };
  if (extra && typeof extra === 'object') Object.assign(result, extra);
  if (Array.isArray(result.warnings)) result.warnings = result.warnings.slice();
  return result;
}

async function openVsdxEntries(input) {
  const bytes = toUint8Array(input);
  if (!bytes) return { error: NON_BINARY_ERROR };
  if (bytes.length === 0) return { error: EMPTY_INPUT_ERROR };
  if (!hasZipSignature(bytes)) return { error: NOT_ZIP_ERROR };

  let zip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    return { error: CORRUPT_ERROR };
  }

  const zipFiles = (zip && zip.files) || {};
  const rawNames = Object.keys(zipFiles);
  if (rawNames.length > MAX_ZIP_ENTRIES) return { error: TOO_MANY_ENTRIES_ERROR };

  const entries = new Map();
  for (const rawName of rawNames) {
    const entry = zipFiles[rawName];
    if (!entry || entry.dir) continue;
    const normalized = rawName.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    if (!entries.has(normalized)) entries.set(normalized, entry);
  }
  return { entries };
}

function listPageEntries(entries) {
  const found = [];
  for (const path of entries.keys()) {
    const match = /^visio\/pages\/page(\d+)\.xml$/.exec(path);
    if (match) found.push({ path, number: Number(match[1]) });
  }
  found.sort((a, b) => a.number - b.number || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return found;
}

function normalizeRelTarget(target) {
  const text = String(target || '')
    .trim()
    .replace(/\\/g, '/');
  if (!text) return '';
  if (text.startsWith('/')) return text.replace(/^\/+/, '').toLowerCase();
  const parts = `visio/pages/${text}`.split('/');
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length) out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join('/').toLowerCase();
}

function parsePageRels(xml) {
  const map = new Map();
  const tree = xml ? parseXmlTree(xml) : null;
  if (!tree) return map;
  for (const rel of collectDescendants(tree, 'relationship')) {
    const id = attr(rel, 'id').trim();
    const target = attr(rel, 'target').trim();
    if (id && target) map.set(id, target);
  }
  return map;
}

function pageRelId(pageNode) {
  for (const child of pageNode.children) {
    if (child.local !== 'rel') continue;
    for (const key of Object.keys(child.attrs || {})) {
      if (key === 'id' || key.endsWith(':id')) {
        const value = attr(child, key).trim();
        if (value) return value;
      }
    }
  }
  return '';
}

function pageFileName(path) {
  const prefix = 'visio/pages/';
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/**
 * Resolve the ordered page list from pages.xml + its relationships, falling
 * back to the numerically sorted visio/pages/pageN.xml entries.
 *
 * @returns {Promise<{pages: Array, pagesTree: Array|null}>}
 */
async function resolvePages(entries, warnings) {
  const pagesXml = await readOptionalXml(entries, 'visio/pages/pages.xml', warnings);
  const pagesTree = pagesXml ? parseXmlTree(pagesXml) : null;
  const relsXml = await readOptionalXml(entries, 'visio/pages/_rels/pages.xml.rels', warnings);
  const rels = parsePageRels(relsXml);
  const pageEntries = listPageEntries(entries);
  const usedPaths = new Set();
  const pages = [];
  const pageNodes = pagesTree ? collectDescendants(pagesTree, 'page') : [];

  for (let position = 0; position < pageNodes.length; position += 1) {
    const node = pageNodes[position];
    const nameU = normalizeLabel(attr(node, 'nameu'));
    const displayName = normalizeLabel(attr(node, 'name')) || nameU;
    const relId = pageRelId(node);
    let path = relId && rels.has(relId) ? normalizeRelTarget(rels.get(relId)) : '';
    if (!path || !entries.has(path) || usedPaths.has(path)) {
      path = '';
      const sequential = `visio/pages/page${position + 1}.xml`;
      if (entries.has(sequential) && !usedPaths.has(sequential)) {
        path = sequential;
      } else {
        const next = pageEntries.find((entry) => !usedPaths.has(entry.path));
        if (next) path = next.path;
      }
    }
    if (!path) {
      warnings.push(
        `Skipped Visio page "${displayName || `Page ${pages.length + 1}`}": page XML not found.`
      );
      continue;
    }
    usedPaths.add(path);
    pages.push({
      index: pages.length,
      name: displayName || `Page ${pages.length + 1}`,
      nameU,
      fileName: pageFileName(path),
      path,
      pageNode: node,
    });
  }

  if (pages.length === 0) {
    for (const entry of pageEntries) {
      pages.push({
        index: pages.length,
        name: `Page ${entry.number}`,
        nameU: '',
        fileName: pageFileName(entry.path),
        path: entry.path,
        pageNode: null,
      });
    }
  }

  return { pages, pagesTree };
}

function pageOutOfRangeError(index, count) {
  return `Page index ${index} is out of range (the VSDX archive has ${count} ${
    count === 1 ? 'page' : 'pages'
  }).`;
}

function selectPage(pages, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (opts.pageIndex !== undefined && opts.pageIndex !== null) {
    if (
      typeof opts.pageIndex !== 'number' ||
      !Number.isInteger(opts.pageIndex) ||
      opts.pageIndex < 0
    ) {
      return { error: INVALID_PAGE_INDEX_ERROR };
    }
    if (opts.pageIndex >= pages.length) {
      return { error: pageOutOfRangeError(opts.pageIndex, pages.length) };
    }
    return { page: pages[opts.pageIndex] };
  }
  if (opts.pageName !== undefined && opts.pageName !== null) {
    const wanted = String(opts.pageName).trim();
    if (wanted) {
      const exact = pages.find(
        (page) => page.name === wanted || (page.nameU && page.nameU === wanted)
      );
      if (exact) return { page: exact };
      const lower = wanted.toLowerCase();
      const loose = pages.find(
        (page) =>
          page.name.toLowerCase() === lower || (page.nameU && page.nameU.toLowerCase() === lower)
      );
      if (loose) return { page: loose };
      return { error: `No Visio page named "${wanted}" found in the VSDX archive.` };
    }
  }
  return { page: pages[0] };
}

async function readXmlEntry(entries, path) {
  const entry = entries.get(path);
  if (!entry) return { found: false, text: null, tooLarge: false };
  // Refuse oversized entries from the central-directory metadata before
  // decompressing (UTF-8 can take up to ~4 bytes per UTF-16 code unit).
  const declaredBytes = entry._data ? entry._data.uncompressedSize : undefined;
  if (
    typeof declaredBytes === 'number' &&
    Number.isFinite(declaredBytes) &&
    declaredBytes > MAX_XML_CHARS * 4
  ) {
    return { found: true, text: null, tooLarge: true };
  }
  const text = await entry.async('string');
  if (typeof text !== 'string') return { found: true, text: '', tooLarge: false };
  if (text.length > MAX_XML_CHARS) return { found: true, text: null, tooLarge: true };
  return { found: true, text, tooLarge: false };
}

async function readOptionalXml(entries, path, warnings) {
  try {
    const read = await readXmlEntry(entries, path);
    if (read.tooLarge) {
      warnings.push(`Skipped ${path}: exceeds the supported XML size limit.`);
      return null;
    }
    return read.text;
  } catch {
    warnings.push(`Skipped ${path}: could not be read.`);
    return null;
  }
}

/**
 * Enumerate the pages of a Visio .vsdx archive without importing shapes.
 *
 * @param {Uint8Array|ArrayBuffer|Buffer} input - .vsdx zip bytes
 * @returns {Promise<{pages: Array<{index: number, name: string, fileName: string}>, errors: string[], warnings: string[]}>}
 */
async function listVsdxPages(input) {
  try {
    const opened = await openVsdxEntries(input);
    if (opened.error) return { pages: [], errors: [opened.error], warnings: [] };
    const warnings = [];
    const { pages } = await resolvePages(opened.entries, warnings);
    if (pages.length === 0) return { pages: [], errors: [NO_PAGE_ERROR], warnings };
    return {
      pages: pages.map((page) => ({
        index: page.index,
        name: page.name,
        fileName: page.fileName,
      })),
      errors: [],
      warnings,
    };
  } catch {
    return { pages: [], errors: [CORRUPT_ERROR], warnings: [] };
  }
}

/**
 * Parse a page of a Visio .vsdx archive into the flow model.
 *
 * @param {Uint8Array|ArrayBuffer|Buffer} input - .vsdx zip bytes
 * @param {{pageIndex?: number, pageName?: string}} [options] - page selection;
 *   defaults to page index 0.
 * @returns {Promise<{nodes: Array, edges: Array, errors: string[], warnings: string[], pageIndex: number|null, pageCount: number, pageName: string, pageNames: string[]}>}
 */
async function fromVsdx(input, options) {
  try {
    const opened = await openVsdxEntries(input);
    if (opened.error) return fail(opened.error);
    const entries = opened.entries;

    const warnings = [];
    const { pages, pagesTree } = await resolvePages(entries, warnings);
    if (pages.length === 0) return fail(NO_PAGE_ERROR, { warnings });

    const pageNames = pages.map((page) => page.name);
    const selectionMeta = {
      pageIndex: null,
      pageCount: pages.length,
      pageName: '',
      pageNames,
      warnings,
    };
    const selection = selectPage(pages, options);
    if (selection.error) return fail(selection.error, selectionMeta);

    const page = selection.page;
    const pageMeta = {
      pageIndex: page.index,
      pageCount: pages.length,
      pageName: page.name,
      pageNames,
    };

    let pageRead;
    try {
      pageRead = await readXmlEntry(entries, page.path);
    } catch {
      return fail(CORRUPT_ERROR, { ...pageMeta, warnings });
    }
    if (pageRead.tooLarge) return fail(PAGE_TOO_LARGE_ERROR, { ...pageMeta, warnings });
    if (!pageRead.text) return fail(MALFORMED_PAGE_ERROR, { ...pageMeta, warnings });

    const pageTree = parseXmlTree(pageRead.text);
    const pageRoot = pageTree && pageTree[0];
    if (!pageRoot || (pageRoot.local !== 'pagecontents' && pageRoot.local !== 'shapes')) {
      return fail(MALFORMED_PAGE_ERROR, { ...pageMeta, warnings });
    }

    const documentXml = await readOptionalXml(entries, 'visio/document.xml', warnings);
    const mastersXml = await readOptionalXml(entries, 'visio/masters/masters.xml', warnings);

    const documentTree = documentXml ? parseXmlTree(documentXml) : null;

    let pageHeight = extractPageHeight(pageTree);
    if (pageHeight === null && page.pageNode) pageHeight = extractPageHeight([page.pageNode]);
    if (pageHeight === null && pagesTree) pageHeight = extractPageHeight(pagesTree);
    if (pageHeight === null && documentTree) pageHeight = extractPageHeight(documentTree);
    if (pageHeight === null) pageHeight = DEFAULT_PAGE_HEIGHT_IN;

    const ctx = {
      masterMap: parseMasters(mastersXml),
      colorTable: buildColorTable(documentXml),
      pageHeight,
      nodes: [],
      edges: [],
      warnings,
      usedNodeIds: new Set(),
      usedEdgeIds: new Set(),
      nodeIdByShapeId: new Map(),
      connectors: [],
      connectorIds: new Set(),
      nodeSeq: 1,
      edgeSeq: 1,
      nodeLimitHit: false,
      edgeLimitHit: false,
    };

    const containers =
      pageRoot.local === 'shapes'
        ? [pageRoot]
        : pageRoot.children.filter((child) => child.local === 'shapes');
    for (const container of containers) {
      for (const child of container.children) {
        if (child.local !== 'shape') continue;
        processShape(child, 0, 0, 0, ctx);
      }
    }

    buildEdges(pageRoot, ctx);

    if (ctx.nodes.length === 0) {
      return {
        nodes: [],
        edges: [],
        errors: [NO_SHAPES_ERROR],
        warnings: ctx.warnings,
        ...pageMeta,
      };
    }
    return {
      nodes: ctx.nodes,
      edges: ctx.edges,
      errors: [],
      warnings: ctx.warnings,
      ...pageMeta,
    };
  } catch {
    return fail(CORRUPT_ERROR);
  }
}

module.exports = { fromVsdx, listVsdxPages, isVsdxBytes, isVsdxFilename };

/**
 * Pure parser: Draw.io (diagrams.net) XML → flow model.
 *
 * Converts the `mxGraphModel` / `mxCell` XML written by Draw.io into the
 * same `{ nodes, edges }` flow model consumed by `loadFlowModel()` in
 * `src/flowchart-editor/model.js`:
 *
 *   node: { id, kind, label, x, y, width, height, fillColor?, strokeColor?, fontColor?, fontSize? }
 *   edge: { id, fromNodeId, toNodeId, kind, label, strokeColor? }
 *
 * Node kinds: process / decision / terminator / subroutine / document.
 * Edge kinds: solid / dotted / thick.
 *
 * Limitations (by design):
 *   - Plain XML only. Draw.io files saved with "Compressed" enabled store
 *     the `mxGraphModel` as base64/deflate inside `<diagram>`; those are
 *     reported in `errors` and not decoded (no zlib/DOM dependency).
 *   - Pure Node/CommonJS: no DOMParser, no DOM. A small tolerant XML
 *     tokenizer handles comments, CDATA, processing instructions,
 *     self-closing/paired tags, arbitrary attribute order and nesting.
 *   - Group/layer cells (ids `0`/`1`, style `group`) and edge-label child
 *     cells (vertex cell whose parent is an edge) are not imported.
 *   - Dangling edge endpoints become placeholder `process` nodes at
 *     deterministic grid positions, matching the Mermaid parser.
 *   - Named CSS colours other than `none` are ignored (hex only).
 *
 * Never throws: malformed input yields `{ nodes: [], edges: [], errors }`.
 *
 * @module flowchart-drawio-import
 */

const COMPRESSED_ERROR =
  'Compressed Draw.io diagrams are not supported — save with Compression disabled.';
const EMPTY_ERROR = 'Empty Draw.io XML: no mxCell elements found.';
const NON_STRING_ERROR = 'Draw.io input must be a string.';
const NO_CELLS_ERROR = 'No mxCell elements found in Draw.io XML.';
const MALFORMED_ERROR = 'Invalid or malformed Draw.io XML: no mxCell elements could be parsed.';

const DEFAULT_NODE_WIDTH = 120;
const DEFAULT_NODE_HEIGHT = 60;

const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

const XML_ENTITIES = Object.assign(Object.create(null), {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
});

const HTML_ENTITIES = Object.assign(Object.create(null), {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
});

// Normalised Draw.io shape/token → flow-model node kind. Keys are lowercased
// with spaces/underscores/hyphens stripped. Anything else falls back to
// `process` (e.g. rectangles, rounded rectangles, clouds, text).
const SHAPE_KIND = Object.assign(Object.create(null), {
  ellipse: 'terminator',
  doubleellipse: 'terminator',
  doublecircle: 'terminator',
  terminator: 'terminator',
  rhombus: 'decision',
  diamond: 'decision',
  decision: 'decision',
  document: 'document',
  multidocument: 'document',
  process: 'subroutine',
  subroutine: 'subroutine',
  predefinedprocess: 'subroutine',
});

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizeShapeKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

function isFlagTrue(value) {
  if (value === true) return true;
  if (value === false || value === null || value === undefined) return false;
  const text = String(value).trim().toLowerCase();
  return text === '1' || text === 'true';
}

function parseFiniteNumber(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function parsePositiveNumber(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim().replace(/px$/i, '').trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function normalizeColor(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;
  if (text.toLowerCase() === 'none') return 'none';
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(text);
  if (!match) return null;
  const hex = match[1].toLowerCase();
  if (hex.length === 3) {
    return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  return `#${hex}`;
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

function decodeEntities(text, table) {
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body[0] === '#') {
      const decoded = decodeNumericEntity(body);
      return decoded === null ? match : decoded;
    }
    const lower = body.toLowerCase();
    return hasOwn(table, lower) ? table[lower] : match;
  });
}

function decodeXmlEntities(text) {
  return decodeEntities(text, XML_ENTITIES);
}

function decodeHtmlEntities(text) {
  return decodeEntities(text, HTML_ENTITIES);
}

/**
 * Guard cell ids against prototype-pollution keys and separators that would
 * break the `n_` / `e_` id scheme. Returns '' when no usable id remains.
 */
function sanitizeCellId(raw) {
  if (typeof raw !== 'string') return '';
  let id = raw.trim();
  if (!id) return '';
  id = id.replace(/[^A-Za-z0-9_.-]/g, '_');
  id = id.replace(/__proto__/gi, 'proto');
  if (UNSAFE_KEYS.has(id)) id = `cell_${id}`;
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

function nextLayoutPos(n) {
  return { x: 40 + (n % 5) * 160, y: 40 + Math.floor(n / 5) * 100 };
}

/**
 * Tokenize XML into open/close tokens. Tolerant: skips comments, CDATA,
 * processing instructions and declarations; ignores unterminated tags at
 * end of input rather than throwing.
 */
function tokenizeXml(source) {
  const tokens = [];
  const len = source.length;
  let pos = 0;

  while (pos < len) {
    const lt = source.indexOf('<', pos);
    if (lt === -1) break;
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
      if (name) tokens.push({ type: 'close', name });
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
      if (!UNSAFE_KEYS.has(key)) {
        attrs[key] = decodeXmlEntities(rawValue);
      }
    }

    if (!closed) break;
    tokens.push({ type: 'open', name, attrs, selfClosing });
    pos = p;
  }

  return tokens;
}

/**
 * Build a lightweight element tree from flat tokens. Mismatched close tags
 * unwind to the nearest matching open element; stray closes are ignored.
 */
function buildXmlTree(tokens) {
  const roots = [];
  const stack = [];

  for (const token of tokens) {
    if (token.type === 'open') {
      const node = { name: token.name, attrs: token.attrs, children: [] };
      if (stack.length) stack[stack.length - 1].children.push(node);
      else roots.push(node);
      if (!token.selfClosing) stack.push(node);
    } else if (token.type === 'close') {
      const target = token.name.toLowerCase();
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].name.toLowerCase() === target) {
          stack.length = i;
          break;
        }
      }
    }
  }

  return roots;
}

function collectCells(roots) {
  const cells = [];
  const stack = roots.slice().reverse();
  while (stack.length) {
    const node = stack.pop();
    if (node.name.toLowerCase() === 'mxcell') cells.push(node);
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      stack.push(node.children[i]);
    }
  }
  return cells;
}

/**
 * Parse a Draw.io style string (`rounded=0;whiteSpace=wrap;html=1;rhombus;`)
 * into a null-prototype props map and a set of bare-token flags.
 */
function parseStyleString(raw) {
  const props = Object.create(null);
  const tokens = new Set();
  const text = typeof raw === 'string' ? raw : '';

  for (const rawPart of text.split(';')) {
    const part = rawPart.trim();
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq === -1) {
      tokens.add(part.toLowerCase());
      continue;
    }
    const key = part.slice(0, eq).trim().toLowerCase();
    const value = part.slice(eq + 1).trim();
    if (!key || UNSAFE_KEYS.has(key)) continue;
    props[key] = value;
  }

  return { props, tokens };
}

function kindFromStyle(style) {
  const { props, tokens } = style;
  if (typeof props.shape === 'string') {
    const mapped = SHAPE_KIND[normalizeShapeKey(props.shape)];
    if (mapped) return mapped;
  }
  for (const token of tokens) {
    const mapped = SHAPE_KIND[normalizeShapeKey(token)];
    if (mapped) return mapped;
  }
  // Draw.io's `process`/predefined-process shapes behave like subroutines.
  // Bare `rhombus`, `ellipse` and `document` tokens were handled above;
  // everything else (rectangle, rounded=1, cloud, text, ...) is a process.
  return 'process';
}

function isGroupStyle(style) {
  if (style.tokens.has('group')) return true;
  return typeof style.props.shape === 'string' && normalizeShapeKey(style.props.shape) === 'group';
}

function nodeStyleFromStyle(style) {
  const { props } = style;
  const out = {};
  if (hasOwn(props, 'fillcolor')) {
    const color = normalizeColor(props.fillcolor);
    if (color) out.fillColor = color;
  }
  if (hasOwn(props, 'strokecolor')) {
    const color = normalizeColor(props.strokecolor);
    if (color) out.strokeColor = color;
  }
  if (hasOwn(props, 'fontcolor')) {
    const color = normalizeColor(props.fontcolor);
    if (color) out.fontColor = color;
  }
  if (hasOwn(props, 'fontsize')) {
    const size = parsePositiveNumber(props.fontsize);
    if (size !== null) out.fontSize = size;
  }
  return out;
}

function edgeStyleFromStyle(style) {
  const { props } = style;
  const result = { kind: 'solid' };
  const dashed = hasOwn(props, 'dashed') && isFlagTrue(props.dashed);
  const strokeWidth = hasOwn(props, 'strokewidth') ? parsePositiveNumber(props.strokewidth) : null;

  if (dashed) result.kind = 'dotted';
  else if (strokeWidth !== null && strokeWidth >= 2.5) result.kind = 'thick';

  if (hasOwn(props, 'strokecolor')) {
    const color = normalizeColor(props.strokecolor);
    if (color) result.strokeColor = color;
  }

  return result;
}

/**
 * Convert a Draw.io HTML label (`<b>Hi</b><br><i>there</i>`, `&nbsp;`) to
 * plain text. Newlines are preserved.
 */
function htmlToPlainText(raw) {
  let text = String(raw === null || raw === undefined ? '' : raw);
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(?:div|p|li|tr)\s*>/gi, '\n');
  text = text.replace(/<[^>]*>/g, '');
  text = decodeHtmlEntities(text);
  return text.replace(/\u00a0/g, ' ');
}

function decodeLabel(value, style) {
  const raw = value === null || value === undefined ? '' : String(value);
  const isHtml = style && style.props && isFlagTrue(style.props.html);
  const text = isHtml ? htmlToPlainText(raw) : raw;
  return text.replace(/\r\n?/g, '\n').trim();
}

function readGeometry(geometryNode) {
  const attrs = geometryNode && geometryNode.attrs ? geometryNode.attrs : null;
  if (!attrs) return null;
  return {
    x: parseFiniteNumber(attrs.x),
    y: parseFiniteNumber(attrs.y),
    width: parsePositiveNumber(attrs.width),
    height: parsePositiveNumber(attrs.height),
  };
}

function findChild(node, name) {
  const target = name.toLowerCase();
  for (const child of node.children || []) {
    if (child.name.toLowerCase() === target) return child;
  }
  return null;
}

/**
 * Detect Draw.io's compressed `<diagram>` payload (base64/deflate text with
 * no inline `<mxGraphModel>` / `<mxCell>`).
 */
function looksCompressed(text) {
  if (/<mxGraphModel\b/i.test(text) || /<mxCell\b/i.test(text)) return false;
  const diagram = /<diagram\b[^>]*>([\s\S]*?)<\/diagram>/i.exec(text);
  if (diagram) return diagram[1].trim().length > 0;
  return /<diagram\b[^>]*>\s*[A-Za-z0-9+/=]{16,}/i.test(text);
}

function emptyResult(errors) {
  return { nodes: [], edges: [], errors };
}

/**
 * Quick check for a Draw.io document. Rejects non-strings, empty input and
 * anything that doesn't mention `<mxfile>`, `<mxGraphModel>` or `<mxCell>`.
 *
 * @param {string} text
 * @returns {boolean}
 */
function isDrawioXml(text) {
  if (typeof text !== 'string') return false;
  if (!text.trim()) return false;
  return /<\s*(?:mxfile|mxGraphModel|mxCell)(?=[\s/>])/i.test(text);
}

/**
 * Parse plain Draw.io XML into the flow model.
 *
 * @param {string} xml
 * @returns {{nodes: Array, edges: Array, errors: string[]}}
 */
function fromDrawio(xml) {
  try {
    if (typeof xml !== 'string') return emptyResult([NON_STRING_ERROR]);

    const text = xml.trim();
    if (!text) return emptyResult([EMPTY_ERROR]);

    if (looksCompressed(text)) return emptyResult([COMPRESSED_ERROR]);

    if (!/<\s*mxCell(?=[\s/>])/i.test(text)) {
      return emptyResult([NO_CELLS_ERROR]);
    }

    const tokens = tokenizeXml(text);
    const roots = buildXmlTree(tokens);
    const cellNodes = collectCells(roots);
    if (!cellNodes.length) return emptyResult([MALFORMED_ERROR]);

    const records = cellNodes.map((cellNode) => {
      const attrs = cellNode.attrs || Object.create(null);
      const rawId = typeof attrs.id === 'string' ? attrs.id : '';
      const geometryNode = findChild(cellNode, 'mxGeometry');
      const style = parseStyleString(attrs.style);
      const isEdge = isFlagTrue(attrs.edge);
      return {
        attrs,
        safeId: sanitizeCellId(rawId),
        isEdge,
        isVertex: isFlagTrue(attrs.vertex) || (!isEdge && Boolean(geometryNode)),
        parent: sanitizeCellId(typeof attrs.parent === 'string' ? attrs.parent : ''),
        style,
        geometryNode,
      };
    });

    const edgeCellIds = new Set();
    for (const record of records) {
      if (record.isEdge && record.safeId) edgeCellIds.add(record.safeId);
    }

    const nodes = [];
    const edges = [];
    const nodeIdByCellId = new Map();
    const usedNodeIds = new Set();
    const usedEdgeIds = new Set();
    let autoNodeSeq = 1;
    let autoEdgeSeq = 1;

    function addPlaceholder(cellId) {
      const base = cellId ? `n_${cellId}` : `n_auto_${autoNodeSeq++}`;
      const id = uniqueId(base, usedNodeIds);
      const pos = nextLayoutPos(nodes.length);
      const node = {
        id,
        kind: 'process',
        label: '',
        x: pos.x,
        y: pos.y,
        width: DEFAULT_NODE_WIDTH,
        height: DEFAULT_NODE_HEIGHT,
      };
      nodes.push(node);
      if (cellId && !nodeIdByCellId.has(cellId)) nodeIdByCellId.set(cellId, id);
      return node;
    }

    function resolveNodeId(cellId) {
      const existing = nodeIdByCellId.get(cellId);
      if (existing) return existing;
      return addPlaceholder(cellId).id;
    }

    // Pass 1: vertices in document order.
    for (const record of records) {
      if (record.isEdge) continue;
      if (record.safeId === '0' || record.safeId === '1') continue;
      if (!record.isVertex) continue;
      // Edge labels are vertex children of an edge cell — skip them.
      if (record.parent && edgeCellIds.has(record.parent)) continue;
      if (isGroupStyle(record.style)) continue;

      const base = record.safeId ? `n_${record.safeId}` : `n_auto_${autoNodeSeq++}`;
      const id = uniqueId(base, usedNodeIds);

      let x;
      let y;
      let width;
      let height;
      const geometry = readGeometry(record.geometryNode);
      if (geometry) {
        x = geometry.x === null ? 0 : geometry.x;
        y = geometry.y === null ? 0 : geometry.y;
        width = geometry.width === null ? DEFAULT_NODE_WIDTH : geometry.width;
        height = geometry.height === null ? DEFAULT_NODE_HEIGHT : geometry.height;
      } else {
        const pos = nextLayoutPos(nodes.length);
        x = pos.x;
        y = pos.y;
        width = DEFAULT_NODE_WIDTH;
        height = DEFAULT_NODE_HEIGHT;
      }

      const node = {
        id,
        kind: kindFromStyle(record.style),
        label: decodeLabel(record.attrs.value, record.style),
        x,
        y,
        width,
        height,
        ...nodeStyleFromStyle(record.style),
      };
      nodes.push(node);
      if (record.safeId && !nodeIdByCellId.has(record.safeId)) {
        nodeIdByCellId.set(record.safeId, id);
      }
    }

    // Pass 2: edges in document order (placeholders created on demand).
    for (const record of records) {
      if (!record.isEdge) continue;
      if (record.safeId === '0' || record.safeId === '1') continue;

      const sourceId = sanitizeCellId(
        typeof record.attrs.source === 'string' ? record.attrs.source : ''
      );
      const targetId = sanitizeCellId(
        typeof record.attrs.target === 'string' ? record.attrs.target : ''
      );
      if (!sourceId || !targetId) continue;
      // An edge referencing a layer or another edge is not importable.
      if (
        sourceId === '0' ||
        sourceId === '1' ||
        targetId === '0' ||
        targetId === '1' ||
        edgeCellIds.has(sourceId) ||
        edgeCellIds.has(targetId)
      ) {
        continue;
      }

      const fromNodeId = resolveNodeId(sourceId);
      const toNodeId = resolveNodeId(targetId);
      const base = record.safeId ? `e_${record.safeId}` : `e_auto_${autoEdgeSeq++}`;
      const id = uniqueId(base, usedEdgeIds);
      const styleInfo = edgeStyleFromStyle(record.style);
      const edge = {
        id,
        fromNodeId,
        toNodeId,
        kind: styleInfo.kind,
        label: decodeLabel(record.attrs.value, record.style),
      };
      if (styleInfo.strokeColor) edge.strokeColor = styleInfo.strokeColor;
      edges.push(edge);
    }

    return { nodes, edges, errors: [] };
  } catch {
    return emptyResult([MALFORMED_ERROR]);
  }
}

module.exports = { fromDrawio, isDrawioXml };

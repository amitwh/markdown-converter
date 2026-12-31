/**
 * Pure parser: Mermaid `flowchart TD` source → graph.
 *
 * Inverse of flowchart-mermaid.js's toMermaid(). Recognises the 5
 * node shapes (process / decision / subroutine / terminator / document)
 * and the 3 edge kinds (solid / dotted / thick).
 *
 * Pure module — no DOM, no globals. Defensive: unrecognised lines are
 * skipped, not thrown on, so partial / hand-edited source still loads
 * whatever it can.
 *
 * Inverse of flowchart-mermaid.js toMermaid():
 *   id assignment: A..Z, AA..ZZ, ...
 *   escape:        #quot; → ", #124; → |, #91; → [, #93; → ], \\n → \n
 *
 * Visual fidelity:
 *   style <id> fill:#x,stroke:#x,color:#x,stroke-width:n,font-size:n
 *   classDef <name> <props>;  /  class <id1>,<id2> <name>
 *   linkStyle <index> stroke:#x
 *   %% ci:meta id=A,width=120,height=60
 * Style props are applied to the flow-model fields (`fillColor`,
 * `strokeColor`, `fontColor`, `strokeWidth`, `fontSize`, `width`, `height`).
 * Subgraph blocks are ignored without breaking node/edge parsing.
 *
 * @module flowchart-mermaid-parse
 */

// Order matters: longest prefix first so `[[label]]` doesn't get
// matched as `process` `[label]` first.
const SHAPE_FROM_SYNTAX = [
  { prefix: '[[', suffix: ']]', kind: 'subroutine' }, // [[label]]
  { prefix: '([', suffix: '])', kind: 'terminator' }, // ([label])
  { prefix: '[/', suffix: '/]', kind: 'document' }, // [/label/]
  { prefix: '{', suffix: '}', kind: 'decision' }, // {label}
  { prefix: '[', suffix: ']', kind: 'process' }, // [label]
];

const EDGE_FROM_ARROW = {
  '-->': 'solid',
  '-.->': 'dotted',
  '==>': 'thick',
};

const NODE_STYLE_FIELDS = [
  'fillColor',
  'strokeColor',
  'fontColor',
  'strokeWidth',
  'fontSize',
  'width',
  'height',
];

function unescapeLabel(label) {
  return String(label || '')
    .replace(/\\n/g, '\n')
    .replace(/#quot;/g, '"')
    .replace(/#124;/g, '|')
    .replace(/#91;/g, '[')
    .replace(/#93;/g, ']');
}

function normalizeHexColor(value) {
  if (typeof value !== 'string') return null;
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value.trim());
  if (!match) return null;
  const hex = match[1].toLowerCase();
  if (hex.length === 3) {
    return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  return `#${hex}`;
}

function parseDimension(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim().replace(/px$/i, '').trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Parse comma-separated Mermaid style props (`fill:#f00,stroke-width:2px`)
 * into flow-model field names. Invalid values are skipped. Keys are
 * whitelisted, so prototype keys (`__proto__`, etc.) are ignored.
 */
function parseStyleProps(raw) {
  const props = Object.create(null);
  const text = String(raw || '').replace(/;\s*$/, '');
  for (const piece of text.split(',')) {
    const colon = piece.indexOf(':');
    if (colon === -1) continue;
    const key = piece.slice(0, colon).trim().toLowerCase();
    const value = piece.slice(colon + 1).trim();
    if (!key || !value) continue;
    switch (key) {
      case 'fill':
      case 'background':
      case 'background-color': {
        const color = normalizeHexColor(value);
        if (color) props.fillColor = color;
        break;
      }
      case 'stroke':
      case 'border':
      case 'border-color': {
        const color = normalizeHexColor(value);
        if (color) props.strokeColor = color;
        break;
      }
      case 'color':
      case 'font-color': {
        const color = normalizeHexColor(value);
        if (color) props.fontColor = color;
        break;
      }
      case 'stroke-width': {
        const n = parseDimension(value);
        if (n !== null) props.strokeWidth = n;
        break;
      }
      case 'font-size': {
        const n = parseDimension(value);
        if (n !== null) props.fontSize = n;
        break;
      }
      case 'width': {
        const n = parseDimension(value);
        if (n !== null) props.width = n;
        break;
      }
      case 'height': {
        const n = parseDimension(value);
        if (n !== null) props.height = n;
        break;
      }
      default:
        // Unknown style prop — ignore.
        break;
    }
  }
  return props;
}

function applyNodeStyles(node, props) {
  if (!node || !props) return;
  for (const field of NODE_STYLE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(props, field)) {
      node[field] = props[field];
    }
  }
}

function applyEdgeStyles(edge, props) {
  if (!edge || !props) return;
  if (Object.prototype.hasOwnProperty.call(props, 'strokeColor')) {
    edge.strokeColor = props.strokeColor;
  }
  if (Object.prototype.hasOwnProperty.call(props, 'strokeWidth')) {
    edge.strokeWidth = props.strokeWidth;
  }
}

/**
 * Recognise a node declaration like `A[Step 1]`, `B{Valid?}`,
 * `C([Start])`, etc. The id is the leading run of identifier chars.
 *
 * Returns the matched id + label + kind, or null on no match.
 */
function parseNodeDeclaration(line) {
  const idBody = splitId(line);
  if (!idBody) return null;
  const brackets = idBody.body;
  for (const shape of SHAPE_FROM_SYNTAX) {
    if (brackets.startsWith(shape.prefix) && brackets.endsWith(shape.suffix)) {
      const label = brackets.slice(shape.prefix.length, brackets.length - shape.suffix.length);
      return { id: idBody.id, label: unescapeLabel(label), kind: shape.kind };
    }
  }
  return null;
}

/**
 * Split a line into id, body. The id is the leading run of [A-Za-z0-9_].
 * Everything after is the body.
 */
function splitId(line) {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*(.*)$/.exec(line);
  if (!m) return null;
  return { id: m[1], body: m[2] };
}

/**
 * Parse a single Mermaid edge with optional label `|label|`.
 * Handles `-->`, `-.->`, `==>`.
 * Returns { fromId, toId, kind, label } or null.
 */
function parseEdgeLine(body) {
  // Find an edge arrow. The label, when present, is `|label|` between
  // the source id and the arrow OR between the arrow and the target id.
  // We accept both orderings for robustness.
  const labelRe = /\|([^|]*)\|/;

  // Find arrow first
  let arrow = null;
  let arrowIdx = -1;
  for (const candidate of Object.keys(EDGE_FROM_ARROW)) {
    const idx = body.indexOf(candidate);
    if (idx !== -1 && (arrowIdx === -1 || idx < arrowIdx)) {
      arrow = candidate;
      arrowIdx = idx;
    }
  }
  if (!arrow) return null;

  const before = body.slice(0, arrowIdx).trim();
  const after = body.slice(arrowIdx + arrow.length).trim();

  // Source id: strip the source id + optional label
  const beforeLabel = labelRe.exec(before);
  const beforeLabelStr = beforeLabel ? beforeLabel[0] : null;
  const sourceStr = beforeLabelStr ? before.replace(beforeLabelStr, '').trim() : before;

  const afterLabel = labelRe.exec(after);
  const afterLabelStr = afterLabel ? afterLabel[0] : null;
  const targetStr = afterLabelStr ? after.replace(afterLabelStr, '').trim() : after;

  if (!sourceStr || !targetStr) return null;

  // Find the label (prefer the one nearer to the arrow)
  let label = null;
  if (afterLabelStr) {
    label = unescapeLabel(afterLabel[1]);
  } else if (beforeLabelStr) {
    label = unescapeLabel(beforeLabel[1]);
  }

  return {
    fromNodeId: sourceStr,
    toNodeId: targetStr,
    kind: EDGE_FROM_ARROW[arrow],
    label: label || '',
  };
}

function parseStyleLine(line) {
  const m = /^style\s+(\S+)\s+(.+)$/i.exec(line);
  if (!m) return null;
  return { id: m[1], props: parseStyleProps(m[2]) };
}

function parseClassDefLine(line) {
  const m = /^classDef\s+(\S+)\s+(.+)$/i.exec(line);
  if (!m) return null;
  const className = m[1].replace(/^;+|;+$/g, '');
  if (!className) return null;
  return { className, props: parseStyleProps(m[2]) };
}

function parseClassLine(line) {
  const trimmed = line.replace(/;\s*$/, '');
  const m = /^class\s+(.+?)\s+([^\s]+)$/i.exec(trimmed);
  if (!m) return null;
  // `classDef` never matches because it has no whitespace after `class`.
  const ids = m[1]
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  if (!ids.length) return null;
  return { ids, className: m[2] };
}

function parseLinkStyleLine(line) {
  const m = /^linkStyle\s+(.+)$/i.exec(line);
  if (!m) return null;
  const rest = m[1].trim().replace(/;\s*$/, '');
  const whitespace = /\s+/.exec(rest);
  if (!whitespace) return null;
  const indexText = rest.slice(0, whitespace.index);
  const propsText = rest.slice(whitespace.index).trim();
  if (!propsText || /^default$/i.test(indexText)) return null;
  const indices = indexText.split(',').map((part) => Number(part.trim()));
  if (!indices.length || indices.some((n) => !Number.isInteger(n) || n < 0)) return null;
  return { indices, props: parseStyleProps(propsText) };
}

function parseMetaComment(line) {
  const m = /^%%\s*ci:meta\b(.*)$/i.exec(line);
  if (!m) return null;
  const tokens = m[1]
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  let id = null;
  let width = null;
  let height = null;
  for (const token of tokens) {
    const eq = token.indexOf('=');
    if (eq === -1) continue;
    const key = token.slice(0, eq).trim().toLowerCase();
    const value = token.slice(eq + 1).trim();
    if (key === 'id') id = value;
    else if (key === 'width' || key === 'height') {
      const n = parseDimension(value);
      if (n !== null) {
        if (key === 'width') width = n;
        else height = n;
      }
    }
  }
  if (!id) return null;
  return { id, width, height };
}

/**
 * Parse a full Mermaid source string into a graph object.
 *
 * @param {string} source
 * @returns {{nodes:Array, edges:Array}}
 */
function fromMermaid(source) {
  const nodes = [];
  const edges = [];
  const nodeByMermaidId = new Map(); // mermaid id → node object
  const declaredIds = new Set();
  const classDefs = new Map(); // className → style props
  const pendingClassStyles = new Map(); // mermaid id → style props[]
  const linkStyles = [];

  if (typeof source !== 'string') {
    return { nodes, edges };
  }

  const lines = source
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  // First pass: collect classDef declarations so `class` lines that appear
  // before their definition still resolve.
  for (const line of lines) {
    if (line.startsWith('%%')) continue;
    const def = parseClassDefLine(line);
    if (def) classDefs.set(def.className, def.props);
  }

  function addNode(mermaidId) {
    const existing = nodeByMermaidId.get(mermaidId);
    if (existing) return existing;
    const pos = nextLayoutPos(nodes.length);
    const node = {
      id: 'n_' + mermaidId,
      kind: 'process',
      x: pos.x,
      y: pos.y,
      label: '',
    };
    nodes.push(node);
    nodeByMermaidId.set(mermaidId, node);
    const pending = pendingClassStyles.get(mermaidId);
    if (pending) {
      for (const props of pending) applyNodeStyles(node, props);
      pendingClassStyles.delete(mermaidId);
    }
    return node;
  }

  for (const line of lines) {
    if (line.startsWith('%%')) {
      const meta = parseMetaComment(line);
      if (meta) {
        const node = addNode(meta.id);
        if (meta.width !== null) node.width = meta.width;
        if (meta.height !== null) node.height = meta.height;
      }
      continue;
    }

    // Skip the header
    if (/^flowchart\s+(TD|LR|BT|RL)\b/i.test(line)) continue;

    // Subgraph wrappers are not nodes/edges. Ignore the block delimiters so
    // declarations and edges inside them still parse.
    if (/^subgraph\b/i.test(line) || /^end\s*;?$/i.test(line)) continue;

    if (parseClassDefLine(line)) continue;

    const styleLine = parseStyleLine(line);
    if (styleLine) {
      applyNodeStyles(addNode(styleLine.id), styleLine.props);
      continue;
    }

    const classLine = parseClassLine(line);
    if (classLine) {
      const props = classDefs.get(classLine.className);
      if (props) {
        for (const id of classLine.ids) {
          const node = nodeByMermaidId.get(id);
          if (node) {
            applyNodeStyles(node, props);
          } else {
            const pending = pendingClassStyles.get(id) || [];
            pending.push(props);
            pendingClassStyles.set(id, pending);
          }
        }
      }
      continue;
    }

    const linkStyle = parseLinkStyleLine(line);
    if (linkStyle) {
      linkStyles.push(linkStyle);
      continue;
    }

    // Edge line?
    const edge = parseEdgeLine(line);
    if (edge) {
      // Mermaid-side id → store-side id (assign on demand)
      const fromNode = addNode(edge.fromNodeId);
      const toNode = addNode(edge.toNodeId);
      edges.push({
        id: 'e_' + edges.length + '_' + Date.now().toString(36),
        fromNodeId: fromNode.id,
        toNodeId: toNode.id,
        kind: edge.kind,
        label: edge.label,
      });
      continue;
    }

    // Node declaration?
    const parsed = parseNodeDeclaration(line);
    if (parsed) {
      const node = addNode(parsed.id);
      if (!declaredIds.has(parsed.id)) {
        node.kind = parsed.kind;
        node.label = parsed.label;
        declaredIds.add(parsed.id);
      }
    }
  }

  // linkStyle lines apply by emitted edge order; resolve once all edges exist.
  for (const linkStyle of linkStyles) {
    for (const index of linkStyle.indices) {
      const edge = edges[index];
      if (edge) applyEdgeStyles(edge, linkStyle.props);
    }
  }

  return { nodes, edges };
}

function nextLayoutPos(n) {
  return { x: 40 + (n % 5) * 160, y: 40 + Math.floor(n / 5) * 100 };
}

module.exports = { fromMermaid, parseEdgeLine, parseNodeDeclaration, EDGE_FROM_ARROW };

/**
 * Pure translator: graph → Mermaid `flowchart TD` source.
 *
 * Output format:
 *   flowchart TD
 *   A[Step 1]
 *   B{Valid?}
 *   C([Start])
 *   D[[Do thing]]
 *   E[/Report/]
 *   A --> B
 *   B -->|yes| C
 *
 * IDs are 1-3 chars (A..Z, AA..ZZ, …). Labels are escaped: double quotes
 * become `#quot;`, newlines become literal `\n` (Mermaid's escape), and
 * `|`, `[`, `]` become numeric entities so they cannot break edge/node syntax.
 *
 * Optional visual data (matching the flow-model fields produced by
 * `flowModelFromGraph`) is emitted only when it differs from the editor
 * defaults:
 *   style A fill:#ff0000,stroke:#00ff00,color:#0000ff
 *   linkStyle 0 stroke:#ff0000
 *   %% ci:meta id=A,width=120,height=60
 * The `ci:meta` comment carries dimensions, which Mermaid's `style` syntax
 * has no way to express; Mermaid ignores it and fromMermaid() reads it back.
 *
 * @module flowchart-mermaid
 */

'use strict';

const DEFAULT_NODE_FILL = '#ffffff';
const DEFAULT_NODE_STROKE = '#475569';
const DEFAULT_NODE_FONT = '#111827';
const DEFAULT_STROKE_WIDTH = 1.5;
const DEFAULT_FONT_SIZE = 12;
const DEFAULT_EDGE_STROKE = '#475569';

const SHAPE_SYNTAX = {
  process: (id, label) => `${id}[${label}]`,
  decision: (id, label) => `${id}{${label}}`,
  terminator: (id, label) => `${id}([${label}])`,
  subroutine: (id, label) => `${id}[[${label}]]`,
  document: (id, label) => `${id}[/${label}/]`,
};

const EDGE_ARROW = {
  solid: '-->',
  dotted: '-.->',
  thick: '==>',
};

function escapeLabel(label) {
  return String(label || '')
    .replace(/"/g, '#quot;')
    .replace(/\r?\n/g, '\\n')
    .replace(/\|/g, '#124;')
    .replace(/\[/g, '#91;')
    .replace(/\]/g, '#93;');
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

function toPositiveNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/px$/i, '').trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

function firstDefined(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function styleObjectOf(item) {
  return item && typeof item.style === 'object' && item.style ? item.style : {};
}

function readNodeVisuals(node) {
  const style = styleObjectOf(node);
  return {
    fill: normalizeHexColor(
      firstDefined(node.fillColor, node.color, style.fillColor, style.fill, style.background)
    ),
    stroke: normalizeHexColor(firstDefined(node.strokeColor, style.strokeColor, style.stroke)),
    color: normalizeHexColor(firstDefined(node.fontColor, style.fontColor, style.color)),
    strokeWidth: toPositiveNumber(firstDefined(node.strokeWidth, style.strokeWidth)),
    fontSize: toPositiveNumber(firstDefined(node.fontSize, style.fontSize)),
  };
}

function readNodeDimensions(node) {
  const style = styleObjectOf(node);
  return {
    width: toPositiveNumber(firstDefined(node.width, style.width)),
    height: toPositiveNumber(firstDefined(node.height, style.height)),
  };
}

function readEdgeStroke(edge) {
  const style = styleObjectOf(edge);
  return normalizeHexColor(
    firstDefined(edge.strokeColor, edge.color, edge.stroke, style.strokeColor, style.stroke)
  );
}

function nodeStyleLine(mermaidId, node) {
  const { fill, stroke, color, strokeWidth, fontSize } = readNodeVisuals(node);
  const props = [];
  if (fill && fill !== DEFAULT_NODE_FILL) props.push(`fill:${fill}`);
  if (stroke && stroke !== DEFAULT_NODE_STROKE) props.push(`stroke:${stroke}`);
  if (color && color !== DEFAULT_NODE_FONT) props.push(`color:${color}`);
  if (strokeWidth !== null && strokeWidth !== DEFAULT_STROKE_WIDTH) {
    props.push(`stroke-width:${strokeWidth}`);
  }
  if (fontSize !== null && fontSize !== DEFAULT_FONT_SIZE) {
    props.push(`font-size:${fontSize}`);
  }
  return props.length ? `style ${mermaidId} ${props.join(',')}` : null;
}

function nodeMetaLine(mermaidId, node) {
  const { width, height } = readNodeDimensions(node);
  if (width === null && height === null) return null;
  const parts = [`id=${mermaidId}`];
  if (width !== null) parts.push(`width=${width}`);
  if (height !== null) parts.push(`height=${height}`);
  return `%% ci:meta ${parts.join(',')}`;
}

function assignIds(nodes) {
  // A, B, C, …, Z, AA, AB, … (matches Mermaid's preferred short ids).
  const map = new Map();
  let n = 0;
  for (const node of nodes) {
    let id;
    if (n < 26) id = String.fromCharCode(65 + n);
    else {
      const first = Math.floor(n / 26) - 1;
      const second = n % 26;
      id = String.fromCharCode(65 + first) + String.fromCharCode(65 + second);
    }
    map.set(node.id, id);
    n += 1;
  }
  return map;
}

function nodeDeclaration(node) {
  const fn = SHAPE_SYNTAX[node.kind];
  if (!fn) throw new Error(`flowchart-mermaid: unknown node kind "${node.kind}"`);
  return fn(node.id, escapeLabel(node.label));
}

function edgeDeclaration(edge, fromId, toId) {
  const arrow = EDGE_ARROW[edge.kind];
  if (!arrow) throw new Error(`flowchart-mermaid: unknown edge kind "${edge.kind}"`);
  if (edge.label && edge.label.length > 0) {
    return `${fromId} ${arrow}|${escapeLabel(edge.label)}| ${toId}`;
  }
  return `${fromId} ${arrow} ${toId}`;
}

function toMermaid(graph) {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new Error('flowchart-mermaid: graph must have nodes[] and edges[]');
  }
  const ids = assignIds(graph.nodes);
  const lines = ['flowchart TD'];
  for (const node of graph.nodes) {
    lines.push(nodeDeclaration({ ...node, id: ids.get(node.id) }));
  }
  const emittedEdges = [];
  for (const edge of graph.edges) {
    const fromId = ids.get(edge.fromNodeId);
    const toId = ids.get(edge.toNodeId);
    if (!fromId || !toId) continue; // skip dangling edges (defensive)
    lines.push(edgeDeclaration(edge, fromId, toId));
    emittedEdges.push(edge);
  }
  for (const node of graph.nodes) {
    const line = nodeStyleLine(ids.get(node.id), node);
    if (line) lines.push(line);
  }
  for (let index = 0; index < emittedEdges.length; index += 1) {
    const stroke = readEdgeStroke(emittedEdges[index]);
    if (stroke && stroke !== DEFAULT_EDGE_STROKE) {
      lines.push(`linkStyle ${index} stroke:${stroke}`);
    }
  }
  for (const node of graph.nodes) {
    const line = nodeMetaLine(ids.get(node.id), node);
    if (line) lines.push(line);
  }
  return lines.join('\n');
}

// v4.9.6 UMD wrapper — same CommonJS export shape + browser global
// (window.FlowchartMermaid) so the standalone window's controller can load
// this module via <script> tag without nodeIntegration.
(function (root, factory) {
  const exported = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = exported;
  } else {
    root.FlowchartMermaid = exported;
  }
  // v4.9.7 — also expose as window global when running in Electron renderer
  // (nodeIntegration:true makes `module` truthy so the else branch above never
  // runs; the controller still expects window.FlowchartMermaid).
  if (typeof window !== 'undefined') {
    window.FlowchartMermaid = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  return { toMermaid, escapeLabel, nodeDeclaration, edgeDeclaration };
});

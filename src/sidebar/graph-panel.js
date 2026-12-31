/**
 * Graph sidebar panel — visualizes the wiki-link graph across the workspace.
 *
 * `computeGraphLayout` is a pure, deterministic force-directed layout (circular
 * seed + spring/repulsion simulation, no randomness), so the same graph always
 * produces identical coordinates and tests stay stable. The panel renders an
 * SVG view for pointer interaction plus an accessible node list for keyboard
 * and screen-reader users.
 *
 * @module GraphPanel
 */

const { buildLinkGraph } = require('../utils/link-graph');

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_WIDTH = 520;
const DEFAULT_HEIGHT = 360;
const DEFAULT_ITERATIONS = 80;
const MAX_ITERATIONS = 200;
const PADDING = 24;
const MAX_GRAPH_FILES = 250;
const MAX_UNRESOLVED_SHOWN = 5;

/** Compare two strings for deterministic sorting. */
function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Normalize a filesystem path the same way `utils/link-graph` indexes it. */
function normalizePath(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const slashed = trimmed.replace(/\\/g, '/');
  const driveMatch = /^[A-Za-z]:\//.exec(slashed);
  const drive = driveMatch ? driveMatch[0] : '';
  const rest = drive ? slashed.slice(drive.length) : slashed;
  const isAbsolute = !drive && rest.startsWith('/');
  const stack = [];
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop();
      else if (!isAbsolute && !drive) stack.push('..');
      continue;
    }
    stack.push(part);
  }
  return (drive || (isAbsolute ? '/' : '')) + stack.join('/');
}

/**
 * Compute a deterministic force-directed layout for a link graph.
 *
 * Nodes are sorted by id (stable tie-break), seeded on a circle and relaxed
 * with repulsion + edge attraction. Coordinates are clamped to the canvas with
 * a 24 px padding (or half the dimension when the canvas is smaller than the
 * padding). Iterations are capped at 200.
 *
 * @param {{nodes?: Array, edges?: Array}} graph Link graph from `buildLinkGraph`
 * @param {{width?: number, height?: number, iterations?: number}} [options]
 * @returns {{nodes: Array<{id: string, label: string, x: number, y: number}>, edges: Array<{source: string, target: string, count: number}>}}
 */
function computeGraphLayout(graph, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const width = Math.max(0, finiteOr(opts.width, DEFAULT_WIDTH));
  const height = Math.max(0, finiteOr(opts.height, DEFAULT_HEIGHT));
  const requestedIterations = Math.floor(finiteOr(opts.iterations, DEFAULT_ITERATIONS));
  const iterations = clamp(requestedIterations, 0, MAX_ITERATIONS);

  const rawNodes = graph && Array.isArray(graph.nodes) ? graph.nodes : [];
  const seen = new Set();
  const nodes = [];
  for (const raw of rawNodes) {
    if (!raw || typeof raw !== 'object') continue;
    const id = typeof raw.id === 'string' && raw.id ? raw.id : null;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof raw.label === 'string' && raw.label ? raw.label : id;
    nodes.push({ id, label });
  }
  nodes.sort((a, b) => compareStrings(a.id, b.id));
  const indexById = new Map(nodes.map((node, index) => [node.id, index]));

  const rawEdges = graph && Array.isArray(graph.edges) ? graph.edges : [];
  const edges = [];
  for (const raw of rawEdges) {
    if (!raw || typeof raw !== 'object') continue;
    const source = typeof raw.source === 'string' ? raw.source : '';
    const target = typeof raw.target === 'string' ? raw.target : '';
    if (!indexById.has(source) || !indexById.has(target) || source === target) continue;
    const count = Math.max(1, Math.floor(finiteOr(raw.count, 1)));
    edges.push({ source, target, count });
  }
  edges.sort((a, b) => compareStrings(a.source, b.source) || compareStrings(a.target, b.target));

  const padX = Math.min(PADDING, width / 2);
  const padY = Math.min(PADDING, height / 2);
  const minX = padX;
  const maxX = Math.max(padX, width - padX);
  const minY = padY;
  const maxY = Math.max(padY, height - padY);
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const usableWidth = maxX - minX;
  const usableHeight = maxY - minY;

  if (nodes.length === 0) {
    return { nodes: [], edges: [] };
  }

  if (nodes.length === 1) {
    const node = nodes[0];
    return {
      nodes: [
        {
          id: node.id,
          label: node.label,
          x: clamp(round2(centerX), minX, maxX),
          y: clamp(round2(centerY), minY, maxY),
        },
      ],
      edges: [],
    };
  }

  const n = nodes.length;
  const seedRadius = Math.max(1, Math.min(usableWidth, usableHeight) * 0.35);
  const positions = nodes.map((_, index) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / n;
    return {
      x: clamp(centerX + Math.cos(angle) * seedRadius, minX, maxX),
      y: clamp(centerY + Math.sin(angle) * seedRadius, minY, maxY),
    };
  });

  const idealLength = Math.max(1, Math.sqrt((usableWidth * usableHeight) / n));
  const baseTemperature = Math.max(1, Math.max(width, height) * 0.1);

  for (let iter = 0; iter < iterations; iter++) {
    const disp = nodes.map(() => ({ x: 0, y: 0 }));

    // Pairwise repulsion
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = positions[i].x - positions[j].x;
        let dy = positions[i].y - positions[j].y;
        let dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 1e-6) {
          // Deterministic nudge for coincident points (ids are sorted).
          dx = i - j || 1;
          dy = j - i || 1;
          dist = Math.sqrt(dx * dx + dy * dy);
        }
        const force = (idealLength * idealLength) / dist;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        disp[i].x += fx;
        disp[i].y += fy;
        disp[j].x -= fx;
        disp[j].y -= fy;
      }
    }

    // Spring attraction along edges
    for (const edge of edges) {
      const a = indexById.get(edge.source);
      const b = indexById.get(edge.target);
      if (a === undefined || b === undefined) continue;
      const dx = positions[b].x - positions[a].x;
      const dy = positions[b].y - positions[a].y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 1e-6) continue;
      const weight = Math.min(edge.count, 8);
      const force = ((dist * dist) / idealLength) * weight;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      disp[a].x += fx;
      disp[a].y += fy;
      disp[b].x -= fx;
      disp[b].y -= fy;
    }

    const temperature =
      iterations > 1 ? baseTemperature * (1 - iter / iterations) + 0.5 : baseTemperature;
    for (let i = 0; i < n; i++) {
      const dx = disp[i].x;
      const dy = disp[i].y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist <= 0) continue;
      const step = Math.min(dist, temperature);
      positions[i].x = clamp(positions[i].x + (dx / dist) * step, minX, maxX);
      positions[i].y = clamp(positions[i].y + (dy / dist) * step, minY, maxY);
    }
  }

  return {
    nodes: nodes.map((node, index) => ({
      id: node.id,
      label: node.label,
      x: clamp(round2(positions[index].x), minX, maxX),
      y: clamp(round2(positions[index].y), minY, maxY),
    })),
    edges,
  };
}

/**
 * Render the wiki-link graph panel into `container`.
 *
 * @param {HTMLElement} container Sidebar panel content element
 * @param {object} [deps]
 * @param {() => Promise<Array<{path: string, text: string, title?: string}>>} [deps.listWorkspaceFiles]
 * @param {(path: string) => void} [deps.onOpenFile]
 * @param {() => string|null} [deps.getActiveFilePath]
 * @returns {Promise<void>}
 */
async function renderGraphPanel(container, deps) {
  if (!container || typeof container.appendChild !== 'function') return;
  const safeDeps = deps && typeof deps === 'object' ? deps : {};
  const { listWorkspaceFiles, onOpenFile, getActiveFilePath } = safeDeps;

  container.replaceChildren();
  container._refreshGraphPanel = () => renderGraphPanel(container, safeDeps);

  const panel = document.createElement('div');
  panel.className = 'graph-panel ws-panel';

  const heading = document.createElement('h3');
  heading.className = 'ws-heading';
  heading.textContent = 'Link Graph';
  panel.appendChild(heading);
  container.appendChild(panel);

  const appendMuted = (text, extraClass) => {
    const note = document.createElement('p');
    note.className = extraClass ? `ws-muted ${extraClass}` : 'ws-muted';
    note.textContent = text;
    panel.appendChild(note);
    return note;
  };

  if (typeof listWorkspaceFiles !== 'function') {
    appendMuted('Open a folder to visualize links between your notes.', 'graph-empty');
    return;
  }

  let files;
  try {
    const listed = await listWorkspaceFiles();
    files = Array.isArray(listed) ? listed : [];
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    appendMuted(`Could not load graph: ${message}`, 'graph-error');
    return;
  }

  if (files.length === 0) {
    appendMuted('Open a folder to visualize links between your notes.', 'graph-empty');
    return;
  }

  const limited = files.length > MAX_GRAPH_FILES ? files.slice(0, MAX_GRAPH_FILES) : files;
  const graph = buildLinkGraph(limited);
  if (graph.nodes.length === 0) {
    appendMuted('Open a folder to visualize links between your notes.', 'graph-empty');
    return;
  }

  if (limited.length < files.length) {
    appendMuted(
      `Showing the first ${limited.length} of ${files.length} notes.`,
      'graph-limit-note'
    );
  }

  const layout = computeGraphLayout(graph);
  const noteCount = layout.nodes.length;
  const linkCount = layout.edges.length;
  const unresolvedCount = graph.unresolved.length;

  const stats = document.createElement('p');
  stats.className = 'ws-muted graph-stats';
  stats.textContent =
    `${noteCount} ${noteCount === 1 ? 'note' : 'notes'} · ` +
    `${linkCount} ${linkCount === 1 ? 'link' : 'links'} · ` +
    `${unresolvedCount} unresolved`;
  panel.appendChild(stats);

  let activePath = '';
  try {
    const active = typeof getActiveFilePath === 'function' ? getActiveFilePath() : null;
    activePath = typeof active === 'string' ? normalizePath(active) : '';
  } catch {
    activePath = '';
  }

  const openFile = (filePath) => {
    if (typeof onOpenFile === 'function') onOpenFile(filePath);
  };

  const layoutById = new Map(layout.nodes.map((node) => [node.id, node]));

  // SVG: edges beneath nodes
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'graph-svg');
  svg.setAttribute('viewBox', `0 0 ${DEFAULT_WIDTH} ${DEFAULT_HEIGHT}`);
  svg.setAttribute('width', String(DEFAULT_WIDTH));
  svg.setAttribute('height', String(DEFAULT_HEIGHT));
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Link graph with ${noteCount} notes and ${linkCount} links`);

  for (const edge of layout.edges) {
    const source = layoutById.get(edge.source);
    const target = layoutById.get(edge.target);
    if (!source || !target) continue;
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('class', 'graph-edge');
    line.setAttribute('x1', String(source.x));
    line.setAttribute('y1', String(source.y));
    line.setAttribute('x2', String(target.x));
    line.setAttribute('y2', String(target.y));
    line.setAttribute('data-source', edge.source);
    line.setAttribute('data-target', edge.target);
    line.setAttribute('data-count', String(edge.count));
    svg.appendChild(line);
  }

  for (const node of layout.nodes) {
    const isActive = Boolean(activePath) && node.id === activePath;
    const group = document.createElementNS(SVG_NS, 'g');
    group.setAttribute('class', isActive ? 'graph-node graph-node-active' : 'graph-node');
    group.setAttribute('data-path', node.id);
    group.setAttribute('tabindex', '0');
    group.setAttribute('role', 'button');
    group.setAttribute('aria-label', `Open ${node.label}`);
    if (isActive) group.setAttribute('aria-current', 'true');

    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = node.id;
    group.appendChild(title);

    const circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('class', 'graph-node-circle');
    circle.setAttribute('cx', String(node.x));
    circle.setAttribute('cy', String(node.y));
    circle.setAttribute('r', '6');
    group.appendChild(circle);

    const label = document.createElementNS(SVG_NS, 'text');
    label.setAttribute('class', 'graph-node-label');
    label.setAttribute('x', String(node.x));
    label.setAttribute('y', String(round2(node.y + 18)));
    label.setAttribute('text-anchor', 'middle');
    label.textContent = node.label;
    group.appendChild(label);

    group.addEventListener('click', () => openFile(node.id));
    group.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openFile(node.id);
      }
    });
    svg.appendChild(group);
  }
  panel.appendChild(svg);

  // Accessible fallback: keyboard/screen-reader friendly node list
  const list = document.createElement('ul');
  list.className = 'graph-node-list';
  for (const node of layout.nodes) {
    const item = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'graph-node-link';
    btn.dataset.path = node.id;
    btn.title = node.id;
    btn.textContent = node.label;
    if (activePath && node.id === activePath) btn.setAttribute('aria-current', 'true');
    btn.addEventListener('click', () => openFile(node.id));
    item.appendChild(btn);
    list.appendChild(item);
  }
  panel.appendChild(list);

  if (unresolvedCount > 0) {
    const section = document.createElement('div');
    section.className = 'ws-section graph-unresolved';

    const title = document.createElement('div');
    title.className = 'ws-muted graph-unresolved-title';
    title.textContent = 'Unresolved links';
    section.appendChild(title);

    const unresolvedList = document.createElement('ul');
    unresolvedList.className = 'graph-unresolved-list';
    const labelsById = new Map(layout.nodes.map((node) => [node.id, node.label]));
    const shown = graph.unresolved.slice(0, MAX_UNRESOLVED_SHOWN);
    for (const entry of shown) {
      const item = document.createElement('li');
      const sourceLabel = labelsById.get(entry.source) || entry.source;
      item.textContent = `${sourceLabel} → ${entry.target}`;
      unresolvedList.appendChild(item);
    }
    section.appendChild(unresolvedList);

    if (graph.unresolved.length > shown.length) {
      const more = document.createElement('p');
      more.className = 'ws-muted graph-unresolved-more';
      more.textContent = `+${graph.unresolved.length - shown.length} more`;
      section.appendChild(more);
    }
    panel.appendChild(section);
  }
}

module.exports = { renderGraphPanel, computeGraphLayout };

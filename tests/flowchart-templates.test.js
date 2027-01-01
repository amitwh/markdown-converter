/**
 * Built-in flowchart templates. The editor modules are ESM (the
 * flowchart-editor package sets "type": "module"), so they load through
 * dynamic import under Jest's experimental VM modules.
 */
const fs = require('fs');
const path = require('path');

function createFakeGraph() {
  const vertices = [];
  const edges = [];
  const removed = [];
  let updates = 0;
  let nextId = 1;
  const dataModel = {
    beginUpdate() {
      updates += 1;
    },
    endUpdate() {
      updates -= 1;
    },
  };
  return {
    getDataModel: () => dataModel,
    getDefaultParent: () => ({ id: 'root' }),
    getChildCells: () => [],
    removeCells: (cells, includeEdges) => removed.push({ cells, includeEdges }),
    insertVertex: (config) => {
      const cell = { ...config, id: `v${nextId++}` };
      vertices.push(cell);
      return cell;
    },
    insertEdge: (config) => {
      const cell = { ...config, id: `e${nextId++}` };
      edges.push(cell);
      return cell;
    },
    getUpdateCount: () => updates,
    vertices,
    edges,
    removed,
  };
}

describe('flowchart templates', () => {
  let templates;
  let shapes;
  let model;

  beforeAll(async () => {
    templates = await import('../src/flowchart-editor/templates.js');
    shapes = await import('../src/flowchart-editor/shapes.js');
    model = await import('../src/flowchart-editor/model.js');
  });

  test('catalog has at least six templates with unique ids and metadata', () => {
    const list = templates.FLOWCHART_TEMPLATES;
    expect(list.length).toBeGreaterThanOrEqual(6);
    const ids = list.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const template of list) {
      expect(typeof template.name).toBe('string');
      expect(template.name.length).toBeGreaterThan(0);
      expect(typeof template.description).toBe('string');
      expect(template.description.length).toBeGreaterThan(0);
      expect(typeof template.category).toBe('string');
      expect(template.category.length).toBeGreaterThan(0);
      expect(Array.isArray(template.nodes)).toBe(true);
      expect(Array.isArray(template.edges)).toBe(true);
    }
  });

  test('covers the expected templates and categories', () => {
    const list = templates.listTemplates();
    const ids = list.map((meta) => meta.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'process-flow',
        'decision-tree',
        'org-chart',
        'system-architecture',
        'approval-workflow',
        'data-pipeline',
        'blank',
      ])
    );
    const categories = new Set(list.map((meta) => meta.category));
    expect(categories.size).toBeGreaterThanOrEqual(6);

    const blank = templates.getTemplate('blank');
    expect(blank.nodes).toEqual([]);
    expect(blank.edges).toEqual([]);
  });

  test('non-blank templates contain connected nodes and edges', () => {
    for (const template of templates.FLOWCHART_TEMPLATES) {
      if (template.id === 'blank') continue;
      expect(template.nodes.length).toBeGreaterThanOrEqual(5);
      expect(template.edges.length).toBeGreaterThanOrEqual(6);
    }
  });

  test('every template passes validateTemplate', () => {
    for (const template of templates.FLOWCHART_TEMPLATES) {
      expect(templates.validateTemplate(template)).toEqual({ valid: true, errors: [] });
    }
  });

  test('node and edge ids are unique and edges reference existing nodes', () => {
    for (const template of templates.FLOWCHART_TEMPLATES) {
      const nodeIds = template.nodes.map((node) => node.id);
      expect(new Set(nodeIds).size).toBe(nodeIds.length);
      const edgeIds = template.edges.map((edge) => edge.id);
      expect(new Set(edgeIds).size).toBe(edgeIds.length);
      for (const edge of template.edges) {
        expect(nodeIds).toContain(edge.fromNodeId);
        expect(nodeIds).toContain(edge.toNodeId);
        expect(edge.fromNodeId).not.toBe(edge.toNodeId);
        expect(['solid', 'dotted', 'thick']).toContain(edge.kind || 'solid');
      }
    }
  });

  test('every node uses a registered shape id with a matching Mermaid kind', () => {
    const shapeById = new Map(shapes.SHAPES.map((shape) => [shape.id, shape]));
    for (const template of templates.FLOWCHART_TEMPLATES) {
      for (const node of template.nodes) {
        const shape = shapeById.get(node.shapeId);
        expect(shape).toBeDefined();
        expect(node.kind).toBe(shape.mermaidKind);
      }
    }
  });

  test('node geometry is finite, on a 20 px grid, and non-overlapping', () => {
    for (const template of templates.FLOWCHART_TEMPLATES) {
      for (const node of template.nodes) {
        expect(Number.isFinite(node.x)).toBe(true);
        expect(Number.isFinite(node.y)).toBe(true);
        expect(Number.isFinite(node.width)).toBe(true);
        expect(Number.isFinite(node.height)).toBe(true);
        expect(node.x % 20).toBe(0);
        expect(node.y % 20).toBe(0);
        expect(node.width).toBeGreaterThan(0);
        expect(node.height).toBeGreaterThan(0);
      }
      const overlaps = [];
      for (let i = 0; i < template.nodes.length; i += 1) {
        for (let j = i + 1; j < template.nodes.length; j += 1) {
          const a = template.nodes[i];
          const b = template.nodes[j];
          const collides =
            a.x < b.x + b.width &&
            b.x < a.x + a.width &&
            a.y < b.y + b.height &&
            b.y < a.y + a.height;
          if (collides) overlaps.push(`${template.id}: ${a.id} overlaps ${b.id}`);
        }
      }
      expect(overlaps).toEqual([]);
    }
  });

  test('every instantiated template loads through loadFlowModel', () => {
    for (const meta of templates.listTemplates()) {
      const instance = templates.instantiateTemplate(meta.id);
      expect(instance.version).toBe(3);

      const graph = createFakeGraph();
      expect(() => model.loadFlowModel(graph, instance)).not.toThrow();
      expect(graph.getUpdateCount()).toBe(0);
      expect(graph.vertices).toHaveLength(instance.nodes.length);
      expect(graph.edges).toHaveLength(instance.edges.length);

      graph.vertices.forEach((cell, index) => {
        const node = instance.nodes[index];
        const shape = shapes.getShape(node.shapeId);
        expect(cell.value).toBe(node.label);
        expect(cell.position).toEqual([node.x, node.y]);
        expect(cell.size).toEqual([node.width, node.height]);
        expect(cell.style.shape).toBe(shape.shape);
        expect(cell.style.flowKind).toBe(shape.id);
      });

      graph.edges.forEach((cell, index) => {
        const edge = instance.edges[index];
        expect(cell.source).toBeTruthy();
        expect(cell.target).toBeTruthy();
        expect(cell.source).not.toBe(cell.target);
        expect(cell.value).toBe(edge.label || '');
        expect(cell.style.flowEdgeKind).toBe(edge.kind || 'solid');
      });
    }
  });

  test('instantiated templates are accepted as versioned .flowjson states', () => {
    for (const meta of templates.listTemplates()) {
      const graph = createFakeGraph();
      const state = templates.instantiateTemplate(meta.id);
      expect(model.deserializeState(graph, state)).toBe(true);
      expect(graph.vertices).toHaveLength(state.nodes.length);
      expect(graph.edges).toHaveLength(state.edges.length);
    }
  });

  test('getTemplate returns a deep clone', () => {
    const first = templates.getTemplate('process-flow');
    first.nodes[0].label = 'MUTATED';
    first.nodes.push({ id: 'extra' });
    first.edges[0].toNodeId = 'missing';

    const second = templates.getTemplate('process-flow');
    expect(second.nodes[0].label).toBe('Start');
    expect(second.nodes.some((node) => node.id === 'extra')).toBe(false);
    expect(second.edges[0].toNodeId).toBe('pf-step-1');

    const source = templates.FLOWCHART_TEMPLATES.find((t) => t.id === 'process-flow');
    expect(source.nodes[0].label).toBe('Start');
  });

  test('instantiateTemplate returns independent version 3 copies', () => {
    const a = templates.instantiateTemplate('decision-tree');
    const b = templates.instantiateTemplate('decision-tree');
    expect(a.version).toBe(3);
    expect(a.nodes.length).toBeGreaterThan(0);

    a.nodes[0].label = 'Changed';
    a.edges.pop();
    expect(b.nodes[0].label).toBe('Request valid?');
    expect(b.edges).toHaveLength(6);
    expect(templates.getTemplate('decision-tree').nodes[0].label).toBe('Request valid?');
  });

  test('getTemplate and instantiateTemplate return null for unknown ids', () => {
    expect(templates.getTemplate('does-not-exist')).toBeNull();
    expect(templates.getTemplate(null)).toBeNull();
    expect(templates.getTemplate(undefined)).toBeNull();
    expect(templates.instantiateTemplate('does-not-exist')).toBeNull();
    expect(templates.instantiateTemplate('')).toBeNull();
  });

  test('listTemplates returns metadata without nodes or edges, safe to mutate', () => {
    const list = templates.listTemplates();
    expect(list).toHaveLength(templates.FLOWCHART_TEMPLATES.length);
    for (const meta of list) {
      expect(meta.nodes).toBeUndefined();
      expect(meta.edges).toBeUndefined();
      expect(meta.nodeCount).toBeGreaterThanOrEqual(0);
      expect(meta.edgeCount).toBeGreaterThanOrEqual(0);
    }

    list[0].name = 'Mutated';
    list[0].nodeCount = 999;
    const again = templates.listTemplates();
    expect(again[0].name).toBe(templates.FLOWCHART_TEMPLATES[0].name);
    expect(again[0].nodeCount).toBe(templates.FLOWCHART_TEMPLATES[0].nodes.length);
  });

  test('validateTemplate reports structural problems', () => {
    expect(templates.validateTemplate(null)).toMatchObject({ valid: false });
    expect(templates.validateTemplate({ id: 'x' })).toMatchObject({ valid: false });

    const bad = templates.getTemplate('process-flow');
    bad.nodes.push({ ...bad.nodes[0] });
    bad.nodes[2].x = Number.NaN;
    bad.nodes[3].width = 0;
    bad.nodes[4].shapeId = 'not-a-shape';
    bad.edges[0].toNodeId = 'ghost';
    bad.edges[1].kind = 'zigzag';
    bad.edges[2].fromNodeId = bad.edges[2].toNodeId;

    const result = templates.validateTemplate(bad);
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('duplicate node id'),
        expect.stringContaining('non-finite x'),
        expect.stringContaining('positive width'),
        expect.stringContaining('unknown shapeId'),
        expect.stringContaining('unknown target'),
        expect.stringContaining('unknown kind'),
        expect.stringContaining('two different nodes'),
      ])
    );
  });

  test('flowchart generator HTML exposes a CSP-safe template selector', () => {
    const html = fs.readFileSync(path.join(__dirname, '../src/flowchart-generator.html'), 'utf8');
    const selectTag = html.match(/<select[^>]*id="fc-template-select"[^>]*>/i);
    expect(selectTag).not.toBeNull();
    expect(selectTag[0]).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).toContain('for="fc-template-select"');

    for (const action of ['open', 'save', 'insert', 'export-svg', 'export-png', 'export-vsdx']) {
      expect(html).toContain(`data-action="${action}"`);
    }
  });
});

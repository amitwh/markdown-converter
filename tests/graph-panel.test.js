/**
 * @jest-environment jsdom
 */

const { renderGraphPanel, computeGraphLayout } = require('../src/sidebar/graph-panel');

function createContainer() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  return container;
}

const sampleFiles = [
  { path: '/notes/a.md', text: '[[b]] [[b]] [[missing]]' },
  { path: '/notes/b.md', text: '[[a]]' },
  { path: '/notes/c.md', text: 'no links' },
];

afterEach(() => {
  document.body.innerHTML = '';
});

describe('computeGraphLayout', () => {
  const graph = {
    nodes: [
      { id: 'c', label: 'C' },
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ],
    edges: [
      { source: 'a', target: 'b', count: 2 },
      { source: 'b', target: 'c', count: 1 },
    ],
  };

  test('is deterministic for identical input and independent of input order', () => {
    const first = computeGraphLayout(graph);
    const second = computeGraphLayout(graph);
    expect(second).toEqual(first);

    const shuffled = computeGraphLayout({
      nodes: [...graph.nodes].reverse(),
      edges: [...graph.edges].reverse(),
    });
    expect(shuffled).toEqual(first);

    expect(first.nodes.map((node) => node.id)).toEqual(['a', 'b', 'c']);
    expect(first.edges).toEqual([
      { source: 'a', target: 'b', count: 2 },
      { source: 'b', target: 'c', count: 1 },
    ]);
  });

  test('uses no randomness', () => {
    const spy = jest.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('random must not be used');
    });
    try {
      expect(() => computeGraphLayout(graph)).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  test('handles empty, null and malformed graphs', () => {
    expect(computeGraphLayout(undefined)).toEqual({ nodes: [], edges: [] });
    expect(computeGraphLayout(null)).toEqual({ nodes: [], edges: [] });
    expect(computeGraphLayout({})).toEqual({ nodes: [], edges: [] });
    expect(
      computeGraphLayout({ nodes: [], edges: [{ source: 'x', target: 'y', count: 1 }] })
    ).toEqual({
      nodes: [],
      edges: [],
    });
  });

  test('places a single node at the centre with no edges', () => {
    const layout = computeGraphLayout(
      {
        nodes: [{ id: 'only', label: 'Only' }],
        edges: [{ source: 'only', target: 'only', count: 3 }],
      },
      { width: 520, height: 360 }
    );
    expect(layout.nodes).toEqual([{ id: 'only', label: 'Only', x: 260, y: 180 }]);
    expect(layout.edges).toEqual([]);
  });

  test('clamps every node inside the canvas padding', () => {
    const nodes = Array.from({ length: 30 }, (_, index) => ({
      id: `n${String(index).padStart(2, '0')}`,
      label: `N${index}`,
    }));
    const edges = nodes.slice(1).map((node, index) => ({
      source: nodes[index].id,
      target: node.id,
      count: 1,
    }));

    const layout = computeGraphLayout({ nodes, edges }, { width: 300, height: 200 });
    expect(layout.nodes).toHaveLength(30);
    for (const node of layout.nodes) {
      expect(node.x).toBeGreaterThanOrEqual(24);
      expect(node.x).toBeLessThanOrEqual(276);
      expect(node.y).toBeGreaterThanOrEqual(24);
      expect(node.y).toBeLessThanOrEqual(176);
    }

    const tiny = computeGraphLayout({ nodes, edges }, { width: 40, height: 40 });
    for (const node of tiny.nodes) {
      expect(node.x).toBe(20);
      expect(node.y).toBe(20);
    }
  });

  test('caps iterations and accepts zero iterations', () => {
    const capped = computeGraphLayout(graph, { iterations: 100000 });
    const atCap = computeGraphLayout(graph, { iterations: 200 });
    expect(capped).toEqual(atCap);

    const zero = computeGraphLayout(graph, { iterations: 0 });
    const negative = computeGraphLayout(graph, { iterations: -5 });
    expect(negative).toEqual(zero);
    expect(zero.nodes).toHaveLength(3);
  });

  test('drops unknown and self edges and preserves counts', () => {
    const layout = computeGraphLayout({
      nodes: [{ id: 'b' }, { id: 'a' }],
      edges: [
        { source: 'b', target: 'a', count: 3 },
        { source: 'a', target: 'gone', count: 1 },
        { source: 'a', target: 'a', count: 1 },
        { source: 'a', target: 'b', count: 2 },
      ],
    });
    expect(layout.nodes.map((node) => node.label)).toEqual(['a', 'b']);
    expect(layout.edges).toEqual([
      { source: 'a', target: 'b', count: 2 },
      { source: 'b', target: 'a', count: 3 },
    ]);
  });
});

describe('renderGraphPanel — empty states', () => {
  test('shows the empty state when no file provider is supplied', async () => {
    const container = createContainer();
    await renderGraphPanel(container, {});
    expect(container.querySelector('.graph-empty').textContent).toBe(
      'Open a folder to visualize links between your notes.'
    );
    expect(container.querySelector('.graph-svg')).toBeNull();
  });

  test('shows the empty state when the provider returns no files', async () => {
    const container = createContainer();
    await renderGraphPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue([]),
      onOpenFile: jest.fn(),
    });
    expect(container.querySelector('.graph-empty')).not.toBeNull();
  });

  test('shows the empty state for non-array or unusable entries', async () => {
    const container = createContainer();
    await renderGraphPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue('not-an-array'),
    });
    expect(container.querySelector('.graph-empty')).not.toBeNull();

    const second = createContainer();
    await renderGraphPanel(second, {
      listWorkspaceFiles: jest.fn().mockResolvedValue([null, { text: 'ignored' }]),
    });
    expect(second.querySelector('.graph-empty')).not.toBeNull();
  });

  test('shows an error note when the provider rejects', async () => {
    const container = createContainer();
    await renderGraphPanel(container, {
      listWorkspaceFiles: jest.fn().mockRejectedValue(new Error('nope')),
    });
    expect(container.querySelector('.graph-error').textContent).toBe('Could not load graph: nope');
    expect(typeof container._refreshGraphPanel).toBe('function');
  });
});

describe('renderGraphPanel — rendering and interaction', () => {
  test('renders stats, nodes and edges from the link graph', async () => {
    const container = createContainer();
    await renderGraphPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
      onOpenFile: jest.fn(),
    });

    expect(container.querySelector('.graph-stats').textContent).toBe(
      '3 notes · 2 links · 1 unresolved'
    );
    expect(container.querySelectorAll('.graph-node')).toHaveLength(3);
    expect(container.querySelectorAll('.graph-edge')).toHaveLength(2);
    expect(container.querySelectorAll('.graph-node-list button')).toHaveLength(3);
    expect(container.querySelector('.graph-svg')).not.toBeNull();
    expect(container.querySelector('.graph-node-list')).not.toBeNull();
  });

  test('shows unresolved links in a muted section with a cap', async () => {
    const container = createContainer();
    await renderGraphPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue([
        {
          path: '/notes/a.md',
          text: '[[m1]] [[m2]] [[m3]] [[m4]] [[m5]] [[m6]]',
        },
      ]),
    });

    expect(container.querySelector('.graph-stats').textContent).toBe(
      '1 note · 0 links · 6 unresolved'
    );
    expect(container.querySelectorAll('.graph-unresolved-list li')).toHaveLength(5);
    expect(container.querySelector('.graph-unresolved-list').textContent).toContain('m1');
    expect(container.querySelector('.graph-unresolved-list').textContent).not.toContain('m6');
    expect(container.querySelector('.graph-unresolved-more').textContent).toBe('+1 more');
  });

  test('clicking an SVG node or list item opens the file', async () => {
    const container = createContainer();
    const onOpenFile = jest.fn();
    await renderGraphPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
      onOpenFile,
    });

    const node = container.querySelector('.graph-node[data-path="/notes/a.md"]');
    node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onOpenFile).toHaveBeenCalledWith('/notes/a.md');

    container
      .querySelector('.graph-node-link[data-path="/notes/b.md"]')
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onOpenFile).toHaveBeenCalledWith('/notes/b.md');
    expect(onOpenFile).toHaveBeenCalledTimes(2);
  });

  test('SVG nodes are keyboard-activatable with Enter and Space', async () => {
    const container = createContainer();
    const onOpenFile = jest.fn();
    await renderGraphPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
      onOpenFile,
    });

    const node = container.querySelector('.graph-node[data-path="/notes/c.md"]');
    expect(node.getAttribute('tabindex')).toBe('0');
    expect(node.getAttribute('role')).toBe('button');

    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    node.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));

    expect(onOpenFile).toHaveBeenCalledTimes(2);
    expect(onOpenFile).toHaveBeenNthCalledWith(1, '/notes/c.md');
    expect(onOpenFile).toHaveBeenNthCalledWith(2, '/notes/c.md');
  });

  test('highlights the active node path in the SVG and list', async () => {
    const container = createContainer();
    await renderGraphPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
      getActiveFilePath: () => '/notes/b.md',
      onOpenFile: jest.fn(),
    });

    const active = container.querySelectorAll('.graph-node.graph-node-active');
    expect(active).toHaveLength(1);
    expect(active[0].getAttribute('data-path')).toBe('/notes/b.md');
    expect(
      container
        .querySelector('.graph-node-link[data-path="/notes/b.md"]')
        .getAttribute('aria-current')
    ).toBe('true');
    expect(
      container
        .querySelector('.graph-node-link[data-path="/notes/a.md"]')
        .hasAttribute('aria-current')
    ).toBe(false);
  });

  test('matches an active path written with backslashes', async () => {
    const container = createContainer();
    await renderGraphPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
      getActiveFilePath: () => '\\notes\\b.md',
    });

    const active = container.querySelectorAll('.graph-node.graph-node-active');
    expect(active).toHaveLength(1);
    expect(active[0].getAttribute('data-path')).toBe('/notes/b.md');
  });

  test('renders markup in labels as text, never as HTML', async () => {
    const container = createContainer();
    const evilLabel = '<img src=x onerror="alert(1)">';
    await renderGraphPanel(container, {
      listWorkspaceFiles: jest
        .fn()
        .mockResolvedValue([{ path: '/notes/evil.md', title: evilLabel, text: '' }]),
      onOpenFile: jest.fn(),
    });

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.graph-node-label').textContent).toBe(evilLabel);
    expect(container.querySelector('.graph-node-link').textContent).toBe(evilLabel);
    expect(container.textContent).toContain(evilLabel);
  });
});

describe('renderGraphPanel — node cap and refresh', () => {
  test('caps the graph at 250 files and shows a limit note', async () => {
    const container = createContainer();
    const files = Array.from({ length: 251 }, (_, index) => ({
      path: `/notes/n${String(index).padStart(3, '0')}.md`,
      text: '',
    }));

    await renderGraphPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(files),
      onOpenFile: jest.fn(),
    });

    expect(container.querySelector('.graph-limit-note').textContent).toBe(
      'Showing the first 250 of 251 notes.'
    );
    expect(container.querySelectorAll('.graph-node')).toHaveLength(250);
    expect(container.querySelector('.graph-node[data-path="/notes/n250.md"]')).toBeNull();
    expect(container.querySelector('.graph-node[data-path="/notes/n249.md"]')).not.toBeNull();
  });

  test('does not show a limit note at exactly 250 files', async () => {
    const container = createContainer();
    const files = Array.from({ length: 250 }, (_, index) => ({
      path: `/notes/n${String(index).padStart(3, '0')}.md`,
      text: '',
    }));

    await renderGraphPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(files),
    });

    expect(container.querySelector('.graph-limit-note')).toBeNull();
    expect(container.querySelectorAll('.graph-node')).toHaveLength(250);
  });

  test('refresh re-reads files and re-renders the graph', async () => {
    const container = createContainer();
    const listWorkspaceFiles = jest
      .fn()
      .mockResolvedValueOnce([{ path: '/notes/a.md', text: '' }])
      .mockResolvedValueOnce([
        { path: '/notes/a.md', text: '[[b]]' },
        { path: '/notes/b.md', text: '' },
      ]);

    await renderGraphPanel(container, { listWorkspaceFiles, onOpenFile: jest.fn() });
    expect(container.querySelector('.graph-stats').textContent).toBe(
      '1 note · 0 links · 0 unresolved'
    );
    expect(typeof container._refreshGraphPanel).toBe('function');

    await container._refreshGraphPanel();

    expect(listWorkspaceFiles).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.graph-stats').textContent).toBe(
      '2 notes · 1 link · 0 unresolved'
    );
    expect(container.querySelectorAll('.graph-node')).toHaveLength(2);
    expect(container.querySelectorAll('.graph-edge')).toHaveLength(1);
  });
});

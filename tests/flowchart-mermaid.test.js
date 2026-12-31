const {
  toMermaid,
  escapeLabel,
  nodeDeclaration,
  edgeDeclaration,
} = require('../src/flowchart/flowchart-mermaid');
const {
  normalizeIds,
  linearChain,
  decisionDiamond,
  parallelBranches,
  cycle,
  largeGraph,
} = require('./fixtures/flowchart-snapshots');

describe('flowchart-mermaid: escapeLabel', () => {
  test('escapes double quotes', () => {
    expect(escapeLabel('say "hi"')).toBe('say #quot;hi#quot;');
  });

  test('escapes newlines to literal \\n', () => {
    expect(escapeLabel('line1\nline2')).toBe('line1\\nline2');
  });

  test('passes plain text through', () => {
    expect(escapeLabel('Hello world')).toBe('Hello world');
  });
});

describe('flowchart-mermaid: nodeDeclaration', () => {
  test('process → A[Label]', () => {
    expect(nodeDeclaration({ id: 'A', kind: 'process', label: 'Step' })).toBe('A[Step]');
  });
  test('decision → A{Label}', () => {
    expect(nodeDeclaration({ id: 'A', kind: 'decision', label: 'Yes?' })).toBe('A{Yes?}');
  });
  test('terminator → A([Label])', () => {
    expect(nodeDeclaration({ id: 'A', kind: 'terminator', label: 'Start' })).toBe('A([Start])');
  });
  test('subroutine → A[[Label]]', () => {
    expect(nodeDeclaration({ id: 'A', kind: 'subroutine', label: 'Do thing' })).toBe(
      'A[[Do thing]]'
    );
  });
  test('document → A[/Label/]', () => {
    expect(nodeDeclaration({ id: 'A', kind: 'document', label: 'Report' })).toBe('A[/Report/]');
  });
  test('unknown kind throws', () => {
    expect(() => nodeDeclaration({ id: 'A', kind: 'hexagon', label: 'x' })).toThrow(/hexagon/);
  });
});

describe('flowchart-mermaid: edgeDeclaration', () => {
  test('solid → A --> B', () => {
    expect(edgeDeclaration({ fromNodeId: 'A', toNodeId: 'B', kind: 'solid' }, 'A', 'B')).toBe(
      'A --> B'
    );
  });
  test('dotted → A -.-> B', () => {
    expect(edgeDeclaration({ fromNodeId: 'A', toNodeId: 'B', kind: 'dotted' }, 'A', 'B')).toBe(
      'A -.-> B'
    );
  });
  test('thick → A ==> B', () => {
    expect(edgeDeclaration({ fromNodeId: 'A', toNodeId: 'B', kind: 'thick' }, 'A', 'B')).toBe(
      'A ==> B'
    );
  });
  test('with label → A -->|yes| B', () => {
    expect(
      edgeDeclaration({ fromNodeId: 'A', toNodeId: 'B', kind: 'solid', label: 'yes' }, 'A', 'B')
    ).toBe('A -->|yes| B');
  });
});

describe('flowchart-mermaid: toMermaid — full graphs', () => {
  test('linearChain', () => {
    const out = toMermaid(normalizeIds(linearChain));
    expect(out).toMatch(/^flowchart TD/);
    expect(out).toMatch(/A\(\[Start\]\)/);
    expect(out).toMatch(/B\[Step 1\]/);
    expect(out).toMatch(/C\[Step 2\]/);
    expect(out).toMatch(/D\(\[End\]\)/);
    expect(out).toMatch(/A --> B/);
    expect(out).toMatch(/B --> C/);
    expect(out).toMatch(/C --> D/);
  });

  test('decisionDiamond includes labeled branches', () => {
    const out = toMermaid(normalizeIds(decisionDiamond));
    expect(out).toMatch(/C\{Valid\?\}/);
    expect(out).toMatch(/C -->\|yes\| D/);
    expect(out).toMatch(/C -->\|no\| E/);
  });

  test('parallelBranches', () => {
    const out = toMermaid(normalizeIds(parallelBranches));
    expect(out).toMatch(/B --> C/);
    expect(out).toMatch(/B --> D/);
    expect(out).toMatch(/C --> E/);
    expect(out).toMatch(/D --> E/);
  });

  test('cycle uses dotted for the back-edge', () => {
    const out = toMermaid(normalizeIds(cycle));
    expect(out).toMatch(/A --> B/);
    expect(out).toMatch(/B -\.-> A/);
  });

  test('largeGraph(20) emits 20 nodes and 19 edges in order', () => {
    const out = toMermaid(normalizeIds(largeGraph(20)));
    const nodeCount = (out.match(/^[A-Z]\[/gm) || []).length;
    const edgeCount = (out.match(/ --> /g) || []).length;
    expect(nodeCount).toBe(20);
    expect(edgeCount).toBe(19);
  });

  test('empty graph still emits the header', () => {
    expect(toMermaid({ nodes: [], edges: [] })).toBe('flowchart TD');
  });

  test('label with embedded double-quote is escaped', () => {
    const out = toMermaid(
      normalizeIds({
        nodes: [{ id: 'n1', kind: 'process', x: 0, y: 0, label: 'say "hi"' }],
        edges: [],
      })
    );
    expect(out).toMatch(/A\[say #quot;hi#quot;\]/);
  });

  test('label with newline uses \\n escape', () => {
    const out = toMermaid(
      normalizeIds({
        nodes: [{ id: 'n1', kind: 'process', x: 0, y: 0, label: 'line1\nline2' }],
        edges: [],
      })
    );
    expect(out).toMatch(/A\[line1\\nline2\]/);
  });

  test('plain graph output is unchanged (no style, linkStyle or meta lines)', () => {
    expect(toMermaid(normalizeIds(linearChain))).toBe(
      [
        'flowchart TD',
        'A([Start])',
        'B[Step 1]',
        'C[Step 2]',
        'D([End])',
        'A --> B',
        'B --> C',
        'C --> D',
      ].join('\n')
    );
  });
});

describe('flowchart-mermaid: toMermaid — visual fidelity', () => {
  test('emits normalized style line for non-default node colours', () => {
    const out = toMermaid({
      nodes: [
        {
          id: 'n1',
          kind: 'process',
          label: 'A',
          fillColor: '#ABC',
          strokeColor: '#00FF00',
          fontColor: '#F00',
        },
      ],
      edges: [],
    });
    expect(out).toContain('style A fill:#aabbcc,stroke:#00ff00,color:#ff0000');
  });

  test('supports node.style object and stroke-width/font-size overrides', () => {
    const out = toMermaid({
      nodes: [
        {
          id: 'n1',
          kind: 'process',
          label: 'A',
          style: {
            fill: '#F00',
            stroke: '#0F0',
            color: '#00F',
            strokeWidth: 2,
            fontSize: 14,
          },
        },
      ],
      edges: [],
    });
    expect(out).toContain(
      'style A fill:#ff0000,stroke:#00ff00,color:#0000ff,stroke-width:2,font-size:14'
    );
  });

  test('omits style line when colours match the flow-model defaults', () => {
    const out = toMermaid({
      nodes: [
        {
          id: 'n1',
          kind: 'process',
          label: 'A',
          fillColor: '#ffffff',
          strokeColor: '#475569',
          fontColor: '#111827',
          strokeWidth: 1.5,
          fontSize: 12,
        },
      ],
      edges: [],
    });
    expect(out).toBe('flowchart TD\nA[A]');
  });

  test('ignores invalid colour values safely', () => {
    const out = toMermaid({
      nodes: [
        {
          id: 'n1',
          kind: 'process',
          label: 'A',
          fillColor: 'red',
          strokeColor: '#12',
          fontColor: '#1234567',
        },
      ],
      edges: [],
    });
    expect(out).toBe('flowchart TD\nA[A]');
  });

  test('emits ci:meta dimensions only when width/height are supplied', () => {
    const out = toMermaid({
      nodes: [
        { id: 'n1', kind: 'process', label: 'A', width: 120, height: 60 },
        { id: 'n2', kind: 'process', label: 'B', width: 90 },
        { id: 'n3', kind: 'process', label: 'C' },
      ],
      edges: [],
    });
    expect(out).toContain('%% ci:meta id=A,width=120,height=60');
    expect(out).toContain('%% ci:meta id=B,width=90');
    expect(out).not.toContain('id=C');
  });

  test('emits linkStyle using emitted edge index and skips defaults/dangling edges', () => {
    const out = toMermaid({
      nodes: [
        { id: 'n1', kind: 'process', label: 'A' },
        { id: 'n2', kind: 'process', label: 'B' },
        { id: 'n3', kind: 'process', label: 'C' },
      ],
      edges: [
        { id: 'e0', fromNodeId: 'n1', toNodeId: 'n2', kind: 'solid', strokeColor: '#475569' },
        {
          id: 'e1',
          fromNodeId: 'n1',
          toNodeId: 'n2',
          kind: 'dotted',
          label: 'yes',
          stroke: '#F00',
        },
        { id: 'e2', fromNodeId: 'missing', toNodeId: 'n2', kind: 'solid', strokeColor: '#00ff00' },
        { id: 'e3', fromNodeId: 'n2', toNodeId: 'n3', kind: 'thick', strokeColor: '#00ff00' },
      ],
    });
    expect(out).toContain('A -.->|yes| B');
    expect(out).toContain('linkStyle 1 stroke:#ff0000');
    expect(out).toContain('linkStyle 2 stroke:#00ff00');
    expect(out).not.toContain('linkStyle 0');
  });

  test('escapes pipe and bracket characters in node and edge labels', () => {
    const out = toMermaid({
      nodes: [
        { id: 'n1', kind: 'process', label: 'a | b [c]' },
        { id: 'n2', kind: 'decision', label: 'ok?' },
      ],
      edges: [{ id: 'e1', fromNodeId: 'n1', toNodeId: 'n2', kind: 'solid', label: 'yes | no [x]' }],
    });
    expect(out).toContain('A[a #124; b #91;c#93;]');
    expect(out).toContain('A -->|yes #124; no #91;x#93;| B');
  });
});

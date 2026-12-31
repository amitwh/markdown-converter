/**
 * @jest-environment node
 *
 * Mermaid → graph parser.
 */

const {
  fromMermaid,
  parseEdgeLine,
  parseNodeDeclaration,
  EDGE_FROM_ARROW,
} = require('../src/flowchart/flowchart-mermaid-parse');
const { toMermaid } = require('../src/flowchart/flowchart-mermaid');

describe('parseEdgeLine', () => {
  test('parses a solid edge with no label', () => {
    const out = parseEdgeLine('A --> B');
    expect(out).toEqual({ fromNodeId: 'A', toNodeId: 'B', kind: 'solid', label: '' });
  });

  test('parses a dotted edge', () => {
    expect(parseEdgeLine('A -.-> B').kind).toBe('dotted');
  });

  test('parses a thick edge', () => {
    expect(parseEdgeLine('A ==> B').kind).toBe('thick');
  });

  test('parses edge with label after arrow', () => {
    const out = parseEdgeLine('A -->|yes| B');
    expect(out).toMatchObject({ fromNodeId: 'A', toNodeId: 'B', kind: 'solid', label: 'yes' });
  });

  test('parses edge with label before arrow', () => {
    const out = parseEdgeLine('A |label|--> B');
    expect(out).toMatchObject({ fromNodeId: 'A', toNodeId: 'B', kind: 'solid', label: 'label' });
  });

  test('returns null for non-edge content', () => {
    expect(parseEdgeLine('A[hello]')).toBeNull();
  });

  test('EDGE_FROM_ARROW is solid / dotted / thick', () => {
    expect(Object.keys(EDGE_FROM_ARROW).sort()).toEqual(['-->', '-.->', '==>'].sort());
  });
});

describe('parseNodeDeclaration', () => {
  test('process shape (rectangle)', () => {
    expect(parseNodeDeclaration('A[Step]')).toEqual({ id: 'A', label: 'Step', kind: 'process' });
  });

  test('decision shape (diamond)', () => {
    expect(parseNodeDeclaration('A{Valid?}')).toEqual({
      id: 'A',
      label: 'Valid?',
      kind: 'decision',
    });
  });

  test('terminator shape (stadium)', () => {
    expect(parseNodeDeclaration('A([Start])')).toEqual({
      id: 'A',
      label: 'Start',
      kind: 'terminator',
    });
  });

  test('subroutine shape (double brackets)', () => {
    expect(parseNodeDeclaration('A[[Do thing]]')).toEqual({
      id: 'A',
      label: 'Do thing',
      kind: 'subroutine',
    });
  });

  test('document shape (parallelogram)', () => {
    expect(parseNodeDeclaration('A[/Report/]')).toEqual({
      id: 'A',
      label: 'Report',
      kind: 'document',
    });
  });

  test('unescapes quotes and newlines in labels', () => {
    expect(parseNodeDeclaration('A[he said #quot;hi#quot; \\n bye]')).toEqual({
      id: 'A',
      label: 'he said "hi" \n bye',
      kind: 'process',
    });
  });

  test('returns null for malformed input', () => {
    expect(parseNodeDeclaration('garbage')).toBeNull();
    expect(parseNodeDeclaration('')).toBeNull();
  });

  test('subroutine is not matched as process', () => {
    // Regression: `[[Do thing]]` must not fall through to process `[...]`
    // by matching the leading `[` and trailing `]`.
    const r = parseNodeDeclaration('A[[Do thing]]');
    expect(r.kind).toBe('subroutine');
  });
});

describe('fromMermaid', () => {
  test('parses a minimal flowchart', () => {
    const src = `flowchart TD
A[Step 1]
B[Step 2]
A --> B`;
    const graph = fromMermaid(src);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.nodes[0]).toMatchObject({ kind: 'process', label: 'Step 1' });
    expect(graph.nodes[1]).toMatchObject({ kind: 'process', label: 'Step 2' });
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]).toMatchObject({
      fromNodeId: graph.nodes[0].id,
      toNodeId: graph.nodes[1].id,
      kind: 'solid',
    });
  });

  test('parses mixed shapes', () => {
    const src = `flowchart TD
A([Start])
B{Valid?}
C[Process]
C --> B
B -->|yes| A`;
    const graph = fromMermaid(src);
    expect(graph.nodes).toHaveLength(3);
    expect(graph.nodes.find((n) => n.kind === 'terminator')).toBeTruthy();
    expect(graph.nodes.find((n) => n.kind === 'decision')).toBeTruthy();
    expect(graph.nodes.find((n) => n.kind === 'process')).toBeTruthy();
    expect(graph.edges).toHaveLength(2);
  });

  test('handles inline edges without explicit node declarations', () => {
    // Some users write the edge in one line with implicit source/target.
    // fromMermaid auto-creates the missing nodes.
    const src = `flowchart TD
A --> B`;
    const graph = fromMermaid(src);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.edges).toHaveLength(1);
  });

  test('skips the flowchart header line', () => {
    const graph = fromMermaid('flowchart TD\nA[Step]');
    expect(graph.nodes).toHaveLength(1);
  });

  test('skips comment lines (%%)', () => {
    const src = `flowchart TD
%% this is a comment
A[Step]`;
    const graph = fromMermaid(src);
    expect(graph.nodes).toHaveLength(1);
  });

  test('handles dotted and thick edges', () => {
    const src = `flowchart TD
A -.-> B
C ==> D`;
    expect(fromMermaid(src).edges.find((e) => e.kind === 'dotted')).toBeTruthy();
    expect(fromMermaid(src).edges.find((e) => e.kind === 'thick')).toBeTruthy();
  });

  test('returns empty graph for empty source', () => {
    expect(fromMermaid('')).toEqual({ nodes: [], edges: [] });
  });

  test('returns empty graph for non-string', () => {
    expect(fromMermaid(null)).toEqual({ nodes: [], edges: [] });
    expect(fromMermaid(undefined)).toEqual({ nodes: [], edges: [] });
  });
});

describe('fromMermaid — visual fidelity', () => {
  test('applies style lines using flow-model field names', () => {
    const graph = fromMermaid(`flowchart TD
A[Step]
style A fill:#ABC,stroke:#00FF00,color:#F00,stroke-width:2px,font-size:14`);
    expect(graph.nodes[0]).toMatchObject({
      label: 'Step',
      fillColor: '#aabbcc',
      strokeColor: '#00ff00',
      fontColor: '#ff0000',
      strokeWidth: 2,
      fontSize: 14,
    });
  });

  test('style line before declaration creates placeholder then merges', () => {
    const graph = fromMermaid(`flowchart TD
style A fill:#ff0000
A[Later]`);
    expect(graph.nodes).toHaveLength(1);
    expect(graph.nodes[0]).toMatchObject({
      label: 'Later',
      kind: 'process',
      fillColor: '#ff0000',
    });
  });

  test('ignores invalid colour values in style lines', () => {
    const graph = fromMermaid(`flowchart TD
A[Step]
style A fill:red,stroke:#12,color:#12345`);
    expect(graph.nodes[0].fillColor).toBeUndefined();
    expect(graph.nodes[0].strokeColor).toBeUndefined();
    expect(graph.nodes[0].fontColor).toBeUndefined();
  });

  test('applies classDef styles via class lines including edge-created nodes', () => {
    const graph = fromMermaid(`flowchart TD
classDef warn fill:#F00,stroke:#00ff00,color:#0000ff,stroke-width:2px,width:140;
A --> B
class A, B warn`);
    expect(graph.nodes).toHaveLength(2);
    for (const node of graph.nodes) {
      expect(node).toMatchObject({
        fillColor: '#ff0000',
        strokeColor: '#00ff00',
        fontColor: '#0000ff',
        strokeWidth: 2,
        width: 140,
      });
    }
  });

  test('class line before classDef and node declaration still applies', () => {
    const graph = fromMermaid(`flowchart TD
class A highlight
classDef highlight fill:#123456
A[Late]`);
    expect(graph.nodes).toHaveLength(1);
    expect(graph.nodes[0]).toMatchObject({ label: 'Late', fillColor: '#123456' });
  });

  test('applies linkStyle stroke colour to edges at those indices', () => {
    const graph = fromMermaid(`flowchart TD
A[One]
B[Two]
C[Three]
A --> B
B --> C
linkStyle 1 stroke:#F00`);
    expect(graph.edges).toHaveLength(2);
    expect(graph.edges[0].strokeColor).toBeUndefined();
    expect(graph.edges[1].strokeColor).toBe('#ff0000');

    const graph2 = fromMermaid(`flowchart TD
A[One]
B[Two]
A --> B
A -->|again| B
linkStyle 0,1 stroke:#0F0`);
    expect(graph2.edges[0].strokeColor).toBe('#00ff00');
    expect(graph2.edges[1].strokeColor).toBe('#00ff00');
  });

  test('ignores subgraph/end lines without creating subgraph nodes', () => {
    const src = `flowchart TD
subgraph Group
  A[One]
  B[Two]
end
subgraph [Title]
  A --> B
end`;
    const graph = fromMermaid(src);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.nodes.map((n) => n.label)).toEqual(['One', 'Two']);
    expect(graph.edges).toHaveLength(1);
    expect(graph.nodes.find((n) => n.id.includes('subgraph'))).toBeUndefined();
  });

  test('parses ci:meta comment dimensions', () => {
    const graph = fromMermaid(`flowchart TD
A[Step]
B[Other]
%% ci:meta id=A,width=120,height=60`);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.nodes[0]).toMatchObject({ width: 120, height: 60 });
    expect(graph.nodes[1].width).toBeUndefined();
  });

  test('ignores prototype-polluting ids and style keys safely', () => {
    const graph = fromMermaid(`flowchart TD
__proto__[Bad]
classDef __proto__ fill:#ff0000
class __proto__ __proto__
style __proto__ __proto__:polluted,fill:#00ff00
style A constructor:evil
A[Good]`);
    expect({}.polluted).toBeUndefined();
    expect({}.fillColor).toBeUndefined();
    expect(Object.prototype.fillColor).toBeUndefined();
    expect(Object.prototype.polluted).toBeUndefined();
    const bad = graph.nodes.find((n) => n.label === 'Bad');
    expect(bad).toBeTruthy();
    expect(bad.fillColor).toBe('#00ff00');
    expect(graph.nodes.find((n) => n.label === 'Good')).toBeTruthy();
  });
});

describe('flowchart-mermaid: roundtrip', () => {
  test('model → toMermaid → fromMermaid preserves kinds, labels, edge kinds, colours, dimensions', () => {
    const model = {
      nodes: [
        {
          id: 'n1',
          kind: 'terminator',
          label: 'Start [here] | "now"',
          fillColor: '#AABBCC',
          strokeColor: '#112233',
          fontColor: '#445566',
          width: 120,
          height: 60,
        },
        {
          id: 'n2',
          kind: 'decision',
          label: 'Valid?',
          fillColor: '#ffffff',
          strokeColor: '#00ff00',
        },
        { id: 'n3', kind: 'document', label: 'Report', width: 200, height: 80 },
      ],
      edges: [
        {
          id: 'e1',
          fromNodeId: 'n1',
          toNodeId: 'n2',
          kind: 'dotted',
          label: 'yes | no [x]',
          strokeColor: '#FF0000',
        },
        {
          id: 'e2',
          fromNodeId: 'n2',
          toNodeId: 'n3',
          kind: 'thick',
          label: 'line1\nline2',
        },
      ],
    };
    const graph = fromMermaid(toMermaid(model));
    expect(graph.nodes).toHaveLength(3);
    expect(graph.nodes[0]).toMatchObject({
      kind: 'terminator',
      label: 'Start [here] | "now"',
      fillColor: '#aabbcc',
      strokeColor: '#112233',
      fontColor: '#445566',
      width: 120,
      height: 60,
    });
    expect(graph.nodes[1]).toMatchObject({
      kind: 'decision',
      label: 'Valid?',
      strokeColor: '#00ff00',
    });
    // Default fill is omitted from Mermaid output, so it is not re-applied.
    expect(graph.nodes[1].fillColor).toBeUndefined();
    expect(graph.nodes[2]).toMatchObject({
      kind: 'document',
      label: 'Report',
      width: 200,
      height: 80,
    });
    expect(graph.edges).toHaveLength(2);
    expect(graph.edges[0]).toMatchObject({
      kind: 'dotted',
      label: 'yes | no [x]',
      strokeColor: '#ff0000',
    });
    expect(graph.edges[0].fromNodeId).toBe(graph.nodes[0].id);
    expect(graph.edges[0].toNodeId).toBe(graph.nodes[1].id);
    expect(graph.edges[1]).toMatchObject({
      kind: 'thick',
      label: 'line1\nline2',
    });
  });
});

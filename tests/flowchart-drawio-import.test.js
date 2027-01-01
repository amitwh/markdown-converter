/**
 * @jest-environment node
 *
 * Draw.io (diagrams.net) XML → flow model parser.
 */

const { fromDrawio, isDrawioXml } = require('../src/flowchart/flowchart-drawio-import');
const { normalizeIds, linearChain } = require('./fixtures/flowchart-snapshots');

const COMPRESSED_ERROR =
  'Compressed Draw.io diagrams are not supported — save with Compression disabled.';

function wrapCells(cells) {
  return `<mxfile host="app.diagrams.net"><diagram name="Page-1"><mxGraphModel><root>
    <mxCell id="0"/><mxCell id="1" parent="0"/>
    ${cells}
  </root></mxGraphModel></diagram></mxfile>`;
}

function vertex(id, value, style, geometry) {
  return `<mxCell id="${id}" value="${value}" style="${style}" vertex="1" parent="1">${geometry}</mxCell>`;
}

describe('isDrawioXml', () => {
  test('accepts mxfile, mxGraphModel and bare mxCell input', () => {
    expect(isDrawioXml('<mxfile><diagram name="Page-1"></diagram></mxfile>')).toBe(true);
    expect(isDrawioXml('<mxGraphModel><root></root></mxGraphModel>')).toBe(true);
    expect(isDrawioXml('<mxCell id="2" vertex="1"/>')).toBe(true);
  });

  test('rejects non-strings, empty and unrelated text', () => {
    expect(isDrawioXml('')).toBe(false);
    expect(isDrawioXml('   \n ')).toBe(false);
    expect(isDrawioXml(null)).toBe(false);
    expect(isDrawioXml(undefined)).toBe(false);
    expect(isDrawioXml(123)).toBe(false);
    expect(isDrawioXml({})).toBe(false);
    expect(isDrawioXml('flowchart TD\nA --> B')).toBe(false);
    expect(isDrawioXml('some <mxfilesque> text')).toBe(false);
  });
});

describe('fromDrawio: mxfile basics', () => {
  test('parses the documented mxfile example: nodes, kinds, geometry, edges', () => {
    const xml = wrapCells(`
      <mxCell id="2" value="Start" style="ellipse;whiteSpace=wrap;html=1;" vertex="1" parent="1">
        <mxGeometry x="40" y="40" width="120" height="60" as="geometry"/>
      </mxCell>
      <mxCell id="3" value="Process" style="rounded=0;whiteSpace=wrap;html=1;" vertex="1" parent="1">
        <mxGeometry x="40" y="140" width="120" height="60" as="geometry"/>
      </mxCell>
      <mxCell id="4" value="Yes" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="2" target="3">
        <mxGeometry relative="1" as="geometry"/>
      </mxCell>
    `);
    const graph = fromDrawio(xml);

    expect(graph.errors).toEqual([]);
    expect(graph.nodes).toEqual([
      {
        id: 'n_2',
        kind: 'terminator',
        label: 'Start',
        x: 40,
        y: 40,
        width: 120,
        height: 60,
      },
      {
        id: 'n_3',
        kind: 'process',
        label: 'Process',
        x: 40,
        y: 140,
        width: 120,
        height: 60,
      },
    ]);
    expect(graph.edges).toEqual([
      {
        id: 'e_4',
        fromNodeId: 'n_2',
        toNodeId: 'n_3',
        kind: 'solid',
        label: 'Yes',
      },
    ]);
  });

  test('parses an uncompressed <mxGraphModel> without mxfile/diagram wrapper', () => {
    const xml = `<mxGraphModel><root>
      <mxCell id="0"/>
      <mxCell id="1" parent="0"/>
      <mxCell id="2" value="Only" style="rounded=0;" vertex="1" parent="1">
        <mxGeometry x="10" y="20" width="80" height="40" as="geometry"/>
      </mxCell>
    </root></mxGraphModel>`;
    const graph = fromDrawio(xml);

    expect(graph.errors).toEqual([]);
    expect(graph.nodes).toHaveLength(1);
    expect(graph.nodes[0]).toMatchObject({
      id: 'n_2',
      kind: 'process',
      label: 'Only',
      x: 10,
      y: 20,
      width: 80,
      height: 40,
    });
  });

  test('handles arbitrary attribute order, paired geometry tags and self-closing cells', () => {
    const xml = wrapCells(`
      <mxCell parent="1" style="ellipse;" vertex="1" value="Start" id="2">
        <mxGeometry as="geometry" height="70" width="110" y="15" x="25"></mxGeometry>
      </mxCell>
      <mxCell id="3" value="Next" vertex="1" parent="1" style="rounded=0;">
        <mxGeometry x="200" y="15" width="110" height="70"/>
      </mxCell>
      <mxCell edge="1" target="3" source="2" parent="1" id="4" value="go" style="edgeStyle=orthogonalEdgeStyle;"/>
    `);
    const graph = fromDrawio(xml);

    expect(graph.errors).toEqual([]);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.nodes[0]).toMatchObject({ id: 'n_2', x: 25, y: 15, width: 110, height: 70 });
    expect(graph.nodes[1]).toMatchObject({ id: 'n_3', x: 200, y: 15, width: 110, height: 70 });
    expect(graph.edges).toEqual([
      { id: 'e_4', fromNodeId: 'n_2', toNodeId: 'n_3', kind: 'solid', label: 'go' },
    ]);
  });

  test('treats a geometry cell without vertex/edge attributes as a vertex', () => {
    const xml = wrapCells(`
      <mxCell id="2" value="Implicit" style="rounded=0;" parent="1">
        <mxGeometry x="12" y="14" width="90" height="45" as="geometry"/>
      </mxCell>
    `);
    const graph = fromDrawio(xml);

    expect(graph.errors).toEqual([]);
    expect(graph.nodes).toEqual([
      {
        id: 'n_2',
        kind: 'process',
        label: 'Implicit',
        x: 12,
        y: 14,
        width: 90,
        height: 45,
      },
    ]);
  });

  test('ignores comments and processing instructions that contain mxCell markup', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <mxfile>
        <!-- <mxCell id="fake" value="Fake" style="rhombus;" vertex="1" parent="1">
          <mxGeometry x="0" y="0" width="10" height="10" as="geometry"/>
        </mxCell> -->
        <diagram name="Page-1">
          <mxGraphModel><root>
            <mxCell id="0"/>
            <mxCell id="1" parent="0"/>
            <mxCell id="2" value="Real" style="rounded=0;" vertex="1" parent="1">
              <mxGeometry x="1" y="2" width="3" height="4" as="geometry"/>
            </mxCell>
          </root></mxGraphModel>
        </diagram>
      </mxfile>`;
    const graph = fromDrawio(xml);

    expect(graph.errors).toEqual([]);
    expect(graph.nodes).toHaveLength(1);
    expect(graph.nodes[0]).toMatchObject({ id: 'n_2', label: 'Real' });
  });
});

describe('fromDrawio: labels and entities', () => {
  test('decodes XML entities in value attributes, including numeric &#10; newlines', () => {
    const xml = wrapCells(
      vertex(
        '2',
        'A &amp; B &lt; C &gt; D &quot;E&quot; &#39;F&#39; &#10;G',
        'rounded=0;',
        '<mxGeometry x="0" y="0" width="120" height="60"/>'
      )
    );
    const graph = fromDrawio(xml);

    expect(graph.errors).toEqual([]);
    expect(graph.nodes[0].label).toBe('A & B < C > D "E" \'F\' \nG');
  });

  test('strips HTML tags and converts <br> and &nbsp; when html=1', () => {
    const xml = wrapCells(
      vertex(
        '2',
        '&lt;b&gt;Hello&lt;/b&gt;&lt;br&gt;World&amp;nbsp;!',
        'rounded=0;whiteSpace=wrap;html=1;',
        '<mxGeometry x="0" y="0" width="120" height="60"/>'
      )
    );
    const graph = fromDrawio(xml);

    expect(graph.nodes[0].label).toBe('Hello\nWorld !');
  });

  test('converts HTML paragraphs/divs to newlines and handles raw <br> in attribute', () => {
    const xml = wrapCells(`
      <mxCell id="2" value="&lt;p&gt;First&lt;/p&gt;&lt;p&gt;Second&lt;/p&gt;" style="text;html=1;" vertex="1" parent="1">
        <mxGeometry x="0" y="0" width="120" height="60"/>
      </mxCell>
      <mxCell id="3" value="Raw<br>Break" style="rounded=0;html=1;" vertex="1" parent="1">
        <mxGeometry x="0" y="80" width="120" height="60"/>
      </mxCell>
    `);
    const graph = fromDrawio(xml);

    expect(graph.nodes[0].label).toBe('First\nSecond');
    expect(graph.nodes[1].label).toBe('Raw\nBreak');
  });

  test('keeps HTML-looking text literal when html=1 is absent', () => {
    const xml = wrapCells(
      vertex(
        '2',
        '&lt;b&gt;Keep&lt;/b&gt;',
        'rounded=0;whiteSpace=wrap;',
        '<mxGeometry x="0" y="0" width="120" height="60"/>'
      )
    );
    const graph = fromDrawio(xml);

    expect(graph.nodes[0].label).toBe('<b>Keep</b>');
  });

  test('preserves internal newlines and trims outer whitespace', () => {
    const xml = wrapCells(
      vertex(
        '2',
        '  Line 1&#10;Line 2&#10;Line 3  ',
        'rounded=0;',
        '<mxGeometry x="0" y="0" width="120" height="60"/>'
      )
    );
    const graph = fromDrawio(xml);

    expect(graph.nodes[0].label).toBe('Line 1\nLine 2\nLine 3');
  });
});

describe('fromDrawio: style → node kind mapping', () => {
  test('maps ellipse, double ellipse and terminator shapes to terminator', () => {
    const graph = fromDrawio(
      wrapCells(`
        ${vertex('2', 'A', 'ellipse;whiteSpace=wrap;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
        ${vertex('3', 'B', 'shape=doubleEllipse;whiteSpace=wrap;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
        ${vertex('4', 'C', 'terminator;whiteSpace=wrap;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
      `)
    );
    expect(graph.nodes.map((n) => n.kind)).toEqual(['terminator', 'terminator', 'terminator']);
  });

  test('maps rhombus, diamond and decision shapes to decision', () => {
    const graph = fromDrawio(
      wrapCells(`
        ${vertex('2', 'A', 'rhombus;whiteSpace=wrap;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
        ${vertex('3', 'B', 'shape=rhombus;whiteSpace=wrap;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
        ${vertex('4', 'C', 'decision;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
      `)
    );
    expect(graph.nodes.map((n) => n.kind)).toEqual(['decision', 'decision', 'decision']);
  });

  test('maps document shapes to document', () => {
    const graph = fromDrawio(
      wrapCells(`
        ${vertex('2', 'A', 'shape=document;whiteSpace=wrap;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
        ${vertex('3', 'B', 'document;whiteSpace=wrap;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
      `)
    );
    expect(graph.nodes.map((n) => n.kind)).toEqual(['document', 'document']);
  });

  test('maps process/subroutine/predefined-process shapes to subroutine', () => {
    const graph = fromDrawio(
      wrapCells(`
        ${vertex('2', 'A', 'shape=process;whiteSpace=wrap;html=1;backgroundOutline=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
        ${vertex('3', 'B', 'process;whiteSpace=wrap;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
        ${vertex('4', 'C', 'subroutine;whiteSpace=wrap;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
        ${vertex('5', 'D', 'shape=predefinedProcess;whiteSpace=wrap;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
      `)
    );
    expect(graph.nodes.map((n) => n.kind)).toEqual([
      'subroutine',
      'subroutine',
      'subroutine',
      'subroutine',
    ]);
  });

  test('maps rounded rectangles, plain rectangles and unknown shapes to process', () => {
    const graph = fromDrawio(
      wrapCells(`
        ${vertex('2', 'A', 'rounded=1;whiteSpace=wrap;html=1;arcSize=10;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
        ${vertex('3', 'B', 'rounded=0;whiteSpace=wrap;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
        ${vertex('4', 'C', 'shape=cloud;whiteSpace=wrap;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
        ${vertex('5', 'D', 'text;html=1;', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
        ${vertex('6', 'E', 'rhombus', '<mxGeometry x="0" y="0" width="10" height="10"/>')}
      `)
    );
    expect(graph.nodes.map((n) => n.kind)).toEqual([
      'process',
      'process',
      'process',
      'process',
      'decision',
    ]);
  });

  test('extracts fillColor, strokeColor, fontColor and fontSize style properties', () => {
    const graph = fromDrawio(
      wrapCells(
        vertex(
          '2',
          'Styled',
          'rounded=1;whiteSpace=wrap;html=1;fillColor=#FFE6CC;strokeColor=#ABC;fontColor=#FF0000;fontSize=14;',
          '<mxGeometry x="0" y="0" width="120" height="60"/>'
        )
      )
    );
    expect(graph.nodes[0]).toMatchObject({
      kind: 'process',
      fillColor: '#ffe6cc',
      strokeColor: '#aabbcc',
      fontColor: '#ff0000',
      fontSize: 14,
    });
  });

  test('handles fillColor=none and ignores invalid colours and font sizes', () => {
    const graph = fromDrawio(
      wrapCells(`
        ${vertex(
          '2',
          'Transparent',
          'rounded=0;fillColor=none;strokeColor=not-a-color;fontColor=red;fontSize=lots;',
          '<mxGeometry x="0" y="0" width="120" height="60"/>'
        )}
        ${vertex(
          '3',
          'Invalid',
          'rounded=0;fillColor=#12;strokeColor=;fontColor=#gggggg;fontSize=0;',
          '<mxGeometry x="0" y="0" width="120" height="60"/>'
        )}
      `)
    );

    expect(graph.nodes[0].fillColor).toBe('none');
    expect(graph.nodes[0]).not.toHaveProperty('strokeColor');
    expect(graph.nodes[0]).not.toHaveProperty('fontColor');
    expect(graph.nodes[0]).not.toHaveProperty('fontSize');

    expect(graph.nodes[1]).not.toHaveProperty('fillColor');
    expect(graph.nodes[1]).not.toHaveProperty('strokeColor');
    expect(graph.nodes[1]).not.toHaveProperty('fontColor');
    expect(graph.nodes[1]).not.toHaveProperty('fontSize');
  });
});

describe('fromDrawio: geometry and layout', () => {
  test('uses default size and deterministic grid positions when geometry is absent', () => {
    const graph = fromDrawio(
      wrapCells(`
        <mxCell id="2" value="One" style="rounded=0;" vertex="1" parent="1"/>
        <mxCell id="3" value="Two" style="rounded=0;" vertex="1" parent="1"/>
        <mxCell id="4" value="Three" style="rounded=0;" vertex="1" parent="1"/>
        <mxCell id="5" value="Four" style="rounded=0;" vertex="1" parent="1"/>
        <mxCell id="6" value="Five" style="rounded=0;" vertex="1" parent="1"/>
        <mxCell id="7" value="Six" style="rounded=0;" vertex="1" parent="1"/>
        <mxCell id="8" value="Seven" style="rounded=0;" vertex="1" parent="1"/>
      `)
    );

    expect(graph.nodes).toHaveLength(7);
    expect(graph.nodes[0]).toMatchObject({ x: 40, y: 40, width: 120, height: 60 });
    expect(graph.nodes[1]).toMatchObject({ x: 200, y: 40, width: 120, height: 60 });
    expect(graph.nodes[5]).toMatchObject({ x: 40, y: 140, width: 120, height: 60 });
    expect(graph.nodes[6]).toMatchObject({ x: 200, y: 140, width: 120, height: 60 });
  });

  test('falls back to width/height defaults for invalid geometry values and allows negative x/y', () => {
    const graph = fromDrawio(
      wrapCells(`
        <mxCell id="2" value="Neg" style="rounded=0;" vertex="1" parent="1">
          <mxGeometry x="-20" y="-30" width="0" height="bad" as="geometry"/>
        </mxCell>
        <mxCell id="3" value="Partial" style="rounded=0;" vertex="1" parent="1">
          <mxGeometry x="100" as="geometry"/>
        </mxCell>
      `)
    );

    expect(graph.nodes[0]).toMatchObject({ x: -20, y: -30, width: 120, height: 60 });
    expect(graph.nodes[1]).toMatchObject({ x: 100, y: 0, width: 120, height: 60 });
  });
});

describe('fromDrawio: edges', () => {
  test('maps dashed, thick and solid edge styles', () => {
    const graph = fromDrawio(
      wrapCells(`
        ${vertex('2', 'A', 'rounded=0;', '<mxGeometry x="0" y="0" width="100" height="50"/>')}
        ${vertex('3', 'B', 'rounded=0;', '<mxGeometry x="0" y="100" width="100" height="50"/>')}
        <mxCell id="e1" style="dashed=1;strokeWidth=3;" edge="1" parent="1" source="2" target="3"/>
        <mxCell id="e2" style="strokeWidth=3;" edge="1" parent="1" source="2" target="3"/>
        <mxCell id="e3" style="strokeWidth=2.5;" edge="1" parent="1" source="3" target="2"/>
        <mxCell id="e4" style="strokeWidth=2;" edge="1" parent="1" source="2" target="3"/>
        <mxCell id="e5" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="3" target="2"/>
      `)
    );

    expect(graph.edges.map((e) => e.kind)).toEqual(['dotted', 'thick', 'thick', 'solid', 'solid']);
    expect(graph.edges.map((e) => e.id)).toEqual(['e_e1', 'e_e2', 'e_e3', 'e_e4', 'e_e5']);
  });

  test('keeps edge labels (HTML stripped when html=1) and valid strokeColor', () => {
    const graph = fromDrawio(
      wrapCells(`
        ${vertex('2', 'A', 'rounded=0;', '<mxGeometry x="0" y="0" width="100" height="50"/>')}
        ${vertex('3', 'B', 'rounded=0;', '<mxGeometry x="0" y="100" width="100" height="50"/>')}
        <mxCell id="4" value="&lt;b&gt;Yes&lt;/b&gt;&amp;nbsp;!" style="edgeStyle=orthogonalEdgeStyle;html=1;dashed=1;strokeColor=#00FF00;" edge="1" parent="1" source="2" target="3"/>
        <mxCell id="5" value="No" style="edgeStyle=orthogonalEdgeStyle;strokeColor=bogus;" edge="1" parent="1" source="3" target="2"/>
      `)
    );

    expect(graph.edges[0]).toEqual({
      id: 'e_4',
      fromNodeId: 'n_2',
      toNodeId: 'n_3',
      kind: 'dotted',
      label: 'Yes !',
      strokeColor: '#00ff00',
    });
    expect(graph.edges[1]).toEqual({
      id: 'e_5',
      fromNodeId: 'n_3',
      toNodeId: 'n_2',
      kind: 'solid',
      label: 'No',
    });
    expect(graph.edges[1]).not.toHaveProperty('strokeColor');
  });

  test('skips edges missing source or target attributes', () => {
    const graph = fromDrawio(
      wrapCells(`
        ${vertex('2', 'A', 'rounded=0;', '<mxGeometry x="0" y="0" width="100" height="50"/>')}
        <mxCell id="e1" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="2"/>
        <mxCell id="e2" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" target="2"/>
        <mxCell id="e3" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1"/>
        <mxCell id="e4" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="" target="2"/>
      `)
    );

    expect(graph.errors).toEqual([]);
    expect(graph.nodes).toHaveLength(1);
    expect(graph.edges).toEqual([]);
  });

  test('creates placeholder process nodes for dangling source/target references', () => {
    const graph = fromDrawio(
      wrapCells(`
        ${vertex('2', 'Start', 'ellipse;', '<mxGeometry x="40" y="40" width="120" height="60"/>')}
        <mxCell id="e1" value="next" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="2" target="99"/>
        <mxCell id="e2" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="42" target="2"/>
      `)
    );

    expect(graph.errors).toEqual([]);
    expect(graph.nodes).toHaveLength(3);
    const placeholder = graph.nodes.find((n) => n.id === 'n_99');
    expect(placeholder).toEqual({
      id: 'n_99',
      kind: 'process',
      label: '',
      x: 200,
      y: 40,
      width: 120,
      height: 60,
    });
    expect(graph.nodes.find((n) => n.id === 'n_42')).toMatchObject({
      kind: 'process',
      label: '',
      x: 360,
      y: 40,
      width: 120,
      height: 60,
    });
    expect(graph.edges).toEqual([
      { id: 'e_e1', fromNodeId: 'n_2', toNodeId: 'n_99', kind: 'solid', label: 'next' },
      { id: 'e_e2', fromNodeId: 'n_42', toNodeId: 'n_2', kind: 'solid', label: '' },
    ]);
  });

  test('resolves edges that appear before their vertex declarations in document order', () => {
    const graph = fromDrawio(
      wrapCells(`
        <mxCell id="e1" value="first" edge="1" parent="1" source="2" target="3">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
        ${vertex('2', 'A', 'rounded=0;', '<mxGeometry x="10" y="10" width="100" height="50"/>')}
        ${vertex('3', 'B', 'rounded=0;', '<mxGeometry x="10" y="110" width="100" height="50"/>')}
      `)
    );

    expect(graph.nodes.map((n) => n.id)).toEqual(['n_2', 'n_3']);
    expect(graph.edges).toEqual([
      { id: 'e_e1', fromNodeId: 'n_2', toNodeId: 'n_3', kind: 'solid', label: 'first' },
    ]);
  });

  test('skips edges that reference layers or other edges', () => {
    const graph = fromDrawio(
      wrapCells(`
        ${vertex('2', 'A', 'rounded=0;', '<mxGeometry x="0" y="0" width="100" height="50"/>')}
        ${vertex('3', 'B', 'rounded=0;', '<mxGeometry x="0" y="100" width="100" height="50"/>')}
        <mxCell id="e1" edge="1" parent="1" source="2" target="3"/>
        <mxCell id="e2" edge="1" parent="1" source="e1" target="3"/>
        <mxCell id="e3" edge="1" parent="1" source="1" target="3"/>
        <mxCell id="e4" edge="1" parent="1" source="2" target="0"/>
      `)
    );

    expect(graph.nodes.map((n) => n.id)).toEqual(['n_2', 'n_3']);
    expect(graph.edges.map((e) => e.id)).toEqual(['e_e1']);
  });

  test('generates deterministic ids for vertices and edges without cell ids', () => {
    const graph = fromDrawio(
      wrapCells(`
        <mxCell value="No id" style="rounded=0;" vertex="1" parent="1">
          <mxGeometry x="0" y="0" width="100" height="50"/>
        </mxCell>
        <mxCell value="Link" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="1" target="1"/>
      `)
    );

    expect(graph.nodes[0].id).toBe('n_auto_1');
    // Edge referencing layer id 1 is skipped; add a valid id-less edge below.
    expect(graph.edges).toEqual([]);

    const withValidEdge = fromDrawio(
      wrapCells(`
        <mxCell id="2" value="A" style="rounded=0;" vertex="1" parent="1">
          <mxGeometry x="0" y="0" width="100" height="50"/>
        </mxCell>
        <mxCell id="3" value="B" style="rounded=0;" vertex="1" parent="1">
          <mxGeometry x="0" y="100" width="100" height="50"/>
        </mxCell>
        <mxCell value="Link" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="2" target="3"/>
      `)
    );

    expect(withValidEdge.edges).toHaveLength(1);
    expect(withValidEdge.edges[0].id).toBe('e_auto_1');
  });
});

describe('fromDrawio: ignored cells', () => {
  test('ignores layer cells (ids 0/1), groups and edge-label child cells', () => {
    const graph = fromDrawio(
      wrapCells(`
        <mxCell id="g1" value="Group" style="group;" vertex="1" parent="1">
          <mxGeometry x="0" y="0" width="200" height="200" as="geometry"/>
        </mxCell>
        <mxCell id="2" value="Inside group" style="rounded=0;" vertex="1" parent="g1">
          <mxGeometry x="20" y="20" width="100" height="50" as="geometry"/>
        </mxCell>
        <mxCell id="3" value="Other" style="rounded=0;" vertex="1" parent="1">
          <mxGeometry x="250" y="20" width="100" height="50" as="geometry"/>
        </mxCell>
        <mxCell id="4" value="Link" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="2" target="3"/>
        <mxCell id="5" value="Edge label" style="edgeLabel;html=1;" vertex="1" connectable="0" parent="4">
          <mxGeometry x="-0.2" relative="1" as="geometry"/>
        </mxCell>
      `)
    );

    expect(graph.errors).toEqual([]);
    expect(graph.nodes.map((n) => n.id)).toEqual(['n_2', 'n_3']);
    expect(graph.nodes.map((n) => n.label)).toEqual(['Inside group', 'Other']);
    expect(graph.edges).toEqual([
      { id: 'e_4', fromNodeId: 'n_2', toNodeId: 'n_3', kind: 'solid', label: 'Link' },
    ]);
  });
});

describe('fromDrawio: errors and robustness', () => {
  test('returns empty graph plus errors for empty or whitespace input', () => {
    for (const input of ['', '   \n\t  ']) {
      const result = fromDrawio(input);
      expect(result.nodes).toEqual([]);
      expect(result.edges).toEqual([]);
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });

  test('returns errors and never throws for non-string input', () => {
    for (const input of [null, undefined, 42, {}, []]) {
      const result = fromDrawio(input);
      expect(result.nodes).toEqual([]);
      expect(result.edges).toEqual([]);
      expect(result.errors).toHaveLength(1);
    }
  });

  test('reports an error for XML with no mxCell elements', () => {
    const emptyModel =
      '<mxfile><diagram name="Page-1"><mxGraphModel><root></root></mxGraphModel></diagram></mxfile>';
    const result = fromDrawio(emptyModel);
    expect(result.nodes).toEqual([]);
    expect(result.edges).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/mxCell/i);
  });

  test('handles malformed or unterminated XML without throwing', () => {
    const cases = [
      'not xml at all',
      '<mxfile><diagram name="Page-1"><mxGraphModel><root><mxCell id="2" vertex="1"',
      '<mxCell',
      '<mxfile><mxCell',
      '<<<<>>>>',
    ];
    for (const input of cases) {
      let result;
      expect(() => {
        result = fromDrawio(input);
      }).not.toThrow();
      expect(Array.isArray(result.nodes)).toBe(true);
      expect(Array.isArray(result.edges)).toBe(true);
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });

  test('detects compressed Draw.io diagrams and reports the documented error', () => {
    const compressed = `<mxfile host="app.diagrams.net" compressed="true">
      <diagram id="abc" name="Page-1">7VZNb5tAEP01SNVDJQ7mYIzxA0MMOHYpVbISCVXVS5RgHBbLGLzGxHj89R3bCUmTpmqkHqr2AHZmdnZ23ps3s3PqN</diagram>
    </mxfile>`;
    expect(isDrawioXml(compressed)).toBe(true);
    const result = fromDrawio(compressed);
    expect(result).toEqual({ nodes: [], edges: [], errors: [COMPRESSED_ERROR] });
  });

  test('does not flag an uncompressed diagram wrapper as compressed', () => {
    const result = fromDrawio(
      wrapCells(
        vertex('2', 'Plain', 'rounded=0;', '<mxGeometry x="0" y="0" width="100" height="50"/>')
      )
    );
    expect(result.errors).toEqual([]);
    expect(result.nodes).toHaveLength(1);
  });
});

describe('fromDrawio: id safety', () => {
  test('renames prototype-pollution cell ids and neutralises dangerous style keys', () => {
    const xml = wrapCells(`
      <mxCell id="__proto__" value="Polluter" style="__proto__=polluted;rounded=0;fillColor=#123456;" vertex="1" parent="1">
        <mxGeometry x="0" y="0" width="100" height="50"/>
      </mxCell>
      <mxCell id="constructor" value="Target" style="rounded=0;" vertex="1" parent="1">
        <mxGeometry x="0" y="100" width="100" height="50"/>
      </mxCell>
      <mxCell id="e1" value="Link" edge="1" parent="1" source="__proto__" target="constructor"/>
      <mxCell id="e2" value="Bad" edge="1" parent="1" source="__proto__" target="prototype"/>
    `);

    const graph = fromDrawio(xml);

    expect(graph.errors).toEqual([]);
    expect({}.polluted).toBeUndefined();
    expect(Object.prototype.polluted).toBeUndefined();
    expect(graph.nodes.map((n) => n.id)).toEqual([
      'n_proto',
      'n_cell_constructor',
      'n_cell_prototype',
    ]);
    expect(graph.nodes.map((n) => n.label)).toEqual(['Polluter', 'Target', '']);
    expect(graph.edges).toEqual([
      {
        id: 'e_e1',
        fromNodeId: 'n_proto',
        toNodeId: 'n_cell_constructor',
        kind: 'solid',
        label: 'Link',
      },
      {
        id: 'e_e2',
        fromNodeId: 'n_proto',
        toNodeId: 'n_cell_prototype',
        kind: 'solid',
        label: 'Bad',
      },
    ]);
    expect(Object.prototype).not.toHaveProperty('fillColor');
  });

  test('de-duplicates ids that collide after sanitisation', () => {
    const graph = fromDrawio(
      wrapCells(`
        <mxCell id="a b" value="First" style="rounded=0;" vertex="1" parent="1">
          <mxGeometry x="0" y="0" width="100" height="50"/>
        </mxCell>
        <mxCell id="a_b" value="Second" style="rounded=0;" vertex="1" parent="1">
          <mxGeometry x="0" y="100" width="100" height="50"/>
        </mxCell>
      `)
    );

    expect(graph.nodes.map((n) => n.id)).toEqual(['n_a_b', 'n_a_b_2']);
    expect(graph.nodes.map((n) => n.label)).toEqual(['First', 'Second']);
  });
});

describe('fromDrawio: structural roundtrip', () => {
  test('linear chain matches the Mermaid fixture structurally', () => {
    const xml = wrapCells(`
      ${vertex('n1', 'Start', 'ellipse;whiteSpace=wrap;html=1;', '<mxGeometry x="40" y="40" width="120" height="60"/>')}
      ${vertex('n2', 'Step 1', 'rounded=1;whiteSpace=wrap;html=1;', '<mxGeometry x="40" y="140" width="120" height="60"/>')}
      ${vertex('n3', 'Step 2', 'rounded=1;whiteSpace=wrap;html=1;', '<mxGeometry x="40" y="240" width="120" height="60"/>')}
      ${vertex('n4', 'End', 'ellipse;whiteSpace=wrap;html=1;', '<mxGeometry x="40" y="340" width="120" height="60"/>')}
      <mxCell id="e1" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="n1" target="n2"/>
      <mxCell id="e2" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="n2" target="n3"/>
      <mxCell id="e3" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="n3" target="n4"/>
    `);

    const graph = fromDrawio(xml);
    expect(graph.errors).toEqual([]);
    expect(graph.nodes).toHaveLength(linearChain.nodes.length);
    expect(graph.edges).toHaveLength(linearChain.edges.length);

    const normalized = normalizeIds({ nodes: graph.nodes, edges: graph.edges });
    const expectedNodes = linearChain.nodes.map((n, i) => ({
      id: String.fromCharCode(65 + i),
      kind: n.kind,
      label: n.label,
    }));
    expect(normalized.nodes.map((n) => ({ id: n.id, kind: n.kind, label: n.label }))).toEqual(
      expectedNodes
    );
    const expectedEdges = linearChain.edges.map((e, i) => ({
      id: `e_e${i + 1}`,
      fromNodeId: String.fromCharCode(65 + i),
      toNodeId: String.fromCharCode(66 + i),
      kind: e.kind,
      label: '',
    }));
    expect(
      normalized.edges.map((e) => ({
        id: e.id,
        fromNodeId: e.fromNodeId,
        toNodeId: e.toNodeId,
        kind: e.kind,
        label: e.label,
      }))
    ).toEqual(expectedEdges);
  });

  test('decision diamond keeps branch labels and connectivity', () => {
    const xml = wrapCells(`
      ${vertex('a', 'Start', 'ellipse;', '<mxGeometry x="40" y="40" width="120" height="60"/>')}
      ${vertex('b', 'Valid?', 'rhombus;', '<mxGeometry x="40" y="140" width="120" height="80"/>')}
      ${vertex('c', 'Yes step', 'rounded=0;', '<mxGeometry x="200" y="140" width="120" height="60"/>')}
      ${vertex('d', 'No step', 'rounded=0;', '<mxGeometry x="-120" y="140" width="120" height="60"/>')}
      ${vertex('e', 'End', 'ellipse;', '<mxGeometry x="40" y="260" width="120" height="60"/>')}
      <mxCell id="e1" edge="1" parent="1" source="a" target="b"/>
      <mxCell id="e2" value="yes" edge="1" parent="1" source="b" target="c"/>
      <mxCell id="e3" value="no" edge="1" parent="1" source="b" target="d"/>
      <mxCell id="e4" edge="1" parent="1" source="c" target="e"/>
      <mxCell id="e5" edge="1" parent="1" source="d" target="e"/>
    `);

    const graph = fromDrawio(xml);
    expect(graph.errors).toEqual([]);
    expect(graph.nodes.map((n) => n.kind)).toEqual([
      'terminator',
      'decision',
      'process',
      'process',
      'terminator',
    ]);
    expect(graph.edges.map((e) => e.label)).toEqual(['', 'yes', 'no', '', '']);
    expect(graph.edges[1]).toMatchObject({ fromNodeId: 'n_b', toNodeId: 'n_c' });
    expect(graph.edges[2]).toMatchObject({ fromNodeId: 'n_b', toNodeId: 'n_d' });
  });
});

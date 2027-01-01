/**
 * Visio (.vsdx) → flow model importer.
 *
 * Uses JSZip to build synthetic VSDX archives in memory (node environment is
 * the default jsdom one so the maxGraph loader integration test can import
 * the ESM flowchart-editor modules).
 */

const JSZip = require('jszip');
const {
  fromVsdx,
  listVsdxPages,
  isVsdxBytes,
  isVsdxFilename,
} = require('../src/flowchart/flowchart-vsdx-import');
const { toVisioPageXml, visioBoilerplate } = require('../src/flowchart/flowchart-vsdx-export');

const PAGES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Pages xmlns="http://schemas.microsoft.com/office/visio/2012/main">' +
  '<Page ID="0" NameU="Page-1" Name="Page-1">' +
  '<PageSheet LineStyle="0" FillStyle="0" TextStyle="0">' +
  '<Cell N="PageWidth" V="8.5"/><Cell N="PageHeight" V="11"/>' +
  '</PageSheet><Rel r:id="rId1"/></Page></Page></Pages>';

function pageXml(shapes, connects = '') {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">' +
    `<Shapes>${shapes}</Shapes>` +
    `<Connects>${connects}</Connects>` +
    '</PageContents>'
  );
}

function cellsXml(cells) {
  return Object.entries(cells)
    .map(([name, value]) => `<Cell N="${name}" V="${value}"/>`)
    .join('');
}

function shape(id, nameU, cells = {}, extra = '', attrs = '') {
  return (
    `<Shape ID="${id}" NameU="${nameU}" Name="${nameU}" Type="Shape"${attrs}>` +
    `${cellsXml(cells)}${extra}</Shape>`
  );
}

function geometry(pinX, pinY, width, height, locPinX = width / 2, locPinY = height / 2) {
  return {
    PinX: String(pinX),
    PinY: String(pinY),
    Width: String(width),
    Height: String(height),
    LocPinX: String(locPinX),
    LocPinY: String(locPinY),
  };
}

async function makeZip(files, type = 'uint8array') {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(files)) zip.file(path, content);
  return zip.generateAsync({ type });
}

function bytesFromString(text) {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes;
}

function basicVsdx(shapes, connects = '') {
  return makeZip({
    'visio/pages/pages.xml': PAGES_XML,
    'visio/pages/page1.xml': pageXml(shapes, connects),
  });
}

function pagesXml(pages) {
  const entries = pages
    .map((page, index) => {
      const rel = page.relId ? `<Rel r:id="${page.relId}"/>` : '';
      return (
        `<Page ID="${index}" NameU="${page.nameU || page.name}" Name="${page.name}">` +
        '<PageSheet><Cell N="PageWidth" V="8.5"/>' +
        `<Cell N="PageHeight" V="${page.height || 11}"/></PageSheet>` +
        `${rel}</Page>`
      );
    })
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Pages xmlns="http://schemas.microsoft.com/office/visio/2012/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `${entries}</Pages>`
  );
}

function relsXml(rels) {
  const entries = Object.entries(rels)
    .map(
      ([id, target]) =>
        `<Relationship Id="${id}" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="${target}"/>`
    )
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    `${entries}</Relationships>`
  );
}

function multiPageVsdx() {
  const page1 = pageXml(shape('1', 'Start', geometry(2, 9, 1, 0.5), '<Text>First</Text>'));
  const page2Shapes =
    shape(
      '2',
      'Decision',
      { ...geometry(2, 5, 1.5, 0.75), FillForegnd: '#DDEBF7' },
      '<Text>Second</Text>'
    ) +
    shape('3', 'Process', geometry(5, 5, 1.5, 0.75), '<Text>Third</Text>') +
    '<Shape ID="4" NameU="Dynamic connector" Type="Shape">' +
    '<Cell N="BeginX" V="2"/><Cell N="BeginY" V="5"/>' +
    '<Cell N="EndX" V="5"/><Cell N="EndY" V="5"/>' +
    '<Cell N="LinePattern" V="2"/><Cell N="LineColor" V="#112233"/>' +
    '</Shape>';
  const page2Connects =
    '<Connect FromSheet="4" FromCell="BeginX" FromPart="9" ToSheet="2" ToPart="3"/>' +
    '<Connect FromSheet="4" FromCell="EndX" FromPart="12" ToSheet="3" ToPart="3"/>';
  return makeZip({
    'visio/pages/pages.xml': pagesXml([
      { name: 'Start Page', nameU: 'Start-Page', relId: 'rId1', height: 11 },
      { name: 'Details', nameU: 'Details', relId: 'rId2', height: 7 },
    ]),
    'visio/pages/_rels/pages.xml.rels': relsXml({ rId1: 'page1.xml', rId2: 'page2.xml' }),
    'visio/pages/page1.xml': page1,
    'visio/pages/page2.xml': pageXml(page2Shapes, page2Connects),
  });
}

describe('isVsdxFilename', () => {
  test('accepts .vsdx paths case-insensitively', () => {
    expect(isVsdxFilename('diagram.vsdx')).toBe(true);
    expect(isVsdxFilename('/tmp/flow/DIAGRAM.VSDX')).toBe(true);
    expect(isVsdxFilename('  C:\\flows\\a.vsdx  ')).toBe(true);
  });

  test('rejects other names and non-strings', () => {
    expect(isVsdxFilename('diagram.flowjson')).toBe(false);
    expect(isVsdxFilename('diagram.vsdx.bak')).toBe(false);
    expect(isVsdxFilename('')).toBe(false);
    expect(isVsdxFilename(null)).toBe(false);
    expect(isVsdxFilename(42)).toBe(false);
  });
});

describe('isVsdxBytes', () => {
  test('accepts a generated VSDX zip across binary input types', async () => {
    const bytes = await basicVsdx(shape('1', 'Process', geometry(2, 5, 1.5, 0.75)));
    expect(isVsdxBytes(bytes)).toBe(true);
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    expect(isVsdxBytes(arrayBuffer)).toBe(true);
    expect(isVsdxBytes(Buffer.from(bytes))).toBe(true);
  });

  test('rejects non-zip bytes, plain zips and non-binary input', async () => {
    expect(isVsdxBytes(bytesFromString('not a zip'))).toBe(false);
    expect(isVsdxBytes(new Uint8Array(0))).toBe(false);
    expect(isVsdxBytes(null)).toBe(false);
    expect(isVsdxBytes('PK\u0003\u0004visio/pages/page1.xml')).toBe(false);
    const plainZip = await makeZip({ 'hello.txt': 'hi' });
    expect(isVsdxBytes(plainZip)).toBe(false);
  });
});

describe('fromVsdx: input and archive errors', () => {
  test('rejects non-binary, empty and non-zip input', async () => {
    expect((await fromVsdx(null)).errors[0]).toBe(
      'VSDX input must be a Uint8Array, ArrayBuffer, or Buffer.'
    );
    expect((await fromVsdx(new Uint8Array(0))).errors[0]).toBe('Empty VSDX input.');
    expect((await fromVsdx(bytesFromString('flowchart TD\nA --> B'))).errors[0]).toBe(
      'Not a VSDX file — expected a ZIP archive.'
    );
  });

  test('reports corrupt zip payloads', async () => {
    const corrupt = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const result = await fromVsdx(corrupt);
    expect(result.errors).toEqual(['Invalid or corrupt VSDX archive.']);
    expect(result.nodes).toEqual([]);
  });

  test('reports a zip without Visio pages', async () => {
    const zip = await makeZip({
      '[Content_Types].xml': '<Types/>',
      'word/document.xml': '<w:document/>',
    });
    const result = await fromVsdx(zip);
    expect(result.errors).toEqual(['No Visio page XML found in the VSDX archive.']);
  });

  test('reports a page with an unrelated root element', async () => {
    const zip = await makeZip({ 'visio/pages/page1.xml': '<html><body/></html>' });
    const result = await fromVsdx(zip);
    expect(result.errors).toEqual(['Invalid or malformed Visio page XML.']);
  });

  test('reports a page with no shapes', async () => {
    const zip = await makeZip({ 'visio/pages/page1.xml': pageXml('') });
    const result = await fromVsdx(zip);
    expect(result.errors).toEqual(['No shapes found in the Visio page.']);
    expect(result.nodes).toEqual([]);
    expect(result.edges).toEqual([]);
  });

  test('reports oversized page XML', async () => {
    const huge = `<PageContents><Shapes>${' '.repeat(10 * 1024 * 1024 + 10)}</Shapes></PageContents>`;
    const zip = await makeZip({ 'visio/pages/page1.xml': huge });
    const result = await fromVsdx(zip);
    expect(result.errors).toEqual(['Visio page XML exceeds the supported size limit.']);
  });
});

describe('fromVsdx: shapes, geometry, text and styles', () => {
  test('parses real VSDX shapes, Y-flips coordinates and decodes labels', async () => {
    const xml = pageXml(
      shape(
        '1',
        'Start',
        {
          ...geometry(2.5, 9, 1.5, 0.75, 0.75, 0.375),
          FillForegnd: '#DDEBF7',
          LineColor: '#2F5597',
        },
        '<Text>Start &amp; Go</Text>'
      ) +
        shape(
          '2',
          'Decision',
          geometry(4.5, 9, 2, 1, 1, 0.5),
          '<Text>  <cp IX="0"/>Valid &#233;? </Text>'
        ) +
        shape('3', 'Process', geometry(2.5, 6, 1.5, 0.75, 0.75, 0.375), '<Text>Do\nwork</Text>')
    );
    const zip = await makeZip({
      'visio/pages/pages.xml': PAGES_XML,
      'visio/pages/page1.xml': xml,
    });
    const result = await fromVsdx(zip);

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.nodes).toEqual([
      {
        id: 'n_1',
        shapeId: 'startEnd',
        kind: 'terminator',
        label: 'Start & Go',
        x: 126,
        y: 117,
        width: 108,
        height: 54,
        fillColor: '#ddebf7',
        strokeColor: '#2f5597',
      },
      {
        id: 'n_2',
        shapeId: 'decision',
        kind: 'decision',
        label: 'Valid é?',
        x: 252,
        y: 108,
        width: 144,
        height: 72,
      },
      {
        id: 'n_3',
        shapeId: 'process',
        kind: 'process',
        label: 'Do\nwork',
        x: 126,
        y: 333,
        width: 108,
        height: 54,
      },
    ]);
  });

  test('defaults missing size to 120x60 and skips shapes without PinX/PinY', async () => {
    const zip = await basicVsdx(
      shape('1', 'Process', { PinX: '2', PinY: '5' }) +
        '<Shape ID="2" NameU="Process" Type="Shape"><Text>No geometry</Text></Shape>' +
        '<Shape ID="3" NameU="Process" Type="Shape"><Cell N="PinX" V="bogus"/></Shape>'
    );
    const result = await fromVsdx(zip);

    expect(result.errors).toEqual([]);
    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0]).toMatchObject({
      id: 'n_1',
      x: 84,
      y: 402,
      width: 120,
      height: 60,
      label: '',
    });
    expect(result.warnings).toEqual([
      'Skipped shape "2": missing PinX/PinY geometry.',
      'Skipped shape "3": missing PinX/PinY geometry.',
    ]);
  });

  test('resolves shape kinds from masters.xml before NameU/Name', async () => {
    const masters =
      '<Masters xmlns="http://schemas.microsoft.com/office/visio/2012/main">' +
      '<Master ID="7" NameU="Decision" Name="Decision"/>' +
      '<Master ID="8" NameU="Database" Name="Database"/>' +
      '</Masters>';
    const shapes =
      shape('1', 'Process', { PinX: '2', PinY: '5' }, '<Text>Branch</Text>', ' Master="7"') +
      shape('2', 'Sheet.9', { PinX: '2', PinY: '5' }, '<Text>Store</Text>', ' Master="8"') +
      shape('3', 'Start/End', { PinX: '2', PinY: '5' }, '<Text>Begin</Text>') +
      shape('4', 'Subprocess', { PinX: '2', PinY: '5' }, '<Text>Sub</Text>') +
      shape('5', 'Document', { PinX: '2', PinY: '5' }, '<Text>Doc</Text>') +
      shape('6', 'Data', { PinX: '2', PinY: '5' }, '<Text>Input</Text>') +
      shape('7', 'Manual Input', { PinX: '2', PinY: '5' }, '<Text>Manual</Text>') +
      shape('8', 'Delay', { PinX: '2', PinY: '5' }, '<Text>Wait</Text>') +
      shape('9', 'Cylinder', { PinX: '2', PinY: '5' }, '<Text>DB</Text>') +
      shape('10', 'Predefined Process', { PinX: '2', PinY: '5' }, '<Text>Pre</Text>');
    const zip = await makeZip({
      'visio/pages/pages.xml': PAGES_XML,
      'visio/pages/page1.xml': pageXml(shapes),
      'visio/masters/masters.xml': masters,
    });
    const result = await fromVsdx(zip);

    expect(result.errors).toEqual([]);
    expect(result.nodes.map((node) => [node.shapeId, node.kind])).toEqual([
      ['decision', 'decision'],
      ['database', 'process'],
      ['startEnd', 'terminator'],
      ['subprocess', 'subroutine'],
      ['document', 'document'],
      ['data', 'process'],
      ['manualInput', 'process'],
      ['delay', 'process'],
      ['database', 'process'],
      ['subprocess', 'subroutine'],
    ]);
    expect(result.nodes.map((node) => node.label)).toEqual([
      'Branch',
      'Store',
      'Begin',
      'Sub',
      'Doc',
      'Input',
      'Manual',
      'Wait',
      'DB',
      'Pre',
    ]);
  });

  test('parses RGB, THEMEGUARD, colour-index and none styles', async () => {
    const documentXml =
      '<VisioDocument xmlns="http://schemas.microsoft.com/office/visio/2012/main">' +
      '<Colors><ColorEntry IX="0" RGB="#000000"/><ColorEntry IX="4" RGB="#abcdef"/></Colors>' +
      '<Pages><Page ID="0"><PageSheet>' +
      '<Cell N="PageWidth" V="8.5"/><Cell N="PageHeight" V="7"/>' +
      '</PageSheet></Page></Pages></VisioDocument>';
    const shapes =
      shape('1', 'Process', {
        ...geometry(2, 5, 1, 0.5),
        FillForegnd: 'RGB(255, 128, 0)',
        LineColor: 'THEMEGUARD(RGB(1, 2, 3))',
      }) +
      shape('2', 'Process', {
        ...geometry(4, 5, 1, 0.5),
        FillForegnd: '4',
        LineColor: '0',
      }) +
      shape('3', 'Process', {
        ...geometry(6, 5, 1, 0.5),
        FillPattern: '0',
        LinePattern: '0',
      });
    const zip = await makeZip({
      'visio/pages/page1.xml': pageXml(shapes),
      'visio/document.xml': documentXml,
    });
    const result = await fromVsdx(zip);

    expect(result.errors).toEqual([]);
    expect(result.nodes[0]).toMatchObject({
      fillColor: '#ff8000',
      strokeColor: '#010203',
      // PageHeight 7 from document.xml: (7 - 5) * 72 - 18 = 126
      y: 126,
    });
    expect(result.nodes[1]).toMatchObject({ fillColor: '#abcdef', strokeColor: '#000000' });
    expect(result.nodes[2]).toMatchObject({ fillColor: 'none', strokeColor: 'none' });
  });
});

describe('fromVsdx: connectors', () => {
  test('resolves connector endpoints from Connects glue and reads style', async () => {
    const shapes =
      shape('1', 'Process', geometry(2, 9, 1.5, 0.75)) +
      shape('2', 'Decision', geometry(5, 9, 2, 1)) +
      '<Shape ID="5" NameU="Dynamic connector" Type="Shape">' +
      '<Cell N="BeginX" V="2"/><Cell N="BeginY" V="9"/>' +
      '<Cell N="EndX" V="5"/><Cell N="EndY" V="9"/>' +
      '<Cell N="LinePattern" V="2"/><Cell N="LineColor" V="#112233"/>' +
      '<Text>Yes</Text></Shape>';
    const connects =
      '<Connect FromSheet="5" FromCell="BeginX" FromPart="9" ToSheet="1" ToPart="3"/>' +
      '<Connect FromSheet="5" FromCell="EndX" FromPart="12" ToSheet="2" ToPart="3"/>';
    const result = await fromVsdx(await basicVsdx(shapes, connects));

    expect(result.errors).toEqual([]);
    expect(result.nodes.map((node) => node.id)).toEqual(['n_1', 'n_2']);
    expect(result.edges).toEqual([
      {
        id: 'e_5',
        fromNodeId: 'n_1',
        toNodeId: 'n_2',
        kind: 'dotted',
        label: 'Yes',
        strokeColor: '#112233',
      },
    ]);
  });

  test('falls back to nearest shapes for Begin/End coordinates', async () => {
    const shapes =
      shape('1', 'Process', geometry(2, 9, 1, 0.5)) +
      shape('2', 'Process', geometry(6, 9, 1, 0.5)) +
      '<Shape ID="3" NameU="Dynamic connector" Type="Shape">' +
      '<Cell N="BeginX" V="2.05"/><Cell N="BeginY" V="9"/>' +
      '<Cell N="EndX" V="5.95"/><Cell N="EndY" V="9.1"/>' +
      '<Cell N="LineWeight" V="0.05"/></Shape>';
    const result = await fromVsdx(await basicVsdx(shapes));

    expect(result.errors).toEqual([]);
    expect(result.edges).toEqual([
      {
        id: 'e_3',
        fromNodeId: 'n_1',
        toNodeId: 'n_2',
        kind: 'thick',
        label: '',
      },
    ]);
  });

  test('warns and skips connectors with unresolvable endpoints', async () => {
    const shapes =
      shape('1', 'Process', geometry(2, 9, 1, 0.5)) +
      '<Shape ID="2" NameU="Dynamic connector" Type="Shape">' +
      '<Cell N="BeginX" V="2"/><Cell N="BeginY" V="9"/>' +
      '<Cell N="EndX" V="30"/><Cell N="EndY" V="30"/></Shape>';
    const glue =
      '<Connect FromSheet="2" FromCell="BeginX" ToSheet="1"/>' +
      '<Connect FromSheet="2" FromCell="EndX" ToSheet="999"/>';
    const result = await fromVsdx(await basicVsdx(shapes, glue));

    expect(result.errors).toEqual([]);
    expect(result.edges).toEqual([]);
    expect(result.warnings).toEqual(['Skipped connector "2": could not resolve endpoints.']);
  });
});

describe('fromVsdx: groups', () => {
  test('flattens an unlabelled group wrapper and applies the group offset', async () => {
    const group =
      '<Shape ID="20" NameU="Sheet.20" Name="Sheet.20" Type="Group">' +
      cellsXml({
        PinX: '4',
        PinY: '8',
        Width: '2',
        Height: '1',
        LocPinX: '1',
        LocPinY: '0.5',
      }) +
      '<Shapes>' +
      shape('21', 'Process', geometry(0.5, 0.25, 1, 0.5, 0.5, 0.25), '<Text>Inner</Text>') +
      '</Shapes></Shape>';
    const result = await fromVsdx(await basicVsdx(group));

    expect(result.errors).toEqual([]);
    expect(result.nodes).toEqual([
      {
        id: 'n_21',
        shapeId: 'process',
        kind: 'process',
        label: 'Inner',
        x: 216,
        y: 216,
        width: 72,
        height: 36,
      },
    ]);
  });

  test('imports a labelled composite group as a subprocess node', async () => {
    const group =
      '<Shape ID="30" NameU="Sheet.30" Type="Group">' +
      cellsXml({
        PinX: '4',
        PinY: '8',
        Width: '2',
        Height: '1',
        LocPinX: '1',
        LocPinY: '0.5',
      }) +
      '<Text>Grouped work</Text>' +
      '<Shapes>' +
      shape('31', 'Process', geometry(1, 0.5, 1, 0.5)) +
      '</Shapes></Shape>';
    const result = await fromVsdx(await basicVsdx(group));

    expect(result.errors).toEqual([]);
    expect(result.nodes).toEqual([
      {
        id: 'n_30',
        shapeId: 'subprocess',
        kind: 'subroutine',
        label: 'Grouped work',
        x: 216,
        y: 180,
        width: 144,
        height: 72,
      },
    ]);
  });

  test('uses child text when a recognised group master has no own label', async () => {
    const group =
      '<Shape ID="40" NameU="Subprocess" Type="Group">' +
      cellsXml(geometry(3, 8, 1.5, 0.75)) +
      '<Text></Text>' +
      '<Shapes>' +
      shape('41', 'Process', geometry(0.75, 0.375, 1, 0.5), '<Text>Do work</Text>') +
      '</Shapes></Shape>';
    const result = await fromVsdx(await basicVsdx(group));

    expect(result.errors).toEqual([]);
    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0]).toMatchObject({
      id: 'n_40',
      shapeId: 'subprocess',
      kind: 'subroutine',
      label: 'Do work',
    });
  });
});

describe('fromVsdx: pages, caps and exporter round-trip', () => {
  test('accepts ArrayBuffer input', async () => {
    const bytes = await basicVsdx(shape('1', 'Process', geometry(2, 5, 1, 0.5)));
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const result = await fromVsdx(arrayBuffer);
    expect(result.errors).toEqual([]);
    expect(result.nodes).toHaveLength(1);
  });

  test('defaults the page height to 11 inches when no page metadata exists', async () => {
    const zip = await makeZip({
      'visio/pages/page1.xml': pageXml(shape('1', 'Process', geometry(2, 5, 0.5, 0.5, 0.25, 0.25))),
    });
    const result = await fromVsdx(zip);
    expect(result.errors).toEqual([]);
    expect(result.nodes[0]).toMatchObject({ x: 126, y: 414, width: 36, height: 36 });
  });

  test('defaults to page 1 and falls back to sorted pageN files without pages.xml', async () => {
    const page1 = pageXml(shape('1', 'Process', geometry(2, 5, 1, 0.5), '<Text>First</Text>'));
    const page2 = pageXml(shape('2', 'Process', geometry(3, 5, 1, 0.5), '<Text>Second</Text>'));
    const multi = await makeZip({
      'visio/pages/page1.xml': page1,
      'visio/pages/page2.xml': page2,
    });
    expect((await fromVsdx(multi)).nodes.map((node) => node.label)).toEqual(['First']);

    const onlySecond = await makeZip({ 'visio/pages/page2.xml': page2 });
    expect((await fromVsdx(onlySecond)).nodes.map((node) => node.label)).toEqual(['Second']);
  });

  test('caps imported shapes at 2000 with a warning', async () => {
    let shapes = '';
    for (let i = 1; i <= 2005; i += 1) {
      shapes += shape(String(i), 'Process', {
        PinX: String(1 + (i % 20) * 0.25),
        PinY: '5',
        Width: '0.5',
        Height: '0.5',
      });
    }
    const result = await fromVsdx(await basicVsdx(shapes));
    expect(result.errors).toEqual([]);
    expect(result.nodes).toHaveLength(2000);
    expect(result.warnings).toEqual(['Shape limit (2000) reached; remaining shapes were skipped.']);
  });

  test('round-trips a graph exported by flowchart-vsdx-export', async () => {
    const original = {
      nodes: [
        {
          id: 'a',
          kind: 'terminator',
          label: 'Start',
          x: 40,
          y: 20,
          width: 120,
          height: 60,
          color: '#ff8800',
        },
        {
          id: 'b',
          kind: 'decision',
          label: 'Check?',
          x: 40,
          y: 140,
          width: 150,
          height: 60,
          color: '#ffffff',
        },
        {
          id: 'c',
          kind: 'process',
          label: 'Do work',
          x: 40,
          y: 260,
          width: 120,
          height: 60,
          color: '#ddebf7',
        },
      ],
      edges: [
        { id: 'e1', fromNodeId: 'a', toNodeId: 'b', kind: 'solid' },
        { id: 'e2', fromNodeId: 'b', toNodeId: 'c', kind: 'solid' },
      ],
    };
    const files = {
      ...visioBoilerplate(),
      'visio/pages/page1.xml': toVisioPageXml(original),
    };
    const result = await fromVsdx(await makeZip(files));

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.nodes.map((node) => node.label)).toEqual(['Start', 'Check?', 'Do work']);
    expect(result.nodes.map((node) => node.shapeId)).toEqual(['startEnd', 'decision', 'process']);
    expect(result.nodes.map((node) => node.kind)).toEqual(['terminator', 'decision', 'process']);
    // The exporter scales the page from graph bounds, so Y is shifted by a
    // constant; relative spacing and X positions survive.
    expect(result.nodes[0].x).toBe(40);
    expect(result.nodes[1].x).toBe(40);
    expect(result.nodes[2].x).toBe(40);
    expect(result.nodes[1].y - result.nodes[0].y).toBe(120);
    expect(result.nodes[2].y - result.nodes[1].y).toBe(120);
    expect(result.nodes.map((node) => node.fillColor)).toEqual(['#ff8800', '#ffffff', '#ddebf7']);

    const nodeIdByLabel = new Map(result.nodes.map((node) => [node.label, node.id]));
    expect(result.edges).toHaveLength(2);
    expect(
      result.edges.map((edge) => [edge.fromNodeId, edge.toNodeId, edge.kind, edge.label])
    ).toEqual([
      [nodeIdByLabel.get('Start'), nodeIdByLabel.get('Check?'), 'solid', ''],
      [nodeIdByLabel.get('Check?'), nodeIdByLabel.get('Do work'), 'solid', ''],
    ]);
  });
});

describe('fromVsdx: multi-page import', () => {
  test('imports page 1 by default and reports page metadata', async () => {
    const result = await fromVsdx(await multiPageVsdx());

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.nodes.map((node) => node.label)).toEqual(['First']);
    expect(result.edges).toEqual([]);
    expect(result).toMatchObject({
      pageIndex: 0,
      pageCount: 2,
      pageName: 'Start Page',
      pageNames: ['Start Page', 'Details'],
    });
  });

  test('imports the selected pageIndex with its nodes, edges and page height', async () => {
    const result = await fromVsdx(await multiPageVsdx(), { pageIndex: 1 });

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result).toMatchObject({
      pageIndex: 1,
      pageCount: 2,
      pageName: 'Details',
      pageNames: ['Start Page', 'Details'],
    });
    expect(result.nodes.map((node) => node.label)).toEqual(['Second', 'Third']);
    expect(result.nodes.map((node) => node.shapeId)).toEqual(['decision', 'process']);
    expect(result.nodes[0].fillColor).toBe('#ddebf7');
    // Page 2 has its own PageHeight of 7 in: (7 - 5) * 72 - 27 = 117.
    expect(result.nodes[0].y).toBe(117);
    expect(result.edges).toEqual([
      {
        id: 'e_4',
        fromNodeId: 'n_2',
        toNodeId: 'n_3',
        kind: 'dotted',
        label: '',
        strokeColor: '#112233',
      },
    ]);
  });

  test('selects pages by display name, NameU or case-insensitive name', async () => {
    const bytes = await multiPageVsdx();

    const exact = await fromVsdx(bytes, { pageName: 'Details' });
    expect(exact.pageIndex).toBe(1);
    expect(exact.pageName).toBe('Details');
    expect(exact.nodes.map((node) => node.label)).toEqual(['Second', 'Third']);

    const byNameU = await fromVsdx(bytes, { pageName: 'Start-Page' });
    expect(byNameU.pageIndex).toBe(0);
    expect(byNameU.nodes.map((node) => node.label)).toEqual(['First']);

    const loose = await fromVsdx(bytes, { pageName: 'details' });
    expect(loose.pageIndex).toBe(1);

    const pageIndexWins = await fromVsdx(bytes, { pageIndex: 1, pageName: 'Start Page' });
    expect(pageIndexWins.pageIndex).toBe(1);
  });

  test('reports an unknown pageName cleanly with page metadata', async () => {
    const result = await fromVsdx(await multiPageVsdx(), { pageName: 'Missing' });

    expect(result.errors).toEqual(['No Visio page named "Missing" found in the VSDX archive.']);
    expect(result.nodes).toEqual([]);
    expect(result.edges).toEqual([]);
    expect(result.pageIndex).toBeNull();
    expect(result.pageCount).toBe(2);
    expect(result.pageName).toBe('');
    expect(result.pageNames).toEqual(['Start Page', 'Details']);
  });

  test('reports out-of-range and invalid page indexes cleanly', async () => {
    const bytes = await multiPageVsdx();

    const outOfRange = await fromVsdx(bytes, { pageIndex: 2 });
    expect(outOfRange.errors).toEqual([
      'Page index 2 is out of range (the VSDX archive has 2 pages).',
    ]);
    expect(outOfRange.nodes).toEqual([]);
    expect(outOfRange.pageIndex).toBeNull();
    expect(outOfRange.pageCount).toBe(2);
    expect(outOfRange.pageNames).toEqual(['Start Page', 'Details']);

    for (const bad of [-1, 1.5, '1', NaN, Infinity, {}]) {
      const result = await fromVsdx(bytes, { pageIndex: bad });
      expect(result.errors).toEqual(['Page index must be a non-negative integer.']);
      expect(result.nodes).toEqual([]);
      expect(result.pageCount).toBe(2);
      expect(result.pageNames).toEqual(['Start Page', 'Details']);
    }
  });

  test('maps pages through relationship targets even when files are not sequential', async () => {
    const zip = await makeZip({
      'visio/pages/pages.xml': pagesXml([
        { name: 'Alpha', relId: 'rId1' },
        { name: 'Beta', relId: 'rId2' },
      ]),
      'visio/pages/_rels/pages.xml.rels': relsXml({ rId1: 'page2.xml', rId2: 'page1.xml' }),
      'visio/pages/page1.xml': pageXml(
        shape('1', 'Process', geometry(2, 5, 1, 0.5), '<Text>File One</Text>')
      ),
      'visio/pages/page2.xml': pageXml(
        shape('2', 'Process', geometry(2, 5, 1, 0.5), '<Text>File Two</Text>')
      ),
    });

    const first = await fromVsdx(zip);
    expect(first.errors).toEqual([]);
    expect(first.pageName).toBe('Alpha');
    expect(first.nodes.map((node) => node.label)).toEqual(['File Two']);

    const second = await fromVsdx(zip, { pageIndex: 1 });
    expect(second.errors).toEqual([]);
    expect(second.pageName).toBe('Beta');
    expect(second.nodes.map((node) => node.label)).toEqual(['File One']);
  });

  test('falls back to sequential pageN files when pages.xml has no relationships', async () => {
    const zip = await makeZip({
      'visio/pages/pages.xml': pagesXml([
        { name: 'One', relId: 'rId1' },
        { name: 'Two', relId: 'rId2' },
      ]),
      'visio/pages/page1.xml': pageXml(
        shape('1', 'Process', geometry(2, 5, 1, 0.5), '<Text>First</Text>')
      ),
      'visio/pages/page2.xml': pageXml(
        shape('2', 'Process', geometry(2, 5, 1, 0.5), '<Text>Second</Text>')
      ),
    });

    const second = await fromVsdx(zip, { pageIndex: 1 });
    expect(second.errors).toEqual([]);
    expect(second.warnings).toEqual([]);
    expect(second.pageName).toBe('Two');
    expect(second.nodes.map((node) => node.label)).toEqual(['Second']);
  });

  test('warns and skips a pages.xml entry whose page XML is missing', async () => {
    const zip = await makeZip({
      'visio/pages/pages.xml': pagesXml([
        { name: 'Present', relId: 'rId1' },
        { name: 'Gone', relId: 'rId2' },
      ]),
      'visio/pages/_rels/pages.xml.rels': relsXml({
        rId1: 'page1.xml',
        rId2: 'missing.xml',
      }),
      'visio/pages/page1.xml': pageXml(
        shape('1', 'Process', geometry(2, 5, 1, 0.5), '<Text>Present</Text>')
      ),
    });

    const result = await fromVsdx(zip);
    expect(result.errors).toEqual([]);
    expect(result.pageCount).toBe(1);
    expect(result.pageNames).toEqual(['Present']);
    expect(result.nodes.map((node) => node.label)).toEqual(['Present']);
    expect(result.warnings).toEqual(['Skipped Visio page "Gone": page XML not found.']);
  });

  test('uses a non-sequential single pageN.xml when pages.xml is absent', async () => {
    const zip = await makeZip({
      'visio/pages/page3.xml': pageXml(
        shape('3', 'Process', geometry(2, 5, 1, 0.5), '<Text>Lone</Text>')
      ),
    });

    const result = await fromVsdx(zip);
    expect(result.errors).toEqual([]);
    expect(result.pageCount).toBe(1);
    expect(result.pageName).toBe('Page 3');
    expect(result.pageNames).toEqual(['Page 3']);
    expect(result.nodes.map((node) => node.label)).toEqual(['Lone']);
  });
});

describe('listVsdxPages', () => {
  test('enumerates pages with display names and file names', async () => {
    const result = await listVsdxPages(await multiPageVsdx());
    expect(result).toEqual({
      pages: [
        { index: 0, name: 'Start Page', fileName: 'page1.xml' },
        { index: 1, name: 'Details', fileName: 'page2.xml' },
      ],
      errors: [],
      warnings: [],
    });
  });

  test('falls back to numerically sorted pageN.xml entries', async () => {
    const zip = await makeZip({
      'visio/pages/page2.xml': pageXml(shape('2', 'Process', geometry(2, 5, 1, 0.5))),
      'visio/pages/page10.xml': pageXml(shape('3', 'Process', geometry(2, 5, 1, 0.5))),
    });
    const result = await listVsdxPages(zip);
    expect(result.errors).toEqual([]);
    expect(result.pages).toEqual([
      { index: 0, name: 'Page 2', fileName: 'page2.xml' },
      { index: 1, name: 'Page 10', fileName: 'page10.xml' },
    ]);
  });

  test('enumerates without reading page XML bodies', async () => {
    const zip = await makeZip({
      'visio/pages/pages.xml': pagesXml([{ name: 'Broken', relId: 'rId1' }]),
      'visio/pages/_rels/pages.xml.rels': relsXml({ rId1: 'page1.xml' }),
      'visio/pages/page1.xml': '<html/>',
    });
    const result = await listVsdxPages(zip);
    expect(result.errors).toEqual([]);
    expect(result.pages).toEqual([{ index: 0, name: 'Broken', fileName: 'page1.xml' }]);
  });

  test('returns input and archive errors without throwing', async () => {
    expect((await listVsdxPages(null)).errors).toEqual([
      'VSDX input must be a Uint8Array, ArrayBuffer, or Buffer.',
    ]);
    const corrupt = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    expect((await listVsdxPages(corrupt)).errors).toEqual(['Invalid or corrupt VSDX archive.']);
    const noPages = await makeZip({
      '[Content_Types].xml': '<Types/>',
      'word/document.xml': '<w:document/>',
    });
    expect((await listVsdxPages(noPages)).errors).toEqual([
      'No Visio page XML found in the VSDX archive.',
    ]);
  });
});

describe('fromVsdx: maxGraph flow model integration', () => {
  test('loadFlowModel accepts imported nodes and edges', async () => {
    const { loadFlowModel } = await import('../src/flowchart-editor/model.js');
    const shapes =
      shape('1', 'Start', geometry(2, 9, 1, 0.5), '<Text>Start</Text>') +
      shape('2', 'Process', geometry(2, 7, 1, 0.5), '<Text>Work</Text>') +
      '<Shape ID="3" NameU="Dynamic connector" Type="Shape">' +
      '<Cell N="BeginX" V="2"/><Cell N="BeginY" V="9"/>' +
      '<Cell N="EndX" V="2"/><Cell N="EndY" V="7"/></Shape>';
    const glue =
      '<Connect FromSheet="3" FromCell="BeginX" ToSheet="1"/>' +
      '<Connect FromSheet="3" FromCell="EndX" ToSheet="2"/>';
    const parsed = await fromVsdx(await basicVsdx(shapes, glue));
    expect(parsed.errors).toEqual([]);

    const vertices = [];
    const edges = [];
    const graph = {
      getDefaultParent: () => ({}),
      getDataModel: () => ({ beginUpdate() {}, endUpdate() {} }),
      getChildCells: () => [],
      removeCells() {},
      insertVertex(options) {
        const cell = { id: `cell_${vertices.length + 1}` };
        vertices.push({ cell, options });
        return cell;
      },
      insertEdge(options) {
        const edge = { id: `edge_${edges.length + 1}` };
        edges.push({ edge, options });
        return edge;
      },
    };

    loadFlowModel(graph, { nodes: parsed.nodes, edges: parsed.edges });

    expect(vertices).toHaveLength(2);
    expect(vertices[0].options.value).toBe('Start');
    expect(vertices[0].options.style.flowKind).toBe('startEnd');
    expect(vertices[0].options.style.shape).toBe('ellipse');
    expect(vertices[1].options.style.flowKind).toBe('process');
    expect(edges).toHaveLength(1);
    expect(edges[0].options.source).toBe(vertices[0].cell);
    expect(edges[0].options.target).toBe(vertices[1].cell);
    expect(edges[0].options.style.flowEdgeKind).toBe('solid');
  });
});

/**
 * @jest-environment node
 *
 * OdpExporter tests: verify Markdown slide parsing, ODF package structure
 * (reopened with JSZip plus a hand-rolled XML well-formedness checker), XML
 * escaping and file export. No LibreOffice or XML library is needed.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');
const {
  MIMETYPE,
  MAX_TOTAL_TEXT_CHARS,
  MAX_SLIDES,
  parseMarkdownSlides,
  extractPresentationTitle,
  escapeXmlText,
  xmlEscape,
  buildOdp,
  exportOdpFile,
  buildContentXml,
  buildStylesXml,
  buildMetaXml,
  buildManifestXml,
  buildSettingsXml,
} = require('../../src/main/OdpExporter');

const REQUIRED_PREFIXES = [
  'office',
  'style',
  'text',
  'table',
  'draw',
  'fo',
  'xlink',
  'dc',
  'meta',
  'number',
  'presentation',
  'svg',
  'chart',
  'dr3d',
  'math',
  'form',
  'script',
  'ooo',
  'oooow',
  'oooform',
  'oool',
  'dom',
  'xforms',
  'xsd',
  'xsi',
];

const REQUIRED_FILES = [
  'mimetype',
  'META-INF/manifest.xml',
  'content.xml',
  'styles.xml',
  'meta.xml',
  'settings.xml',
];

function findTagEnd(xml, start) {
  let quote = null;
  for (let i = start + 1; i < xml.length; i++) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

/**
 * Lightweight XML well-formedness check: single root, balanced tag stack,
 * double-quoted well-formed attributes, escaped text nodes and no illegal
 * control characters. Returns the root element name.
 */
function assertWellFormedXml(xml) {
  expect(typeof xml).toBe('string');
  expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
  let i = xml.indexOf('?>') + 2;
  const stack = [];
  let root = null;

  while (i < xml.length) {
    if (xml[i] === '<') {
      if (xml.startsWith('<!--', i)) {
        const end = xml.indexOf('-->', i + 4);
        expect(end).toBeGreaterThan(-1);
        i = end + 3;
        continue;
      }
      const end = findTagEnd(xml, i);
      expect(end).toBeGreaterThan(-1);
      const raw = xml.slice(i, end + 1);
      if (raw.startsWith('</')) {
        const name = raw.slice(2, -1).trim();
        expect(name).toMatch(/^[A-Za-z_][\w:.-]*$/);
        const open = stack.pop();
        expect(open).toBe(name);
      } else {
        const selfClosing = raw.endsWith('/>');
        const inner = raw.slice(1, selfClosing ? -2 : -1);
        const match = /^([A-Za-z_][\w:.-]*)([\s\S]*)$/.exec(inner);
        expect(match).not.toBeNull();
        const name = match[1];
        let rest = match[2];
        while (rest.trim().length > 0) {
          const attrMatch = /^\s+([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/.exec(rest);
          expect(attrMatch).not.toBeNull();
          expect(attrMatch[2]).not.toContain('<');
          rest = rest.slice(attrMatch[0].length);
        }
        if (!root) {
          root = name;
        }
        if (!selfClosing) {
          stack.push(name);
        }
      }
      i = end + 1;
    } else {
      const next = xml.indexOf('<', i);
      const text = xml.slice(i, next === -1 ? xml.length : next);
      // Unescaped '<' cannot appear here; every '&' must start a valid entity.
      expect(text).not.toMatch(/<|&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/);
      expect(text).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/);
      i = next === -1 ? xml.length : next;
    }
  }

  expect(stack).toEqual([]);
  expect(root).not.toBeNull();
  return root;
}

async function readOdp(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  for (const name of REQUIRED_FILES) {
    expect(zip.file(name)).not.toBeNull();
  }
  const read = (name) => zip.file(name).async('string');
  const [mimetype, manifest, content, styles, meta, settings] = await Promise.all([
    read('mimetype'),
    read('META-INF/manifest.xml'),
    read('content.xml'),
    read('styles.xml'),
    read('meta.xml'),
    read('settings.xml'),
  ]);
  return { zip, mimetype, manifest, content, styles, meta, settings };
}

function readFirstZipEntry(buffer) {
  expect(buffer.readUInt32LE(0)).toBe(0x04034b50); // local file header signature
  const method = buffer.readUInt16LE(8);
  const compressedSize = buffer.readUInt32LE(18);
  const nameLength = buffer.readUInt16LE(26);
  const extraLength = buffer.readUInt16LE(28);
  const name = buffer.slice(30, 30 + nameLength).toString('utf8');
  const dataStart = 30 + nameLength + extraLength;
  return {
    method,
    name,
    compressedSize,
    data: buffer.slice(dataStart, dataStart + compressedSize),
  };
}

function countPages(contentXml) {
  return (contentXml.match(/<draw:page /g) || []).length;
}

describe('OdpExporter — escapeXmlText', () => {
  it('escapes XML-significant characters', () => {
    expect(escapeXmlText(`a & b < c > d "e" 'f'`)).toBe(
      'a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos;'
    );
  });

  it('strips invalid XML control characters but preserves tab, LF and CR', () => {
    expect(escapeXmlText('a\u0000b\u0007c\td\ne\rf\u001Fg\u007Fh\uFFFEi')).toBe('abc\td\ne\rfghi');
  });

  it('preserves unicode text and coerces nullish values', () => {
    expect(escapeXmlText('₹1,00,000 — 日本語 😀')).toBe('₹1,00,000 — 日本語 😀');
    expect(escapeXmlText(null)).toBe('');
    expect(escapeXmlText(undefined)).toBe('');
    expect(escapeXmlText(42)).toBe('42');
  });

  it('exposes xmlEscape as an alias', () => {
    expect(xmlEscape).toBe(escapeXmlText);
  });
});

describe('OdpExporter — parseMarkdownSlides', () => {
  it('parses headings, bullets, paragraphs, code blocks and preamble content', () => {
    const markdown = [
      '# Deck Title',
      '',
      'Intro with **bold** and [link](https://example.com).',
      '',
      '## First Slide',
      '',
      '- one',
      '- two',
      '* star',
      '+ plus',
      '1. first',
      '2. second',
      '',
      'Paragraph one continues',
      'on second line.',
      '',
      '```js',
      'const x = 1 < 2 && true;',
      '```',
      '',
      '## Second Slide & <More>',
      '',
      '### Details',
      '',
      '- last',
      '',
      '| A | B |',
      '| - | - |',
    ].join('\n');

    expect(parseMarkdownSlides(markdown)).toEqual([
      {
        title: '',
        bullets: [],
        paragraphs: ['Intro with bold and link (https://example.com).'],
        codeBlocks: [],
      },
      {
        title: 'First Slide',
        bullets: ['one', 'two', 'star', 'plus', 'first', 'second'],
        paragraphs: ['Paragraph one continues on second line.'],
        codeBlocks: ['const x = 1 < 2 && true;'],
      },
      {
        title: 'Second Slide & <More>',
        bullets: ['last'],
        paragraphs: ['Details', '| A | B | | - | - |'],
        codeBlocks: [],
      },
    ]);
  });

  it('handles CRLF line endings and a leading BOM', () => {
    const markdown = '\uFEFF# Deck\r\n\r\n## One\r\n\r\n- a\r\nline one\r\nline two\r\n';
    expect(parseMarkdownSlides(markdown)).toEqual([
      {
        title: 'One',
        bullets: ['a'],
        paragraphs: ['line one line two'],
        codeBlocks: [],
      },
    ]);
  });

  it('returns [] for empty, whitespace-only and title-only markdown', () => {
    expect(parseMarkdownSlides('')).toEqual([]);
    expect(parseMarkdownSlides('   \n\n\t \r\n')).toEqual([]);
    expect(parseMarkdownSlides('# Only a title')).toEqual([]);
  });

  it('strips common inline markdown markers while keeping readable text', () => {
    const markdown = [
      '## Cleanup',
      '',
      '- **bold** and *italic* and `code`',
      '- [text](https://example.com) and ![alt](img.png)',
      '- __strong__ and _em_ and ![](empty.png)',
      '- ***both*** and snake_case_name',
    ].join('\n');
    expect(parseMarkdownSlides(markdown)[0].bullets).toEqual([
      'bold and italic and code',
      'text (https://example.com) and alt (img.png)',
      'strong and em and empty.png',
      'both and snake_case_name',
    ]);
  });

  it('captures tilde fences and unclosed fences without dropping content', () => {
    const tilde = '## Code\n\n~~~python\nprint("hi")\n~~~\n';
    expect(parseMarkdownSlides(tilde)[0].codeBlocks).toEqual(['print("hi")']);

    const unclosed = '## Broken\n\n```js\nleft = 1\nstill code';
    expect(parseMarkdownSlides(unclosed)[0].codeBlocks).toEqual(['left = 1\nstill code']);
  });

  it('ignores thematic breaks and a closing fence inside code content', () => {
    const markdown = [
      '## Slide',
      '',
      '---',
      '',
      'Before.',
      '',
      '````',
      '```',
      'inside fence',
      '````',
      '',
      'After.',
    ].join('\n');
    expect(parseMarkdownSlides(markdown)[0]).toEqual({
      title: 'Slide',
      bullets: [],
      paragraphs: ['Before.', 'After.'],
      codeBlocks: ['```\ninside fence'],
    });
  });

  it('treats content with no slide headings as a single untitled slide', () => {
    expect(parseMarkdownSlides('Just a paragraph.\n\n- item')).toEqual([
      { title: '', bullets: ['item'], paragraphs: ['Just a paragraph.'], codeBlocks: [] },
    ]);
    expect(parseMarkdownSlides('##nospace')).toEqual([
      { title: '', bullets: [], paragraphs: ['##nospace'], codeBlocks: [] },
    ]);
  });

  it('strips optional closing hashes from headings', () => {
    expect(parseMarkdownSlides('## Heading ##\n\nBody')[0].title).toBe('Heading');
  });

  it('honors slideLevel and treats level-1 headings as slides when slideLevel is 1', () => {
    const markdown = [
      '# Deck',
      '',
      '## Section',
      '',
      '### Slide A',
      '',
      '- a',
      '',
      '### Slide B',
      '',
      'Body',
    ].join('\n');
    expect(parseMarkdownSlides(markdown, { slideLevel: 3 })).toEqual([
      { title: '', bullets: [], paragraphs: ['Section'], codeBlocks: [] },
      { title: 'Slide A', bullets: ['a'], paragraphs: [], codeBlocks: [] },
      { title: 'Slide B', bullets: [], paragraphs: ['Body'], codeBlocks: [] },
    ]);

    const levelOne = '# One\n\n- a\n\n# Two\n\nBody';
    expect(parseMarkdownSlides(levelOne, { slideLevel: 1 })).toEqual([
      { title: 'One', bullets: ['a'], paragraphs: [], codeBlocks: [] },
      { title: 'Two', bullets: [], paragraphs: ['Body'], codeBlocks: [] },
    ]);
  });

  it('caps the number of slides at maxSlides', () => {
    const markdown = ['## S1', '- a', '## S2', '- b', '## S3', '- c', '## S4', '- d', '## S5'].join(
      '\n'
    );
    expect(parseMarkdownSlides(markdown, { maxSlides: 2 }).map((s) => s.title)).toEqual([
      'S1',
      'S2',
    ]);
    expect(parseMarkdownSlides(markdown, { maxSlides: 1 }).map((s) => s.title)).toEqual(['S1']);

    const withPreamble = 'Preamble.\n\n## S1\n\n## S2';
    expect(parseMarkdownSlides(withPreamble, { maxSlides: 1 })).toEqual([
      { title: '', bullets: [], paragraphs: ['Preamble.'], codeBlocks: [] },
    ]);
  });

  it('validates inputs and options', () => {
    expect(() => parseMarkdownSlides(123)).toThrow(/markdown must be a string/);
    expect(() => parseMarkdownSlides(null)).toThrow(TypeError);
    expect(() => parseMarkdownSlides('# x', { slideLevel: 0 })).toThrow(RangeError);
    expect(() => parseMarkdownSlides('# x', { slideLevel: 7 })).toThrow(RangeError);
    expect(() => parseMarkdownSlides('# x', { slideLevel: 2.5 })).toThrow(RangeError);
    expect(() => parseMarkdownSlides('# x', { maxSlides: 0 })).toThrow(RangeError);
    expect(() => parseMarkdownSlides('# x', { maxSlides: 1.5 })).toThrow(RangeError);
    expect(parseMarkdownSlides('# x', null)).toEqual([]);
  });
});

describe('OdpExporter — extractPresentationTitle', () => {
  it('returns the leading level-1 heading before the first slide', () => {
    expect(extractPresentationTitle('# Deck\n\n## A')).toBe('Deck');
    expect(extractPresentationTitle('Intro\n\n# Deck\n\nBody')).toBe('Deck');
    expect(extractPresentationTitle('# **Bold** Deck #\n\n## A')).toBe('Bold Deck');
  });

  it('returns an empty string when no leading title exists', () => {
    expect(extractPresentationTitle('')).toBe('');
    expect(extractPresentationTitle('Plain text')).toBe('');
    expect(extractPresentationTitle('## A\n\n# Late')).toBe('');
    expect(extractPresentationTitle('# One', { slideLevel: 1 })).toBe('');
  });

  it('ignores headings inside fenced code blocks', () => {
    expect(extractPresentationTitle('```md\n# Not a title\n```\n\n# Real Title')).toBe(
      'Real Title'
    );
  });

  it('supports slideLevel and validates inputs', () => {
    expect(extractPresentationTitle('# Deck\n\n## Section\n\n### Slide', { slideLevel: 3 })).toBe(
      'Deck'
    );
    expect(extractPresentationTitle('## Section\n\n### Slide', { slideLevel: 3 })).toBe('');
    expect(() => extractPresentationTitle(42)).toThrow(/markdown must be a string/);
    expect(() => extractPresentationTitle('# x', { slideLevel: 9 })).toThrow(RangeError);
  });
});

describe('OdpExporter — XML helpers', () => {
  it('builds a well-formed manifest with all required entries', () => {
    const manifest = buildManifestXml();
    expect(assertWellFormedXml(manifest)).toBe('manifest:manifest');
    expect(manifest).toContain(
      'manifest:full-path="/" manifest:version="1.3" ' +
        'manifest:media-type="application/vnd.oasis.opendocument.presentation"'
    );
    for (const file of ['content.xml', 'styles.xml', 'meta.xml', 'settings.xml']) {
      expect(manifest).toContain(`manifest:full-path="${file}" manifest:media-type="text/xml"`);
    }
  });

  it('builds well-formed styles with Inter, fallback generic, monospace code and page layout', () => {
    const styles = buildStylesXml();
    expect(assertWellFormedXml(styles)).toBe('office:document-styles');
    expect(styles).toContain('fo:font-family="Inter"');
    expect(styles).toContain('style:font-family-generic="swiss"');
    expect(styles).toContain('style:name="PCode"');
    expect(styles).toContain('style:font-name="Liberation Mono"');
    expect(styles).toContain('fo:page-width="28cm"');
    expect(styles).toContain('fo:page-height="15.75cm"');
    expect(styles).toContain('style:print-orientation="landscape"');
    expect(styles).toContain('<style:page-layout style:name="pm1">');
    expect(styles).toContain(
      '<style:master-page style:name="Default" style:page-layout-name="pm1"/>'
    );
  });

  it('builds well-formed metadata with escaped values and an IST timestamp', () => {
    const meta = buildMetaXml({
      title: 'A & B <Title>',
      author: 'Ada "A" Lovelace',
      subject: 'Subject',
      date: new Date('2027-01-01T04:30:00Z'),
      generator: 'TestGen',
    });
    expect(assertWellFormedXml(meta)).toBe('office:document-meta');
    expect(meta).toContain('<dc:title>A &amp; B &lt;Title&gt;</dc:title>');
    expect(meta).toContain('<dc:creator>Ada &quot;A&quot; Lovelace</dc:creator>');
    expect(meta).toContain(
      '<meta:initial-creator>Ada &quot;A&quot; Lovelace</meta:initial-creator>'
    );
    expect(meta).toContain('<dc:subject>Subject</dc:subject>');
    expect(meta).toContain('<meta:generator>TestGen</meta:generator>');
    expect(meta).toContain('<dc:date>2027-01-01T10:00:00+05:30</dc:date>');
  });

  it('uses ConcreteInfo/MarkdownConverter defaults for metadata', () => {
    const meta = buildMetaXml({ date: new Date('2027-01-01T04:30:00Z') });
    expect(assertWellFormedXml(meta)).toBe('office:document-meta');
    expect(meta).toContain('<dc:creator>ConcreteInfo</dc:creator>');
    expect(meta).toContain('<meta:generator>MarkdownConverter</meta:generator>');
    expect(meta).toContain('<dc:title></dc:title>');
    expect(meta).toContain('<dc:subject></dc:subject>');
    expect(() => buildMetaXml({ title: 5 })).toThrow(/title must be a string/);
    expect(() => buildMetaXml(null)).toThrow(/options must be an object/);
    expect(() => buildMetaXml({ date: 'not a date' })).toThrow(/date must be a valid/);
  });

  it('builds a well-formed settings document', () => {
    const settings = buildSettingsXml();
    expect(assertWellFormedXml(settings)).toBe('office:document-settings');
    expect(settings).toContain('<office:settings>');
  });

  it('builds well-formed content with all required namespaces and slide frames', () => {
    const content = buildContentXml({
      slides: [
        {
          title: 'Hello',
          bullets: ['Alpha', 'Beta'],
          paragraphs: ['Body paragraph.'],
          codeBlocks: ['line1\nline2'],
        },
      ],
    });
    expect(assertWellFormedXml(content)).toBe('office:document-content');
    expect(content).toContain('office:version="1.3"');
    for (const prefix of REQUIRED_PREFIXES) {
      expect(content).toContain(`xmlns:${prefix}="`);
    }
    expect(content).toContain(
      '<style:page-layout-properties fo:page-width="28cm" fo:page-height="15.75cm" ' +
        'style:print-orientation="landscape"'
    );
    expect(content).toContain(
      '<draw:frame presentation:class="title" presentation:style-name="pr1" ' +
        'draw:layer="layout" svg:x="2cm" svg:y="1cm" svg:width="24cm" svg:height="2.5cm">' +
        '<draw:text-box><text:p>Hello</text:p></draw:text-box></draw:frame>'
    );
    expect(content).toContain(
      '<draw:frame presentation:class="outline" presentation:style-name="pr2" ' +
        'draw:layer="layout" svg:x="2cm" svg:y="4cm" svg:width="24cm" svg:height="10cm">'
    );
    expect(content).toContain(
      '<text:list><text:list-item><text:p>Alpha</text:p></text:list-item>' +
        '<text:list-item><text:p>Beta</text:p></text:list-item></text:list>'
    );
    expect(content).toContain('<text:p>Body paragraph.</text:p>');
    expect(content).toContain(
      '<text:p text:style-name="PCode">line1<text:line-break/>line2</text:p>'
    );
    expect(content).toContain(
      '<draw:page draw:name="Slide 1" draw:style-name="dp1" draw:master-page-name="Default">'
    );
  });

  it('emits one empty page for an empty slide list and validates inputs', () => {
    const content = buildContentXml({ slides: [] });
    expect(assertWellFormedXml(content)).toBe('office:document-content');
    expect(countPages(content)).toBe(1);
    expect(content).not.toContain('presentation:class="title"');
    expect(content).toContain('presentation:class="outline"');

    expect(() => buildContentXml(null)).toThrow(/options must be an object/);
    expect(() => buildContentXml({ slides: 'nope' })).toThrow(/slides must be an array/);
    expect(() => buildContentXml({ slides: [{ bullets: [1] }] })).toThrow(
      /bullets\[0\] must be a string/
    );
  });
});

describe('OdpExporter — buildOdp', () => {
  it('creates a valid ODP zip with mimetype first and uncompressed', async () => {
    const markdown = [
      '# My Deck',
      '',
      '## First',
      '',
      '- Alpha',
      '- Beta',
      '',
      'Body paragraph.',
      '',
      '```js',
      'const a = 1;',
      '```',
      '',
      '## Second',
      '',
      '- Gamma',
    ].join('\n');

    const buffer = await buildOdp({
      markdown,
      author: 'Ada Lovelace',
      subject: 'Testing',
      date: new Date('2027-01-01T04:30:00Z'),
      generator: 'TestGen',
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);

    const first = readFirstZipEntry(buffer);
    expect(first.name).toBe('mimetype');
    expect(first.method).toBe(0); // STORE
    expect(first.data.toString('utf8')).toBe(MIMETYPE);
    expect(first.data.toString('utf8')).not.toMatch(/[\r\n]/);
    expect(first.data.length).toBe(MIMETYPE.length);

    const { mimetype, manifest, content, styles, meta, settings } = await readOdp(buffer);
    expect(mimetype).toBe('application/vnd.oasis.opendocument.presentation');
    expect(assertWellFormedXml(manifest)).toBe('manifest:manifest');
    expect(assertWellFormedXml(content)).toBe('office:document-content');
    expect(assertWellFormedXml(styles)).toBe('office:document-styles');
    expect(assertWellFormedXml(meta)).toBe('office:document-meta');
    expect(assertWellFormedXml(settings)).toBe('office:document-settings');

    expect(content).toContain('<office:body><office:presentation>');
    expect(countPages(content)).toBe(2);
    expect(content).toContain('draw:name="Slide 1"');
    expect(content).toContain('draw:name="Slide 2"');
    expect(content).toContain('<draw:text-box><text:p>First</text:p></draw:text-box>');
    expect(content).toContain(
      '<text:list><text:list-item><text:p>Alpha</text:p></text:list-item>' +
        '<text:list-item><text:p>Beta</text:p></text:list-item></text:list>'
    );
    expect(content).toContain('<text:p>Body paragraph.</text:p>');
    expect(content).toContain('<text:p text:style-name="PCode">const a = 1;</text:p>');
    expect(content).toContain('<text:p>Gamma</text:p>');

    expect(meta).toContain('<dc:title>My Deck</dc:title>');
    expect(meta).toContain('<dc:creator>Ada Lovelace</dc:creator>');
    expect(meta).toContain('<dc:subject>Testing</dc:subject>');
    expect(meta).toContain('<meta:generator>TestGen</meta:generator>');
    expect(meta).toContain('<dc:date>2027-01-01T10:00:00+05:30</dc:date>');

    expect(styles).toContain('fo:font-family="Inter"');
    expect(styles).toContain('Liberation Mono');
  });

  it('escapes XML-significant text and preserves unicode', async () => {
    const markdown = [
      '# R&D <Deck>',
      '',
      '## A & B <script>alert("x")</script> \'q\'',
      '',
      '- 5 < 6 & 7 > 2',
      '- ₹1,00,000 — 日本語 😀',
    ].join('\n');
    const buffer = await buildOdp({ markdown });
    const { content, meta } = await readOdp(buffer);

    expect(assertWellFormedXml(content)).toBe('office:document-content');
    expect(assertWellFormedXml(meta)).toBe('office:document-meta');
    expect(content).not.toContain('<script>');
    expect(content).toContain(
      'A &amp; B &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &apos;q&apos;'
    );
    expect(content).toContain('5 &lt; 6 &amp; 7 &gt; 2');
    expect(content).toContain('₹1,00,000 — 日本語 😀');
    expect(meta).toContain('<dc:title>R&amp;D &lt;Deck&gt;</dc:title>');
  });

  it('renders multiline titles, paragraphs and code with text:line-break', async () => {
    const buffer = await buildOdp({
      slides: [
        {
          title: 'Line A\nLine B',
          paragraphs: ['First\nSecond'],
          codeBlocks: ['one\ntwo\nthree'],
        },
      ],
    });
    const { content } = await readOdp(buffer);
    expect(assertWellFormedXml(content)).toBe('office:document-content');
    expect(content).toContain(
      '<draw:text-box><text:p>Line A<text:line-break/>Line B</text:p></draw:text-box>'
    );
    expect(content).toContain('<text:p>First<text:line-break/>Second</text:p>');
    expect(content).toContain(
      '<text:p text:style-name="PCode">one<text:line-break/>two<text:line-break/>three</text:p>'
    );
  });

  it('produces a valid minimal presentation for empty inputs', async () => {
    for (const options of [{}, { markdown: '' }, { slides: [] }, undefined, { title: 'Solo' }]) {
      const buffer = await buildOdp(options);
      const { content, meta } = await readOdp(buffer);
      expect(assertWellFormedXml(content)).toBe('office:document-content');
      expect(assertWellFormedXml(meta)).toBe('office:document-meta');
      expect(countPages(content)).toBe(1);
      expect(content).toContain('presentation:class="outline"');
      if (options && options.title) {
        expect(content).toContain('presentation:class="title"');
        expect(content).toContain('<text:p>Solo</text:p>');
        expect(meta).toContain('<dc:title>Solo</dc:title>');
      } else {
        expect(content).not.toContain('presentation:class="title"');
        expect(meta).toContain('<dc:title></dc:title>');
      }
    }
  });

  it('omits the title frame when a slide has no title', async () => {
    const buffer = await buildOdp({ slides: [{ title: '', paragraphs: ['Body only'] }] });
    const { content } = await readOdp(buffer);
    expect(assertWellFormedXml(content)).toBe('office:document-content');
    expect(content).not.toContain('presentation:class="title"');
    expect(content).toContain('<text:p>Body only</text:p>');
  });

  it('prefers explicit slides over markdown and falls back to markdown for the title', async () => {
    const slides = [
      { title: 'Given', bullets: ['b'], paragraphs: ['p'], codeBlocks: ['c'] },
      { title: 'Sparse' },
    ];
    const explicitTitle = await readOdp(
      await buildOdp({
        markdown: '# Ignored\n\n## Ignored Slide\n\n- nope',
        slides,
        title: 'Explicit',
      })
    );
    expect(countPages(explicitTitle.content)).toBe(2);
    expect(explicitTitle.content).toContain('Given');
    expect(explicitTitle.content).toContain('Sparse');
    expect(explicitTitle.content).toContain('<text:p>b</text:p>');
    expect(explicitTitle.content).toContain('<text:p>p</text:p>');
    expect(explicitTitle.content).toContain('<text:p text:style-name="PCode">c</text:p>');
    expect(explicitTitle.content).not.toContain('Ignored Slide');
    expect(explicitTitle.meta).toContain('<dc:title>Explicit</dc:title>');

    const fallbackTitle = await readOdp(
      await buildOdp({ markdown: '# Fallback\n\n## X', slides: [{ title: 'S' }] })
    );
    expect(countPages(fallbackTitle.content)).toBe(1);
    expect(fallbackTitle.meta).toContain('<dc:title>Fallback</dc:title>');
  });

  it('caps markdown-parsed slides at 200 pages', async () => {
    const headings = Array.from({ length: 201 }, (_, i) => `\n## S${i + 1}\n\n- b`).join('');
    const buffer = await buildOdp({ markdown: `# Cap${headings}` });
    const { content, meta } = await readOdp(buffer);
    expect(countPages(content)).toBe(200);
    expect(content).toContain('<text:p>S200</text:p>');
    expect(content).not.toContain('<text:p>S201</text:p>');
    expect(meta).toContain('<dc:title>Cap</dc:title>');
  });

  it('rejects more than MAX_SLIDES direct slides', async () => {
    const slides = Array.from({ length: MAX_SLIDES + 1 }, () => ({ title: 'S' }));
    await expect(buildOdp({ slides })).rejects.toThrow(/cannot exceed 500/);
  });

  it('rejects presentations whose text exceeds the 2 MiB cap', async () => {
    const huge = 'x'.repeat(MAX_TOTAL_TEXT_CHARS + 1);
    await expect(buildOdp({ slides: [{ title: 'Huge', paragraphs: [huge] }] })).rejects.toThrow(
      /exceeds the 2097152-character limit/
    );
    await expect(buildOdp({ title: huge })).rejects.toThrow(/limit/);
  });

  it('rejects invalid inputs with clear errors', async () => {
    const cases = [
      [null, /options must be an object/],
      [[], /options must be an object/],
      [{ markdown: 123 }, /markdown must be a string/],
      [{ slides: 'nope' }, /slides must be an array/],
      [{ slides: ['nope'] }, /slides\[0\] must be an object/],
      [{ slides: [null] }, /slides\[0\] must be an object/],
      [{ slides: [{ title: 42 }] }, /slides\[0\]\.title must be a string/],
      [{ slides: [{ bullets: 'x' }] }, /slides\[0\]\.bullets must be an array/],
      [{ slides: [{ bullets: ['ok', 5] }] }, /slides\[0\]\.bullets\[1\] must be a string/],
      [{ slides: [{ paragraphs: [null] }] }, /slides\[0\]\.paragraphs\[0\] must be a string/],
      [{ slides: [{ codeBlocks: [{}] }] }, /slides\[0\]\.codeBlocks\[0\] must be a string/],
      [{ title: 42 }, /title must be a string/],
      [{ author: null }, /author must be a string/],
      [{ subject: 7 }, /subject must be a string/],
      [{ generator: [] }, /generator must be a string/],
      [{ date: 'definitely not a date' }, /date must be a valid/],
      [{ date: new Date('nope') }, /date must be a valid/],
    ];
    for (const [options, pattern] of cases) {
      await expect(buildOdp(options)).rejects.toThrow(pattern);
    }
  });
});

describe('OdpExporter — exportOdpFile', () => {
  let tempDir;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-exporter-'));
  });

  afterAll(() => {
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('writes the ODP file and returns success metadata', async () => {
    const outputPath = path.join(tempDir, 'deck.odp');
    const result = await exportOdpFile({
      markdown: '# Deck\n\n## One\n\n- a\n\n## Two\n\n- b',
      title: 'Deck',
      author: 'Grace',
      subject: 'Export',
      date: new Date('2027-01-01T04:30:00Z'),
      outputPath,
    });

    expect(result).toEqual({
      success: true,
      outputPath,
      slides: 2,
      bytes: fs.statSync(outputPath).size,
    });
    expect(result.bytes).toBeGreaterThan(0);

    const bytes = fs.readFileSync(outputPath);
    expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
    const first = readFirstZipEntry(bytes);
    expect(first.name).toBe('mimetype');
    expect(first.method).toBe(0);

    const zip = await JSZip.loadAsync(bytes);
    expect(await zip.file('mimetype').async('string')).toBe(MIMETYPE);
    const content = await zip.file('content.xml').async('string');
    expect(assertWellFormedXml(content)).toBe('office:document-content');
    expect(countPages(content)).toBe(2);
    expect(content).toContain('<text:p>a</text:p>');
    const meta = await zip.file('meta.xml').async('string');
    expect(meta).toContain('<dc:creator>Grace</dc:creator>');
    expect(meta).toContain('<dc:title>Deck</dc:title>');
  });

  it('reports one slide for empty markdown and matches direct slide counts', async () => {
    const emptyPath = path.join(tempDir, 'empty.odp');
    const emptyResult = await exportOdpFile({ markdown: '', outputPath: emptyPath });
    expect(emptyResult.slides).toBe(1);
    expect(emptyResult.bytes).toBe(fs.statSync(emptyPath).size);

    const directPath = path.join(tempDir, 'direct.odp');
    const directResult = await exportOdpFile({
      slides: [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }],
      outputPath: directPath,
    });
    expect(directResult.slides).toBe(3);
    const zip = await JSZip.loadAsync(fs.readFileSync(directPath));
    expect(countPages(await zip.file('content.xml').async('string'))).toBe(3);
  });

  it('uses injected fsImpl/pathImpl and supports callback and promise APIs', async () => {
    let callbackWrites = 0;
    const callbackFs = {
      writeFile: (target, data, cb) => {
        callbackWrites += 1;
        fs.writeFile(target, data, cb);
      },
    };
    const callbackPath = path.join(tempDir, 'callback.odp');
    const callbackResult = await exportOdpFile(
      { slides: [{ title: 'One' }, { title: 'Two' }], outputPath: callbackPath },
      { fsImpl: callbackFs, pathImpl: path }
    );
    expect(callbackResult).toEqual({
      success: true,
      outputPath: callbackPath,
      slides: 2,
      bytes: fs.statSync(callbackPath).size,
    });
    expect(callbackWrites).toBe(1);

    let promiseWrites = 0;
    const promiseFs = {
      promises: {
        writeFile: async (target, data) => {
          promiseWrites += 1;
          await fs.promises.writeFile(target, data);
        },
      },
    };
    const promisePath = path.join(tempDir, 'promise.odp');
    const promiseResult = await exportOdpFile(
      { markdown: '## A', outputPath: promisePath },
      { fsImpl: promiseFs, pathImpl: path }
    );
    expect(promiseResult.success).toBe(true);
    expect(promiseResult.slides).toBe(1);
    expect(promiseWrites).toBe(1);
    expect(fs.existsSync(promisePath)).toBe(true);
  });

  it('propagates write errors and does not create parent directories', async () => {
    const missingDirPath = path.join(tempDir, 'missing', 'deck.odp');
    await expect(exportOdpFile({ markdown: '## A', outputPath: missingDirPath })).rejects.toThrow(
      /ENOENT/
    );
    expect(fs.existsSync(path.join(tempDir, 'missing'))).toBe(false);

    const failPath = path.join(tempDir, 'fail.odp');
    const failingFs = {
      writeFile: (_target, _data, cb) => cb(new Error('disk full')),
    };
    await expect(
      exportOdpFile({ markdown: '## A', outputPath: failPath }, { fsImpl: failingFs })
    ).rejects.toThrow('disk full');
    expect(fs.existsSync(failPath)).toBe(false);
  });

  it('rejects invalid arguments before writing', async () => {
    await expect(exportOdpFile()).rejects.toThrow(/options must be an object/);
    await expect(exportOdpFile(null)).rejects.toThrow(/options must be an object/);
    await expect(exportOdpFile({ markdown: '## A' })).rejects.toThrow(
      /outputPath must be a non-empty string/
    );
    await expect(exportOdpFile({ markdown: '## A', outputPath: '' })).rejects.toThrow(
      /outputPath must be a non-empty string/
    );
    await expect(exportOdpFile({ markdown: '## A', outputPath: '   ' })).rejects.toThrow(
      /outputPath must be a non-empty string/
    );
    await expect(exportOdpFile({ markdown: '## A', outputPath: 42 })).rejects.toThrow(
      /outputPath must be a non-empty string/
    );
    await expect(
      exportOdpFile({ markdown: 5, outputPath: path.join(tempDir, 'bad.odp') })
    ).rejects.toThrow(/markdown must be a string/);

    const out = path.join(tempDir, 'bad-fs.odp');
    await expect(
      exportOdpFile({ markdown: '## A', outputPath: out }, { fsImpl: {} })
    ).rejects.toThrow(/fsImpl\.writeFile is required/);
    expect(fs.existsSync(out)).toBe(false);
  });
});

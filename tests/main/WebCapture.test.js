/**
 * @jest-environment node
 *
 * WebCapture tests — pure module with injectable fetch.
 */
const WebCapture = require('../../src/main/WebCapture');

function makeResponse(
  body,
  { status = 200, contentType = 'text/html; charset=utf-8', url = '' } = {}
) {
  const headers = new Map([[contentType ? 'content-type' : '', contentType].filter(Boolean)]);
  const text = typeof body === 'string' ? body : '';
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: (name) => headers.get(String(name).toLowerCase()) || '' },
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  };
}

describe('decodeHtmlEntities', () => {
  test('decodes named and numeric entities', () => {
    expect(WebCapture.decodeHtmlEntities('A &amp; B &lt;tag&gt; &quot;q&quot; &#38; &#x26;')).toBe(
      'A & B <tag> "q" & &'
    );
  });

  test('leaves unknown entities untouched and handles null input', () => {
    expect(WebCapture.decodeHtmlEntities('&notarealentity;')).toBe('&notarealentity;');
    expect(WebCapture.decodeHtmlEntities(null)).toBe('');
  });
});

describe('htmlToMarkdown', () => {
  test('converts headings, paragraphs and inline formatting', () => {
    const md = WebCapture.htmlToMarkdown(
      '<html><head><title>Page Title</title></head><body><article><h1>Page Title</h1><h2>Section</h2><p>Hello <strong>bold</strong> and <em>italic</em> plus <del>gone</del> and <code>x &lt; y</code>.</p></article></body></html>'
    );
    expect(md).toContain('## Section');
    expect(md).toContain('Hello **bold** and *italic* plus ~~gone~~ and `x < y`.');
    expect(md.match(/^# Page Title$/gm)).toHaveLength(1);
  });

  test('resolves relative links and images and drops unsafe URLs', () => {
    const md = WebCapture.htmlToMarkdown(
      '<article><p><a href="/docs/guide">Guide</a> <a href="javascript:alert(1)">Bad</a> <img src="img/pic.png" alt="Diagram"></p></article>',
      { baseUrl: 'https://example.com/blog/post' }
    );
    expect(md).toContain('[Guide](https://example.com/docs/guide)');
    expect(md).toContain('Bad');
    expect(md).not.toContain('javascript:');
    expect(md).toContain('![Diagram](https://example.com/blog/img/pic.png)');
  });

  test('converts unordered and nested ordered lists', () => {
    const md = WebCapture.htmlToMarkdown(
      '<article><ul><li>One</li><li>Two<ol><li>Sub A</li><li>Sub B</li></ol></li></ul></article>'
    );
    expect(md).toMatch(/- One\n- Two\n {2}1\. Sub A\n {2}2\. Sub B/);
  });

  test('converts fenced code blocks with language and escapes backtick fences', () => {
    const md = WebCapture.htmlToMarkdown(
      '<article><pre><code class="language-js">const a = 1;\nconsole.log(a);</code></pre><pre><code>uses ``` triple</code></pre></article>'
    );
    expect(md).toContain('```js\nconst a = 1;\nconsole.log(a);\n```');
    expect(md).toContain('````\nuses ``` triple\n````');
  });

  test('converts pipe tables and escapes cell pipes', () => {
    const md = WebCapture.htmlToMarkdown(
      '<article><table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>a | b</td><td>42</td></tr></tbody></table></article>'
    );
    expect(md).toContain('| Name | Value |');
    expect(md).toContain('| --- | --- |');
    expect(md).toContain('| a \\| b | 42 |');
  });

  test('converts blockquotes and horizontal rules', () => {
    const md = WebCapture.htmlToMarkdown(
      '<article><blockquote><p>Quoted line</p></blockquote><hr></article>'
    );
    expect(md).toContain('> Quoted line');
    expect(md).toContain('---');
  });

  test('picks article content and drops navigation, scripts, styles and sidebars', () => {
    const html = `<html><head><title>Readable</title><style>.x{color:red}</style></head><body>
      <header><nav><a href="/home">Home</a></nav></header>
      <aside class="sidebar">Related links</aside>
      <article><h1>Real Title</h1><p>${'Useful paragraph text. '.repeat(12)}</p><script>alert('x')</script></article>
      <footer>Copyright</footer>
    </body></html>`;
    const page = WebCapture.extractPage(html, { baseUrl: 'https://example.com/post' });
    expect(page.title).toBe('Readable');
    expect(page.markdown).toContain('# Real Title');
    expect(page.markdown).toContain('Useful paragraph text.');
    expect(page.markdown).not.toContain('Related links');
    expect(page.markdown).not.toContain('Copyright');
    expect(page.markdown).not.toContain('alert');
    expect(page.markdown).not.toContain('color:red');
  });

  test('handles unclosed paragraphs and entities in prose', () => {
    const md = WebCapture.htmlToMarkdown(
      '<article><p>First &amp; one<p>Second &mdash; two</article>'
    );
    expect(md).toContain('First & one');
    expect(md).toContain('Second — two');
    expect(md.indexOf('First & one')).toBeLessThan(md.indexOf('Second — two'));
  });

  test('renders hard breaks inside paragraphs', () => {
    const md = WebCapture.htmlToMarkdown('<article><p>Line one<br>Line two</p></article>');
    expect(md).toContain('Line one\nLine two');
  });
});

describe('buildCaptureMarkdown and istIso', () => {
  test('emits YAML front matter and avoids a duplicate H1', () => {
    const doc = WebCapture.buildCaptureMarkdown(
      {
        title: 'Example "Post"',
        url: 'https://example.com/post',
        siteName: 'Example',
        capturedAt: '2027-01-01T16:51:00+05:30',
        excerpt: 'Short summary',
      },
      '# Example "Post"\n\nBody text.'
    );
    expect(doc.startsWith('---\n')).toBe(true);
    expect(doc).toContain('title: "Example \\"Post\\""');
    expect(doc).toContain('source: "https://example.com/post"');
    expect(doc).toContain('captured: "2027-01-01T16:51:00+05:30"');
    expect(doc.match(/^# Example "Post"$/gm)).toHaveLength(1);
    expect(doc).toContain('Body text.');
  });

  test('adds an H1 when the body does not start with the title', () => {
    const doc = WebCapture.buildCaptureMarkdown(
      { title: 'Capture Title', url: 'https://example.com' },
      'Just a paragraph.'
    );
    expect(doc).toContain('# Capture Title\n\nJust a paragraph.');
  });

  test('istIso formats dates with +05:30 offset', () => {
    expect(WebCapture.istIso(new Date('2027-01-01T10:00:00.000Z'))).toBe(
      '2027-01-01T15:30:00+05:30'
    );
  });
});

describe('captureUrl', () => {
  const html = `<html><head><title>Captured Page</title>
    <meta property="og:site_name" content="Example News">
    <meta name="description" content="A useful description">
    </head><body><article><h1>Captured Page</h1><p>${'Readable body content. '.repeat(10)}</p></article></body></html>`;

  test('captures a page into Markdown with front matter metadata', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(makeResponse(html, { url: 'https://example.com/story' }));
    const result = await WebCapture.captureUrl('https://example.com/start', {
      fetchImpl,
      now: new Date('2027-01-01T10:00:00.000Z'),
    });
    expect(result.success).toBe(true);
    expect(result.title).toBe('Captured Page');
    expect(result.siteName).toBe('Example News');
    expect(result.excerpt).toBe('A useful description');
    expect(result.capturedAt).toBe('2027-01-01T15:30:00+05:30');
    expect(result.markdown).toContain('Readable body content.');
    expect(result.document).toContain('source: "https://example.com/story"');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('rejects non-http(s) URLs without calling fetch', async () => {
    const fetchImpl = jest.fn();
    const result = await WebCapture.captureUrl('file:///etc/passwd', { fetchImpl });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/valid http/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('reports HTTP failures', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(makeResponse('missing', { status: 404 }));
    const result = await WebCapture.captureUrl('https://example.com/nope', { fetchImpl });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/HTTP 404/);
  });

  test('rejects non-HTML content types', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(makeResponse('%PDF-1.4', { contentType: 'application/pdf' }));
    const result = await WebCapture.captureUrl('https://example.com/doc.pdf', { fetchImpl });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Not an HTML page/);
  });

  test('enforces the size limit', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(makeResponse('x'.repeat(2000)));
    const result = await WebCapture.captureUrl('https://example.com/big', {
      fetchImpl,
      maxBytes: 100,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/larger/);
  });

  test('times out a slow request', async () => {
    const fetchImpl = jest.fn(() => new Promise(() => {}));
    const result = await WebCapture.captureUrl('https://example.com/slow', {
      fetchImpl,
      timeoutMs: 20,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/timed out/);
  });

  test('reports pages with no readable content', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(
        makeResponse(
          '<html><head><title>App</title></head><body><div id="app"></div></body></html>'
        )
      );
    const result = await WebCapture.captureUrl('https://example.com/app', { fetchImpl });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/No readable article content/);
  });

  test('decodes a declared legacy charset', async () => {
    const body = Buffer.from(
      '<html><head><title>Caf\xe9</title></head><body><article><p>Cr\xe8me br\xfbl\xe9e text repeated for length. '.repeat(
        4
      ) + '</p></article></body></html>',
      'latin1'
    );
    const res = {
      ok: true,
      status: 200,
      url: 'https://example.com/fr',
      headers: {
        get: (name) =>
          name.toLowerCase() === 'content-type' ? 'text/html; charset=iso-8859-1' : '',
      },
      arrayBuffer: async () =>
        body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    };
    const result = await WebCapture.captureUrl('https://example.com/fr', {
      fetchImpl: jest.fn().mockResolvedValue(res),
    });
    expect(result.success).toBe(true);
    expect(result.title).toBe('Café');
    expect(result.markdown).toContain('Crème brûlée');
  });

  test('reads streamed response bodies through the reader', async () => {
    const encoder = new TextEncoder();
    const chunks = [
      encoder.encode('<html><head><title>Stream</title></head><body><article><p>'),
      encoder.encode(`${'Streamed paragraph. '.repeat(8)}</p></article></body></html>`),
    ];
    let index = 0;
    const reader = {
      read: async () =>
        index < chunks.length ? { done: false, value: chunks[index++] } : { done: true },
      cancel: async () => {},
    };
    const res = {
      ok: true,
      status: 200,
      url: 'https://example.com/stream',
      headers: { get: () => 'text/html' },
      body: { getReader: () => reader },
    };
    const result = await WebCapture.captureUrl('https://example.com/stream', {
      fetchImpl: jest.fn().mockResolvedValue(res),
    });
    expect(result.success).toBe(true);
    expect(result.title).toBe('Stream');
    expect(result.markdown).toContain('Streamed paragraph.');
  });
});

describe('bookmark import', () => {
  const bookmarks = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
    <DL><p>
      <DT><H3>Work</H3>
      <DL><p>
        <DT><A HREF="https://example.com/a">Example A</A>
        <DT><H3>Sub</H3>
        <DL><p>
          <DT><A HREF="https://example.com/s">Sub Link</A>
        </DL><p>
      </DL><p>
      <DT><A HREF="https://example.com/c">Root Link</A>
      <DT><A HREF="javascript:alert(1)">Unsafe</A>
      <DT><A HREF="https://example.com/a">Duplicate</A>
    </DL>`;

  test('parses folders, nested folders, and drops unsafe and duplicate URLs', () => {
    const links = WebCapture.parseBookmarksHtml(bookmarks);
    expect(links.map((link) => link.title)).toEqual(['Example A', 'Sub Link', 'Root Link']);
    expect(links[0].folder).toBe('Work');
    expect(links[1].folder).toBe('Work / Sub');
    expect(links[2].folder).toBe('');
  });

  test('converts bookmarks to grouped Markdown with a count in front matter', () => {
    const md = WebCapture.bookmarksToMarkdown(bookmarks);
    expect(md).toContain('bookmarks: 3');
    expect(md).toContain('## Work');
    expect(md).toContain('## Work / Sub');
    expect(md).toContain('- [Example A](https://example.com/a)');
    expect(md).toContain('- [Root Link](https://example.com/c)');
    expect(md).not.toContain('javascript:');
  });

  test('returns empty Markdown when there are no valid links', () => {
    expect(WebCapture.bookmarksToMarkdown('<html><body></body></html>')).toBe('');
  });
});

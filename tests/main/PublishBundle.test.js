/**
 * @jest-environment node
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  buildPublishBundle,
  writePublishBundle,
  publishToGitHubGist,
  getAvailablePublishTargets,
} = require('../../src/main/PublishBundle');

let tempDir = null;

function makeTempDir() {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-publish-bundle-'));
  return tempDir;
}

function captureError(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('Expected function to throw');
}

afterEach(() => {
  if (tempDir) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

describe('buildPublishBundle — standalone document', () => {
  test('wraps fragment HTML in a complete standalone document', () => {
    const result = buildPublishBundle({
      title: 'Release Notes',
      html: '<h1>Hello</h1><p>World</p>',
      css: '.custom { color: #e5461f; }',
      description: 'Quarterly summary',
    });
    expect(result.warnings).toEqual([]);
    expect(result.assetsInlined).toBe(0);
    expect(result.html).toContain('<!DOCTYPE html>');
    expect(result.html).toMatch(/<html lang="en">/);
    expect(result.html).toContain('<meta charset="UTF-8">');
    expect(result.html).toContain('name="viewport"');
    expect(result.html).toContain('<title>Release Notes</title>');
    expect(result.html).toContain('<meta name="description" content="Quarterly summary">');
    expect(result.html).toContain(
      '<meta name="generator" content="ConcreteInfo MarkdownConverter">'
    );
    expect(result.html).toContain('<h1>Hello</h1><p>World</p>');
    expect(result.html).toMatch(/<style>[\s\S]*\.custom \{ color: #e5461f; \}[\s\S]*<\/style>/);
    expect(result.html).toContain('ConcreteInfo · MarkdownConverter');
    expect((result.html.match(/<body\b/g) || []).length).toBe(1);
  });

  test('escapes title and description for HTML and attribute contexts', () => {
    const result = buildPublishBundle({
      title: '<script>alert("x")</script> & more',
      description: 'A "quoted" & <tagged> description',
      html: '<p>body</p>',
    });
    expect(result.html).not.toContain('<script>alert("x")</script>');
    expect(result.html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; more');
    expect(result.html).toContain(
      'content="A &quot;quoted&quot; &amp; &lt;tagged&gt; description"'
    );
  });

  test('falls back to a default title when omitted or blank', () => {
    expect(buildPublishBundle({ html: '<p>x</p>' }).html).toContain(
      '<title>Exported Document</title>'
    );
    expect(buildPublishBundle({ title: '   ', html: '<p>x</p>' }).html).toContain(
      '<title>Exported Document</title>'
    );
    expect(buildPublishBundle({ title: null, html: '<p>x</p>' }).html).toContain(
      '<title>Exported Document</title>'
    );
  });

  test('omits meta description when no description is supplied', () => {
    const { html } = buildPublishBundle({ title: 'T', html: '<p>x</p>' });
    expect(html).not.toContain('name="description"');
  });

  test('injects supplied CSS after minimal default styles with no remote fonts', () => {
    const { html } = buildPublishBundle({ html: '<p>x</p>', css: '.mine { color: red; }' });
    const style = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    expect(style).toContain('.mine { color: red; }');
    expect(style.indexOf('.mine')).toBeGreaterThan(style.indexOf('box-sizing'));
    expect(style).not.toMatch(/@import|fonts\.googleapis|https?:\/\//i);
  });

  test('neutralises a closing style tag inside supplied CSS', () => {
    const { html } = buildPublishBundle({
      html: '<p>x</p>',
      css: 'body::after { content: "</style><script>alert(1)</script>"; }',
    });
    expect((html.match(/<\/style>/g) || []).length).toBe(1);
    expect(html).toContain('<\\/style>');
  });

  test('uses markdown as an escaped fallback body when html is empty', () => {
    const { html } = buildPublishBundle({
      html: '',
      markdown: '# Title\n\n**bold** <tag>',
    });
    expect(html).toContain('<pre class="ci-markdown-source"># Title\n\n**bold** &lt;tag&gt;</pre>');
  });
});

describe('buildPublishBundle — complete document input', () => {
  test('injects missing metadata, title and CSS into an existing document', () => {
    const input =
      '<!DOCTYPE html>\n<html>\n<head>\n</head>\n<body><article>Body</article></body>\n</html>';
    const { html } = buildPublishBundle({
      title: 'Complete',
      html: input,
      css: '.extra { color: blue; }',
      description: 'Desc',
    });
    expect((html.match(/<!DOCTYPE html>/gi) || []).length).toBe(1);
    expect(html).toMatch(/<html lang="en">/);
    expect(html).toContain('<title>Complete</title>');
    expect(html).toContain('<meta charset="UTF-8">');
    expect(html).toContain('name="viewport"');
    expect(html).toContain('name="description" content="Desc"');
    expect(html).toContain('.extra { color: blue; }');
    expect(html).toContain('<article>Body</article>');
    expect((html.match(/<body\b/g) || []).length).toBe(1);
    expect(html).toContain('</html>');
  });

  test('preserves existing title, lang, metadata and styles, injecting only supplied CSS', () => {
    const input = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=1024">
  <title>Existing Title</title>
  <meta name="description" content="Existing description">
  <style>.existing { color: green; }</style>
</head>
<body><p>Still here</p></body>
</html>`;
    const { html } = buildPublishBundle({
      title: 'Ignored Title',
      description: 'Ignored desc',
      html: input,
      css: '.extra { color: blue; }',
    });
    expect(html).toContain('<html lang="fr">');
    expect(html).not.toContain('<html lang="en"');
    expect(html).toContain('<title>Existing Title</title>');
    expect(html).not.toContain('Ignored Title');
    expect(html).toContain('content="Existing description"');
    expect(html).not.toContain('Ignored desc');
    expect(html).toContain('.existing { color: green; }');
    expect(html).toContain('.extra { color: blue; }');
    expect(html.indexOf('.extra')).toBeGreaterThan(html.indexOf('.existing'));
    expect(html).not.toContain('box-sizing: border-box');
    expect((html.match(/<style\b/g) || []).length).toBe(2);
  });

  test('adds a doctype to a complete document that lacks one', () => {
    const { html } = buildPublishBundle({
      html: '<html><head><title>T</title></head><body><p>x</p></body></html>',
    });
    expect(html.startsWith('<!DOCTYPE html>\n<html lang="en">')).toBe(true);
    expect((html.match(/<!DOCTYPE html>/gi) || []).length).toBe(1);
  });

  test('handles a complete document with no head by creating one', () => {
    const { html } = buildPublishBundle({
      title: 'No Head',
      html: '<html><body><p>x</p></body></html>',
    });
    expect(html).toMatch(/<html lang="en">\s*<head>/);
    expect(html).toContain('<title>No Head</title>');
    expect(html).toContain('<p>x</p>');
    expect((html.match(/<head\b/g) || []).length).toBe(1);
  });

  test('does not add default CSS over an existing linked stylesheet', () => {
    const input =
      '<html><head><link rel="stylesheet" href="app.css"><title>T</title></head><body><p>x</p></body></html>';
    const { html } = buildPublishBundle({ html: input, css: '.extra { color: blue; }' });
    expect(html).not.toContain('box-sizing: border-box');
    expect(html).toContain('.extra { color: blue; }');
  });
});

describe('buildPublishBundle — asset inlining', () => {
  test('inlines local <img src> assets as data URIs relative to baseDir', () => {
    const base = makeTempDir();
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(path.join(base, 'logo.png'), bytes);
    const result = buildPublishBundle({
      title: 'Pics',
      html: '<p><img src="logo.png" alt="Logo"></p>',
      baseDir: base,
    });
    const expected = `data:image/png;base64,${bytes.toString('base64')}`;
    expect(result.html).toContain(`<img src="${expected}" alt="Logo">`);
    expect(result.html).not.toContain('src="logo.png"');
    expect(result.assetsInlined).toBe(1);
    expect(result.warnings).toEqual([]);
  });

  test('supports file:// URLs, single quotes and nested relative paths with dedupe', () => {
    const base = makeTempDir();
    fs.mkdirSync(path.join(base, 'images'), { recursive: true });
    fs.writeFileSync(path.join(base, 'images', 'pic.webp'), Buffer.from('webp-bytes'));
    const fileUrl = `file://${path.join(base, 'images', 'pic.webp')}`;
    const html = `<img src='images/pic.webp'><img src="${fileUrl}">`;
    const result = buildPublishBundle({ html, baseDir: base });
    const expected = `data:image/webp;base64,${Buffer.from('webp-bytes').toString('base64')}`;
    expect(result.html.split(expected).length - 1).toBe(2);
    expect(result.html).not.toContain('src="' + fileUrl + '"');
    expect(result.assetsInlined).toBe(1);
    expect(result.warnings).toEqual([]);
  });

  test('maps every supported image extension to a MIME type', () => {
    const base = makeTempDir();
    const files = [
      ['a.jpg', 'image/jpeg'],
      ['b.jpeg', 'image/jpeg'],
      ['c.gif', 'image/gif'],
      ['d.svg', 'image/svg+xml'],
      ['e.bmp', 'image/bmp'],
      ['f.avif', 'image/avif'],
      ['g.png', 'image/png'],
    ];
    const html = files
      .map(([name], index) => {
        fs.writeFileSync(path.join(base, name), Buffer.from(`img-${index}`));
        return `<img src="${name}">`;
      })
      .join('');
    const result = buildPublishBundle({ html, baseDir: base });
    expect(result.assetsInlined).toBe(files.length);
    files.forEach(([name, mime], index) => {
      const dataUri = `data:${mime};base64,${Buffer.from(`img-${index}`).toString('base64')}`;
      expect(result.html).toContain(dataUri);
      expect(result.html).not.toContain(`src="${name}"`);
    });
    expect(result.warnings).toEqual([]);
  });

  test('inlines local images referenced from supplied CSS url()', () => {
    const base = makeTempDir();
    fs.writeFileSync(path.join(base, 'bg.jpg'), Buffer.from('jpeg-bytes'));
    const css = 'body { background-image: url("bg.jpg"); } .icon { background: url(\'bg.jpg\'); }';
    const result = buildPublishBundle({ html: '<p>x</p>', css, baseDir: base });
    const expected = `data:image/jpeg;base64,${Buffer.from('jpeg-bytes').toString('base64')}`;
    expect(result.html).toContain(`url("${expected}")`);
    expect(result.html).not.toContain('url("bg.jpg")');
    expect(result.html).not.toContain("url('bg.jpg')");
    expect(result.assetsInlined).toBe(1);
    expect(result.warnings).toEqual([]);
  });

  test('inlines images inside a complete-document input', () => {
    const base = makeTempDir();
    fs.writeFileSync(path.join(base, 'inline.png'), Buffer.from('complete-png'));
    const input = '<html><head><title>T</title></head><body><img src="inline.png"></body></html>';
    const result = buildPublishBundle({ html: input, baseDir: base });
    expect(result.html).toContain(
      `data:image/png;base64,${Buffer.from('complete-png').toString('base64')}`
    );
    expect(result.assetsInlined).toBe(1);
  });

  test('warns and leaves the reference untouched when an asset is missing', () => {
    const base = makeTempDir();
    const result = buildPublishBundle({
      html: '<img src="missing.png" alt="x">',
      baseDir: base,
    });
    expect(result.html).toContain('<img src="missing.png" alt="x">');
    expect(result.assetsInlined).toBe(0);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('missing.png');
  });

  test('warns only once for a repeated missing asset', () => {
    const base = makeTempDir();
    const result = buildPublishBundle({
      html: '<img src="gone.png"><img src="gone.png">',
      baseDir: base,
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.assetsInlined).toBe(0);
  });

  test('warns and skips assets larger than maxAssetBytes', () => {
    const base = makeTempDir();
    fs.writeFileSync(path.join(base, 'big.png'), Buffer.alloc(64, 1));
    const result = buildPublishBundle({
      html: '<img src="big.png">',
      baseDir: base,
      maxAssetBytes: 32,
    });
    expect(result.html).toContain('src="big.png"');
    expect(result.assetsInlined).toBe(0);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('32');
    expect(result.warnings[0]).toContain('big.png');
  });

  test('leaves remote, protocol-relative and data URLs untouched', () => {
    const base = makeTempDir();
    const urls = [
      'https://example.com/a.png',
      'http://example.com/b.jpg',
      '//cdn.example.com/c.webp',
      'data:image/png;base64,AAAA',
      'blob:https://example.com/uuid',
    ];
    const html = urls.map((url) => `<img src="${url}">`).join('');
    const css = urls
      .slice(0, 2)
      .map((url) => `.x { background: url(${url}); }`)
      .join('');
    const result = buildPublishBundle({ html, css, baseDir: base });
    urls.forEach((url) => {
      expect(result.html).toContain(`src="${url}"`);
    });
    expect(result.html).toContain('url(https://example.com/a.png)');
    expect(result.assetsInlined).toBe(0);
    expect(result.warnings).toEqual([]);
  });

  test('ignores local non-image references without warning', () => {
    const base = makeTempDir();
    fs.writeFileSync(path.join(base, 'doc.pdf'), Buffer.from('%PDF-1.4'));
    const result = buildPublishBundle({ html: '<img src="doc.pdf">', baseDir: base });
    expect(result.html).toContain('src="doc.pdf"');
    expect(result.assetsInlined).toBe(0);
    expect(result.warnings).toEqual([]);
  });

  test('skips asset inlining when inlineAssets is false', () => {
    const base = makeTempDir();
    fs.writeFileSync(path.join(base, 'logo.png'), Buffer.from('png'));
    const result = buildPublishBundle({
      html: '<img src="logo.png">',
      css: 'body { background: url(logo.png); }',
      baseDir: base,
      inlineAssets: false,
    });
    expect(result.html).toContain('src="logo.png"');
    expect(result.html).toContain('url(logo.png)');
    expect(result.assetsInlined).toBe(0);
    expect(result.warnings).toEqual([]);
  });

  test('decodes URL-encoded paths and strips query/hash suffixes', () => {
    const base = makeTempDir();
    fs.writeFileSync(path.join(base, 'my photo.png'), Buffer.from('space-png'));
    const result = buildPublishBundle({
      html: '<img src="my%20photo.png?v=2#frag">',
      baseDir: base,
    });
    expect(result.html).toContain(
      `data:image/png;base64,${Buffer.from('space-png').toString('base64')}`
    );
    expect(result.assetsInlined).toBe(1);
    expect(result.warnings).toEqual([]);
  });

  test('does not treat data-src as src', () => {
    const base = makeTempDir();
    fs.writeFileSync(path.join(base, 'lazy.png'), Buffer.from('lazy'));
    const result = buildPublishBundle({ html: '<img data-src="lazy.png">', baseDir: base });
    expect(result.html).toContain('data-src="lazy.png"');
    expect(result.assetsInlined).toBe(0);
    expect(result.warnings).toEqual([]);
  });

  test('uses injected fsImpl and pathImpl without touching the real disk', () => {
    const fsImpl = { readFileSync: jest.fn(() => Buffer.from('mock-png')) };
    const result = buildPublishBundle({
      html: '<img src="assets/logo.png">',
      baseDir: '/virtual/workspace',
      fsImpl,
      pathImpl: path,
    });
    expect(fsImpl.readFileSync).toHaveBeenCalledWith('/virtual/workspace/assets/logo.png');
    expect(result.html).toContain(
      `data:image/png;base64,${Buffer.from('mock-png').toString('base64')}`
    );
    expect(result.assetsInlined).toBe(1);
    expect(result.warnings).toEqual([]);
  });
});

describe('writePublishBundle', () => {
  test('creates the output directory and writes index.html', () => {
    const base = makeTempDir();
    const outDir = path.join(base, 'nested', 'site');
    const result = writePublishBundle(outDir, {
      title: 'Bundle Title',
      html: '<p>Hello publish</p>',
    });
    expect(result.success).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.assetsInlined).toBe(0);
    expect(result.outputPath).toBe(path.join(path.resolve(outDir), 'index.html'));
    const written = fs.readFileSync(result.outputPath, 'utf8');
    expect(written).toContain('<title>Bundle Title</title>');
    expect(written).toContain('<p>Hello publish</p>');
  });

  test('uses a custom .html filename and forwards asset options', () => {
    const base = makeTempDir();
    fs.writeFileSync(path.join(base, 'logo.png'), Buffer.from('logo-bytes'));
    const outDir = path.join(base, 'out');
    const result = writePublishBundle(outDir, {
      filename: 'report.html',
      title: 'Report',
      html: '<img src="logo.png">',
      baseDir: base,
    });
    expect(result.success).toBe(true);
    expect(result.outputPath).toBe(path.join(path.resolve(outDir), 'report.html'));
    expect(result.assetsInlined).toBe(1);
    expect(result.warnings).toEqual([]);
    const written = fs.readFileSync(result.outputPath, 'utf8');
    expect(written).toContain(
      `data:image/png;base64,${Buffer.from('logo-bytes').toString('base64')}`
    );
  });

  test('uses injected fsImpl/pathImpl and writes the built html', () => {
    const fsImpl = {
      mkdirSync: jest.fn(),
      writeFileSync: jest.fn(),
      readFileSync: jest.fn(),
    };
    const result = writePublishBundle(
      '/virtual/site',
      { filename: 'page.html', title: 'Mock', html: '<p>mock</p>' },
      { fsImpl, pathImpl: path }
    );
    expect(fsImpl.mkdirSync).toHaveBeenCalledWith(path.resolve('/virtual/site'), {
      recursive: true,
    });
    expect(fsImpl.writeFileSync).toHaveBeenCalledTimes(1);
    const [writtenPath, content, encoding] = fsImpl.writeFileSync.mock.calls[0];
    expect(writtenPath).toBe(path.resolve('/virtual/site/page.html'));
    expect(encoding).toBe('utf8');
    expect(content).toContain('<title>Mock</title>');
    expect(result.outputPath).toBe(writtenPath);
  });

  test.each([
    '../evil.html',
    'sub/dir.html',
    'sub\\dir.html',
    'noext',
    '..',
    '.',
    '.html',
    '..html',
    '',
    '   ',
    ' bad.html',
    'bad.html ',
    'bad.html\u0000',
  ])('rejects unsafe filename %j without creating the directory', (filename) => {
    const base = makeTempDir();
    const outDir = path.join(base, 'never-created');
    const err = captureError(() => writePublishBundle(outDir, { filename, html: '<p>x</p>' }));
    expect(err.code).toBe('INVALID_FILENAME');
    expect(fs.existsSync(outDir)).toBe(false);
  });

  test('rejects a non-string filename', () => {
    const base = makeTempDir();
    const err = captureError(() =>
      writePublishBundle(path.join(base, 'out'), { filename: null, html: '<p>x</p>' })
    );
    expect(err.code).toBe('INVALID_FILENAME');
  });

  test.each(['', '   ', null, undefined])('rejects invalid outputDir %j', (outputDir) => {
    const err = captureError(() => writePublishBundle(outputDir, { html: '<p>x</p>' }));
    expect(err.code).toBe('INVALID_OUTPUT_DIR');
  });

  test('throws a structured WRITE_FAILED error when writing fails', () => {
    const fsImpl = {
      mkdirSync: jest.fn(),
      writeFileSync: jest.fn(() => {
        throw new Error('disk full');
      }),
    };
    const err = captureError(() =>
      writePublishBundle('/virtual/site', { html: '<p>x</p>' }, { fsImpl, pathImpl: path })
    );
    expect(err.code).toBe('WRITE_FAILED');
    expect(err.message).toContain('disk full');
  });
});

describe('publishToGitHubGist', () => {
  const token = 'ghp_test_secret_token_12345';

  function mockFetch(response) {
    return jest.fn(async () => response);
  }

  test('posts the gist payload with required headers and returns URLs', async () => {
    const fetchImpl = mockFetch({
      ok: true,
      status: 201,
      json: async () => ({
        id: 'gist123',
        html_url: 'https://gist.github.com/gist123',
        files: {
          'document.md': { raw_url: 'https://gist.githubusercontent.com/raw/gist123/document.md' },
        },
      }),
    });
    const result = await publishToGitHubGist({
      token,
      filename: 'document.md',
      content: '# Hello',
      description: 'My doc',
      isPublic: true,
      fetchImpl,
    });
    expect(result).toEqual({
      success: true,
      id: 'gist123',
      htmlUrl: 'https://gist.github.com/gist123',
      rawUrl: 'https://gist.githubusercontent.com/raw/gist123/document.md',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.github.com/gists');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'MarkdownConverter',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(init.body)).toEqual({
      description: 'My doc',
      public: true,
      files: { 'document.md': { content: '# Hello' } },
    });
  });

  test('defaults filename, description and visibility', async () => {
    const fetchImpl = mockFetch({
      ok: true,
      status: 201,
      json: async () => ({ id: 'g2', html_url: 'https://gist.github.com/g2', files: {} }),
    });
    const result = await publishToGitHubGist({ token, content: 'body', fetchImpl });
    expect(result).toEqual({
      success: true,
      id: 'g2',
      htmlUrl: 'https://gist.github.com/g2',
      rawUrl: null,
    });
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body).toEqual({
      description: '',
      public: false,
      files: { 'document.md': { content: 'body' } },
    });
  });

  test('honours a custom apiBase and extracts raw_url for a custom filename', async () => {
    const fetchImpl = mockFetch({
      ok: true,
      status: 201,
      json: async () => ({
        id: 'g3',
        html_url: 'https://example.test/g3',
        files: { 'notes.md': { raw_url: 'https://example.test/raw/notes.md' } },
      }),
    });
    const result = await publishToGitHubGist({
      token,
      filename: 'notes.md',
      content: 'x',
      apiBase: 'https://github.enterprise.test/api/v3///',
      fetchImpl,
    });
    expect(fetchImpl.mock.calls[0][0]).toBe('https://github.enterprise.test/api/v3/gists');
    expect(result.rawUrl).toBe('https://example.test/raw/notes.md');
  });

  test('returns the API error message on non-ok responses without leaking the token', async () => {
    const fetchImpl = mockFetch({
      ok: false,
      status: 422,
      json: async () => ({ message: 'Validation Failed: content cannot be blank' }),
    });
    const result = await publishToGitHubGist({ token, content: '# x', fetchImpl });
    expect(result.success).toBe(false);
    expect(result.error).toContain('422');
    expect(result.error).toContain('Validation Failed: content cannot be blank');
    expect(result.error).not.toContain(token);
    expect(JSON.stringify(result)).not.toContain(token);
  });

  test('truncates long API error messages to about 300 characters', async () => {
    const longMessage = `start-${'x'.repeat(400)}-ENDMARKER`;
    const fetchImpl = mockFetch({
      ok: false,
      status: 500,
      json: async () => ({ message: longMessage }),
    });
    const result = await publishToGitHubGist({ token, content: '# x', fetchImpl });
    expect(result.success).toBe(false);
    expect(result.error).toContain('start-');
    expect(result.error).not.toContain('ENDMARKER');
    const detail = result.error.split(': ').slice(1).join(': ');
    expect(detail.length).toBeLessThanOrEqual(300);
    expect(detail.endsWith('...')).toBe(true);
  });

  test('redacts the token if it appears in an API error message', async () => {
    const fetchImpl = mockFetch({
      ok: false,
      status: 401,
      json: async () => ({ message: `Bad credentials for ${token}` }),
    });
    const result = await publishToGitHubGist({ token, content: '# x', fetchImpl });
    expect(result.success).toBe(false);
    expect(result.error).not.toContain(token);
    expect(result.error).toContain('[REDACTED]');
  });

  test('reads a JSON message from response text when text() is available', async () => {
    const fetchImpl = mockFetch({
      ok: false,
      status: 403,
      text: async () => JSON.stringify({ message: 'Resource not accessible' }),
    });
    const result = await publishToGitHubGist({ token, content: '# x', fetchImpl });
    expect(result.success).toBe(false);
    expect(result.error).toContain('403');
    expect(result.error).toContain('Resource not accessible');
  });

  test('falls back to response text when the error body is not JSON', async () => {
    const fetchImpl = mockFetch({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      text: async () => 'upstream exploded',
    });
    const result = await publishToGitHubGist({ token, content: '# x', fetchImpl });
    expect(result.success).toBe(false);
    expect(result.error).toContain('502');
    expect(result.error).toContain('upstream exploded');
  });

  test('returns an error on network failure without leaking the token', async () => {
    const fetchImpl = jest.fn(async () => {
      throw new Error(`socket hang up while using ${token}`);
    });
    const result = await publishToGitHubGist({ token, content: '# x', fetchImpl });
    expect(result.success).toBe(false);
    expect(result.error).toContain('socket hang up');
    expect(result.error).not.toContain(token);
    expect(result.error).toContain('[REDACTED]');
  });

  test('returns an error when fetch throws a plain network error', async () => {
    const fetchImpl = jest.fn(async () => {
      throw new Error('network down');
    });
    const result = await publishToGitHubGist({ token, content: '# x', fetchImpl });
    expect(result.success).toBe(false);
    expect(result.error).toContain('network down');
  });

  test('returns an error when a successful response has an invalid payload', async () => {
    const fetchImpl = mockFetch({
      ok: true,
      status: 201,
      json: async () => {
        throw new Error('bad json');
      },
    });
    const result = await publishToGitHubGist({ token, content: '# x', fetchImpl });
    expect(result.success).toBe(false);
    expect(result.error).toContain('invalid response');
  });

  test.each([
    ['missing token', { token: '', content: '# x' }],
    ['blank token', { token: '   ', content: '# x' }],
    ['missing content', { token: 'ghp_x', content: '' }],
    ['blank content', { token: 'ghp_x', content: '   ' }],
    ['missing filename', { token: 'ghp_x', content: '# x', filename: '' }],
  ])('rejects %s without calling fetch', async (_label, input) => {
    const fetchImpl = jest.fn();
    const result = await publishToGitHubGist({ ...input, fetchImpl });
    expect(result.success).toBe(false);
    expect(typeof result.error).toBe('string');
    expect(result.error.length).toBeGreaterThan(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('rejects a missing fetch implementation', async () => {
    const result = await publishToGitHubGist({
      token: 'ghp_x',
      content: '# x',
      fetchImpl: null,
    });
    expect(result).toEqual({ success: false, error: 'A fetch implementation is required' });
  });
});

describe('getAvailablePublishTargets', () => {
  test('returns the supported publish targets in order', () => {
    expect(getAvailablePublishTargets()).toEqual([
      { id: 'bundle', label: 'Self-contained HTML bundle', requiresToken: false },
      { id: 'gist', label: 'GitHub Gist', requiresToken: true },
    ]);
  });

  test('returns a fresh array on every call', () => {
    const first = getAvailablePublishTargets();
    first[0].label = 'mutated';
    first.pop();
    const second = getAvailablePublishTargets();
    expect(second).toHaveLength(2);
    expect(second[0].label).toBe('Self-contained HTML bundle');
  });
});

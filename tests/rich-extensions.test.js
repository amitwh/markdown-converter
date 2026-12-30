/**
 * @jest-environment jsdom
 *
 * Rich text markdown extensions, colour validation and DOMPurify allowlist.
 * Uses real marked and real DOMPurify (the global window.* mocks in
 * tests/setup.js are not used here because the modules are required directly).
 */

jest.unmock('dompurify');

const { Marked } = require('marked');
const createDOMPurify = require('dompurify');
const {
  COLOR_PALETTE,
  isValidColorName,
  isValidHexColor,
  normalizeColorSpec,
  isValidImageWidth,
  normalizeSafeImageSrc,
  renderImageToken,
  richImageRenderer,
  richExtensions,
  DOMPURIFY_CONFIG,
  installRichSanitizerHooks,
} = require('../src/markdown/rich-extensions');

function createMarked() {
  const md = new Marked({ gfm: true, breaks: true });
  md.use({ extensions: richExtensions, renderer: richImageRenderer });
  return md;
}

const md = createMarked();
const render = (markdown) => md.parse(markdown).trim();

function sanitize(html) {
  const instance = createDOMPurify(window);
  installRichSanitizerHooks(instance);
  return instance.sanitize(html, DOMPURIFY_CONFIG);
}

describe('COLOR_PALETTE and colour validators', () => {
  test('palette is frozen with the seven named colours', () => {
    expect(Object.isFrozen(COLOR_PALETTE)).toBe(true);
    expect(COLOR_PALETTE).toEqual({
      red: '#e5461f',
      orange: '#d97706',
      yellow: '#b58900',
      green: '#16a34a',
      blue: '#2563eb',
      purple: '#7c3aed',
      gray: '#6b7280',
    });
  });

  test('isValidColorName accepts palette names case-insensitively', () => {
    ['red', 'RED', 'Orange', 'gray', 'purple'].forEach((name) => {
      expect(isValidColorName(name)).toBe(true);
    });
    ['chartreuse', '.red', '', null, undefined, 42].forEach((name) => {
      expect(isValidColorName(name)).toBe(false);
    });
  });

  test('isValidHexColor accepts only strict #rgb and #rrggbb', () => {
    ['#abc', '#ABC', '#e5461f', '#E5461F'].forEach((hex) => {
      expect(isValidHexColor(hex)).toBe(true);
    });
    [
      '#12',
      '#ggg',
      '#1234',
      '#12345678',
      'e5461f',
      'red',
      'javascript:alert(1)',
      '#abc;background:url(x)',
      null,
      undefined,
    ].forEach((hex) => {
      expect(isValidHexColor(hex)).toBe(false);
    });
  });

  test('normalizeColorSpec returns name, hex or null', () => {
    expect(normalizeColorSpec('.red')).toEqual({ name: 'red' });
    expect(normalizeColorSpec('.BLUE')).toEqual({ name: 'blue' });
    expect(normalizeColorSpec('color=#e5461f')).toEqual({ hex: '#e5461f' });
    expect(normalizeColorSpec('color=#ABC')).toEqual({ hex: '#abc' });
    expect(normalizeColorSpec('#4f4')).toEqual({ hex: '#4f4' });
    expect(normalizeColorSpec('.chartreuse')).toBeNull();
    expect(normalizeColorSpec('color=#12')).toBeNull();
    expect(normalizeColorSpec('color=#ggg')).toBeNull();
    expect(normalizeColorSpec('color=javascript:alert(1)')).toBeNull();
    expect(normalizeColorSpec('')).toBeNull();
    expect(normalizeColorSpec(null)).toBeNull();
  });
});

describe('Highlight extension', () => {
  test('renders ==text== as a mark with class mc-highlight', () => {
    expect(render('==important==')).toBe('<p><mark class="mc-highlight">important</mark></p>');
  });

  test('parses inline markdown inside the highlight', () => {
    expect(render('==**bold** and `code`==')).toBe(
      '<p><mark class="mc-highlight"><strong>bold</strong> and <code>code</code></mark></p>'
    );
  });

  test('does not match triple-equals sequences', () => {
    expect(render('===')).toBe('<p>===</p>');
    expect(render('====')).toBe('<p>====</p>');
    expect(render('===text===')).toBe('<p>===text===</p>');
    expect(render('====text====')).toBe('<p>====text====</p>');
    expect(render('===text==')).not.toContain('<mark');
  });

  test('does not match across newlines', () => {
    expect(render('==open\nclose==')).not.toContain('<mark');
  });

  test('unclosed highlight stays literal', () => {
    expect(render('==open')).toBe('<p>==open</p>');
  });

  test('leaves inline code untouched', () => {
    expect(render('`==not highlighted==`')).toBe('<p><code>==not highlighted==</code></p>');
  });
});

describe('Colour extension', () => {
  test.each(Object.keys(COLOR_PALETTE))('renders palette colour .%s', (name) => {
    expect(render(`[text]{.${name}}`)).toBe(
      `<p><span class="mc-color mc-color-${name}">text</span></p>`
    );
  });

  test('palette names are case-insensitive', () => {
    expect(render('[text]{.RED}')).toBe('<p><span class="mc-color mc-color-red">text</span></p>');
    expect(render('[text]{.Blue}')).toBe('<p><span class="mc-color mc-color-blue">text</span></p>');
  });

  test('renders custom #rrggbb and #rgb colours lower-cased in the style attribute', () => {
    expect(render('[text]{color=#e5461f}')).toBe(
      '<p><span class="mc-color mc-color-custom" style="color:#e5461f">text</span></p>'
    );
    expect(render('[text]{color=#ABC}')).toBe(
      '<p><span class="mc-color mc-color-custom" style="color:#abc">text</span></p>'
    );
  });

  test('parses inline markdown inside the coloured text', () => {
    expect(render('[**bold**]{.green}')).toBe(
      '<p><span class="mc-color mc-color-green"><strong>bold</strong></span></p>'
    );
  });

  test.each([
    '[text]{.chartreuse}',
    '[text]{color=#12}',
    '[text]{color=#ggg}',
    '[text]{color=javascript:alert(1)}',
    '[text]{color=red}',
    '[text]{',
    '[text]{.red',
  ])('leaves invalid colour spec %s literal', (markdown) => {
    const html = render(markdown);
    expect(html).not.toContain('mc-color');
    expect(html).toContain(markdown);
  });
});

describe('Subscript, superscript and underline extensions', () => {
  test('renders ~sub~ as <sub>', () => {
    expect(render('H~2~O')).toBe('<p>H<sub>2</sub>O</p>');
  });

  test('renders ^sup^ as <sup>', () => {
    expect(render('x^2^')).toBe('<p>x<sup>2</sup></p>');
  });

  test('renders ++text++ as <u>', () => {
    expect(render('++underlined++')).toBe('<p><u>underlined</u></p>');
  });

  test('preserves GFM strikethrough for ~~text~~', () => {
    expect(render('~~strike~~')).toBe('<p><del>strike</del></p>');
  });

  test('unclosed constructs stay literal', () => {
    expect(render('H~2O')).toBe('<p>H~2O</p>');
    expect(render('x^2')).toBe('<p>x^2</p>');
    expect(render('++open')).toBe('<p>++open</p>');
  });

  test('nested rich syntax combines cleanly', () => {
    expect(render('==[hot]{.red}==')).toBe(
      '<p><mark class="mc-highlight"><span class="mc-color mc-color-red">hot</span></mark></p>'
    );
  });
});

describe('Image width/caption syntax', () => {
  test('renders a plain image with lazy loading and async decoding', () => {
    expect(render('![alt text](assets/photo.png)')).toBe(
      '<p><img src="assets/photo.png" alt="alt text" loading="lazy" decoding="async"></p>'
    );
  });

  test('preserves alt inline markdown and optional title on plain images', () => {
    expect(render('![a *caption*](photo.png "Title")')).toBe(
      '<p><img src="photo.png" alt="a caption" title="Title" loading="lazy" decoding="async"></p>'
    );
  });

  test('renders width attribute for valid widths', () => {
    expect(render('![alt](photo.png){width=400}')).toBe(
      '<p><img src="photo.png" alt="alt" width="400" loading="lazy" decoding="async"></p>'
    );
    expect(render('![alt](photo.png){width=16}')).toContain('width="16"');
    expect(render('![alt](photo.png){width=4000}')).toContain('width="4000"');
  });

  test('renders caption inside a figure wrapper', () => {
    expect(render('![alt](photo.png){caption="My caption"}')).toBe(
      '<p><figure class="mc-figure"><img src="photo.png" alt="alt" loading="lazy" decoding="async">' +
        '<figcaption>My caption</figcaption></figure></p>'
    );
  });

  test('supports combined width + caption attributes in any order', () => {
    const expected =
      '<p><figure class="mc-figure"><img src="photo.png" alt="alt" width="400" loading="lazy" decoding="async">' +
      '<figcaption>My caption</figcaption></figure></p>';
    expect(render('![alt](photo.png){width=400 caption="My caption"}')).toBe(expected);
    expect(render('![alt](photo.png){caption="My caption" width=400}')).toBe(expected);
  });

  test('parses images with a titled destination and nested parentheses', () => {
    expect(render('![alt](photo.png "Title"){width=300}')).toBe(
      '<p><img src="photo.png" alt="alt" title="Title" width="300" loading="lazy" decoding="async"></p>'
    );
    expect(render('![alt](photo (1).png){width=300}')).toBe(
      '<p><img src="photo (1).png" alt="alt" width="300" loading="lazy" decoding="async"></p>'
    );
  });

  test.each([
    '[15]',
    '[4001]',
    '[12.5]',
    '[abc]',
  ])('ignores invalid width %s and leaves the braces literal', (invalid) => {
    const markdown = `![alt](photo.png){width=${invalid.slice(1, -1)}}`;
    const html = render(markdown);
    expect(html).toContain('<img src="photo.png" alt="alt" loading="lazy" decoding="async">');
    expect(html).toContain(`{width=${invalid.slice(1, -1)}}`);
    expect(html).not.toContain('width="');
  });

  test('falls back to a normal image when the attribute block has no valid attrs', () => {
    expect(render('![alt](photo.png){foo=bar}')).toBe(
      '<p><img src="photo.png" alt="alt" loading="lazy" decoding="async">{foo=bar}</p>'
    );
    expect(render('![alt](photo.png){caption=unquoted}')).toBe(
      '<p><img src="photo.png" alt="alt" loading="lazy" decoding="async">{caption=unquoted}</p>'
    );
    expect(render('![alt](photo.png){}')).toBe(
      '<p><img src="photo.png" alt="alt" loading="lazy" decoding="async">{}</p>'
    );
  });

  test('ignores unknown attrs when a valid attr is present', () => {
    expect(render('![alt](photo.png){foo=bar width=320}')).toBe(
      '<p><img src="photo.png" alt="alt" width="320" loading="lazy" decoding="async"></p>'
    );
  });

  test('escapes alt, src, title and caption HTML', () => {
    expect(render('![a < b](photo.png){caption="<script>alert(1)</script>"}')).toBe(
      '<p><figure class="mc-figure"><img src="photo.png" alt="a &lt; b" loading="lazy" decoding="async">' +
        '<figcaption>&lt;script&gt;alert(1)&lt;/script&gt;</figcaption></figure></p>'
    );
    const html = render('![x" onerror="alert(1)](photo.png "t\\""){width=200}');
    expect(html).toContain('alt="x&quot; onerror=&quot;alert(1)"');
    expect(html.match(/<img /g)).toHaveLength(1);
  });

  test('neutralises dangerous src schemes on plain and attributed images', () => {
    ['javascript:alert(1)', 'vbscript:msgbox(1)', 'data:text/html,<script>', 'file:///etc/x']
      .forEach((src) => {
        const plain = render(`![safe alt](${src})`);
        expect(plain).not.toContain('<img');
        expect(plain).not.toContain(src);
        expect(plain).toContain('safe alt');
        const attributed = render(`![safe alt](${src}){width=400}`);
        expect(attributed).not.toContain('<img');
        expect(attributed).toContain('safe alt');
      });
  });

  test('allows relative paths, http(s) URLs and data:image URIs', () => {
    ['assets/photo.png', '../photo.png', '/abs/photo.png', 'https://example.com/a.png', 'http://example.com/a.png', 'data:image/png;base64,AAA'].forEach((src) => {
      const html = render(`![alt](${src})`);
      expect(html).toContain(`src="${src}"`);
    });
  });

  test('image output sanitises cleanly with DOMPURIFY_CONFIG', () => {
    const clean = sanitize(render('![alt](photo.png){width=400 caption="My caption"}'));
    expect(clean).toContain('<figure class="mc-figure">');
    expect(clean).toContain('width="400"');
    expect(clean).toContain('loading="lazy"');
    expect(clean).toContain('decoding="async"');
    expect(clean).toContain('<figcaption>My caption</figcaption>');
  });
});

describe('Image helpers', () => {
  test('isValidImageWidth accepts integers 16..4000 only', () => {
    [16, 400, 4000, '16', '4000', ' 400 '].forEach((value) => {
      expect(isValidImageWidth(value)).toBe(true);
    });
    [15, 4001, 0, -1, 12.5, '12.5', 'abc', '', null, undefined, true].forEach((value) => {
      expect(isValidImageWidth(value)).toBe(false);
    });
  });

  test('normalizeSafeImageSrc allows safe sources and blocks dangerous schemes', () => {
    ['assets/a.png', './a.png', 'https://x.test/a.png', 'http://x.test/a.png', 'data:image/png;base64,AA', 'data:image/svg+xml;base64,AA', 'DATA:image/jpeg;base64,AA'].forEach(
      (value) => {
        expect(normalizeSafeImageSrc(value)).toBe(value);
      }
    );
    ['', '   ', 'javascript:alert(1)', ' JAVASCRIPT:alert(1)', 'vbscript:x', 'data:text/html,x', 'data:image/', 'java\tscript:alert(1)', null, 42].forEach(
      (value) => {
        expect(normalizeSafeImageSrc(value)).toBeNull();
      }
    );
  });

  test('renderImageToken accepts explicit width/caption fields and escapes them', () => {
    expect(
      renderImageToken({
        src: 'a.png',
        alt: 'hello',
        width: 300,
        caption: 'A <caption>',
      })
    ).toBe(
      '<figure class="mc-figure"><img src="a.png" alt="hello" width="300" loading="lazy" decoding="async">' +
        '<figcaption>A &lt;caption&gt;</figcaption></figure>'
    );
    expect(renderImageToken({ src: 'javascript:alert(1)', alt: '<b>' })).toBe('&lt;b&gt;');
  });
});

describe('XSS payloads through the marked pipeline', () => {
  test('plain text inside rich constructs is escaped', () => {
    expect(render('==a < b==')).toBe('<p><mark class="mc-highlight">a &lt; b</mark></p>');
    expect(render('[a & b]{.blue}')).toBe(
      '<p><span class="mc-color mc-color-blue">a &amp; b</span></p>'
    );
    const payload = render('==<script>alert(1)</script>==');
    const clean = sanitize(payload);
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('alert(1)');
  });

  test('markup produced by rich syntax is sanitised with DOMPURIFY_CONFIG', () => {
    const html = render('==[red]{.red}== ++u++ ~s~ ^p^ [custom]{color=#abc}');
    const clean = sanitize(html);
    expect(clean).toContain('<mark class="mc-highlight">');
    expect(clean).toContain('<span class="mc-color mc-color-red">');
    expect(clean).toContain('style="color:#abc"');
    expect(clean).toContain('<u>u</u>');
    expect(clean).toContain('<sub>s</sub>');
    expect(clean).toContain('<sup>p</sup>');
  });
});

describe('DOMPurify allowlist and style hook', () => {
  test('allows rich tags and attributes while removing dangerous markup', () => {
    const clean = sanitize(
      '<mark class="mc-highlight">hi</mark>' +
        '<span class="mc-color mc-color-red">red</span>' +
        '<span class="mc-color mc-color-custom" style="color:#e5461f">custom</span>' +
        '<u>u</u><sub>s</sub><sup>p</sup><kbd>Ctrl</kbd>' +
        '<figure><img src="x.png" loading="lazy" decoding="async" width="400"><figcaption>cap</figcaption></figure>' +
        '<script>alert(1)</script>' +
        '<img src="x" onerror="alert(1)">' +
        '<a href="javascript:alert(1)">link</a>'
    );
    expect(clean).toContain('<mark class="mc-highlight">hi</mark>');
    expect(clean).toContain('<span class="mc-color mc-color-red">red</span>');
    expect(clean).toContain(
      '<span class="mc-color mc-color-custom" style="color:#e5461f">custom</span>'
    );
    expect(clean).toContain('<u>u</u>');
    expect(clean).toContain('<sub>s</sub>');
    expect(clean).toContain('<sup>p</sup>');
    expect(clean).toContain('<kbd>Ctrl</kbd>');
    expect(clean).toContain('<figcaption>cap</figcaption>');
    expect(clean).toContain('loading="lazy"');
    expect(clean).toContain('decoding="async"');
    expect(clean).toContain('width="400"');
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('onerror');
    expect(clean).not.toContain('javascript:');
  });

  test('strips malicious style declarations and keeps only safe hex colours', () => {
    const clean = sanitize(
      '<span class="mc-color mc-color-custom" style="color:red;background:url(javascript:alert(1))">bad</span>' +
        '<span style="background:url(https://evil.example/x.png)">bad2</span>' +
        '<span style="color:#E5461F">good1</span>' +
        '<span style="color:#abc">good2</span>'
    );
    expect(clean).not.toContain('background');
    expect(clean).not.toContain('javascript');
    expect(clean).not.toContain('color:red');
    expect(clean).not.toContain('evil.example');
    expect(clean).toContain('style="color:#e5461f"');
    expect(clean).toContain('style="color:#abc"');
  });

  test('config lists the rich tags and image attributes', () => {
    expect(DOMPURIFY_CONFIG.ADD_TAGS).toEqual(
      expect.arrayContaining(['mark', 'u', 'sub', 'sup', 'kbd', 'figure', 'figcaption'])
    );
    expect(DOMPURIFY_CONFIG.ADD_ATTR).toEqual(
      expect.arrayContaining(['loading', 'decoding', 'width'])
    );
    expect(DOMPURIFY_CONFIG.ADD_TAGS).not.toContain('script');
    expect(DOMPURIFY_CONFIG.ALLOW_DATA_ATTR).not.toBe(true);
  });

  test('installRichSanitizerHooks is idempotent', () => {
    const instance = createDOMPurify(window);
    const addHook = jest.spyOn(instance, 'addHook');
    installRichSanitizerHooks(instance);
    installRichSanitizerHooks(instance);
    expect(addHook).toHaveBeenCalledTimes(1);
    expect(addHook).toHaveBeenCalledWith('afterSanitizeAttributes', expect.any(Function));
    addHook.mockRestore();
  });
});

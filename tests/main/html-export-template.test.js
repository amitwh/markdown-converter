/**
 * @jest-environment node
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const {
  BRAND,
  formatIstDate,
  formatIstIso,
  buildEmbeddedInterCss,
  buildBrandCss,
  buildHtmlStyleBlock,
  buildHtmlDocument,
} = require('../../src/main/HtmlExportTemplate');

const FONT_DIR = path.resolve(__dirname, '../../assets/fonts');

describe('HtmlExportTemplate — brand tokens and IST dates', () => {
  test('exposes the ConcreteInfo brand palette', () => {
    expect(BRAND).toEqual({
      brand: '#e5461f',
      brandDark: '#c93a18',
      brandLight: '#ff6b47',
      gray950: '#0d0b09',
      gray900: '#1c1917',
      gray800: '#292524',
      gray700: '#44403c',
      gray600: '#57534e',
      gray500: '#78716c',
      gray400: '#a8a29e',
      gray300: '#d6d3d1',
      gray200: '#e3e3e3',
      gray100: '#f5f5f4',
      gray50: '#fafbfc',
      info: '#0e9fd8',
      success: '#1a7a56',
      warning: '#eab308',
    });
  });

  test('formats dates as DD/MM/YYYY in IST', () => {
    expect(formatIstDate(new Date('2026-12-31T10:00:00Z'))).toBe('31/12/2026');
    expect(formatIstDate(new Date('2026-12-31T18:29:59Z'))).toBe('31/12/2026');
  });

  test('rolls over to the next IST day after 18:30 UTC', () => {
    expect(formatIstDate(new Date('2026-12-31T18:30:00Z'))).toBe('01/01/2027');
    expect(formatIstDate(new Date('2026-12-31T23:59:00Z'))).toBe('01/01/2027');
  });

  test('formats ISO 8601 timestamps with the +05:30 offset', () => {
    expect(formatIstIso(new Date('2026-12-31T18:29:00Z'))).toBe('2026-12-31T23:59:00+05:30');
    expect(formatIstIso(new Date('2026-12-31T18:30:00Z'))).toBe('2027-01-01T00:00:00+05:30');
    expect(formatIstIso(new Date('2026-06-15T00:00:00Z'))).toBe('2026-06-15T05:30:00+05:30');
  });
});

describe('HtmlExportTemplate — embedded Inter fonts', () => {
  test('embeds Regular, SemiBold and Bold as woff2 data URIs', () => {
    const css = buildEmbeddedInterCss();
    expect((css.match(/@font-face/g) || []).length).toBe(3);
    expect(css).toContain("font-family: 'Inter'");
    expect(css).toContain('font-weight: 400');
    expect(css).toContain('font-weight: 600');
    expect(css).toContain('font-weight: 700');
    expect((css.match(/data:font\/woff2;base64,/g) || []).length).toBe(3);
    expect((css.match(/format\('woff2'\)/g) || []).length).toBe(3);

    const regular = fs.readFileSync(path.join(FONT_DIR, 'Inter-Regular.woff2'));
    expect(css).toContain(regular.toString('base64').slice(0, 48));
  });

  test('omits a missing face gracefully and keeps the other faces', () => {
    const spy = jest.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
      if (String(filePath).endsWith('Inter-SemiBold.woff2')) {
        throw new Error('ENOENT');
      }
      return Buffer.from('fake-font-bytes');
    });
    try {
      const css = buildEmbeddedInterCss();
      expect((css.match(/@font-face/g) || []).length).toBe(2);
      expect(css).toContain('font-weight: 400');
      expect(css).not.toContain('font-weight: 600');
      expect(css).toContain('font-weight: 700');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('HtmlExportTemplate — branded CSS', () => {
  const css = buildBrandCss();

  test('declares design tokens in :root', () => {
    expect(css).toContain(':root');
    expect(css).toContain('--brand: #e5461f;');
    expect(css).toContain('--brand-dark: #c93a18;');
    expect(css).toContain('--brand-light: #ff6b47;');
    expect(css).toContain('--gray-950: #0d0b09;');
    expect(css).toContain('--gray-50: #fafbfc;');
    expect(css).toContain('--info: #0e9fd8;');
    expect(css).toContain('--success: #1a7a56;');
    expect(css).toContain('--warning: #eab308;');
    expect(css).toContain('--radius-4: 4px;');
    expect(css).toContain('--radius-8: 8px;');
    expect(css).toContain('--radius-12: 12px;');
    expect(css).toContain('--radius-16: 16px;');
    expect(css).toContain("--font-body: 'Inter', -apple-system, BlinkMacSystemFont");
    expect(css).toContain("--font-mono: 'Fira Code', 'JetBrains Mono'");
  });

  test('uses the 15px Inter body with a gray-50 page and white report card', () => {
    expect(css).toContain('font-size: 15px;');
    expect(css).toContain('line-height: 1.6;');
    expect(css).toContain('background: #fafbfc;');
    expect(css).toContain('color: #292524;');
    expect(css).toContain('max-width: 860px;');
    expect(css).toContain('padding: 40px;');
    expect(css).toContain('background: #ffffff;');
    expect(css).toContain('.ci-brand-bar');
    expect(css).toMatch(/\.ci-brand-bar\s*\{[^}]*height:\s*6px;[^}]*background:\s*#e5461f;/);
  });

  test('styles headings with the brand hierarchy', () => {
    expect(css).toMatch(
      /h1\s*\{[^}]*color:\s*#1c1917;[^}]*font-size:\s*30px;[^}]*font-weight:\s*800;/
    );
    expect(css).toMatch(/h1,\s*h2,\s*h3,\s*h4,\s*h5,\s*h6\s*\{[^}]*font-family:\s*'Inter'/);
    expect(css).toMatch(/h2\s*\{[^}]*color:\s*#c93a18;[^}]*font-size:\s*21px;/);
    expect(css).toMatch(/h3\s*\{[^}]*font-size:\s*17px;/);
    expect(css).toMatch(/h3\s*\{[^}]*color:\s*#1c1917;/);
    expect(css).toMatch(/h4\s*\{[^}]*font-size:\s*15px;/);
    expect(css).toMatch(/h4\s*\{[^}]*color:\s*#1c1917;/);
    expect(css).toMatch(/h5\s*\{[^}]*color:\s*#1c1917;/);
    expect(css).toMatch(/h6\s*\{[^}]*color:\s*#1c1917;/);
  });

  test('implements the branded table specification', () => {
    expect(css).toContain('border-collapse: collapse;');
    expect(css).toMatch(/th\s*\{[^}]*padding:\s*10px 12px;/);
    expect(css).toMatch(/th\s*\{[^}]*background:\s*#e5461f;/);
    expect(css).toMatch(/th\s*\{[^}]*color:\s*#ffffff;/);
    expect(css).toMatch(/th\s*\{[^}]*font-weight:\s*700;/);
    expect(css).toMatch(/th\s*\{[^}]*border:\s*1px solid #e3e3e3;/);
    expect(css).toMatch(/th\s*\{[^}]*text-align:\s*left;/);
    expect(css).toMatch(/td\s*\{[^}]*padding:\s*8px 12px;/);
    expect(css).toMatch(/td\s*\{[^}]*border:\s*1px solid #e3e3e3;/);
    expect(css).toMatch(/tbody tr:nth-child\(even\)\s*\{[^}]*background:\s*#fafbfc;/);
  });

  test('styles inline code and pre blocks without forcing a font-family', () => {
    expect(css).toMatch(/pre\s*\{[^}]*background:\s*#fafbfc;/);
    expect(css).toMatch(/pre\s*\{[^}]*border:\s*1px solid #e3e3e3;/);
    expect(css).toMatch(/pre\s*\{[^}]*border-radius:\s*8px;/);
    expect(css).toMatch(/pre\s*\{[^}]*padding:\s*14px 16px;/);
    expect(css).toMatch(/pre\s*\{[^}]*overflow-x:\s*auto;/);
    expect(css).toMatch(/pre\s*\{[^}]*line-height:\s*1\.45;/);
    expect(css).toMatch(/pre\s*\{[^}]*font-size:\s*13px;/);
    expect(css).toMatch(/pre code\s*\{[^}]*background:\s*transparent;/);
    expect(css).toMatch(/pre code\s*\{[^}]*padding:\s*0;/);
    expect(css).toMatch(/code\s*\{[^}]*background:\s*#f5f5f4;/);
    expect(css).toMatch(/code\s*\{[^}]*border:\s*1px solid #e3e3e3;/);
    expect(css).toMatch(/code\s*\{[^}]*border-radius:\s*4px;/);
    expect(css).toMatch(/code\s*\{[^}]*padding:\s*1px 5px;/);
    expect(css).toMatch(/code\s*\{[^}]*font-size:\s*0\.9em;/);

    const rulePattern = /([^{}]+)\{([^}]*)\}/g;
    let match;
    while ((match = rulePattern.exec(css)) !== null) {
      const selector = match[1];
      const body = match[2];
      if (/(^|[\s,>])(pre|code)([\s,{:]|$)/.test(selector)) {
        expect(body).not.toContain('font-family');
      }
    }
  });

  test('styles links, blockquotes, rules, images, lists and footer', () => {
    expect(css).toMatch(/a\s*\{[^}]*color:\s*#0e9fd8;/);
    expect(css).toMatch(/blockquote\s*\{[^}]*border-left:\s*3px solid #e3e3e3;/);
    expect(css).toMatch(/blockquote\s*\{[^}]*color:\s*#57534e;/);
    expect(css).toMatch(/hr\s*\{[^}]*border-top:\s*1px solid #e3e3e3;/);
    expect(css).toMatch(/img\s*\{[^}]*max-width:\s*100%;/);
    expect(css).toMatch(/img\s*\{[^}]*border-radius:\s*8px;/);
    expect(css).toContain('ul,\nol');
    expect(css).toMatch(/\.ci-footer\s*\{[^}]*margin-top:\s*40px;/);
    expect(css).toMatch(/\.ci-footer\s*\{[^}]*padding-top:\s*12px;/);
    expect(css).toMatch(/\.ci-footer\s*\{[^}]*border-top:\s*1px solid #e3e3e3;/);
    expect(css).toMatch(/\.ci-footer\s*\{[^}]*font-size:\s*12px;/);
    expect(css).toMatch(/\.ci-footer\s*\{[^}]*color:\s*#78716c;/);
  });

  test('injects caller monospace CSS last, unchanged', () => {
    const monospaceCss = 'code, pre { font-family: "Marker Mono", monospace; }';
    const withMono = buildBrandCss({ monospaceCss });
    expect(withMono).toContain(monospaceCss);
    expect(withMono.endsWith(monospaceCss)).toBe(true);
  });

  test('includes A4 print rules that keep ASCII code unwrapped', () => {
    expect(css).toMatch(/@page\s*\{[^}]*size:\s*A4;[^}]*margin:\s*20mm 16mm;/);
    const printIndex = css.indexOf('@media print');
    expect(printIndex).toBeGreaterThan(-1);
    const printCss = css.slice(printIndex);
    expect(printCss).toContain('background: #ffffff;');
    expect(printCss).toContain('box-shadow: none;');
    expect(printCss).toMatch(/pre\s*\{[^}]*white-space:\s*pre;/);
    expect(printCss).toMatch(/pre\s*\{[^}]*overflow:\s*visible;/);
    expect(printCss).toMatch(/pre\s*\{[^}]*font-size:\s*11px;/);
    expect(printCss).toContain('pre,\n  tr,\n  img {\n    page-break-inside: avoid;\n  }');
  });

  test('provides dark-mode tokens and keeps print light after dark mode', () => {
    const darkIndex = css.indexOf('@media (prefers-color-scheme: dark)');
    const printIndex = css.indexOf('@media print');
    expect(darkIndex).toBeGreaterThan(-1);
    expect(printIndex).toBeGreaterThan(darkIndex);
    const darkCss = css.slice(darkIndex, printIndex);
    expect(darkCss).toContain('background: #0d0b09;');
    expect(darkCss).toContain('background: #1c1917;');
    expect(darkCss).toContain('color: #e7e5e4;');
    expect(darkCss).toContain('#44403c');
    expect(darkCss).toContain('color: #fafaf9;');
    expect(darkCss).toContain('color: #ff6b47;');
    expect(darkCss).toContain('background: #e5461f;');
    expect(darkCss).toContain('color: #ffffff;');
    expect(darkCss).toContain('background: #292524;');
  });

  test('tolerates empty options', () => {
    expect(() => buildBrandCss()).not.toThrow();
    expect(() => buildBrandCss({})).not.toThrow();
    expect(() => buildBrandCss({ monospaceCss: '' })).not.toThrow();
    expect(buildBrandCss().length).toBeGreaterThan(1000);
  });
});

describe('HtmlExportTemplate — buildHtmlDocument', () => {
  const date = new Date('2026-12-31T18:30:00Z');

  test('renders a complete standalone document with the default chrome', () => {
    const html = buildHtmlDocument({ date });
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<meta charset="UTF-8">');
    expect(html).toContain(
      '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
    );
    expect(html).toContain('<title>Exported Document</title>');
    expect(html).toContain('<main class="ci-report">');
    expect(html).toContain('<div class="ci-brand-bar" aria-hidden="true"></div>');
    expect(html).toContain('<footer class="ci-footer">ConcreteInfo · 01/01/2027 (IST)</footer>');
    expect(html).toContain('</main>');
    expect(html).toContain('</html>');
  });

  test('escapes title, description, og tags and footer text', () => {
    const html = buildHtmlDocument({
      title: 'A <B> & "C" \'D\'',
      description: 'Compare x < y & "quoted"',
      footerText: '<b>Footer</b> & more',
      date,
    });
    expect(html).toContain('<title>A &lt;B&gt; &amp; &quot;C&quot; &#39;D&#39;</title>');
    expect(html).toContain(
      '<meta name="description" content="Compare x &lt; y &amp; &quot;quoted&quot;">'
    );
    expect(html).toContain(
      '<meta property="og:title" content="A &lt;B&gt; &amp; &quot;C&quot; &#39;D&#39;">'
    );
    expect(html).toContain(
      '<meta property="og:description" content="Compare x &lt; y &amp; &quot;quoted&quot;">'
    );
    expect(html).toContain(
      '<footer class="ci-footer">&lt;b&gt;Footer&lt;/b&gt; &amp; more</footer>'
    );
  });

  test('includes a generator meta tag', () => {
    const html = buildHtmlDocument({ date });
    expect(html).toContain('<meta name="generator"');
  });

  test('preserves rendered bodyHtml as-is', () => {
    const bodyHtml =
      '<article class="doc"><h1>Report</h1><p>Body <strong>raw</strong> &amp; unescaped.</p></article>';
    const html = buildHtmlDocument({ bodyHtml, date });
    expect(html).toContain(bodyHtml);
    expect(html.indexOf(bodyHtml)).toBeGreaterThan(html.indexOf('class="ci-brand-bar"'));
    expect(html.indexOf(bodyHtml)).toBeLessThan(html.indexOf('<footer class="ci-footer">'));
  });

  test('passes monospaceCss into the inline style unchanged', () => {
    const monospaceCss = '.export-mono-marker { font-family: "Export Mono", monospace; }';
    const html = buildHtmlDocument({ monospaceCss, date });
    expect(html).toContain(`<style>\n${buildBrandCss({ monospaceCss })}`);
    expect(html).toContain(monospaceCss);
  });

  test('embeds fonts and uses no external resources or scripts', () => {
    const html = buildHtmlDocument({ bodyHtml: '<p>Hello</p>', date });
    expect(html).toContain('data:font/woff2;base64,');
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toContain('@import');
  });

  test('appends export theme CSS inside the same inline style block', () => {
    const themeCss = '/* Export theme: Modern */\nh2 { color: #1E4FD8; }';
    const brand = buildBrandCss({ themeCss });
    expect(brand).toContain('/* Export theme: Modern */');
    expect(brand.indexOf(themeCss)).toBeGreaterThan(brand.indexOf('.ci-report'));

    const html = buildHtmlDocument({ themeCss, date });
    expect(html).toContain('/* Export theme: Modern */');
    expect(html).toContain('h2 { color: #1E4FD8; }');
    expect(html).not.toMatch(/<link\b/i);
  });

  test('buildHtmlStyleBlock embeds base brand CSS plus selected theme CSS', () => {
    const modern = buildHtmlStyleBlock({ themeId: 'modern' });
    expect(modern.startsWith('<style>')).toBe(true);
    expect(modern.trim().endsWith('</style>')).toBe(true);
    expect(modern).toContain('.ci-report');
    expect(modern).toContain('/* Export theme: Modern */');
    expect(modern).toContain('#1E4FD8');

    const brand = buildHtmlStyleBlock({ themeId: 'default' });
    expect(brand).toContain('.ci-report');
    expect(brand).not.toContain('/* Export theme:');
    expect(brand).not.toContain('<link');
  });

  test('Pandoc --include-in-header exports the theme CSS inline with no stylesheet link', () => {
    const platform = process.platform === 'win32' ? 'win32' : process.platform;
    const exe = process.platform === 'win32' ? 'pandoc.exe' : 'pandoc';
    const pandocPath = path.resolve(__dirname, '../../bin', platform, exe);
    if (!fs.existsSync(pandocPath)) return; // pandoc binary not downloaded in this checkout
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-html-export-'));
    try {
      const input = path.join(tmpDir, 'doc.md');
      const style = path.join(tmpDir, 'style.html');
      const output = path.join(tmpDir, 'doc.html');
      fs.writeFileSync(input, '# Title\n\nBody text.\n');
      fs.writeFileSync(
        style,
        buildHtmlStyleBlock({
          themeId: 'classic',
          monospaceCss: 'code { font-family: monospace; }',
        })
      );
      execFileSync(pandocPath, [input, '-s', `--include-in-header=${style}`, '-o', output]);
      const html = fs.readFileSync(output, 'utf-8');
      expect(html).toContain('<style>');
      expect(html).toContain('.ci-report');
      expect(html).toContain('/* Export theme: Classic */');
      expect(html).toContain('#1F3A5F');
      expect(html).toContain('code { font-family: monospace; }');
      expect(html).not.toMatch(/rel="stylesheet"/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('handles empty options without printing undefined values', () => {
    const html = buildHtmlDocument();
    expect(html).toContain('<title>Exported Document</title>');
    expect(html).not.toContain('undefined');
    expect(html).toContain('<footer class="ci-footer">ConcreteInfo · ');
    const empty = buildHtmlDocument({});
    expect(empty.startsWith('<!DOCTYPE html>')).toBe(true);
  });
});

/**
 * @jest-environment node
 */
const { buildDependenciesHtml } = require('../../src/main/DependenciesDialog');

describe('buildDependenciesHtml', () => {
  const html = buildDependenciesHtml();

  test('renders a complete HTML document', () => {
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('</html>');
    expect(html).toContain('<title>Dependencies &amp; Requirements</title>');
  });

  test('uses the uniform light CAMS2 dialog surface', () => {
    expect(html).toContain('background: #f7f8fa');
    expect(html).toContain('#e3e6ea');
    expect(html).toContain('Inter');
    expect(html).toContain('#e5461f');
    expect(html).toContain('border-radius: 12px');
    expect(html).not.toContain('linear-gradient');
  });

  test('lists the required and optional tools with their links', () => {
    [
      'Pandoc',
      'https://pandoc.org/installing.html',
      'FFmpeg',
      'https://ffmpeg.org/download.html',
      'ImageMagick',
      'https://imagemagick.org/script/download.php',
      'LibreOffice',
      'https://www.libreoffice.org/download/download/',
      'MiKTeX / TeX Live',
      'https://miktex.org/download',
      'MarkItDown',
      'https://github.com/microsoft/markitdown',
    ].forEach((text) => {
      expect(html).toContain(text);
    });
    expect(html).toContain('Required');
    expect(html).toContain('Optional');
  });

  test('lists the bundled libraries', () => {
    ['@cantoo/pdf-lib', 'marked', 'highlight.js', 'DOMPurify'].forEach((name) => {
      expect(html).toContain(name);
    });
    expect(html).toContain('PDF manipulation library');
    expect(html).toContain('Markdown parser');
    expect(html).toContain('Syntax highlighting');
    expect(html).toContain('HTML sanitization');
  });

  test('links open externally and safely', () => {
    const anchors = html.match(/<a\s[^>]*>/g) || [];
    expect(anchors.length).toBe(6);
    anchors.forEach((anchor) => {
      expect(anchor).toContain('target="_blank"');
      expect(anchor).toContain('rel="noopener"');
      expect(anchor).toContain('href="https://');
    });
  });

  test('has no one-sided accent borders or per-status card colours', () => {
    expect(html).not.toMatch(/border-left/);
    expect(html).not.toMatch(/border-right/);
    expect(html).not.toMatch(/\.required\b/);
    expect(html).not.toMatch(/\.optional\b/);
    expect(html).not.toContain('#fff3cd');
    expect(html).not.toContain('#d4edda');
    expect(html).not.toContain('#ffc107');
    expect(html).not.toContain('#28a745');
  });

  test('is static HTML with no scripts or external resources', () => {
    expect(html).not.toContain('<script');
    expect(html).not.toMatch(/<link\s/);
    expect(html).not.toMatch(/<(img|iframe)\s/);
  });

  test('uses one uniform card style for every entry', () => {
    expect(html.match(/\.card\s*\{/g)).toHaveLength(1);
    expect(html).not.toMatch(/\.card\.(required|optional)/);
  });
});

/**
 * @jest-environment node
 */
const fs = require('fs');
const path = require('path');
const { buildHelpGuideHtml, GUIDE_IMAGES } = require('../../src/main/HelpGuide');

describe('buildHelpGuideHtml', () => {
  const html = buildHelpGuideHtml({ version: '4.19.3' });

  test('renders a complete, script-free HTML document', () => {
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('</html>');
    expect(html).toContain('<title>User Guide &amp; Features — MarkdownConverter</title>');
    expect(html).toContain('lang="en"');
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/on\w+\s*=/i);
  });

  test('uses the light CAMS2 surface and Inter typography', () => {
    expect(html).toContain('background: #f7f8fa');
    expect(html).toContain('Inter');
    expect(html).toContain('#e5461f');
    expect(html).toContain('#c93a18');
  });

  test('includes the version pill when supplied and omits it otherwise', () => {
    expect(html).toContain('Version 4.19.3');
    expect(buildHelpGuideHtml()).not.toContain('Version undefined');
    expect(buildHelpGuideHtml()).not.toContain('class="version"');
  });

  test('table of contents and category links point to real section/subsection ids', () => {
    const ids = new Set(
      [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1])
    );
    const internalLinks = [...html.matchAll(/href="#([^"]+)"/g)].map((match) => match[1]);
    expect(internalLinks.length).toBeGreaterThan(20);
    internalLinks.forEach((target) => {
      expect(ids.has(target)).toBe(true);
    });
    // AI categories are linked directly from the table of contents.
    expect(html).toContain('href="#ai-providers-setup"');
    expect(html).toContain('href="#ai-local-gguf-gpu-acceleration"');
    expect(html).toContain('href="#ai-chat-panel-features"');
    expect(html).toContain('class="toc-sub"');
  });

  test('embeds supplied images as captioned figures and omits missing ones', () => {
    const withImages = buildHelpGuideHtml({
      version: '4.19.6',
      images: {
        editor: 'data:image/webp;base64,AAA',
        'ai-chat-light': 'data:image/webp;base64,BBB',
        'ai-chat-dark': 'data:image/webp;base64,CCC',
      },
    });
    expect(withImages).toContain('<figure class="guide-figure">');
    expect(withImages).toContain('src="data:image/webp;base64,AAA"');
    expect(withImages).toContain('src="data:image/webp;base64,BBB"');
    expect(withImages).toContain('src="data:image/webp;base64,CCC"');
    expect(withImages).toContain('alt="MarkdownConverter editor with live preview');
    expect(withImages).toContain('figcaption');
    expect(withImages).toContain('guide-figures-grid');

    const noImages = buildHelpGuideHtml();
    expect(noImages).not.toContain('<figure');
    expect(noImages).not.toContain('data:image/');
  });

  test('help image metadata files exist in assets/help', () => {
    const root = path.resolve(__dirname, '..', '..');
    const keys = Object.keys(GUIDE_IMAGES);
    expect(keys.length).toBeGreaterThanOrEqual(6);
    keys.forEach((key) => {
      const meta = GUIDE_IMAGES[key];
      expect(meta.file).toMatch(/\.webp$/);
      expect(meta.alt.length).toBeGreaterThan(10);
      expect(meta.caption.length).toBeGreaterThan(5);
      expect(fs.existsSync(path.join(root, 'assets', 'help', meta.file))).toBe(true);
    });
  });

  test('covers the key feature sections', () => {
    [
      'getting-started',
      'writing',
      'ai',
      'export',
      'pdf-office',
      'flowchart',
      'workflow',
      'accessibility',
      'security',
      'shortcuts',
      'troubleshooting',
    ].forEach((id) => {
      expect(html).toContain(`id="${id}"`);
    });
  });

  test('documents the v5 features and abilities', () => {
    [
      'Local GGUF',
      'Vulkan',
      'Streaming &amp; Stop',
      'Batch Jobs',
      'multi-page',
      'Template Manager',
      'JSON import/export',
      'English and Hindi',
      'prefers-reduced-motion',
      'Content-Security-Policy',
      'PDF Annotations',
      'Office preview',
      'AI Slop Checker',
      'Publish',
      'Diagnostics',
    ].forEach((needle) => {
      expect(html).toContain(needle);
    });
  });

  test('uses one h1 and hierarchical h2/h3 headings', () => {
    expect((html.match(/<h1>/g) || []).length).toBe(1);
    expect((html.match(/<h2>/g) || []).length).toBeGreaterThanOrEqual(10);
    expect((html.match(/<h3\b/g) || []).length).toBeGreaterThanOrEqual(4);
  });

  test('renders the shortcut table with accessible headers', () => {
    expect(html).toContain('<th scope="col">Action</th>');
    expect(html).toContain('<th scope="col">Shortcut</th>');
    expect(html).toContain('<kbd>Ctrl+Shift+P</kbd>');
    expect(html).toContain('<kbd>Ctrl+K</kbd>');
    expect(html).toContain('<kbd>Ctrl+Alt+D / Ctrl+Alt+Q</kbd>');
  });

  test('external links open safely without an opener', () => {
    const anchors = html.match(/<a\s[^>]*target="_blank"[^>]*>/g) || [];
    expect(anchors.length).toBeGreaterThanOrEqual(3);
    anchors.forEach((anchor) => {
      expect(anchor).toContain('rel="noopener"');
    });
  });

  test('escapes interpolated values', () => {
    const escaped = buildHelpGuideHtml({ version: '<img src=x onerror=alert(1)>' });
    expect(escaped).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(escaped).not.toContain('<img src=x');
  });

  test('contains no unfinished markers', () => {
    expect(html).not.toMatch(/\b(TODO|FIXME|TBD|placeholder|stub)\b/i);
  });
});

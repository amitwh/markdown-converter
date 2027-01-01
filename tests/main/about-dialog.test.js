/**
 * @jest-environment node
 */
const { buildAboutHtml } = require('../../src/main/AboutDialog');

describe('buildAboutHtml', () => {
  const base = {
    version: '4.18.0',
    electron: '45.4.1',
    chromium: '156.0.0.0',
    node: '24.22.0',
    buildDate: '2026-11-21',
    buildCommit: '8374efc9abcdef',
    iconSrc: 'data:image/png;base64,ICON',
    logoSrc: 'data:image/png;base64,LOGO',
  };

  test('renders a complete HTML document', () => {
    const html = buildAboutHtml(base);
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('</html>');
    expect(html).toContain('<title>About ConcreteInfo PageWeaver</title>');
  });

  test('uses the light CAMS2 dialog surface, never the old dark gradient', () => {
    const html = buildAboutHtml(base);
    expect(html).toContain('background: #f7f8fa');
    expect(html).toContain('#e5461f');
    expect(html).toContain('Inter');
    expect(html).not.toContain('linear-gradient');
    expect(html).not.toContain('#0d0b09) 100%');
    expect(html).not.toContain('color: #e3e3e3');
  });

  test('interpolates the version into the brand pill', () => {
    const html = buildAboutHtml(base);
    expect(html).toContain('<div class="version">Version 4.18.0</div>');
    expect(html).toContain('background: #fdece7');
  });

  test('build line includes runtime versions, date and short commit', () => {
    const html = buildAboutHtml(base);
    expect(html).toContain('Electron 45.4.1');
    expect(html).toContain('Chromium 156.0.0.0');
    expect(html).toContain('Built 2026-11-21');
    expect(html).toContain('(8374efc)');
    expect(html).not.toContain('8374efc9abcdef');
  });

  test('includes the Node runtime version when supplied', () => {
    const html = buildAboutHtml(base);
    expect(html).toContain('Node 24.22.0');
    expect(html).not.toContain('Node undefined');
  });

  test('omits missing build metadata instead of printing placeholders', () => {
    const html = buildAboutHtml({ version: '1.0.0' });
    expect(html).toContain('Version 1.0.0');
    expect(html).not.toContain('Electron undefined');
    expect(html).not.toContain('Node undefined');
    expect(html).not.toContain('Built undefined');
    expect(html).not.toContain('undefined');
  });

  test('embeds the supplied image data URIs', () => {
    const html = buildAboutHtml(base);
    expect(html).toContain('src="data:image/png;base64,ICON"');
    expect(html).toContain('src="data:image/png;base64,LOGO"');
  });

  test('includes ConcreteInfo links', () => {
    const html = buildAboutHtml(base);
    expect(html).toContain('href="https://concreteinfo.in"');
    expect(html).toContain('>concreteinfo.in<');
    expect(html).toContain('href="https://concreteinfo.online"');
    expect(html).toContain('>concreteinfo.online<');
    expect(html).toContain('href="https://github.com/amitwh/pageweaver"');
    expect(html).toContain('href="https://github.com/amitwh/pageweaver#readme"');
    expect(html).toContain('href="https://github.com/amitwh/pageweaver/issues"');
    expect(html).toContain('href="mailto:amit.wh@gmail.com"');
  });

  test('lists the other open-source projects by ConcreteInfo', () => {
    const html = buildAboutHtml(base);
    [
      'https://github.com/amitwh/ConcreteInfo_CurveStudio',
      'https://github.com/amitwh/GitHubDesktopLinux',
      'https://github.com/amitwh/pc-power-calculator',
      'https://github.com/amitwh/snakes-ladders',
    ].forEach((url) => {
      expect(html).toContain(`href="${url}"`);
    });
    expect(html).toContain('ConcreteInfo CurveStudio');
    expect(html).toContain('GitHub Desktop Linux');
    expect(html).toContain('PC Power Calculator');
    expect(html).toContain('Snakes &amp; Ladders');
    expect(html).toContain('href="https://github.com/amitwh"');
    expect(html).toContain('Browse all projects on GitHub');
    expect(html).not.toContain('github.com/amitwh/pdfeditor');
    expect(html).not.toContain('github.com/amitwh/linoffice');
  });

  test('external links open in a new window without a window opener', () => {
    const html = buildAboutHtml(base);
    const anchors = html.match(/<a\s[^>]*>/g) || [];
    expect(anchors.length).toBeGreaterThan(0);
    anchors.forEach((anchor) => {
      expect(anchor).toContain('target="_blank"');
      expect(anchor).toContain('rel="noopener"');
    });
  });

  test('uses no one-sided coloured accent borders', () => {
    const html = buildAboutHtml(base);
    expect(html).not.toMatch(/border-left\s*:/);
    expect(html).not.toMatch(/border-right\s*:/);
  });

  test('states the description, license and copyright in the footer', () => {
    const html = buildAboutHtml(base);
    expect(html).toContain('100% open source (MIT)');
    expect(html).toContain('A ConcreteInfo product');
    expect(html).toContain('Write. Shape. Transform.');
    expect(html).toContain('License: MIT');
    expect(html).toContain('© 2024-2026 ConcreteInfo. All rights reserved.');
  });

  test('tolerates being called with no arguments', () => {
    const html = buildAboutHtml();
    expect(html).toContain('Version');
    expect(html).toContain('</html>');
    expect(html).not.toContain('undefined');
  });
});

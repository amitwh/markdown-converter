const fs = require('fs');
const path = require('path');
const ExportCss = require('../src/main/ExportCss');

describe('ExportCss.build', () => {
  // Per-test fixture dir (not the shared tests/fixtures/ used by snapshot fixtures).
  const fakeFontDir = path.join(__dirname, 'fixtures-css');
  const fakeFontPath = path.join(fakeFontDir, 'fake.woff2');
  const fakeTtfPath = path.join(fakeFontDir, 'fake.ttf');
  const fixture = Buffer.from('woff2-binary-fake-data');

  beforeAll(() => {
    fs.mkdirSync(fakeFontDir, { recursive: true });
    fs.writeFileSync(fakeFontPath, fixture);
    fs.writeFileSync(fakeTtfPath, fixture);
  });
  afterAll(() => fs.rmSync(fakeFontDir, { recursive: true, force: true }));

  test('emits a self-contained CSS with embedded @font-face', () => {
    const css = ExportCss.build({
      activeFontPath: fakeFontPath,
      family: 'JetBrains Mono',
      weight: 400,
      ligatures: false,
    });
    expect(css).toMatch(/@font-face\s*\{[^}]*src:\s*url\('data:font\/woff2;base64,/);
    expect(css).toContain("format('woff2')");
    expect(css).toContain("font-family: 'JetBrains Mono'");
    expect(css).toMatch(/font-feature-settings:[^;]*liga[^;]*0/);
  });

  test('embeds TTF files with the correct MIME type and format hint', () => {
    const css = ExportCss.build({
      activeFontPath: fakeTtfPath,
      family: 'Fira Code',
      weight: 400,
      ligatures: true,
    });
    expect(css).toContain('data:font/ttf;base64,');
    expect(css).toContain("format('truetype')");
    expect(css).not.toContain("format('woff2')");
  });

  test('falls back to family-only CSS when font path is missing', () => {
    const css = ExportCss.build({
      activeFontPath: null,
      family: 'Fira Code',
      weight: 700,
      ligatures: true,
    });
    expect(css).not.toContain('data:font/');
    expect(css).toContain("font-family: 'Fira Code'");
  });

  test('uses a monospace fallback chain with Fira Code, JetBrains Mono and system fonts', () => {
    const css = ExportCss.build({
      activeFontPath: null,
      family: 'JetBrains Mono',
    });
    expect(css).toContain(
      "font-family: 'JetBrains Mono', 'Fira Code', 'Cascadia Mono', 'SF Mono', 'Menlo', 'Monaco', 'Consolas', 'DejaVu Sans Mono', 'Liberation Mono', 'Courier New', monospace;"
    );
  });

  test('builds a complete stack without duplicating the active family', () => {
    const stack = ExportCss.monospaceFontStack('Fira Code');
    expect(stack.startsWith("'Fira Code', 'JetBrains Mono',")).toBe(true);
    expect(stack.split("'Fira Code'")).toHaveLength(2);
    expect(stack.endsWith(', monospace')).toBe(true);
  });
});

/** @jest-environment node */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'cams2-theme.css'), 'utf8');

function toolbarButtonIds() {
  const start = html.indexOf('<div class="toolbar">');
  const end = html.indexOf('<div class="breadcrumb-bar"', start);
  const block = html.slice(start, end);
  return [...block.matchAll(/id="(btn-[a-z0-9-]+)"/g)].map((match) => match[1]);
}

describe('toolbar icon accents', () => {
  const ids = toolbarButtonIds();

  test('finds the Markdown toolbar buttons', () => {
    expect(ids.length).toBeGreaterThanOrEqual(20);
    expect(ids).toEqual(expect.arrayContaining(['btn-bold', 'btn-italic', 'btn-link', 'btn-find']));
  });

  test('every toolbar button has light and dark accent tokens', () => {
    ids.forEach((id) => {
      const ruleIndex = css.indexOf(`.toolbar button#${id}`);
      expect(ruleIndex).toBeGreaterThan(-1);
      const rule = css.slice(ruleIndex, css.indexOf('}', ruleIndex) + 1);
      expect(rule).toMatch(/--toolbar-accent-light:\s*#[0-9a-f]{6}/i);
      expect(rule).toMatch(/--toolbar-accent-dark:\s*#[0-9a-f]{6}/i);
    });
  });

  test('toolbar buttons use the accent variable and avoid pill backgrounds', () => {
    expect(css).toMatch(/\.toolbar button\s*\{[^}]*color:\s*var\(--toolbar-accent\)/);
    expect(css).toMatch(
      /body\[data-app-theme\] \.toolbar button\s*\{[^}]*background:\s*transparent[^}]*color:\s*var\(--toolbar-accent\)/
    );
    expect(css).toMatch(/body\[data-app-theme='dark'\] \.toolbar button\s*\{[^}]*color:\s*var\(--toolbar-accent\)/);
  });
});

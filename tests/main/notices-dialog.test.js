/**
 * @jest-environment node
 */
const { buildNoticesHtml } = require('../../src/main/NoticesDialog');

describe('buildNoticesHtml', () => {
  const html = buildNoticesHtml({
    notices: 'Third-party notices body',
    sources: 'Source offers body',
  });

  test('renders a complete HTML document', () => {
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('</html>');
    expect(html).toContain('<title>Third-Party Notices</title>');
  });

  test('uses the light CAMS2 dialog surface', () => {
    expect(html).toContain('background: #f7f8fa');
    expect(html).toContain('#e3e6ea');
    expect(html).toContain('#e5461f');
    expect(html).toContain('Inter');
    expect(html).not.toContain('#4a90d9');
    expect(html).not.toContain('body.dark');
    expect(html).not.toMatch(/border-left\s*:/);
    expect(html).not.toMatch(/border-right\s*:/);
  });

  test('includes both tab buttons and both documents', () => {
    expect(html).toContain('id="tab-notices"');
    expect(html).toContain('id="tab-sources"');
    expect(html).toContain('>Notices</button>');
    expect(html).toContain('>Source Offers</button>');
    expect(html).toContain('Third-party notices body');
    expect(html).toContain('Source offers body');
  });

  test('escapes script markup in notices content', () => {
    const escaped = buildNoticesHtml({
      notices: '<script>alert(1)</script>',
      sources: 'safe',
    });
    expect(escaped).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(escaped).not.toContain('<script>alert(1)');
    expect(escaped).not.toContain('</script>alert');
  });

  test('escapes HTML entities in both documents', () => {
    const escaped = buildNoticesHtml({
      notices: '<b>Notices</b> & friends',
      sources: '<i>Sources</i>',
    });
    expect(escaped).toContain('&lt;b&gt;Notices&lt;/b&gt; &amp; friends');
    expect(escaped).toContain('&lt;i&gt;Sources&lt;/i&gt;');
  });

  test('handles missing documents gracefully', () => {
    const empty = buildNoticesHtml();
    expect(empty).toContain('const notices = "";');
    expect(empty).toContain('const sources = "";');
  });
});

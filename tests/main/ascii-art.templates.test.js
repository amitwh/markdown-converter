/**
 * @jest-environment node
 *
 * Per-template snapshot tests. Templates are static strings; the snapshot
 * catches accidental edits during refactors.
 */
const AsciiArtTemplates = require('../../src/main/AsciiArt.templates');

const TEMPLATE_NAMES = [
  'arrow-right',
  'arrow-down',
  'arrow-up',
  'decision',
  'process',
  'flowchart',
  'sequence',
  'network',
  'hierarchy',
  'header',
  'note',
  'warning',
  'info',
  'divider',
  'separator',
  'banner',
  'checklist',
  'progress-bar',
  'table-simple',
];

describe('AsciiArt.templates', () => {
  test.each(TEMPLATE_NAMES)('%s', (name) => {
    expect(AsciiArtTemplates.getTemplate(name)).toMatchSnapshot();
  });

  test('returns empty string for unknown name', () => {
    expect(AsciiArtTemplates.getTemplate('nope')).toBe('');
  });

  test('ASCII_TEMPLATES object exposes all 19 names', () => {
    expect(Object.keys(AsciiArtTemplates.ASCII_TEMPLATES).sort()).toEqual(
      TEMPLATE_NAMES.slice().sort()
    );
  });

  test('TEMPLATE_CATEGORIES classifies every template exactly once', () => {
    const categories = AsciiArtTemplates.TEMPLATE_CATEGORIES;
    expect(Object.keys(categories)).toEqual(['arrows', 'shapes', 'frames', 'tables']);
    const seen = [];
    for (const meta of Object.values(categories)) {
      expect(typeof meta.label).toBe('string');
      for (const name of meta.templates) seen.push(name);
    }
    expect(seen.slice().sort()).toEqual(TEMPLATE_NAMES.slice().sort());
  });

  test('getTemplateMeta returns category metadata and null for unknown names', () => {
    expect(AsciiArtTemplates.getTemplateMeta('arrow-right')).toEqual({
      name: 'arrow-right',
      category: 'arrows',
      categoryLabel: 'Arrows',
    });
    expect(AsciiArtTemplates.getTemplateMeta('flowchart').category).toBe('shapes');
    expect(AsciiArtTemplates.getTemplateMeta('note').category).toBe('frames');
    expect(AsciiArtTemplates.getTemplateMeta('table-simple').category).toBe('tables');
    expect(AsciiArtTemplates.getTemplateMeta('nope')).toBeNull();
    expect(AsciiArtTemplates.getTemplateMeta(null)).toBeNull();
  });

  test('category metadata lists match the specified classification', () => {
    const { TEMPLATE_CATEGORIES: c } = AsciiArtTemplates;
    expect(c.arrows.templates).toEqual(['arrow-right', 'arrow-down', 'arrow-up']);
    expect(c.shapes.templates).toEqual([
      'decision',
      'process',
      'flowchart',
      'sequence',
      'network',
      'hierarchy',
    ]);
    expect(c.frames.templates).toEqual([
      'header',
      'note',
      'warning',
      'info',
      'divider',
      'separator',
      'banner',
      'checklist',
    ]);
    expect(c.tables.templates).toEqual(['progress-bar', 'table-simple']);
  });
});

/** @jest-environment node */

const { TAB_ACCENTS, tabAccentForId } = require('../src/utils/tab-accent');

describe('tab accent colours', () => {
  test('exposes a unique palette of saturated accents', () => {
    expect(TAB_ACCENTS.length).toBeGreaterThanOrEqual(8);
    expect(new Set(TAB_ACCENTS).size).toBe(TAB_ACCENTS.length);
    TAB_ACCENTS.forEach((color) => expect(color).toMatch(/^#[0-9a-f]{6}$/i));
  });

  test('assigns a deterministic, distinct accent per tab id and cycles through the palette', () => {
    expect(tabAccentForId(1)).toBe(TAB_ACCENTS[0]);
    expect(tabAccentForId(2)).toBe(TAB_ACCENTS[1]);
    expect(tabAccentForId(3)).toBe(TAB_ACCENTS[2]);
    expect(tabAccentForId(1)).toBe(tabAccentForId(1));
    expect(tabAccentForId(TAB_ACCENTS.length + 1)).toBe(TAB_ACCENTS[0]);
    expect(tabAccentForId(TAB_ACCENTS.length + 2)).toBe(TAB_ACCENTS[1]);
  });

  test('handles string and invalid ids without throwing', () => {
    expect(tabAccentForId('2')).toBe(TAB_ACCENTS[1]);
    expect(tabAccentForId('3.9')).toBe(TAB_ACCENTS[2]);
    expect(tabAccentForId(0)).toBe(TAB_ACCENTS[0]);
    expect(tabAccentForId(-5)).toBe(TAB_ACCENTS[0]);
    expect(tabAccentForId('nope')).toBe(TAB_ACCENTS[0]);
    expect(tabAccentForId(undefined)).toBe(TAB_ACCENTS[0]);
  });
});

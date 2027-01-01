/**
 * Per-tab accent colours.
 *
 * Each editor tab gets a deterministic faint background accent so new tabs
 * are visually distinguishable at a glance while staying subtle and readable
 * in both light and dark app appearances. Pure CommonJS so it is unit-testable.
 *
 * @module TabAccent
 */

const TAB_ACCENTS = Object.freeze([
  '#2563eb', // blue
  '#b45309', // amber
  '#6d28d9', // violet
  '#0f766e', // teal
  '#15803d', // green
  '#be123c', // rose
  '#a21caf', // fuchsia
  '#0e7490', // cyan
  '#c2410c', // orange
  '#4338ca', // indigo
]);

/**
 * Return the deterministic accent colour for a tab id. Unknown/invalid ids
 * fall back to the first accent colour instead of throwing.
 * @param {number|string} tabId
 * @returns {string}
 */
function tabAccentForId(tabId) {
  const numeric = Number(tabId);
  const index =
    Number.isFinite(numeric) && numeric >= 1 ? (Math.floor(numeric) - 1) % TAB_ACCENTS.length : 0;
  return TAB_ACCENTS[index];
}

module.exports = { TAB_ACCENTS, tabAccentForId };

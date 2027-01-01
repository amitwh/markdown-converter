/**
 * ASCII art templates — named pre-drawn diagrams and frames.
 *
 * 19 entries; unknown names resolve to ''. `arrow-up` is the only template
 * authored for this module — it completes the arrow triplet (right, down, up)
 * and is not present in the legacy templates. `TEMPLATE_CATEGORIES` and
 * `getTemplateMeta(name)` classify every template for the studio picker.
 *
 * @module AsciiArt.templates
 */
'use strict';

const ASCII_TEMPLATES = {
  // ----- arrows -----
  'arrow-right':
    '    ┌─────────────────────┐\n──▶│  Process or Action  │──▶\n    └─────────────────────┘',
  'arrow-down':
    '        │\n        ▼\n┌───────────────┐\n│   Process     │\n└───────────────┘\n        │\n        ▼',
  // Newly authored to complete the arrow triplet. Mirrors arrow-down with
  // upward flow direction.
  'arrow-up':
    '        ▲\n        │\n┌───────────────┐\n│   Process     │\n└───────────────┘\n        │\n        ▲',

  // ----- shapes -----
  decision:
    '       ╱╲\n      ╱  ╲\n     ╱ ?  ╲\n    ╱      ╲\n   ╱────────╲\n  ╱          ╲\n YES        NO\n  │          │\n  ▼          ▼',
  process: '┌─────┐   ┌─────┐   ┌─────┐\n│  1  │──▶│  2  │──▶│  3  │\n└─────┘   └─────┘   └─────┘',
  flowchart:
    '┌─────────────┐\n│   START    │\n└──────┬──────┘\n       │\n       ▼\n┌─────────────┐\n│  Process A  │\n└──────┬──────┘\n       │\n       ▼\n   ╱────────╲\n  ╱ Decision ╲\n  ╲    ?    ╱\n   ╲────────╱\n    │      │\n   YES    NO\n    │      │\n    ▼      ▼\n┌──────┐ ┌──────┐\n│  B   │ │  C   │\n└──────┘ └──────┘',
  sequence:
    ' User      System     Database\n   │           │           │\n   │  Request  │           │\n   ├──────────►│           │\n   │           │  Query    │\n   │           ├──────────►│\n   │           │           │\n   │           │  Result   │\n   │           │◄──────────┤\n   │  Response │           │\n   │◄──────────┤           │\n   │           │           │',
  network:
    '          ┌─────────┐\n          │ Server  │\n          └────┬────┘\n               │\n     ┌─────────┼─────────┐\n     │         │         │\n┌────┴────┐ ┌──┴──┐ ┌────┴────┐\n│ Client1 │ │ DB  │ │ Client2 │\n└─────────┘ └─────┘ └─────────┘',
  hierarchy:
    '            ┌─────────┐\n            │   CEO   │\n            └────┬────┘\n       ┌─────────┼─────────┐\n       │         │         │\n   ┌───┴───┐ ┌───┴───┐ ┌───┴───┐\n   │  VP1  │ │  VP2  │ │  VP3  │\n   └───┬───┘ └───┬───┘ └───┬───┘\n       │         │         │\n   ┌───┴───┐ ┌───┴───┐ ┌───┴───┐\n   │ Team1 │ │ Team2 │ │ Team3 │\n   └───────┘ └───────┘ └───────┘',

  // ----- frames -----
  header:
    '╔════════════════════════════════════╗\n║            SECTION TITLE           ║\n╚════════════════════════════════════╝',
  note: '┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓\n┃  NOTE:                         ┃\n┃  This is an important note     ┃\n┃  that requires attention!      ┃\n┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛',
  warning:
    '╔════════════════════════════════════╗\n║  ⚠️  WARNING                       ║\n║                                    ║\n║  Critical information here!        ║\n╚════════════════════════════════════╝',
  info: '╭────────────────────────────────────╮\n│  ℹ️  INFO                          │\n│                                    │\n│  Helpful information here.         │\n╰────────────────────────────────────╯',
  divider: '════════════════════════════════════════',
  separator:
    '╭──────────────────────────────────────╮\n│                                      │\n╰──────────────────────────────────────╯',
  banner:
    '★══════════════════════════════════════★\n║          YOUR TITLE HERE            ║\n★══════════════════════════════════════★',
  checklist:
    '☐ Task 1 - Not completed\n☑ Task 2 - Completed  \n☐ Task 3 - Not completed\n☐ Task 4 - Not completed',

  // ----- bars / tables (only in src/renderer.js) -----
  'progress-bar': '\nProgress:  [████████████░░░░░░░░] 60%\n           0%                    100%',
  'table-simple':
    '\n┌──────────┬──────────┬──────────┐\n│ Header 1 │ Header 2 │ Header 3 │\n├──────────┼──────────┼──────────┤\n│  Data 1  │  Data 2  │  Data 3  │\n├──────────┼──────────┼──────────┤\n│  Data 4  │  Data 5  │  Data 6  │\n└──────────┴──────────┴──────────┘',
};

/**
 * Template categories — groups the 19 templates for the studio's filterable
 * template picker. Each category lists template names in display order.
 */
const TEMPLATE_CATEGORIES = Object.freeze({
  arrows: Object.freeze({
    label: 'Arrows',
    templates: Object.freeze(['arrow-right', 'arrow-down', 'arrow-up']),
  }),
  shapes: Object.freeze({
    label: 'Shapes & diagrams',
    templates: Object.freeze([
      'decision',
      'process',
      'flowchart',
      'sequence',
      'network',
      'hierarchy',
    ]),
  }),
  frames: Object.freeze({
    label: 'Frames & dividers',
    templates: Object.freeze([
      'header',
      'note',
      'warning',
      'info',
      'divider',
      'separator',
      'banner',
      'checklist',
    ]),
  }),
  tables: Object.freeze({
    label: 'Bars & tables',
    templates: Object.freeze(['progress-bar', 'table-simple']),
  }),
});

const TEMPLATE_META = {};
for (const [category, meta] of Object.entries(TEMPLATE_CATEGORIES)) {
  for (const name of meta.templates) {
    TEMPLATE_META[name] = Object.freeze({ name, category, categoryLabel: meta.label });
  }
}

function getTemplate(name) {
  if (typeof name !== 'string') return '';
  return ASCII_TEMPLATES[name] || '';
}

/**
 * Look up a template's category metadata.
 * @param {string} name
 * @returns {{ name: string, category: string, categoryLabel: string } | null}
 */
function getTemplateMeta(name) {
  if (typeof name !== 'string') return null;
  const meta = TEMPLATE_META[name];
  return meta ? { ...meta } : null;
}

module.exports = { ASCII_TEMPLATES, getTemplate, TEMPLATE_CATEGORIES, getTemplateMeta };

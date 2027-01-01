# Accessibility Audit — MarkdownConverter

|                |                                                               |
| -------------- | ------------------------------------------------------------- |
| **Doc type**   | Report                                                        |
| **Status**     | Active                                                        |
| **Version**    | v1.0                                                          |
| **Date**       | 01/01/2027 (IST)                                              |
| **Owner**      | ConcreteInfo                                                  |
| **Applies to** | MarkdownConverter 4.19.2 (Electron 45, main window + dialogs) |

> Automated WCAG 2.2 A/AA audit of the hardened sandboxed main window run with axe-core inside a real Electron process. The main workspace and the primary v5 dialogs now report **zero critical or serious violations**.

## 1. Method

- **Engine:** axe-core 4.14.1 (devDependency; test-only, not shipped in the app), injected into the live renderer through Chrome DevTools Protocol by `scripts/e2e-smoke.js`.
- **Environment:** real Electron 45 window under Xvfb, launched through the production preload/contextBridge boundary (`npm run test:e2e`).
- **Rules:** default axe rule set with colour contrast enabled. The harness gates on `critical` and `serious` impact violations for both the main page and every dialog audited while open and fully transitioned.
- **Surfaces audited:**
  - Main workspace with Markdown preview, Mermaid diagram, and KaTeX math rendered.
  - Preferences, Keyboard Shortcuts, Publish, PDF annotations, Office preview, Local models, Diagnostics, Template Manager (Templates and Snippets tabs), Batch Jobs, and AI settings dialogs.

## 2. Results

| Surface                                             | Critical | Serious | Moderate | Notes                                           |
| --------------------------------------------------- | -------: | ------: | -------: | ----------------------------------------------- |
| Main workspace (editor + preview + Mermaid + KaTeX) |        0 |       0 |        0 | Full axe run, 0 violations                      |
| Preferences                                         |        0 |       0 |        0 |                                                 |
| Keyboard Shortcuts                                  |        0 |       0 |        0 | Listed commands verified                        |
| Publish                                             |        0 |       0 |        0 |                                                 |
| PDF annotations                                     |        0 |       0 |        0 |                                                 |
| Office preview                                      |        0 |       0 |        0 |                                                 |
| Local models                                        |        0 |       0 |        0 |                                                 |
| Diagnostics                                         |        0 |       0 |        0 |                                                 |
| Template Manager / Snippets                         |        0 |       0 |        0 | Tab keyboard navigation covered by unit tests   |
| Batch Jobs                                          |        0 |       0 |        0 | Modal close transition now awaited before scans |
| AI settings                                         |        0 |       0 |        0 |                                                 |

Two moderate best-practice (not WCAG A/AA failure) findings remain: axe `heading-order` on the Preferences and Keyboard Shortcuts dialogs, whose modal titles use `h3` without an intervening `h2`. They do not affect the critical/serious gate and are recorded here for a future heading-hierarchy pass.

## 3. Fixes applied

| Issue found                                                                                   | Fix                                                                                                 | Files                                     |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Skip link target missing / main landmark absent                                               | Moved skip link inside the main container, added `role="main"`, targeted `#editor-container`        | `src/index.html`                          |
| CodeMirror editor had no accessible name                                                      | Added `aria-label="Markdown editor"` and `aria-multiline="true"` via `EditorView.contentAttributes` | `src/editor/codemirror-setup.js`          |
| Tab bar used invalid `tablist`/`tab` ARIA without matching panels                             | Removed misleading tab roles; keeps plain buttons with labels                                       | `src/index.html`, `src/renderer.js`       |
| Brand primary buttons (white on `#e5461f`, 4.02:1) failed AA text contrast                    | Primary buttons now use brand-dark `#c93a18` (5.12:1), hover `#a62b0f` (7.06:1)                     | `src/styles/cams2-theme.css`              |
| Danger buttons (white on light red) failed AA text contrast                                   | Modal danger buttons use `hsl(0, 74%, 30%)` (4.72:1), hover 26% lightness                           | `src/styles/cams2-theme.css`              |
| Template manager selected tab, built-in badge, and delete warning colours were below 4.5:1    | Switched to brand-dark (`#c93a18`) and dark red (`hsl(0, 74%, 30%)`)                                | `src/styles/lint-dialog.css`              |
| Scrollable template/snippet previews were not keyboard-focusable                              | Added `tabindex="0"` to preview `<pre>` elements                                                    | `src/renderer/template-manager-dialog.js` |
| `aria-label` on a generic office-preview `<div>` is prohibited                                | Added `role="region"`                                                                               | `src/renderer/office-preview-dialog.js`   |
| Dialog axe scans ran mid-fade, reporting false contrast failures from previous/opening modals | Harness waits for open transition opacity and for `hidden` after close before scanning              | `scripts/e2e-smoke.js`                    |

## 4. Regression coverage

- `npm run test:e2e` runs the axe-core audit on the main workspace and each dialog in a real Electron session; it currently passes 28/28 checks.
- CI (`.github/workflows/ci.yml`) installs the headless Electron libraries and executes `xvfb-run -a npm run test:e2e` on every push/PR.
- Unit tests cover the Template Manager tab keyboard interactions (`tests/template-manager-snippets.test.js`); E2E also switches the UI to Hindi and back to verify translation and restore without affecting user content.

## 5. Remaining limitations

- This is automated coverage of the surfaces reached by the smoke harness; it is not a manual screen-reader (NVDA/VoiceOver/Orca) walkthrough of every panel or document-editor interaction.
- Native application menus and the standalone flowchart/ASCII/table windows are outside this axe run.
- Full renderer string localisation is tracked separately in the i18n work; translated strings are longer and should be re-audited for truncation and contrast.

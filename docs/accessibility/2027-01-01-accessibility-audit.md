# Accessibility Audit — PageWeaver

|                |                                                               |
| -------------- | ------------------------------------------------------------- |
| **Doc type**   | Report                                                        |
| **Status**     | Active                                                        |
| **Version**    | v1.3                                                          |
| **Date**       | 01/01/2027 (IST)                                              |
| **Owner**      | ConcreteInfo                                                  |
| **Applies to** | ConcreteInfo PageWeaver 4.19.9 (Electron 45, main window, dialogs + AI chat panel) |

> Automated WCAG 2.2 A/AA audit of the hardened sandboxed main window run with axe-core inside a real Electron process, plus a Chromium accessibility-tree and keyboard-only traversal pass. The main workspace and all audited v5 dialogs report **zero violations** (including moderate best-practice rules), and the keyboard/AX-tree checks pass.

## 1. Method

- **Engine:** axe-core 4.14.1 (devDependency; test-only, not shipped in the app), injected into the live renderer through Chrome DevTools Protocol by `scripts/e2e-smoke.js`.
- **Environment:** real Electron 45 window under Xvfb, launched through the production preload/contextBridge boundary (`npm run test:e2e`).
- **Rules:** default axe rule set with colour contrast enabled for the main page and every dialog audited while open and fully transitioned; gates `critical` and `serious`, and the final run reports zero violations of any impact.
- **Screen-reader-oriented audit:** in the same Electron session, `Accessibility.getFullAXTree()` verifies the `main` landmark, accessible editor textbox name, heading presence and that no visible `button` lacks an accessible name; keyboard-only CDP key events verify the skip link, modal focus trap, Escape close and focus restoration.
- **Surfaces audited:**
  - Main workspace with Markdown preview, Mermaid diagram, and KaTeX math rendered.
  - Preferences, Keyboard Shortcuts, Publish, PDF annotations, Office preview, Local models, Diagnostics, Template Manager (Templates and Snippets tabs), Batch Jobs, and AI settings dialogs.
  - AI chat sidebar panel (hero, conversation controls, welcome card, message log, folder chip, attachment controls, composer) with the new light/dark chat palette.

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
| AI chat panel (light shell)                         |        0 |       0 |        0 | Scoped axe run; Lucide icons, folder/image controls; dark tokens contrast-checked |

No axe violations remain across the main workspace or any audited dialog (critical, serious, moderate or minor). The earlier moderate `heading-order` findings were fixed by promoting Preferences/Keyboard Shortcuts modal titles to `h2` and Preferences section titles to `h3`.

### Keyboard and accessibility-tree results

| Check                                                                            | Result | Evidence                                                                                                         |
| -------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------- |
| Main landmark, named editor textbox, headings, no unnamed visible buttons        | PASS   | `Accessibility.getFullAXTree()` snapshot: `main=true`, `editorNamed=true`, `unnamedButtons=0`, `headings=1`      |
| Skip link is first focus stop and moves focus to the editor                      | PASS   | Single Tab from body focuses `.skip-link`; Enter focuses `#editor-container`                                     |
| Modal focus trap (Shift+Tab wraps first → last), Escape close, focus restoration | PASS   | Publish dialog: `focusedFirst=true`, `wrappedToLast=true`, `closedByEscape=true`, `focusRestored=true`           |
| Quick Note preload bridge on sandboxed data-URL window                           | PASS   | Electron probe: `window.electronAPI` object/`invoke`/`send` present; `window.require`/`window.process` undefined |
| Dynamic Hindi status translation and English restore                             | PASS   | `preferences-status` "No changes to save." ↔ "सहेजने के लिए कोई बदलाव नहीं।" via E2E                                 |
| Sidebar rail icons use borderless/pill-free Lucide SVGs with accessible labels and distinct colours | PASS   | E2E: 20/20 icons are `svg.lucide`, 19 distinct accent colours, transparent background/no border, every button labelled |
| AI chat panel renders with no critical/serious axe violations                   | PASS   | Scoped axe run on `.ai-chat-panel`: 0 violations; attachment/folder controls present                                        |
| Resizable sidebar separator is keyboard operable and labelled                   | PASS   | E2E drag/keyboard/Home-End/reset check; `role="separator"` with aria-valuenow/min/max and visible focus                         |
| Toolbar icons are borderless/pill-free Lucide SVGs with distinct colours         | PASS   | E2E: 26/26 toolbar icons are `svg.lucide`, 23 distinct accent colours, transparent backgrounds                                |
| Status bar exposes save state, tabs, Offline badge and ConcreteInfo links        | PASS   | E2E: all 13 status ids present, 3 labelled external links, © ConcreteInfo                                                      |
| Search and Daily Notes panels render modern CAMS2 card/toolbar UI                | PASS   | E2E: `.side-panel` markup, Lucide icons rendered, buttons present                                                              |

## 3. Fixes applied

| Issue found                                                                                   | Fix                                                                                                                                                       | Files                                                                                                                          |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Skip link target missing / main landmark absent                                               | Moved skip link inside the main container, added `role="main"`, targeted `#editor-container` with `tabindex="-1"` so activating the skip link moves focus | `src/index.html`                                                                                                               |
| Modal title heading levels skipped `h2` (`heading-order`)                                     | Preferences and Keyboard Shortcuts modal titles use `h2`; Preferences section titles use `h3`; shared modal CSS styles both levels                        | `src/renderer/preferences-dialog.js`, `src/renderer/shortcuts-dialog.js`, `src/styles/modal.css`, `src/styles/cams2-theme.css` |
| CodeMirror editor had no accessible name                                                      | Added `aria-label="Markdown editor"` and `aria-multiline="true"` via `EditorView.contentAttributes`                                                       | `src/editor/codemirror-setup.js`                                                                                               |
| Tab bar used invalid `tablist`/`tab` ARIA without matching panels                             | Removed misleading tab roles; keeps plain buttons with labels                                                                                             | `src/index.html`, `src/renderer.js`                                                                                            |
| Brand primary buttons (white on `#e5461f`, 4.02:1) failed AA text contrast                    | Primary buttons now use brand-dark `#c93a18` (5.12:1), hover `#a62b0f` (7.06:1)                                                                           | `src/styles/cams2-theme.css`                                                                                                   |
| Danger buttons (white on light red) failed AA text contrast                                   | Modal danger buttons use `hsl(0, 74%, 30%)` (4.72:1), hover 26% lightness                                                                                 | `src/styles/cams2-theme.css`                                                                                                   |
| Template manager selected tab, built-in badge, and delete warning colours were below 4.5:1    | Switched to brand-dark (`#c93a18`) and dark red (`hsl(0, 74%, 30%)`)                                                                                      | `src/styles/lint-dialog.css`                                                                                                   |
| Scrollable template/snippet previews were not keyboard-focusable                              | Added `tabindex="0"` to preview `<pre>` elements                                                                                                          | `src/renderer/template-manager-dialog.js`                                                                                      |
| `aria-label` on a generic office-preview `<div>` is prohibited                                | Added `role="region"`                                                                                                                                     | `src/renderer/office-preview-dialog.js`                                                                                        |
| Dialog axe scans ran mid-fade, reporting false contrast failures from previous/opening modals | Harness waits for open transition opacity and for `hidden` after close before scanning                                                                    | `scripts/e2e-smoke.js`                                                                                                         |
| AI chat `aria-label` on icon+text buttons mismatched visible labels (`label-content-name-mismatch`) | Setup uses visible text as its name; folder button aria-label contains its visible text                                                                | `src/plugins/built-in/ai-assistant/chat-panel.js`                                                                              |
| AI chat message log was a scrollable region without keyboard focus (`scrollable-region-focusable`) | Message log is a focusable `role="log"` with `tabindex="0"` and an accessible name                                                                  | `src/plugins/built-in/ai-assistant/chat-panel.js`, `src/styles-sidebar.css`                                                    |

## 4. Regression coverage

- `npm run test:e2e` runs the axe-core audit, accessibility-tree snapshot, keyboard-only skip-link/modal-focus checks and locale/dynamic-Hindi checks in a real Electron session; it currently passes 43/43 checks (including the v5 structured review, backup status/web-capture guard, redaction-verification and AI/GGUF model sync IPC checks).
- CI (`.github/workflows/ci.yml`) installs the headless Electron libraries and executes `xvfb-run -a npm run test:e2e` on every push/PR.
- Unit tests cover the Template Manager tab keyboard interactions (`tests/template-manager-snippets.test.js`), Hindi phrase/pattern schema and dynamic translation (`tests/i18n-dom.test.js`, `tests/i18n-dom-dynamic.test.js`), Quick Note hardening (`tests/quick-note.test.js`) and VSDX page chooser keyboard behavior (`tests/vsdx-page-chooser.test.js`). E2E also switches the UI to Hindi and back to verify static and dynamic translation/restore without affecting user content.

## 5. Remaining limitations

- The screen-reader pass is performed programmatically through Chromium's accessibility tree and keyboard-only traversal in the live Electron window; audible speech-output checks with platform screen readers (NVDA/VoiceOver/Orca) require desktop audio environments and are recommended on release hosts.
- Native Electron menu labels, the standalone flowchart/ASCII/table windows and the standalone User Guide window are outside this renderer axe/AX-tree run.
- Translated Hindi strings are longer than English; spot-check truncation and contrast when adding new UI.

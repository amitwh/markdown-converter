# Rich Markdown Editor — Phases 0–3 (2026-12-30)

## Goal

Add rich text–style editing features to the vanilla CodeMirror 6 + `marked` Markdown pipeline: text colours, highlights, underline/sub/superscript, emoji, improved image embedding (insert dialog, compression/resize, width/caption, lightbox), interactive task checkboxes, a table editor, and callout insertion — while closing the highest-risk security holes in the same HTML-rendering surface.

**Release freeze:** do not run `npm run build*`, `release:local`, or any version bump until Phase 3 is complete and verified.

## Constraints

- Keep the CodeMirror 6 + `marked` + DOMPurify architecture. No WYSIWYG rewrite (no ProseMirror/TipTap/Milkdown).
- No new runtime dependencies. Use existing `marked`, `@codemirror/*`, `sharp` (Apache-2.0), `dompurify` (MPL-2.0 OR Apache-2.0), Lucide icons (ISC). The only dependency change allowed is bumping `dompurify` to ≥3.5.0 (fixes GHSA-hrxw-jjj6-2g2j).
- Vanilla CommonJS JavaScript (no ESM/TS in `src/`), Node 24, ESLint 10 flat config, Jest 30 (jsdom default; pure modules tested under `@jest-environment node`).
- All new markdown syntax must be parsed by pure, unit-testable modules (not buried in the 6.8k-line `renderer.js` monolith) and rendered through DOMPurify with a strict allowlist.
- Main-process handlers must validate all renderer-supplied paths/arguments; privileged IPC handlers must reject non-main-window senders.
- Update `README.md` only for user-visible syntax/features; add any new library notice to `THIRD-PARTY-NOTICES.md` / `third-party-licenses/` (only if a new library is added — none planned).
- Keep `npm test` and `npm run lint` green after every task.

## Architecture additions

| New module | Purpose |
|---|---|
| `src/markdown/rich-extensions.js` | Pure (no DOM) Markdown extension definitions: colour palette, `==highlight==`, `[text]{.red|color=#hex}`, `~sub~`, `^sup^`, `++underline++`, image attribute/caption syntax `![alt](src){width=400 caption="…"}`, helper regexes/validators, DOMPurify config object. Consumed by `renderer.js` and unit tests. |
| `src/renderer/rich-text-decorations.js` | CodeMirror 6 `ViewPlugin` + pure span finder to style rich syntax live inside the editor. |
| `src/styles/rich-text.css` | Preview + toolbar/popover/lightbox/modal styles for the new features. |

## Phases

### Phase 0 — Security hardening + quality gates

1. **Fix lint/test baseline**: add `AbortSignal` to ESLint globals; eliminate `no-var`/`eqeqeq` warnings in `src/lib/licensing/sdk/index.js` via a scoped override (vendored compiled SDK) or equivalent; `npm run lint` and `npm test` must pass.
2. **DOMPurify bump** to latest ≥3.5.0 (`npm install dompurify@^3.5.0`, verify license remains MPL-2.0 OR Apache-2.0; re-run `npm audit --omit=dev` and record remaining advisories).
3. **Navigation hardening** in `src/main.js`:
   - `mainWindow.webContents.on('will-navigate')` — block navigation away from the app's own `index.html`; open `http(s)`/`mailto` externally via `shell.openExternal` after scheme validation.
   - `setWindowOpenHandler` — deny all new Electron windows; open `http(s)`/`mailto` externally; deny everything else.
   - Apply the same guards to auxiliary windows.
   - Add `open-external` IPC (validates `http:`, `https:`, `mailto:` only) and wire preview anchor clicks in `renderer.js` to call it (prevent default). Wiki-link handler stays intact.
4. **Mermaid** `securityLevel: 'strict'` in `src/renderer.js` (was `'loose'`).
5. **PDF export window**: `nodeIntegration: false, contextIsolation: true` in `exportToPDFElectron` (no Node needed for `printToPDF`).
6. **Aux preload exposure**: in `src/main.js`, reject privileged IPC (`execute-code`, `read-file`, `write-file`, `delete-file`, `save-file`, `save-current-file`, `save-pasted-image`, `metadata:strip`, `process-pdf-operation`, `process-image-operation`, `process-audio-operation`, `process-video-operation`, `plugin-settings:get`, `plugin-settings:set`, `load-template`, `load-template-menu`, `daily-templates:*`, `quick-switcher:list-files`) unless the event sender is the main window's webContents. Verify no auxiliary window legitimately uses those channels (flowchart/ascii/table use `flowchart`, `generators`, `send`).
7. **Path validation**:
   - `save-pasted-image`: whitelist `ext` to `png|jpg|jpeg|gif|webp`; sanitize generated filename; reject anything else.
   - `daily-templates:save/delete/apply`: reject names containing `/`, `\\`, `..`, null bytes; resolve target inside the template directory and assert containment.
   - `load-template` / `load-template-menu`: resolve inside `src/templates` and assert containment.
8. **Tests**: add unit tests for the pure validation helpers (extract to a small module if needed) and any testable main-process behavior. Confirm `npm test` (102 suites + new) and `npm run lint` pass.

### Phase 1 — Rich text syntax, live editor styling, toolbar

1. `src/markdown/rich-extensions.js` (pure):
   - Palette (7 named colours, brand-compatible, legible light/dark): `red #e5461f`, `orange #d97706`, `yellow #b58900`, `green #16a34a`, `blue #2563eb`, `purple #7c3aed`, `gray #6b7280`. CSS classes `.mc-color-<name>`; custom hex via verified `#rgb`/`#rrggbb` → `style="color:#rrggbb"` or CSS var (validator only accepts strict hex).
   - Inline extensions:
     - `==text==` → `<mark class="mc-highlight">…</mark>` (must not match `===`).
     - `[text]{.red}` / `[text]{color=#e5461f}` → `<span class="mc-color mc-color-red">` or custom hex span. Reject invalid colour specs (leave source unparsed/escaped). Text inside parsed as inline markdown.
     - `~text~` (single tilde, not `~~`) → `<sub>text</sub>`; `~~text~~` strikethrough must remain intact.
     - `^text^` → `<sup>text</sup>`.
     - `++text++` → `<u>text</u>`.
   - Image extension (text-independent, also used in Phase 2): `![alt](path){width=400}` (integer px, 16–4000) / `{caption="text"}` support in the same or separate extension; renders `<img … loading="lazy" decoding="async">`, optional `<figure><figcaption>`.
   - Export `DOMPURIFY_CONFIG` allowlist (`mark`, `u`, `sub`, `sup`, `kbd`, `figure`, `figcaption`, `span` class/data-color/style, `img` width/loading/decoding, etc.) with a hook or pre-validation restricting `style` to safe `color:` hex values.
2. Renderer integration (`src/renderer.js`): `marked.use(richExtensions)` near the admonition extension; pass `DOMPURIFY_CONFIG` to `DOMPurify.sanitize(html, DOMPURIFY_CONFIG)`.
3. `src/renderer/rich-text-decorations.js`: pure `findRichSpans(text)` + CM6 `ViewPlugin` decorating the same inline syntaxes (`==mark==`, coloured spans, sub/sup/u) with classes; register in `src/editor/codemirror-setup.js`.
4. Toolbar (`src/index.html`, `src/renderer.js`): add buttons + Lucide icons (check names exist in `src/icons/lucide-entry.js`, regenerate bundle with `npm run build:icons`):
   - Highlight (`==…==`), Underline (`++…++`), Subscript, Superscript, Inline keyboard (`<kbd>…</kbd>`), Emoji picker (curated grid, no library), Colour picker popover (palette + custom hex input) wrapping the selection in `[…]{.color}` (or inserting placeholder when no selection), Task list (`- [ ] `).
   - Wrap existing selection / insert at cursor using existing `TabManager` APIs; preserve focus.
5. `src/styles/rich-text.css` loaded from `src/index.html`: preview + editor + popover styles for all new syntaxes, dark/light aware.
6. Tests: new `tests/rich-extensions.test.js` covering every syntax (valid, nested inline markdown, malformed/unclosed, XSS payload escaping, colour validator, DOMPurify config sanitizes `<script>`/event handlers while keeping allowed markup), plus span-finder tests.
7. Update `README.md` syntax documentation.

### Phase 2 — Image embedding upgrades

1. Main process (`src/main.js` + optional pure helper `src/main/ImageImport.js`):
   - New IPC `image:import` accepting `{ base64, filename, alt, maxWidth, quality, format }` or `{ sourcePath, … }` (only main-window sender). Validate type/extension (`png|jpg|jpeg|gif|webp`), size cap (25 MB source), maxWidth bounds (16–4000), quality (1–100), format in `auto|webp|png|jpeg`.
   - Use existing `sharp` (require lazily; fail with clear error when unavailable): resize down only (never upscale), re-encode with quality; preserve animated GIF/WebP or reject cleanly with message. Sanitize file name; unique timestamped name in `<doc dir>/assets`; return `{ relativePath, width, height, bytes }`.
   - Harden existing `save-pasted-image` (Phase 0 already validates ext) to reuse the same helper.
2. Insert Image dialog in `src/index.html` + `src/renderer.js`: modal with Choose file / path input (reuse existing open-dialog IPC if available, else an input + native dialog), image URL field (inserts `![alt](url)` directly), alt text, max width, quality slider, format select, preview thumbnail; Insert inserts markdown at cursor.
3. Paste/drop handlers: use basename as alt text, pass through validation, avoid duplicate alt prefix quirks.
4. Preview: lazy loading/`decoding=async` on all images, width attribute rendering, caption `<figure>`, CSS `max-width:100%`, click-to-zoom vanilla lightbox overlay (Esc/click close) — no new library.
5. Tests: pure `ImageImport` option/name validation tests (injected sharp/fs mocks under node env), image extension tests (width/caption/malformed), no forbidden markers.

### Phase 3 — Interactive preview + editor dialogs + polish

1. **Interactive task checkboxes**: pure helper `findTaskListLines(markdown)` (skips fenced code blocks) + pure `toggleTaskListItem(markdown, index)`; renderer attaches delegated click handler on `.preview-content input[type="checkbox"]` mapped by order to source lines; updates active tab content and re-renders. Preview checkboxes must be enabled (not `disabled`).
2. **Table editor dialog**: toolbar button + modal grid (rows/cols, editable cells, header row toggle, alignment select, live markdown preview) backed by pure `buildMarkdownTable(grid, options)` helper + tests; inserts at cursor.
3. **Callout picker**: toolbar button/dropdown inserting `:::note|tip|warning|danger|info\n…\n:::` around selection (reuse existing admonition renderer).
4. **Preview polish**: ensure external link clicks open via `open-external` IPC (from Phase 0), keyboard accessibility for lightbox/toolbar popovers (`aria-label`, Esc to close), focus restoration after dialog close.
5. Tests: task-line helpers, table builder; run full `npm test` + `npm run lint`; manual smoke plan documented (commands listed for the user).

## Verification (end of each phase)

- `npm run lint` — 0 errors, 0 warnings.
- `npm test -- --silent` — all suites pass.
- `git diff` review: spec compliance first, then code quality.
- No release/build/version bump commands until Phase 3 completes.

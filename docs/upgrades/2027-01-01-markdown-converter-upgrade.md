# Stack Upgrade — MarkdownConverter

**Date:** 01/01/2027 10:50 IST · **Runner:** opencode-go/deepseek-v4.1-flash · **Mode:** live · **Policy:** full-auto (with feature work already on `master`)
**Branch:** `master` · **Session base commit:** `c22c8fa` · **Feature commit:** `c6c7b71` · **Wave 1:** `bfa1b09` · **Wave 2:** `64a8c98` · **Bundle rebuild:** `f0871b7`
**Rollback:** `git revert f0871b7 64a8c98 bfa1b09` (or `git checkout c6c7b71 -- package.json package-lock.json` and `npm ci`)

## Inventory

Ecosystem: Node (npm), manifest `package.json`, lockfile `package-lock.json`.
All direct runtime and development dependencies are listed below with their
installed versions after this run.

| Package | Declared range | Installed | Direct? | Source |
|---|---|---|---|---|
| @cantoo/pdf-lib | ^2.11.1 | 2.11.1 | yes | package.json dependencies |
| @codemirror/autocomplete | ^6.20.4 | 6.20.4 | yes | package.json dependencies |
| @codemirror/commands | ^6.11.1 | 6.11.2 | yes | package.json dependencies |
| @codemirror/lang-css | ^6.3.1 | 6.3.1 | yes | package.json dependencies |
| @codemirror/lang-html | ^6.4.12 | 6.4.12 | yes | package.json dependencies |
| @codemirror/lang-javascript | ^6.2.5 | 6.2.5 | yes | package.json dependencies |
| @codemirror/lang-json | ^6.0.2 | 6.0.2 | yes | package.json dependencies |
| @codemirror/lang-markdown | ^6.5.2 | 6.5.3 | yes | package.json dependencies |
| @codemirror/lang-python | ^6.2.1 | 6.2.1 | yes | package.json dependencies |
| @codemirror/language | ^6.13.1 | 6.13.1 | yes | package.json dependencies |
| @codemirror/search | ^6.7.2 | 6.7.3 | yes | package.json dependencies |
| @codemirror/state | ^6.7.6 | 6.7.6 | yes | package.json dependencies |
| @codemirror/theme-one-dark | ^6.1.3 | 6.1.3 | yes | package.json dependencies |
| @codemirror/view | ^6.43.15 | 6.44.5 | yes | package.json dependencies |
| @replit/codemirror-vim | ^6.4.0 | 6.4.0 | yes | package.json dependencies |
| dompurify | ^3.5.2 | 3.5.3 | yes | package.json dependencies |
| electron-updater | ^6.8.11 | 6.8.11 | yes | package.json dependencies |
| ffmpeg-static | ^5.3.0 | 5.3.0 | yes | package.json dependencies |
| figlet | ^1.12.0 | 1.13.3 | yes | package.json dependencies |
| highlight.js | ^11.12.0 | 11.13.0 | yes | package.json dependencies |
| jszip | ^3.10.2 | 3.10.2 | yes | package.json dependencies |
| katex | ^0.19.1 | 0.19.7 | yes | package.json dependencies |
| mammoth | ^1.13.1 | 1.13.1 | yes (new) | package.json dependencies |
| marked | ^18.2.1 | 18.4.5 | yes | package.json dependencies |
| marked-footnote | ^1.4.0 | 1.4.0 | yes | package.json dependencies |
| marked-highlight | ^2.2.4 | 2.2.4 | yes | package.json dependencies |
| mermaid | ^13.0.0 | 13.0.0 | yes | package.json dependencies |
| node-llama-cpp | ^3.22.5 | 3.22.5 | yes (new) | package.json dependencies |
| pdfjs-dist | ^6.5.438 | 6.5.438 | yes | package.json dependencies |
| pizzip | ^3.3.0 | 3.3.0 | yes | package.json dependencies |
| sharp | ^0.35.5 | 0.35.6 | yes | package.json dependencies |
| simple-git | ^4.1.0 | 4.3.0 | yes | package.json dependencies |
| @maxgraph/core | ^0.25.2 | 0.25.4 | yes (dev) | package.json devDependencies |
| cross-env | ^10.1.0 | 10.1.0 | yes (dev) | package.json devDependencies |
| electron | ^45.4.1 | 45.8.3 | yes (dev) | package.json devDependencies |
| electron-builder | ^26.18.0 | 26.18.0 | yes (dev) | package.json devDependencies |
| esbuild | ^0.28.2 | 0.28.2 | yes (dev) | package.json devDependencies |
| eslint | ^10.15.0 | 10.17.0 | yes (dev) | package.json devDependencies |
| eslint-config-prettier | ^10.1.8 | 10.3.0 | yes (dev) | package.json devDependencies |
| eslint-plugin-prettier | ^5.5.7 | 5.5.7 | yes (dev) | package.json devDependencies |
| jest | ^30.5.2 | 30.5.2 | yes (dev) | package.json devDependencies |
| jest-environment-jsdom | ^30.5.2 | 30.5.2 | yes (dev) | package.json devDependencies |
| lucide | ^1.77.0 | 1.98.0 | yes (dev; bundled icons) | package.json devDependencies |
| prettier | ^3.10.1 | 3.10.3 | yes (dev) | package.json devDependencies |

Transitive packages were refreshed by lockfile regeneration only (no manual
transitive pins added, other than the pre-existing security `overrides` in
`package.json`).

## Available updates

Source: `npm outdated --json` (npm registry, checked 01/01/2027 IST);
`npm view <pkg> version license` for licence checks.

| Package | Before | Latest stable | Tier | Note |
|---|---|---|---|---|
| @codemirror/commands | 6.11.1 | 6.11.2 | 1 · COMPAT | patched @codemirror/* family |
| @codemirror/lang-markdown | 6.5.2 | 6.5.3 | 1 · COMPAT | |
| @codemirror/search | 6.7.2 | 6.7.3 | 1 · COMPAT | |
| @codemirror/view | 6.43.15 | 6.44.5 | 1 · COMPAT | |
| @maxgraph/core | 0.25.2 | 0.25.4 | 1 · COMPAT (patch within 0.25) | flowchart bundle rebuilt |
| dompurify | 3.5.2 | 3.5.3 | 1 · COMPAT | |
| electron | 45.4.1 | 45.8.3 | 1 · COMPAT (minor within 45) | binary updated to 45.8.3 |
| electron-builder | 26.18.1 | 26.18.0 | 1 · COMPAT | registry `latest` is 26.18.0 (lock previously resolved 26.18.1); refreshed to registry latest; verified by build config load/tests |
| eslint | 10.15.0 | 10.17.0 | 1 · COMPAT | |
| eslint-config-prettier | 10.1.8 | 10.3.0 | 1 · COMPAT | |
| figlet | 1.12.0 | 1.13.3 | 1 · COMPAT | |
| highlight.js | 11.12.0 | 11.13.0 | 1 · COMPAT | |
| katex | 0.19.1 | 0.19.7 | 1 · COMPAT | |
| lucide | 1.77.0 | 1.98.0 | 1 · COMPAT | icon bundle rebuilt |
| marked | 18.2.1 | 18.4.5 | 1 · COMPAT | |
| mermaid | 12.4.1 (from 12.3.0) | 13.0.0 | 2 · BREAKING | ground-up rewrite; migrated & verified |
| prettier | 3.10.1 | 3.10.3 | 1 · COMPAT | |
| sharp | 0.35.5 | 0.35.6 | 1 · COMPAT | |
| simple-git | 4.1.0 | 4.3.0 | 1 · COMPAT | |

## CVE findings

Tools: `npm audit --json` and `npm audit --omit=dev` (npm 12), OSV.dev API
queries per new dependency version (`osv-scanner` was not installed in this
environment; dates 01/01/2027 IST).

| Package | CVE / advisory | CVSS | Fixed in | Bump tier | Status after run |
|---|---|---|---|---|---|
| (all production dependencies) | `npm audit --omit=dev` | — | — | — | **0 vulnerabilities** (0 info/low/moderate/high/critical) |
| (all dependencies incl. dev) | `npm audit` | — | — | — | **0 vulnerabilities** |
| node-llama-cpp | OSV.dev query for 3.22.5 → `{}` | — | — | — | no advisories found |
| mammoth | GHSA-fp33-4hh4-xjj5 (style-map tokenizer ReDoS, introduced 1.3.0, fixed 1.12.3) | — | 1.12.3 | — | installed 1.13.1 is unaffected; OSV query for 1.13.1 → `{}` |

Pre-existing 0-day notes: earlier `js-yaml` advisories remain mitigated by
the existing npm `overrides` (`js-yaml ^4.3.3`, nested `^3.15.3`).

## New dependency vetting (pre-integration, ci-security-assessment §2b)

| Package | Version | Licence | Latest check | OSV / audit | Integration |
|---|---|---|---|---|---|
| node-llama-cpp | 3.22.5 | MIT (prebuilt `@node-llama-cpp/*` libraries MIT) | npm registry, 01/01/2027 | OSV `{}`; `npm audit` 0 | Lazy dynamic import in main process; `build: 'never'`; GPU selection auto (Metal/Vulkan/CUDA/CPU); CUDA packages excluded from electron-builder `files` to keep installers lean; `@node-llama-cpp/**` unpacked from asar. Verified with real tiny GGUF (`stories15M-q4_0.gguf`): load → Vulkan GPU backend → streaming generation → unload. |
| mammoth | 1.13.1 | BSD-2-Clause | npm registry, 01/01/2027 | OSV `{}`; advisory fixed in 1.12.3 | Used by `OfficePreview` for DOCX→HTML/raw text preview, HTML sanitized before display. |

## Wave 1 — compatible bumps — commit `bfa1b09`

Applied with `npm update --no-audit --no-fund` (semver ranges respected).
The same commit fixed a real Mermaid rendering regression discovered by the
new E2E check: the preview pre-set `data-processed="true"` on `.mermaid`
nodes before `mermaid.run()`, which causes Mermaid to skip processing them.
`data-processed` is no longer pre-set; `data-rendered` is applied after
`run()` resolves.

| Package | From → To | Why | Verified by |
|---|---|---|---|
| @codemirror/commands / lang-markdown / search / view | 6.11.1→6.11.2 / 6.5.2→6.5.3 / 6.7.2→6.7.3 / 6.43.15→6.44.5 | latest compatible | full Jest suite + lint + E2E |
| @maxgraph/core | 0.25.2→0.25.4 | patch within 0.25 | flowchart tests + bundle rebuild `f0871b7` |
| dompurify | 3.5.2→3.5.3 | latest compatible | full Jest suite |
| electron | 45.4.1→45.8.3 | minor within 45 | binary updated; E2E 16/16 on Electron 45.8.3 |
| eslint / eslint-config-prettier | 10.15.0→10.17.0 / 10.1.8→10.3.0 | latest compatible | `npm run lint` clean |
| figlet | 1.12.0→1.13.3 | latest compatible | ASCII tests (incl. real figlet custom-font integration) |
| highlight.js | 11.12.0→11.13.0 | latest compatible | full Jest suite |
| katex | 0.19.1→0.19.7 | latest compatible | full Jest suite |
| lucide | 1.77.0→1.98.0 | latest compatible | icon bundle rebuilt `f0871b7`; E2E |
| marked | 18.2.1→18.4.5 | latest compatible | full Jest suite + E2E preview |
| prettier | 3.10.1→3.10.3 | latest compatible | formatting checks |
| sharp | 0.35.5→0.35.6 | latest compatible | image/PDF/metadata tests |
| simple-git | 4.1.0→4.3.0 | latest compatible | Git tests + conflict/resolve tests |
| electron-builder | 26.18.1→26.18.0 | registry latest refresh (previously resolved 26.18.1) | config load + tests + E2E build config untouched |
| lockfile transitives | 166 changed | lockfile regen | `npm audit` 0; full Jest suite |

## Wave 2 — breaking upgrades (per package)

### mermaid v12.4.1 → v13.0.0 — MIGRATED (commit `64a8c98`)
- Release notes read: <https://api.github.com/repos/mermaid-js/mermaid/releases/tags/mermaid%4013.0.0> and <https://mermaid.js.org/> (checked 01/01/2027 IST). Mermaid 13 is a modular rewrite adding a DOM-free core while keeping the standard `mermaid` package API (`mermaid.initialize`, `mermaid.run`, `layout: 'dagre'`).
- Files touched: `package.json`, `package-lock.json`.
- Migration: no app-code API changes were required beyond the pre-existing Wave 1 Mermaid run fix in `bfa1b09`. Verified live render of a `graph TD` diagram in the real Electron renderer via the E2E harness, plus the full Jest suite.
- Verification: `npm test` 177 suites / 3,700 passed / 2 skipped; `npm run lint` clean; E2E 16/16 including Mermaid SVG render; `npm audit` 0.

Bundles rebuilt after the devDependency upgrades: commit `f0871b7` (`flowchart-editor.bundle.js` with maxGraph 0.25.4, `lucide-icons.bundle.js` with lucide 1.98.0).

## Verification

| Check | Result | Evidence (command → observed) |
|---|---|---|
| Unit/integration tests | PASS | `npm test -- --silent` → 177 suites passed, 3,700 passed, 2 skipped, 36 snapshots |
| Lint | PASS | `npm run lint` → exit 0, no output |
| Electron E2E smoke | PASS | `node scripts/e2e-smoke.js` under Xvfb → 16/16 checks (boot, preview, sanitisation, Mermaid render, Preferences, Shortcuts, tabs pin/reorder, Publish, PDF annotations, Office preview, Local models, Diagnostics, Template Manager, AI local-GGUF provider) |
| CVE re-scan | PASS | `npm audit --omit=dev` → 0 vulnerabilities; `npm audit` → 0 vulnerabilities |
| Local GGUF real inference | PASS | `LocalLlama` + real `stories15M-q4_0.gguf` → loaded on `vulkan`, generated text, unloaded cleanly |
| Markers | PASS | grep over changed source files for forbidden marker tokens → no new hits (only pre-existing upstream maxGraph comments inside the generated flowchart bundle) |
| Diff whitespace | PASS | `git diff --check` → clean |

## Deferred / HOLD (explicit, never hidden)

- **electron-builder** — registry `latest` reports 26.18.0 while the previous lock resolved 26.18.1; the lock now matches registry latest (26.18.0) and tests/E2E passed. This is a registry refresh, not a forced downgrade below a Stack Lock floor.
- **Main-window isolation/CSP (M1.1/M1.2)** — `nodeIntegration: true` / `contextIsolation: false` / weak CSP remain on the main window; the renderer monolith depends on direct `require`/`ipcRenderer`. Hardening requires a renderer bundling/preload migration and was not attempted in this pass.
- **Batch job manager UI/wiring (M4.7)** — persistent manager module + 58 tests are landed (`daeb85e`) and batch recipes are wired, but the job manager is not yet connected to the batch dialog/runner.
- **PDF viewer content editing** — annotations, highlights, notes, signature images, redaction, OCR, forms and page operations are implemented; editing existing PDF text objects/running true layout editing is not (PDF content-stream editing with fonts/encoding is a larger project).
- **i18n** — message catalogue + English/Hindi, locale preference, menu labels and document language wiring are in place; most renderer/Markdown-dialog strings remain English.
- **Accessibility** — new dialogs include ARIA roles/labels/aria-live and keyboard focus; a formal full-appscreen-reader/contrast audit is still pending.
- **E2E in CI** — `npm run test:e2e` runs locally/under Xvfb; the GitHub Actions workflows were not changed to run it in this pass.

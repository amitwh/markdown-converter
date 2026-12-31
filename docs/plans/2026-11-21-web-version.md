# MarkdownConverter — Web Version (Complete Parity Plan)

> **Status:** planned, **deferred** — implementation starts at a later date.
> Written 2026-11-21, expanded to complete-parity scope on 2026-12-31 (IST) against `master` @ `39ba012` (v4.19.0).
> Read together with `CLAUDE.md` (architecture, security model, export matrix, release flow).

## Goal

Serve MarkdownConverter at a URL with **complete feature parity** for the desktop app:
same editor and preview, same PDF toolkit, same generators, same 20+ export formats and
brand templates, same AI features, same version history / workspaces / Git / plugin
surfaces — delivered as a browser SPA/PWA backed by hardened ConcreteInfo services.

Non-goals:

- Replacing the Electron desktop app in the first release. Desktop remains supported
  until the web build reaches parity sign-off.
- Streaming the desktop app's screen (VNC/Guacamole) — rejected: one session per user,
  heavy, laggy, exposes the main process.
- Reusing `src/main.js` as an HTTP handler. It runs with `nodeIntegration: true`, filesystem
  access, 137 IPC channels and an `execute-code` REPL — exposing it is an RCE path.

## Architecture target

```
Browser SPA / PWA (Vite + React 19 + TypeScript)
   │  CodeMirror 6 · marked/DOMPurify/KaTeX/Mermaid · pdfjs · pdf-lib · maxGraph · figlet
   │  IndexedDB / OPFS · File System Access API · Web Workers · Service Worker
   │
   ├── HTTPS/JSON + SSE/WebSocket ──► API gateway (auth, authz, quotas, audit)
   │                                     │
   │                                     ├── Conversion workers (Pandoc, LibreOffice,
   │                                     │     MarkItDown, ImageMagick, PlantUML, LaTeX)
   │                                     ├── Media workers (FFmpeg, metadata stripping)
   │                                     ├── Brand/export workers (DOCX/PPTX/XLSX/HTML/PDF)
   │                                     ├── AI proxy (provider adapters, key vault, SSE)
   │                                     ├── Workspace/history/git service
   │                                     └── Realtime collaboration service
   │
   └── Postgres + Redis/queue + S3-compatible object storage

Desktop app (Electron) remains the reference implementation and shares pure modules.
```

## Scope decisions

| Decision | Choice |
|---|---|
| Parity target | **Complete parity** with v4.19.x desktop feature set |
| Delivery shape | Separate web app + API services; no Electron shell on the server |
| Frontend stack | `web` branch cut from `master`; Vite + React 19 + TypeScript per `ci-app-blueprint` |
| Code reuse | Reuse pure modules/assets; do not import `src/main.js`, `src/preload.js`, or renderer monoliths |
| Auth | ConcreteInfo SSO / OAuth2 + JWT RS256; every API handler authorises |
| Hosting | Coolify under the `concreteinfo` project; static SPA container + API containers |
| Data | Postgres for accounts/metadata; object storage for documents/media/snapshots |
| AI keys | Server-side encrypted key vault; browser never receives provider keys |
| Desktop-only actions | Re-implemented server-side in sandboxed workers; no silent failures |

## Capability parity matrix

| Desktop capability | Web implementation | Phase |
|---|---|---|
| Multi-tab editor, CodeMirror 6, Vim mode, find/replace | Browser-native; IndexedDB tab/session persistence | 1 |
| Live preview: marked 18, DOMPurify, KaTeX, Mermaid, footnotes, task lists, wiki-links | Browser-native; strict CSP, DOMPurify, Mermaid strict | 1 |
| 37 editor themes + CAMS2 light/dark shell | Reuse CSS assets/tokens unchanged | 1 |
| Rich-text toolbar, table editor, image insert, smart paste | Browser-native; File API/clipboard drop | 1 |
| Outline, backlinks, comments, writing analytics, zen mode | Browser-native; server sync in phase 3 | 1/3 |
| PDF viewer (`pdfjs-dist`) | Browser worker | 1 |
| PDF toolkit (`pdf-lib`: merge/split/rotate/delete/reorder/compress/watermark/password/forms) | Browser Web Workers | 1 |
| Flowchart editor (maxGraph), `.flowjson`, SVG/PNG export | Reuse esbuild bundle as standalone route | 1 |
| Flowchart VSDX export | Pure JS + PizZip in browser | 1 |
| ASCII Art Studio (FIGlet + templates) | Browser-native (`figlet`) | 1 |
| Table generator | Browser-native | 1 |
| HTML / Markdown export, branded HTML template, print-to-PDF | Browser download/print + shared templates | 1 |
| Monospace embedding (Fira Code / JetBrains Mono) | Fetch bundled font bytes and embed client-side | 1 |
| AI Slop Checker (offline diagnostics) | Pure JS `src/ai-slop/AiSlop.js` in browser | 1 |
| Workspace explorer, quick switcher, recent files | File System Access API + OPFS/IndexedDB fallback | 1 |
| Autosave, crash recovery, session restore | IndexedDB/OPFS locally; server snapshots phase 3 | 1/3 |
| Snippets, templates, daily notes/templates, quick note | IndexedDB locally; server sync phase 3 | 1/3 |
| Export presets, header/footer/page settings, Word template settings | IndexedDB locally; server sync phase 3 | 1/3 |
| Pandoc import/export (20+ formats: DOCX, ODT, EPUB, PPTX, LaTeX, RST, JATS, AsciiDoc, Org, MediaWiki, Textile, Man, RTF, ipynb, etc.) | Conversion API with pinned `PandocArgs` writers + `DataExport` | 2 |
| LibreOffice ODP chain, ODT/ODP preview fidelity | Conversion worker with `soffice` | 2 |
| Brand templates for DOCX/PPTX/XLSX/Markdown/HTML/PDF | Node workers reusing `DocxBrand`, `PptxBrand`, `XlsxExporter`, `MarkdownBrand`, `HtmlExportTemplate`, `wordTemplateExporter`, `DocxFontEmbedder`, `ExportCss`, `ExportThemes` | 2 |
| Word template upload + theme extraction | Server worker (`DocxTheme`) with per-request temp dirs | 2 |
| MarkItDown import | Conversion worker running optional `markitdown` binary | 2 |
| FFmpeg image/audio/video operations + batch conversion | Media worker queue with progress SSE/WebSocket | 2 |
| Universal converter + batch converter + CLI conversion | API jobs + SPA progress UI | 2 |
| Metadata stripping (PNG/JPEG/WebP/SVG/PDF/DOCX/EPUB/MP3/WAV/MP4/MD/HTML) | Client for ZIP/PDF/text; server worker for image/audio/video parity | 2 |
| Branded PDF generation (cover/header/footer/print CSS) | Shared HTML template + Chromium print worker or WeasyPrint | 2 |
| AI Assistant chat, inline Cmd+K streaming, proofread, summarize/translate, AI Slop rewrite | AI proxy API with SSE; server-side key vault; prompt builders shared | 3 |
| AI providers (OpenAI, Anthropic, Ollama, LM Studio, compatible endpoints) | API proxy adapters; local-network providers reachable only if server permits | 3 |
| Accounts, settings, recent files, workspace sync across devices | Auth + Postgres + object storage | 3 |
| Version history snapshots, look-back diff | Server snapshot store or IndexedDB for anonymous local mode | 3 |
| Collaboration comments, shared workspaces, realtime multi-user editing | Realtime WebSocket/CRDT service + authz | 4 |
| Git panel (status/stage/commit/log/diff/branches/checkout/pull/push) | Server Git service on managed workspaces (OAuth repo tokens or local bare repos) | 4 |
| Plugin system (loader/registry/context/event bus/settings/format registry) | Browser plugin registry using ES-module bundles + manifest fetch; built-ins ported | 4 |
| `execute-code` REPL (Node/Python/Bash) | Isolated remote execution sandbox with quotas, or documented desktop-only if sandbox not approved | 4 |
| Auto-updater, native menus, file associations, system dialogs | PWA service worker update flow + web menus/file pickers | 1 |
| Auto-updater feed (`latest.yml`) | Not applicable to web; release artifacts still built for desktop | — |

## Phase 0 — Decisions and foundation

1. Confirm domain(s) and hosting target on Coolify (static container + API containers).
2. Confirm auth provider (ConcreteInfo SSO vs OAuth local accounts) and data-region requirements.
3. Create `web` branch from `master`; keep desktop CI/release untouched.
4. Scaffold `apps/web` (Vite + React 19 + TypeScript), strict CSP, PWA manifest/service worker.
5. Define `PlatformAdapter` in the SPA:
   - `pickDocument`, `saveDocument`, `listWorkspace`, `readFile`, `writeFile`, `convert`, `uploadAsset`.
   - `BrowserAdapter` (File System Access API + input/download fallback).
   - `HttpAdapter` (API service; later phase).
   - Missing capability returns explicit `requiresDesktop`/`requiresAccount` state; no silent failure.
6. Define shared type contracts for jobs, progress events, exports and errors.
7. Stand up `services/api` skeleton with `/api/v1/health`, auth middleware, structured logging,
   `request_id`, error envelope `{"error":"CODE","message":"...","detail":{}}`.
8. Add workspace CI: lint, typecheck, unit tests, Playwright E2E, container build.

Acceptance:

- SPA deploys as a static nginx container with no Node runtime.
- CSP has no `unsafe-eval`; bundle has no `require(`, `process.`, or Electron globals.
- Unsupported controls render disabled with a clear reason.

## Phase 1 — Browser PWA core

1. Editor shell: CodeMirror 6, multi-tab, tabs persistence, themes, light/dark shell, menus, shortcuts.
2. Preview pipeline: marked 18 + DOMPurify + KaTeX + Mermaid + footnotes + task list toggles.
3. Rich text: toolbar colours/highlight/underline/sub/sup/kbd/emoji/callouts; table editor; image insert.
4. File layer: open/save/download, drag/drop, File System Access API, OPFS fallback, recent files.
5. Autosave/crash recovery/session restore in IndexedDB.
6. Find/replace, command palette, quick switcher, zen mode, outline, rich preview lightbox.
7. PDF viewer + pdf-lib operations in Web Workers; PDF form field reading; batch PDF UI.
8. Flowchart editor route reusing `src/flowchart-editor/` bundle; `.flowjson` open/save/export SVG/PNG/VSDX.
9. ASCII studio, table generator, AI Slop Checker, offline checker.
10. Client exports: branded HTML, Markdown, print/PDF via browser print; monospace font embedding.
11. Local persistence: settings, snippets, templates, daily notes, export presets, header/footer/page settings.
12. PWA offline shell: precache app shell/assets; runtime cache strategy; update prompt.

Acceptance:

- Offline after first load; installable PWA; Lighthouse no console errors.
- PDF operations round-trip and produce valid files.
- Flowchart `.flowjson` round-trip; SVG/PNG/VSDX export works.
- Consecutive editor releases pass E2E playbook for open/save/reload/recovery.

## Phase 2 — Conversion, media and branding API

1. Build conversion workers as Node services reusing tested modules from `src/main/`:
   `PandocArgs`, `DataExport`, `XlsxExporter`, `DocxBrand`, `PptxBrand`, `MarkdownBrand`,
   `HtmlExportTemplate`, `ExportCss`, `ExportThemes`, `DocxTheme`, `DocxFontEmbedder`,
   `EpubFontEmbedder`, `MonospaceFontConfig`, `wordTemplateExporter`, `MetadataStripper`,
   `PdfFontHeader`, `OdtStyling`, `PDFOperations`/`PDFBatchOperations` where shell tools apply.
2. Endpoints/jobs:
   - `POST /api/v1/convert` — single document conversion (all desktop output formats).
   - `POST /api/v1/convert/batch` — batch conversion with per-item progress.
   - `POST /api/v1/import` — MarkItDown / office import.
   - `POST /api/v1/convert/office` — LibreOffice ODP/office transforms.
   - `POST /api/v1/convert/media` — FFmpeg audio/video/image operations.
   - `POST /api/v1/metadata/strip` — media/document metadata stripping.
   - `POST /api/v1/pdf/render` — branded PDF from shared HTML template.
   - `GET /api/v1/jobs/:id` + SSE/WebSocket progress; signed/streamed artifact download.
3. Templates/assets: upload Word template, extract theme, persist per-user; active monospace fonts served/embedded.
4. Hardening before exposure:
   - fixed `execFile` argv (never shell strings), allowlisted binaries, copied input into per-request temp dir,
     cleanup in `finally`, timeout and kill-tree, 50 MB upload cap (aligned to desktop), MIME/magic validation,
     output filename sanitisation, concurrency semaphore + queue, no network egress from workers,
     Redis/queue, structured logs without content/PII, audit log for state-changing actions.
5. Client wiring: every export/import control calls API adapter; progress and retryable errors shown;
   unsupported tool failure surfaces actionable message, never fake success.

Acceptance:

- Parity fixture suite converts sample Markdown to every desktop format and compares structural output
  (zip contents/styles/fonts, HTML structure, PDF metadata) against desktop exports.
- Branded DOCX/PPTX/XLSX/HTML/PDF pass visual and structural snapshots.
- Security tests: traversal, shell metacharacters, oversized upload, timeout, concurrent jobs, cancellation.

## Phase 3 — Accounts, persistence, AI proxy

1. Auth: OIDC/ConcreteInfo SSO; JWT RS256; refresh flow; CSRF-safe cookies or bearer tokens.
2. Postgres schema: users, workspaces, files metadata, settings, snaps, comments, snippets, templates,
   daily notes, export presets, AI provider config (encrypted), audit logs.
3. Object storage: documents, uploads, export artifacts, version-history snapshots, autosave recovery.
4. Settings sync: replace IndexedDB-only reads/writes with API + offline cache/conflict resolution.
5. Version history: snapshot on save, restore/diff UI, retention policy.
6. AI proxy:
   - migrate `AiProviders.js` adapters to server; store keys encrypted (KMS/env master key).
   - streaming SSE endpoint (`/api/v1/ai/complete/stream`) with abort/cancel, quotas, per-user rate limits.
   - provider settings API; never return raw keys (masked only); admin-controlled egress allowlist.
7. Workspace search / DocQA / semantic ranking: move existing pure TF-IDF modules to Web Workers or server index
   for large workspaces; reuse scoring contracts.
8. Collaboration comments + shared workspaces (first server-backed, realtime in phase 4).

Acceptance:

- Two browsers signed into same account see settings/files/history synchronised.
- Offline edits reconcile deterministically on reconnect; no data loss fixtures.
- AI keys never appear in browser network responses/logs; quota and abort paths tested.

## Phase 4 — Advanced parity

1. Realtime collaboration: WebSocket service, presence, CRDT/OT for documents, permissions per workspace,
   conflict/audit behaviour documented and tested.
2. Git service:
   - managed workspace clones or user-connected repos (OAuth tokens encrypted);
   - status/stage/commit/log/diff/branches/checkout/pull/push via server Git worker;
   - path confinement, no arbitrary repo path, destructive ops confirmed and audited.
3. Plugin runtime:
   - browser plugin manifests/bundles loaded from first-party registry (no arbitrary remote code in phase 1);
   - port built-ins: ai-assistant, writing-studio, collaboration;
   - plugin API maps settings, IPC, editor, events, formats to adapter-backed browser services.
4. `execute-code` sandbox (if approved): ephemeral containers per execution, no network, read-only rootfs,
   CPU/memory/time caps, output limits; otherwise mark desktop-only in the UI and in the parity matrix.
5. Metadata stripping full parity audit across all formats; image/audio/video server workers.
6. Office template authoring/preview, PDF editor residual features (visual cover/crop), document compare.
7. Observability: metrics, traces, error reporting (per `ci-error-capture-audit-trail`), admin dashboards.
8. Accessibility audit, keyboard shortcut map, i18n readiness, performance budgets.

Acceptance:

- Parity matrix in this document has every row marked live with an automated or manual evidence link.
- Security review (threat model, auth matrix, upload/job abuse tests, dependency/container scans) signed off.
- Load test: conversion queue and realtime collaboration at target concurrency; graceful degradation.

## Shared code and module reuse

| Existing module | Web usage |
|---|---|
| `src/main/PandocArgs.js`, `DataExport.js` | Conversion worker argv/data serialisation |
| `src/main/DocxBrand.js`, `PptxBrand.js`, `XlsxExporter.js`, `MarkdownBrand.js`, `HtmlExportTemplate.js` | Branded exports in workers |
| `src/main/ExportThemes.js`, `ExportCss.js`, `MonospaceFontConfig.js`, `DocxFontEmbedder.js`, `EpubFontEmbedder.js` | Theming/fonts in workers or client as appropriate |
| `src/main/DocxTheme.js`, `wordTemplateExporter.js`, `OdtStyling.js`, `PdfFontHeader.js` | Template-theme and PDF/DOCX/ODT generation workers |
| `src/main/MetadataStripper.js` | Server metadata worker; pure parsers reusable client-side |
| `src/main/AiProviders.js` | Server AI proxy adapters (keys stay server-side) |
| `src/ai-slop/AiSlop.js` | Browser AI Slop Checker and server-side validation |
| `src/flowchart-editor/`, `src/flowchart/` | Browser bundle/routes |
| `src/editor/codemirror-setup.js`, `src/quick-switcher/fuzzy-matcher.js`, `src/ai-assist/inline-assist.js` | Browser modules |
| `src/styles/themes/*.css`, `src/styles/tokens.css`, `styles/*.css` assets | Browser styling |
| `src/plugins/built-in/writing-studio/` pure engines | Browser storage adapters + server sync |

Do **not** import `src/main.js`, `src/preload.js`, or `src/renderer.js` into the web build.

## Browser storage model

| Data | Local (anonymous) | Signed-in |
|---|---|---|
| Open tabs/session/autosave/recovery | IndexedDB + OPFS | IndexedDB cache + server sync |
| Settings, presets, snippets, templates | IndexedDB | Postgres via `/api/v1/settings` |
| Documents/workspaces | OPFS / File System Access API | Object storage + workspace index |
| Version history | IndexedDB ring | Object storage + Postgres metadata |
| AI provider config | Not stored client-side | Encrypted server vault |
| Comments/collaboration | Local sidecar only | Realtime service |

Conflict rules: last-write-wins with revision tokens for settings; document edits use CRDT/OT in phase 4;
offline queue replays idempotently using client mutation IDs.

## Security requirements

- Browser: strict CSP (no `unsafe-eval`, no `unsafe-inline` scripts), DOMPurify for all Markdown HTML,
  Mermaid strict security level, sandboxed iframes for untrusted embeds, no secrets in bundle/storage.
- AuthN/AuthZ: JWT RS256, short access tokens, refresh rotation, server-side authorisation on every handler
  (frontend hiding is not protection), CSRF protection where cookies are used, CORS explicit allowlist.
- Upload/processing: extension + magic-byte validation, size caps, path confinement, per-request isolation,
  no shell interpolation, kill-tree timeouts, zip-bomb/output-size caps.
- Exchange: rate limits on every route, quota per user/IP, idempotency keys for jobs, signed download URLs.
- Logging: structured JSON with `request_id`, no passwords/tokens/PII/document content in logs;
  audit log for auth, settings changes, workspace mutations, AI key changes, Git writes.
- Supply chain: dependency vetting per `ci-security-assessment` §2b, container scanning, pinned images.
- Privacy: explicit retention for uploaded docs/artifacts; clear workspace deletion; DPDP/GDPR data export/delete.

## Licensing and compliance

- Pandoc (GPL-2.0+), FFmpeg (GPL-3.0), LibreOffice (MPL/LGPL), ImageMagick and other binaries run as
  **separate server processes** over HTTP; verify obligations and ship notices:
  `THIRD-PARTY-NOTICES.md`, `SOURCES.md`, `third-party-licenses/` reachable from web UI footer/about page.
- Fonts (Fira Code OFL, JetBrains Mono OFL, Inter OFL) usage permits web serving; retain license texts.
- No GPL code is linked into the proprietary SPA bundle or API source; workers communicate via process boundaries.
- Revisit license metadata if any client-side WASM port is added (e.g. FFmpeg.wasm licensing implications).

## Infrastructure and deployment (Coolify)

- Static SPA: nginx:alpine container serving `dist/`; immutable hashed assets, no-cache `index.html`, SPA fallback.
- API: Docker container(s) per service; health checks; secrets via env vars only (`.env.example` maintained);
  Postgres/Redis/object storage in `shared` per `ci-coolify-infra`.
- Workers: separate containers with deterministic CPU/memory limits; queue depth alerting; scaling policy.
- Storage: object storage bucket with per-user prefixes + lifecycle cleanup for temp artifacts.
- Backups: Postgres + bucket backup per `ci-backup-dr-replication`; restore drill before launch.
- Observability: central logs, error capture pipeline, uptime/health alerts.

## Testing and verification

- Unit: shared pure modules ported tests; API service contract tests; adapter tests.
- Integration: conversion fixtures against desktop reference outputs; job queue/cancel/retry; auth matrix.
- E2E (Playwright): editor/preview, file open/save, PDF round-trip, flowchart, ASCII, exports, AI rewrite,
  history restore, collaboration session.
- Security: SAST/DAST per `ci-security-assessment`; upload fuzz; authz matrix; secret scan; container scan.
- Performance: initial bundle/LCP budget; large document preview; 50 MB conversion; concurrent jobs.
- Parity gate: every row in the capability matrix marked live before calling web at parity.

## Effort estimate

| Phase | Scope | Estimate |
|---|---|---|
| 0 | Decisions, scaffold, adapter contracts, API skeleton, CI | 1–2 weeks |
| 1 | Browser PWA: editor/preview/themes/files/PDF/flowchart/ASCII/table/client exports | 4–6 weeks |
| 2 | Conversion/media/branding API + workers + hardening | 4–6 weeks |
| 3 | Auth, Postgres/object storage, sync, history, AI proxy | 3–4 weeks |
| 4 | Realtime collaboration, Git, plugin runtime, code sandbox, remaining parity | 4–8 weeks |
| **Total** | **Complete parity** | **16–26 weeks** |

Estimates assume one experienced full-stack developer with existing domain knowledge; they exclude
certificate/domain procurement and external security review wait times.

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| Server binaries drift from desktop export output | Shared fixture suite comparing outputs on every release |
| Worker container compromise | Sandboxed workers, no shell, no egress, read-only rootfs, resource caps |
| AI key misuse / cost abuse | Server vault, per-user quotas, rate limits, provider allowlist, audit logs |
| Large documents / uploads overload server | Size caps, queueing, streaming, backpressure, kill-tree timeouts |
| Collaboration conflicts/data loss | CRDT/OT library with persistence tests; offline reconciliation fixtures |
| Desktop/web code divergence | Shared pure modules + contract tests; parity matrix tracked in this plan |
| GPL/licence exposure | Process separation + notices; legal review before adding client WASM binaries |

## Open questions

1. ConcreteInfo SSO vs public signup with quotas; guest/anonymous local mode policy.
2. Domain(s) and brand naming for the web product.
3. Whether native browser Ollama/LM Studio endpoints are reachable from the API server or only via
   user-configured public endpoints.
4. Scope/timing of realtime multi-user editing vs shared workspaces with comments.
5. Git integration model: server-managed repositories vs user OAuth to GitHub/GitLab/Gitea.
6. Approval and isolation standard for the remote `execute-code` sandbox.
7. Whether desktop eventually adopts the React web renderer (separate decision after web parity).
8. Retention windows for uploaded documents, snapshots and AI prompts.

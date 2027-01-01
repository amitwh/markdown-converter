# v5 remaining high-value items — implementation plan

**Date:** 01/01/2027 (IST) · **Status:** Implemented · **Base commit:** `44b06b5`

Four independent features from the roadmap review that were not in the first v5 batch:

1. **Web capture to Markdown** — `src/main/WebCapture.js` (pure readable-HTML extraction, HTML→Markdown, metadata front matter, Netscape bookmark import), IPC `web-capture:url` / `web-capture:import-bookmarks`, renderer dialog `src/renderer/web-capture-dialog.js`, Tools menu entry.
2. **Structured document review diff** — `src/main/DocumentCompare.js` (Markdown/text/DOCX/PDF extraction, paragraph-level LCS, heading/table-cell/moved-section/metadata comparison, review report), IPC `compare-documents`, Document Compare dialog "Document Review" mode with accept/reject decisions and report export.
3. **True-redaction verification** — `PdfAnnotations.verifyRedaction()` inspecting the output PDF's text layer and rasterization state after redaction; report returned by `pdf:annotations` `redact` action and rendered in the PDF annotations dialog; clearly distinguishes true redaction from visual cover.
4. **Backup/restore + portable data dir** — `src/main/BackupService.js` (zip archive of settings, prompts/presets inside settings, snippets, templates, notes, logos; manifest; safe restore with pre-restore rollback backup), portable data dir via `--data-dir=<path>`, `PAGEWEAVER_DATA_DIR`, or `PORTABLE_EXECUTABLE_DIR`, IPC `backup:status` / `backup:export` / `backup:restore`, Preferences section.

**Verification (completed):** Jest 203 suites · 4,214 cases (4,212 passed, 2 skipped); ESLint clean; Electron E2E 42/42 including structured review IPC, backup status/web-capture guard IPC and redaction verification IPC; docs updated (`FEATURELIST.md`, `README.md`, `CLAUDE.md`, `src/main/HelpGuide.js`).

**Rollback:** revert the single feature commit on `master`; no schema migrations are introduced by this batch (backup manifest is versioned and restore rejects unknown schema versions).

# ConcreteInfo PageWeaver — Feature List

**Write. Shape. Transform.** — A ConcreteInfo product.

| | |
|---|---|
| **Product** | ConcreteInfo PageWeaver (short name **PageWeaver**) |
| **Version** | 5.1.5 |
| **Updated** | 01/01/2027 (IST) |
| **Platform** | Electron 45 desktop app for Windows, macOS and Linux |
| **Licence** | MIT for app code; bundled third-party components keep their own licences |
| **App ID / protocol** | `com.concreteinfo.pageweaver` / `pageweaver://` |

This is the complete, itemised inventory of what PageWeaver does. For screenshots, installation steps, dependency licences and credits, see [README.md](README.md). Architecture, security model and known issues live in [CLAUDE.md](CLAUDE.md).

---

## 1. Editor, tabs and navigation

- **Multi-tab editing** — open multiple documents in tabs; drag tabs to reorder; pin tabs; close individual or all other tabs.
- **Split editor/preview** — live Markdown preview beside the editor with a draggable splitter.
- **Markdown source editing** — CodeMirror 6 editor with syntax highlighting, line numbers, history (undo/redo), autocomplete, foldable blocks, Vim keybindings (optional) and snippet expansion via Tab.
- **37 editor themes** — 14 light, 22 dark and 1 high-contrast theme, chosen under **View → Editor Theme**. The app shell (header, toolbar, tabs, sidebar, dialogs, status bar) independently follows **View → Appearance → Light / Dark / Follow System** (`appTheme`). In dark shell with a light editor theme, the editor switches to One Dark temporarily and restores on return to light.
- **CAMS2 shell** — ConcreteInfo brand `#e5461f`, warm grey scale, Inter UI type, 8–16 px radii, light form surfaces inside dialogs in both appearances.
- **Colour-coded Lucide toolbar icons** — per-function stroke colours for formatting, structure, insert, rich-text and view groups, with tooltips and accessible names.
- **Colour-coded Lucide sidebar icons** — per-function colour tokens on the sidebar rail; no borders or pill backgrounds; active state uses a thicker stroke and soft glow in both light and dark shells.
- **Per-tab accent colours** — every new tab gets a deterministic faint background tint from a 10-colour palette, readable in light and dark appearances.
- **Resizable sidebar** — drag the right-edge divider, or focus it and use Left/Right (16 px steps), Home/End, or double-click to reset to 280 px. Width is clamped between 200 and 720 px against the viewport, persists in `localStorage` (`mc-sidebar-panel-width`) and never collapses the editor.
- **Status bar** — left side: transient working message and current file path. Right side: word count, character count, reading time, readability grade, writing goal, **Saved / Unsaved**, open-tab count, cursor line/column, selection count, encoding, Markdown mode, **Offline-ready** badge, ConcreteInfo links (website, LinkedIn, GitHub) and © ConcreteInfo.
- **Quick Switcher (Ctrl+P)** — fuzzy search over open tabs, recent files and workspace Markdown/text files (up to 2,000 files). Basenames are scored by exact match, prefix, subsequence, boundary/consecutive runs, at most ×2 for recents and ×1.5 for open tabs.
- **Command Palette (Ctrl+Shift+P)** — searchable list of registered commands: file actions, dialogs, tools, panel toggles, AI commands and plugin contributions.
- **Find & Replace (Ctrl+F)** — plain-text search (not regex); next/previous match, replace-one, replace-all as a single undoable edit; live match counter announced to assistive tech; CAMS2-styled dialog.
- **Open routing** — File → Open, File → Open Office Document…, Explorer, deep links and macOS `open-file` route Office formats into the Office Preview and PDFs into the PDF viewer; Markdown and text open in the editor.
- **Autosave and crash recovery** — 30-second autosave; after an unexpected exit, a recovery prompt offers to restore open tabs and unsaved buffers (`<userData>/autosave/by-path/<sha1>/recovery.md`).
- **Session persistence** — open tabs and editor state stored in `localStorage` under `editor-session` within a 2 MB budget.
- **Text zoom** — Increase/Decrease Font Size commands.
- **Custom preview CSS** — load a CSS file to restyle the Markdown preview; clear it from the menu.
- **Spell check** — optional spell checking with an "Add to Dictionary" action.
- **Vim mode, scroll sync, ligatures and writing goal** — configurable in Preferences.

---

## 2. Markdown, rich text, tables and images

- **Markdown rendering** — marked 18 with highlight.js, DOMPurify sanitisation, heading anchors and a table of contents in preview.
- **Math and diagrams in preview**:
  - **KaTeX 0.19** for inline and block LaTeX math.
  - **Mermaid 13** for flowcharts, sequence, class, state, ER and other Mermaid diagram types (dagre layout pinned for stable appearance).
  - **PlantUML** via local PlantUML CLI/Java, or opt-in remote rendering through `plantuml.com` (off by default).
  - **Footnotes** and **interactive GFM task lists**; clicking a preview checkbox toggles `[ ]` ↔ `[x]` in the source.
- **Rich-text syntax in Markdown source and preview**:
  - `==highlight==` soft yellow highlight.
  - `[text]{.red}` palette classes: `red`, `orange`, `yellow`, `green`, `blue`, `purple`, `gray` (case-insensitive).
  - `[text]{color=#e5461f}` custom `#rgb` / `#rrggbb` colour.
  - `~subscript~`, `^superscript^`, `++underline++`, `<kbd>Ctrl</kbd>`.
- **Callouts** — `:::note`, `:::tip`, `:::warning`, `:::danger`, `:::info` blocks, inserted from the toolbar Callout picker or typed directly.
- **Formatting toolbar** — heading styles, bold, italic, strikethrough, quote, code block, lists, task list, links, horizontal rule, tables, images, emoji picker, subscript/superscript, underline, highlight, text colour, callouts and view controls.
- **Table Editor** — interactive Markdown table builder: 1–30 rows, 1–12 columns, accessible cell grid, header-row toggle, left/centre/right alignment, live GFM preview and insert at cursor.
- **Table Generator window (Ctrl+Shift+T)** — standalone Markdown table builder with its own window.
- **Insert Image dialog** — local file or image URL, alt text, caption, maximum width (16–4000 px, default 1200), quality (1–100), output format (`auto`, WebP, PNG, JPEG). Local files are resized down (never upscaled) and compressed with sharp into an `assets/` folder next to the document; animated GIF/WebP keep original bytes when format is `auto`.
- **Paste or drop images** — images pasted or dropped on the editor are saved into `assets/` and embedded with alt text derived from the file name.
- **Image sizing, captions and lightbox** — `![alt](path){width=400}`, `{caption="Figure 1"}` or both; preview images are lazy-loaded and clicking one opens a fullscreen zoom lightbox.
- **Smart paste** — CSV/TSV clipboard data becomes a Markdown table; a bare URL becomes `[page title](url)` using the page title lookup.
- **Comments (Ctrl+Alt+M, F8)** — inline comments anchored to a line + anchor text, stored in `.comments/<doc>.md.json` sidecars, not in the document; F8 jumps to the next unresolved comment; optional append-to-document.
- **Wiki-links and backlinks** — `[[Note]]`, `[[Note|alias]]`, `[[Note#heading]]` with click-to-create; relative paths only; Backlinks panel performs bounded BFS (depth 3, 500 files, 1 MB) on every render.
- **Tags, Link Graph and Document Insights panels** — map tags, relationships between notes, and document metrics across the local workspace.
- **Markdown Lint** — Tools → Markdown Lint… lists document style findings.
- **Front Matter editor** — Tools → Edit Front Matter… edits YAML front matter in a form.
- **Rename Note and Update Links** — renames a note and updates wiki-links across the workspace.

---

## 3. AI Assistant and local models

All AI HTTP calls are proxied by the main process. API keys never enter the renderer and the strict renderer CSP stays closed to AI endpoints.

### Providers and configuration

- **Supported providers** — OpenAI, Anthropic, Ollama, LM Studio, built-in **Local GGUF** (node-llama-cpp 3.22), and any OpenAI-compatible or Anthropic-compatible endpoint (LiteLLM proxies, gateways, local servers).
- **AI Assistant Settings** — reachable from **AI Chat → Setup…** or **Preferences → AI Assistant Settings…**:
  - Per-provider profiles, API key, model, base URL and temperature.
  - **Test connection**, **Load models** (populates the model datalist and selects the first model).
  - Local server scan covering llama.cpp, Ollama, LM Studio, Jan, KoboldCpp and vLLM.
  - **Select model…** button on the Model field for the built-in Local GGUF provider: opens the native `.gguf` file picker, fills the path, switches the provider to Local GGUF if required, and shows a hint to click Save.
  - **Local GGUF & local servers…** button opens the full Local Models dialog and applies a chosen model/server back into Settings.
- **Local GGUF Models dialog** — Preferences → Tools & diagnostics → Local GGUF Models… (or AI Chat → Setup… → Local GGUF & local servers…): model file picker, GPU backend (Auto / Metal / CUDA / Vulkan / CPU), GPU layers, context size, max tokens, temperature; Save settings, Load model, Unload and Use in AI Assistant. Hardware detection shows detected GPU types and recommended backend; a Windows NVIDIA GPU that cannot load CUDA shows the probe error and Vulkan/CPU remain available. AI Assistant Settings also exposes **Unload model**, context/usage fields, Local GGUF context-size and output-token fields and a live usage estimate, calling `local-llama:unload`/`local-llama:save-config`.
- **AI ↔ Local GGUF sync** — AI provider/model settings and the Local GGUF engine stay in sync across surfaces: setting `plugins.ai-assistant.model` to a `.gguf` path updates the LocalLlama config, loading or saving a model in the Local GGUF dialog updates the AI Assistant model when provider is `local-gguf`, and main broadcasts `ai-assistant:settings-changed` (preload-whitelisted) so the sidebar AI chat badge/status refreshes immediately after Preferences dialogs or model load/unload. Max output tokens now allows up to 131,072 (previously 8,192).
- **GPU acceleration** — automatic Metal (macOS), CUDA/Vulkan (Windows x64) or Vulkan (Linux) and CPU fallback; NVIDIA/AMD/Intel GPUs accelerate locally with no external server. Windows packages bundle `@node-llama-cpp/win-x64-cuda` and `win-x64-cuda-ext` (fallback CUDA backend); when node-llama-cpp's system CUDA runtime check misses an NVIDIA GPU, the app detects it via `nvidia-smi`/driver DLLs, probes the CUDA backend, recommends CUDA when usable and uses it for `auto` loads; otherwise it reports the probe error and keeps Vulkan/CPU available. Linux/macOS packages stay lean without CUDA binaries. OpenCL is not a first-class llama.cpp backend.
- **Local GGUF is text-only** — image attachments show an explicit hint instead of being sent; Local GGUF also does not accept vision input.

### Chat panel

- **Calm focused chat UI** — conversation and insert actions take priority: compact header, single-row conversation selector with icon-only New/Rename/Delete, welcome card, message log and composer.
- **Streaming replies** — token-by-token `ai-assistant:stream-start` / `stream-chunk` / `stream-done` events into a live bubble with typing caret; **Stop** cancels via `ai-assistant:stream-cancel` and keeps partial text; automatic non-streaming fallback if streaming is unavailable.
- **Persistent conversations** — stored locally in `settings.json`: switch conversations, new chat, search by title/message/attachment name, rename, delete, clear; Copy, Regenerate and Edit on every message (Edit restores text and attachments to the composer).
- **Keyboard** — Enter or Numpad Enter sends; Shift+Enter inserts a newline; IME-composition Enter is ignored; empty and busy sends are no-ops; composer exposes `aria-keyshortcuts="Enter"` and `enterkeyhint="send"`.
- **Document context toggle** — attaches selected workspace/document passages with source citations and shows a context-block status line.
- **Context settings, usage and /compact (v5)** — AI Assistant Settings exposes Document context budget (chars, default 8000, 1,000–200,000), Max context blocks (1–20, default 8), Max retrieved passages (1–20, default 8), Local GGUF context size (512–131,072) and Local max output tokens (64–131,072); values persist in plugin settings/Local GGUF config and feed `rag:query`, fallback `buildContext` budgets and Local GGUF generation. The modal shows a usage estimate: latest conversation message count, approximate tokens (chars ÷ 4, including compacted summary), context budget estimate, retrieved-passage limit, Local GGUF load state/backend and window/output limits. Typing `/compact` (or `/compact focus instructions`) in AI chat summarises history with the configured model (Local GGUF included) and stores the summary as a conversation summary card; later turns send that summary as system context while Load/Regenerate also honour it. Clear chat removes the summary.
- **Remote consent and context inspector (v5)** — before document/folder context is sent to a remote provider, `security:confirm-remote-context` shows a native warning listing provider, endpoint, model, scope folder, document count, passage count and a session checkbox for that folder/provider; cancel blocks context. Local GGUF and loopback providers skip the prompt. The chat **Inspect context (N blocks, M files · local/remote)** expander lists each block's source path:line, heading and preview, marking blocks sent to a remote provider.
- **Folder context & persistent RAG (v5)** — **Add folder** attaches any folder to the current conversation (independent of the active file) using the validated folder picker. When context is on, a persistent incremental index (`<userData>/rag-index.json`) stores structure-aware chunks (front matter tags, heading path, fenced code kept intact) and compact base64 Float32 local-hash embeddings. Hybrid ranking combines normalized lexical scores (weight 0.55) with local embedding cosine similarity (0.45); the unsaved active buffer is passed as an extra document and replaces its indexed path. Folder chip is removable and persists per conversation.
- **Image attachments (vision)**:
  - Attach via **Image** button, clipboard paste or drag/drop onto the composer.
  - Accepted types: PNG, JPEG, WebP, GIF; maximum 4 images per message, 5 MB each, 12 MB per message and 16 MB per request.
  - Large photos are downscaled/recompressed in the browser; thumbnails appear in the composer and sent bubble; editable via Edit.
  - Main process re-validates data-URL shape, MIME type and byte caps before provider shaping.
  - Provider shaping: OpenAI-style `image_url` parts; Anthropic-style base64 `image` blocks. Vision works with OpenAI, Anthropic, LM Studio, Ollama and compatible servers when the configured model supports it.
- **Quick prompt chips** — for configured empty chats: summarize, improve writing, explain selection, brainstorm.
- **Use selection / Insert last reply** — pulls the editor selection into the composer or inserts the latest reply at the cursor.
- **Markdown rendering in replies** — assistant messages render Markdown; Copy copies text.

### Other AI writing tools

- **Inline AI Assist (Ctrl+K)** — popover on the current selection: rewrite, shorten, expand, with streaming and cancel; commands cover Summarize, Improve, Explain, Translate and Paraphrase Selection.
- **AI Prompt Library** — Preferences → Tools & diagnostics → AI Prompt Library…: stores reusable prompts and inserts them into chat or assist.
- **Grammar proofreading** — Writing Studio Proofread panel uses the configured AI provider.
- **Local search and DocQA** — workspace search with tag/wikilink-aware TF-IDF ranking. Search & Ask Ask mode uses the persistent hybrid RAG index (Markdown, text, HTML, JSON/YAML/XML, CSV, Office via OfficePreview/mammoth, PDF via pdfjs; front-matter tags; heading-aware chunks; source offsets), returns ranked passages with engine/index stats, and offers **Answer with AI**: a grounded answer from the configured provider or Local GGUF using only the retrieved passages with `[path:line]` citations, source chips, and an explicit refusal when no relevant passages exist. Background filters for tags, extensions and mtime range exist on the IPC/API; `rag:status` and `rag:clear` manage the local index.
- **AI Slop Checker** — Tools → AI Slop Checker…: fully offline ConcreteInfo `ci-ai-slop-remover` rules — vocabulary/phrase blocklist, em-dash density, paragraph rhythm, rule-of-three triads, bullet/bold inflation, sycophantic openers/closers, hedging stacks and `[VERIFY]` precision flags — with score, severities and line/column jumps. **Rewrite with AI** sends the document to the configured provider with the practitioner-voice prompt and previews the result before replacing or inserting.
- **AI metadata stripping** — Tools → Strip AI Metadata… removes AI/provenance containers losslessly with content verification:
  - PNG: `caBX`, `tEXt`, `iTXt`, `zTXt`, `eXIf`
  - JPEG: APP1, APP3–APP15, COM
  - WebP: EXIF/XMP plus VP8X flags
  - SVG `<metadata>`; PDF Info + XMP; DOCX `docProps`; EPUB generator meta and `META-INF/metadata.xml`
  - MP3 ID3, WAV LIST/id3, MP4/MOV/M4A via lossless FFmpeg remux
  - Markdown/HTML AI frontmatter keys and provenance comments
  - **Clean AI Metadata on Export** is on by default (`stripMetadataOnExport`).
- **Paraphrase caveat** — AI paraphrase is a watermark mitigation only; statistical text watermarks cannot be reliably removed, meaning may change, and the app confirms first.

---

## 4. Export, conversion, import and publishing

### Export formats

Every Export-menu entry resolves to a real writer.

| Group | Formats |
|---|---|
| Documents | PDF, PDF (Enhanced), DOCX, DOCX (Enhanced), ODT, ODP, PPTX, Beamer slides (`.pdf`), RTF, LaTeX, EPUB, MOBI (via Calibre) |
| Web / slides | HTML, Reveal.js slides |
| Markdown / markup | Markdown, AsciiDoc, reStructuredText, MediaWiki, Org-mode, Textile, Man page |
| Wikis / data | Confluence/Jira wiki, JSON, YAML, TOML, JATS XML, Jupyter notebook |
| Spreadsheets | XLSX, CSV |

### Branded output and templates

- **ConcreteInfo branded defaults** for plain (non-Word-template) exports:
  - HTML (`ci-html`) — embedded Inter, brand tables/code/print/dark CSS, footer, OG meta.
  - PDF (`ci-pdf`) — brand typography, colours, rule and footer; Electron fallback renders branded HTML with page footer.
  - DOCX (`ci-docx`) — Inter typography, brand headings, table header/zebra, branded header/footer with PAGE/NUMPAGES fields, code shading.
  - PPTX (`ci-pptx`) — 16:9 slides, brand theme fonts/colours, title/content chrome, footer.
  - XLSX (`ci-xlsx`) — README sheet, brand styles, frozen header/filter/column widths, Indian number and currency formats, print setup.
  - Markdown (`ci-md`) — front-block and language-tagged code fences.
- **Export themes** — ConcreteInfo (Brand) default plus Modern, Classic, Sepia, Minimal and Elegant for PDF, Word and HTML exports. The HTML exporter embeds the full theme stylesheet inline in the document (no external temp stylesheet link) and honours the selected theme's heading colours, link colour, fonts, section rules, dark-mode and print rules.
- **Word templates** — Enhanced DOCX and PDF exports inherit an uploaded Word template's colour scheme, fonts, table borders/header contrast and code shading. Code, inline code and ASCII art always use the active bundled monospace font (JetBrains Mono / Fira Code) with a merge-safe font table that preserves the template's fonts.
- **Monospace clarity** — ASCII art and code render in Fira Code, JetBrains Mono or a system monospace fallback and are embedded in HTML, PDF, DOCX and EPUB exports.
- **Headers, footers and page setup** — dynamic fields (title, author, page number, date, time), logo, page sizes A3–Tabloid/custom, margins and orientation; print preview with styles.
- **Export presets** — save and reuse combinations of format, theme, page setup and options.
- **Excel export** — Markdown tables become native `.xlsx` sheets, one sheet per table.

### Conversion and import

- **Universal converter (Ctrl+Shift+C)** — batch/one-off conversion across documents, images, audio and video using Pandoc, FFmpeg, ImageMagick and MarkItDown.
- **Import Document** — 30+ formats through Pandoc.
- **Import with MarkItDown** — turns PDF, DOCX, PPTX, XLSX, Outlook `.msg`, EPUB, HTML, images, ZIP, CSV, JSON and XML into Markdown. Bundled in release builds when its PyInstaller bundle is present; otherwise falls back to system `markitdown`. `markitdown[all]` adds audio transcription and OCR.
- **Batch Jobs** — Tools → Batch Jobs…: persistent background queue stored in `<userData>/batch-jobs.json`. Converts whole folders with recipe/format, include-subfolders, concurrency 1–4, per-file progress/status, cancel, retry failed, remove/clear and completion summary. Jobs survive restarts.
- **Legacy batch converters** — Batch PDF, Image, Audio and Video Conversion menu entries plus **Convert Markdown Folder…**.
- **Document Compare** — Tools → Document Compare… offers a line diff of two Markdown/text files plus a **Structured Document Review** mode for Markdown, text, DOCX, ODT, PPTX, XLSX and PDF: paragraph/block changes, heading changes, table row and table-cell differences, moved blocks, moved top-level sections, metadata/page-count/word comparisons, per-change **Accept/Reject** decisions, exportable Markdown review report, and a merged reviewed copy built from the decisions.
- **Web capture to Markdown** — Tools → Capture Web Page to Markdown… fetches an http/https page (15 s timeout, 5 MB cap), extracts the readable article, converts HTML to Markdown (headings, lists, links, images, code fences, tables, blockquotes) and adds YAML front matter (title, source, site, captured timestamp in IST, excerpt), with preview and insert-into-new-tab. **Import Browser Bookmarks…** reads a Netscape bookmark export into grouped Markdown lists (http/https only, deduplicated).
- **Publish** — File → Publish…: self-contained HTML bundle (local images inlined, CSS embedded, no CDN) or Markdown/HTML to a GitHub Gist with an ephemeral token or `GITHUB_TOKEN`.

### Export path handling

Save and export dialogs run through `PathGuards.ensureFileExtension`: a bare filename such as `report` becomes `report.md` for Markdown export/Save As (and the chosen extension for DOCX/PDF/plugin/text/binary exports); an explicitly typed different extension is preserved.

### Known export constraints

- **ODP** is rendered as PPTX then converted with LibreOffice (`soffice --convert-to odp`); it fails with a clear message when LibreOffice is absent.
- **YAML/TOML** use the built-in `DataExport` writer because Pandoc has no writer for them.
- **XML** exports standalone JATS (`-t jats -s`).
- **Universal converter** pins explicit `-t` writers for extensions Pandoc does not infer (`.mediawiki`, `.docbook`, `.man`, `.latex`) so it never writes HTML into those files.
- **MOBI** requires Calibre on `PATH`; **MarkItDown** is optional at runtime and falls back to a system install; **LibreOffice**, **MiKTeX/TeX Live**, **ImageMagick**, **PlantUML + Java** remain optional system tools.

---

## 5. PDF viewer, editor and annotations

- **Tabbed PDF viewer** — pdfjs-dist 6 rendering with selectable text layer, in-document search with match highlights, page navigation, zoom in/out, fit width/page, rotation and page thumbnails.
- **PDF Editor toolkit**:
  - Merge PDFs; split by page range; compress; rotate pages; delete pages; reorder pages.
  - Add watermarks; remove separate `/Watermark` annotation objects; cover an area; add page numbers.
  - Crop pages; extract text; extract images.
  - Encrypt/decrypt with real passwords; set permissions.
  - Fill forms.
  - OCR PDF to Markdown; PDF to Markdown conversion.
- **PDF Annotations, Signature & Redaction** — Tools → PDF Annotations…: sticky notes, highlights, underlines, visible signature images and opaque cover redaction; true rasterised removal when poppler + sharp are available. Every redaction returns a **verification report**: page-rasterized, area-text-removable, removed-token-absent (hashed tokens), page-geometry and rotation checks; a page still carrying a selectable text layer is labelled **VISUAL COVER ONLY — NOT A SECURE REDACTION** and never marked verified; the report can be saved as JSON from the dialog.
- **Visible-mark tools** — PDF → Remove Watermark Annotations, PDF → Cover Area, Image Tools → Crop and Cover Area alter content. Burned-in/pixel watermarks cannot be guaranteed removed by annotation removal; those need content editing.
- **PDF export** — markdown/HTML to PDF via Electron hidden window with page footer and print-to-PDF; DOCX→PDF falls back to built-in Office renderer plus Chromium `printToPDF` when LibreOffice is unavailable.

---

## 6. Office documents without LibreOffice

- **Direct open** — File → **Open Office Document…**, File → Open with Office filter, Explorer open, deep links and macOS `open-file` route DOCX, PPTX, XLSX, ODT, ODP and ODS to the built-in Office Preview instead of reading them as UTF-8.
- **Structured preview** — DOCX, PPTX, XLSX, ODT, ODP and ODS render locally with structure (slides, sheets, headings, tables, text); mammoth converts DOCX to HTML for preview.
- **Export from preview** — export Markdown or HTML, copy Markdown or insert it into the editor.
- **Native ODP export** — ODP 1.3 writer using JSZip, with no LibreOffice dependency.
- **Further conversion** — Import Document (Pandoc) and the Universal Converter convert Office files to Markdown and other formats. LibreOffice remains optional for best-fidelity conversion.

---

## 7. Flowchart editor and ASCII Art Studio

### Flowchart editor (Ctrl+Alt+F)

- **Standalone Visio-style editor** built on maxGraph 0.25 in a sandboxed window.
- **Direct manipulation** — drag and resize shapes, centre connect handle, selection rings/grips, multi-select, align/distribute, property inspector.
- **Connector tool (`C`)** — click source then target to link shapes, chaining without re-arming; orthogonal connectors.
- **Canvas controls** — pan/zoom, grid snap, alignment guides, undo/redo with 200-step history.
- **Templates** — built-in flowchart templates.
- **Persistence** — versioned JSON (`version: 3`, nodes/edges/styles) auto-saved to `<userData>/flowchart-session.json` (600 ms debounce); open/save `.flowjson`.
- **Export** — clean SVG, PNG and JPG via `ImageExport`; Visio `.vsdx` export via `flowchart-vsdx-export.js`.
- **Import** — Mermaid import/export (positions, widths and shape colours are lossy by design); **multi-page Visio `.vsdx` import** with an accessible page chooser (shapes, connectors, colours, heuristic shape-kind detection; documented subset).
- **Limit** — flowchart sidebar panel is not registered; use the standalone window. Snap-to-grid is not reachable from the current UI.

### ASCII Art Studio (Ctrl+Shift+A)

- **Standalone sandboxed window** with live preview.
- **Text mode** — 17 hand-coded fonts plus ~349 FIGlet faces with searchable font gallery previewing current text in each face (24 per page); wrap width, letter spacing, alignment and smushing.
- **Box mode** — single, double, rounded, heavy, shadow and ASCII frames with padding, alignment and minimum width.
- **Template mode** — 16 diagram fragments shown as thumbnails.
- **Custom fonts** — import `.flf`/`.tlf` FIGlet fonts.
- **History** — persistent copy/insert history; options persist via `ascii:options`.
- **Output** — copy, save, or insert as a fenced code block (or plain text) into the editor; standalone exports always use a bundled/system monospace font (Fira Code, JetBrains Mono, or system fallback).

---

## 8. Knowledge, writing studio and workflow

### Sidebar panels

| Panel | Purpose |
|---|---|
| Explorer | Workspace/file tree; opens Markdown, text, Office and PDF files |
| Search & Ask | Tag/wikilink workspace search; persistent hybrid RAG passages (Office/PDF included) with engine/index stats; grounded **Answer with AI** with `[path:line]` citations and empty-context refusal; modern card/toolbar layout |
| Git | Status, staged/unstaged hunk staging & discard, merge-conflict banner with Use mine / Use theirs, ASCII graph, commit, branch switch, push/pull (`simple-git` 4) |
| Outline | Heading outline for the active document |
| Backlinks | Bounded BFS backlinks from wiki-links |
| History | Version snapshots with restore, diff, delete, prune and export |
| Daily Notes | Today's `YYYY-MM-DD.md` and existing daily notes |
| Daily Templates | Create/apply/save/delete daily note templates |
| Snippets | Saved reusable snippets; Tab expands them in the editor |
| Templates | Built-in and custom document templates |
| Trash | App Trash: restore, purge individual items, empty trash |
| Document Insights | Document metrics |
| Tags | Workspace tag index |
| Link Graph | Local knowledge graph of wiki-links |
| Comments | Anchored inline comments |
| Writing Studio: Manuscript, Goals, Snapshots, Proofread | Manuscript sprint goals, writing goals, snapshot checkpoints, AI proofreading |
| AI Chat | AI Assistant chat panel |

- **Daily notes (Ctrl+Alt+D)** — convention `<userData>/notes/daily/YYYY-MM-DD.md`, one file per local date; template loaded from `<userData>/notes/templates/daily.md` when present.
- **Quick Note (Ctrl+Alt+Q)** — global scratchpad that appends to `<userData>/notes/quick-notes.md` without disturbing the workspace.
- **Version history** — automatic pre-save snapshots at `<userData>/versions/by-path/<sha1>/`; keeps 20 snapshots; restore, diff, delete, prune, export.
- **Writing Studio** — Zen mode (F11), live outline, writing analytics, word-count goals, manuscript sprint goals, snapshot checkpoints and proofreading panel.
- **Template Manager** — Preferences → Tools & diagnostics → Template Manager… with **Templates** and **Snippets** tabs: 14 built-in templates including the engineering pack (Inspection & Test Report, Calculation Note, Revision & Approval Sheet, Project Glossary) + custom items, search, category filter, create/edit/duplicate/delete, versioned JSON import/export.
- **Tools menu focus** — after moving configuration/diagnostics into Preferences, Tools keeps document actions (Strip AI Metadata, AI Slop Checker, Markdown Lint, Front Matter, Rename Note, Trash, PDF Annotations, Preview Office, Batch Jobs), generators (Table, ASCII, Flowchart), Quick Note/Daily Note, Document Compare and Media tools.
- **Plugin Manager** — Preferences → Tools & diagnostics → Plugin Manager…: lists plugins with manifest validation; built-in plugins are Writing Studio, AI Assistant and Collaboration, plus a sample plugin; manifest-based discovery, registry, command API, event bus, settings store and format registry.
- **Diagnostics & Error Reports** — Preferences → Tools & diagnostics → Diagnostics & Error Reports…: opt-in local redacted error capture with fingerprint dedup, no automatic upload; export a report for issue filing.
- **Auto-update** — Help → Check for Updates via electron-updater (falls back to opening Releases if unavailable).
- **About, Dependencies & Requirements, Third-Party Notices, Help Guide** — Help menu windows:
  - **About** — version, runtime/build metadata (date, commit, Electron), feature summary and ConcreteInfo links.
  - **Dependencies & Requirements** — required, optional and bundled tools plus full library/runtime list with licences.
  - **Third-Party Notices & Licenses** — legal notices.
  - **User Guide & Features** — offline guide with clickable contents/category anchors, 8 embedded screenshots and current feature coverage.

---

## 9. Preferences

**Preferences (Ctrl+,)** and **Edit → Keyboard Shortcuts…** expose:

- **Appearance** — Light / Dark / Follow System (`appTheme`).
- **Editor** — 37 themes, font size, line numbers, word wrap, scroll sync, spell check.
- **Typography** — monospace font (JetBrains Mono / Fira Code), ligatures.
- **Language** — interface language English / हिन्दी (Hindi).
- **Editing** — Vim keybindings, snippet Tab expansion, writing goal.
- **Privacy & export** — Clean AI Metadata on Export, Local-only mode (block remote AI/remote PlantUML), Allow remote PlantUML, API-key storage status note.
- **Local RAG index** — embedding backend (`local-hash` or `local-gguf` neural), excluded glob patterns.
- **Backup & portable data** — shows the active data directory (portable/source when redirected), present data counts and encrypted-key presence; **Export Backup…** writes a versioned ZIP (settings incl. prompt library/export presets/shortcuts, snippets, custom templates, notes, logos; optional exclusion of encrypted API keys) and **Restore Backup…** validates manifest schema/paths/JSON, creates a pre-restore rollback backup in `<userData>/backups`, restores atomically and asks for a restart.
- **Tools & diagnostics hub** — launchers for AI Assistant Settings, Local GGUF Models, AI Prompt Library, Template Manager, Plugin Manager, Diagnostics & Error Reports and Keyboard Shortcuts (moved out of the clutter of the Tools menu).
- **Shortcuts** — remappable keyboard shortcuts with conflict warnings, clear and reset.
- **Preferences hub** — the Preferences modal uses a sidebar navigation layout: Settings panes (Appearance, Editor, Privacy & Export, Local RAG index, Backup & portable data) and Tools & diagnostics launchers (AI Settings, Local GGUF Models, Prompt Library, Template Manager, Plugin Manager, Diagnostics, Keyboard Shortcuts) as sidebar options instead of stacked buttons; Tools menu keeps document actions (including Capture Web Page to Markdown… and Document Compare), generators and media tools. Portable mode resolves `--data-dir=<path>` / `--user-data-dir`, `PAGEWEAVER_DATA_DIR`, or electron-builder's `PORTABLE_EXECUTABLE_DIR` (`PageWeaverData`) before any userData path is created.
- **AI Assistant settings** — open the AI Settings modal (provider, model, base URL, API key, temperature, Test connection, Load models, Select model… for `.gguf`, Local GGUF & local servers…).

---

## 10. Keyboard shortcuts (defaults)

| Action | Default shortcut |
|---|---|
| New File / New Tab | Ctrl+N / Ctrl+T |
| Open File | Ctrl+O |
| Open PDF | Ctrl+Shift+O |
| Save / Save As | Ctrl+S / Ctrl+Shift+S |
| Export | Ctrl+E |
| Quick Switcher | Ctrl+P |
| Command Palette | Ctrl+Shift+P |
| Find & Replace | Ctrl+F |
| Undo / Redo | Ctrl+Z / Ctrl+Shift+Z |
| Close Tab | Ctrl+W |
| Toggle Preview | Ctrl+Shift+V |
| Zoom In / Zoom Out | Ctrl+Shift++ / Ctrl+Shift+- |
| Preferences | Ctrl+, |
| Zen Mode | F11 |
| Inline AI Assist | Ctrl+K |
| Quick Note | Ctrl+Alt+Q |
| Daily Notes | Ctrl+Alt+D |
| Universal Converter | Ctrl+Shift+C |
| Table Generator | Ctrl+Shift+T |
| ASCII Art Generator | Ctrl+Shift+A |
| Flowchart Generator | Ctrl+Alt+F |
| Flowchart undo / redo / delete | Ctrl+Z / Ctrl+Shift+Z / Delete |
| Add Comment at Cursor / Next Comment | Ctrl+Alt+M / F8 |
| Print / Print Preview | File → Print (no default Print shortcut) |
| Writing Analytics | Command Palette only (Ctrl+Shift+A is taken by ASCII Art) |

Shortcut overrides are stored and applied through **Edit → Keyboard Shortcuts…**.

---

## 11. Themes

37 built-in editor themes (`ThemeRegistry.bootstrap.js`):

- **Light (14)** — Atom One Light (default), GitHub Light, Light, Solarized Light, Gruvbox Light, Ayu Light, Sepia, Paper, Rose Pine Dawn, Concrete Light, Catppuccin Latte, One Light, Winter is Coming (Light), Spring Light (seasonal).
- **Dark (22)** — Dark, One Dark, Dracula, Nord, Monokai, Material, Gruvbox Dark, Tokyo Night, Palenight, Ayu Dark, Ayu Mirage, Oceanic Next, Cobalt2, Concrete Dark, Concrete Warm, Catppuccin Frappé, Catppuccin Macchiato, Catppuccin Mocha, Tokyo Night Storm, Synthwave '84, Outrun, Winter is Coming (Dark).
- **High-contrast (1)** — Solarized Dark (High Contrast).

Selected theme persists in `<userData>/settings.json` (`theme`, default `atomonelight`). The app shell appearance is independent (`appTheme`).

---

## 12. Security and privacy model

- **Sandboxed windows** — main, auxiliary, PDF/CLI and Quick Note windows run with `contextIsolation`, sandbox and `nodeIntegration: false`. The main page loads the esbuild renderer bundle and a strict CSP: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; media-src 'self' blob: data:; object-src 'none'; base-uri 'self'; form-action 'none'`. PDF.js worker is local (`src/pdf.worker.mjs`).
- **Preload bridge** — `window.electronAPI` through `contextBridge`; whitelisted send/receive channels plus validated file helpers and generic send/invoke gated by whitelists; no raw `ipcRenderer` or Node globals in pages. Current whitelists: 160 send / 77 receive channels.
- **Path guards** — `PathGuards` canonicalises real paths (symlinks), blocks system/credential directories on path boundaries, uses safe joins inside user-data folders, enforces size limits, and only opens allowed `http(s)`/`mailto` URLs externally via `PathGuards.isAllowedExternalUrl`.
- **Navigation hardening** — every created window wires `will-navigate` and `setWindowOpenHandler`: external http/https/mailto open in the system browser; new Electron windows denied; local navigation restricted to the window's own file (same-document `#fragment` allowed for the Help Guide TOC). Local navigation supports the offline Help Guide anchors.
- **Rendering** — DOMPurify sanitises preview HTML. Remote PlantUML rendering is opt-in (default off, main-proxied via `plantuml:render-remote`) so diagram source reaches `plantuml.com` only when enabled.
- **Permissions** — `setPermissionRequestHandler` and `setPermissionCheckHandler` allow clipboard read/write only; camera, microphone, geolocation and notifications are denied.
- **External commands** — all run through `execFile` with fixed argv arrays; no shell interpolation.
- **AI safety** — API keys stay in the main process; image attachments are re-validated in main before provider shaping; folder context uses the validated workspace lister that skips hidden/build directories.
- **Local data** — documents, chats, settings, snippets, templates, history, batch jobs and diagnostics live under Electron `userData`.
- **API-key protection (v5)** — `SecureKeys` encrypts `plugins.ai-assistant.apiKey` and every `profiles.*.apiKey` with Electron `safeStorage` (`pwenc:v1:` envelopes), decrypts only in main memory, and migrates legacy plaintext keys on startup. Credential-store status is exposed via `security:storage-status` and shown in Preferences/AI Settings; Linux `basic_text` fallback is reported honestly rather than claimed as strong encryption.
- **REPL caveat** — the command-palette/bottom-panel code REPL intentionally executes Node/Python/Bash code through the bridge with a 10-second timeout; use only with trusted input.
- **Network access & local-only mode** — **Preferences → Privacy & Export → Local-only mode** blocks remote AI providers and remote PlantUML (`local_only` error from complete/stream/list-models/test-connection/doc-qa:answer; remote PlantUML denied). Local GGUF and localhost/127.0.0.1/::1 providers stay allowed. Remote document context requires explicit consent. Network access otherwise occurs only for configured providers, update checks and opt-in publish actions.
- **Backup & restore safety** — backup archives contain only an allowlisted set of user-data paths (settings, snippets, custom templates, notes, logos); restore rejects archives with unsafe/traversal paths, unknown locations, wrong app id, newer schema versions, invalid JSON or oversized entries, and writes files atomically. A pre-restore rollback backup is created before overwriting existing data. Encrypted API keys restore only for the same OS user and machine. Portable data directories can be selected with `--data-dir=<path>`, `PAGEWEAVER_DATA_DIR`, or `PORTABLE_EXECUTABLE_DIR` (electron-builder portable).

---

## 13. Accessibility, languages and customisation

- **Keyboard and focus** — skip link to the editor; dialogs trap focus, close on Escape, restore focus to the invoking control; visible focus styles across themes.
- **Screen-reader semantics** — audited with axe-core 4.14.1 and Chromium accessibility tree in E2E: main landmark, named editor, labelled sidebar buttons, dialogs and named buttons; 0 critical/serious violations in the current suite.
- **Reduced motion and contrast** — honours `prefers-reduced-motion` and `prefers-contrast`; interactive text/background pairs target WCAG AA.
- **Languages** — English and हिन्दी (Hindi) under Preferences → Interface language. In-place DOM translator covers static markup, CAMS2 dialogs, toasts, dynamic status text and accessible attributes (`title`, `placeholder`, `aria-label`, `alt`) using 1,710 exact phrases and 403 parameterised patterns; skips editor/preview/code/templates/user content and restores English exactly. Main-process menu labels, native OS dialogs, brand/technical tokens and exported content remain English.
- **Remappable shortcuts** — Edit → Keyboard Shortcuts… rebind, clear, reset; conflict warnings; persists overrides.

---

## 14. Data locations and persistence

| Data | Location |
|---|---|
| Settings (theme, vim, monospace, goals, AI provider/model/keys, profiles, conversations, snippets, templates, presets, `appTheme`, `stripMetadataOnExport`, `plugins.ai-assistant.*`) | `<userData>/settings.json` |
| Recent files | `<userData>/recent-files.json` |
| Snippets | `<userData>/snippets.json` |
| Autosave recovery | `<userData>/autosave/by-path/<sha1>/recovery.md` |
| Version history (keep 20) | `<userData>/versions/by-path/<sha1>/` |
| Comments sidecar | `.comments/<doc>.md.json` next to the document |
| Quick notes | `<userData>/notes/quick-notes.md` |
| Daily notes / templates | `<userData>/notes/daily/YYYY-MM-DD.md`, `<userData>/notes/templates/daily.md` |
| Batch jobs | `<userData>/batch-jobs.json` |
| Flowchart session | `<userData>/flowchart-session.json` |
| Help guide HTML | `<userData>/help-guide.html` |
| Persistent RAG index | `<userData>/rag-index.json` (incremental folder cache with embedding backend/vector metadata; delete or use Clear index to rebuild) |
| Backup archives | User-chosen `.zip` (manifest schema v1; `data/settings.json`, `snippets.json`, `custom-templates.json`, `notes/**`, `logos/**`) |
| Pre-restore rollback backups | `<userData>/backups/pre-restore-<timestamp>.zip` |
| Session tabs | `localStorage` `editor-session` (2 MB budget) |
| Sidebar width | `localStorage` `mc-sidebar-panel-width` |
| Inserted image assets | `<document-dir>/assets/` |

---

## 15. Packaging, platforms and bundled tools

- **Electron 45**, Node.js 24 LTS, vanilla CommonJS JavaScript with esbuild bundles for renderer, maxGraph flowchart editor and Lucide icons; Jest 30 + jsdom tests; ESLint 10; electron-builder 26.18.
- **Windows** — NSIS installer, portable and zip (x64); optional code-signing scripts (`build:win-signed`, `create-cert`); unsigned builds warn via SmartScreen.
- **macOS** — dmg, unsigned by default (`identity: null`), macOS 13+ minimum.
- **Linux** — `.deb`, AppImage and snap (strict/stable); local deb and AppImage have been built for v4.19.12.
- **File associations** — `.md`, `.markdown`, `.pdf`.
- **Auto-update** — `electron-updater` with GitHub provider `amitwh/pageweaver`.
- **GitHub release provenance** — the tag-triggered release workflow creates GitHub Artifact Attestations (Sigstore, `actions/attest-build-provenance`) for Linux, Windows and macOS assets and publishes a canonical `SHA256SUMS.txt`; users verify with `gh attestation verify <asset> -R amitwh/pageweaver` and `sha256sum -c SHA256SUMS.txt`. No extra signing service is required. Optional secrets add detached GPG signatures for every asset (`*.asc`, `SHA256SUMS.txt.asc`, `pageweaver-release-key.asc` from `GPG_PRIVATE_KEY`/`GPG_PASSPHRASE`) and Windows Authenticode signing via `CSC_LINK_BASE64`/`CSC_KEY_PASSWORD`.
- **Bundled tools/runtime** — Pandoc 3.9.0.2 (SHA-pinned except darwin), FFmpeg (`ffmpeg-static`), sharp 0.35.6, node-llama-cpp 3.22.5 and the full JavaScript/runtime libraries listed with versions, licences and authors in [README.md](README.md) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). MarkItDown is bundled only when `npm run bundle:markitdown` produced a bundle for that platform; otherwise system MarkItDown is used.
- **Optional system tools** — LibreOffice, MiKTeX/TeX Live, ImageMagick, PlantUML + Java, Calibre, `markitdown[all]`, poppler (enhanced redaction rasterisation).
- **Legal files** — [LICENSE](LICENSE), [SOURCES.md](SOURCES.md), [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md), `third-party-licenses/`; in-app under Help → Third-Party Notices & Licenses.
- **In-app help** — Help → User Guide & Features opens the offline guide with clickable contents, 8 embedded compressed WebP screenshots, and coverage of editor, AI, Office, PDF, flowchart, ASCII, batch jobs, publishing, accessibility and shortcuts.

---

## 16. Quality baseline (v5.1.5)

- **Jest** — 204 suites, 4,233 tests total: 4,231 passed, 2 skipped; 0 failures.
- **ESLint** — clean across `src` and `tests`; CI runs `npm audit --omit=dev --audit-level=high`.
- **Electron E2E smoke** — 43/43 checks under Xvfb: axe-core 4.14.1 with 0 critical/serious violations, accessibility tree, keyboard/focus trap, English↔Hindi DOM switch, PDF viewer/search, Office preview, Local GGUF dialog, batch jobs real conversions, v5 persistent hybrid RAG IPC retrieval, security storage status + local-only remote block, structured document review IPC (paragraph/table/report), backup status + web-capture URL guard IPC, redaction verification IPC (cover-only reported not verified), AI provider ↔ Local GGUF model sync IPC, AI chat streaming IPC validation, AI settings Local GGUF provider + context field, chat panel axe, all dialogs axe, sidebar resizer/panels/status bar/toolbar/tab accents.
- **Local release artifacts** — local v5.1.5 build produced `dist/pageweaver_5.1.5_amd64.deb` (248 MB) and `dist/PageWeaver-5.1.5.AppImage` (318 MB). GitHub Release v5.1.5 includes GPG-signed assets (`*.asc`, `SHA256SUMS.txt.asc`, `pageweaver-release-key.asc`), GitHub Artifact Attestations and `SHA256SUMS.txt`; the release workflow attaches GitHub Artifact Attestations to the platform assets and publishes `SHA256SUMS.txt`.

---

## 17. Known constraints and non-features

- **Desktop only** — no browser/PWA build is shipped; a web-version plan exists under `docs/plans/` as future work.
- **Neural/semantic search** — `@xenova/transformers` is not a dependency; v5 RAG uses deterministic local-hash embeddings + hybrid lexical ranking. A bundled neural embedding model is a future optional tier. Search & Ask passages alone are retrieval-only; generative answers require an explicit **Answer with AI** action and the configured AI provider.
- **DocQA** does not generate answers; it returns passages and source references.
- **Flowchart** — Mermaid interop loses positions, widths and shape colours; VSDX import supports a documented subset; sidebar flowchart panel is not registered; snap-to-grid has no UI control.
- **Flowchart SVG/PNG export** — export clones the live canvas and may include selection rings/grips when shapes are selected.
- **Visible watermark removal** — removing `/Watermark` annotations or covering areas works only for separate annotations/visible areas; burned-in pixel watermarks cannot be reliably removed. AI paraphrase is only a mitigation for statistical text watermarks.
- **Local GGUF** — text-only (no vision attachments); OpenCL is not a supported llama.cpp backend.
- **Office/format fidelity** — DOCX→PDF falls back to the built-in renderer when LibreOffice is missing; ODP export fails without LibreOffice; MOBI needs Calibre; MarkItDown audio/OCR needs `markitdown[all]`.
- **AI keys** — encrypted at rest with Electron `safeStorage` when available; Linux without a keyring falls back to `basic_text` (reported in the UI).
- **Known regressions/gotchas** — shortcut conflict: `Ctrl+Shift+A` is ASCII Art (menu accelerator wins) and Writing Analytics is Command Palette only; theme switching resets body classes (mono/zen classes can be lost); duplicate 30-second autosave loops; `origin/react-electron` and old branches are separate history.
- **First-use confirmation in AI chat** uses `window.confirm`, which Electron disables; chat panel ignores `{error, code}` on the non-streaming fallback path — check the status line/badge if a provider fails silently.
- **In-app menu labels** stay in English; exported content and user documents are never translated by the DOM translator.

---

## 18. Related documentation

- [README.md](README.md) — user-facing guide, screenshots, installation, dependency tables, licences and credits.
- [CLAUDE.md](CLAUDE.md) — architecture, security model, build/packaging notes, release history and gotchas.
- [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) — component notices.
- [SOURCES.md](SOURCES.md) — GPL source availability for Pandoc/FFmpeg.
- [scripts/README.md](scripts/README.md) — build tooling.
- **Help → User Guide & Features** inside the app — offline illustrated guide with clickable sections.

---

© ConcreteInfo · [concreteinfo.in](https://concreteinfo.in) · [concreteinfo.online](https://www.concreteinfo.online) · [github.com/amitwh/pageweaver](https://github.com/amitwh/pageweaver)

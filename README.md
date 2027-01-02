<p align="center">
  <img src="assets/pageweaver-assets/logo-horizontal.png" alt="ConcreteInfo PageWeaver — Write. Shape. Transform." width="460">
</p>

# ConcreteInfo PageWeaver

**Write. Shape. Transform.** — *A ConcreteInfo product.*

- **Write** — Markdown, rich text and AI writing.
- **Shape** — Formatting, diagrams, tables and document design.
- **Transform** — Conversion, PDF tools and AI processing.

A local-first Markdown studio, AI writing workspace, PDF toolkit and universal document converter powered by Pandoc, built with Electron 45 and Node 24. 100% open source (MIT) with no proprietary dependencies.

**Current release: v5.1.6** — **ConcreteInfo PageWeaver** (*Write. Shape. Transform.*): local RAG upgrade (persistent incremental folder index, structure-aware chunks, hybrid lexical + embedding retrieval with optional Local GGUF neural embeddings, Office/PDF text indexing, grounded **Answer with AI** with `[path:line]` citations and refusal path), privacy foundation (OS-keychain API-key encryption with migration, local-only mode, remote-context consent prompt, context inspector), smarter AI chat (context budget/blocks/top-K and usage estimates in AI Settings, **Unload model**, `/compact` command), atomic settings writes, a Preferences tools hub, 14 built-in templates including an engineering report pack, guaranteed file extensions on Markdown/Save As/export paths, web capture to Markdown + browser bookmark import, structured document review compare (paragraph, heading, table-cell, moved sections, accept/reject, report + merged copy), true-redaction verification reports, backup/restore with portable data directory, a password prompt for encrypted PDFs, a sidebar-navigated Preferences modal, themed HTML export with inline CSS, Windows CUDA detection/bundled CUDA backends, max output tokens up to 131,072, and Preferences ↔ sidebar AI/GGUF model synchronisation.

![PageWeaver editor with rich-text toolbar, live preview and colour-coded Lucide sidebar icons, CAMS2 light appearance](docs/screenshots/editor-light.png)

| Surface                                                                                                     | Surface                                                                                  |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| ![AI Chat light: calm conversation view with image attachment, folder chip and insert actions](docs/screenshots/ai-chat-light.png) | ![AI Chat in dark app appearance](docs/screenshots/ai-chat-dark.png)                     |
| **AI Chat** — calm light/dark chat focused on conversation and insert actions, with folder context, image attachments, streaming & Stop | **Dark appearance** — light/dark/follow-system shell independent of editor themes        |
| ![Preferences dialog](docs/screenshots/preferences.png)                                                     | ![Batch Jobs dialog](docs/screenshots/batch-jobs.png)                                    |
| **Preferences** — appearance, themes, monospace, language, editor, privacy, shortcuts & AI settings        | **Batch Jobs** — persistent background conversion queue with progress and retry          |
| ![Template Manager Snippets tab](docs/screenshots/template-manager.png)                                     | ![AI Slop Checker dialog](docs/screenshots/ai-slop.png)                                  |
| **Template Manager** — Templates & Snippets tabs with JSON import/export                                    | **AI Slop Checker** — offline rules with score, severities and line jumps                 |
| ![Text colour picker and rich-text formatting toolbar](docs/screenshots/rich-text.png)                      | ![Table Editor dialog](docs/screenshots/table-editor.png)                                 |
| **Rich text formatting** — text colours, highlight, sub/sup, underline, kbd and callouts                    | **Table Editor** — rows/columns, alignment, live GFM preview and insert                 |
| ![Insert Image dialog](docs/screenshots/insert-image.png)                                                   | ![Find & Replace dialog](docs/screenshots/find-replace.png)                               |
| **Insert Image** — resize, compress and convert to WebP with width and caption syntax                      | **Find & Replace** — plain-text search with a live match counter                         |
| ![Visual flowchart editor](docs/screenshots/flowchart.png)                                                  | ![PDF editor](docs/screenshots/pdf-editor.png)                                           |
| **Visio-style flowchart editor** — maxGraph canvas, connector tool, SVG/PNG/VSDX export and multi-page VSDX import | **PDF toolkit** — merge, split, rotate, delete, reorder, watermark, annotate, encrypt |
| ![About window](docs/screenshots/about.png)                                                                 | ![Dependencies & Requirements dialog](docs/screenshots/dependencies.png)                 |
| **About** — version, runtime/build metadata, links and ConcreteInfo projects                                | **Dependencies & Requirements** — required, optional and bundled tools                   |

**In-app help:** Help → **User Guide & Features** opens a complete offline guide covering every area below, with clickable contents and category links plus embedded screenshots of the main surfaces; Help → **Documentation (README)** opens this file on GitHub. Help → **About**, **Dependencies & Requirements** (tools plus the full bundled library/runtime list), **Third-Party Notices & Licenses**, **Report Issue** and **Check for Updates** round out the menu.

## Features

For a complete, itemised inventory of capabilities, formats, limits, panels and shortcuts, see [FEATURELIST.md](FEATURELIST.md).

### Editor, navigation & appearance

- **Multi-tab editing** — open several files, drag tabs to reorder, pin important tabs, and drag the splitter to resize editor and preview panes.
- **Live preview** — real-time Markdown rendering with syntax highlighting, KaTeX math, Mermaid diagrams, PlantUML (local CLI or opt-in remote), footnotes and interactive task lists.
- **Quick Switcher (Ctrl+P)** — fuzzy search across open tabs, recent files and (when a folder context is available) workspace Markdown files.
- **Command Palette (Ctrl+Shift+P)** — run any registered command by name: editor actions, dialogs, tools, panel toggles and AI commands.
- **37 editor themes** — light, dark and high-contrast themes; the app shell (header, toolbar, tabs, sidebar, dialogs, status bar) independently follows **View → Appearance → Light / Dark / Follow System** and persists the choice.
- **Colour-coded Lucide toolbar & sidebar icons** — Markdown toolbar buttons use per-function colour strokes (formatting, structure, insert, rich text and view groups), and every rail function (Explorer, Git, Snippets, Templates, Outline, Backlinks, History, Search & Ask, Daily Notes, AI Chat, Comments, Writing Studio and more) uses a colour-stroked Lucide icon with no border or pill background, a heavier stroke with a soft glow when active, an accessible name and a tooltip in both light and dark shells.
- **Per-tab accent colours** — each new tab gets a distinct faint background accent colour so open tabs are easy to tell apart, with readable contrast in light and dark appearances.
- **Status bar** — shows the working message and file path on the left; on the right: words, chars, reading time, readability grade, writing goal, **Saved / Unsaved** state, open-tab count, cursor line/column, selection count, encoding, Markdown mode, an **Offline-ready** badge, ConcreteInfo links (website, LinkedIn, GitHub) and © ConcreteInfo.
- **Office files open directly** — File → **Open Office Document…**, File → Open or the Explorer route DOCX/PPTX/XLSX/ODT/ODP/ODS into the built-in structured preview; export to Markdown/HTML, insert Markdown into the editor, copy it, or use Import Document / Universal Converter for further formats.
- **Resizable sidebar** — drag the sidebar panel's right edge (or focus the handle and use Left/Right/Home/End) to widen or narrow it; especially useful for the AI chat. Double-click resets to 280 px; width persists across restarts and stays clamped so the editor keeps usable space.
- **Preferences (Ctrl+,)** — sidebar-navigated modal: Appearance, Editor, Privacy & Export, Local RAG index and Backup & portable data panes, plus Tools & diagnostics launchers (AI Settings, Local GGUF Models, Prompt Library, Template Manager, Plugin Manager, Diagnostics, Keyboard Shortcuts) in the sidebar — covering app appearance, editor theme, monospace font (JetBrains Mono / Fira Code) and ligatures, interface language, Vim keybindings, scroll sync, spell check, writing goal, AI metadata cleaning on export and backup/portable data.
- **Autosave & crash recovery** — 30-second autosave; after an unexpected exit the app offers to restore open tabs and unsaved buffers.
- **Find & Replace** — plain-text search with next/previous navigation, replace-one and replace-all as a single undoable edit.
- **Line numbers, Zen mode (F11), writing analytics, outline and spell check.**

### Rich text, tables & images

- **Rich text syntax** rendered in preview and styled live in the editor:
  - `==highlight==` — soft yellow highlight
  - `[text]{.red}` — palette colours `red`, `orange`, `yellow`, `green`, `blue`, `purple`, `gray` (case-insensitive)
  - `[text]{color=#e5461f}` — custom `#rgb` / `#rrggbb` colour
  - `~subscript~`, `^superscript^`, `++underline++`, `<kbd>Ctrl</kbd>`
- **Callouts** — `:::note`, `:::tip`, `:::warning`, `:::danger`, `:::info` blocks via the toolbar Callout picker or by typing.
- **Task lists** — GFM checkboxes; clicking a preview checkbox toggles the source `[ ]` ↔ `[x]` and re-renders.
- **Table Editor** (toolbar) — build a Markdown table interactively: 1–30 rows, 1–12 columns, accessible cell grid, header toggle, left/center/right alignment, live GFM preview and insert at cursor.
- **Insert Image** (toolbar) — local file or image URL, alt text, caption, max width (16–4000 px, default 1200), quality (1–100) and output format (`auto`, WebP, PNG, JPEG). Local files are resized down (never upscaled) and compressed with `sharp` into an `assets/` folder next to the document; animated GIF/WebP keep original bytes when format is `auto`.
- **Paste or drop images** — saved into `assets/` and embedded with alt text derived from the file name.
- **Sizing & captions** — `![alt](path){width=400}`, `{caption="Figure 1"}` or both; preview images are lazy-loaded and clicking one opens a fullscreen zoom lightbox.
- **Smart paste** — CSV/TSV pastes into a Markdown table; a URL inserts a Markdown link with the page title.
- **Web capture to Markdown** — Tools → **Capture Web Page to Markdown…** fetches an http/https page, extracts the readable article, converts it to clean Markdown with YAML front matter (title, source, captured time, excerpt), previews it and inserts it into a new tab. **Import Browser Bookmarks…** converts a Netscape bookmark export into a grouped Markdown list; only http/https links are kept and duplicates removed.
- **Emoji picker, inline kbd, subscript/superscript, underline and highlight toolbar buttons.**

### AI Assistant & local models

All AI network calls are proxied by the main process — API keys never enter the renderer and the strict Content-Security-Policy stays closed to AI endpoints.

- **Providers** — OpenAI, Anthropic, Ollama, LM Studio, the built-in **Local GGUF** engine (node-llama-cpp) and any OpenAI-compatible or Anthropic-compatible endpoint (LiteLLM proxies, gateways, local servers).
- **Setup & diagnostics** — AI Chat → **Setup…** or Preferences → **AI Assistant Settings…**: per-provider profiles, API key, model name, base URL, temperature, **Test connection**, **Load models**, a **Select model…** `.gguf` picker for the built-in Local GGUF engine, and local server/model browsing (llama.cpp, Ollama, LM Studio, Jan, KoboldCpp, vLLM scan). Enter sends a chat message; Shift+Enter adds a newline.
- **Local GGUF & GPU acceleration** — **Preferences → Tools & diagnostics → Local GGUF Models…** (or AI Chat → Setup… → Local GGUF & local servers…) selects a `.gguf` file, GPU backend (Auto/Metal/CUDA/Vulkan/CPU), GPU layers, context size, max tokens and temperature. Metal (macOS), CUDA and Vulkan (Windows x64 — CUDA prebuilts including the fallback backend are bundled; on Windows an NVIDIA GPU is probed and CUDA is recommended when usable), Vulkan (Linux) and CPU fallback are automatic; NVIDIA/AMD/Intel GPUs accelerate locally with no external server. OpenCL is not a first-class llama.cpp backend. The built-in GGUF engine is **text-only**; AI Assistant Settings adds an **Unload model** button, context/usage fields and a local context-size/max-output-token editor (output tokens up to 131,072). Provider/model settings and the Local GGUF model path stay synchronised between Preferences dialogs, the Local GGUF dialog and the sidebar AI chat status.
- **Streaming chat panel** — token-by-token replies into a live bubble with a typing caret; **Stop** cancels an in-flight request and keeps partial text; automatic non-streaming fallback when streaming is unavailable.
- **Persistent conversations** — switch conversations, new chat, search by title/message/attachment name, rename, delete, clear; stored locally in `settings.json`. Copy, Regenerate and Edit actions on every message (Edit restores text and attachments to the composer).
- **Folder context & persistent RAG** — **Add folder** attaches any folder (independent of the active file) to the current conversation. When **Use document context** is on, the persistent folder index (`<userData>/rag-index.json`, incremental and Office/PDF aware) ranks structure-aware chunks (front matter tags, headings, fenced code preserved) with hybrid lexical + embedding retrieval; the embedding backend can be fast local-hash or the configured **Local GGUF** model (neural embeddings, with visible fallback warning). The unsaved active buffer is queried alongside indexed files; context blocks cite `[path:line]` and an **Inspect context** expander shows exactly which passages were included (local or sent to remote). A consent prompt protects remote sends, and **Preferences → Local RAG index** excludes glob patterns. Use `/compact` in chat to condense history into a summary card that becomes the context for later turns (works with local and cloud providers; no native model command required).
- **Image attachments (vision)** — attach images with the **Image** button, paste from the clipboard or drag/drop onto the composer. Accepts PNG/JPEG/WebP/GIF, up to 4 images per message, 5 MB each and 12 MB per message; large photos are downscaled/recompressed in the browser. Thumbnails appear in the composer and sent bubble. Images are shaped into `image_url` parts for OpenAI-style providers or base64 `image` blocks for Anthropic-style providers and sent to vision-capable models (OpenAI, Anthropic, LM Studio, Ollama, compatible servers). The built-in Local GGUF engine is text-only and shows a clear hint instead of accepting images.
- **Chat extras** — document context toggle, quick prompt chips for empty chats (summarize, improve writing, explain selection, brainstorm), **Use selection**, **Insert last reply**, and a moment-in-time context status line.
- **Inline AI (Ctrl+K)** — rewrite, shorten or expand selected text with streaming and cancel in a popover; commands cover Summarize, Improve, Explain, Translate and Paraphrase Selection.
- **AI Prompt Library** — Preferences → Tools & diagnostics → AI Prompt Library… stores reusable prompts.
- **Grammar proofreading** — the Writing Studio Proofread panel uses the configured AI provider.
- **Local search & DocQA** — workspace search with TF-IDF ranking; Search & Ask Ask mode uses the persistent hybrid RAG index (including Office/PDF text where extraction succeeds) to return ranked passages with headings, tags and source offsets. **Answer with AI** sends the retrieved passages to the configured provider (or Local GGUF) for a grounded answer with `[path:line]` citations and refuses when no relevant passages exist. Passages alone remain retrieval-only.
- **AI Slop Checker** — Tools → AI Slop Checker… runs the ConcreteInfo `ci-ai-slop-remover` rules completely offline: vocabulary/phrase blocklist, em-dash density, paragraph rhythm, rule-of-three triads, bullet/bold inflation, sycophantic openers/closers, hedging stacks and `[VERIFY]` precision flags, with line/column jumps. **Rewrite with AI** sends the document to your configured provider with the practitioner-voice rewrite prompt and previews the result before replacing/inserting.
- **AI metadata stripping** — Tools → Strip AI Metadata… removes AI/provenance containers losslessly with content verification (PNG `caBX`/text chunks, JPEG APP1/APP3–15/COM, WebP EXIF/XMP, SVG metadata, PDF Info + XMP, DOCX `docProps`, EPUB meta, MP3 ID3, WAV, MP4/MOV ffmpeg remux, Markdown/HTML frontmatter keys and comments). **Clean AI Metadata on Export** is on by default.
- **Paraphrase caveat** — AI paraphrase is a watermark *mitigation* only; statistical text watermarks cannot be reliably removed and meaning may change (the app confirms first).

### Export, conversion & publishing

- **Export formats** — PDF, DOCX (standard and Enhanced), ODT, ODP, PPTX/Beamer, HTML, Reveal.js slides, EPUB, MOBI (via Calibre), LaTeX, RTF, Man, Markdown, AsciiDoc, reStructuredText, MediaWiki, Org, Textile, Confluence/Jira, JSON, YAML, TOML, JATS XML, Jupyter notebook, CSV and XLSX.
- **ConcreteInfo branded templates** — plain (non-Word-template) exports follow the `ci-*` guidelines:
  - HTML (`ci-html`) — embedded Inter, brand tables/code/print/dark CSS, footer and OG meta.
  - PDF (`ci-pdf`) — brand typography, colours, rule and footer; Electron fallback uses branded HTML plus page footer.
  - DOCX (`ci-docx`) — Inter typography, brand headings, table header/zebra, branded header/footer with PAGE/NUMPAGES fields, code shading.
  - PPTX (`ci-pptx`) — 16:9, brand theme fonts/colours, title/content chrome, footer.
  - XLSX (`ci-xlsx`) — README sheet, brand styles, freeze/filter/column widths, Indian number/currency formats, print setup.
  - Markdown (`ci-md`) — front-block and code-fence language tagging.
- **Excel export** — Markdown tables to native `.xlsx` workbooks (one sheet per table); CSV export.
- **Export themes** — ConcreteInfo (Brand) default plus Modern, Classic, Sepia, Minimal and Elegant styles for PDF/Word exports.
- **Word templates** — Enhanced DOCX/PDF exports inherit the uploaded Word template's colour scheme, fonts, table borders/header contrast and code shading, while code, inline code and ASCII art always use the active bundled monospace font (JetBrains Mono / Fira Code) embedded with a merge-safe font table that preserves the template's own fonts.
- **Monospace clarity** — ASCII and code always render in Fira Code, JetBrains Mono or a system monospace fallback, embedded in HTML/PDF/DOCX/EPUB.
- **Headers & footers / page setup** — dynamic fields (title, author, page number, date, time), logo, page sizes A3–Tabloid/custom, margins and orientation.
- **Export presets** — save/reuse combinations of format, theme, page setup and options.
- **Export themes for HTML too** — HTML export honours the selected Export Theme (ConcreteInfo Brand, Modern, Classic, Sepia, Minimal, Elegant) and embeds the complete stylesheet inline in the HTML file so the exported document renders themed offline (no temporary stylesheet link).
- **Universal converter (Ctrl+Shift+C)** — convert between documents, images, audio and video using Pandoc, FFmpeg, ImageMagick and MarkItDown.
- **Import documents** — 30+ formats via Pandoc; **MarkItDown** turns any file into Markdown (PDF, DOCX, PPTX, XLSX, Outlook `.msg`, EPUB, HTML, images, ZIP, CSV, JSON, XML). Bundled in release builds when its PyInstaller bundle is present; otherwise system `markitdown`. `markitdown[all]` adds audio transcription and OCR.
- **Batch Jobs** — Tools → Batch Jobs… converts whole folders through a persistent background queue: recipe/format, include-subfolders, concurrency 1–4, per-file progress/status, cancel, retry failed, remove/clear and a completion summary; jobs persist across restarts.
- **Publish** — File → Publish… exports a self-contained HTML bundle (local images inlined, CSS embedded, no CDN) or publishes Markdown/HTML to a GitHub Gist with an ephemeral token or `GITHUB_TOKEN`.
- **Document Compare** — line diff plus **Structured Document Review** for Markdown, text, DOCX, ODT, PPTX, XLSX and PDF: paragraph-level changes, headings, table rows/cell changes, moved blocks and moved sections, metadata/page-count changes, Accept/Reject per change, exportable Markdown review report and a merged reviewed copy.
- **Table Generator** — standalone Markdown table builder window.

### PDF viewer, editor & office documents

- **Tabbed PDF viewer** — selectable text layer, in-document search with match highlights, page navigation, zoom in/out, fit width/page, rotation, page thumbnails. Password-protected PDFs prompt for the password (viewer and PDF Editor thumbnails) and retry clearly on an incorrect password.
- **PDF Editor toolkit** — merge, split by page range, compress, rotate, delete, reorder, add watermarks, remove separate `/Watermark` annotations, cover an area, add page numbers, crop, encrypt/decrypt with real passwords, set permissions, extract text and images, fill forms, OCR and PDF→Markdown.
- **Annotations, signatures & redaction** — Tools → PDF Annotations, Signature & Redaction… adds sticky notes, highlights, underlines, visible signature images and opaque cover redaction (with true rasterized removal when poppler + `sharp` are available). Every redaction produces a **verification report** (page rasterized, area text removed, hashed area tokens absent from the output, geometry preserved); cover-only pages are explicitly labelled **not a secure redaction** and the report can be saved as JSON.
- **Office preview without LibreOffice** — Tools → Preview Office Document… (or File → Open Office Document…) renders DOCX, PPTX, XLSX, ODT, ODP and ODS locally with structured previews, Markdown/HTML export, copy/insert Markdown (mammoth for DOCX→HTML). Native ODP 1.3 export works through JSZip; DOCX→PDF can fall back to the built-in Office renderer plus Chromium `printToPDF`. Import Document (Pandoc) and the Universal Converter convert Office files to Markdown and other formats; LibreOffice remains optional for best-fidelity conversions.
- **Visible-mark tools** — remove separate PDF watermark annotations, cover a PDF region, or crop/cover an image region. Burned-in marks require content editing; pixel-perfect automatic removal is not possible.

### Flowchart editor & ASCII Art Studio

- **Visio-style flowchart editor (Ctrl+Alt+F)** — standalone maxGraph canvas: direct drag/resize, Connector tool (`C`: click source then target, chaining), centre connect handle, snap-to-grid and alignment guides, property inspector, undo/redo (200 steps), multi-select, align/distribute, pan/zoom, persisted versioned session (`flowchart-session.json`).
- **Flowchart import/export** — clean SVG/PNG/JPG and VSDX export, Mermaid import/export (lossy for positions/widths/colours by design), flowchart templates, and **multi-page Visio `.vsdx` import** with an accessible page chooser (shapes, connectors, colours; documented subset).
- **ASCII Art Studio (Ctrl+Shift+A)** — live preview with 17 hand-coded and ~349 FIGlet fonts, searchable font gallery previewing your text in each face, wrap width / letter spacing / alignment / smushing, box frames in six styles (single, double, rounded, heavy, shadow, ASCII) with padding/alignment/min width, ready-made diagram templates, persistent copy/insert history and custom `.flf`/`.tlf` FIGlet font import. Copy, save or insert as a fenced code block.

### Knowledge, writing & workflow

- **Comments** — anchored inline comments stored in `.comments/` sidecars (not in the document); F8 jumps to the next open comment, Ctrl+Alt+M adds one at the cursor; optional append-to-document.
- **Wiki-links & backlinks** — `[[Note]]`, `[[Note|alias]]`, `[[Note#heading]]` with click-to-create; Backlinks panel computes bounded BFS backlinks; Tags and Link Graph panels map the local knowledge base; Document Insights shows document metrics.
- **Daily notes & templates** — Ctrl+Alt+D opens today's `YYYY-MM-DD.md`; Daily Templates seed notes from saved templates.
- **Writing Studio** — Zen mode (F11), live outline, writing analytics, word-count goals, manuscript sprint goals, snapshot checkpoints and proofreading panel.
- **Version history** — automatic pre-save snapshots with restore, diff, delete, prune and export from the History panel.
- **Trash** — deleted files go to the app Trash and can be restored, purged individually or emptied.
- **Quick Note (Ctrl+Alt+Q)** — global scratchpad that appends to `notes/quick-notes.md`.
- **Template Manager** — Preferences → Tools & diagnostics → Template Manager… with **Templates** and **Snippets** tabs: 14 built-in templates (including an engineering report pack: Inspection & Test Report, Calculation Note, Revision & Approval Sheet, Project Glossary) + custom templates/snippets, search, category filter, create/edit/duplicate/delete, and versioned JSON import/export for both.
- **Snippets** — save reusable snippets; Tab expands saved snippets in the editor; snippet manager CRUD in Template Manager.
- **Git panel (Ctrl+Shift+G)** — working-tree status, staged/unstaged hunk staging & discard, merge-conflict banner with **Use mine / Use theirs**, ASCII history graph, commit, branch switch, push and pull (`simple-git`).
- **Markdown Lint** — Tools → Markdown Lint… checks document style and lists findings.
- **Front Matter editor** — Tools → Edit Front Matter… edits YAML front matter in a form.
- **Rename Note and Update Links** — renames a note and updates wiki-links across the workspace.
- **Plugin Manager** — Preferences → Tools & diagnostics → Plugin Manager… lists plugins with manifest validation; built-in plugins include Writing Studio, AI Assistant and Collaboration, plus a sample.
- **Diagnostics & Error Reports** — Preferences → Tools & diagnostics → Diagnostics & Error Reports… opts into local redacted error capture (fingerprint dedup, no automatic upload); export a report for issue filing.
- **Auto-update** — Help → Check for Updates via `electron-updater` (falls back to opening Releases if unavailable).

### Security & privacy

- **Sandboxed windows** — main, auxiliary, PDF/CLI and Quick Note windows run with `contextIsolation`, sandbox and no Node integration. The main page loads a single esbuild renderer bundle and enforces a strict Content-Security-Policy (`script-src 'self'`, no `unsafe-eval`/inline scripts, local PDF.js worker). Quick Note uses the preload bridge with a restrictive CSP.
- **Narrow IPC bridge** — `src/preload.js` exposes `window.electronAPI` through `contextBridge` with whitelisted send/receive channels and validated file helpers; no raw `ipcRenderer` or Node globals reach the page.
- **Path & URL guards** — `PathGuards` canonicalises paths (realpath), blocks system/credential directories on path boundaries, enforces safe joins inside user-data folders and size caps, and only opens allowed `http(s)`/`mailto` URLs externally with navigation handlers on every window.
- **Rendering & permissions** — preview HTML is sanitised with DOMPurify; remote PlantUML rendering is opt-in (default off) and proxied through main; Electron permission requests are limited to clipboard read/write; external tools run through `execFile` with fixed argv.
- **AI safety** — provider keys stay in main-process settings; chat image attachments are re-validated in main (data-URL shape, allowed MIME, per-image 5 MB, 4 per message, per-message/per-request byte caps) before reaching a provider; folder context uses the validated workspace lister which skips hidden/build directories.
- **Local data & key protection** — documents, chats, settings, snippets, templates, history and diagnostics live under the local app data folder, which can be redirected for portable use with `--data-dir=<path>` or `PAGEWEAVER_DATA_DIR` (electron-builder portable builds use `PageWeaverData` beside the executable automatically). **Preferences → Backup & portable data** exports/restores a versioned ZIP of settings (including prompts, presets and shortcuts), snippets, templates, notes and logos with manifest/path validation, a pre-restore rollback backup and an explicit restart prompt. AI provider API keys are encrypted at rest through Electron `safeStorage` (Windows DPAPI, macOS Keychain, Linux Secret Service/KWallet) with automatic migration of legacy plaintext keys; when only the Linux `basic_text` fallback is available the settings UI reports that honestly. **Preferences → Privacy & Export** provides **Local-only mode** (blocks remote AI providers and remote PlantUML), **Allow remote PlantUML**, and shows credential-storage status. Document context is confirmed before any remote send; local-only mode and localhost/Local GGUF targets never prompt. Network access occurs only for configured AI providers, update checks and opt-in publish actions.
- **REPL note** — the command-palette code REPL intentionally executes Node/Python/Bash through the sandbox bridge with a 10-second timeout; use it only with trusted input.

### Accessibility, languages & customization

- **Keyboard & focus** — a skip link jumps straight to the editor; dialogs trap focus, close on Escape and restore focus to the invoking control; visible focus styles in light/dark/high-contrast themes.
- **Screen readers** — audited with axe-core 4.14.1 and Chromium's accessibility tree in the E2E suite: main landmark, named editor, labelled sidebar buttons/dialogs, accessible names and headings. Verify audible output with your desktop screen reader (NVDA/VoiceOver) as part of release QA.
- **Reduced motion & contrast** — honours `prefers-reduced-motion` and `prefers-contrast`; interactive text/background pairs meet WCAG AA; chat and sidebar colours use accessible accent tokens in both light and dark appearance.
- **Languages** — Preferences → Interface language switches **English** and **हिन्दी (Hindi)**. The in-place DOM translator covers static markup, CAMS2 dialogs, toasts, dynamic status text and accessible attributes (`title`, `placeholder`, `aria-label`, `alt`) from 1,710 exact phrases and 403 parameterised patterns while leaving editor content, previews, code and user snippets untouched. Brand names, technical tokens, native OS dialogs and main-process menu labels remain English.
- **Remappable shortcuts** — Edit → Keyboard Shortcuts… (or Preferences → Keyboard Shortcuts…) rebinds, clears and resets commands, warns about conflicts, and persists overrides.

### Keyboard shortcuts

| Action                            | Default shortcut                                         |
| --------------------------------- | -------------------------------------------------------- |
| New File / New Tab                | Ctrl+N / Ctrl+T                                          |
| Open File                         | Ctrl+O                                                   |
| Open PDF                          | Ctrl+Shift+O                                             |
| Save / Save As                    | Ctrl+S / Ctrl+Shift+S                                    |
| Export                            | Ctrl+E                                                   |
| Quick Switcher                    | Ctrl+P                                                   |
| Command Palette                   | Ctrl+Shift+P                                             |
| Find & Replace                    | Ctrl+F                                                   |
| Undo / Redo                       | Ctrl+Z / Ctrl+Shift+Z                                    |
| Close Tab                         | Ctrl+W                                                   |
| Toggle Preview                    | Ctrl+Shift+V                                             |
| Zoom In / Zoom Out                | Ctrl+Shift++ / Ctrl+Shift+-                              |
| Preferences                       | Ctrl+,                                                   |
| Keyboard Shortcuts (remappable)   | Edit → Keyboard Shortcuts…                               |
| Zen Mode                          | F11                                                      |
| Inline AI Assist                  | Ctrl+K                                                   |
| Quick Note                        | Ctrl+Alt+Q                                               |
| Daily Notes                       | Ctrl+Alt+D                                               |
| Universal Converter               | Ctrl+Shift+C                                             |
| Table Generator                   | Ctrl+Shift+T                                             |
| ASCII Art Generator               | Ctrl+Shift+A                                             |
| Flowchart Generator               | Ctrl+Alt+F                                               |
| Flowchart window: Undo / Redo / Delete | Ctrl+Z / Ctrl+Shift+Z / Delete                      |
| Add Comment at Cursor / Next Comment | Ctrl+Alt+M / F8                                      |
| Writing Analytics                 | Command Palette only (Ctrl+Shift+A belongs to ASCII Art) |
| Print / Print Preview             | File → Print (no default Print shortcut)                 |

## Installation

### Prerequisites

- [Node.js](https://nodejs.org/) **v24 or later** (see `engines` in `package.json`) — development and builds only
- [Pandoc](https://pandoc.org/installing.html) **3.9.0.2** — bundled in release builds; in a source checkout run `npm run download-tools` (falls back to system Pandoc on `PATH`)
- [MarkItDown](https://github.com/microsoft/markitdown) — bundled in release builds when `npm run bundle:markitdown` succeeds; otherwise system `markitdown`
- Optional: LibreOffice (best-fidelity Office conversion), MiKTeX/TeX Live (LaTeX PDF), ImageMagick (extra image formats), PlantUML + Java (local diagrams), Calibre (MOBI), `markitdown[all]` (audio transcription / OCR)

### Install dependencies

```bash
npm install
npm run download-tools   # fetches Pandoc 3.9.0.2 for the host platform
```

### Run the application

```bash
npm start
```

### Build for distribution

```bash
npm run download-tools        # once per platform
npm run bundle:markitdown     # optional, bundles MarkItDown for this host
npm run build:win             # or build:mac / build:linux
```

Build output goes to `dist/`. Linux produces deb + AppImage + snap; Windows produces NSIS + portable + zip; macOS produces a dmg (unsigned by default).

### Verify release downloads

Every GitHub Release asset is covered by a GitHub Artifact Attestation (Sigstore build provenance) and listed in `SHA256SUMS.txt` on the release page:

```bash
# Verify that an asset was built by this repository's release workflow (no keys to manage)
gh attestation verify PageWeaver-5.0.1-x64.exe -R amitwh/pageweaver

# Verify a downloaded asset against the published checksums (Linux/macOS)
sha256sum -c SHA256SUMS.txt
```

GitHub attestations prove provenance and integrity of the release assets. When the release workflow is configured with the optional `GPG_PRIVATE_KEY`/`GPG_PASSPHRASE` (and, for Windows SmartScreen publisher trust, `CSC_LINK_BASE64`/`CSC_KEY_PASSWORD`) repository secrets, it also publishes detached GPG signatures (`*.asc` + `pageweaver-release-key.asc`) and Authenticode-signed Windows executables:

```bash
gpg --import pageweaver-release-key.asc
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
```

## Development

```bash
npm test                        # Jest — 204 suites, 4,233 tests (2 skipped)
npm run test:e2e                # Electron E2E under Xvfb — 43 checks incl. axe-core, AX-tree, keyboard, Hindi, chat, RAG IPC, security/local-only, review/backup/redaction-verification IPC, sidebar panels/status bar, resize & toolbar icons
npm run test:watch | test:coverage
npm run lint                    # ESLint (flat config)
npm run format                  # Prettier
npm run build:renderer          # esbuild bundle src/renderer.js → src/renderer/app.bundle.js
npm run build:flowchart-editor  # bundle the maxGraph flowchart editor
npm run build:icons             # bundle the selected Lucide icons
npm run build:help-images       # compress docs/screenshots into assets/help for the User Guide
npm run dist                    # electron-builder for the current platform
npm run build:deb:local         # bump + stamp buildInfo + build a local deb only
```

`build:deb:local` runs tests/lint, bumps the patch version, stamps `buildInfo` (date + commit) for the About dialog, and builds `dist/*.deb` without creating a Git tag or GitHub release. Add `-- --bump minor` for a minor release. The older `release:local` command remains available when GitHub Releases are re-enabled (`-- --publish` pushes the tag for CI).

| Path                                            | Contents                                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `src/main.js`, `src/main/`                      | Electron main process, IPC, export/conversion pipeline, AI providers/attachments, HelpGuide |
| `src/preload.js`                                | contextBridge IPC bridge for the sandboxed main window and auxiliary windows               |
| `src/renderer.js`, `src/renderer/`              | Renderer entry (bundled into `app.bundle.js`), tabs, preview, dialogs, feature controllers |
| `src/sidebar/`, `src/editor/`, `src/flowchart/` | Panels, CodeMirror setup, flowchart model/geometry/export                                 |
| `src/plugins/`                                  | Plugin loader/registry plus built-in plugins (AI Assistant, Writing Studio, Collaboration) |
| `src/i18n/`, `src/renderer/i18n-dom.js`         | Message catalogues, Hindi phrase/pattern packs and DOM translator                         |
| `tests/`                                        | Jest suites (`tests/main/` uses the Node environment)                                     |
| `scripts/`                                      | Tool download, MarkItDown bundling, flowchart/icons/renderer bundling, E2E harness        |
| `docs/plans/`, `docs/accessibility/`            | Design plans, audits and test evidence (history lives in git)                             |

Architecture, security model, packaging details and known issues live in [`CLAUDE.md`](CLAUDE.md); build tooling is documented in [`scripts/README.md`](scripts/README.md).

## Roadmap

Planned work lives in [`docs/plans/`](docs/plans/) so it can be reviewed before anything is built. Nothing listed there has started.

- **Web version** — [`docs/plans/2026-11-21-web-version.md`](docs/plans/2026-11-21-web-version.md). A browser-only build (editor, preview, themes, pdf-lib PDF toolkit, maxGraph flowchart, figlet ASCII — all browser-native) as a new `web` branch cut from `master`, with an optional conversion API for Pandoc parity as a second phase. The plan records why this is a second product rather than a build flag: the app's value lives in the main process spawning external binaries, and a browser cannot do that.

## Appearance

The application shell — header, toolbar, tabs, sidebar, dialogs and status bar — follows the CAMS2 design system: brand `#e5461f`, warm ConcreteInfo gray scale, **Inter** UI type, 8–16 px radii and **Lucide** icons. Toolbar and sidebar rail icons use distinct per-function icon colours with a subtle glow for the active state (no borders or pill backgrounds); dialogs keep a light, form-friendly surface in both app appearances while accents, shadows and backdrop follow the active theme.

- **View → Appearance → Light / Dark / Follow System** switches the shell independently of the document theme; persisted as `appTheme`.
- **View → Editor Theme** keeps the 37 CodeMirror/preview themes independent. When the shell is dark and the editor is on a light theme, the editor temporarily moves to One Dark and restores on return to light (unless the user has picked another theme meanwhile).

## Themes

37 built-in editor themes, registered in `src/main/ThemeRegistry.bootstrap.js`.

### Light (14)

| Theme                     | Id                       |
| ------------------------- | ------------------------ |
| Atom One Light (Default)  | `atomonelight`           |
| GitHub Light              | `github`                 |
| Light                     | `light`                  |
| Solarized Light           | `solarized`              |
| Gruvbox Light             | `gruvbox-light`          |
| Ayu Light                 | `ayu-light`              |
| Sepia                     | `sepia`                  |
| Paper                     | `paper`                  |
| Rose Pine Dawn            | `rosepine-dawn`          |
| Concrete Light            | `concrete-light`         |
| Catppuccin Latte          | `catppuccin-latte`       |
| One Light                 | `one-light`              |
| Winter is Coming (Light)  | `winter-is-coming-light` |
| Spring Light _(seasonal)_ | `spring-light`           |

### Dark (22)

| Theme                   | Id                      |
| ----------------------- | ----------------------- |
| Dark                    | `dark`                  |
| One Dark                | `onedark`               |
| Dracula                 | `dracula`               |
| Nord                    | `nord`                  |
| Monokai                 | `monokai`               |
| Material                | `material`              |
| Gruvbox Dark            | `gruvbox-dark`          |
| Tokyo Night             | `tokyonight`            |
| Palenight               | `palenight`             |
| Ayu Dark                | `ayu-dark`              |
| Ayu Mirage              | `ayu-mirage`            |
| Oceanic Next            | `oceanic-next`          |
| Cobalt2                 | `cobalt2`               |
| Concrete Dark           | `concrete-dark`         |
| Concrete Warm           | `concrete-warm`         |
| Catppuccin Frappé       | `catppuccin-frappe`     |
| Catppuccin Macchiato    | `catppuccin-macchiato`  |
| Catppuccin Mocha        | `catppuccin-mocha`      |
| Tokyo Night Storm       | `tokyo-night-storm`     |
| Synthwave '84           | `synthwave-84`          |
| Outrun                  | `outrun`                |
| Winter is Coming (Dark) | `winter-is-coming-dark` |

### High-Contrast (1)

| Theme                          | Id                  |
| ------------------------------ | ------------------- |
| Solarized Dark (High Contrast) | `solarized-dark-hc` |

The selected theme persists in `<userData>/settings.json` (key `theme`, default `atomonelight`). Adding a theme is one `register()` call in the bootstrap plus one CSS file under `src/styles/themes/`.

## Bundled Dependencies, Legal Notices & Credits

ConcreteInfo PageWeaver's own application code is **MIT-licensed**. The app ships as a self-contained package: the libraries and tools below are bundled or linked into the app, and the remaining large tools are detected from the system when installed. Full license texts and GPL source offers are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md), [SOURCES.md](SOURCES.md) and `third-party-licenses/`, also available in-app under **Help → Third-Party Notices & Licenses**.

### Bundled external tools & runtime

| Component | Version | License | Author / maintainer | Role |
| --- | --- | --- | --- | --- |
| [Pandoc](https://pandoc.org) | 3.9.0.2 | GPL-2.0-or-later (separate process) | John MacFarlane and Pandoc contributors | 25+ export/import formats |
| [FFmpeg](https://ffmpeg.org) (via ffmpeg-static) | ffmpeg-static 5.3.0 | GPL-3.0-or-later build (separate process) | FFmpeg team | audio/video conversion and processing |
| [MarkItDown](https://github.com/microsoft/markitdown) + embedded CPython | 0.1.7 / PSF Python runtime | MIT / PSF | Microsoft and contributors | any-file → Markdown import (optional; falls back to system MarkItDown) |
| [Electron](https://www.electronjs.org) | 45.8.3 | MIT (Chromium BSD-style, Node.js MIT, OpenSSL Apache-2.0) | Electron contributors and OpenJS Foundation | desktop runtime for all app windows |
| [sharp](https://sharp.pixelplumbing.com) + [libvips](https://www.libvips.org) | 0.35.6 | Apache-2.0 / LGPL-2.1-or-later (dynamic libvips) | Lovell Fuller, sharp contributors; John Cupitt, libvips contributors | image resize/compression, WebP, cropping, redaction rasterisation |
| [Inter](https://rsms.me/inter/), [JetBrains Mono](https://www.jetbrains.com/lp/mono/), [Fira Code](https://github.com/tonsky/FiraCode) | bundled fonts | SIL OFL 1.1 | Rasmus Andersson; JetBrains; Nikita Prokopov (tonsky) | UI and editor typography; embedded monospace in exports |

### Bundled JavaScript libraries

Direct runtime libraries bundled into the app/renderer bundles. Transitive dependencies carry their own licence files inside each package and are summarised in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

| Library | Version | License | Author / maintainer | Used for |
| --- | --- | --- | --- | --- |
| [@cantoo/pdf-lib](https://github.com/cantoo-scribe/pdf-lib) | 2.11.1 | MIT | Andrew Dillon and pdf-lib contributors; cantoo fork maintainers | PDF merge/split/rotate/watermark/forms/redaction/encryption |
| [@codemirror/autocomplete](https://codemirror.net), commands, lang-css, lang-html, lang-javascript, lang-json, lang-markdown, lang-python, language, search, state, theme-one-dark, view | 6.x | MIT | Marijn Haverbeke and CodeMirror contributors | editor core, Markdown/language modes, search, folding, One Dark theme |
| [@replit/codemirror-vim](https://github.com/replit/codemirror-vim) | 6.4.0 | MIT | Replit and contributors | Vim keybindings |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 3.5.3 | MPL-2.0 OR Apache-2.0 | Dr.-Ing. Mario Heiderich, Cure53 | HTML sanitisation for preview security |
| [electron-updater](https://github.com/electron-userland/electron-builder) | 6.8.11 | MIT | Vladimir Krivosheev and contributors | auto-update from GitHub Releases |
| [figlet](https://github.com/patorjk/figlet.js) | 1.13.3 | MIT | Patrick Gillespie (patorjk) | FIGlet ASCII fonts |
| [highlight.js](https://highlightjs.org) | 11.13.0 | BSD-3-Clause | Josh Goebel and contributors | syntax highlighting |
| [JSZip](https://stuk.github.io/jszip/) | 3.10.2 | MIT OR GPL-3.0-or-later | Stuart Knightley and contributors | ZIP handling for DOCX/EPUB/VSDX/ODP |
| [KaTeX](https://katex.org) | 0.19.8 | MIT | Khan Academy and KaTeX contributors | math typesetting |
| [Lucide](https://lucide.dev) | 1.98.0 | ISC | Lucide contributors | bundled icon set (toolbar, sidebar, dialogs) |
| [mammoth](https://github.com/mwilliamson/mammoth.js) | 1.13.1 | BSD-2-Clause | Michael Williamson | DOCX → HTML/text preview and export |
| [marked](https://marked.js.org) | 18.4.5 | MIT | Christopher Jeffrey and marked contributors | Markdown parser |
| [marked-footnote](https://github.com/bent10/marked-extensions) | 1.4.0 | MIT | Beni Arisandi | footnotes |
| [marked-highlight](https://github.com/bent10/marked-extensions) | 2.2.4 | MIT | Tony Brix | highlight.js integration |
| [maxGraph](https://maxgraph.github.io/maxGraph/) (`@maxgraph/core`) | 0.25.4 | Apache-2.0 | maxGraph contributors | Visio-style flowchart editor canvas/shapes |
| [Mermaid](https://mermaid.js.org) | 13.0.0 | MIT | Knut Sveidqvist and Mermaid contributors | diagram rendering in preview |
| [node-llama-cpp](https://github.com/withcatai/node-llama-cpp) | 3.22.5 | MIT | Gilad S. and node-llama-cpp contributors; llama.cpp by Georgi Gerganov and contributors | built-in Local GGUF AI, Vulkan/Metal/CUDA (Windows)/CPU backends, embeddings |
| [pdfjs-dist](https://mozilla.github.io/pdf.js/) | 6.5.438 | Apache-2.0 | Mozilla Foundation and PDF.js contributors | PDF rendering, text layer and text extraction |
| [PizZip](https://github.com/open-xml-templating/pizzip) | 3.3.0 | MIT OR GPL-3.0 | Edgar Hipp | DOCX template ZIP manipulation |
| [simple-git](https://github.com/steveukx/git-js) | 4.3.0 | MIT | Steve King and contributors | Git panel status/stage/commit/branch/conflict support |

### Optional external tools (not bundled)

Detected and used when installed by the user; no copy is distributed with the app.

| Tool | License | Author / maintainer | Role |
| --- | --- | --- | --- |
| [LibreOffice](https://www.libreoffice.org) | MPL-2.0 | The Document Foundation | best-fidelity Office conversion (built-in preview/ODP/DOCX→PDF fallback work without it) |
| [MiKTeX](https://miktex.org) / [TeX Live](https://tug.org/texlive/) | LPPL/GPL per component | Christian Schenk; TeX Live team | LaTeX PDF export |
| [ImageMagick](https://imagemagick.org) | Apache-2.0-style | ImageMagick Studio LLC | extra image format conversion |
| [PlantUML](https://plantuml.com) + Java runtime | GPL-3.0 / GPL-2.0-CPE | Arnaud Roques; OpenJDK contributors | local diagram rendering |
| [Calibre](https://calibre-ebook.com) | GPL-3.0 | Kovid Goyal and contributors | MOBI export |
| MarkItDown `[all]` extras | MIT + component licences | Microsoft and model authors | audio transcription / OCR |

### Development & build toolchain (not shipped with the app)

| Tool | Version | License | Author / maintainer |
| --- | --- | --- | --- |
| [electron-builder](https://www.electron.build) | 26.18.0 | MIT | Vladimir Krivosheev and contributors |
| [esbuild](https://esbuild.github.io) | 0.28.2 | MIT | Evan Wallace and contributors |
| [ESLint](https://eslint.org) | 10.17.0 | MIT | Nicholas C. Zakas and ESLint contributors |
| [eslint-config-prettier](https://github.com/prettier/eslint-config-prettier) | 10.3.0 | MIT | Simon Lydell |
| [eslint-plugin-prettier](https://github.com/prettier/eslint-plugin-prettier) | 5.5.7 | MIT | Teddy Katz |
| [Prettier](https://prettier.io) | 3.10.3 | MIT | James Long and Prettier contributors |
| [Jest](https://jestjs.io) + jest-environment-jsdom | 30.5.2 | MIT | Meta Platforms and Jest contributors |
| [axe-core](https://github.com/dequelabs/axe-core) | 4.14.1 | MPL-2.0 | Deque Systems |
| [cross-env](https://github.com/kentcdodds/cross-env) | 10.1.0 | MIT | Kent C. Dodds |

### GPL source availability

GPL-licensed tools run as **separate processes** (never linked into the app). Complete corresponding sources for every GPL binary are offered in [SOURCES.md](SOURCES.md) and available on written request.

### Thank you to the authors and maintainers

ConcreteInfo PageWeaver exists because of the open-source community. Our sincere thanks to **Marijn Haverbeke** and the CodeMirror contributors; **Christopher Jeffrey** and the marked maintainers; **Khan Academy** and the KaTeX team; **Josh Goebel** and highlight.js contributors; **Mario Heiderich** and Cure53 for DOMPurify; **Knut Sveidqvist** and the Mermaid team; **Mozilla** and the PDF.js contributors; **Andrew Dillon** and the pdf-lib / cantoo fork maintainers; **Lovell Fuller** and the sharp contributors, and **John Cupitt** and the libvips team; **Steve King** and simple-git contributors; **Stuart Knightley** and JSZip, and **Edgar Hipp** and PizZip; **Patrick Gillespie** and figlet; **Michael Williamson** and mammoth; **Gilad S.**, **Georgi Gerganov** and the node-llama-cpp / llama.cpp communities; the maxGraph and Lucide teams; the Electron, OpenJS, Chromium and Node.js communities; **Rasmus Andersson** (Inter), **JetBrains** (JetBrains Mono) and **Nikita Prokopov** (Fira Code); **John MacFarlane** and the Pandoc contributors; the FFmpeg team; **Microsoft** and the MarkItDown contributors; **Deque Systems** for axe-core; and the maintainers and contributors of every transitive dependency that ships inside the application. Thank you for your craft, your patience and your generous licensing.

## Open Source

ConcreteInfo PageWeaver's application code is MIT-licensed. Third-party components keep their own licences; the GPL-licensed tools (Pandoc, FFmpeg) run as separate processes and their complete corresponding sources are offered in [SOURCES.md](SOURCES.md). A complete component-by-component inventory with versions, licences and authors is in [Bundled Dependencies, Legal Notices & Credits](#bundled-dependencies-legal-notices--credits) above; detailed notices ship in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md), [SOURCES.md](SOURCES.md) and `third-party-licenses/`, and inside the app under **Help → Third-Party Notices & Licenses**.

## License

MIT License — see LICENSE file for details.

## Author

Amit Haridas (amit.wh@gmail.com)

## ConcreteInfo

- **Website** — [concreteinfo.in](https://concreteinfo.in)
- **Software showcase** — [concreteinfo.online](https://concreteinfo.online)
- **More open-source projects** — [github.com/amitwh](https://github.com/amitwh)

Other open-source projects by ConcreteInfo:

- [ConcreteInfo CurveStudio](https://github.com/amitwh/ConcreteInfo_CurveStudio) — curve fitting & statistics for research
- [GitHub Desktop Linux](https://github.com/amitwh/GitHubDesktopLinux) — Linux build of GitHub Desktop
- [PC Power Calculator](https://github.com/amitwh/pc-power-calculator) — PC power consumption & electricity cost calculator
- [Snakes & Ladders](https://github.com/amitwh/snakes-ladders) — 2D Snakes & Ladders game (Vite + React + Electron)

## Version

v5.1.6

<p align="center">
  <img src="assets/markdown-converter-assets/logo-horizontal.svg" alt="Markdown Converter" width="420">
</p>

# MarkdownConverter

A powerful cross-platform Markdown editor and document converter powered by Pandoc, built with Electron 45 and Node 24. 100% open-source with no proprietary dependencies.

**Current release: v4.19.2** — AI setup fixes: switching providers in AI Assistant settings now clears stale LM Studio base URL/model/key, the chat badge and Send state refresh live after Save, provider/model validation surfaces inline errors, and Cmd+K inline AI works again in the packaged main window (bridge namespaces, streaming payloads, remote `ai-assist-stream:*` errors and CAMS2 first-use confirmation). Also includes provider compatibility fixes (keyless OpenAI-compatible endpoints, `/v1` base URL normalisation, JSON fallback when streaming is ignored, missing-model validation), settings-store fixes so boolean/zero values persist (monospace ligatures, clean-metadata-on-export), CAMS2 confirmation dialogs replacing native `confirm()`, Quick Switcher recent/workspace listings, plus the full 4.19.0 feature set: rich-text formatting and toolbar, image embedding, interactive preview task checkboxes, ConcreteInfo brand templates for HTML/PDF/DOCX/PPTX/XLSX/Markdown exports with embedded monospace fonts, Word template theming, the AI Slop Checker, unified CAMS2 modals, and security hardening with zero `npm audit` findings.

![MarkdownConverter editor with rich-text toolbar and live preview, CAMS2 light appearance](docs/screenshots/editor-light.png)

![AI Slop Checker dialog showing score, severity counts and findings with line references](docs/screenshots/ai-slop.png)

| Surface                                                                                                 | Surface                                                                     |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| ![Text colour picker and rich-text formatting toolbar](docs/screenshots/rich-text.png)                  | ![Table Editor dialog](docs/screenshots/table-editor.png)                   |
| **Rich text formatting** — text colours, highlight, sub/sup, underline, kbd and callouts                | **Table Editor** — rows/columns, alignment, live GFM preview and insert     |
| ![Insert Image dialog](docs/screenshots/insert-image.png)                                               | ![Find & Replace dialog](docs/screenshots/find-replace.png)                 |
| **Insert Image** — resize, compress and convert to WebP with width and caption syntax                   | **Find & Replace** — plain-text search with a live match counter            |
| ![Visual flowchart editor](docs/screenshots/flowchart.png)                                              | ![PDF editor](docs/screenshots/pdf-editor.png)                              |
| **Visio-style flowchart editor** — maxGraph canvas, connector tool, SVG/PNG/VSDX export and VSDX import | **PDF toolkit** — merge, split, rotate, delete, reorder, watermark, encrypt |
| ![About window](docs/screenshots/about.png)                                                             | ![Dependencies & Requirements dialog](docs/screenshots/dependencies.png)    |
| **About** — version, runtime/build metadata, links and ConcreteInfo projects                            | **Dependencies & Requirements** — required, optional and bundled tools      |

## Features

### Markdown Editor

- **Multi-tab editing** - Work on multiple files simultaneously
- **Live preview** - Real-time markdown rendering with syntax highlighting
- **Dynamic splitter** - Drag to resize editor and preview panes
- **37 themes** - Light, dark, and high-contrast themes including Atom One Light, Dracula, Nord, Sepia, and more
- **Find & Replace** - Plain-text search with next/previous navigation, replace-one and replace-all (applied as a single undoable edit)
- **Line numbers** - Toggle line numbers in the editor
- **Auto-save** - Automatic saving every 30 seconds
- **Math support** - KaTeX integration for mathematical expressions

#### Rich text syntax

Inline formatting is rendered in the preview and styled live in the editor:

- `==highlight==` - soft yellow highlight
- `[text]{.red}` - coloured text using a palette name: `red`, `orange`, `yellow`, `green`, `blue`, `purple`, or `gray` (case-insensitive)
- `[text]{color=#e5461f}` - custom text colour using a `#rgb` or `#rrggbb` hex value
- `~subscript~` and `^superscript^` - subscript and superscript (single tildes; `~~text~~` remains strikethrough)
- `++underline++` - underlined text
- `<kbd>Ctrl</kbd>` - keyboard key styling

Block syntax:

- `- [ ] task` / `- [x] done` - GFM task list items. Preview checkboxes are interactive: clicking one toggles the matching source marker (`[ ]` ↔ `[x]`) and re-renders the preview.
- `:::note` … `:::` - callout blocks in five types: `note`, `tip`, `warning`, `danger`, and `info`.

The toolbar adds **Highlight**, **Underline**, **Subscript**, **Superscript**, **Inline keyboard**, **Text colour** (palette plus custom hex picker), **Emoji** picker, **Callout** picker (Note, Tip, Warning, Danger, Info), and **Task list** buttons, plus **Table Editor** in the insert group.

#### Table Editor

- **Table Editor** (toolbar) - build a markdown table interactively: set rows (1–30) and columns (1–12), edit cells in an accessible grid, toggle the header row, choose left/center/right alignment, preview the GFM markdown live, and insert the table at the cursor.

#### Images

- **Insert Image** (toolbar) - pick a local image file or paste an image URL, add alt text and an optional caption, and choose max width (16–4000 px, default 1200), quality (1–100), and output format (`auto`, WebP, PNG, JPEG). Files show a preview thumbnail and are resized down (never upscaled) and compressed with `sharp` into an `assets/` folder next to the document; URLs are inserted directly.
- **Paste or drop** - pasted or dropped images are saved into `assets/` and embedded with the file name (without extension) as alt text.
- **Animated images** - animated GIF and WebP files keep their original bytes when the format is `auto`; converting them to another format is rejected with a clear message.
- **Sizing and captions** - `![alt](path){width=400}` sets the rendered width, `![alt](path){caption="Figure 1"}` wraps the image in a captioned figure, and both can be combined: `{width=400 caption="Figure 1"}`.
- **Preview** - all preview images load lazily (`loading="lazy"`, `decoding="async"`); clicking an image opens a fullscreen zoom lightbox (close with click, Esc, or the close button).

### PDF Viewer & Editor

- **Built-in PDF viewer** - Open and view PDF files directly in the app
- **Page navigation** - Navigate pages with keyboard or buttons
- **Zoom controls** - Zoom in/out, fit to width, fit to page
- **Rotation** - Rotate pages left or right
- **PDF Editor tools**:
  - Merge multiple PDFs
  - Split PDFs by page range
  - Compress PDFs
  - Rotate pages
  - Delete pages
  - Reorder pages
  - Add watermarks
  - Password protection
  - Remove passwords
  - Set permissions

### Export Options

- **PDF** - Export to PDF with customizable page sizes and orientation (falls back to the built-in renderer when no TeX engine is installed)
- **DOCX** - Standard and Enhanced (template-based) Word export
- **ODT** - OpenDocument text
- **ODP** - OpenDocument presentation (Pandoc → PPTX → LibreOffice; requires LibreOffice)
- **HTML / Reveal.js** - Web page or slide deck
- **Markdown (.md)** - Branded copy via File → Export → Markdown (.md), with the `ci-md` front-block and code-fence language tagging
- **PowerPoint (PPTX) / Beamer** - Presentation exports
- **EPUB / MOBI** - E-book formats (MOBI needs Calibre; otherwise the EPUB copy is kept)
- **LaTeX / RTF / Man** - Typesetting and plain-text formats
- **Markup** - AsciiDoc, reStructuredText, MediaWiki, Org-mode, Textile, Confluence/Jira
- **Data** - JSON (Pandoc AST), YAML and TOML documents (`title` + Markdown source), JATS XML, Jupyter notebook (.ipynb)
- **CSV / XLSX** - Markdown tables to spreadsheet files (one sheet per table)
- **Export themes** - ConcreteInfo (Brand) default plus five visual styles (Modern, Classic, Sepia, Minimal, Elegant) for PDF and Word exports — recolored headings, links, and fonts
- **Branded templates** - Plain (non-Word-template) exports follow ConcreteInfo brand templates: HTML (`ci-html`: embedded Inter, brand tables/code/print/dark CSS, footer and OG meta), PDF (`ci-pdf`: brand typography, colours, rule and footer; Electron fallback uses branded HTML plus a page footer), plain DOCX (`ci-docx`: Inter typography, brand headings, table header/zebra, branded header/footer with PAGE/NUMPAGES, code shading), PPTX (`ci-pptx`: 16:9, brand theme fonts and colours, title/content chrome, footer), XLSX (`ci-xlsx`: README sheet, brand styles, freeze/filter/column widths, Indian number/currency formats, print setup), and Markdown export/conversion (`ci-md`: front-block and fence language tagging). Monospace code and ASCII always render in the active Fira Code / JetBrains Mono or a system monospace fallback, embedded in HTML/PDF/DOCX/EPUB.

### Advanced Features

- **Custom headers & footers** - Add headers/footers to exports with dynamic fields
- **Page size configuration** - A3, A4, A5, B4, B5, Letter, Legal, Tabloid, or custom sizes
- **Visio-style flow chart editor** - maxGraph canvas with direct drag/resize, a Connector tool (click a source shape, then a target; `C` toggles it) plus hover drag handles, snap-to-grid and alignment guides, a property inspector, undo/redo, multi-select, alignment/distribution, SVG/PNG/JPG/VSDX export, and Visio `.vsdx` import with a page chooser for multi-page files (shapes, connectors and colours). Insert Mermaid at cursor; Ctrl+Alt+F opens the standalone generator.
- **Quick switcher** - Ctrl+P fuzzy search across open tabs and recent files, with workspace search when a folder context is available.
- **Daily notes** - Ctrl+Alt+D opens today's note from a configurable daily-notes folder/template.
- **Batch conversion** - Convert entire folders of markdown files through the persistent Batch Jobs dialog (Tools → Batch Jobs…): background queue with progress, per-file status, cancel, retry failed, remove/clear, and completion summary; jobs persist across restarts.
- **ASCII Art Studio** (Ctrl+Shift+A) — live preview with 17 built-in and ~349 FIGlet fonts, a searchable font gallery that previews your text in every face, wrap width / letter spacing / alignment / smushing controls, box frames in six border styles (single, double, rounded, heavy, shadow, ASCII) with padding, alignment and minimum width, 19 ready-made diagram templates grouped by category (arrows/shapes/frames/tables) with filter chips, persistent copy/insert history, and custom `.flf`/`.tlf` FIGlet font import. Copy, save, or insert into the editor as a fenced code block.
- **Word templates** - Use custom Word templates for enhanced exports; DOCX Enhanced / PDF Enhanced exports inherit the selected template's colour scheme (theme accents, table borders/header contrast, code shading, arrow accent) while code blocks, inline code and ASCII art always use the active bundled monospace font (JetBrains Mono / Fira Code), embedded into the DOCX with a merge-safe font table that preserves the template's own fonts
- **Import documents** - Import from 30+ formats (DOCX, PDF, HTML, etc.)
- **MarkItDown import** - Any file → Markdown via [Microsoft MarkItDown](https://github.com/microsoft/markitdown). Bundled in release builds when its PyInstaller bundle is present (MIT + embedded PSF Python runtime); otherwise the app falls back to a system `markitdown`. Core formats: PDF, DOCX, PPTX, XLSX, Outlook `.msg`, EPUB, HTML, images, ZIP, CSV, JSON, XML. For **audio transcription** and **OCR**, install `markitdown[all]` system-side (multi-GB ML models; not bundled).
- **Excel export** - Markdown tables to native .xlsx workbooks (one sheet per table)
- **AI Assistant** - Multi-provider AI help (OpenAI/Anthropic/Ollama/LM Studio, **built-in Local GGUF via node-llama-cpp with automatic GPU acceleration** on Vulkan/Metal/CPU plus optional CUDA builds, and any OpenAI/Anthropic-compatible endpoint): persistent multi-conversation chat with document/workspace context, regenerate/copy/edit actions with streaming responses and Stop cancel, inline Cmd+K rewrite/shorten/expand, summarize/improve/translate commands, grammar proofreading, model discovery/connection tests, per-provider profiles, prompt library, and local server scan (llama.cpp/Ollama/LM Studio/Jan/KoboldCpp/vLLM). Local DocQA supports TF-IDF, hashing local embeddings, and hybrid ranking.
- **Local models & GPU** - Tools → Local GGUF Models… selects a `.gguf` file, GPU backend/layers, context size and tokens; the bundled `node-llama-cpp` runtime auto-selects Metal (macOS), Vulkan (Windows/Linux) or CPU, so NVIDIA/AMD/Intel GPUs accelerate locally without any external server. `llama.cpp` exposes prebuilt CUDA/Vulkan/Metal builds; OpenCL is not a first-class llama.cpp backend.
- **PDF viewer & editor** - Tabbed PDF viewer with selectable text layer, in-document search, fit width/page, rotation, zoom, annotations/signature/redaction modal (sticky notes, highlights, underlines, visible signature images, opaque cover redaction with true rasterized removal when poppler + sharp are available), merge/split/compress/reorder/delete, watermark, cover area, page numbers, crop, password/permissions, extract text/images, fill forms, OCR/PDF→Markdown.
- **Office without LibreOffice** - Preview DOCX/PPTX/XLSX/ODT/ODP/ODS locally with structured preview and Markdown/HTML export (mammoth for DOCX), native ODP 1.3 export via JSZip, and DOCX→PDF fallback using the built-in Office renderer + Chromium printToPDF; LibreOffice remains optional for best-fidelity conversion.
- **Publish** - File → Publish… exports a self-contained HTML bundle (local images inlined, CSS embedded, no CDN) or publishes Markdown/HTML to a GitHub Gist using an ephemeral token or `GITHUB_TOKEN`.
- **Templates, snippets, history & diagnostics** - Template Manager with Templates and Snippets tabs (built-ins + custom templates/snippets, search/category, create/edit/duplicate/delete, JSON import/export for both templates and snippets), opt-in local Diagnostics with redacted error reports (no automatic upload), Trash, rename-refactor, version-history pruning/export, configurable keyboard shortcuts (Preferences → Keyboard Shortcuts… or Ctrl+,), and English/Hindi UI including an in-place DOM translator for static, dialog and dynamic UI strings (1,683 exact phrases + 402 parameterised patterns).
- **Inline comments** - Anchor-based document comments in `.comments/` sidecars with F8 navigation
- **Wiki-links & Backlinks** - `[[Note]]` links with click-to-create and a "what links here?" panel (local knowledge base)
- **Crash recovery** - Session restore of open tabs and unsaved buffers after a crash
- **Version history** - Automatic pre-save snapshots with restore/diff/delete from the History panel
- **Git panel** - Working-tree status, staged/unstaged hunk staging & discard, merge-conflict banner with "Use mine / Use theirs" resolution, ASCII history graph, commit, branch switching, push and pull without leaving the editor (Ctrl+Shift+G, backed by `simple-git`)
- **Writing Studio** - Zen mode (F11), a live document outline, and writing analytics reachable from the Command Palette
- **Vim mode & snippet expansion** - Vim keybindings toggle; Tab expands saved snippets
- **Quick Note** - Global scratchpad (Ctrl+Alt+Q) that appends to `notes/quick-notes.md`
- **Real PDF encryption** - Password protection, removal, and permissions actually work
- **AI metadata stripping** - Tools → Strip AI Metadata… removes C2PA/JUMBF, EXIF/XMP, PDF Info, DOCX/EPUB docProps, media tags, and AI frontmatter/comments from `.md`/HTML — losslessly, with content verification. “Clean AI Metadata on Export” is on by default.
- **AI Slop Checker** — Tools → AI Slop Checker… (also command palette) runs the ConcreteInfo `ci-ai-slop-remover` rules on the active Markdown document offline: vocabulary and phrase blocklist, em-dash density, paragraph-length rhythm, rule-of-three triads, bullet/bold inflation, sycophantic openers/closers, hedging stacks, and [VERIFY]-style precision flags, with line/column jumps. **Rewrite with AI** sends the document to your configured AI Assistant provider with the skill's practitioner-voice rewrite prompt and previews the result before replacing or inserting.
- **Visible-mark tools** - Remove separate PDF watermark annotations, cover a PDF region, or crop/cover an image region. Burned-in marks require content editing; pixel-perfect automatic removal is not possible.
- **AI paraphrase** - Rewrites selected text as a watermark _mitigation_; statistical AI text watermarks cannot be guaranteed removed and meaning may change.
- **Auto-update** - Checks GitHub releases via `electron-updater` (Help → Check for Updates)
- **Offline math & diagrams** - KaTeX is bundled; PlantUML renders locally when the CLI is installed, otherwise through the PlantUML server

## Installation

### Prerequisites

- [Node.js](https://nodejs.org/) **v24 or later** (see `engines` in `package.json`) — development and builds only
- [Pandoc](https://pandoc.org/installing.html) **3.9.0.2** — bundled in release builds; in a source checkout run `npm run download-tools` (the app also falls back to a system Pandoc on `PATH`)
- [MarkItDown](https://github.com/microsoft/markitdown) — bundled in release builds when `npm run bundle:markitdown` succeeds; otherwise the app uses a system `markitdown`. Core formats: PDF / DOCX / PPTX / XLSX / Outlook / EPUB / HTML / images / ZIP / CSV / JSON / XML
- Optional for advanced import only: `pip install "markitdown[all]"` adds **audio transcription** (Whisper) and **OCR** (EasyOCR/Tesseract) — multi-GB model downloads, not bundled

### Install Dependencies

```bash
npm install
npm run download-tools   # fetches Pandoc 3.9.0.2 for the host platform
```

### Run the Application

```bash
npm start
```

### Build for Distribution

```bash
npm run download-tools        # once per platform
npm run bundle:markitdown     # optional, bundles MarkItDown for this host
npm run build:win             # or build:mac / build:linux
```

Build output goes to `dist/`. Linux produces deb + AppImage + snap; Windows produces NSIS + portable + zip; macOS produces a dmg.

## Development

```bash
npm test                   # Jest — 187 suites, 3,960 tests
npm run test:e2e           # Electron smoke under Xvfb (31 checks incl. axe-core, keyboard and AX-tree a11y)
npm run test:watch | test:coverage
npm run lint               # ESLint (flat config)
npm run format             # Prettier
npm run build:renderer     # bundle src/renderer.js → src/renderer/app.bundle.js
npm run build:flowchart-editor  # bundle the maxGraph flowchart editor
npm run build:icons        # bundle the selected Lucide icons
npm run dist               # electron-builder for the current platform
npm run build:deb:local    # bump + stamp buildInfo + build a local deb only
```

`build:deb:local` runs tests/lint, bumps the patch version, stamps `buildInfo`
(date + commit) for the About dialog, and builds `dist/*.deb` without creating a
Git tag or GitHub release. Add `-- --bump minor` for a minor release. The older
`release:local` command remains available when GitHub Releases are re-enabled
(`-- --publish` pushes the tag for CI).

| Path                                            | Contents                                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `src/main.js`, `src/main/`                      | Electron main process, IPC, export/conversion pipeline                                     |
| `src/preload.js`                                | contextBridge IPC bridge for the sandboxed main window and auxiliary windows               |
| `src/renderer.js`, `src/renderer/`              | Renderer entry (bundled into `app.bundle.js`), tabs, preview, dialogs, feature controllers |
| `src/sidebar/`, `src/editor/`, `src/flowchart/` | Panels, CodeMirror setup, flowchart model/geometry/export                                  |
| `src/plugins/`                                  | Plugin loader/registry plus built-in plugins                                               |
| `tests/`                                        | Jest suites (`tests/main/` uses the Node environment)                                      |
| `scripts/`                                      | Tool download, MarkItDown bundling, flowchart bundling, icons                              |
| `docs/plans/`                                   | Written plans for work that is designed but not built (see [Roadmap](#roadmap))            |

Architecture, security model, packaging details, and known issues live in
[`CLAUDE.md`](CLAUDE.md); build tooling is documented in
[`scripts/README.md`](scripts/README.md).

## Roadmap

Planned work lives in [`docs/plans/`](docs/plans/) so it can be reviewed before anything
is built. Nothing listed there has started.

- **Web version** — [`docs/plans/2026-11-21-web-version.md`](docs/plans/2026-11-21-web-version.md).
  A browser-only build (editor, preview, themes, pdf-lib PDF toolkit, maxGraph flowchart,
  figlet ASCII — all already browser-native) as a new `web` branch cut from `master`, with an
  optional conversion API for Pandoc parity as a second phase. The plan records why this is a
  second product rather than a build flag: the app's value lives in the main process spawning
  external binaries, and a browser cannot do that.

## Keyboard Shortcuts

| Action                            | Shortcut                                                 |
| --------------------------------- | -------------------------------------------------------- |
| New File                          | Ctrl+N                                                   |
| Open File                         | Ctrl+O                                                   |
| Open PDF                          | Ctrl+Shift+O                                             |
| Save                              | Ctrl+S                                                   |
| Save As                           | Ctrl+Shift+S                                             |
| Export                            | Ctrl+E                                                   |
| Quick Switcher                    | Ctrl+P                                                   |
| Print                             | File → Print (no default shortcut)                       |
| Print Preview                     | File → Print → Print Preview                             |
| Find                              | Ctrl+F                                                   |
| Undo                              | Ctrl+Z                                                   |
| Redo                              | Ctrl+Shift+Z                                             |
| New Tab                           | Ctrl+T                                                   |
| Close Tab                         | Ctrl+W                                                   |
| Toggle Preview                    | Ctrl+Shift+V                                             |
| Zoom In                           | Ctrl+Shift++                                             |
| Zoom Out                          | Ctrl+Shift+-                                             |
| Command Palette                   | Ctrl+Shift+P                                             |
| Preferences                       | Ctrl+,                                                   |
| Keyboard Shortcuts (remappable)   | Edit → Keyboard Shortcuts…                               |
| Zen Mode                          | F11                                                      |
| Writing Analytics                 | Command Palette only (Ctrl+Shift+A belongs to ASCII Art) |
| Quick Note                        | Ctrl+Alt+Q                                               |
| Universal Converter               | Ctrl+Shift+C                                             |
| Table Generator                   | Ctrl+Shift+T                                             |
| ASCII Art Generator               | Ctrl+Shift+A                                             |
| Daily Notes                       | Ctrl+Alt+D                                               |
| Flowchart Generator               | Ctrl+Alt+F                                               |
| Next Comment                      | F8                                                       |
| Add Comment at Cursor             | Ctrl+Alt+M                                               |
| Flowchart window: Undo            | Ctrl+Z                                                   |
| Flowchart window: Redo            | Ctrl+Shift+Z                                             |
| Flowchart window: Delete selected | Delete                                                   |

## Appearance

The application shell — header, toolbar, tabs, sidebar, dialogs and status bar — follows the
CAMS2 design system: brand `#e5461f`, the warm ConcreteInfo gray scale, **Inter** UI type,
8–16 px radii and **Lucide** icons.

- **View → Appearance → Light / Dark / Follow System** switches the shell independently of the
  document theme. The choice persists in `settings.json` (`appTheme`).
- Dialogs keep a light, form-friendly surface in both appearances, while accents, shadows and the
  backdrop follow the active theme. Primary buttons use the CAMS2 brand accent.
- **View → Editor Theme** keeps the 37 CodeMirror/preview themes independent. When the shell is
  switched to dark and the editor is on a light theme, the editor temporarily moves to One Dark;
  switching the shell back restores the previous editor theme.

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

The currently-selected theme persists across restarts in `<userData>/settings.json` (key `theme`, default `atomonelight`). Adding a new theme is one `register()` call in the bootstrap plus one CSS file under `src/styles/themes/`.

## PDF Viewer

Open PDF files directly in MarkdownConverter:

- **File > Open PDF** or **Ctrl+Shift+O**
- Navigate pages with arrow buttons or page input
- Zoom controls: +/- buttons, Fit Width, Fit Page
- Rotate pages left or right
- Close PDF to return to editor

## Bundled Dependencies, Legal Notices & Credits

MarkdownConverter ships as a self-contained package. Everything needed for the
core workflows is **bundled**; a few large optional tools are detected from
the system when present.

### Bundled with the app

| Component                                                                                                                                                                  | License                            | Role                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------- |
| [Pandoc](https://pandoc.org) 3.9.0.2                                                                                                                                       | GPL-2.0+ (separate process)        | 25+ export/import formats                                               |
| [FFmpeg](https://ffmpeg.org) (via ffmpeg-static)                                                                                                                           | GPL-3.0+ build (separate process)  | audio/video tools                                                       |
| [MarkItDown](https://github.com/microsoft/markitdown) (MIT) + embedded Python runtime (PSF)                                                                                | MIT / PSF                          | any-file → Markdown import (PDF/DOCX/PPTX/XLSX/Outlook/EPUB/images/ZIP) |
| [sharp](https://sharp.pixelplumbing.com) + libvips                                                                                                                         | Apache-2.0 / LGPL-2.1+ (dynamic)   | image tools                                                             |
| [KaTeX](https://katex.org), [marked](https://marked.js.org), [highlight.js], [DOMPurify], [mermaid], [CodeMirror 6], pdf-lib (@cantoo fork), pdfjs-dist, JSZip, simple-git | MIT / Apache-2.0 / BSD-3 / MPL-2.0 | editor, preview, PDF, Git                                               |
| JetBrains Mono & Fira Code fonts                                                                                                                                           | SIL OFL 1.1                        | editor typography                                                       |

GPL-licensed tools run as **separate processes** (never linked into the app)
and their complete corresponding sources are offered in
[SOURCES.md](SOURCES.md). Full details: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md),
also available inside the app under **Help → Third-Party Notices & Licenses**.

### Not bundled (used when installed)

LibreOffice (Office conversion), MiKTeX/TeX Live (LaTeX PDF), ImageMagick
(extra image formats), PlantUML + Java (local diagrams), Calibre (MOBI),
MarkItDown `[all]` extras (audio transcription / OCR).

### Credits

Built on open source: [Electron], [CodeMirror], [marked], [KaTeX],
[highlight.js], [DOMPurify](https://github.com/cure53/DOMPurify),
[mermaid](https://mermaid.js.org), [pdf-lib], [pdf.js](https://mozilla.github.io/pdf.js/),
[sharp]/libvips, [Pandoc], [FFmpeg], [MarkItDown] by Microsoft,
[simple-git], [JSZip], [JetBrains Mono], [Fira Code]. Thank you to all their
authors and maintainers.

[Electron]: https://www.electronjs.org
[CodeMirror]: https://codemirror.net
[marked]: https://marked.js.org
[KaTeX]: https://katex.org
[highlight.js]: https://highlightjs.org
[pdf-lib]: https://pdf-lib.js.org
[sharp]: https://sharp.pixelplumbing.com
[Pandoc]: https://pandoc.org
[FFmpeg]: https://ffmpeg.org
[MarkItDown]: https://github.com/microsoft/markitdown
[simple-git]: https://github.com/steveukx/git-js
[JSZip]: https://stuk.github.io/jszip/
[JetBrains Mono]: https://www.jetbrains.com/lp/mono/
[Fira Code]: https://github.com/tonsky/FiraCode

## Open Source

MarkdownConverter's application code is MIT-licensed. Third-party components keep
their own licenses; the GPL-licensed tools (Pandoc, FFmpeg) run as separate
processes and their sources are offered in [SOURCES.md](SOURCES.md). Main
components:

- **Electron** - MIT License
- **pdf-lib** (`@cantoo` fork) - MIT License
- **pdfjs-dist** - Apache 2.0 License
- **marked** - MIT License
- **highlight.js** - BSD 3-Clause License
- **DOMPurify** - Apache 2.0/MIT License
- **docx** - MIT License
- **JSZip** - MIT or GPLv3 License

## License

MIT License - see LICENSE file for details.

## Author

Amit Haridas (amit.wh@gmail.com)

## ConcreteInfo

- **Website** — [concreteinfo.in](https://concreteinfo.in)
- **Software showcase** — [concreteinfo.online](https://concreteinfo.online)
- **More open-source projects** — [github.com/amitwh](https://github.com/amitwh)

Other open-source projects by ConcreteInfo:

- [ConcreteInfo CurveStudio](https://github.com/amitwh/ConcreteInfo_CurveStudio) — curve fitting & statistics for research
- [PDF Editor](https://github.com/amitwh/pdfeditor) — open-source PDF editor
- [LinOffice](https://github.com/amitwh/linoffice) — Microsoft Office launcher for Linux
- [GitHub Desktop Linux](https://github.com/amitwh/GitHubDesktopLinux) — Linux build of GitHub Desktop
- [PC Power Calculator](https://github.com/amitwh/pc-power-calculator) — PC power consumption & electricity cost calculator
- [Snakes & Ladders](https://github.com/amitwh/snakes-ladders) — 2D Snakes & Ladders game (Vite + React + Electron)

## Version

v4.19.2

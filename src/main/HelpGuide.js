/**
 * In-app User Guide window markup.
 *
 * The Help → User Guide & Features window is a standalone data-URL
 * BrowserWindow, so it never loads the app stylesheet. Like AboutDialog and
 * DependenciesDialog it builds its own light CAMS2 surface (warm grays, brand
 * accent, Inter) so it reads cleanly in both app appearances. The content is
 * static and script-free; external links are opened in the system browser by
 * `hardenWindowNavigation` in main.js.
 *
 * Kept as a pure string builder (no Electron imports) so tests can assert the
 * rendered guide without launching the app.
 */

const FONT_STACK = "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif";
const MONO_STACK = "'JetBrains Mono', 'Fira Code', 'SF Mono', Consolas, monospace";

/** Help-centre images generated from docs/screenshots by scripts/build-help-images.js. */
const GUIDE_IMAGES = {
  editor: {
    file: 'editor-light.webp',
    alt: 'PageWeaver editor with live preview, rich-text toolbar and colour-coded Lucide sidebar icons',
    caption: 'Editor — live preview, rich-text toolbar and colour-coded sidebar icons.',
  },
  'ai-chat-light': {
    file: 'ai-chat-light.webp',
    alt: 'AI Chat in light appearance with folder chip, image attachment, streaming conversation and composer',
    caption:
      'AI Chat (light) — folder context, image attachments, streaming replies and quick controls.',
  },
  'ai-chat-dark': {
    file: 'ai-chat-dark.webp',
    alt: 'AI Chat in dark app appearance',
    caption:
      'AI Chat (dark) — the shell follows Light / Dark / Follow System independently of the editor theme.',
  },
  preferences: {
    file: 'preferences.webp',
    alt: 'Preferences dialog with appearance, editor, privacy and tools sections',
    caption: 'Preferences — appearance, editor behaviour, privacy, shortcuts and AI settings.',
  },
  'batch-jobs': {
    file: 'batch-jobs.webp',
    alt: 'Batch Jobs dialog with recipe, format, folders and Create & Start controls',
    caption: 'Batch Jobs — persistent background conversion queue with progress and retry.',
  },
  'template-manager': {
    file: 'template-manager.webp',
    alt: 'Template Manager dialog open on the Snippets tab with JSON import and export buttons',
    caption: 'Template Manager — Templates and Snippets tabs with JSON import/export.',
  },
  flowchart: {
    file: 'flowchart.webp',
    alt: 'Visio-style flowchart editor built with maxGraph',
    caption:
      'Flowchart editor — maxGraph canvas, connector tool and SVG/PNG/JPG/VSDX export/import.',
  },
  'pdf-editor': {
    file: 'pdf-editor.webp',
    alt: 'PDF editor toolkit dialog with merge, split, rotate, watermark and security operations',
    caption:
      'PDF toolkit — merge, split, compress, rotate, watermark, annotate, redact and encrypt.',
  },
};

const GUIDE_SECTIONS = [
  {
    id: 'getting-started',
    title: 'Getting started',
    images: ['editor'],
    related: [
      { href: '#writing', label: 'Writing, rich text & knowledge' },
      { href: '#ai', label: 'AI Assistant & local models' },
      { href: '#export', label: 'Export, conversion & publishing' },
    ],
    intro:
      'ConcreteInfo PageWeaver (Write. Shape. Transform. — A ConcreteInfo product) is a local-first Markdown studio, document converter and PDF toolkit. Everything below is reachable from the menus, the toolbar, the Command Palette (Ctrl+Shift+P) or the Quick Switcher (Ctrl+P).',
    items: [
      {
        label: 'Multi-tab editor',
        text: 'Open several files at once, drag tabs to reorder, pin important tabs, and split the editor and live preview with the draggable divider.',
      },
      {
        label: 'Command Palette & Quick Switcher',
        text: 'Ctrl+Shift+P runs any registered command by name. Ctrl+P fuzzy-searches open tabs, recent files and (when a folder is open) workspace Markdown files.',
      },
      {
        label: 'Appearance',
        text: 'View → Appearance switches the app shell between Light, Dark and Follow System independently of the editor theme. View → Editor Theme offers 37 light, dark and high-contrast themes.',
      },
      {
        label: 'Autosave & crash recovery',
        text: 'Documents autosave every 30 seconds. After an unexpected exit, the app offers to restore open tabs and unsaved buffers.',
      },
      {
        label: 'Preferences',
        text: 'Ctrl+, opens a sidebar-navigated Preferences modal: Appearance, Editor, Privacy & Export, Local RAG index and Backup & portable data panes, plus Tools & diagnostics launchers (AI Assistant Settings, Local GGUF Models, AI Prompt Library, Template Manager, Plugin Manager, Diagnostics & Error Reports, Keyboard Shortcuts) as sidebar options. Covers appearance, editor theme, monospace font and ligatures, interface language, Vim keybindings, scroll sync, spell check, writing goal, AI metadata cleaning on export and backup/restore/portable data.',
      },
      {
        label: 'Status bar',
        text: 'The status bar shows the working message and file path, plus word/char counts, reading time, readability grade, writing goal, Saved/Unsaved state, open-tab count, cursor line/column and selection count, encoding and language mode, an Offline-ready badge, ConcreteInfo website/LinkedIn/GitHub links, and © ConcreteInfo.',
      },
      {
        label: 'Per-tab accent colours',
        text: 'Each new tab gets its own faint background accent colour so multiple open tabs are visually distinguishable at a glance while staying readable in light and dark app appearances.',
      },
      {
        label: 'Resizable sidebar',
        text: 'Drag the sidebar panel’s right edge to widen or narrow it (handy for longer AI chats and code-heavy panels). With the handle focused, Left/Right adjust by 16 px and Home/End jump to the limits; double-click resets to 280 px. The width is remembered and clamped so the editor always keeps room.',
      },
    ],
  },
  {
    id: 'writing',
    title: 'Writing, rich text & knowledge',
    related: [
      { href: '#workflow', label: 'Workflow, templates & diagnostics' },
      { href: '#shortcuts', label: 'Keyboard shortcuts' },
    ],
    items: [
      {
        label: 'Rich text syntax',
        text: 'Preview and editor styling support ==highlight==, [text]{.red} colour text with palette names (red, orange, yellow, green, blue, purple, gray) or [text]{color=#e5461f} hex colours, ~subscript~, ^superscript^, ++underline++ and <kbd>Ctrl</kbd> key styling.',
      },
      {
        label: 'Tables, callouts & tasks',
        text: 'The toolbar Table Editor builds GFM tables visually (rows, columns, header toggle, alignment, live preview). Callouts use :::note, :::tip, :::warning, :::danger or :::info blocks. Task list checkboxes in the preview are clickable and update the source.',
      },
      {
        label: 'Images',
        text: 'Insert Image resizes down (never upscales), compresses and optionally converts to WebP with sharp, stores files in assets/ and supports {width=400} and {caption="Figure 1"} syntax. Pasted or dropped images are saved the same way; clicking a preview image opens a lightbox.',
      },
      {
        label: 'Smart paste',
        text: 'Pasting CSV or TSV text offers to turn it into a Markdown table; pasting a URL inserts a Markdown link with the page title.',
      },
      {
        label: 'Comments',
        text: 'Anchored inline comments live in .comments/ sidecars (not in the document). F8 jumps to the next open comment; Ctrl+Alt+M adds one at the cursor. Comments can also be appended to the document on demand.',
      },
      {
        label: 'Wiki-links, backlinks, tags & graph',
        text: '[[Note]], [[Note|alias]] and [[Note#heading]] links create notes on demand. The Backlinks, Tags and Link Graph panels map the local knowledge base; Document Insights and Search & Ask search it.',
      },
      {
        label: 'Daily notes & templates',
        text: 'Ctrl+Alt+D opens today’s YYYY-MM-DD.md note in your daily-notes folder. Daily Templates seed the note from saved Markdown templates.',
      },
      {
        label: 'Writing Studio',
        text: 'Zen mode (F11), live outline, writing analytics, word-count goals, manuscript sprint goals, snapshot checkpoints and a proofreading panel sit alongside the editor.',
      },
      {
        label: 'Version history & Trash',
        text: 'Pre-save snapshots live under the app data folder and can be restored, diffed, pruned or exported from the History panel. Deleted files go to the app Trash and can be restored or purged.',
      },
    ],
  },
  {
    id: 'ai',
    title: 'AI Assistant & local models',
    images: ['ai-chat-light', 'ai-chat-dark'],
    related: [
      { href: '#security', label: 'Security & privacy' },
      { href: '#workflow', label: 'Prompt library & diagnostics' },
    ],
    intro:
      'All AI traffic is proxied by the main process, so provider keys never enter the renderer and the strict Content-Security-Policy stays closed to AI endpoints.',
    subsections: [
      {
        heading: 'Providers & setup',
        items: [
          {
            label: 'Supported providers',
            text: 'OpenAI, Anthropic, Ollama, LM Studio, a built-in Local GGUF runtime (node-llama-cpp) and any OpenAI-compatible or Anthropic-compatible endpoint. Open AI Chat and choose Setup…, or Preferences → AI Assistant Settings…, to configure one.',
          },
          {
            label: 'Privacy & /compact',
            text: 'API keys are encrypted at rest via Electron safeStorage (DPAPI/Keychain/Secret Service) with plaintext migration; Preferences shows the storage status. Local-only mode blocks remote providers and remote PlantUML. Document context is confirmed before any remote send; the context inspector lists exactly which passages were sent locally or remotely. Type /compact (optionally /compact focus instructions) in chat to condense history into a stored summary used as context on later turns; works with Local GGUF and cloud providers.',
          },
          {
            label: 'Connection helpers',
            text: 'The setup modal can discover models from a server, test the connection, save per-provider profiles and scan local ports for llama.cpp, Ollama, LM Studio, Jan, KoboldCpp and vLLM. When the provider is Local GGUF (built-in), the Model field shows a Select model… button that opens a .gguf file picker and fills the path for you.',
          },
          {
            label: 'API keys',
            text: 'API keys are encrypted at rest with the OS credential store via Electron safeStorage and legacy plaintext keys are migrated automatically; Preferences → Privacy & Export shows the actual storage backend and enables Local-only mode. Prefer local models for sensitive documents and protect your OS account.',
          },
        ],
      },
      {
        heading: 'Local GGUF & GPU acceleration',
        items: [
          {
            label: 'Local GGUF Models…',
            text: 'Preferences → Tools & diagnostics → Local GGUF Models… (or AI Chat → Setup… → Local GGUF & local servers…) selects a .gguf file plus GPU backend, GPU layers, context size and token budget, and can switch the AI provider to the built-in Local GGUF engine in one step. The built-in engine is text-only; use a vision-capable provider or local server for image attachments. AI Assistant Settings also offers an Unload model button, context budget/blocks/top-K fields, Local GGUF context window/output limit fields (output tokens up to 131,072) and a live usage estimate. Provider/model settings and the Local GGUF model path sync across Preferences dialogs and the sidebar AI chat status.',
          },
          {
            label: 'Hardware acceleration',
            text: 'The bundled runtime automatically uses Metal on macOS, CUDA or Vulkan on Windows x64 (Windows packages include the CUDA prebuilt and fallback backend; an RTX-class NVIDIA GPU is probed and recommended for CUDA when usable, otherwise Vulkan/CPU remain available), Vulkan on Linux, or CPU when no GPU backend is available. NVIDIA/AMD/Intel GPUs accelerate locally with no external server; OpenCL is not a llama.cpp backend.',
          },
        ],
      },
      {
        heading: 'Chat panel features',
        items: [
          {
            label: 'Streaming & Stop',
            text: 'Replies stream token by token into a live bubble with a cursor; Stop cancels an in-flight request and keeps any partial text. A non-streaming fallback is used automatically if streaming is unavailable.',
          },
          {
            label: 'Conversations',
            text: 'Chats persist across restarts: switch with the conversation selector, start a new chat, search, rename, delete, clear or edit an earlier message. Copy, Regenerate and Edit actions sit on each message.',
          },
          {
            label: 'Document context',
            text: 'Enable “Use document context” to attach relevant workspace passages automatically, with source citations and a context-block status line. v5 uses a persistent incremental RAG index (structure-aware chunks, front matter tags, headings, fenced code, Office/PDF text) with hybrid lexical + local-hash ranking; the unsaved active document is included and blocks cite [path:line].',
          },
          {
            label: 'Quick prompts & composer',
            text: 'An empty configured chat shows quick prompt chips (summarize, improve writing, explain selection, brainstorm). “Use selection” inserts the editor selection; “Insert last reply” inserts the latest answer at the cursor. Press Enter (or Numpad Enter) to send a message; Shift+Enter inserts a newline.',
          },
          {
            label: 'Folder context',
            text: '“Add folder” attaches any folder to the current conversation (independent of the active file). Its Markdown, text, Office and PDF files enter the persistent folder index (`rag-index.json` under app data) alongside the active document when “Use document context” is on, with a removable folder chip. Only changed files are re-indexed between queries; the folder choice persists per conversation and document context switches on automatically when a folder is attached.',
          },
          {
            label: 'Image attachments (vision)',
            text: 'Use the Image button, paste from the clipboard or drop PNG/JPEG/WebP/GIF files onto the composer (up to 4 images, 5 MB each and 12 MB per message; large photos are downscaled/recompressed in the browser). Thumbnails appear in the composer and in the sent bubble; remove or re-attach via Edit. Image parts are sent only to the provider configured for the chat: OpenAI, Anthropic, LM Studio, Ollama and compatible servers with a vision-capable model are supported. The built-in Local GGUF engine is text-only and shows a clear hint instead of accepting images.',
          },
          {
            label: 'Inline AI',
            text: 'Ctrl+K opens the inline assist popover for rewrite, shorten and expand on a selection with streaming and cancel. Commands also cover summarize, improve, explain, translate and paraphrase.',
          },
          {
            label: 'Prompt library',
            text: 'Preferences → Tools & diagnostics → AI Prompt Library… stores reusable prompts and inserts them into the chat or assistant.',
          },
        ],
      },
      {
        heading: 'Local search, DocQA & content-quality tools',
        items: [
          {
            label: 'Workspace search & DocQA',
            text: 'Search mode uses tag/link-aware workspace search. Ask mode uses the persistent hybrid RAG index over Markdown, text, HTML, JSON/YAML/XML, CSV, Office and PDF files, with an engine selector (Hybrid, Lexical, Local hashed embeddings, Local GGUF neural embeddings), index status and Clear index control. Front matter tags, headings and source offsets are preserved; Preferences → Local RAG index configures the embedding backend and excluded glob patterns. Passages include citations; Answer with AI asks the configured provider or Local GGUF to answer only from those passages with [path:line] citations, refusing when no relevant context is found.',
          },
          {
            label: 'AI Slop Checker',
            text: 'Tools → AI Slop Checker… runs the ConcreteInfo ci-ai-slop-remover rules completely offline (vocabulary blocklist, em-dash density, paragraph rhythm, triads, bullet/bold inflation, hedging, precision flags) with line jumps. “Rewrite with AI” sends the document to your configured provider and previews the rewrite before replacing.',
          },
          {
            label: 'AI metadata stripping',
            text: 'Tools → Strip AI Metadata… removes C2PA/JUMBF, EXIF/XMP, PDF Info, DOCX/EPUB docProps, media tags and AI frontmatter/comments losslessly with content verification. “Clean AI Metadata on Export” is on by default.',
          },
          {
            label: 'Paraphrase caveat',
            text: 'AI paraphrase is a watermark mitigation only. Statistical text watermarks cannot be reliably removed and meaning may change; the app asks for confirmation first.',
          },
        ],
      },
    ],
  },
  {
    id: 'export',
    title: 'Export, conversion & publishing',
    images: ['batch-jobs'],
    related: [
      { href: '#pdf-office', label: 'PDF viewer, editor & office documents' },
      { href: '#shortcuts', label: 'Keyboard shortcuts' },
    ],
    items: [
      {
        label: 'Export formats',
        text: 'Export to PDF, DOCX (standard and Enhanced), ODT, ODP, PPTX/Beamer, HTML, Reveal.js slides, EPUB, MOBI (via Calibre), LaTeX, RTF, Man, Markdown, AsciiDoc, reStructuredText, MediaWiki, Org, Textile, Confluence/Jira, JSON, YAML, TOML, JATS XML, Jupyter notebook, CSV and XLSX.',
      },
      {
        label: 'Export themes & branded templates',
        text: 'Pick ConcreteInfo (Brand) or five visual styles for PDF, Word and HTML. HTML export embeds the complete theme stylesheet inline in the file (no external link), with theme colours, fonts, section rules, dark-mode and print rules. Plain exports follow ConcreteInfo templates: ci-md front-matter, ci-pdf typography/footer, ci-html embedded CSS/OG tags, ci-docx headings/tables/headers/footers, ci-pptx 16:9 brand layout, ci-xlsx README sheet and Indian number formats.',
      },
      {
        label: 'Word templates',
        text: 'Enhanced DOCX/PDF exports inherit the uploaded Word template’s colours, fonts and table styling while code, inline code and ASCII art always keep the active bundled monospace font (JetBrains Mono or Fira Code) embedded in the DOCX.',
      },
      {
        label: 'Headers, footers & page setup',
        text: 'Configure custom headers/footers with dynamic fields (title, author, page number, date, time), logo, page size (A3–Tabloid or custom), margins and orientation. Export presets save and reuse combinations.',
      },
      {
        label: 'Universal converter & MarkItDown',
        text: 'Ctrl+Shift+C opens the universal document converter. Import Document supports 30+ formats; MarkItDown converts any file to Markdown (bundled when available, otherwise system markitdown). Install markitdown[all] for audio transcription and OCR.',
      },
      {
        label: 'Batch Jobs',
        text: 'Tools → Batch Jobs… converts whole folders through a persistent background queue: per-file progress and status, cancel, retry failed, remove/clear and a completion summary. Jobs survive app restarts.',
      },
      {
        label: 'Publish',
        text: 'File → Publish… creates a self-contained HTML bundle (local images inlined, CSS embedded, no CDN) or publishes Markdown/HTML to a GitHub Gist using an ephemeral token or GITHUB_TOKEN.',
      },
      {
        label: 'ASCII Art Studio (Ctrl+Shift+A)',
        text: 'Live preview with 17 hand-coded and ~349 FIGlet fonts, searchable font gallery, wrap/spacing/alignment/smushing controls, six box-frame styles, diagram templates, copy/insert history and custom .flf/.tlf font import. Insert as a fenced code block.',
      },
      {
        label: 'Document Compare & tools',
        text: 'Document Compare offers a line diff and a structured Document Review mode for Markdown, text, DOCX, ODT, PPTX, XLSX and PDF (extracted text): paragraph-level changes, heading changes, table row and cell differences, moved blocks and moved sections, metadata/page-count comparisons, per-change Accept/Reject decisions, a Markdown review report export and a merged reviewed copy. Capture Web Page to Markdown… fetches an http/https page into clean Markdown with front matter (or imports a Netscape bookmark export). Image, Audio and Video Tools handle media conversion, cropping and covering; the Table Generator window builds standalone tables.',
      },
    ],
  },
  {
    id: 'pdf-office',
    title: 'PDF viewer, editor & office documents',
    images: ['pdf-editor'],
    related: [
      { href: '#export', label: 'Export, conversion & publishing' },
      { href: '#flowchart', label: 'Flowchart editor' },
    ],
    items: [
      {
        label: 'PDF viewer',
        text: 'Open PDFs in a tab (Ctrl+Shift+O): selectable text layer, in-document search, page navigation, zoom in/out, fit width/page, page rotation and thumbnails. Password-protected PDFs prompt for the password (with a clear retry on an incorrect password) in both the viewer and PDF Editor thumbnails.',
      },
      {
        label: 'PDF Editor toolkit',
        text: 'Merge, split by page range, compress, rotate, delete, reorder, add watermarks, remove watermark annotations, cover an area, add page numbers, crop, encrypt/decrypt with real passwords, set permissions, extract text and images, fill forms, OCR or convert PDF to Markdown.',
      },
      {
        label: 'Annotations, signatures & redaction',
        text: 'Tools → PDF Annotations, Signature & Redaction… adds sticky notes, highlights, underlines, visible signature images and opaque cover redaction. After redacting, a verification report inspects the output: true rasterized redaction is marked verified only when the page was rasterized and no text from the area remains extractable; a page that still has a selectable text layer is reported as VISUAL COVER ONLY — NOT A SECURE REDACTION. The report lists checks, hashes the area tokens instead of re-exposing them, and can be saved as JSON.',
      },
      {
        label: 'Office preview without LibreOffice',
        text: 'File → Open Office Document…, File → Open (Office filter) and the Explorer open DOCX, PPTX, XLSX, ODT, ODP and ODS directly in the built-in preview. From there, export Markdown or HTML, copy Markdown or insert it into the editor; use File → Import Document… or Universal Converter (Ctrl+Shift+C) to convert Office files to Markdown and other formats. Native ODP 1.3 export works via JSZip; DOCX→PDF can fall back to the built-in Office renderer plus Chromium printToPDF. LibreOffice remains optional for best-fidelity conversions.',
      },
    ],
  },
  {
    id: 'flowchart',
    title: 'Flowchart editor',
    images: ['flowchart'],
    related: [
      { href: '#export', label: 'Export formats & ASCII Art Studio' },
      { href: '#writing', label: 'Markdown & Mermaid interop' },
    ],
    items: [
      {
        label: 'Visio-style canvas',
        text: 'Ctrl+Alt+F opens the standalone maxGraph flow chart editor: drag/resize shapes, snap to grid, alignment guides, property inspector, undo/redo, multi-select, align/distribute, pan and zoom, and persisted sessions.',
      },
      {
        label: 'Connectors & templates',
        text: 'The Connector tool (C) links shapes by clicking source then target, chaining links. Flowchart templates and Mermaid import/export are available; Mermaid interop is intentionally lossy for positions, widths and shape colours.',
      },
      {
        label: 'Visio import & export',
        text: 'Export SVG/PNG/JPG/VSDX. Import .vsdx files (shapes, connectors and colours); multi-page Visio files open an accessible page chooser listing pages by name.',
      },
    ],
  },
  {
    id: 'workflow',
    title: 'Workflow, templates & diagnostics',
    images: ['template-manager'],
    related: [
      { href: '#getting-started', label: 'Getting started' },
      { href: '#accessibility', label: 'Accessibility, languages & customization' },
    ],
    items: [
      {
        label: 'Git panel',
        text: 'Ctrl+Shift+G shows working-tree status, staged/unstaged hunks (stage or discard), merge-conflict banner with Use mine / Use theirs, ASCII history graph, commit, branch switching, push and pull.',
      },
      {
        label: 'Template Manager',
        text: 'Preferences → Tools & diagnostics → Template Manager… manages 14 built-in templates (including Inspection & Test Report, Calculation Note, Revision & Approval Sheet and Project Glossary) and custom templates and snippets: search, categories, create/edit/duplicate/delete, and versioned JSON import/export. Tab expands saved snippets in the editor.',
      },
      {
        label: 'Quick Note',
        text: 'Ctrl+Alt+Q opens a global scratchpad that appends to notes/quick-notes.md.',
      },
      {
        label: 'Lint, Front Matter & rename refactor',
        text: 'Tools → Markdown Lint… checks document style; Edit Front Matter… edits YAML front matter in a form; Rename Note and Update Links… renames a note and updates wiki-links across the workspace.',
      },
      {
        label: 'Plugins & Diagnostics',
        text: 'Preferences → Tools & diagnostics → Plugin Manager… lists installed plugins with manifest validation; Diagnostics & Error Reports… captures local error reports with redaction only when enabled; nothing is uploaded automatically. Export a report when filing an issue.',
      },
    ],
  },
  {
    id: 'accessibility',
    title: 'Accessibility, languages & customization',
    images: ['preferences'],
    related: [
      { href: '#shortcuts', label: 'Keyboard shortcuts' },
      { href: '#getting-started', label: 'Appearance & Preferences' },
    ],
    items: [
      {
        label: 'Keyboard & focus',
        text: 'Everything is reachable by keyboard. Dialogs trap focus, close on Escape and return focus to the invoking control; a skip link jumps straight to the editor. Focus styles are visible in light, dark and high-contrast themes.',
      },
      {
        label: 'Screen readers',
        text: 'Audited with axe-core and Chromium’s accessibility tree: the main landmark, named editor, labelled sidebar buttons and dialog roles are in place. Automated checks run in the E2E suite; verify speech output with your desktop screen reader as part of release QA.',
      },
      {
        label: 'Languages',
        text: 'Preferences → Interface language switches between English and Hindi. The in-place DOM translator covers static markup, dialogs, toasts, dynamic status text and accessible attributes while leaving editor content, code, previews and user snippets untouched. Brand names, technical tokens, native OS dialogs and main-process menu labels remain English.',
      },
      {
        label: 'Custom shortcuts',
        text: 'Edit → Keyboard Shortcuts… (or Preferences → Keyboard Shortcuts…) rebinds commands, clears bindings, resets defaults and warns about conflicts. Overrides persist in settings.',
      },
      {
        label: 'Reduced motion & contrast',
        text: 'The shell honours prefers-reduced-motion and prefers-contrast, uses text/background pairs meeting WCAG AA, and marks every toolbar button and sidebar rail function with a distinct colour-coded Lucide icon plus a tooltip/accessible name.',
      },
    ],
  },
  {
    id: 'security',
    title: 'Security & privacy',
    related: [
      { href: '#ai', label: 'AI Assistant & local models' },
      { href: '#accessibility', label: 'Accessibility & customization' },
    ],
    items: [
      {
        label: 'Sandboxed windows',
        text: 'The main window and auxiliary windows (including Quick Note and hidden PDF/CLI windows) run with contextIsolation, sandbox and no Node integration. A narrow contextBridge preload exposes whitelisted IPC channels, and the main page enforces a strict Content-Security-Policy with no inline or eval scripts.',
      },
      {
        label: 'Path & URL guards',
        text: 'Main-process file operations validate and canonicalise paths, block system and credential directories, enforce size limits and safe joins, and only open http/https/mailto links in the system browser.',
      },
      {
        label: 'Rendering & permissions',
        text: 'Preview HTML is sanitised with DOMPurify. Remote PlantUML rendering is opt-in and off by default. Electron permission requests are limited to clipboard read/write; external tools run through execFile with fixed arguments.',
      },
      {
        label: 'Chat attachments & folders',
        text: 'Image attachments are re-validated in the main process (base64 image data URL shape, allowed MIME types, per-image/per-message/per-request size and count limits) before reaching a provider. Folder context is listed through the validated workspace-file lister, which skips hidden and build directories; the persistent RAG index lives locally at <userData>/rag-index.json and folder paths are stored only in local chat history.',
      },
      {
        label: 'Data locality',
        text: 'Documents, settings, chats, snippets, templates, history and diagnostics stay in the local app data folder. Network access happens only for configured AI providers, update checks and opt-in remote PlantUML/publish actions.',
      },
      {
        label: 'Backup, restore & portable data',
        text: 'Preferences → Backup & portable data exports a ZIP archive of settings (including AI prompt library, export presets and shortcuts), snippets, custom templates, notes and logos, or restores one. Restore validates the manifest schema and paths, creates a pre-restore rollback backup, and asks for a restart to apply settings; encrypted API keys only restore for the same OS user and machine. Portable runs can redirect data with --data-dir=<path> or PAGEWEAVER_DATA_DIR, and electron-builder portable builds use PageWeaverData next to the executable automatically.',
      },
      {
        label: 'REPL note',
        text: 'The command-palette code REPL intentionally executes Node, Python or Bash and is exposed through the sandbox bridge with a 10-second timeout. Use it only with trusted input.',
      },
    ],
  },
];

const SHORTCUTS = [
  ['New File', 'Ctrl+N'],
  ['Open File / Open PDF', 'Ctrl+O / Ctrl+Shift+O'],
  ['Save / Save As', 'Ctrl+S / Ctrl+Shift+S'],
  ['Export', 'Ctrl+E'],
  ['Command Palette', 'Ctrl+Shift+P'],
  ['Quick Switcher', 'Ctrl+P'],
  ['Find & Replace', 'Ctrl+F'],
  ['Undo / Redo', 'Ctrl+Z / Ctrl+Shift+Z'],
  ['New Tab / Close Tab', 'Ctrl+T / Ctrl+W'],
  ['Toggle Preview', 'Ctrl+Shift+V'],
  ['Zoom In / Out', 'Ctrl+Shift++ / Ctrl+Shift+-'],
  ['Preferences', 'Ctrl+,'],
  ['Zen Mode', 'F11'],
  ['Inline AI Assist', 'Ctrl+K'],
  ['ASCII Art Generator', 'Ctrl+Shift+A'],
  ['Flowchart Generator', 'Ctrl+Alt+F'],
  ['Daily Note / Quick Note', 'Ctrl+Alt+D / Ctrl+Alt+Q'],
  ['Add Comment / Next Comment', 'Ctrl+Alt+M / F8'],
  ['Universal Converter', 'Ctrl+Shift+C'],
  ['Table Generator', 'Ctrl+Shift+T'],
  ['Flowchart Undo / Redo / Delete', 'Ctrl+Z / Ctrl+Shift+Z / Delete'],
];

function escapeHtml(value) {
  const text = value === null || value === undefined ? '' : value;
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderItems(items) {
  return items
    .map((item) => {
      if (typeof item === 'string') return `          <li>${escapeHtml(item)}</li>`;
      return `          <li><strong>${escapeHtml(item.label)}:</strong> ${escapeHtml(item.text)}</li>`;
    })
    .join('\n');
}

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function subsectionId(sectionId, heading, index) {
  return `${sectionId}-${slugify(heading) || index + 1}`;
}

function renderFigures(keys, images) {
  if (!Array.isArray(keys) || !keys.length) return '';
  const available = keys.filter(
    (key) => GUIDE_IMAGES[key] && images && typeof images[key] === 'string' && images[key]
  );
  if (!available.length) return '';
  const figures = available
    .map((key) => {
      const meta = GUIDE_IMAGES[key];
      return `          <figure class="guide-figure">
            <img src="${escapeHtml(images[key])}" alt="${escapeHtml(meta.alt)}" />
            <figcaption>${escapeHtml(meta.caption)}</figcaption>
          </figure>`;
    })
    .join('\n');
  const gridClass = available.length > 1 ? 'guide-figures guide-figures-grid' : 'guide-figures';
  return `        <div class="${gridClass}">\n${figures}\n        </div>`;
}

function renderRelated(related) {
  if (!Array.isArray(related) || !related.length) return '';
  const links = related
    .map((item) => `<a href="${escapeHtml(item.href)}">${escapeHtml(item.label)}</a>`)
    .join(' · ');
  return `        <p class="related"><strong>Related:</strong> ${links}</p>`;
}

function renderSection(section, images) {
  const parts = [];
  parts.push(`      <section class="section" id="${escapeHtml(section.id)}">`);
  parts.push(`        <h2>${escapeHtml(section.title)}</h2>`);
  if (section.intro) parts.push(`        <p class="intro">${escapeHtml(section.intro)}</p>`);
  const figures = renderFigures(section.images, images);
  if (figures) parts.push(figures);
  if (Array.isArray(section.items)) {
    parts.push('        <ul>');
    parts.push(renderItems(section.items));
    parts.push('        </ul>');
  }
  if (Array.isArray(section.subsections)) {
    section.subsections.forEach((sub, index) => {
      parts.push(
        `        <h3 id="${escapeHtml(subsectionId(section.id, sub.heading, index))}">${escapeHtml(sub.heading)}</h3>`
      );
      parts.push('        <ul>');
      parts.push(renderItems(sub.items));
      parts.push('        </ul>');
    });
  }
  const related = renderRelated(section.related);
  if (related) parts.push(related);
  parts.push('        <a class="back-top" href="#top">↑ Back to top</a>');
  parts.push('      </section>');
  return parts.join('\n');
}

/**
 * @param {object} [info]
 * @param {string} [info.version] app version shown in the header pill
 * @param {Object<string,string>} [info.images] map of image key -> data URI
 * @returns {string} complete HTML document
 */
function buildHelpGuideHtml({ version = '', images = {} } = {}) {
  const tocItems = GUIDE_SECTIONS.map((section) => {
    const subLinks =
      Array.isArray(section.subsections) && section.subsections.length
        ? `\n          <ul class="toc-sub">\n${section.subsections
            .map(
              (sub, index) =>
                `            <li><a href="#${escapeHtml(subsectionId(section.id, sub.heading, index))}">${escapeHtml(sub.heading)}</a></li>`
            )
            .join('\n')}\n          </ul>`
        : '';
    return `        <li><a href="#${escapeHtml(section.id)}">${escapeHtml(section.title)}</a>${subLinks}</li>`;
  }).join('\n');
  const sections = GUIDE_SECTIONS.map((section) => renderSection(section, images)).join('\n');
  const shortcutRows = SHORTCUTS.map(
    ([action, keys]) =>
      `            <tr><td>${escapeHtml(action)}</td><td><kbd>${escapeHtml(keys)}</kbd></td></tr>`
  ).join('\n');
  const versionPill = version
    ? `\n      <span class="version">Version ${escapeHtml(version)}</span>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>ConcreteInfo PageWeaver — User Guide &amp; Features</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      font-family: ${FONT_STACK};
      background: #f7f8fa;
      color: #1f2429;
      padding: 26px 22px 40px;
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    .wrap { max-width: 820px; margin: 0 auto; }
    header { margin-bottom: 18px; }
    .brand-bar { height: 5px; border-radius: 999px; background: #e5461f; margin-bottom: 16px; }
    h1 { font-size: 24px; font-weight: 800; letter-spacing: -0.02em; color: #1f2429; }
    .version {
      display: inline-block;
      color: #c93a18;
      background: #fdece7;
      border-radius: 999px;
      padding: 2px 10px;
      font-size: 11.5px;
      font-weight: 700;
      margin-top: 6px;
    }
    .lede { color: #3b4147; font-size: 13px; margin-top: 8px; max-width: 680px; }
    nav.toc {
      background: #ffffff;
      border: 1px solid #e3e6ea;
      border-radius: 12px;
      padding: 12px 16px;
      margin: 16px 0 4px;
      box-shadow: 0 1px 2px rgba(13, 11, 9, 0.04);
    }
    nav.toc h2 {
      font-size: 11.5px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #5e646b;
      margin-bottom: 8px;
      border: 0;
      padding: 0;
    }
    nav.toc ol {
      list-style: none;
      columns: 2;
      column-gap: 24px;
    }
    nav.toc ol > li {
      break-inside: avoid;
      margin-bottom: 6px;
      font-size: 12.5px;
      line-height: 1.4;
    }
    nav.toc a { color: #c93a18; text-decoration: none; font-size: 12.5px; font-weight: 600; }
    nav.toc a:hover { text-decoration: underline; }
    nav.toc .toc-sub {
      list-style: none;
      display: flex;
      flex-wrap: wrap;
      gap: 3px 10px;
      margin: 4px 0 2px;
      padding-left: 9px;
      border-left: 2px solid #f1e0d8;
    }
    nav.toc .toc-sub a { color: #5e646b; font-size: 11.5px; font-weight: 500; }
    @media (max-width: 620px) {
      nav.toc ol { columns: 1; }
    }
    .section {
      background: #ffffff;
      border: 1px solid #e3e6ea;
      border-radius: 12px;
      padding: 16px 18px;
      margin: 14px 0;
      box-shadow: 0 1px 2px rgba(13, 11, 9, 0.04);
      scroll-margin-top: 18px;
    }
    h3[id] { scroll-margin-top: 18px; }
    h2 {
      font-size: 16px;
      font-weight: 750;
      color: #1f2429;
      letter-spacing: -0.01em;
      margin-bottom: 10px;
      padding-bottom: 8px;
      border-bottom: 1px solid #e9ecef;
    }
    h3 {
      font-size: 12px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #5e646b;
      margin: 12px 0 8px;
    }
    .intro { color: #3b4147; font-size: 12.5px; margin-bottom: 10px; }
    .guide-figures {
      display: grid;
      grid-template-columns: 1fr;
      gap: 12px;
      margin: 10px 0 14px;
    }
    .guide-figures-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    @media (max-width: 620px) {
      .guide-figures-grid { grid-template-columns: 1fr; }
    }
    .guide-figure { margin: 0; }
    .guide-figure img {
      display: block;
      width: 100%;
      height: auto;
      border-radius: 10px;
      border: 1px solid #e3e6ea;
      box-shadow: 0 2px 10px rgba(13, 11, 9, 0.07);
      background: #ffffff;
    }
    .guide-figure figcaption {
      margin-top: 5px;
      font-size: 11px;
      line-height: 1.45;
      color: #5e646b;
    }
    .related {
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px solid #eceef1;
      font-size: 12px;
      line-height: 1.6;
      color: #3b4147;
    }
    .related a, .back-top {
      color: #c93a18;
      font-weight: 600;
      text-decoration: none;
    }
    .related a:hover, .back-top:hover { text-decoration: underline; }
    .back-top { display: inline-block; margin-top: 8px; font-size: 11.5px; }
    ul { padding-left: 18px; }
    li { font-size: 12.5px; line-height: 1.65; color: #3b4147; margin-bottom: 6px; }
    li strong { color: #1f2429; font-weight: 650; }
    table { width: 100%; border-collapse: collapse; margin-top: 4px; }
    th, td { text-align: left; font-size: 12.5px; padding: 7px 8px; border-bottom: 1px solid #eceef1; color: #3b4147; }
    th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #5e646b; background: #f7f8fa; }
    tr:last-child td { border-bottom: 0; }
    kbd {
      font-family: ${MONO_STACK};
      font-size: 11px;
      background: #f5f5f5;
      border: 1px solid #e3e3e3;
      border-radius: 5px;
      padding: 2px 6px;
      color: #1f2429;
      white-space: nowrap;
    }
    .footer {
      margin-top: 18px;
      font-size: 11.5px;
      color: #5e646b;
      text-align: center;
      line-height: 1.65;
    }
    .footer a { color: #c93a18; font-weight: 600; text-decoration: none; }
    .footer a:hover { text-decoration: underline; }
    @media (prefers-contrast: more) {
      body { background: #ffffff; }
      .section, nav.toc { border-color: #1f2429; }
      li, .intro, .lede { color: #1f2429; }
    }
  </style>
</head>
<body>
  <div class="wrap" id="top">
    <header>
      <div class="brand-bar"></div>
      <h1>ConcreteInfo PageWeaver — User Guide &amp; Features</h1>${versionPill}
      <p class="lede"><strong>Write. Shape. Transform.</strong> — A ConcreteInfo product. A complete map of the editor, AI assistant, converters, PDF and office tools, publishing, accessibility, security and customization. Use the clickable contents below to jump to any section or category; screenshots illustrate the main surfaces. See the README in the repository for the latest release notes.</p>
    </header>

    <nav class="toc" aria-label="Guide sections">
      <h2>On this page</h2>
      <ol>
${tocItems}
        <li><a href="#shortcuts">Keyboard shortcuts</a></li>
        <li><a href="#troubleshooting">Troubleshooting &amp; support</a></li>
      </ol>
    </nav>

    <main>
${sections}
      <section class="section" id="shortcuts">
        <h2>Keyboard shortcuts</h2>
        <p class="intro">Default bindings. Edit → Keyboard Shortcuts… lets you rebind, clear or reset them and warns about conflicts.</p>
        <table>
          <thead><tr><th scope="col">Action</th><th scope="col">Shortcut</th></tr></thead>
          <tbody>
${shortcutRows}
          </tbody>
        </table>
        <p class="related"><strong>Related:</strong> <a href="#accessibility">Accessibility, languages &amp; customization</a> · <a href="#ai">AI Assistant &amp; local models</a></p>
        <a class="back-top" href="#top">↑ Back to top</a>
      </section>
      <section class="section" id="troubleshooting">
        <h2>Troubleshooting &amp; support</h2>
        <ul>
          <li><strong>Missing conversion format:</strong> Pandoc is bundled with release builds (source checkouts can run npm run download-tools). LibreOffice, MiKTeX/TeX Live, Calibre, PlantUML + Java and ImageMagick are optional; install them for best fidelity. ODP and DOCX→PDF have built-in fallbacks.</li>
          <li><strong>AI provider not responding:</strong> open Setup… in AI Chat, verify base URL and model, run Test connection / Discover models, or choose a Local GGUF file under Preferences → Tools &amp; diagnostics → Local GGUF Models…. Check Local-only mode and credential storage status in Preferences → Privacy &amp; Export. Some GPU backends require current drivers.</li>
          <li><strong>MarkItDown import:</strong> bundled when available; otherwise install markitdown on PATH. Audio transcriptions and OCR need markitdown[all] plus its model downloads.</li>
          <li><strong>Something failed:</strong> Preferences → Tools &amp; diagnostics → Diagnostics &amp; Error Reports… captures a redacted local report (opt-in, never uploaded automatically) that you can attach to an issue.</li>
        </ul>
        <p class="related"><strong>Related:</strong> <a href="#workflow">Workflow, templates &amp; diagnostics</a> · <a href="#ai">AI Assistant &amp; local models</a></p>
        <a class="back-top" href="#top">↑ Back to top</a>
      </section>
    </main>

    <div class="footer">
      <p>License: MIT · © 2024-2026 ConcreteInfo · <a href="https://concreteinfo.in" target="_blank" rel="noopener">concreteinfo.in</a> · <a href="https://github.com/amitwh/pageweaver" target="_blank" rel="noopener">GitHub repository</a> · <a href="https://github.com/amitwh/pageweaver/issues" target="_blank" rel="noopener">Report an issue</a></p>
    </div>
  </div>
</body>
</html>`;
}

module.exports = { buildHelpGuideHtml, GUIDE_IMAGES };

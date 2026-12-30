/**
 * Dependencies & Requirements window markup.
 *
 * Like the About window, this is a standalone data-URL BrowserWindow that never
 * loads the app stylesheet, so it carries the light CAMS2 dialog surface itself:
 * warm-gray background, white cards with a uniform full border, brand
 * `#e5461f` accents and neutral status pills. No one-sided accent stripes and
 * no per-status card colours.
 *
 * Pure string builder (no Electron imports) so the output is testable without
 * launching the app.
 */

const FONT_STACK = "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif";

const REQUIRED_TOOLS = [
  {
    name: 'Pandoc',
    desc: 'Universal document converter. Required for most export formats (PDF, DOCX, LaTeX, EPUB).',
    href: 'https://pandoc.org/installing.html',
  },
];

const OPTIONAL_TOOLS = [
  {
    name: 'FFmpeg',
    desc: 'Required for audio/video conversion and processing.',
    href: 'https://ffmpeg.org/download.html',
  },
  {
    name: 'ImageMagick',
    desc: 'Required for image format conversion and processing.',
    href: 'https://imagemagick.org/script/download.php',
  },
  {
    name: 'LibreOffice',
    desc: 'Required for enhanced document conversion (Office formats).',
    href: 'https://www.libreoffice.org/download/download/',
  },
  {
    name: 'MiKTeX / TeX Live',
    desc: 'Required for PDF export via LaTeX (higher quality PDFs).',
    href: 'https://miktex.org/download',
  },
  {
    name: 'MarkItDown',
    desc: 'Microsoft\'s any-file-to-Markdown importer (PDF, DOCX, PPTX, XLSX, Outlook .msg, EPUB, images, ZIP). Install with: pip install "markitdown[all]"',
    href: 'https://github.com/microsoft/markitdown',
  },
];

const BUNDLED_LIBRARIES = [
  {
    name: '@cantoo/pdf-lib',
    desc: 'PDF manipulation library for merge, split, watermark, and encryption features.',
  },
  {
    name: 'marked',
    desc: 'Markdown parser for preview rendering.',
  },
  {
    name: 'highlight.js',
    desc: 'Syntax highlighting for code blocks.',
  },
  {
    name: 'DOMPurify',
    desc: 'HTML sanitization for security.',
  },
];

function escapeHtml(value) {
  const text = value === null || value === undefined ? '' : value;
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function externalLink(href, text) {
  return `<a class="card-link" href="${escapeHtml(href)}" target="_blank" rel="noopener">${escapeHtml(text)}</a>`;
}

function toolCard(tool, badge) {
  const badgeClass = badge === 'Required' ? 'badge badge-required' : 'badge badge-optional';
  return `      <div class="card">
        <div class="card-head">
          <span class="card-name">${escapeHtml(tool.name)}</span>
          <span class="${badgeClass}">${escapeHtml(badge)}</span>
        </div>
        <div class="card-desc">${escapeHtml(tool.desc)}</div>
        ${externalLink(tool.href, tool.href)}
      </div>`;
}

function libraryCard(library) {
  return `      <div class="card">
        <div class="card-name">${escapeHtml(library.name)}</div>
        <div class="card-desc">${escapeHtml(library.desc)}</div>
      </div>`;
}

/**
 * @returns {string} complete HTML document
 */
function buildDependenciesHtml() {
  const requiredCards = REQUIRED_TOOLS.map((tool) => toolCard(tool, 'Required')).join('\n');
  const optionalCards = OPTIONAL_TOOLS.map((tool) => toolCard(tool, 'Optional')).join('\n');
  const libraryCards = BUNDLED_LIBRARIES.map(libraryCard).join('\n');

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Dependencies &amp; Requirements</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: ${FONT_STACK};
      background: #f7f8fa;
      color: #1f2429;
      padding: 26px 24px;
      -webkit-font-smoothing: antialiased;
    }
    h1 {
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.015em;
      color: #1f2429;
      margin-bottom: 4px;
    }
    .subtitle {
      font-size: 12px;
      line-height: 1.6;
      color: #5e646b;
      margin-bottom: 20px;
    }
    h2 {
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #5e646b;
      margin: 20px 0 10px;
    }
    .card {
      background: #ffffff;
      border: 1px solid #e3e6ea;
      border-radius: 12px;
      padding: 14px 16px;
      margin: 10px 0;
      box-shadow: 0 1px 2px rgba(13, 11, 9, 0.04);
    }
    .card-head {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 5px;
    }
    .card-name {
      font-size: 13px;
      font-weight: 700;
      color: #1f2429;
    }
    .badge {
      display: inline-block;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.02em;
      text-transform: uppercase;
    }
    .badge-required { background: #fdece7; color: #e5461f; }
    .badge-optional { background: #eef0f2; color: #5e646b; }
    .card-desc {
      font-size: 12px;
      line-height: 1.65;
      color: #3b4147;
    }
    .card-link {
      display: inline-block;
      margin-top: 6px;
      font-size: 12px;
      font-weight: 600;
      color: #e5461f;
      text-decoration: none;
      word-break: break-all;
    }
    .card-link:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <h1>Dependencies &amp; Requirements</h1>
  <p class="subtitle">Tools that power conversion and export, and the open-source libraries bundled inside the app.</p>

  <h2>Required tools</h2>
${requiredCards}

  <h2>Optional tools</h2>
${optionalCards}

  <h2>Bundled libraries</h2>
${libraryCards}
</body>
</html>`;
}

module.exports = { buildDependenciesHtml };

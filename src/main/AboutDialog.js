/**
 * About window markup.
 *
 * The About window is a standalone data-URL BrowserWindow, so it never loads
 * `styles/cams2-theme.css` and cannot inherit the app shell theme. It therefore
 * carries the CAMS2 dialog surface itself: dialogs stay light in both app
 * appearances (form legibility), with brand `#e5461f` accents on the warm gray
 * scale used by `.modal-content`.
 *
 * Kept as a pure string builder (no Electron imports) so the rendered result is
 * testable and screenshot-able without launching the app.
 */

const FONT_STACK = "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif";

const LINKS = [
  {
    label: 'Website',
    text: 'concreteinfo.in',
    href: 'https://concreteinfo.in',
  },
  {
    label: 'Software showcase',
    text: 'concreteinfo.online',
    href: 'https://concreteinfo.online',
  },
  {
    label: 'GitHub repository',
    text: 'amitwh/markdown-converter',
    href: 'https://github.com/amitwh/markdown-converter',
  },
  {
    label: 'Report an issue',
    text: 'GitHub Issues',
    href: 'https://github.com/amitwh/markdown-converter/issues',
  },
  {
    label: 'Email',
    text: 'amit.wh@gmail.com',
    href: 'mailto:amit.wh@gmail.com',
  },
];

const PROJECTS = [
  {
    name: 'ConcreteInfo CurveStudio',
    desc: 'curve fitting & statistics for research',
    href: 'https://github.com/amitwh/ConcreteInfo_CurveStudio',
  },
  {
    name: 'PDF Editor',
    desc: 'open-source PDF editor',
    href: 'https://github.com/amitwh/pdfeditor',
  },
  {
    name: 'LinOffice',
    desc: 'Microsoft Office launcher for Linux',
    href: 'https://github.com/amitwh/linoffice',
  },
  {
    name: 'GitHub Desktop Linux',
    desc: 'Linux build of GitHub Desktop',
    href: 'https://github.com/amitwh/GitHubDesktopLinux',
  },
  {
    name: 'PC Power Calculator',
    desc: 'PC power consumption & electricity cost calculator',
    href: 'https://github.com/amitwh/pc-power-calculator',
  },
  {
    name: 'Snakes & Ladders',
    desc: '2D Snakes & Ladders game (Vite + React + Electron)',
    href: 'https://github.com/amitwh/snakes-ladders',
  },
];

const FEATURES = [
  'Markdown editing with live preview, syntax highlighting and rich-text formatting (highlight, text colours, sub/sup, underline, inline kbd, emoji)',
  'Toolbar Table Editor, callout picker, interactive task lists and wiki-links',
  'Insert Image dialog with resize/compression (sharp), WebP output, width/caption syntax and lightbox preview',
  'Universal file converter for documents, images, audio and video via Pandoc, FFmpeg and MarkItDown',
  'PDF viewer and editor: merge, split, compress, rotate, delete, reorder, watermark, password and permissions',
  'Export to 20+ formats — PDF, DOCX, ODT/ODP, PPTX, EPUB, LaTeX, HTML, markup and data formats',
  '37 editor themes, including ConcreteInfo light/dark/warm',
  'Visio-style flowchart editor (maxGraph) with Mermaid import and SVG/PNG/VSDX export',
  'ASCII Art Studio with ~349 FIGlet fonts, box frames and diagram templates',
  'Quick switcher (Ctrl+P), inline AI assist, daily notes, Git panel, version history and crash recovery',
  'Comments, backlinks, batch conversion and auto-update',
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
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${escapeHtml(text)}</a>`;
}

/**
 * @param {object} info
 * @param {string} info.version        app version, e.g. "4.18.0"
 * @param {string} [info.electron]     Electron version
 * @param {string} [info.chromium]     Chromium version
 * @param {string} [info.node]         Node.js runtime version
 * @param {string} [info.buildDate]    build date stamped at release time
 * @param {string} [info.buildCommit]  short source commit for this build
 * @param {string} [info.iconSrc]      data URI for the app icon
 * @param {string} [info.logoSrc]      data URI for the ConcreteInfo logo
 * @returns {string} complete HTML document
 */
function buildAboutHtml({
  version = '',
  electron = '',
  chromium = '',
  node = '',
  buildDate = '',
  buildCommit = '',
  iconSrc = '',
  logoSrc = '',
} = {}) {
  const buildParts = [];
  if (electron) buildParts.push(`Electron ${electron}`);
  if (chromium) buildParts.push(`Chromium ${chromium}`);
  if (node) buildParts.push(`Node ${node}`);
  if (buildDate) buildParts.push(`Built ${buildDate}`);
  let build = buildParts.join(' · ');
  if (buildCommit) build += ` (${String(buildCommit).slice(0, 7)})`;

  const iconImg = iconSrc
    ? `<img src="${escapeHtml(iconSrc)}" class="logo" alt="MarkdownConverter">`
    : '';
  const companyImg = logoSrc
    ? `<img src="${escapeHtml(logoSrc)}" class="company-logo" alt="ConcreteInfo">`
    : '<span>ConcreteInfo</span>';

  const featureItems = FEATURES.map((feature) => `      <li>${escapeHtml(feature)}</li>`).join(
    '\n'
  );

  const linkItems = LINKS.map(
    (link) => `      <li>${escapeHtml(link.label)}: ${externalLink(link.href, link.text)}</li>`
  ).join('\n');

  const projectItems = PROJECTS.map(
    (project) =>
      `      <li>${externalLink(project.href, project.name)} — ${escapeHtml(project.desc)}</li>`
  ).join('\n');

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>About MarkdownConverter</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: ${FONT_STACK};
      background: #f7f8fa;
      color: #1f2429;
      padding: 26px 22px;
      text-align: center;
      -webkit-font-smoothing: antialiased;
    }
    .logo {
      width: 96px;
      margin-bottom: 14px;
      border-radius: 18px;
      box-shadow: 0 6px 20px rgba(13, 11, 9, 0.12);
    }
    h1 {
      font-size: 22px;
      font-weight: 700;
      letter-spacing: -0.015em;
      margin-bottom: 6px;
      color: #1f2429;
    }
    .version {
      display: inline-block;
      color: #e5461f;
      font-size: 12px;
      font-weight: 600;
      padding: 2px 10px;
      border-radius: 999px;
      background: #fdece7;
      margin-bottom: 8px;
    }
    .build { color: #5e646b; font-size: 11px; line-height: 1.5; margin-bottom: 6px; }
    .tagline {
      color: #3b4147;
      font-size: 12px;
      line-height: 1.6;
      max-width: 420px;
      margin: 0 auto 16px;
    }
    .company {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      margin-bottom: 18px;
      color: #5e646b;
      font-size: 12px;
    }
    .company-logo { height: 22px; }
    .section {
      background: #ffffff;
      border: 1px solid #e3e6ea;
      border-radius: 12px;
      padding: 14px 16px;
      margin: 12px 0;
      text-align: left;
      box-shadow: 0 1px 2px rgba(13, 11, 9, 0.04);
    }
    .section h3 {
      color: #1f2429;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      margin-bottom: 10px;
    }
    .section p, .section li { font-size: 12px; line-height: 1.65; color: #3b4147; }
    ul { padding-left: 18px; }
    li { margin-bottom: 3px; }
    .more { margin-top: 8px; font-weight: 600; }
    .footer { margin-top: 18px; font-size: 11px; line-height: 1.6; color: #5e646b; }
    a { color: #e5461f; text-decoration: none; font-weight: 600; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  ${iconImg}
  <h1>MarkdownConverter</h1>
  <div class="version">Version ${escapeHtml(version)}</div>
  <div class="build">${escapeHtml(build)}</div>
  <p class="tagline">Markdown editor, PDF toolkit, and universal document converter — 100% open source (MIT).</p>

  <div class="company">
    <span>by</span>
    ${companyImg}
  </div>

  <div class="section">
    <h3>Features</h3>
    <ul>
${featureItems}
    </ul>
  </div>

  <div class="section">
    <h3>ConcreteInfo</h3>
    <ul>
${linkItems}
    </ul>
  </div>

  <div class="section">
    <h3>More open-source projects by ConcreteInfo</h3>
    <ul>
${projectItems}
    </ul>
    <p class="more">${externalLink('https://github.com/amitwh', 'Browse all projects on GitHub →')}</p>
  </div>

  <div class="footer">
    <p>License: MIT · © 2024-2026 ConcreteInfo. All rights reserved.</p>
  </div>
</body>
</html>`;
}

module.exports = { buildAboutHtml };

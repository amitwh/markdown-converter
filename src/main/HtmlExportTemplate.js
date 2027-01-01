'use strict';

const fs = require('fs');
const path = require('path');

const BRAND = Object.freeze({
  brand: '#e5461f',
  brandDark: '#c93a18',
  brandLight: '#ff6b47',
  gray950: '#0d0b09',
  gray900: '#1c1917',
  gray800: '#292524',
  gray700: '#44403c',
  gray600: '#57534e',
  gray500: '#78716c',
  gray400: '#a8a29e',
  gray300: '#d6d3d1',
  gray200: '#e3e3e3',
  gray100: '#f5f5f4',
  gray50: '#fafbfc',
  info: '#0e9fd8',
  success: '#1a7a56',
  warning: '#eab308',
});

const FONT_DIR = path.resolve(__dirname, '../../assets/fonts');

const INTER_FACES = [
  { file: 'Inter-Regular.woff2', weight: 400 },
  { file: 'Inter-SemiBold.woff2', weight: 600 },
  { file: 'Inter-Bold.woff2', weight: 700 },
];

function toDate(date) {
  if (date === null || date === undefined) return new Date();
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) throw new RangeError('Invalid date');
  return value;
}

function formatIstDate(date = new Date()) {
  const value = toDate(date);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(value);
  const part = (type) => (parts.find((entry) => entry.type === type) || {}).value || '';
  return `${part('day')}/${part('month')}/${part('year')}`;
}

function formatIstIso(date = new Date()) {
  const value = toDate(date);
  const ist = new Date(value.getTime() + 330 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}` +
    `T${pad(ist.getUTCHours())}:${pad(ist.getUTCMinutes())}:${pad(ist.getUTCSeconds())}+05:30`
  );
}

function buildEmbeddedInterCss() {
  const faces = [];
  for (const face of INTER_FACES) {
    try {
      const filePath = path.join(FONT_DIR, face.file);
      const data = fs.readFileSync(filePath);
      if (!data.length) continue;
      faces.push(
        `@font-face {
  font-family: 'Inter';
  font-style: normal;
  font-weight: ${face.weight};
  font-display: swap;
  src: url('data:font/woff2;base64,${data.toString('base64')}') format('woff2');
}`
      );
    } catch {
      // A missing bundled face is omitted; the system sans fallback still applies.
    }
  }
  return faces.join('\n');
}

function buildBrandCss({ monospaceCss = '', themeCss = '' } = {}) {
  const sections = [
    buildEmbeddedInterCss(),
    `:root {
  --brand: #e5461f;
  --brand-dark: #c93a18;
  --brand-light: #ff6b47;
  --gray-950: #0d0b09;
  --gray-900: #1c1917;
  --gray-800: #292524;
  --gray-700: #44403c;
  --gray-600: #57534e;
  --gray-500: #78716c;
  --gray-400: #a8a29e;
  --gray-300: #d6d3d1;
  --gray-200: #e3e3e3;
  --gray-100: #f5f5f4;
  --gray-50: #fafbfc;
  --info: #0e9fd8;
  --success: #1a7a56;
  --warning: #eab308;
  --radius-4: 4px;
  --radius-8: 8px;
  --radius-12: 12px;
  --radius-16: 16px;
  --font-body: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  --font-mono: 'Fira Code', 'JetBrains Mono', 'Cascadia Mono', 'SF Mono', Menlo, Monaco, Consolas, 'DejaVu Sans Mono', 'Liberation Mono', 'Courier New', monospace;
}`,
    `* {
  box-sizing: border-box;
}

html {
  -webkit-text-size-adjust: 100%;
}

body {
  margin: 0;
  padding: 32px 20px;
  background: #fafbfc;
  color: #292524;
  font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  font-size: 15px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}`,
    `.ci-report {
  max-width: 860px;
  margin: 0 auto;
  padding: 40px;
  background: #ffffff;
  border: 1px solid #e3e3e3;
  border-radius: 12px;
  box-shadow: 0 1px 2px rgba(13, 11, 9, 0.04), 0 8px 24px rgba(13, 11, 9, 0.06);
}

.ci-brand-bar {
  height: 6px;
  background: #e5461f;
  margin: -40px -40px 28px;
  border-radius: 11px 11px 0 0;
}`,
    `h1,
h2,
h3,
h4,
h5,
h6 {
  font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  line-height: 1.25;
}

h1 {
  margin: 32px 0 16px;
  color: #1c1917;
  font-size: 30px;
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: -0.02em;
}

.ci-brand-bar + h1 {
  margin-top: 0;
}

h2 {
  margin: 30px 0 12px;
  color: #c93a18;
  font-size: 21px;
  font-weight: 700;
}

h3 {
  margin: 24px 0 10px;
  color: #1c1917;
  font-size: 17px;
  font-weight: 700;
}

h4 {
  margin: 20px 0 8px;
  color: #1c1917;
  font-size: 15px;
  font-weight: 700;
}

h5 {
  margin: 18px 0 8px;
  color: #1c1917;
  font-size: 14px;
  font-weight: 700;
}

h6 {
  margin: 16px 0 6px;
  color: #1c1917;
  font-size: 13px;
  font-weight: 700;
}

p {
  margin: 0 0 14px;
}`,
    `table {
  width: 100%;
  margin: 20px 0;
  border-collapse: collapse;
  font-size: 14px;
}

th {
  padding: 10px 12px;
  background: #e5461f;
  color: #ffffff;
  font-weight: 700;
  text-align: left;
  border: 1px solid #e3e3e3;
}

td {
  padding: 8px 12px;
  border: 1px solid #e3e3e3;
  vertical-align: top;
}

tbody tr:nth-child(even) {
  background: #fafbfc;
}`,
    `code {
  padding: 1px 5px;
  background: #f5f5f4;
  border: 1px solid #e3e3e3;
  border-radius: 4px;
  font-size: 0.9em;
}

pre {
  margin: 16px 0;
  padding: 14px 16px;
  background: #fafbfc;
  border: 1px solid #e3e3e3;
  border-radius: 8px;
  overflow-x: auto;
  line-height: 1.45;
  font-size: 13px;
}

pre code {
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 0;
  font-size: inherit;
}`,
    `a {
  color: #0e9fd8;
  text-decoration: none;
}

a:hover {
  text-decoration: underline;
}

blockquote {
  margin: 16px 0;
  padding: 2px 16px;
  border-left: 3px solid #e3e3e3;
  color: #57534e;
}

blockquote p:last-child {
  margin-bottom: 0;
}

hr {
  margin: 28px 0;
  border: 0;
  border-top: 1px solid #e3e3e3;
}

img {
  max-width: 100%;
  height: auto;
  border-radius: 8px;
}

ul,
ol {
  margin: 0 0 16px;
  padding-left: 24px;
}

li {
  margin: 4px 0;
}

li > ul,
li > ol {
  margin: 4px 0;
}`,
    `.ci-footer {
  margin-top: 40px;
  padding-top: 12px;
  border-top: 1px solid #e3e3e3;
  font-size: 12px;
  line-height: 1.5;
  color: #78716c;
}`,
    `@media (prefers-color-scheme: dark) {
  html,
  body {
    background: #0d0b09;
    color: #e7e5e4;
  }

  .ci-report {
    background: #1c1917;
    border-color: #44403c;
    box-shadow: none;
  }

  h1,
  h3,
  h4,
  h5,
  h6 {
    color: #fafaf9;
  }

  h2 {
    color: #ff6b47;
  }

  p,
  li,
  td {
    color: #e7e5e4;
  }

  th {
    background: #e5461f;
    color: #ffffff;
    border-color: #44403c;
  }

  td {
    border-color: #44403c;
  }

  tbody tr:nth-child(even) {
    background: #292524;
  }

  code {
    background: #292524;
    border-color: #44403c;
    color: #e7e5e4;
  }

  pre {
    background: #292524;
    border-color: #44403c;
    color: #e7e5e4;
  }

  pre code {
    background: transparent;
    border-color: transparent;
  }

  blockquote {
    border-left-color: #44403c;
    color: #a8a29e;
  }

  hr {
    border-top-color: #44403c;
  }

  .ci-footer {
    border-top-color: #44403c;
    color: #a8a29e;
  }
}`,
    `@page {
  size: A4;
  margin: 20mm 16mm;
}`,
    `@media print {
  html,
  body {
    background: #ffffff;
    color: #292524;
  }

  body {
    padding: 0;
    font-size: 12px;
  }

  .ci-report {
    max-width: none;
    margin: 0;
    padding: 0;
    background: #ffffff;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }

  .ci-brand-bar,
  th {
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  .ci-brand-bar {
    margin: 0 0 16px;
    border-radius: 0;
  }

  h1,
  h3,
  h4,
  h5,
  h6 {
    color: #1c1917;
  }

  h2 {
    color: #c93a18;
  }

  p,
  li,
  td {
    color: #292524;
  }

  th {
    background: #e5461f;
    color: #ffffff;
    border-color: #e3e3e3;
  }

  td {
    border-color: #e3e3e3;
  }

  tbody tr:nth-child(even) {
    background: #fafbfc;
  }

  blockquote {
    border-left-color: #e3e3e3;
    color: #57534e;
  }

  code {
    background: #f5f5f4;
    border-color: #e3e3e3;
    color: #292524;
  }

  pre {
    background: #fafbfc;
    border-color: #e3e3e3;
    color: #292524;
    white-space: pre;
    overflow: visible;
    font-size: 11px;
  }

  pre code {
    background: transparent;
    border-color: transparent;
  }

  hr {
    border-top-color: #e3e3e3;
  }

  a {
    color: #0e9fd8;
  }

  .ci-footer {
    border-top-color: #e3e3e3;
    color: #78716c;
  }

  pre,
  tr,
  img {
    page-break-inside: avoid;
  }
}`,
  ];

  if (typeof monospaceCss === 'string' && monospaceCss.trim() !== '') {
    sections.push(monospaceCss);
  }

  if (typeof themeCss === 'string' && themeCss.trim() !== '') {
    sections.push(themeCss);
  }

  return sections.filter(Boolean).join('\n\n');
}

/**
 * Build a complete inline `<style>` block for standalone HTML export, combining
 * the ConcreteInfo base stylesheet with a chosen export theme's overrides.
 * Used with Pandoc's `--include-in-header` so the CSS is written into the HTML
 * file (Pandoc's `--css` flag only links to the stylesheet path).
 */
function buildHtmlStyleBlock({ themeId = 'default', monospaceCss = '' } = {}) {
  const ExportThemes = require('./ExportThemes');
  const themeCss = ExportThemes.buildHtmlThemeCss(themeId);
  return `<style>\n${buildBrandCss({ monospaceCss, themeCss })}\n</style>\n`;
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildHtmlDocument({
  title = 'Exported Document',
  bodyHtml = '',
  monospaceCss = '',
  themeCss = '',
  description = '',
  date = new Date(),
  footerText = null,
} = {}) {
  const docTitle =
    title === null || title === undefined || title === '' ? 'Exported Document' : title;
  const descriptionText = description === null || description === undefined ? '' : description;
  const body = bodyHtml === null || bodyHtml === undefined ? '' : bodyHtml;
  const footer =
    footerText === null || footerText === undefined || footerText === ''
      ? `ConcreteInfo · ${formatIstDate(date)} (IST)`
      : footerText;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(docTitle)}</title>
  <meta name="description" content="${escapeHtml(descriptionText)}">
  <meta property="og:title" content="${escapeHtml(docTitle)}">
  <meta property="og:description" content="${escapeHtml(descriptionText)}">
  <meta name="generator" content="ConcreteInfo PageWeaver">
  <style>
${buildBrandCss({ monospaceCss, themeCss })}
  </style>
</head>
<body>
  <main class="ci-report">
    <div class="ci-brand-bar" aria-hidden="true"></div>
    ${body}
    <footer class="ci-footer">${escapeHtml(footer)}</footer>
  </main>
</body>
</html>
`;
}

module.exports = {
  BRAND,
  formatIstDate,
  formatIstIso,
  buildEmbeddedInterCss,
  buildBrandCss,
  buildHtmlStyleBlock,
  buildHtmlDocument,
};

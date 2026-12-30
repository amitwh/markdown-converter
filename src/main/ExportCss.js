'use strict';

const fs = require('fs');
const path = require('path');

const SYSTEM_MONOSPACE_FALLBACKS = [
  'Cascadia Mono',
  'SF Mono',
  'Menlo',
  'Monaco',
  'Consolas',
  'DejaVu Sans Mono',
  'Liberation Mono',
  'Courier New',
  'monospace',
];

function toDataUri(filePath) {
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.woff2') return `data:font/woff2;base64,${buf.toString('base64')}`;
  if (ext === '.woff') return `data:font/woff;base64,${buf.toString('base64')}`;
  if (ext === '.otf') return `data:font/otf;base64,${buf.toString('base64')}`;
  return `data:font/ttf;base64,${buf.toString('base64')}`;
}

function formatForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.woff2') return 'woff2';
  if (ext === '.woff') return 'woff';
  if (ext === '.otf') return 'opentype';
  return 'truetype';
}

/**
 * Font stack for exported code/ASCII text: active bundled font first, then the
 * other bundled face, then well-known system monospace fonts and the generic
 * `monospace` keyword.
 */
function monospaceFontStack(family) {
  const families = [];
  if (family) families.push(family);
  for (const name of ['Fira Code', 'JetBrains Mono']) {
    if (!families.includes(name)) families.push(name);
  }
  for (const name of SYSTEM_MONOSPACE_FALLBACKS) {
    if (!families.includes(name)) families.push(name);
  }
  return families
    .map((name) => (name === 'monospace' ? 'monospace' : `'${name.replace(/'/g, "\\'")}'`))
    .join(', ');
}

function build({ activeFontPath, family, weight = 400, ligatures = false }) {
  const features = ligatures ? 'normal' : "'liga' 0, 'calt' 0, 'dlig' 0";
  const faceBlock = activeFontPath
    ? `@font-face {
  font-family: '${family}';
  font-weight: ${weight};
  font-style: normal;
  font-display: swap;
  src: url('${toDataUri(activeFontPath)}') format('${formatForPath(activeFontPath)}');
}
`
    : '';
  const stack = monospaceFontStack(family);

  return `${faceBlock}code, pre, kbd, samp {
  font-family: ${stack};
  font-feature-settings: ${features};
}
pre, code {
  white-space: pre;
  tab-size: 4;
}
`;
}

module.exports = { build, monospaceFontStack };

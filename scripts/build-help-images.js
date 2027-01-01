#!/usr/bin/env node
/**
 * Generates compressed help-centre images for the in-app User Guide window
 * from the README screenshots in docs/screenshots/.
 *
 * Output: assets/help/<name>.webp (packaged via the existing assets/** build
 * pattern). The guide embeds these as data URIs so it stays a self-contained
 * offline window with no network or file-URL access.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'docs', 'screenshots');
const OUT_DIR = path.join(ROOT, 'assets', 'help');

const SOURCES = [
  { src: 'editor-light.png', out: 'editor-light.webp', width: 860 },
  { src: 'ai-chat-light.png', out: 'ai-chat-light.webp', width: 760 },
  { src: 'ai-chat-dark.png', out: 'ai-chat-dark.webp', width: 760 },
  { src: 'preferences.png', out: 'preferences.webp', width: 760 },
  { src: 'batch-jobs.png', out: 'batch-jobs.webp', width: 760 },
  { src: 'template-manager.png', out: 'template-manager.webp', width: 760 },
  { src: 'flowchart.png', out: 'flowchart.webp', width: 760 },
  { src: 'pdf-editor.png', out: 'pdf-editor.webp', width: 760 },
];

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const entry of SOURCES) {
    const from = path.join(SRC_DIR, entry.src);
    if (!fs.existsSync(from)) {
      console.warn(`[help-images] missing ${entry.src} — skipping`);
      continue;
    }
    const to = path.join(OUT_DIR, entry.out);
    await sharp(from)
      .resize({ width: entry.width, withoutEnlargement: true })
      .webp({ quality: 76, effort: 4 })
      .toFile(to);
    const size = fs.statSync(to).size;
    console.log(`[help-images] ${entry.out} (${(size / 1024).toFixed(0)} KB)`);
  }
}

main().catch((error) => {
  console.error('[help-images] failed:', error.message);
  process.exit(1);
});

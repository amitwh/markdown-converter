#!/usr/bin/env node
/**
 * Bundle the main-window renderer for the sandboxed, context-isolated window.
 *
 * The renderer source modules remain CommonJS so Jest can require them
 * directly; esbuild produces a browser IIFE (`src/renderer/app.bundle.js`)
 * with Node built-ins aliased to narrow bridge shims. Also copies the PDF.js
 * worker module beside index.html so the viewer can load it under a strict
 * `script-src 'self'` CSP.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const SHIMS = path.join(SRC, 'renderer', 'shims');

async function build() {
  const outfile = path.join(SRC, 'renderer', 'app.bundle.js');
  await esbuild.build({
    entryPoints: [path.join(SRC, 'renderer.js')],
    outfile,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: ['chrome120'],
    alias: {
      electron: path.join(SHIMS, 'electron.js'),
      fs: path.join(SHIMS, 'fs.js'),
      path: path.join(SHIMS, 'path.js'),
    },
    loader: { '.json': 'json' },
    define: {
      'process.env.NODE_ENV': '"production"',
    },
    logLevel: 'warning',
  });

  const workerSrc = path.join(ROOT, 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.mjs');
  const workerDest = path.join(SRC, 'pdf.worker.mjs');
  if (!fs.existsSync(workerSrc)) {
    throw new Error(`PDF.js worker not found at ${workerSrc}`);
  }
  fs.copyFileSync(workerSrc, workerDest);

  const stat = fs.statSync(outfile);
  console.log(
    `[renderer] wrote ${path.relative(ROOT, outfile)} (${Math.round(stat.size / 1024)} KB)`
  );
  console.log(`[renderer] copied ${path.relative(ROOT, workerDest)}`);
}

build().catch((error) => {
  console.error('[renderer] build failed:', error);
  process.exit(1);
});

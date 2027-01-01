/**
 * Icon Generator for ConcreteInfo PageWeaver
 *
 * Rasterizes the new PageWeaver app-icon master
 * (assets/pageweaver-assets/app-icon.png) into every size the app and its
 * packaging need:
 *
 *   assets/icon.png      512×512   — app icon (electron-builder converts to
 *                                    platform packages from this)
 *   assets/icon@2x.png  1024×1024  — hi-dpi variant
 *   assets/icon.ico                — multi-size Windows icon (16–256)
 *   assets/favicon.png    32×32    — in-app/browser favicon
 *   assets/favicon.ico             — multi-size favicon (16–64)
 *   assets/tray-icon.png  24×24    — system tray
 *   assets/icons/*      16…1024    — multi-size set
 *   assets/pageweaver-assets/favicons/* — brand-kit favicon set
 *
 * assets/logo.png is NOT touched — that is the ConcreteInfo company logo used
 * in the About dialog's "by ConcreteInfo" row.
 */
'use strict';

const sharp = require('sharp');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BRAND_DIR = path.join(ROOT, 'assets', 'pageweaver-assets');
const ASSETS_DIR = path.join(ROOT, 'assets');
const SOURCE = path.join(BRAND_DIR, 'app-icon.png');
const FAVICON_DIR = path.join(BRAND_DIR, 'favicons');

const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024];

function renderBuffer(size) {
  // The master icon is a rounded white tile; contain it on a white square so
  // every platform gets an exact square PNG at the requested size.
  return sharp(SOURCE)
    .resize(size, size, {
      fit: 'contain',
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    })
    .png()
    .toBuffer();
}

async function writePng(size, outPath) {
  const buf = await renderBuffer(size);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buf);
  console.log(`Generated ${path.relative(ROOT, outPath)} (${size}x${size})`);
  return buf;
}

/** Build a valid multi-resolution ICO containing PNG-compressed entries. */
function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  const chunks = [];
  entries.forEach((entry, index) => {
    const w = entry.size >= 256 ? 0 : entry.size;
    const base = index * 16;
    dir.writeUInt8(w, base);
    dir.writeUInt8(w, base + 1);
    dir.writeUInt8(0, base + 2); // palette
    dir.writeUInt8(0, base + 3); // reserved
    dir.writeUInt16LE(1, base + 4); // color planes
    dir.writeUInt16LE(32, base + 6); // bits per pixel
    dir.writeUInt32LE(entry.buffer.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += entry.buffer.length;
    chunks.push(entry.buffer);
  });
  return Buffer.concat([header, dir, ...chunks]);
}

async function writeIco(sizes, outPath) {
  const entries = [];
  for (const size of sizes) {
    entries.push({ size, buffer: await renderBuffer(size) });
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buildIco(entries));
  console.log(`Generated ${path.relative(ROOT, outPath)} (${sizes.join(', ')} px)`);
}

async function main() {
  if (!fs.existsSync(SOURCE)) {
    console.error('Brand source not found:', SOURCE);
    process.exit(1);
  }
  console.log('Generating PageWeaver icons from assets/pageweaver-assets/app-icon.png…');

  await writePng(512, path.join(ASSETS_DIR, 'icon.png'));
  await writePng(1024, path.join(ASSETS_DIR, 'icon@2x.png'));
  await writePng(32, path.join(ASSETS_DIR, 'favicon.png'));
  await writePng(24, path.join(ASSETS_DIR, 'tray-icon.png'));

  const iconsDir = path.join(ASSETS_DIR, 'icons');
  for (const size of ICON_SIZES) {
    await writePng(size, path.join(iconsDir, `${size}x${size}.png`));
  }

  await writeIco([16, 24, 32, 48, 64, 128, 256], path.join(ASSETS_DIR, 'icon.ico'));
  await writeIco([16, 32, 48, 64], path.join(ASSETS_DIR, 'favicon.ico'));

  // Brand-kit favicon set (web/PWA/README usage)
  const favSizes = [
    [16, 'favicon-16x16.png'],
    [32, 'favicon-32x32.png'],
    [48, 'favicon-48x48.png'],
    [64, 'favicon-64x64.png'],
    [180, 'apple-touch-icon.png'],
    [192, 'icon-192.png'],
    [256, 'icon-256.png'],
    [512, 'icon-512.png'],
    [1024, 'icon-1024.png'],
  ];
  for (const [size, name] of favSizes) {
    await writePng(size, path.join(FAVICON_DIR, name));
  }
  await writeIco([16, 32, 48, 64], path.join(FAVICON_DIR, 'favicon.ico'));

  // Derived marketing rasters from the new logo master.
  const logoSource = path.join(BRAND_DIR, 'logo-horizontal.png');
  if (fs.existsSync(logoSource)) {
    await sharp(logoSource)
      .jpeg({ quality: 92, chromaSubsampling: '4:4:4' })
      .toFile(path.join(BRAND_DIR, 'logo-horizontal.jpg'));
    await sharp(logoSource)
      .resize({ width: 1200, withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toFile(path.join(BRAND_DIR, 'logo-horizontal-1600w.jpg'));
    const logoBuf = await sharp(logoSource)
      .resize({ width: 1000, withoutEnlargement: true })
      .png()
      .toBuffer();
    await sharp({
      create: { width: 1200, height: 630, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .composite([{ input: logoBuf, gravity: 'center' }])
      .jpeg({ quality: 90 })
      .toFile(path.join(BRAND_DIR, 'og-social-preview-1200x630.jpg'));
    console.log('Generated logo JPG, web JPG and social preview');
  }

  console.log('\nIcon generation complete!');
}

main().catch((error) => {
  console.error('Error generating icons:', error);
  process.exit(1);
});

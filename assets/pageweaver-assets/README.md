# ConcreteInfo PageWeaver — Brand Assets

Visual identity for [PageWeaver](https://github.com/amitwh/pageweaver): a cross-platform Markdown studio, AI writing workspace, PDF toolkit and universal document converter — **Write. Shape. Transform.** — *A ConcreteInfo product*.

## Concept

The mark is a bold **P** whose counter carries document lines (the "page") and whose right stroke weaves into a flowing orange-orange-to-red ribbon (the "weaver"), backed by layered gray page folds. It sits on a rounded white tile in the app icon and pairs with the ConcreteInfo® PageWeaver wordmark and **Write. Shape. Transform.** tagline in the horizontal logo.

Palette: charcoal `#231F20` / gray folds, ConcreteInfo orange `#E5461F` → `#C93A18` (flame ribbon), white tile.

## Files

### App icon

| File | Use it for |
| --- | --- |
| `app-icon.png` | **Master app icon** (rounded white tile with P/weave mark). `scripts/generate-icons.js` rasterizes it to all platform sizes. |
| `../icon.png` (512), `../icon@2x.png` (1024), `../icon.ico`, `../favicon.ico`, `../favicon.png`, `../tray-icon.png`, `../icons/*` | Generated app/packaging icons used by Electron and electron-builder. |

### Logo (wordmark)

| File | Use it for |
| --- | --- |
| `logo-horizontal.png` | Primary horizontal logo: ConcreteInfo® PageWeaver + Write. Shape. Transform. (README hero, docs). |
| `logo-horizontal.jpg` / `logo-horizontal-1600w.jpg` | Raster JPEG variants for web/press use. |

### Favicons (rasterized from `app-icon.png`)

In the `favicons/` directory: `favicon.ico` (16/32/48/64 embedded), `favicon-16x16.png`, `favicon-32x32.png`, `favicon-48x48.png`, `favicon-64x64.png`, `apple-touch-icon.png` (180), `icon-192.png`, `icon-256.png`, `icon-512.png`, `icon-1024.png`.

### Social preview

| File | Use it for |
| --- | --- |
| `og-social-preview-1200x630.jpg` | GitHub social preview and Open Graph/Twitter cards. |

## Usage in the repo

- App header, Welcome page and About dialog use the generated PageWeaver app icon (`assets/icon.png`), with the ConcreteInfo company logo (`assets/logo.png`) in the About "by ConcreteInfo" row.
- README uses `logo-horizontal.png`.
- `src/index.html` links the PageWeaver favicon set from `favicons/`.
- Regenerate every icon after changing `app-icon.png` with `npm run generate-icons`.

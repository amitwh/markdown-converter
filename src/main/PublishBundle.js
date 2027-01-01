'use strict';

/**
 * Publish targets for the v5 desktop shell: a self-contained HTML bundle and
 * GitHub Gist publishing.
 *
 * Every function is pure (or explicitly injectable) so it can be unit tested
 * without touching the disk or the network: `fs`, `path` and `fetch` are
 * injected by callers/tests.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_DOCUMENT_TITLE = 'Exported Document';
const DEFAULT_MAX_ASSET_BYTES = 5 * 1024 * 1024;
const GITHUB_API_BASE = 'https://api.github.com';
const ERROR_DETAIL_MAX = 300;

const DEFAULT_CSS = `* {
  box-sizing: border-box;
}

body {
  margin: 0;
  padding: 32px 20px;
  background: #fafbfc;
  color: #292524;
  font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  font-size: 15px;
  line-height: 1.6;
}

img {
  max-width: 100%;
  height: auto;
}

.ci-publish-footer {
  max-width: 860px;
  margin: 24px auto 0;
  font-size: 12px;
  color: #78716c;
}`;

const IMAGE_MIME_TYPES = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
});

const IMG_TAG_PATTERN = /<img\b[^>]*>/gi;
const SRC_ATTR_PATTERN = /(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
const CSS_URL_PATTERN = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi;

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeStyleContent(value) {
  return String(value === null || value === undefined ? '' : value).replace(
    /<\/style/gi,
    '<\\/style'
  );
}

function structuredError(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}

function describeError(err) {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err;
  if (typeof err.message === 'string' && err.message !== '') return err.message;
  return 'Unknown error';
}

function truncateText(value, maxLength) {
  const text = String(value === null || value === undefined ? '' : value);
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 3)}...`;
}

function sanitizeSecret(value, secret) {
  let text = String(value === null || value === undefined ? '' : value);
  if (typeof secret === 'string' && secret !== '') {
    text = text.split(secret).join('[REDACTED]');
  }
  return text;
}

function isCompleteDocument(html) {
  const trimmed = String(html === null || html === undefined ? '' : html).trimStart();
  return /^<!doctype\b/i.test(trimmed) || /^<html\b/i.test(trimmed);
}

function resolveAsset(src, ctx) {
  const raw = String(src === null || src === undefined ? '' : src).trim();
  if (raw === '' || raw.startsWith('//') || raw.startsWith('#')) return null;

  let localPath = raw;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(raw);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    const isWindowsDrive = schemeMatch[1].length === 1 && /^[a-zA-Z]:[\\/]/.test(raw);
    if (scheme === 'file') {
      localPath = raw.replace(/^file:\/\//i, '');
      if (/^localhost\//i.test(localPath)) localPath = localPath.slice('localhost'.length);
      if (/^\/[a-zA-Z]:\//.test(localPath)) localPath = localPath.slice(1);
    } else if (!isWindowsDrive) {
      // http(s), data, blob, mailto, ... are left untouched.
      return null;
    }
  }

  const withoutSuffix = localPath.split('#')[0].split('?')[0];
  let decodedPath = withoutSuffix;
  try {
    decodedPath = decodeURIComponent(withoutSuffix);
  } catch {
    // Keep the undecoded path; the fs read will report whether it exists.
  }
  if (decodedPath === '') return null;

  const resolved = ctx.pathImpl.resolve(ctx.baseDir || process.cwd(), decodedPath);
  const ext = ctx.pathImpl.extname(resolved).toLowerCase();
  const mime = IMAGE_MIME_TYPES[ext];
  if (!mime) return null;

  const cached = ctx.cache.get(resolved);
  if (cached) {
    return cached.dataUri || null;
  }

  let bytes;
  try {
    const data = ctx.fsImpl.readFileSync(resolved);
    if (Buffer.isBuffer(data)) bytes = data;
    else if (typeof data === 'string') bytes = Buffer.from(data, 'utf8');
    else bytes = Buffer.from(data);
  } catch {
    ctx.cache.set(resolved, { dataUri: null });
    ctx.warnings.push(`Could not read asset: ${raw}`);
    return null;
  }

  if (bytes.length > ctx.maxAssetBytes) {
    ctx.cache.set(resolved, { dataUri: null });
    ctx.warnings.push(`Asset exceeds size limit (${ctx.maxAssetBytes} bytes): ${raw}`);
    return null;
  }

  const dataUri = `data:${mime};base64,${bytes.toString('base64')}`;
  ctx.cache.set(resolved, { dataUri });
  ctx.assetsInlined += 1;
  return dataUri;
}

function inlineHtmlImages(html, ctx) {
  return html.replace(IMG_TAG_PATTERN, (tag) =>
    tag.replace(SRC_ATTR_PATTERN, (match, prefix, doubleQuoted, singleQuoted, unquoted) => {
      const value =
        doubleQuoted !== undefined
          ? doubleQuoted
          : singleQuoted !== undefined
            ? singleQuoted
            : unquoted;
      const dataUri = resolveAsset(value, ctx);
      if (!dataUri) return match;
      const quote = singleQuoted !== undefined ? "'" : '"';
      return `${prefix}${quote}${dataUri}${quote}`;
    })
  );
}

function inlineCssUrls(css, ctx) {
  return css.replace(CSS_URL_PATTERN, (match, doubleQuoted, singleQuoted, unquoted) => {
    const value =
      doubleQuoted !== undefined
        ? doubleQuoted
        : singleQuoted !== undefined
          ? singleQuoted
          : unquoted;
    const dataUri = resolveAsset(value, ctx);
    if (!dataUri) return match;
    return `url("${dataUri}")`;
  });
}

function buildStandaloneDocument({ title, description, cssText, bodyHtml }) {
  const descriptionMeta = description
    ? `  <meta name="description" content="${escapeHtml(description)}">\n`
    : '';
  const styleBlock =
    cssText.trim() !== '' ? `  <style>\n${escapeStyleContent(cssText)}\n  </style>\n` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
${descriptionMeta}  <meta name="generator" content="ConcreteInfo MarkdownConverter">
${styleBlock}</head>
<body>
${bodyHtml}
  <footer class="ci-publish-footer">ConcreteInfo · MarkdownConverter</footer>
</body>
</html>
`;
}

function enhanceCompleteDocument({ html: doc, title, description, css }) {
  let output = doc.replace(/^\s+/, '');
  if (!/^<!doctype\b/i.test(output)) {
    output = `<!DOCTYPE html>\n${output}`;
  }

  output = output.replace(/<html\b([^>]*)>/i, (match, attrs) => {
    if (/\blang\s*=/i.test(attrs)) return match;
    const cleanAttrs = attrs.trim();
    return cleanAttrs ? `<html lang="en" ${cleanAttrs}>` : '<html lang="en">';
  });

  const additions = [];
  if (!/<meta\b[^>]*\bcharset\s*=/i.test(output)) {
    additions.push('  <meta charset="UTF-8">');
  }
  if (!/<meta\b[^>]*\bname\s*=\s*["']?viewport\b/i.test(output)) {
    additions.push('  <meta name="viewport" content="width=device-width, initial-scale=1.0">');
  }
  if (!/<title\b/i.test(output)) {
    additions.push(`  <title>${escapeHtml(title)}</title>`);
  }
  if (description && !/<meta\b[^>]*\bname\s*=\s*["']?description\b/i.test(output)) {
    additions.push(`  <meta name="description" content="${escapeHtml(description)}">`);
  }
  if (!/<meta\b[^>]*\bname\s*=\s*["']?generator\b/i.test(output)) {
    additions.push('  <meta name="generator" content="ConcreteInfo MarkdownConverter">');
  }

  const hasExistingStyles =
    /<style\b/i.test(output) || /<link\b[^>]*\brel\s*=\s*["']?stylesheet\b/i.test(output);
  const cssSections = [];
  if (!hasExistingStyles) cssSections.push(DEFAULT_CSS);
  if (css.trim() !== '') cssSections.push(css);
  const injectedCss = cssSections.join('\n\n');
  if (injectedCss.trim() !== '') {
    additions.push(`  <style>\n${escapeStyleContent(injectedCss)}\n  </style>`);
  }

  if (additions.length === 0) return output;

  const snippet = additions.join('\n');
  if (/<\/head\s*>/i.test(output)) {
    return output.replace(/<\/head\s*>/i, (match) => `${snippet}\n${match}`);
  }
  if (/<head\b[^>]*>/i.test(output)) {
    return output.replace(/<head\b[^>]*>/i, (match) => `${match}\n${snippet}`);
  }
  if (/<html\b[^>]*>/i.test(output)) {
    return output.replace(/<html\b[^>]*>/i, (match) => `${match}\n<head>\n${snippet}\n</head>`);
  }
  const doctypeMatch = /<!doctype[^>]*>/i.exec(output);
  if (doctypeMatch) {
    const index = doctypeMatch.index + doctypeMatch[0].length;
    return `${output.slice(0, index)}\n<head>\n${snippet}\n</head>${output.slice(index)}`;
  }
  return `<head>\n${snippet}\n</head>\n${output}`;
}

/**
 * Build a standalone HTML publish bundle.
 *
 * - Fragment `html` is wrapped in a full document (`<!DOCTYPE html>`,
 *   `<html lang="en">`, head, body) with ConcreteInfo-friendly defaults
 *   followed by the supplied CSS (so supplied CSS always wins).
 * - Complete-document `html` (starts with `<!DOCTYPE` or `<html`) keeps its
 *   structure; missing head metadata, a title, and the supplied CSS are
 *   injected before `</head>`.
 * - When `inlineAssets` is true, local `<img src>` images and CSS `url(...)`
 *   images are embedded as data URIs, deduplicated per resolved path, and
 *   capped at `maxAssetBytes`. Remote/data URLs are untouched; unreadable or
 *   oversized assets are left as-is and reported in `warnings`.
 * - `markdown` is used only as a fallback body when `html` is empty.
 */
function buildPublishBundle({
  title = DEFAULT_DOCUMENT_TITLE,
  html = '',
  css = '',
  markdown = '',
  description = '',
  baseDir = '',
  fsImpl = fs,
  pathImpl = path,
  inlineAssets = true,
  maxAssetBytes = DEFAULT_MAX_ASSET_BYTES,
} = {}) {
  const rawTitle =
    title === null || title === undefined || String(title).trim() === ''
      ? DEFAULT_DOCUMENT_TITLE
      : String(title);
  const rawDescription =
    description === null || description === undefined ? '' : String(description).trim();
  const suppliedHtml = html === null || html === undefined ? '' : String(html);
  const suppliedCss = css === null || css === undefined ? '' : String(css);
  const markdownSource = markdown === null || markdown === undefined ? '' : String(markdown);

  const assetContext = {
    fsImpl,
    pathImpl,
    baseDir: typeof baseDir === 'string' ? baseDir : '',
    maxAssetBytes:
      typeof maxAssetBytes === 'number' && Number.isFinite(maxAssetBytes) && maxAssetBytes >= 0
        ? maxAssetBytes
        : DEFAULT_MAX_ASSET_BYTES,
    cache: new Map(),
    warnings: [],
    assetsInlined: 0,
  };

  const inlineActive = Boolean(inlineAssets);
  const processedHtml = inlineActive ? inlineHtmlImages(suppliedHtml, assetContext) : suppliedHtml;
  const processedCss = inlineActive ? inlineCssUrls(suppliedCss, assetContext) : suppliedCss;

  let outputHtml;
  if (isCompleteDocument(processedHtml)) {
    outputHtml = enhanceCompleteDocument({
      html: processedHtml,
      title: rawTitle,
      description: rawDescription,
      css: processedCss,
    });
  } else {
    let bodyContent = processedHtml;
    if (bodyContent.trim() === '' && markdownSource.trim() !== '') {
      bodyContent = `<pre class="ci-markdown-source">${escapeHtml(markdownSource)}</pre>`;
    }
    const cssSections = [DEFAULT_CSS];
    if (processedCss.trim() !== '') cssSections.push(processedCss);
    outputHtml = buildStandaloneDocument({
      title: rawTitle,
      description: rawDescription,
      cssText: cssSections.join('\n\n'),
      bodyHtml: bodyContent,
    });
  }

  return {
    html: outputHtml,
    warnings: assetContext.warnings,
    assetsInlined: assetContext.assetsInlined,
  };
}

function validatePublishFilename(filename, pathImpl) {
  if (typeof filename !== 'string' || filename === '') {
    throw structuredError(
      'INVALID_FILENAME',
      'Publish filename must be a non-empty .html filename'
    );
  }
  if (filename !== filename.trim()) {
    throw structuredError(
      'INVALID_FILENAME',
      'Publish filename must not have leading or trailing whitespace'
    );
  }
  if (/[\u0000-\u001f\u007f\\/]/.test(filename)) {
    throw structuredError(
      'INVALID_FILENAME',
      'Publish filename must be a plain basename without path separators'
    );
  }
  if (filename === '.' || filename === '..' || pathImpl.basename(filename) !== filename) {
    throw structuredError(
      'INVALID_FILENAME',
      'Publish filename must be a plain basename without traversal'
    );
  }
  if (!/\.html$/i.test(filename)) {
    throw structuredError('INVALID_FILENAME', 'Publish filename must end with .html');
  }
  const stem = filename.slice(0, -5);
  if (stem === '' || /^\.+$/.test(stem)) {
    throw structuredError('INVALID_FILENAME', 'Publish filename must include a name before .html');
  }
}

/**
 * Build and write a publish bundle as `<outputDir>/<filename>`.
 *
 * `filename` must be a plain `.html` basename (no separators or traversal).
 * Validation failures throw an Error with `code: 'INVALID_FILENAME'` or
 * `'INVALID_OUTPUT_DIR'`; filesystem failures throw `code: 'WRITE_FAILED'`.
 */
function writePublishBundle(outputDir, bundleInput = {}, { fsImpl = fs, pathImpl = path } = {}) {
  if (typeof outputDir !== 'string' || outputDir.trim() === '') {
    throw structuredError('INVALID_OUTPUT_DIR', 'Output directory must be a non-empty path');
  }

  const input = bundleInput && typeof bundleInput === 'object' ? bundleInput : {};
  const { filename = 'index.html', ...bundleFields } = input;
  validatePublishFilename(filename, pathImpl);

  const bundle = buildPublishBundle({
    ...bundleFields,
    fsImpl: bundleFields.fsImpl || fsImpl,
    pathImpl: bundleFields.pathImpl || pathImpl,
  });

  let outputPath;
  try {
    const resolvedDir = pathImpl.resolve(outputDir);
    fsImpl.mkdirSync(resolvedDir, { recursive: true });
    outputPath = pathImpl.join(resolvedDir, filename);
    fsImpl.writeFileSync(outputPath, bundle.html, 'utf8');
  } catch (err) {
    throw structuredError(
      'WRITE_FAILED',
      `Failed to write publish bundle: ${describeError(err)}`,
      err
    );
  }

  return {
    success: true,
    outputPath,
    warnings: bundle.warnings,
    assetsInlined: bundle.assetsInlined,
  };
}

/**
 * Publish Markdown/HTML content as a GitHub Gist.
 *
 * Returns `{ success: true, id, htmlUrl, rawUrl }` on success or
 * `{ success: false, error }` on validation, HTTP or network failures. The
 * token is never logged and is redacted from any error string.
 */
async function publishToGitHubGist({
  token,
  filename = 'document.md',
  content,
  description = '',
  isPublic = false,
  fetchImpl = globalThis.fetch,
  apiBase = GITHUB_API_BASE,
} = {}) {
  if (typeof token !== 'string' || token.trim() === '') {
    return { success: false, error: 'A GitHub token is required' };
  }
  if (typeof content !== 'string' || content.trim() === '') {
    return { success: false, error: 'Document content is required' };
  }
  if (typeof filename !== 'string' || filename.trim() === '') {
    return { success: false, error: 'A filename is required' };
  }
  if (typeof fetchImpl !== 'function') {
    return { success: false, error: 'A fetch implementation is required' };
  }

  const secret = token.trim();
  const base =
    typeof apiBase === 'string' && apiBase.trim() !== ''
      ? apiBase.trim().replace(/\/+$/, '')
      : GITHUB_API_BASE;
  const payload = {
    description: typeof description === 'string' ? description : '',
    public: Boolean(isPublic),
    files: { [filename]: { content } },
  };

  let response;
  try {
    response = await fetchImpl(`${base}/gists`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secret}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'MarkdownConverter',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    const detail = sanitizeSecret(`GitHub Gist request failed: ${describeError(err)}`, secret);
    return { success: false, error: truncateText(detail, ERROR_DETAIL_MAX) };
  }

  if (!response || typeof response !== 'object') {
    return { success: false, error: 'GitHub Gist request failed: no response' };
  }

  const status = typeof response.status === 'number' ? response.status : 'unknown';
  const isOk =
    typeof response.ok === 'boolean'
      ? response.ok
      : typeof response.status === 'number' && response.status >= 200 && response.status < 300;

  if (!isOk) {
    let detail = '';
    if (typeof response.text === 'function') {
      try {
        const text = await response.text();
        if (typeof text === 'string' && text.trim() !== '') {
          try {
            const parsed = JSON.parse(text);
            detail = parsed && typeof parsed.message === 'string' ? parsed.message : text;
          } catch {
            detail = text;
          }
        }
      } catch {
        // Unreadable body — fall back to json()/status text below.
      }
    }
    if (detail === '' && typeof response.json === 'function') {
      try {
        const parsed = await response.json();
        if (parsed && typeof parsed.message === 'string') detail = parsed.message;
      } catch {
        // Ignore malformed error payloads.
      }
    }
    if (detail === '') {
      detail =
        typeof response.statusText === 'string' && response.statusText !== ''
          ? response.statusText
          : `HTTP ${status}`;
    }
    const safeDetail = truncateText(sanitizeSecret(String(detail), secret), ERROR_DETAIL_MAX);
    return {
      success: false,
      error: `GitHub Gist publish failed (HTTP ${status}): ${safeDetail}`,
    };
  }

  let data = null;
  if (typeof response.json === 'function') {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  }
  if (!data || typeof data !== 'object') {
    return { success: false, error: 'GitHub Gist publish failed: invalid response payload' };
  }

  const files = data.files && typeof data.files === 'object' ? data.files : null;
  const fileEntry =
    files && files[filename] && typeof files[filename] === 'object' ? files[filename] : null;
  return {
    success: true,
    id: data.id === undefined ? null : data.id,
    htmlUrl: typeof data.html_url === 'string' ? data.html_url : null,
    rawUrl: fileEntry && typeof fileEntry.raw_url === 'string' ? fileEntry.raw_url : null,
  };
}

/**
 * Publish targets offered by the app. Returns a fresh array on every call.
 */
function getAvailablePublishTargets() {
  return [
    { id: 'bundle', label: 'Self-contained HTML bundle', requiresToken: false },
    { id: 'gist', label: 'GitHub Gist', requiresToken: true },
  ];
}

module.exports = {
  buildPublishBundle,
  writePublishBundle,
  publishToGitHubGist,
  getAvailablePublishTargets,
};

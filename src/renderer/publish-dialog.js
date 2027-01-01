/**
 * Publish dialog (v5, M4.2).
 *
 * A single reusable CAMS2 modal (`#publish-dialog`) with two publish targets:
 * a self-contained HTML bundle written through `publish:save-bundle`, and a
 * token-gated GitHub Gist published through `publish:gist`. The host supplies
 * `getDocument`, `invoke`, optional `notify` and `copyText` adapters.
 *
 * The Gist token is kept only in the password input, is cleared after every
 * request and on close, and is redacted from any error text shown or notified.
 *
 * @module publish-dialog
 */

const DEFAULT_TITLE = 'Untitled';
const DEFAULT_FILENAME = 'document.md';
const DEFAULT_LOAD_ERROR = 'Could not read the current document.';
const DEFAULT_BUNDLE_ERROR = 'Could not export the publish bundle.';
const DEFAULT_GIST_ERROR = 'Could not publish the Gist.';
const DEFAULT_OPEN_ERROR = 'Could not open the Gist in the browser.';
const DEFAULT_COPY_ERROR = 'Could not copy the Gist URL.';
const DEFAULT_INVOKE_ERROR = 'Publishing is not available in this environment.';
const GIST_TOKEN_PLACEHOLDER = 'GitHub token with gist scope (or leave blank to use GITHUB_TOKEN)';
const GIST_EXTENSIONS = ['.markdown', '.md', '.html', '.txt'];
const GIST_FORMATS = ['markdown', 'html'];
const GIST_VISIBILITIES = ['secret', 'public'];

let modalEl = null;
let modalManager = null;
let els = null;
let currentDeps = null;

const state = {
  open: false,
  settled: true,
  resolve: null,
  session: 0,
  loading: false,
  busy: false,
  anySuccess: false,
  doc: createEmptyDocument(),
  lastResult: null,
};

function createEmptyDocument() {
  return {
    title: DEFAULT_TITLE,
    markdown: '',
    html: '',
    css: '',
    baseDir: '',
    filename: DEFAULT_FILENAME,
  };
}

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function isThenable(value) {
  return Boolean(
    value &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof value.then === 'function'
  );
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  return {
    getDocument: typeof safe.getDocument === 'function' ? safe.getDocument : () => ({}),
    invoke:
      typeof safe.invoke === 'function'
        ? safe.invoke
        : () => Promise.reject(new Error(DEFAULT_INVOKE_ERROR)),
    notify: typeof safe.notify === 'function' ? safe.notify : null,
    copyText: typeof safe.copyText === 'function' ? safe.copyText : null,
  };
}

function toText(value) {
  return typeof value === 'string' ? value : '';
}

function isSafeDefaultFilename(filename) {
  if (!filename) return false;
  if (/[\u0000-\u001f\u007f\\/]/.test(filename)) return false;
  if (filename === '.' || filename === '..' || filename.includes('..')) return false;
  return true;
}

function normalizeDocument(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const title = toText(data.title).replace(/\s+/g, ' ').trim();
  const rawFilename = toText(data.filename).trim();
  const filename = isSafeDefaultFilename(rawFilename) ? rawFilename : DEFAULT_FILENAME;
  return {
    title: title || DEFAULT_TITLE,
    markdown: toText(data.markdown),
    html: toText(data.html),
    css: toText(data.css),
    baseDir: toText(data.baseDir).trim(),
    filename,
  };
}

function extractErrorText(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value.message === 'string') {
    return value.message;
  }
  return '';
}

function collectSecrets(extra = []) {
  const secrets = [];
  const add = (value) => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (trimmed) {
      if (!secrets.includes(trimmed)) secrets.push(trimmed);
      if (value !== trimmed && !secrets.includes(value)) secrets.push(value);
    }
  };
  for (const value of extra) add(value);
  if (els && els.gistToken) add(els.gistToken.value);
  return secrets;
}

function redactSecrets(text, secrets = []) {
  let cleaned = text;
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.trim() === '') continue;
    cleaned = cleaned.split(secret).join('[redacted]');
  }
  return cleaned;
}

function sanitizeError(value, fallback, secrets = []) {
  const raw = extractErrorText(value);
  if (!raw) return fallback;
  const cleaned = redactSecrets(raw, secrets).replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 300) : fallback;
}

function sanitizeWarning(value, secrets = []) {
  if (typeof value !== 'string') return '';
  const cleaned = redactSecrets(value, secrets).replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 300);
}

function notify(message, type) {
  if (!currentDeps || typeof currentDeps.notify !== 'function') return;
  try {
    const result = currentDeps.notify(message, type);
    if (isThenable(result)) Promise.resolve(result).catch(() => {});
  } catch {
    // Notification is best-effort only.
  }
}

function isCurrent(session) {
  return Boolean(state.open && !state.settled && session === state.session);
}

function clearStatus() {
  if (!els || !els.status) return;
  els.status.textContent = '';
  els.status.classList.remove(
    'publish-status--info',
    'publish-status--success',
    'publish-status--error'
  );
  els.status.classList.add('hidden');
  els.status.setAttribute('role', 'status');
  els.status.setAttribute('aria-live', 'polite');
}

function showStatus(message, type = 'info', options = {}) {
  if (!els || !els.status) return;
  const status = els.status;
  const text = typeof message === 'string' ? message : '';
  const rawWarnings = Array.isArray(options.warnings) ? options.warnings : [];
  const warnings = rawWarnings.filter((w) => typeof w === 'string' && w.trim() !== '');
  const hasAssets =
    typeof options.assets === 'number' && Number.isFinite(options.assets) && options.assets >= 0;
  const assets = hasAssets ? Math.floor(options.assets) : 0;

  status.textContent = '';
  status.classList.remove(
    'hidden',
    'publish-status--info',
    'publish-status--success',
    'publish-status--error'
  );
  if (text === '' && warnings.length === 0 && !hasAssets) {
    clearStatus();
    return;
  }

  status.classList.add(`publish-status--${type}`);
  const isError = type === 'error';
  status.setAttribute('role', isError ? 'alert' : 'status');
  status.setAttribute('aria-live', isError ? 'assertive' : 'polite');

  if (text !== '') {
    const messageEl = document.createElement('div');
    messageEl.className = 'publish-status-message';
    messageEl.textContent = text;
    status.appendChild(messageEl);
  }
  if (hasAssets) {
    const meta = document.createElement('div');
    meta.className = 'publish-status-meta';
    meta.textContent = `${assets} local asset(s) inlined`;
    status.appendChild(meta);
  }
  if (warnings.length > 0) {
    const meta = document.createElement('div');
    meta.className = 'publish-status-meta';
    meta.textContent = `Warnings (${warnings.length}):`;
    status.appendChild(meta);
    const list = document.createElement('ul');
    list.className = 'publish-warnings';
    for (const warning of warnings) {
      const item = document.createElement('li');
      item.textContent = warning;
      list.appendChild(item);
    }
    status.appendChild(list);
  }
  if (text !== '' && (type === 'success' || type === 'error')) {
    notify(text, type);
  }
}

function clearTokenInput() {
  if (els && els.gistToken) els.gistToken.value = '';
}

function readTitle() {
  if (!els || !els.title) return DEFAULT_TITLE;
  const value = String(els.title.value || '')
    .replace(/\s+/g, ' ')
    .trim();
  return value || DEFAULT_TITLE;
}

function readDescription() {
  if (!els || !els.description) return '';
  return String(els.description.value || '').trim();
}

function updateControls() {
  if (!els) return;
  const locked = Boolean(state.loading || state.busy);
  for (const control of els.controls) {
    if (control) control.disabled = locked;
  }
  const hasResult = Boolean(state.lastResult);
  if (els.openGist) els.openGist.disabled = locked || !hasResult;
  if (els.copyGistUrl) els.copyGistUrl.disabled = locked || !hasResult;
}

function setGistResultVisible(visible) {
  if (!els) return;
  if (els.gistResult) els.gistResult.classList.toggle('hidden', !visible);
  if (els.openGist) els.openGist.classList.toggle('hidden', !visible);
  if (els.copyGistUrl) els.copyGistUrl.classList.toggle('hidden', !visible);
}

function updateGistContentHint() {
  if (!els || !els.gistContentHint) return;
  const format = els.gistFormat && els.gistFormat.value === 'html' ? 'html' : 'markdown';
  const content = format === 'html' ? state.doc.html : state.doc.markdown;
  const count = content.length;
  if (count === 0) {
    els.gistContentHint.textContent =
      format === 'html'
        ? 'HTML content is empty for this document.'
        : 'Markdown content is empty for this document.';
    return;
  }
  const formatted = count.toLocaleString('en-IN');
  els.gistContentHint.textContent =
    format === 'html'
      ? `Using rendered HTML (${formatted} characters).`
      : `Using Markdown source (${formatted} characters).`;
}

function focusTitle() {
  if (!els || !els.title || els.title.disabled) return;
  if (typeof els.title.focus === 'function') els.title.focus();
}

function applyDocument(raw) {
  state.doc = normalizeDocument(raw);
  if (!els) return;
  els.title.value = state.doc.title;
  els.description.value = '';
  els.gistFilename.value = state.doc.filename;
  els.gistFormat.value = GIST_FORMATS[0];
  els.gistVisibility.value = GIST_VISIBILITIES[0];
  state.lastResult = null;
  setGistResultVisible(false);
  updateGistContentHint();
}

function handleDocumentError(err, session) {
  if (!isCurrent(session)) return;
  state.loading = false;
  const secrets = collectSecrets();
  applyDocument({});
  updateControls();
  showStatus(sanitizeError(err, DEFAULT_LOAD_ERROR, secrets), 'error');
  focusTitle();
}

function loadDocument(session) {
  if (!currentDeps) return;
  let raw;
  try {
    raw = currentDeps.getDocument();
  } catch (err) {
    handleDocumentError(err, session);
    return;
  }
  if (isThenable(raw)) {
    updateControls();
    showStatus('Loading document…', 'info');
    Promise.resolve(raw).then(
      (value) => {
        if (!isCurrent(session)) return;
        state.loading = false;
        applyDocument(value);
        updateControls();
        clearStatus();
        focusTitle();
      },
      (err) => {
        handleDocumentError(err, session);
      }
    );
    return;
  }
  state.loading = false;
  applyDocument(raw);
  updateControls();
  focusTitle();
}

function normalizeHttpUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  return trimmed;
}

function validateGistFilename(rawFilename) {
  const filename = typeof rawFilename === 'string' ? rawFilename.trim() : '';
  if (!filename) return 'A gist filename is required.';
  if (/[\u0000-\u001f\u007f]/.test(filename)) {
    return 'Filename contains unsupported control characters.';
  }
  if (/[\\/]/.test(filename)) {
    return 'Filename must be a plain basename without path separators.';
  }
  if (filename === '.' || filename === '..' || filename.includes('..')) {
    return 'Filename must not contain path traversal (..).';
  }
  const lower = filename.toLowerCase();
  const extension = GIST_EXTENSIONS.find((ext) => lower.endsWith(ext));
  if (!extension) {
    return 'Filename must end with .md, .markdown, .html, or .txt.';
  }
  const stem = filename.slice(0, filename.length - extension.length);
  if (!stem || /^\.+$/.test(stem)) {
    return 'Filename must include a name before the extension.';
  }
  return '';
}

async function handleExportBundle() {
  if (!state.open || state.busy || state.loading || !currentDeps) return;
  const session = state.session;
  const secrets = collectSecrets();
  const payload = {
    title: readTitle(),
    html: state.doc.html,
    css: state.doc.css,
    markdown: state.doc.markdown,
    description: readDescription(),
    baseDir: state.doc.baseDir,
  };

  state.busy = true;
  updateControls();
  showStatus('Building self-contained HTML bundle…', 'info');

  let result;
  try {
    result = await Promise.resolve(currentDeps.invoke('publish:save-bundle', payload));
  } catch (err) {
    if (!isCurrent(session)) return;
    state.busy = false;
    updateControls();
    showStatus(sanitizeError(err, DEFAULT_BUNDLE_ERROR, secrets), 'error');
    return;
  }
  if (!isCurrent(session)) return;

  state.busy = false;
  updateControls();

  if (result && result.success === true) {
    state.anySuccess = true;
    const outputPath = typeof result.outputPath === 'string' ? result.outputPath.trim() : '';
    const warnings = (Array.isArray(result.warnings) ? result.warnings : [])
      .map((warning) => sanitizeWarning(warning, secrets))
      .filter(Boolean);
    const hasAssetValue =
      result.assetsInlined !== undefined &&
      result.assetsInlined !== null &&
      result.assetsInlined !== '';
    const rawAssets = hasAssetValue ? Number(result.assetsInlined) : NaN;
    const assets = Number.isFinite(rawAssets) && rawAssets >= 0 ? Math.floor(rawAssets) : undefined;
    showStatus(outputPath ? `Exported to ${outputPath}` : 'Exported HTML bundle.', 'success', {
      warnings,
      assets,
    });
    return;
  }

  if (result && result.canceled === true) {
    showStatus('Export canceled.', 'info');
    return;
  }

  showStatus(sanitizeError(result && result.error, DEFAULT_BUNDLE_ERROR, secrets), 'error');
}

async function handlePublishGist() {
  if (!state.open || state.busy || state.loading || !currentDeps) return;
  const session = state.session;
  const filename = String(els.gistFilename.value || '').trim();
  const filenameError = validateGistFilename(filename);
  if (filenameError) {
    showStatus(filenameError, 'error');
    return;
  }

  const format = els.gistFormat.value === 'html' ? 'html' : 'markdown';
  const content = format === 'html' ? state.doc.html : state.doc.markdown;
  if (content.trim() === '') {
    showStatus(
      format === 'html'
        ? 'No rendered HTML is available for this document — switch to Markdown or wait for the preview to render.'
        : 'Document content is empty — nothing to publish.',
      'error'
    );
    return;
  }

  const rawToken = els.gistToken.value;
  const token = rawToken.trim();
  const secrets = collectSecrets([rawToken]);
  const isPublic = els.gistVisibility.value === 'public';
  const payload = {
    token,
    filename,
    content,
    description: readDescription() || readTitle(),
    isPublic,
  };

  state.busy = true;
  state.lastResult = null;
  setGistResultVisible(false);
  updateControls();
  showStatus('Publishing to GitHub Gist…', 'info');

  let result;
  try {
    result = await Promise.resolve(currentDeps.invoke('publish:gist', payload));
  } catch (err) {
    if (!isCurrent(session)) return;
    state.busy = false;
    clearTokenInput();
    updateControls();
    showStatus(sanitizeError(err, DEFAULT_GIST_ERROR, secrets), 'error');
    return;
  }
  if (!isCurrent(session)) return;

  state.busy = false;
  clearTokenInput();

  if (result && result.success === true) {
    const htmlUrl = typeof result.htmlUrl === 'string' ? result.htmlUrl.trim() : '';
    const rawUrl = typeof result.rawUrl === 'string' ? result.rawUrl.trim() : '';
    state.anySuccess = true;
    state.lastResult = { htmlUrl, rawUrl };
    setGistResultVisible(true);
    updateControls();
    showStatus('Published to GitHub Gist.', 'success');
    return;
  }

  updateControls();
  showStatus(sanitizeError(result && result.error, DEFAULT_GIST_ERROR, secrets), 'error');
}

function handleOpenGist() {
  if (!state.open || !state.lastResult) return;
  const url = normalizeHttpUrl(state.lastResult.htmlUrl);
  if (!url) {
    showStatus('The Gist URL is missing or is not a valid http(s) link.', 'error');
    return;
  }
  const session = state.session;
  const secrets = collectSecrets();
  let result;
  try {
    result = currentDeps.invoke('open-external', url);
  } catch (err) {
    showStatus(sanitizeError(err, DEFAULT_OPEN_ERROR, secrets), 'error');
    return;
  }
  const fail = (err) => {
    if (!isCurrent(session)) return;
    showStatus(sanitizeError(err, DEFAULT_OPEN_ERROR, secrets), 'error');
  };
  const finish = (value) => {
    if (!isCurrent(session)) return;
    if (value && typeof value === 'object' && value.success === false) {
      showStatus(sanitizeError(value.error, DEFAULT_OPEN_ERROR, secrets), 'error');
    }
  };
  if (isThenable(result)) {
    Promise.resolve(result).then(finish, fail);
  } else {
    finish(result);
  }
}

function handleCopyGistUrl() {
  if (!state.open || !state.lastResult) return;
  const url = state.lastResult.rawUrl || state.lastResult.htmlUrl;
  if (typeof url !== 'string' || url.trim() === '') {
    showStatus('No Gist URL is available to copy.', 'error');
    return;
  }
  if (!currentDeps || typeof currentDeps.copyText !== 'function') {
    showStatus('Copying is not available.', 'error');
    return;
  }
  const session = state.session;
  const secrets = collectSecrets();
  let result;
  try {
    result = currentDeps.copyText(url.trim());
  } catch (err) {
    showStatus(sanitizeError(err, DEFAULT_COPY_ERROR, secrets), 'error');
    return;
  }
  const succeed = () => {
    if (!isCurrent(session)) return;
    showStatus('Gist URL copied to clipboard.', 'success');
  };
  const fail = (err) => {
    if (!isCurrent(session)) return;
    showStatus(sanitizeError(err, DEFAULT_COPY_ERROR, secrets), 'error');
  };
  if (isThenable(result)) {
    Promise.resolve(result).then(succeed, fail);
  } else {
    succeed();
  }
}

function handleModalClose(event) {
  if (event && event.target !== modalEl) return;
  state.open = false;
  state.loading = false;
  state.busy = false;
  state.lastResult = null;
  state.doc = createEmptyDocument();
  clearTokenInput();
  setGistResultVisible(false);
  clearStatus();
  state.session += 1;
  const hadSuccess = state.anySuccess;
  state.anySuccess = false;
  if (!state.settled) {
    state.settled = true;
    const resolve = state.resolve;
    state.resolve = null;
    if (resolve) resolve(hadSuccess);
  } else {
    state.resolve = null;
  }
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'publish-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'publish-dialog-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large publish-dialog-content">
      <div class="modal-header">
        <h3 id="publish-dialog-title">Publish</h3>
        <button type="button" class="modal-close" id="publish-dialog-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="publish-status hidden" data-role="status" role="status" aria-live="polite"></div>

        <div class="export-section publish-section">
          <h4 class="publish-section-title">Document</h4>
          <div class="form-row publish-row">
            <label for="publish-title">Title</label>
            <input type="text" id="publish-title" data-role="title" autocomplete="off" placeholder="Untitled" />
          </div>
          <div class="form-row publish-row">
            <label for="publish-description">Description</label>
            <textarea id="publish-description" data-role="description" rows="2" placeholder="Optional description used in the bundle and Gist"></textarea>
          </div>
        </div>

        <div class="export-section publish-section">
          <h4 class="publish-section-title">Self-contained HTML bundle</h4>
          <p class="publish-description">Creates a self-contained HTML file. Local images from the document folder are inlined, the supplied CSS is embedded, and no remote fonts or CDNs are referenced — the file opens offline anywhere.</p>
          <div class="publish-actions">
            <button type="button" class="btn btn-primary" id="publish-export-bundle" data-role="export-bundle">Export HTML bundle…</button>
          </div>
        </div>

        <div class="export-section publish-section">
          <h4 class="publish-section-title">GitHub Gist</h4>
          <div class="form-row publish-row">
            <label for="publish-gist-filename">Filename</label>
            <input type="text" id="publish-gist-filename" data-role="gist-filename" autocomplete="off" spellcheck="false" placeholder="document.md" />
          </div>
          <div class="form-row publish-row">
            <label for="publish-gist-format">Format</label>
            <select id="publish-gist-format" data-role="gist-format">
              <option value="markdown">Markdown</option>
              <option value="html">HTML</option>
            </select>
          </div>
          <div class="form-row publish-row">
            <label for="publish-gist-visibility">Visibility</label>
            <select id="publish-gist-visibility" data-role="gist-visibility">
              <option value="secret">Secret (unlisted)</option>
              <option value="public">Public</option>
            </select>
          </div>
          <div class="form-row publish-row">
            <label for="publish-gist-token">GitHub token</label>
            <input type="password" id="publish-gist-token" data-role="gist-token" autocomplete="off" spellcheck="false" placeholder="${GIST_TOKEN_PLACEHOLDER}" aria-describedby="publish-gist-token-hint" />
          </div>
          <p class="publish-hint" id="publish-gist-token-hint">Sent only to GitHub and never stored, persisted or logged. Leave blank to use the GITHUB_TOKEN environment variable.</p>
          <p class="publish-hint" data-role="gist-content-hint"></p>
          <div class="publish-actions">
            <button type="button" class="btn btn-primary" id="publish-gist-button" data-role="publish-gist">Publish to GitHub Gist</button>
          </div>
          <div class="publish-gist-result hidden" data-role="gist-result">
            <button type="button" class="btn btn-secondary hidden" id="publish-open-gist" data-role="open-gist" disabled>Open in browser</button>
            <button type="button" class="btn btn-secondary hidden" id="publish-copy-gist-url" data-role="copy-gist-url" disabled>Copy URL</button>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="publish-close-footer" data-role="close" data-close>Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    status: modalEl.querySelector('[data-role="status"]'),
    title: modalEl.querySelector('[data-role="title"]'),
    description: modalEl.querySelector('[data-role="description"]'),
    exportBundle: modalEl.querySelector('[data-role="export-bundle"]'),
    gistFilename: modalEl.querySelector('[data-role="gist-filename"]'),
    gistFormat: modalEl.querySelector('[data-role="gist-format"]'),
    gistVisibility: modalEl.querySelector('[data-role="gist-visibility"]'),
    gistToken: modalEl.querySelector('[data-role="gist-token"]'),
    gistContentHint: modalEl.querySelector('[data-role="gist-content-hint"]'),
    publishGist: modalEl.querySelector('[data-role="publish-gist"]'),
    gistResult: modalEl.querySelector('[data-role="gist-result"]'),
    openGist: modalEl.querySelector('[data-role="open-gist"]'),
    copyGistUrl: modalEl.querySelector('[data-role="copy-gist-url"]'),
    close: modalEl.querySelector('[data-role="close"]'),
  };
  els.controls = [
    els.title,
    els.description,
    els.gistFilename,
    els.gistFormat,
    els.gistVisibility,
    els.gistToken,
    els.exportBundle,
    els.publishGist,
  ];

  els.exportBundle.addEventListener('click', handleExportBundle);
  els.publishGist.addEventListener('click', handlePublishGist);
  els.openGist.addEventListener('click', handleOpenGist);
  els.copyGistUrl.addEventListener('click', handleCopyGistUrl);
  els.gistFormat.addEventListener('change', updateGistContentHint);
  modalEl.addEventListener('modal:close', handleModalClose);

  const ModalManager = getModalManager();
  modalManager = new ModalManager(modalEl, { focusFirst: false });
}

function ensureDialog() {
  if (modalEl && modalEl.isConnected) return;
  const oldManager = modalManager;
  modalEl = null;
  modalManager = null;
  els = null;
  if (oldManager && oldManager.isOpen()) oldManager.close();
  buildDialogDom();
}

/**
 * Open the Publish dialog for the current document.
 *
 * @param {object} [deps]
 * @param {() => (object|Promise<object>)} [deps.getDocument] reads the active document
 * @param {(channel: string, payload?: unknown) => (unknown|Promise<unknown>)} deps.invoke IPC bridge
 * @param {(message: string, type?: string) => void} [deps.notify] optional toast hook
 * @param {(text: string) => (void|Promise<void>)} [deps.copyText] clipboard writer for Copy URL
 * @returns {Promise<boolean>} true when a publish/export succeeded before closing, false otherwise
 */
function showPublishDialog(deps = {}) {
  return new Promise((resolve) => {
    if (state.open) closePublishDialog();

    currentDeps = normalizeDeps(deps);
    ensureDialog();

    state.session += 1;
    const session = state.session;
    state.open = true;
    state.settled = false;
    state.resolve = resolve;
    state.loading = true;
    state.busy = false;
    state.anySuccess = false;
    state.lastResult = null;
    state.doc = createEmptyDocument();

    els.title.value = '';
    els.description.value = '';
    els.gistFilename.value = DEFAULT_FILENAME;
    els.gistFormat.value = 'markdown';
    els.gistVisibility.value = 'secret';
    clearTokenInput();
    setGistResultVisible(false);
    clearStatus();
    updateGistContentHint();
    updateControls();

    modalManager.open();
    loadDocument(session);
  });
}

/**
 * Close the Publish dialog if it is open, resolving its promise with whether
 * any publish/export succeeded during the session.
 */
function closePublishDialog() {
  if (!state.open) return;
  if (modalManager && modalManager.isOpen()) {
    modalManager.close();
    return;
  }
  handleModalClose();
}

/**
 * Whether the Publish dialog is currently open.
 * @returns {boolean}
 */
function isPublishDialogOpen() {
  return Boolean(state.open && modalManager && modalManager.isOpen());
}

module.exports = {
  showPublishDialog,
  closePublishDialog,
  isPublishDialogOpen,
};

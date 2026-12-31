/**
 * Front Matter editor dialog (v5, M2.4).
 *
 * A single reusable CAMS2 modal (`#frontmatter-dialog`) that edits the YAML
 * front-matter block of the active Markdown document as raw text. Parsing,
 * validation and line-ending semantics come from `src/markdown/frontmatter.js`.
 *
 * @module frontmatter-dialog
 */

const { parseFrontmatter, formatFrontmatterValue } = require('../markdown/frontmatter');

const RAW_PLACEHOLDER = 'title: My Document\ntags: [notes]';
const DEFAULT_SAVE_ERROR = 'Could not save front matter.';
const SAVED_MESSAGE = 'Front matter saved.';
const STATUS_SUCCESS = 'success';
const STATUS_ERROR = 'error';

let modalEl = null;
let modalManager = null;
let els = null;
let currentDeps = null;

const state = {
  open: false,
  settled: true,
  resolve: null,
  saving: false,
  originalText: '',
  parsed: null,
  lineEnding: '\n',
  check: { normalizedRaw: '', errors: [], preview: null },
  noOp: true,
  session: 0,
};

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  return {
    getMarkdown: typeof safe.getMarkdown === 'function' ? safe.getMarkdown : () => '',
    onReplaceDocument:
      typeof safe.onReplaceDocument === 'function' ? safe.onReplaceDocument : () => {},
    notify: typeof safe.notify === 'function' ? safe.notify : null,
  };
}

function readMarkdown() {
  if (!currentDeps) return '';
  let value = '';
  try {
    value = currentDeps.getMarkdown();
  } catch {
    value = '';
  }
  return typeof value === 'string' ? value : '';
}

function sanitizeErrorMessage(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 300) : fallback;
}

/**
 * `parseFrontmatter().raw` includes the line ending before the closing
 * delimiter; the editor shows the YAML itself without that trailing newline.
 * @param {string} raw
 * @returns {string}
 */
function editableFromRaw(raw) {
  if (!raw) return '';
  if (raw.endsWith('\r\n')) return raw.slice(0, -2);
  if (raw.endsWith('\r') || raw.endsWith('\n')) return raw.slice(0, -1);
  return raw;
}

/**
 * @param {string} text
 * @param {'\n'|'\r\n'} lineEnding
 * @returns {string}
 */
function normalizeLineEndings(text, lineEnding) {
  const ending = lineEnding === '\r\n' ? '\r\n' : '\n';
  return text.replace(/\r\n|\r|\n/g, ending);
}

function formatErrors(errors) {
  return errors
    .map((error) => {
      const message = error && error.message ? error.message : 'Invalid front matter';
      if (error && error.line !== undefined && error.line !== null) {
        return `Line ${error.line}: ${message}`;
      }
      return message;
    })
    .join('\n');
}

function setStatus(message, type = '') {
  if (!els || !els.status) return;
  els.status.textContent = message;
  els.status.classList.toggle('frontmatter-status--error', type === STATUS_ERROR);
  els.status.classList.toggle('frontmatter-status--success', type === STATUS_SUCCESS);
}

function clearStatus() {
  setStatus('');
}

function notify(message, type) {
  if (!currentDeps || typeof currentDeps.notify !== 'function') return;
  try {
    currentDeps.notify(message, type);
  } catch {
    // Notifications are best-effort; the document has already been replaced.
  }
}

function updateSaveButton() {
  if (!els) return;
  els.saveButton.disabled = Boolean(state.saving || state.noOp || state.check.errors.length > 0);
}

function renderPreview(preview) {
  if (!els || !els.preview) return;
  const container = els.preview;
  container.textContent = '';

  const frontmatter = preview && preview.frontmatter ? preview.frontmatter : null;
  const keys = frontmatter ? Object.keys(frontmatter) : [];
  if (keys.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'frontmatter-preview-empty';
    empty.textContent = 'No front matter.';
    container.appendChild(empty);
    return;
  }

  const table = document.createElement('table');
  table.className = 'frontmatter-preview-table';
  const tbody = document.createElement('tbody');
  keys.forEach((key) => {
    const row = document.createElement('tr');
    const keyCell = document.createElement('th');
    keyCell.setAttribute('scope', 'row');
    keyCell.textContent = key;
    const valueCell = document.createElement('td');
    valueCell.textContent = formatFrontmatterValue(frontmatter[key]);
    row.append(keyCell, valueCell);
    tbody.appendChild(row);
  });
  table.appendChild(tbody);
  container.appendChild(table);
}

function refreshLive() {
  if (!els || !state.parsed) return;
  const raw = els.raw.value;
  const normalizedRaw = normalizeLineEndings(raw, state.lineEnding);

  let errors = [];
  let preview = null;
  if (raw.trim() !== '') {
    const wrapped = `---${state.lineEnding}${normalizedRaw}${state.lineEnding}---${state.lineEnding}`;
    const result = parseFrontmatter(wrapped);
    errors = result.errors;
    preview = result;
  }

  state.check = { normalizedRaw, errors, preview };
  state.noOp = !state.parsed.hasFrontmatter && raw.trim() === '';

  if (errors.length > 0) {
    setStatus(formatErrors(errors), STATUS_ERROR);
  }
  renderPreview(preview);
  updateSaveButton();
}

function composeDocument(originalText, parsed, raw, lineEnding) {
  const bom = originalText.startsWith('\uFEFF') ? '\uFEFF' : '';
  const content = bom ? originalText.slice(1) : originalText;
  const body = parsed.hasFrontmatter ? parsed.body : content;

  if (raw.trim() === '') {
    if (!parsed.hasFrontmatter) return originalText;
    return bom + body;
  }

  const normalizedRaw = normalizeLineEndings(raw, lineEnding);
  const block = `---${lineEnding}${normalizedRaw}${lineEnding}---${lineEnding}`;

  if (parsed.hasFrontmatter) {
    return bom + block + body;
  }
  return bom + block + (body.length > 0 ? lineEnding + body : '');
}

function settle(value, { close = false } = {}) {
  if (state.settled) return;
  state.settled = true;
  const resolve = state.resolve;
  state.resolve = null;
  if (resolve) resolve(value);
  if (close && modalManager && modalManager.isOpen()) modalManager.close();
}

function handleModalClose() {
  state.open = false;
  state.saving = false;
  if (!state.settled) {
    state.settled = true;
    const resolve = state.resolve;
    state.resolve = null;
    if (resolve) resolve(false);
  } else {
    state.resolve = null;
  }
}

function handleRawInput() {
  if (!state.open) return;
  clearStatus();
  refreshLive();
}

function handleContentKeydown(event) {
  if (event.key !== 'Enter') return;
  if (!(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  handleSave();
}

function handleSaveError(err, session) {
  if (!state.open || state.settled || session !== state.session) return;
  state.saving = false;
  updateSaveButton();
  const message =
    err && typeof err === 'object' && typeof err.message === 'string' ? err.message : err;
  setStatus(sanitizeErrorMessage(message, DEFAULT_SAVE_ERROR), STATUS_ERROR);
}

function finishSaveSuccess(session) {
  if (!state.open || state.settled || session !== state.session) return;
  state.saving = false;
  setStatus(SAVED_MESSAGE, STATUS_SUCCESS);
  notify(SAVED_MESSAGE, STATUS_SUCCESS);
  settle(true, { close: true });
}

function handleSave() {
  if (!state.open || state.saving || !currentDeps) return;

  clearStatus();
  refreshLive();
  if (state.check.errors.length > 0 || state.noOp) return;

  const session = state.session;
  const raw = els.raw.value;
  const newText = composeDocument(state.originalText, state.parsed, raw, state.lineEnding);

  state.saving = true;
  updateSaveButton();

  let result;
  try {
    result = currentDeps.onReplaceDocument(newText);
  } catch (err) {
    handleSaveError(err, session);
    return;
  }

  if (result && typeof result.then === 'function') {
    Promise.resolve(result).then(
      () => finishSaveSuccess(session),
      (err) => handleSaveError(err, session)
    );
    return;
  }
  finishSaveSuccess(session);
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'frontmatter-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'frontmatter-dialog-title');

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.setAttribute('data-close', '');

  const content = document.createElement('div');
  content.className = 'modal-content large';

  const header = document.createElement('div');
  header.className = 'modal-header';
  const heading = document.createElement('h3');
  heading.id = 'frontmatter-dialog-title';
  heading.textContent = 'Front Matter';
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'modal-close';
  closeButton.setAttribute('aria-label', 'Close');
  const closeIcon = document.createElement('i');
  closeIcon.setAttribute('data-lucide', 'x');
  closeButton.appendChild(closeIcon);
  header.append(heading, closeButton);

  const body = document.createElement('div');
  body.className = 'modal-body';

  const label = document.createElement('label');
  label.setAttribute('for', 'frontmatter-raw');
  label.textContent = 'YAML front matter (without --- delimiters)';

  const raw = document.createElement('textarea');
  raw.id = 'frontmatter-raw';
  raw.className = 'frontmatter-raw';
  raw.rows = 12;
  raw.spellcheck = false;
  raw.placeholder = RAW_PLACEHOLDER;
  raw.setAttribute('data-role', 'raw');
  raw.setAttribute('aria-describedby', 'frontmatter-status');

  const status = document.createElement('div');
  status.id = 'frontmatter-status';
  status.className = 'frontmatter-status';
  status.setAttribute('role', 'alert');

  const preview = document.createElement('div');
  preview.className = 'frontmatter-preview';
  preview.setAttribute('data-role', 'preview');

  body.append(label, raw, status, preview);

  const footer = document.createElement('div');
  footer.className = 'modal-footer';
  const cancelButton = document.createElement('button');
  cancelButton.type = 'button';
  cancelButton.className = 'btn btn-secondary';
  cancelButton.setAttribute('data-close', '');
  cancelButton.textContent = 'Cancel';
  const saveButton = document.createElement('button');
  saveButton.type = 'button';
  saveButton.className = 'btn btn-primary';
  saveButton.textContent = 'Save';
  footer.append(cancelButton, saveButton);

  content.append(header, body, footer);
  modalEl.append(backdrop, content);
  document.body.appendChild(modalEl);

  els = { raw, status, preview, saveButton, cancelButton, content };

  raw.addEventListener('input', handleRawInput);
  content.addEventListener('keydown', handleContentKeydown);
  saveButton.addEventListener('click', handleSave);
  modalEl.addEventListener('modal:close', handleModalClose);

  const ModalManager = getModalManager();
  modalManager = new ModalManager(modalEl, { focusFirst: false });
}

function ensureDialog() {
  if (modalEl && modalEl.isConnected) return;
  if (modalManager && modalManager.isOpen()) modalManager.close();
  modalEl = null;
  modalManager = null;
  els = null;
  buildDialogDom();
}

/**
 * Open the Front Matter editor for the current document.
 *
 * @param {object} deps editor adapters supplied by the renderer
 * @param {() => string} deps.getMarkdown reads the live document
 * @param {(text: string) => void|Promise<void>} deps.onReplaceDocument replaces the document
 * @param {(message: string, type?: string) => void} [deps.notify] optional toast/notification hook
 * @returns {Promise<boolean>} true when saved, false on cancel/close
 */
function showFrontmatterDialog(deps = {}) {
  return new Promise((resolve) => {
    if (state.open) closeFrontmatterDialog();

    currentDeps = normalizeDeps(deps);
    ensureDialog();

    state.session += 1;
    state.open = true;
    state.settled = false;
    state.resolve = resolve;
    state.saving = false;
    state.originalText = readMarkdown();
    state.parsed = parseFrontmatter(state.originalText);
    state.lineEnding = state.parsed.lineEnding || '\n';
    state.check = { normalizedRaw: '', errors: [], preview: null };
    state.noOp = true;

    els.raw.value = state.parsed.hasFrontmatter ? editableFromRaw(state.parsed.raw) : '';
    els.raw.placeholder = RAW_PLACEHOLDER;

    clearStatus();
    refreshLive();
    modalManager.open();
    if (typeof els.raw.focus === 'function') els.raw.focus();
  });
}

/**
 * Close the Front Matter editor, resolving any pending open promise with false.
 */
function closeFrontmatterDialog() {
  if (!state.open) return;
  if (modalManager && modalManager.isOpen()) {
    modalManager.close();
    return;
  }
  state.open = false;
  settle(false);
}

/**
 * @returns {boolean} whether the Front Matter editor is currently open
 */
function isFrontmatterDialogOpen() {
  return Boolean(state.open && modalManager && modalManager.isOpen());
}

module.exports = {
  showFrontmatterDialog,
  closeFrontmatterDialog,
  isFrontmatterDialogOpen,
};

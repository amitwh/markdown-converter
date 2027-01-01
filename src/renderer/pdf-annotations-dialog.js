/**
 * PDF Annotations, Signature & Redaction dialog (v5 M4.3 + M4.5 UI).
 *
 * CAMS2 modal that drives the `pdf:annotations` IPC contract exposed by
 * src/main/PdfAnnotations.js: list annotations, add sticky notes, highlights
 * and underlines, place a visible signature image, redact an area and delete
 * an annotation. Follows the ModalManager-backed pattern used by
 * src/renderer/preferences-dialog.js and src/renderer/lint-dialog.js: a single
 * modal appended to document.body on first use and reused across opens with
 * transient state reset on close.
 *
 * Coordinates are PDF user-space points (1/72 inch) with the origin at the
 * bottom-left corner of the page.
 *
 * @module pdf-annotations-dialog
 */

const ACTIONS = [
  { value: 'list', label: 'List annotations', applyLabel: 'List annotations' },
  { value: 'add-note', label: 'Add sticky note', applyLabel: 'Add note' },
  { value: 'add-highlight', label: 'Highlight', applyLabel: 'Add highlight' },
  { value: 'add-underline', label: 'Underline', applyLabel: 'Add underline' },
  { value: 'sign', label: 'Add visible signature image', applyLabel: 'Add signature' },
  { value: 'redact', label: 'Redact area', applyLabel: 'Redact area' },
  { value: 'delete', label: 'Delete annotation', applyLabel: 'Delete annotation' },
];

const GEOMETRY_ACTIONS = new Set(['add-note', 'add-highlight', 'add-underline', 'sign', 'redact']);
const NOTE_ACTIONS = new Set(['add-note', 'add-highlight', 'add-underline']);
const MARKUP_ACTIONS = new Set(['add-highlight', 'add-underline']);

const DEFAULT_COLOR = '#e5461f';
const MARKUP_COLOR = '#ffd54a';
const DEFAULT_REDACT_FILL = '#000000';
const TRUE_REDACTION_FALLBACK_WARNING =
  'True redaction was not available; the area was covered with an opaque box instead.';
const DEFAULT_ERROR = 'Operation failed.';
const MAX_ERROR_LENGTH = 300;

let modalEl = null;
let modalManager = null;
let els = null;
let currentDeps = null;

const state = {
  open: false,
  busy: false,
  session: 0,
  settled: false,
  succeeded: false,
  resolve: null,
  action: 'list',
  colorTouched: false,
};

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  return {
    invoke: typeof safe.invoke === 'function' ? safe.invoke : null,
    getInitialPdfPath: typeof safe.getInitialPdfPath === 'function' ? safe.getInitialPdfPath : null,
    notify: typeof safe.notify === 'function' ? safe.notify : null,
  };
}

function isThenable(value) {
  return Boolean(value && typeof value.then === 'function');
}

function errorMessage(err) {
  return err && typeof err === 'object' ? err.message : err;
}

function sanitizeError(value, fallback = DEFAULT_ERROR) {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, MAX_ERROR_LENGTH) : fallback;
}

function safeNotify(message, type) {
  if (!currentDeps || typeof currentDeps.notify !== 'function') return;
  try {
    currentDeps.notify(message, type);
  } catch {
    // Notifications are best effort; the dialog stays usable.
  }
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'pdf-annotations-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'pdf-annotations-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large pdf-annotations-dialog-content">
      <div class="modal-header">
        <h3 id="pdf-annotations-title">PDF Annotations, Signature &amp; Redaction</h3>
        <button type="button" class="modal-close" id="pdf-annotations-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="pdf-annotations-status hidden" data-role="status" id="pdf-annotations-status" role="status" aria-live="polite"></div>

        <div class="export-section pdf-annotations-section">
          <h4 class="pdf-annotations-section-title">Files</h4>
          <div class="form-row pdf-annotations-row">
            <label for="pdf-annotations-input-path">Input PDF</label>
            <div class="pdf-annotations-path-row">
              <input type="text" id="pdf-annotations-input-path" data-role="input-path" autocomplete="off" />
              <button type="button" class="btn btn-secondary" data-role="browse-input">Browse…</button>
            </div>
          </div>
          <div data-role="output-section">
            <div class="form-row pdf-annotations-row">
              <label for="pdf-annotations-output-path">Output PDF</label>
              <div class="pdf-annotations-path-row">
                <input type="text" id="pdf-annotations-output-path" data-role="output-path" autocomplete="off" />
                <button type="button" class="btn btn-secondary" data-role="browse-output">Browse…</button>
              </div>
            </div>
            <label class="pdf-annotations-checkbox">
              <input type="checkbox" id="pdf-annotations-overwrite" data-role="overwrite" />
              Overwrite original (in place)
            </label>
            <p class="pdf-annotations-hint">When checked, changes are written back to the input PDF and the output path is ignored.</p>
          </div>
        </div>

        <div class="export-section pdf-annotations-section">
          <h4 class="pdf-annotations-section-title">Action</h4>
          <div class="form-row pdf-annotations-row">
            <label for="pdf-annotations-action">Operation</label>
            <select id="pdf-annotations-action" data-role="action">
              <option value="list">List annotations</option>
              <option value="add-note">Add sticky note</option>
              <option value="add-highlight">Highlight</option>
              <option value="add-underline">Underline</option>
              <option value="sign">Add visible signature image</option>
              <option value="redact">Redact area</option>
              <option value="delete">Delete annotation</option>
            </select>
          </div>
        </div>

        <div class="export-section pdf-annotations-section" data-role="geometry">
          <h4 class="pdf-annotations-section-title">Area</h4>
          <p class="pdf-annotations-hint">Coordinates are PDF points (1/72 inch) with the origin at the bottom-left corner of the page.</p>
          <div class="pdf-annotations-grid">
            <div class="form-row pdf-annotations-row pdf-annotations-field">
              <label for="pdf-annotations-page">Page</label>
              <input type="number" id="pdf-annotations-page" data-role="page" min="1" step="1" value="1" />
            </div>
            <div class="form-row pdf-annotations-row pdf-annotations-field">
              <label for="pdf-annotations-x">X</label>
              <input type="number" id="pdf-annotations-x" data-role="x" min="0" step="any" value="72" />
            </div>
            <div class="form-row pdf-annotations-row pdf-annotations-field">
              <label for="pdf-annotations-y">Y</label>
              <input type="number" id="pdf-annotations-y" data-role="y" min="0" step="any" value="72" />
            </div>
            <div class="form-row pdf-annotations-row pdf-annotations-field">
              <label for="pdf-annotations-width">Width</label>
              <input type="number" id="pdf-annotations-width" data-role="width" min="0" step="any" value="200" />
            </div>
            <div class="form-row pdf-annotations-row pdf-annotations-field">
              <label for="pdf-annotations-height">Height</label>
              <input type="number" id="pdf-annotations-height" data-role="height" min="0" step="any" value="60" />
            </div>
          </div>
        </div>

        <div class="export-section pdf-annotations-section" data-role="note-fields">
          <h4 class="pdf-annotations-section-title">Annotation</h4>
          <div class="form-row pdf-annotations-row">
            <label for="pdf-annotations-contents">Contents</label>
            <textarea id="pdf-annotations-contents" data-role="contents" rows="3"></textarea>
          </div>
          <div class="form-row pdf-annotations-row">
            <label for="pdf-annotations-author">Author</label>
            <input type="text" id="pdf-annotations-author" data-role="author" autocomplete="off" />
          </div>
          <div class="form-row pdf-annotations-row">
            <label for="pdf-annotations-color">Color</label>
            <input type="text" id="pdf-annotations-color" data-role="color" value="${DEFAULT_COLOR}" autocomplete="off" />
          </div>
          <p class="pdf-annotations-hint">Contents are required for a sticky note and optional for highlights and underlines.</p>
        </div>

        <div class="export-section pdf-annotations-section" data-role="sign-section">
          <h4 class="pdf-annotations-section-title">Signature image</h4>
          <div class="form-row pdf-annotations-row">
            <label for="pdf-annotations-image-path">Signature image</label>
            <div class="pdf-annotations-path-row">
              <input type="text" id="pdf-annotations-image-path" data-role="image-path" autocomplete="off" />
              <button type="button" class="btn btn-secondary" data-role="browse-image">Browse…</button>
            </div>
          </div>
          <div class="form-row pdf-annotations-row">
            <label for="pdf-annotations-signer">Signer</label>
            <input type="text" id="pdf-annotations-signer" data-role="signer" autocomplete="off" />
          </div>
          <p class="pdf-annotations-hint">Visible signature image — not a cryptographic digital signature.</p>
        </div>

        <div class="export-section pdf-annotations-section" data-role="delete-section">
          <h4 class="pdf-annotations-section-title">Delete annotation</h4>
          <div class="pdf-annotations-grid">
            <div class="form-row pdf-annotations-row pdf-annotations-field">
              <label for="pdf-annotations-delete-page">Page</label>
              <input type="number" id="pdf-annotations-delete-page" data-role="delete-page" min="1" step="1" value="1" />
            </div>
            <div class="form-row pdf-annotations-row pdf-annotations-field">
              <label for="pdf-annotations-delete-index">Index</label>
              <input type="number" id="pdf-annotations-delete-index" data-role="delete-index" min="0" step="1" value="0" />
            </div>
          </div>
          <p class="pdf-annotations-hint">Index is 0-based within the page's annotations as listed.</p>
        </div>

        <div class="export-section pdf-annotations-section" data-role="redact-section">
          <h4 class="pdf-annotations-section-title">Redaction</h4>
          <div class="form-row pdf-annotations-row">
            <label for="pdf-annotations-redact-fill">Cover color</label>
            <input type="text" id="pdf-annotations-redact-fill" data-role="redact-fill" value="${DEFAULT_REDACT_FILL}" autocomplete="off" />
          </div>
          <label class="pdf-annotations-checkbox">
            <input type="checkbox" id="pdf-annotations-true-removal" data-role="true-removal" checked />
            True removal (rasterize the page)
          </label>
          <p class="pdf-annotations-hint">True removal rasterizes the page (needs pdftoppm + sharp); falls back to an opaque cover with a warning if unavailable.</p>
        </div>

        <div class="pdf-annotations-results" data-role="results" aria-live="polite"></div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-close>Close</button>
        <button type="button" class="btn btn-primary" data-role="apply">List annotations</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  const q = (role) => modalEl.querySelector(`[data-role="${role}"]`);
  els = {
    status: q('status'),
    inputPath: q('input-path'),
    browseInput: q('browse-input'),
    outputSection: q('output-section'),
    outputPath: q('output-path'),
    browseOutput: q('browse-output'),
    overwrite: q('overwrite'),
    action: q('action'),
    geometry: q('geometry'),
    page: q('page'),
    x: q('x'),
    y: q('y'),
    width: q('width'),
    height: q('height'),
    noteFields: q('note-fields'),
    contents: q('contents'),
    author: q('author'),
    color: q('color'),
    signSection: q('sign-section'),
    imagePath: q('image-path'),
    browseImage: q('browse-image'),
    signer: q('signer'),
    deleteSection: q('delete-section'),
    deletePage: q('delete-page'),
    deleteIndex: q('delete-index'),
    redactSection: q('redact-section'),
    redactFill: q('redact-fill'),
    trueRemoval: q('true-removal'),
    results: q('results'),
    apply: q('apply'),
  };
  els.controls = [
    els.inputPath,
    els.browseInput,
    els.outputPath,
    els.browseOutput,
    els.overwrite,
    els.action,
    els.page,
    els.x,
    els.y,
    els.width,
    els.height,
    els.contents,
    els.author,
    els.color,
    els.imagePath,
    els.browseImage,
    els.signer,
    els.deletePage,
    els.deleteIndex,
    els.redactFill,
    els.trueRemoval,
    els.apply,
  ];

  els.browseInput.addEventListener('click', () => handleBrowse('pdf', els.inputPath));
  els.browseOutput.addEventListener('click', () => handleBrowse('output', els.outputPath));
  els.browseImage.addEventListener('click', () => handleBrowse('image', els.imagePath));
  els.action.addEventListener('change', handleActionChange);
  els.overwrite.addEventListener('change', syncOverwriteControls);
  els.color.addEventListener('input', () => {
    state.colorTouched = true;
  });
  els.apply.addEventListener('click', handleApply);

  modalEl.addEventListener('modal:close', handleModalClose);

  const ModalManager = getModalManager();
  modalManager = new ModalManager(modalEl, { focusFirst: false });

  if (
    typeof window !== 'undefined' &&
    window.Lucide &&
    typeof window.Lucide.createIcons === 'function'
  ) {
    try {
      window.Lucide.createIcons();
    } catch {
      // Icon enhancement is best effort.
    }
  }
}

function ensureDialog() {
  if (modalEl && modalEl.isConnected) return;
  if (modalManager && typeof modalManager.destroy === 'function') {
    try {
      modalManager.destroy();
    } catch {
      // Old detached modal teardown is best effort.
    }
  }
  modalEl = null;
  els = null;
  modalManager = null;
  buildDialogDom();
}

function isCurrent(session) {
  return Boolean(state.open && session === state.session && modalEl && modalEl.isConnected);
}

function setStatus(message, type = '') {
  if (!els || !els.status) return;
  const text = typeof message === 'string' ? message : '';
  els.status.textContent = text;
  els.status.classList.toggle('hidden', !text);
  els.status.classList.toggle('pdf-annotations-status--error', Boolean(text) && type === 'error');
  els.status.classList.toggle(
    'pdf-annotations-status--success',
    Boolean(text) && type === 'success'
  );
}

function clearStatus() {
  setStatus('');
}

function clearResults() {
  if (!els || !els.results) return;
  els.results.textContent = '';
}

function updateSections() {
  if (!els) return;
  const action = state.action;
  els.outputSection.classList.toggle('hidden', action === 'list');
  els.geometry.classList.toggle('hidden', !GEOMETRY_ACTIONS.has(action));
  els.noteFields.classList.toggle('hidden', !NOTE_ACTIONS.has(action));
  els.signSection.classList.toggle('hidden', action !== 'sign');
  els.deleteSection.classList.toggle('hidden', action !== 'delete');
  els.redactSection.classList.toggle('hidden', action !== 'redact');
}

function updateApplyLabel() {
  if (!els || !els.apply) return;
  const meta = ACTIONS.find((entry) => entry.value === state.action) || ACTIONS[0];
  els.apply.textContent = meta.applyLabel;
}

function applyDefaultColorForAction() {
  if (!els || state.colorTouched) return;
  els.color.value = MARKUP_ACTIONS.has(state.action) ? MARKUP_COLOR : DEFAULT_COLOR;
}

function syncOverwriteControls() {
  if (!els) return;
  const disableOutput = state.busy || els.overwrite.checked;
  els.outputPath.disabled = disableOutput;
  els.browseOutput.disabled = disableOutput;
}

function setControlsDisabled(disabled) {
  if (!els) return;
  for (const control of els.controls) control.disabled = disabled;
  if (disabled) {
    els.outputPath.disabled = true;
    els.browseOutput.disabled = true;
    els.apply.disabled = true;
  } else {
    syncOverwriteControls();
    els.apply.disabled = false;
  }
}

function resetForm() {
  if (!els) return;
  els.inputPath.value = '';
  els.outputPath.value = '';
  els.overwrite.checked = false;
  els.action.value = 'list';
  els.page.value = '1';
  els.x.value = '72';
  els.y.value = '72';
  els.width.value = '200';
  els.height.value = '60';
  els.contents.value = '';
  els.author.value = '';
  els.color.value = DEFAULT_COLOR;
  els.imagePath.value = '';
  els.signer.value = '';
  els.deletePage.value = '1';
  els.deleteIndex.value = '0';
  els.redactFill.value = DEFAULT_REDACT_FILL;
  els.trueRemoval.checked = true;
  state.action = 'list';
  state.colorTouched = false;
  clearStatus();
  clearResults();
  setControlsDisabled(false);
  updateSections();
  updateApplyLabel();
}

function handleActionChange() {
  if (!els) return;
  state.action = els.action.value;
  applyDefaultColorForAction();
  updateSections();
  updateApplyLabel();
  clearStatus();
  clearResults();
}

function handleBrowse(kind, target) {
  if (!els || state.busy) return;
  if (!currentDeps || typeof currentDeps.invoke !== 'function') {
    setStatus('The PDF tools are unavailable in this window.', 'error');
    return;
  }
  const session = state.session;
  const applyResult = (picked) => {
    if (!isCurrent(session)) return;
    if (!picked || picked.canceled === true) return;
    const pickedPath = typeof picked.path === 'string' ? picked.path.trim() : '';
    if (!pickedPath) return;
    target.value = pickedPath;
  };

  let result;
  try {
    result = currentDeps.invoke('pdf:annotations-pick-file', { kind });
  } catch (err) {
    setStatus(sanitizeError(errorMessage(err), 'Could not choose a file.'), 'error');
    return;
  }
  if (isThenable(result)) {
    Promise.resolve(result).then(applyResult, (err) => {
      if (!isCurrent(session)) return;
      setStatus(sanitizeError(errorMessage(err), 'Could not choose a file.'), 'error');
    });
  } else {
    applyResult(result);
  }
}

function parseNumberField(raw, name, { integer = false, min = 0, positive = false } = {}) {
  const text = String(raw ?? '').trim();
  if (text === '') throw new Error(`${name} is required.`);
  const value = Number(text);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number.`);
  if (integer && !Number.isInteger(value)) throw new Error(`${name} must be a whole number.`);
  if (positive && !(value > 0)) throw new Error(`${name} must be greater than 0.`);
  if (!positive && value < min) throw new Error(`${name} must be ${min} or more.`);
  return value;
}

function pathKey(value) {
  const normalized = String(value || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
  return /^[a-zA-Z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
}

function buildSharedPaths(action) {
  const inputPath = els.inputPath.value.trim();
  if (!inputPath) throw new Error('Choose an input PDF file.');
  if (action === 'list') return { inputPath };
  if (els.overwrite.checked) {
    return { inputPath, outputPath: inputPath, overwrite: true };
  }
  const outputPath = els.outputPath.value.trim();
  if (!outputPath) {
    throw new Error('Choose an output PDF path or tick "Overwrite original (in place)".');
  }
  if (pathKey(outputPath) === pathKey(inputPath)) {
    throw new Error(
      'Output path matches the input PDF. Tick "Overwrite original (in place)" to overwrite the input file.'
    );
  }
  return { inputPath, outputPath };
}

function readGeometry() {
  return {
    page: parseNumberField(els.page.value, 'Page', { integer: true, min: 1 }),
    x: parseNumberField(els.x.value, 'x', { min: 0 }),
    y: parseNumberField(els.y.value, 'y', { min: 0 }),
    width: parseNumberField(els.width.value, 'Width', { positive: true }),
    height: parseNumberField(els.height.value, 'Height', { positive: true }),
  };
}

function buildPayload() {
  const action = state.action;
  const shared = buildSharedPaths(action);
  if (action === 'list') {
    return { action: 'list', inputPath: shared.inputPath };
  }

  const base = { action, inputPath: shared.inputPath, outputPath: shared.outputPath };
  if (shared.overwrite === true) base.overwrite = true;

  if (action === 'add-note') {
    const geometry = readGeometry();
    const contents = els.contents.value.trim();
    if (!contents) throw new Error('Note contents are required.');
    const author = els.author.value.trim();
    const color = els.color.value.trim();
    if (!color) throw new Error('Color is required.');
    const payload = { ...base, ...geometry, contents, color };
    if (author) payload.author = author;
    return payload;
  }

  if (action === 'add-highlight' || action === 'add-underline') {
    const geometry = readGeometry();
    const contents = els.contents.value.trim();
    const author = els.author.value.trim();
    const color = els.color.value.trim();
    if (!color) throw new Error('Color is required.');
    const payload = { ...base, ...geometry, color };
    if (contents) payload.contents = contents;
    if (author) payload.author = author;
    return payload;
  }

  if (action === 'sign') {
    const geometry = readGeometry();
    const imagePath = els.imagePath.value.trim();
    if (!imagePath) throw new Error('Choose a signature image file.');
    const signer = els.signer.value.trim();
    const payload = { ...base, ...geometry, imagePath };
    if (signer) payload.signer = signer;
    return payload;
  }

  if (action === 'redact') {
    const geometry = readGeometry();
    const fill = els.redactFill.value.trim();
    if (!fill) throw new Error('Fill color is required.');
    return { ...base, ...geometry, fill, trueRemoval: els.trueRemoval.checked };
  }

  if (action === 'delete') {
    const page = parseNumberField(els.deletePage.value, 'Page', { integer: true, min: 1 });
    const index = parseNumberField(els.deleteIndex.value, 'Index', { integer: true, min: 0 });
    return { ...base, page, index };
  }

  throw new Error('Unknown action.');
}

function formatRect(rect) {
  if (!Array.isArray(rect) || rect.length < 4) return '';
  const [x, y, width, height] = rect;
  return `x=${x}, y=${y}, width=${width}, height=${height}`;
}

function buildAnnotationRow(annotation) {
  const data = annotation && typeof annotation === 'object' ? annotation : {};
  const row = document.createElement('div');
  row.className = 'pdf-annotations-item';

  const head = document.createElement('div');
  head.className = 'pdf-annotations-item-head';

  const page = document.createElement('span');
  page.className = 'pdf-annotations-item-page';
  page.textContent = `Page ${data.page}`;

  const type = document.createElement('span');
  type.className = 'pdf-annotations-item-type';
  type.textContent = typeof data.type === 'string' && data.type ? data.type : 'other';

  const author = document.createElement('span');
  author.className = 'pdf-annotations-item-author';
  author.textContent = `Author: ${
    typeof data.author === 'string' && data.author.trim() ? data.author.trim() : '—'
  }`;

  head.append(page, type, author);

  const contents = document.createElement('p');
  contents.className = 'pdf-annotations-item-contents';
  contents.textContent = typeof data.contents === 'string' && data.contents ? data.contents : '—';

  const rect = document.createElement('span');
  rect.className = 'pdf-annotations-item-rect';
  const rectText = formatRect(data.rect);
  rect.textContent = rectText ? `Rect: ${rectText}` : 'Rect: —';

  row.append(head, contents, rect);
  return row;
}

function renderResults(action, result) {
  if (!els || !els.results) return;
  els.results.textContent = '';

  if (action === 'list') {
    const annotations = Array.isArray(result.annotations) ? result.annotations : [];
    if (annotations.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'pdf-annotations-empty';
      empty.textContent = 'No annotations found.';
      els.results.appendChild(empty);
      return;
    }
    annotations.forEach((annotation) => {
      els.results.appendChild(buildAnnotationRow(annotation));
    });
    return;
  }

  const message = document.createElement('p');
  message.className = 'pdf-annotations-result-message';
  message.textContent =
    typeof result.message === 'string' && result.message.trim() ? result.message.trim() : 'Done.';
  els.results.appendChild(message);

  if (action === 'redact' && result.trueRemoval === false) {
    const warning = document.createElement('p');
    warning.className = 'pdf-annotations-result-warning';
    warning.textContent = TRUE_REDACTION_FALLBACK_WARNING;
    els.results.appendChild(warning);
  }

  if (
    action === 'redact' &&
    result.verification &&
    typeof result.verification === 'object' &&
    !Array.isArray(result.verification)
  ) {
    els.results.appendChild(buildVerificationCard(result.verification));
  }
}

function buildVerificationCard(verification) {
  const verified = verification.verified === true;
  const card = document.createElement('div');
  card.className = `pdf-annotations-verification ${verified ? 'is-verified' : 'is-unverified'}`;
  card.setAttribute('role', 'status');

  const title = document.createElement('p');
  title.className = 'pdf-annotations-verification-title';
  title.textContent = verified
    ? 'True redaction verified'
    : 'Not verified — not a secure redaction';
  card.appendChild(title);

  const summary = document.createElement('p');
  summary.className = 'pdf-annotations-verification-summary';
  summary.textContent =
    typeof verification.summary === 'string' && verification.summary.trim()
      ? verification.summary.trim()
      : verified
        ? 'No selectable text remains in the redacted area.'
        : 'The redacted content could not be verified as removed.';
  card.appendChild(summary);

  const meta = document.createElement('p');
  meta.className = 'pdf-annotations-verification-meta';
  const method =
    typeof verification.method === 'string' && verification.method
      ? verification.method
      : 'unknown';
  const removed = Number.isFinite(verification.removedTokenCount)
    ? verification.removedTokenCount
    : 0;
  const leaked = Number.isFinite(verification.leakedTokenCount) ? verification.leakedTokenCount : 0;
  meta.textContent = `Method: ${method} · Area tokens checked: ${removed} · Extractable in output: ${leaked}`;
  card.appendChild(meta);

  const checks = Array.isArray(verification.checks) ? verification.checks : [];
  if (checks.length) {
    const list = document.createElement('ul');
    list.className = 'pdf-annotations-verification-checks';
    for (const check of checks) {
      const item = document.createElement('li');
      const status =
        check && (check.status === 'pass' || check.status === 'fail' || check.status === 'warn')
          ? check.status
          : 'warn';
      item.className = `pdf-annotations-verification-check is-${status}`;
      const label =
        check && typeof check.label === 'string' && check.label.trim()
          ? check.label.trim()
          : check && check.id
            ? String(check.id)
            : 'Check';
      const detail = check && typeof check.detail === 'string' ? check.detail.trim() : '';
      item.textContent = `${label}${detail ? ` — ${detail}` : ''}`;
      list.appendChild(item);
    }
    card.appendChild(list);
  }

  if (typeof verification.generatedAt === 'string' && verification.generatedAt.trim()) {
    const stamp = document.createElement('p');
    stamp.className = 'pdf-annotations-verification-stamp';
    stamp.textContent = `Report generated: ${verification.generatedAt.trim()}`;
    card.appendChild(stamp);
  }

  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'btn btn-secondary pdf-annotations-verification-save';
  save.textContent = 'Save verification report…';
  save.disabled = !currentDeps || typeof currentDeps.invoke !== 'function';
  save.addEventListener('click', async () => {
    if (!currentDeps || typeof currentDeps.invoke !== 'function') return;
    const pageNumber = Number.isFinite(verification.page) ? verification.page : 1;
    save.disabled = true;
    try {
      const response = await currentDeps.invoke('save-text-file', {
        content: JSON.stringify(verification, null, 2),
        defaultName: `redaction-verification-page-${pageNumber}.json`,
        title: 'Save Redaction Verification Report',
        filters: [
          { name: 'JSON Report', extensions: ['json'] },
          { name: 'Text', extensions: ['txt'] },
        ],
      });
      if (response && response.canceled === true) {
        safeNotify('Verification report was not saved.', 'info');
      } else {
        safeNotify('Redaction verification report saved.', 'success');
      }
    } catch (err) {
      const message = sanitizeError(errorMessage(err), 'Could not save verification report.');
      setStatus(message, 'error');
      safeNotify(message, 'error');
    } finally {
      save.disabled = false;
    }
  });
  card.appendChild(save);

  return card;
}

function handleResult(session, action, result) {
  if (!isCurrent(session)) return;
  state.busy = false;
  setControlsDisabled(false);
  if (!result || result.success !== true) {
    const message = sanitizeError(result && result.error, DEFAULT_ERROR);
    setStatus(message, 'error');
    safeNotify(message, 'error');
    return;
  }
  state.succeeded = true;
  const annotations =
    action === 'list' && Array.isArray(result.annotations) ? result.annotations : [];
  const message =
    typeof result.message === 'string' && result.message.trim()
      ? result.message.trim()
      : action === 'list'
        ? `Found ${annotations.length} annotation(s)`
        : 'Done.';
  setStatus(message, 'success');
  renderResults(action, result);
  safeNotify(message, 'success');
}

function handleResultError(session, err) {
  if (!isCurrent(session)) return;
  state.busy = false;
  setControlsDisabled(false);
  const message = sanitizeError(errorMessage(err), DEFAULT_ERROR);
  setStatus(message, 'error');
  safeNotify(message, 'error');
}

function handleApply() {
  if (!state.open || state.busy || !els) return;
  clearStatus();
  clearResults();

  let payload;
  try {
    payload = buildPayload();
  } catch (err) {
    setStatus(sanitizeError(errorMessage(err), DEFAULT_ERROR), 'error');
    return;
  }

  if (!currentDeps || typeof currentDeps.invoke !== 'function') {
    setStatus('The PDF tools are unavailable in this window.', 'error');
    return;
  }

  const action = state.action;
  const session = state.session;
  state.busy = true;
  setControlsDisabled(true);
  setStatus(action === 'list' ? 'Loading annotations…' : 'Applying changes…');

  let result;
  try {
    result = currentDeps.invoke('pdf:annotations', payload);
  } catch (err) {
    handleResultError(session, err);
    return;
  }
  if (isThenable(result)) {
    Promise.resolve(result).then(
      (value) => handleResult(session, action, value),
      (err) => handleResultError(session, err)
    );
  } else {
    handleResult(session, action, result);
  }
}

function settlePending(value) {
  const resolve = state.resolve;
  state.resolve = null;
  if (state.settled) return;
  state.settled = true;
  if (resolve) resolve(value === true);
}

function handleModalClose() {
  if (modalEl) modalEl.classList.add('hidden');
  state.open = false;
  state.busy = false;
  state.session += 1;
  if (els) {
    setControlsDisabled(false);
    clearStatus();
    clearResults();
  }
  settlePending(state.succeeded);
}

function applyInitialPdfPath(value) {
  if (!els) return;
  if (typeof value !== 'string') return;
  const trimmed = value.trim();
  if (!trimmed || !/\.pdf$/i.test(trimmed)) return;
  if (els.inputPath.value.trim()) return;
  els.inputPath.value = trimmed;
}

function loadInitialPdfPath(session) {
  if (!currentDeps || typeof currentDeps.getInitialPdfPath !== 'function') return;
  let raw;
  try {
    raw = currentDeps.getInitialPdfPath();
  } catch {
    return;
  }
  if (isThenable(raw)) {
    Promise.resolve(raw).then(
      (value) => {
        if (!isCurrent(session)) return;
        applyInitialPdfPath(value);
      },
      () => {
        // Initial-path lookup is best effort; leave the field empty.
      }
    );
    return;
  }
  applyInitialPdfPath(raw);
}

/**
 * Open the PDF Annotations, Signature & Redaction modal.
 *
 * @param {object} [deps]
 * @param {(channel: string, payload: object) => (object|Promise<object>)} deps.invoke IPC bridge
 * @param {() => (string|Promise<string>)} [deps.getInitialPdfPath] current PDF path prefill
 * @param {(message: string, type?: string) => void} [deps.notify] optional toast/notification hook
 * @returns {Promise<boolean>} resolves true if any operation succeeded before close, else false
 */
function showPdfAnnotationsDialog(deps = {}) {
  return new Promise((resolve) => {
    if (modalManager && typeof modalManager.isOpen === 'function' && modalManager.isOpen()) {
      modalManager.close();
    } else if (state.open || state.resolve) {
      if (modalEl) modalEl.classList.add('hidden');
      state.open = false;
      state.busy = false;
      state.session += 1;
      settlePending(state.succeeded);
    }

    currentDeps = normalizeDeps(deps);
    ensureDialog();

    state.open = true;
    state.busy = false;
    state.session += 1;
    const session = state.session;
    state.settled = false;
    state.succeeded = false;
    state.resolve = resolve;

    resetForm();
    modalManager.open();
    if (els && els.inputPath && typeof els.inputPath.focus === 'function') {
      els.inputPath.focus();
    }
    loadInitialPdfPath(session);
  });
}

/**
 * Close the PDF Annotations dialog, resolving any pending open promise with
 * whether an operation had succeeded.
 */
function closePdfAnnotationsDialog() {
  if (!state.open) return;
  if (modalManager && typeof modalManager.isOpen === 'function' && modalManager.isOpen()) {
    modalManager.close();
  } else {
    handleModalClose();
  }
}

/**
 * @returns {boolean} whether the PDF Annotations dialog is currently open
 */
function isPdfAnnotationsDialogOpen() {
  return Boolean(
    state.open &&
    modalEl &&
    modalEl.isConnected &&
    modalManager &&
    typeof modalManager.isOpen === 'function' &&
    modalManager.isOpen()
  );
}

module.exports = {
  showPdfAnnotationsDialog,
  closePdfAnnotationsDialog,
  isPdfAnnotationsDialogOpen,
};

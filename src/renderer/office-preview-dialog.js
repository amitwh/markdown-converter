/**
 * Office Preview dialog (v5, M4.6).
 *
 * A reusable CAMS2 modal (`#office-preview-dialog`) that previews Office and
 * OpenDocument files (DOCX/PPTX/XLSX/ODT/ODP/ODS) locally before conversion.
 * The host supplies an `invoke(channel, payload)` adapter for
 * `office:pick-file`, `office:preview` and `save-text-file`, an optional
 * `getInitialPath()` reader (sync or Promise), and optional `copyText`,
 * `insertMarkdown` and `notify` callbacks.
 *
 * Document markup is never injected as HTML: the structured `sections` from
 * `src/main/OfficePreview.js` are rebuilt with DOM APIs and `textContent`.
 * Only the static shell uses `innerHTML`.
 *
 * The promise returned by `showOfficePreviewDialog` resolves `true` when a
 * preview loaded successfully during the session (any Markdown action requires
 * a loaded preview) and `false` otherwise.
 *
 * @module office-preview-dialog
 */

const OFFICE_EXTENSIONS = ['docx', 'pptx', 'xlsx', 'odt', 'odp', 'ods'];

const DEFAULT_TITLE = 'Untitled';
const DEFAULT_EXPORT_BASE = 'document';
const EMPTY_CONTENT_MESSAGE = 'No textual content found.';
const DEFAULT_PREVIEW_ERROR = 'Could not preview this Office document.';
const DEFAULT_PICK_ERROR = 'Could not open the file picker.';
const DEFAULT_SAVE_ERROR = 'Could not save the exported file.';
const DEFAULT_COPY_ERROR = 'Could not copy the Markdown.';
const DEFAULT_INSERT_ERROR = 'Could not insert Markdown into the editor.';
const DEFAULT_INVOKE_ERROR = 'Office preview is not available in this environment.';
const MAX_ERROR_LENGTH = 300;
const MAX_TITLE_LENGTH = 200;

const EXPORT_FORMATS = Object.freeze({
  markdown: {
    label: 'Markdown',
    extension: 'md',
    status: 'Exporting Markdown…',
    title: 'Export Office Preview as Markdown',
    filters: [
      { name: 'Markdown', extensions: ['md', 'markdown'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  },
  html: {
    label: 'HTML',
    extension: 'html',
    status: 'Exporting HTML…',
    title: 'Export Office Preview as HTML',
    filters: [
      { name: 'HTML', extensions: ['html', 'htm'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  },
});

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
  result: null,
  previewPath: '',
};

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
    invoke:
      typeof safe.invoke === 'function'
        ? safe.invoke
        : () => Promise.reject(new Error(DEFAULT_INVOKE_ERROR)),
    getInitialPath: typeof safe.getInitialPath === 'function' ? safe.getInitialPath : null,
    copyText: typeof safe.copyText === 'function' ? safe.copyText : null,
    insertMarkdown: typeof safe.insertMarkdown === 'function' ? safe.insertMarkdown : null,
    notify: typeof safe.notify === 'function' ? safe.notify : null,
  };
}

function extractErrorText(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value.message === 'string') {
    return value.message;
  }
  return '';
}

function sanitizeError(value, fallback) {
  const raw = extractErrorText(value);
  if (!raw) return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, MAX_ERROR_LENGTH) : fallback;
}

function sanitizeWarning(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_LENGTH);
}

function notifyBestEffort(message, type) {
  if (!currentDeps || typeof currentDeps.notify !== 'function') return;
  try {
    const outcome = currentDeps.notify(message, type);
    if (isThenable(outcome)) Promise.resolve(outcome).catch(() => {});
  } catch {
    // Notifications are best-effort only.
  }
}

function isCurrent(session) {
  return Boolean(state.open && !state.settled && session === state.session);
}

function toText(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return String(value);
}

function getExtension(filePath) {
  const normalized = toText(filePath).replace(/\\/g, '/').trim();
  if (!normalized) return '';
  const base = normalized.split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

function hasOfficeExtension(filePath) {
  return OFFICE_EXTENSIONS.includes(getExtension(filePath));
}

function basenameStem(filePath) {
  const raw = toText(filePath).trim();
  if (!raw) return '';
  const base = raw.replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return stem.trim();
}

function safeExportBase(filePath) {
  const stem = basenameStem(filePath);
  const cleaned = stem
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^\.+$/, '')
    .trim();
  return cleaned || DEFAULT_EXPORT_BASE;
}

function deriveTitle(rawTitle, filePath) {
  const cleaned = toText(rawTitle).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH);
  if (cleaned) return cleaned;
  const stem = basenameStem(filePath);
  return stem ? stem.slice(0, MAX_TITLE_LENGTH) : DEFAULT_TITLE;
}

function formatTypeLabel(type) {
  const value = toText(type).trim().toLowerCase();
  if (!value) return 'DOCUMENT';
  return value.toUpperCase().slice(0, 24);
}

function normalizeResult(raw, inputPath) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const rawType = toText(data.type).trim().toLowerCase();
  const type = /^[a-z0-9]+$/.test(rawType) ? rawType : '';
  const warnings = (Array.isArray(data.warnings) ? data.warnings : [])
    .map(sanitizeWarning)
    .filter(Boolean);
  return {
    type,
    title: deriveTitle(data.title, inputPath),
    sections: Array.isArray(data.sections) ? data.sections : [],
    text: toText(data.text),
    markdown: toText(data.markdown),
    html: toText(data.html),
    warnings,
  };
}

function clearStatus() {
  if (!els || !els.status) return;
  els.status.textContent = '';
  els.status.classList.remove(
    'office-preview-status--info',
    'office-preview-status--success',
    'office-preview-status--error'
  );
  els.status.classList.add('hidden');
  els.status.setAttribute('role', 'status');
  els.status.setAttribute('aria-live', 'polite');
}

function showStatus(message, type = 'info', options = {}) {
  if (!els || !els.status) return;
  const status = els.status;
  const text = typeof message === 'string' ? message : '';
  const warnings = (Array.isArray(options.warnings) ? options.warnings : [])
    .map(sanitizeWarning)
    .filter(Boolean);

  status.textContent = '';
  status.classList.remove(
    'hidden',
    'office-preview-status--info',
    'office-preview-status--success',
    'office-preview-status--error'
  );
  if (text === '' && warnings.length === 0) {
    clearStatus();
    return;
  }

  status.classList.add(`office-preview-status--${type}`);
  const isError = type === 'error';
  status.setAttribute('role', isError ? 'alert' : 'status');
  status.setAttribute('aria-live', isError ? 'assertive' : 'polite');

  if (text !== '') {
    const messageEl = document.createElement('div');
    messageEl.className = 'office-preview-status-message';
    messageEl.textContent = text;
    status.appendChild(messageEl);
  }
  if (warnings.length > 0) {
    const meta = document.createElement('div');
    meta.className = 'office-preview-status-meta';
    meta.textContent = `Warnings (${warnings.length}):`;
    status.appendChild(meta);
    const list = document.createElement('ul');
    list.className = 'office-preview-warnings';
    for (const warning of warnings) {
      const item = document.createElement('li');
      item.textContent = warning;
      list.appendChild(item);
    }
    status.appendChild(list);
  }
}

function clearSummary() {
  if (!els || !els.summary) return;
  els.summary.textContent = '';
  els.summary.classList.add('hidden');
}

function showSummary(result) {
  if (!els || !els.summary) return;
  const sectionCount = result.sections.length;
  const warningCount = result.warnings.length;
  const parts = [
    formatTypeLabel(result.type),
    result.title,
    `${sectionCount} ${sectionCount === 1 ? 'section' : 'sections'}`,
    `${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}`,
  ];
  els.summary.textContent = parts.join(' · ');
  els.summary.classList.remove('hidden');
}

function clearContent() {
  if (!els || !els.content) return;
  els.content.textContent = '';
}

function updateControls() {
  if (!els) return;
  const locked = Boolean(state.loading || state.busy);
  if (els.filePath) els.filePath.disabled = locked;
  if (els.browse) els.browse.disabled = locked;
  if (els.preview) els.preview.disabled = locked;

  const hasResult = Boolean(state.result);
  const hasInsert = Boolean(currentDeps && typeof currentDeps.insertMarkdown === 'function');
  const hasCopy = Boolean(currentDeps && typeof currentDeps.copyText === 'function');

  if (els.insert) {
    els.insert.classList.toggle('hidden', !hasInsert);
    els.insert.disabled = locked || !hasResult || !hasInsert;
  }
  if (els.copy) els.copy.disabled = locked || !hasResult || !hasCopy;
  if (els.exportMd) els.exportMd.disabled = locked || !hasResult;
  if (els.exportHtml) els.exportHtml.disabled = locked || !hasResult;
}

function focusBrowse() {
  if (!els || !els.browse || els.browse.disabled) return;
  if (typeof els.browse.focus === 'function') els.browse.focus();
}

function focusPath() {
  if (!els || !els.filePath || els.filePath.disabled) return;
  if (typeof els.filePath.focus === 'function') els.filePath.focus();
}

function focusPreviewButton() {
  if (!els || !els.preview || els.preview.disabled) return;
  if (typeof els.preview.focus === 'function') els.preview.focus();
}

function focusContent() {
  if (!els || !els.content) return;
  if (typeof els.content.focus === 'function') els.content.focus();
}

function invalidatePreview() {
  state.result = null;
  state.previewPath = '';
  clearSummary();
  clearContent();
  clearStatus();
  updateControls();
}

// ---------------------------------------------------------------------------
// Section rendering — all document text goes through textContent.
// ---------------------------------------------------------------------------

function clampHeadingLevel(rawLevel) {
  const level = Number(rawLevel);
  if (!Number.isFinite(level)) return 1;
  return Math.min(Math.max(Math.floor(level), 1), 4);
}

function headingTagForLevel(level) {
  // Map Office heading levels 1..4 onto h2..h4 so the dialog's own h3 header
  // is never duplicated or skipped.
  if (level <= 1) return 'h2';
  if (level === 2) return 'h3';
  return 'h4';
}

function normalizeListLevel(rawLevel) {
  const level = Number(rawLevel);
  if (!Number.isFinite(level) || level <= 0) return 0;
  return Math.min(Math.floor(level), 5);
}

function buildTable(rows) {
  const validRows = (Array.isArray(rows) ? rows : []).filter(
    (row) => Array.isArray(row) && row.length > 0
  );
  if (!validRows.length) return null;
  const table = document.createElement('table');
  table.className = 'office-preview-table';
  const tbody = document.createElement('tbody');
  for (const row of validRows) {
    const tr = document.createElement('tr');
    for (const cell of row) {
      const td = document.createElement('td');
      td.textContent = cell === null || cell === undefined ? '' : String(cell);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

function buildTruncatedNote(rowCount) {
  const note = document.createElement('p');
  note.className = 'office-preview-note';
  const count = Number.isFinite(rowCount) && rowCount > 0 ? Math.floor(rowCount) : 0;
  note.textContent = count
    ? `Showing the first ${count} ${count === 1 ? 'row' : 'rows'} (truncated).`
    : 'Content was truncated.';
  return note;
}

function appendHeading(fragment, section) {
  const text = toText(section.text);
  if (text.trim() === '') return;
  const heading = document.createElement(headingTagForLevel(clampHeadingLevel(section.level)));
  heading.className = 'office-preview-heading';
  heading.textContent = text;
  fragment.appendChild(heading);
}

function appendParagraph(fragment, section) {
  const text = toText(section.text);
  if (text.trim() === '') return;
  const paragraph = document.createElement('p');
  paragraph.className = 'office-preview-paragraph';
  paragraph.textContent = text;
  fragment.appendChild(paragraph);
}

function appendTableSection(fragment, section) {
  const rows = Array.isArray(section.rows) ? section.rows : [];
  const table = buildTable(rows);
  if (!table) return;
  fragment.appendChild(table);
  if (section.truncated === true) {
    const rowCount = rows.filter((row) => Array.isArray(row) && row.length > 0).length;
    fragment.appendChild(buildTruncatedNote(rowCount));
  }
}

function appendSlide(fragment, section) {
  const slide = document.createElement('section');
  slide.className = 'office-preview-slide';

  const numberValue = Number(section.number);
  const number = Number.isFinite(numberValue) && numberValue > 0 ? Math.floor(numberValue) : null;
  const title = toText(section.title).trim();
  const heading = document.createElement('h4');
  heading.className = 'office-preview-slide-title';
  if (number && title) heading.textContent = `Slide ${number} — ${title}`;
  else if (number) heading.textContent = `Slide ${number}`;
  else heading.textContent = title || 'Slide';
  slide.appendChild(heading);

  const paragraphs = (Array.isArray(section.paragraphs) ? section.paragraphs : [])
    .map(toText)
    .filter((text) => text.trim() !== '');
  if (paragraphs.length) {
    const list = document.createElement('ul');
    list.className = 'office-preview-slide-points';
    for (const text of paragraphs) {
      const item = document.createElement('li');
      item.textContent = text;
      list.appendChild(item);
    }
    slide.appendChild(list);
  }

  const notes = toText(section.notes).trim();
  if (notes) {
    const notesEl = document.createElement('p');
    notesEl.className = 'office-preview-slide-notes';
    notesEl.textContent = `Notes: ${notes}`;
    slide.appendChild(notesEl);
  }

  fragment.appendChild(slide);
}

function appendSheet(fragment, section) {
  const wrapper = document.createElement('section');
  wrapper.className = 'office-preview-sheet';

  const name = toText(section.name).trim() || 'Sheet';
  const heading = document.createElement('h4');
  heading.className = 'office-preview-sheet-title';
  heading.textContent = `Sheet: ${name}`;
  wrapper.appendChild(heading);

  const rows = Array.isArray(section.rows) ? section.rows : [];
  const table = buildTable(rows);
  if (table) wrapper.appendChild(table);
  if (section.truncated === true) {
    const rowCount = rows.filter((row) => Array.isArray(row) && row.length > 0).length;
    wrapper.appendChild(buildTruncatedNote(rowCount));
  }

  fragment.appendChild(wrapper);
}

function renderSections(container, sections) {
  const fragment = document.createDocumentFragment();
  let currentList = null;
  let currentOrdered = false;

  const flushList = () => {
    currentList = null;
    currentOrdered = false;
  };

  for (const raw of sections) {
    if (!raw || typeof raw !== 'object') continue;
    const kind = toText(raw.kind);

    if (kind === 'list-item') {
      const text = toText(raw.text);
      if (text.trim() === '') continue;
      const ordered = Boolean(raw.ordered);
      if (!currentList || currentOrdered !== ordered) {
        const list = document.createElement(ordered ? 'ol' : 'ul');
        list.className = 'office-preview-list';
        fragment.appendChild(list);
        currentList = list;
        currentOrdered = ordered;
      }
      const item = document.createElement('li');
      item.className = 'office-preview-list-item';
      const level = normalizeListLevel(raw.level);
      if (level > 0) item.dataset.level = String(level);
      item.textContent = text;
      currentList.appendChild(item);
      continue;
    }

    flushList();
    if (kind === 'heading') appendHeading(fragment, raw);
    else if (kind === 'paragraph') appendParagraph(fragment, raw);
    else if (kind === 'table') appendTableSection(fragment, raw);
    else if (kind === 'slide') appendSlide(fragment, raw);
    else if (kind === 'sheet') appendSheet(fragment, raw);
    else if (typeof raw.text === 'string' && raw.text.trim() !== '') {
      appendParagraph(fragment, raw);
    }
  }

  container.appendChild(fragment);
}

function renderResult(result) {
  if (!els || !els.content) return;
  const content = els.content;
  content.textContent = '';
  renderSections(content, result.sections);

  if (content.childNodes.length === 0) {
    if (result.text.trim() !== '') {
      const pre = document.createElement('pre');
      pre.className = 'office-preview-text';
      pre.textContent = result.text;
      content.appendChild(pre);
    } else {
      const empty = document.createElement('p');
      empty.className = 'office-preview-empty';
      empty.textContent = EMPTY_CONTENT_MESSAGE;
      content.appendChild(empty);
    }
  }
  content.scrollTop = 0;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function handlePathInput() {
  if (!state.open || state.loading || state.busy) return;
  if (!state.result) return;
  const value = toText(els.filePath.value).trim();
  if (value === state.previewPath) return;
  invalidatePreview();
}

function handlePathKeydown(event) {
  if (!event || event.key !== 'Enter') return;
  event.preventDefault();
  handlePreview();
}

async function handleBrowse() {
  if (!state.open || state.busy || state.loading || !currentDeps) return;
  const session = state.session;

  state.busy = true;
  updateControls();

  let result;
  try {
    result = await Promise.resolve(currentDeps.invoke('office:pick-file'));
  } catch (err) {
    if (!isCurrent(session)) return;
    state.busy = false;
    updateControls();
    showStatus(sanitizeError(err, DEFAULT_PICK_ERROR), 'error');
    focusBrowse();
    return;
  }
  if (!isCurrent(session)) return;

  state.busy = false;
  const pickedPath = result && typeof result.path === 'string' ? result.path.trim() : '';
  if (result && result.canceled !== true && pickedPath !== '') {
    els.filePath.value = pickedPath;
    invalidatePreview();
    focusPreviewButton();
    return;
  }

  updateControls();
  focusBrowse();
}

async function handlePreview() {
  if (!state.open || state.busy || state.loading || !currentDeps) return;
  const inputPath = toText(els.filePath.value).trim();
  if (!inputPath) {
    showStatus('Choose an Office file to preview.', 'error');
    focusPath();
    return;
  }

  const session = state.session;
  state.loading = true;
  state.result = null;
  state.previewPath = '';
  clearSummary();
  clearContent();
  updateControls();
  showStatus('Reading document…', 'info');

  let result;
  try {
    result = await Promise.resolve(currentDeps.invoke('office:preview', { inputPath }));
  } catch (err) {
    if (!isCurrent(session)) return;
    state.loading = false;
    updateControls();
    showStatus(sanitizeError(err, DEFAULT_PREVIEW_ERROR), 'error');
    focusPath();
    return;
  }
  if (!isCurrent(session)) return;

  state.loading = false;

  if (result && result.success === true) {
    const normalized = normalizeResult(result, inputPath);
    state.result = normalized;
    state.previewPath = inputPath;
    state.anySuccess = true;
    renderResult(normalized);
    showSummary(normalized);
    updateControls();
    showStatus(`${formatTypeLabel(normalized.type)} · ${normalized.title}`, 'success', {
      warnings: normalized.warnings,
    });
    focusContent();
    return;
  }

  const failure = result && typeof result === 'object' ? result : {};
  const errorMessage = sanitizeError(failure.error, DEFAULT_PREVIEW_ERROR);
  const failureWarnings = (Array.isArray(failure.warnings) ? failure.warnings : [])
    .map(sanitizeWarning)
    .filter(Boolean);
  updateControls();
  showStatus(errorMessage, 'error', { warnings: failureWarnings });
  focusPath();
}

async function handleCopy() {
  if (!state.open || state.busy || state.loading || !currentDeps) return;
  if (!state.result) return;
  if (typeof currentDeps.copyText !== 'function') {
    showStatus('Copying is not available in this environment.', 'error');
    return;
  }

  const session = state.session;
  const markdown = state.result.markdown;
  state.busy = true;
  updateControls();

  try {
    await Promise.resolve(currentDeps.copyText(markdown));
  } catch (err) {
    if (!isCurrent(session)) return;
    state.busy = false;
    updateControls();
    const message = sanitizeError(err, DEFAULT_COPY_ERROR);
    showStatus(message, 'error');
    notifyBestEffort(message, 'error');
    return;
  }
  if (!isCurrent(session)) return;

  state.busy = false;
  updateControls();
  showStatus('Markdown copied.', 'success');
  notifyBestEffort('Markdown copied.', 'success');
}

async function handleInsert() {
  if (!state.open || state.busy || state.loading || !currentDeps) return;
  if (!state.result || typeof currentDeps.insertMarkdown !== 'function') return;

  const session = state.session;
  const markdown = state.result.markdown;
  state.busy = true;
  updateControls();

  let outcome;
  try {
    outcome = await Promise.resolve(currentDeps.insertMarkdown(markdown));
  } catch (err) {
    if (!isCurrent(session)) return;
    state.busy = false;
    updateControls();
    const message = sanitizeError(err, DEFAULT_INSERT_ERROR);
    showStatus(message, 'error');
    notifyBestEffort(message, 'error');
    return;
  }
  if (!isCurrent(session)) return;

  if (outcome === false) {
    state.busy = false;
    updateControls();
    const message = 'Could not insert Markdown into the editor.';
    showStatus(message, 'error');
    notifyBestEffort(message, 'error');
    return;
  }

  state.busy = false;
  state.anySuccess = true;
  notifyBestEffort('Markdown inserted.', 'success');
  settle(true, { close: true });
}

async function handleExport(format) {
  if (!state.open || state.busy || state.loading || !currentDeps) return;
  if (!state.result) return;
  const spec = EXPORT_FORMATS[format];
  if (!spec) return;

  const session = state.session;
  const content = format === 'html' ? state.result.html : state.result.markdown;
  const payload = {
    content,
    defaultName: `${safeExportBase(state.previewPath)}.${spec.extension}`,
    title: spec.title,
    filters: spec.filters.map((filter) => ({
      name: filter.name,
      extensions: [...filter.extensions],
    })),
  };

  state.busy = true;
  updateControls();
  showStatus(spec.status, 'info');

  let result;
  try {
    result = await Promise.resolve(currentDeps.invoke('save-text-file', payload));
  } catch (err) {
    if (!isCurrent(session)) return;
    state.busy = false;
    updateControls();
    const message = sanitizeError(err, DEFAULT_SAVE_ERROR);
    showStatus(message, 'error');
    notifyBestEffort(message, 'error');
    return;
  }
  if (!isCurrent(session)) return;

  state.busy = false;
  updateControls();

  if (result && typeof result === 'object' && result.success === false) {
    const message = sanitizeError(result.error, DEFAULT_SAVE_ERROR);
    showStatus(message, 'error');
    notifyBestEffort(message, 'error');
    return;
  }
  if (result && typeof result === 'object' && result.canceled === true) {
    showStatus('Export canceled.', 'info');
    return;
  }

  state.anySuccess = true;
  const savedPath = result && typeof result.path === 'string' ? result.path.trim() : '';
  const message = savedPath ? `Exported to ${savedPath}` : 'Exported file.';
  showStatus(message, 'success');
  notifyBestEffort(message, 'success');
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

function settle(value, { close = false } = {}) {
  if (state.settled) return;
  state.settled = true;
  const resolve = state.resolve;
  state.resolve = null;
  if (resolve) resolve(value);
  if (close && modalManager && modalManager.isOpen()) modalManager.close();
}

function handleModalClose(event) {
  if (event && event.target !== modalEl) return;
  state.open = false;
  state.loading = false;
  state.busy = false;
  state.result = null;
  state.previewPath = '';
  state.session += 1;

  if (els) {
    if (els.filePath) els.filePath.value = '';
    clearSummary();
    clearContent();
    clearStatus();
    updateControls();
  }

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
  modalEl.id = 'office-preview-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'office-preview-dialog-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large office-preview-dialog-content">
      <div class="modal-header">
        <h3 id="office-preview-dialog-title">Office Preview</h3>
        <button type="button" class="modal-close" id="office-preview-dialog-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="office-preview-picker">
          <label for="office-preview-path">Office file</label>
          <div class="office-preview-path-row">
            <input type="text" id="office-preview-path" data-role="file-path" autocomplete="off" spellcheck="false" aria-describedby="office-preview-hint" placeholder="Path to a DOCX, PPTX, XLSX, ODT, ODP or ODS file" />
            <button type="button" class="btn btn-secondary" data-role="browse">Browse…</button>
            <button type="button" class="btn btn-primary" data-role="preview">Preview</button>
          </div>
          <p class="office-preview-hint" id="office-preview-hint">Supported formats: DOCX, PPTX, XLSX, ODT, ODP and ODS. Files are read locally and nothing is uploaded.</p>
        </div>
        <div class="office-preview-status hidden" data-role="status" role="status" aria-live="polite"></div>
        <div class="office-preview-summary hidden" data-role="summary" aria-live="polite"></div>
        <div class="office-preview-content" data-role="content" role="region" tabindex="0" aria-label="Office document preview"></div>
        <div class="office-preview-actions">
          <button type="button" class="btn btn-primary hidden" data-role="insert">Insert Markdown</button>
          <button type="button" class="btn btn-secondary" data-role="copy">Copy Markdown</button>
          <button type="button" class="btn btn-secondary" data-role="export-md">Export Markdown…</button>
          <button type="button" class="btn btn-secondary" data-role="export-html">Export HTML…</button>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-role="close" data-close>Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    status: modalEl.querySelector('[data-role="status"]'),
    filePath: modalEl.querySelector('[data-role="file-path"]'),
    browse: modalEl.querySelector('[data-role="browse"]'),
    preview: modalEl.querySelector('[data-role="preview"]'),
    summary: modalEl.querySelector('[data-role="summary"]'),
    content: modalEl.querySelector('[data-role="content"]'),
    insert: modalEl.querySelector('[data-role="insert"]'),
    copy: modalEl.querySelector('[data-role="copy"]'),
    exportMd: modalEl.querySelector('[data-role="export-md"]'),
    exportHtml: modalEl.querySelector('[data-role="export-html"]'),
    close: modalEl.querySelector('[data-role="close"]'),
  };

  els.browse.addEventListener('click', handleBrowse);
  els.preview.addEventListener('click', handlePreview);
  els.filePath.addEventListener('input', handlePathInput);
  els.filePath.addEventListener('keydown', handlePathKeydown);
  els.insert.addEventListener('click', handleInsert);
  els.copy.addEventListener('click', handleCopy);
  els.exportMd.addEventListener('click', () => handleExport('markdown'));
  els.exportHtml.addEventListener('click', () => handleExport('html'));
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

function applyInitialPath(rawPath, session) {
  if (!isCurrent(session)) return;
  const initialPath = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (initialPath && hasOfficeExtension(initialPath)) {
    els.filePath.value = initialPath;
    handlePreview();
    return;
  }
  els.filePath.value = '';
  clearStatus();
  focusBrowse();
}

function startInitialPath(session) {
  if (!currentDeps || typeof currentDeps.getInitialPath !== 'function') {
    focusBrowse();
    return;
  }

  let raw;
  try {
    raw = currentDeps.getInitialPath();
  } catch (err) {
    if (!isCurrent(session)) return;
    showStatus(sanitizeError(err, DEFAULT_PREVIEW_ERROR), 'error');
    focusBrowse();
    return;
  }

  if (isThenable(raw)) {
    state.loading = true;
    updateControls();
    showStatus('Checking current file…', 'info');
    Promise.resolve(raw).then(
      (value) => {
        if (!isCurrent(session)) return;
        state.loading = false;
        updateControls();
        applyInitialPath(value, session);
      },
      (err) => {
        if (!isCurrent(session)) return;
        state.loading = false;
        updateControls();
        showStatus(sanitizeError(err, DEFAULT_PREVIEW_ERROR), 'error');
        focusBrowse();
      }
    );
    return;
  }

  applyInitialPath(raw, session);
}

/**
 * Open the Office Preview dialog.
 *
 * @param {object} [deps]
 * @param {(channel: string, payload?: unknown) => (unknown|Promise<unknown>)} deps.invoke IPC bridge
 * @param {() => (string|Promise<string>)} [deps.getInitialPath] active file path; office files auto-preview
 * @param {(text: string) => (void|Promise<void>)} [deps.copyText] clipboard writer for Copy Markdown
 * @param {(markdown: string) => (void|Promise<void>|boolean)} [deps.insertMarkdown] inserts Markdown into the host editor
 * @param {(message: string, type?: string) => void} [deps.notify] optional toast hook
 * @returns {Promise<boolean>} true when a preview loaded successfully before closing, false otherwise
 */
function showOfficePreviewDialog(deps = {}) {
  return new Promise((resolve) => {
    if (state.open) closeOfficePreviewDialog();

    currentDeps = normalizeDeps(deps);
    ensureDialog();

    state.session += 1;
    const session = state.session;
    state.open = true;
    state.settled = false;
    state.resolve = resolve;
    state.loading = false;
    state.busy = false;
    state.anySuccess = false;
    state.result = null;
    state.previewPath = '';

    els.filePath.value = '';
    clearSummary();
    clearContent();
    clearStatus();
    updateControls();

    modalManager.open();
    startInitialPath(session);
  });
}

/**
 * Close the Office Preview dialog if it is open, resolving its promise with
 * whether a preview loaded successfully during the session.
 */
function closeOfficePreviewDialog() {
  if (!state.open) return;
  if (modalManager && modalManager.isOpen()) {
    modalManager.close();
    return;
  }
  handleModalClose();
}

/**
 * Whether the Office Preview dialog is currently open.
 * @returns {boolean}
 */
function isOfficePreviewDialogOpen() {
  return Boolean(state.open && modalManager && modalManager.isOpen());
}

module.exports = {
  showOfficePreviewDialog,
  closeOfficePreviewDialog,
  isOfficePreviewDialogOpen,
};

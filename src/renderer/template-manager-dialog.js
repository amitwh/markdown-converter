/**
 * Template & Snippet Manager Dialog (v5 M5.7).
 *
 * A reusable CAMS2 modal (`#template-manager-dialog`) listing built-in and
 * custom Markdown templates/snippets. It supports search, category filtering,
 * creating/editing/duplicating templates, inline two-click deletion, JSON
 * import/export and inserting a template into the editor.
 *
 * All template-derived strings are written with textContent / DOM attributes;
 * only the static shell uses innerHTML.
 *
 * @module template-manager-dialog
 */

const DELETE_CONFIRM_MS = 3000;
const IST_OFFSET_MS = 330 * 60 * 1000;
const PREVIEW_LENGTH = 160;
const MAX_NAME_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_CATEGORY_LENGTH = 60;
const MAX_LANGUAGE_LENGTH = 40;
const MAX_CONTENT_LENGTH = 500000;
const DEFAULT_CATEGORY = 'Custom';
const DEFAULT_SNIPPET_CATEGORY = 'General';
const DEFAULT_SNIPPET_LANGUAGE = 'text';
const SNIPPET_LANGUAGES = [
  'text',
  'markdown',
  'javascript',
  'typescript',
  'python',
  'bash',
  'shell',
  'json',
  'yaml',
  'html',
  'css',
  'sql',
  'xml',
  'java',
  'csharp',
  'go',
  'rust',
  'ruby',
  'php',
];

const DEFAULT_LOAD_ERROR = 'Could not load templates.';
const DEFAULT_SAVE_ERROR = 'Could not save template.';
const DEFAULT_DELETE_ERROR = 'Could not delete template.';
const DEFAULT_IMPORT_ERROR = 'Could not import templates.';
const DEFAULT_EXPORT_ERROR = 'Could not export templates.';
const DEFAULT_USE_ERROR = 'Could not use template.';
const DEFAULT_SNIPPET_LOAD_ERROR = 'Could not load snippets.';
const DEFAULT_SNIPPET_SAVE_ERROR = 'Could not save snippet.';
const DEFAULT_SNIPPET_DELETE_ERROR = 'Could not delete snippet.';
const DEFAULT_SNIPPET_USE_ERROR = 'Could not use snippet.';
const DEFAULT_SNIPPET_IMPORT_ERROR = 'Could not import snippets.';
const DEFAULT_SNIPPET_EXPORT_ERROR = 'Could not export snippets.';
const SNIPPET_FILE_VERSION = 1;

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
  saving: false,
  templates: [],
  search: '',
  category: 'All',
  editing: null,
  deleteConfirmId: null,
  deleteTimer: null,
  changed: false,
  tab: 'templates',
  snippets: [],
  snippetsLoaded: false,
  snippetLoading: false,
  snippetLoadError: null,
  snippetSearch: '',
  snippetCategory: 'All',
  snippetEditing: null,
  snippetDeleteConfirmId: null,
  snippetDeleteTimer: null,
  snippetBusy: false,
  snippetSaving: false,
};

let snippetIdCounter = 0;

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function fallbackInvoke(channel, payload) {
  if (
    typeof window !== 'undefined' &&
    window.electronAPI &&
    typeof window.electronAPI.invoke === 'function'
  ) {
    return payload === undefined
      ? window.electronAPI.invoke(channel)
      : window.electronAPI.invoke(channel, payload);
  }
  return Promise.reject(new Error('Template file access is unavailable in this environment.'));
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  return {
    listTemplates: typeof safe.listTemplates === 'function' ? safe.listTemplates : () => [],
    saveTemplate: typeof safe.saveTemplate === 'function' ? safe.saveTemplate : null,
    deleteTemplate: typeof safe.deleteTemplate === 'function' ? safe.deleteTemplate : null,
    importTemplates: typeof safe.importTemplates === 'function' ? safe.importTemplates : null,
    exportTemplates: typeof safe.exportTemplates === 'function' ? safe.exportTemplates : null,
    saveTextFile: typeof safe.saveTextFile === 'function' ? safe.saveTextFile : null,
    openTextFile: typeof safe.openTextFile === 'function' ? safe.openTextFile : null,
    insertContent: typeof safe.insertContent === 'function' ? safe.insertContent : null,
    copyText: typeof safe.copyText === 'function' ? safe.copyText : null,
    invoke: typeof safe.invoke === 'function' ? safe.invoke : fallbackInvoke,
    notify: typeof safe.notify === 'function' ? safe.notify : null,
    listSnippets: typeof safe.listSnippets === 'function' ? safe.listSnippets : null,
    saveSnippet: typeof safe.saveSnippet === 'function' ? safe.saveSnippet : null,
    deleteSnippet: typeof safe.deleteSnippet === 'function' ? safe.deleteSnippet : null,
  };
}

function isCurrent(session) {
  return Boolean(state.open && session === state.session);
}

function isThenable(value) {
  return Boolean(value && typeof value.then === 'function');
}

function callInvoke(channel, payload) {
  try {
    const result =
      payload === undefined ? currentDeps.invoke(channel) : currentDeps.invoke(channel, payload);
    return Promise.resolve(result);
  } catch (err) {
    return Promise.reject(err);
  }
}

function saveTextFileWithFallback(payload) {
  if (currentDeps && currentDeps.saveTextFile) {
    try {
      return Promise.resolve(currentDeps.saveTextFile(payload));
    } catch (err) {
      return Promise.reject(err);
    }
  }
  return callInvoke('save-text-file', payload);
}

function openTextFileWithFallback(payload) {
  if (currentDeps && currentDeps.openTextFile) {
    try {
      return Promise.resolve(currentDeps.openTextFile(payload));
    } catch (err) {
      return Promise.reject(err);
    }
  }
  return callInvoke('open-text-file-dialog', payload);
}

function errorText(err, fallback) {
  const raw = err && typeof err === 'object' && typeof err.message === 'string' ? err.message : err;
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 300) : fallback;
}

function toStr(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function notify(message, type) {
  if (!currentDeps || !currentDeps.notify) return;
  try {
    const result = currentDeps.notify(message, type);
    if (isThenable(result)) Promise.resolve(result).catch(() => {});
  } catch {
    // Notifications are best-effort only.
  }
}

function renderLucideIcons() {
  try {
    if (
      typeof window !== 'undefined' &&
      window.Lucide &&
      typeof window.Lucide.createIcons === 'function'
    ) {
      window.Lucide.createIcons();
    }
  } catch {
    // Icons are decorative.
  }
}

function todayIstDate() {
  return new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function nowIstIso() {
  return new Date(Date.now() + IST_OFFSET_MS).toISOString().replace('Z', '+05:30');
}

function showStatus(message, type = 'info') {
  if (!els || !els.status) return;
  els.status.textContent = message;
  els.status.classList.remove(
    'hidden',
    'template-manager-status--info',
    'template-manager-status--success',
    'template-manager-status--error'
  );
  els.status.classList.add(`template-manager-status--${type}`);
}

function clearStatus() {
  if (!els || !els.status) return;
  els.status.textContent = '';
  els.status.classList.remove(
    'template-manager-status--info',
    'template-manager-status--success',
    'template-manager-status--error'
  );
  els.status.classList.add('hidden');
}

function reportError(message, type = 'error') {
  showStatus(message, type);
  notify(message, type);
}

function renderImportErrors(errors) {
  if (!els || !els.importErrors) return;
  els.importErrors.textContent = '';
  if (!Array.isArray(errors) || errors.length === 0) {
    els.importErrors.classList.add('hidden');
    return;
  }
  errors.forEach((message) => {
    if (typeof message !== 'string' || !message.trim()) return;
    const item = document.createElement('li');
    item.className = 'template-manager-error-item';
    item.textContent = message.slice(0, 300);
    els.importErrors.appendChild(item);
  });
  els.importErrors.classList.toggle('hidden', els.importErrors.children.length === 0);
}

function clearImportErrors() {
  renderImportErrors([]);
}

function markInvalidField(field) {
  if (!els) return;
  const entries = [
    ['name', els.formName],
    ['description', els.formDescription],
    ['category', els.formCategory],
    ['content', els.formContent],
  ];
  for (const [key, input] of entries) {
    if (!input) continue;
    if (key === field) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
}

function showFormError(message, field = null) {
  if (!els || !els.formError) return;
  els.formError.textContent = message || '';
  els.formError.classList.toggle('hidden', !message);
  markInvalidField(field);
}

function clearFormError() {
  showFormError('', null);
}

function showSnippetStatus(message, type = 'info') {
  if (!els || !els.snippetStatus) return;
  els.snippetStatus.textContent = message;
  els.snippetStatus.classList.remove(
    'hidden',
    'snippet-manager-status--info',
    'snippet-manager-status--success',
    'snippet-manager-status--error'
  );
  els.snippetStatus.classList.add(`snippet-manager-status--${type}`);
}

function clearSnippetStatus() {
  if (!els || !els.snippetStatus) return;
  els.snippetStatus.textContent = '';
  els.snippetStatus.classList.remove(
    'snippet-manager-status--info',
    'snippet-manager-status--success',
    'snippet-manager-status--error'
  );
  els.snippetStatus.classList.add('hidden');
}

function reportSnippetError(message, type = 'error') {
  showSnippetStatus(message, type);
  notify(message, type);
}

function renderSnippetImportErrors(errors) {
  if (!els || !els.snippetImportErrors) return;
  els.snippetImportErrors.textContent = '';
  if (!Array.isArray(errors) || errors.length === 0) {
    els.snippetImportErrors.classList.add('hidden');
    return;
  }
  errors.forEach((message) => {
    if (typeof message !== 'string' || !message.trim()) return;
    const item = document.createElement('li');
    item.className = 'template-manager-error-item';
    item.textContent = message.slice(0, 300);
    els.snippetImportErrors.appendChild(item);
  });
  els.snippetImportErrors.classList.toggle('hidden', els.snippetImportErrors.children.length === 0);
}

function clearSnippetImportErrors() {
  renderSnippetImportErrors([]);
}

function markSnippetInvalidField(field) {
  if (!els) return;
  const entries = [
    ['name', els.snippetName],
    ['language', els.snippetLanguage],
    ['category', els.snippetCategory],
    ['description', els.snippetDescription],
    ['code', els.snippetCode],
  ];
  for (const [key, input] of entries) {
    if (!input) continue;
    if (key === field) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
}

function showSnippetFormError(message, field = null) {
  if (!els || !els.snippetFormError) return;
  els.snippetFormError.textContent = message || '';
  els.snippetFormError.classList.toggle('hidden', !message);
  markSnippetInvalidField(field);
}

function clearSnippetFormError() {
  showSnippetFormError('', null);
}

function clearSnippetDeleteTimer() {
  if (state.snippetDeleteTimer !== null) {
    clearTimeout(state.snippetDeleteTimer);
    state.snippetDeleteTimer = null;
  }
}

function armSnippetDeleteTimer() {
  clearSnippetDeleteTimer();
  state.snippetDeleteTimer = setTimeout(() => {
    state.snippetDeleteTimer = null;
    if (!state.open || !state.snippetDeleteConfirmId) return;
    state.snippetDeleteConfirmId = null;
    renderSnippets();
  }, DELETE_CONFIRM_MS);
}

function clearDeleteTimer() {
  if (state.deleteTimer !== null) {
    clearTimeout(state.deleteTimer);
    state.deleteTimer = null;
  }
}

function armDeleteTimer() {
  clearDeleteTimer();
  state.deleteTimer = setTimeout(() => {
    state.deleteTimer = null;
    if (!state.open || !state.deleteConfirmId) return;
    state.deleteConfirmId = null;
    render();
  }, DELETE_CONFIRM_MS);
}

function normalizeTemplate(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = toStr(raw.id) || `template-${index + 1}`;
  const name = toStr(raw.name) || id;
  return {
    id,
    name,
    description: toStr(raw.description),
    category: toStr(raw.category) || DEFAULT_CATEGORY,
    content: toStr(raw.content),
    builtIn: raw.builtIn === true,
  };
}

function normalizeTemplates(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeTemplate).filter(Boolean);
}

function normalizeSnippet(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = toStr(raw.id) || `snippet-${index + 1}`;
  const name = toStr(raw.name) || toStr(raw.title) || id;
  const rawCode = raw.code !== undefined && raw.code !== null ? raw.code : raw.content;
  const code = toStr(rawCode);
  const extra = {};
  for (const key of Object.keys(raw)) {
    if (
      key === 'id' ||
      key === 'name' ||
      key === 'title' ||
      key === 'language' ||
      key === 'category' ||
      key === 'description' ||
      key === 'code' ||
      key === 'content'
    ) {
      continue;
    }
    extra[key] = raw[key];
  }
  return {
    ...extra,
    id,
    name,
    language: toStr(raw.language).trim() || DEFAULT_SNIPPET_LANGUAGE,
    category: toStr(raw.category).trim() || DEFAULT_SNIPPET_CATEGORY,
    description: toStr(raw.description),
    code,
    content: code,
  };
}

function normalizeSnippets(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeSnippet).filter(Boolean);
}

function generateUniqueSnippetId(taken) {
  const stamp = Date.now().toString(36);
  let id;
  do {
    snippetIdCounter += 1;
    const salt = Math.random().toString(36).slice(2, 8);
    id = `snippet-${stamp}-${snippetIdCounter}-${salt}`;
  } while (taken.has(id));
  return id;
}

function generateSnippetId() {
  return generateUniqueSnippetId(new Set(state.snippets.map((snippet) => snippet.id)));
}

function filterSnippets(snippets, query, category) {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  return snippets.filter((snippet) => {
    if (category !== 'All' && snippet.category !== category) return false;
    if (!q) return true;
    return (
      snippet.name.toLowerCase().includes(q) ||
      snippet.language.toLowerCase().includes(q) ||
      snippet.category.toLowerCase().includes(q) ||
      snippet.description.toLowerCase().includes(q) ||
      snippet.code.toLowerCase().includes(q)
    );
  });
}

function previewContent(content) {
  const text = typeof content === 'string' ? content : '';
  if (!text.trim()) return '(No content)';
  if (text.length <= PREVIEW_LENGTH) return text;
  return `${text.slice(0, PREVIEW_LENGTH)}…`;
}

function controlDisabled() {
  return Boolean(state.loading || state.busy || state.saving);
}

function makeButton(label, className, role) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.setAttribute('data-role', role);
  return button;
}

function makeSpan(className, text) {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = text;
  return span;
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'template-manager-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'template-manager-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large template-manager-dialog-content">
      <div class="modal-header">
        <h3 id="template-manager-title">Templates &amp; Snippets</h3>
        <button type="button" class="modal-close" id="template-manager-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="template-manager-status hidden" id="template-manager-status" data-role="status" role="status" aria-live="polite"></div>
        <div class="template-manager-tabs" id="template-manager-tabs" role="tablist" aria-label="Template manager sections">
          <button type="button" class="template-manager-tab" id="template-manager-tab-templates" data-role="tab-templates" role="tab" aria-selected="true" aria-controls="template-manager-panel-templates">Templates</button>
          <button type="button" class="template-manager-tab" id="template-manager-tab-snippets" data-role="tab-snippets" role="tab" aria-selected="false" aria-controls="template-manager-panel-snippets" tabindex="-1">Snippets</button>
        </div>
        <div class="template-manager-panel" id="template-manager-panel-templates" data-role="panel-templates" role="tabpanel" aria-labelledby="template-manager-tab-templates">
          <ul class="template-manager-errors hidden" id="template-manager-import-errors" data-role="import-errors" aria-label="Import errors"></ul>
          <p class="template-manager-summary" id="template-manager-summary" data-role="summary"></p>
          <div class="template-manager-controls">
            <input type="search" id="template-manager-search" data-role="search" placeholder="Search templates…" aria-label="Search templates" />
            <select id="template-manager-category" data-role="category" aria-label="Filter by category"></select>
            <button type="button" id="template-manager-new" class="btn btn-primary" data-role="new">New Template</button>
            <button type="button" id="template-manager-import" class="btn btn-secondary" data-role="import">Import JSON…</button>
            <button type="button" id="template-manager-export" class="btn btn-secondary" data-role="export">Export Custom JSON…</button>
          </div>
          <div class="template-manager-form hidden" id="template-manager-form" data-role="form">
            <h4 class="template-manager-form-heading" id="template-manager-form-heading"></h4>
            <div class="template-manager-form-error hidden" id="template-manager-form-error" data-role="form-error" role="alert"></div>
            <div class="template-manager-field">
              <label for="template-manager-form-name">Name</label>
              <input type="text" id="template-manager-form-name" maxlength="120" />
            </div>
            <div class="template-manager-field">
              <label for="template-manager-form-description">Description</label>
              <input type="text" id="template-manager-form-description" maxlength="500" placeholder="Optional summary" />
            </div>
            <div class="template-manager-field">
              <label for="template-manager-form-category">Category</label>
              <input type="text" id="template-manager-form-category" maxlength="60" list="template-manager-category-options" placeholder="e.g. Writing" />
              <datalist id="template-manager-category-options"></datalist>
            </div>
            <div class="template-manager-field">
              <label for="template-manager-form-content">Content (Markdown)</label>
              <textarea id="template-manager-form-content" class="template-manager-form-content" rows="12" spellcheck="false"></textarea>
            </div>
            <div class="template-manager-form-actions">
              <button type="button" class="btn btn-secondary" id="template-manager-form-cancel" data-role="cancel-edit">Cancel</button>
              <button type="button" class="btn btn-primary" id="template-manager-form-save" data-role="save">Save Template</button>
            </div>
          </div>
          <div class="template-manager-list" id="template-manager-list" data-role="list"></div>
        </div>
        <div class="template-manager-panel hidden" id="template-manager-panel-snippets" data-role="panel-snippets" role="tabpanel" aria-labelledby="template-manager-tab-snippets">
          <div class="snippet-manager-status hidden" id="template-manager-snippet-status" data-role="snippets-status" role="status" aria-live="polite"></div>
          <ul class="template-manager-errors hidden" id="template-manager-snippet-import-errors" data-role="snippet-import-errors" aria-label="Snippet import errors"></ul>
          <p class="snippet-manager-summary" id="template-manager-snippet-summary" data-role="snippet-summary"></p>
          <div class="snippet-manager-controls">
            <input type="search" id="template-manager-snippet-search" data-role="snippets-search" placeholder="Search snippets…" aria-label="Search snippets" />
            <select id="template-manager-snippet-category-filter" data-role="snippet-category-filter" aria-label="Filter snippets by category"></select>
            <button type="button" id="template-manager-snippet-new" class="btn btn-primary" data-role="snippet-new">New Snippet</button>
            <button type="button" id="template-manager-snippet-import" class="btn btn-secondary" data-role="snippet-import">Import JSON…</button>
            <button type="button" id="template-manager-snippet-export" class="btn btn-secondary" data-role="snippet-export">Export JSON…</button>
          </div>
          <div class="snippet-manager-form hidden" id="template-manager-snippet-form" data-role="snippet-form">
            <h4 class="snippet-manager-form-heading" id="template-manager-snippet-form-heading"></h4>
            <div class="snippet-manager-form-error hidden" id="template-manager-snippet-form-error" data-role="snippet-form-error" role="alert"></div>
            <div class="snippet-manager-field">
              <label for="template-manager-snippet-name">Name</label>
              <input type="text" id="template-manager-snippet-name" data-role="snippet-name" maxlength="120" />
            </div>
            <div class="snippet-manager-field-row">
              <div class="snippet-manager-field">
                <label for="template-manager-snippet-language">Language</label>
                <input type="text" id="template-manager-snippet-language" data-role="snippet-language" maxlength="40" list="template-manager-snippet-language-options" placeholder="text" />
              </div>
              <div class="snippet-manager-field">
                <label for="template-manager-snippet-category">Category</label>
                <input type="text" id="template-manager-snippet-category" data-role="snippet-category" maxlength="60" list="template-manager-snippet-category-options" placeholder="General" />
              </div>
            </div>
            <div class="snippet-manager-field">
              <label for="template-manager-snippet-description">Description</label>
              <input type="text" id="template-manager-snippet-description" data-role="snippet-description" maxlength="500" placeholder="Optional summary" />
            </div>
            <div class="snippet-manager-field">
              <label for="template-manager-snippet-code">Code</label>
              <textarea id="template-manager-snippet-code" data-role="snippet-code" class="snippet-manager-form-code" rows="10" spellcheck="false"></textarea>
            </div>
            <div class="snippet-manager-form-actions">
              <button type="button" class="btn btn-secondary" id="template-manager-snippet-form-cancel" data-role="snippet-form-cancel">Cancel</button>
              <button type="button" class="btn btn-primary" id="template-manager-snippet-form-save" data-role="snippet-form-save">Save Snippet</button>
            </div>
          </div>
          <div class="snippet-manager-list" id="template-manager-snippet-list" data-role="snippet-list"></div>
          <datalist id="template-manager-snippet-language-options"></datalist>
          <datalist id="template-manager-snippet-category-options"></datalist>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" id="template-manager-close-footer" class="btn btn-secondary" data-close>Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    status: modalEl.querySelector('#template-manager-status'),
    importErrors: modalEl.querySelector('#template-manager-import-errors'),
    summary: modalEl.querySelector('#template-manager-summary'),
    search: modalEl.querySelector('#template-manager-search'),
    category: modalEl.querySelector('#template-manager-category'),
    newBtn: modalEl.querySelector('#template-manager-new'),
    importBtn: modalEl.querySelector('#template-manager-import'),
    exportBtn: modalEl.querySelector('#template-manager-export'),
    form: modalEl.querySelector('#template-manager-form'),
    formHeading: modalEl.querySelector('#template-manager-form-heading'),
    formError: modalEl.querySelector('#template-manager-form-error'),
    formName: modalEl.querySelector('#template-manager-form-name'),
    formDescription: modalEl.querySelector('#template-manager-form-description'),
    formCategory: modalEl.querySelector('#template-manager-form-category'),
    categoryOptions: modalEl.querySelector('#template-manager-category-options'),
    formContent: modalEl.querySelector('#template-manager-form-content'),
    formSave: modalEl.querySelector('#template-manager-form-save'),
    formCancel: modalEl.querySelector('#template-manager-form-cancel'),
    list: modalEl.querySelector('#template-manager-list'),
    tablist: modalEl.querySelector('#template-manager-tabs'),
    tabTemplates: modalEl.querySelector('#template-manager-tab-templates'),
    tabSnippets: modalEl.querySelector('#template-manager-tab-snippets'),
    panelTemplates: modalEl.querySelector('#template-manager-panel-templates'),
    panelSnippets: modalEl.querySelector('#template-manager-panel-snippets'),
    snippetStatus: modalEl.querySelector('#template-manager-snippet-status'),
    snippetImportErrors: modalEl.querySelector('#template-manager-snippet-import-errors'),
    snippetSummary: modalEl.querySelector('#template-manager-snippet-summary'),
    snippetSearch: modalEl.querySelector('#template-manager-snippet-search'),
    snippetCategoryFilter: modalEl.querySelector('#template-manager-snippet-category-filter'),
    snippetNew: modalEl.querySelector('#template-manager-snippet-new'),
    snippetImport: modalEl.querySelector('#template-manager-snippet-import'),
    snippetExport: modalEl.querySelector('#template-manager-snippet-export'),
    snippetForm: modalEl.querySelector('#template-manager-snippet-form'),
    snippetFormHeading: modalEl.querySelector('#template-manager-snippet-form-heading'),
    snippetFormError: modalEl.querySelector('#template-manager-snippet-form-error'),
    snippetName: modalEl.querySelector('#template-manager-snippet-name'),
    snippetLanguage: modalEl.querySelector('#template-manager-snippet-language'),
    snippetCategory: modalEl.querySelector('#template-manager-snippet-category'),
    snippetDescription: modalEl.querySelector('#template-manager-snippet-description'),
    snippetCode: modalEl.querySelector('#template-manager-snippet-code'),
    snippetFormSave: modalEl.querySelector('#template-manager-snippet-form-save'),
    snippetFormCancel: modalEl.querySelector('#template-manager-snippet-form-cancel'),
    snippetList: modalEl.querySelector('#template-manager-snippet-list'),
    snippetLanguageOptions: modalEl.querySelector('#template-manager-snippet-language-options'),
    snippetCategoryOptions: modalEl.querySelector('#template-manager-snippet-category-options'),
  };
  els.formFields = [els.formName, els.formDescription, els.formCategory, els.formContent];
  els.snippetFields = [
    els.snippetName,
    els.snippetLanguage,
    els.snippetCategory,
    els.snippetDescription,
    els.snippetCode,
  ];

  for (const language of SNIPPET_LANGUAGES) {
    const option = document.createElement('option');
    option.value = language;
    els.snippetLanguageOptions.appendChild(option);
  }

  els.search.addEventListener('input', handleSearchInput);
  els.category.addEventListener('change', handleCategoryChange);
  els.newBtn.addEventListener('click', handleOpenCreate);
  els.importBtn.addEventListener('click', handleImport);
  els.exportBtn.addEventListener('click', handleExport);
  els.formCancel.addEventListener('click', handleCancelEdit);
  els.formSave.addEventListener('click', handleSubmitForm);
  els.tabTemplates.addEventListener('click', () => handleTabClick('templates'));
  els.tabSnippets.addEventListener('click', () => handleTabClick('snippets'));
  els.tablist.addEventListener('keydown', handleTabKeydown);
  els.snippetSearch.addEventListener('input', handleSnippetSearchInput);
  els.snippetCategoryFilter.addEventListener('change', handleSnippetCategoryChange);
  els.snippetNew.addEventListener('click', handleSnippetOpenCreate);
  els.snippetImport.addEventListener('click', handleSnippetImport);
  els.snippetExport.addEventListener('click', handleSnippetExport);
  els.snippetFormCancel.addEventListener('click', handleSnippetCancelEdit);
  els.snippetFormSave.addEventListener('click', handleSnippetSubmitForm);
  modalEl.addEventListener('modal:close', handleModalClose);

  const ModalManager = getModalManager();
  modalManager = new ModalManager(modalEl, { focusFirst: false });
  renderLucideIcons();
}

function ensureDialog() {
  if (modalEl && modalEl.isConnected) return;
  if (modalManager && modalManager.isOpen()) modalManager.close();
  modalEl = null;
  modalManager = null;
  els = null;
  buildDialogDom();
}

function emptyMessage(text, className = 'template-manager-empty') {
  const empty = document.createElement('div');
  empty.className = className;
  empty.setAttribute('data-role', 'empty');
  empty.textContent = text;
  return empty;
}

function compareLabels(left, right) {
  const a = String(left || '').toLowerCase();
  const b = String(right || '').toLowerCase();
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function buildCard(template) {
  const card = document.createElement('div');
  card.className = 'template-manager-card';
  card.dataset.templateId = template.id;
  card.dataset.builtIn = String(template.builtIn);

  const header = document.createElement('div');
  header.className = 'template-manager-card-header';

  const title = document.createElement('h4');
  title.className = 'template-manager-card-title';
  title.textContent = template.name;

  const meta = document.createElement('div');
  meta.className = 'template-manager-card-meta';
  meta.append(
    makeSpan('template-manager-badge template-manager-badge--category', template.category),
    makeSpan(
      template.builtIn
        ? 'template-manager-badge template-manager-badge--built-in'
        : 'template-manager-badge template-manager-badge--custom',
      template.builtIn ? 'Built-in' : 'Custom'
    )
  );
  header.append(title, meta);
  card.appendChild(header);

  if (template.description) {
    const description = document.createElement('p');
    description.className = 'template-manager-card-description';
    description.textContent = template.description;
    card.appendChild(description);
  }

  const preview = document.createElement('pre');
  preview.className = 'template-manager-card-preview';
  preview.tabIndex = 0;
  preview.textContent = previewContent(template.content);
  card.appendChild(preview);

  const actions = document.createElement('div');
  actions.className = 'template-manager-card-actions';

  const disabled = controlDisabled();
  const useButton = makeButton('Insert', 'btn btn-primary', 'use');
  useButton.disabled = disabled;
  useButton.addEventListener('click', () => handleUse(template));
  actions.appendChild(useButton);

  if (template.builtIn) {
    const duplicateButton = makeButton('Duplicate', 'btn btn-secondary', 'duplicate');
    duplicateButton.disabled = disabled;
    duplicateButton.addEventListener('click', () => handleOpenDuplicate(template));
    actions.appendChild(duplicateButton);
  } else if (state.deleteConfirmId === template.id) {
    const warning = document.createElement('span');
    warning.className = 'template-manager-delete-warning';
    warning.textContent = 'Delete this template?';
    const confirmButton = makeButton('Confirm delete', 'btn btn-danger', 'confirm-delete');
    confirmButton.disabled = disabled;
    confirmButton.addEventListener('click', () => handleConfirmDelete(template));
    const cancelButton = makeButton('Cancel', 'btn btn-secondary', 'cancel-delete');
    cancelButton.disabled = disabled;
    cancelButton.addEventListener('click', handleCancelDelete);
    actions.append(warning, confirmButton, cancelButton);
  } else {
    const editButton = makeButton('Edit', 'btn btn-secondary', 'edit');
    editButton.disabled = disabled;
    editButton.addEventListener('click', () => handleOpenEdit(template));
    const deleteButton = makeButton('Delete', 'btn btn-secondary', 'delete');
    deleteButton.disabled = disabled;
    deleteButton.addEventListener('click', () => handleRequestDelete(template));
    actions.append(editButton, deleteButton);
  }

  card.appendChild(actions);
  return card;
}

function renderSummary() {
  if (!els || !els.summary) return;
  const total = state.templates.length;
  const builtIn = state.templates.filter((template) => template.builtIn).length;
  const custom = total - builtIn;
  els.summary.textContent = `${total} ${total === 1 ? 'template' : 'templates'} · ${builtIn} built-in · ${custom} custom`;
}

function renderCategoryOptions() {
  if (!els || !els.category) return;
  const categories = Array.from(
    new Set(state.templates.map((template) => template.category).filter(Boolean))
  ).sort(compareLabels);
  if (state.category !== 'All' && !categories.includes(state.category)) {
    state.category = 'All';
  }
  els.category.textContent = '';
  const allOption = document.createElement('option');
  allOption.value = 'All';
  allOption.textContent = 'All categories';
  els.category.appendChild(allOption);
  for (const category of categories) {
    const option = document.createElement('option');
    option.value = category;
    option.textContent = category;
    els.category.appendChild(option);
  }
  els.category.value = state.category;

  if (els.categoryOptions) {
    els.categoryOptions.textContent = '';
    for (const category of categories) {
      const option = document.createElement('option');
      option.value = category;
      els.categoryOptions.appendChild(option);
    }
  }
}

function renderFormState() {
  if (!els || !els.form) return;
  if (state.editing) {
    els.form.classList.remove('hidden');
    els.formHeading.textContent =
      state.editing.mode === 'edit'
        ? 'Edit template'
        : state.editing.mode === 'duplicate'
          ? 'Duplicate template'
          : 'New template';
  } else {
    els.form.classList.add('hidden');
    els.formHeading.textContent = '';
    clearFormError();
  }
}

function snippetControlsDisabled() {
  return Boolean(
    controlDisabled() || state.snippetLoading || state.snippetBusy || state.snippetSaving
  );
}

function updateControls() {
  if (!els) return;
  const blocked = controlDisabled();
  els.newBtn.disabled = blocked;
  els.importBtn.disabled = blocked;
  els.exportBtn.disabled = blocked;
  els.formSave.disabled = blocked;
  els.formCancel.disabled = state.saving || state.busy;
  for (const field of els.formFields) field.disabled = blocked;
  if (els.list) {
    els.list.querySelectorAll('button').forEach((button) => {
      button.disabled = blocked;
    });
  }
  const snippetBlocked = snippetControlsDisabled();
  els.snippetNew.disabled = snippetBlocked;
  els.snippetImport.disabled = snippetBlocked;
  els.snippetExport.disabled = snippetBlocked;
  els.snippetSearch.disabled = snippetBlocked;
  els.snippetCategoryFilter.disabled = snippetBlocked;
  els.snippetFormSave.disabled = snippetBlocked;
  els.snippetFormCancel.disabled = state.snippetSaving || state.snippetBusy;
  for (const field of els.snippetFields) field.disabled = snippetBlocked;
  if (els.snippetList) {
    els.snippetList.querySelectorAll('button').forEach((button) => {
      button.disabled = snippetBlocked;
    });
  }
  const anyBusy = blocked || state.snippetLoading || state.snippetBusy || state.snippetSaving;
  if (modalEl) modalEl.setAttribute('aria-busy', anyBusy ? 'true' : 'false');
}

function filterTemplates(templates, query, category) {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  return templates.filter((template) => {
    if (category !== 'All' && template.category !== category) return false;
    if (!q) return true;
    return (
      template.name.toLowerCase().includes(q) ||
      template.description.toLowerCase().includes(q) ||
      template.category.toLowerCase().includes(q) ||
      template.content.toLowerCase().includes(q)
    );
  });
}

function render() {
  if (!els) return;
  renderSummary();
  renderCategoryOptions();
  renderFormState();
  updateControls();

  els.list.textContent = '';
  if (state.loading) {
    els.list.appendChild(emptyMessage('Loading templates…'));
    return;
  }
  if (state.templates.length === 0) {
    els.list.appendChild(emptyMessage('No templates available.'));
    return;
  }
  const filtered = filterTemplates(state.templates, state.search, state.category);
  if (filtered.length === 0) {
    els.list.appendChild(emptyMessage('No templates match your search.'));
    return;
  }
  filtered.forEach((template) => els.list.appendChild(buildCard(template)));
}

function renderTabs() {
  if (!els) return;
  const templatesActive = state.tab !== 'snippets';
  els.tabTemplates.setAttribute('aria-selected', templatesActive ? 'true' : 'false');
  els.tabSnippets.setAttribute('aria-selected', templatesActive ? 'false' : 'true');
  els.tabTemplates.tabIndex = templatesActive ? 0 : -1;
  els.tabSnippets.tabIndex = templatesActive ? -1 : 0;
  els.panelTemplates.classList.toggle('hidden', !templatesActive);
  els.panelSnippets.classList.toggle('hidden', templatesActive);
}

function buildSnippetCard(snippet) {
  const card = document.createElement('div');
  card.className = 'snippet-manager-card';
  card.dataset.snippetId = snippet.id;

  const header = document.createElement('div');
  header.className = 'snippet-manager-card-header';

  const title = document.createElement('h4');
  title.className = 'snippet-manager-card-title';
  title.textContent = snippet.name;

  const meta = document.createElement('div');
  meta.className = 'snippet-manager-card-meta';
  meta.append(
    makeSpan('snippet-manager-badge snippet-manager-badge--language', snippet.language),
    makeSpan('snippet-manager-badge snippet-manager-badge--category', snippet.category)
  );
  header.append(title, meta);
  card.appendChild(header);

  if (snippet.description) {
    const description = document.createElement('p');
    description.className = 'snippet-manager-card-description';
    description.textContent = snippet.description;
    card.appendChild(description);
  }

  const preview = document.createElement('pre');
  preview.className = 'snippet-manager-card-preview';
  preview.tabIndex = 0;
  preview.textContent = previewContent(snippet.code);
  card.appendChild(preview);

  const actions = document.createElement('div');
  actions.className = 'snippet-manager-card-actions';

  const disabled = snippetControlsDisabled();
  const insertButton = makeButton('Insert', 'btn btn-primary', 'snippet-insert');
  insertButton.setAttribute('data-action', 'insert');
  insertButton.disabled = disabled;
  insertButton.addEventListener('click', () => handleSnippetInsert(snippet));
  actions.appendChild(insertButton);

  if (state.snippetDeleteConfirmId === snippet.id) {
    const warning = document.createElement('span');
    warning.className = 'snippet-manager-delete-warning';
    warning.textContent = 'Delete this snippet?';
    const confirmButton = makeButton('Confirm delete', 'btn btn-danger', 'snippet-confirm-delete');
    confirmButton.setAttribute('data-action', 'confirm-delete');
    confirmButton.disabled = disabled;
    confirmButton.addEventListener('click', () => handleSnippetConfirmDelete(snippet));
    const cancelButton = makeButton('Cancel', 'btn btn-secondary', 'snippet-cancel-delete');
    cancelButton.setAttribute('data-action', 'cancel-delete');
    cancelButton.disabled = disabled;
    cancelButton.addEventListener('click', handleSnippetCancelDelete);
    actions.append(warning, confirmButton, cancelButton);
  } else {
    const editButton = makeButton('Edit', 'btn btn-secondary', 'snippet-edit');
    editButton.setAttribute('data-action', 'edit');
    editButton.disabled = disabled;
    editButton.addEventListener('click', () => handleSnippetOpenEdit(snippet));
    const deleteButton = makeButton('Delete', 'btn btn-secondary', 'snippet-delete');
    deleteButton.setAttribute('data-action', 'delete');
    deleteButton.disabled = disabled;
    deleteButton.addEventListener('click', () => handleSnippetRequestDelete(snippet));
    actions.append(editButton, deleteButton);
  }

  card.appendChild(actions);
  return card;
}

function renderSnippetSummary() {
  if (!els || !els.snippetSummary) return;
  const total = state.snippets.length;
  els.snippetSummary.textContent = `${total} ${total === 1 ? 'snippet' : 'snippets'}`;
}

function renderSnippetCategoryOptions() {
  if (!els || !els.snippetCategoryFilter) return;
  const categories = Array.from(
    new Set(state.snippets.map((snippet) => snippet.category).filter(Boolean))
  ).sort(compareLabels);
  if (state.snippetCategory !== 'All' && !categories.includes(state.snippetCategory)) {
    state.snippetCategory = 'All';
  }
  els.snippetCategoryFilter.textContent = '';
  const allOption = document.createElement('option');
  allOption.value = 'All';
  allOption.textContent = 'All categories';
  els.snippetCategoryFilter.appendChild(allOption);
  for (const category of categories) {
    const option = document.createElement('option');
    option.value = category;
    option.textContent = category;
    els.snippetCategoryFilter.appendChild(option);
  }
  els.snippetCategoryFilter.value = state.snippetCategory;

  if (els.snippetCategoryOptions) {
    els.snippetCategoryOptions.textContent = '';
    for (const category of categories) {
      const option = document.createElement('option');
      option.value = category;
      els.snippetCategoryOptions.appendChild(option);
    }
  }
}

function renderSnippetFormState() {
  if (!els || !els.snippetForm) return;
  if (state.snippetEditing) {
    els.snippetForm.classList.remove('hidden');
    els.snippetFormHeading.textContent =
      state.snippetEditing.mode === 'edit' ? 'Edit snippet' : 'New snippet';
  } else {
    els.snippetForm.classList.add('hidden');
    els.snippetFormHeading.textContent = '';
    clearSnippetFormError();
  }
}

function renderSnippetList() {
  if (!els || !els.snippetList) return;
  els.snippetList.textContent = '';
  if (state.snippetLoading) {
    els.snippetList.appendChild(emptyMessage('Loading snippets…', 'snippet-manager-empty'));
    return;
  }
  if (state.snippets.length === 0) {
    if (state.snippetLoadError) {
      els.snippetList.appendChild(
        emptyMessage('Could not load snippets.', 'snippet-manager-empty')
      );
      return;
    }
    els.snippetList.appendChild(emptyMessage('No snippets saved yet.', 'snippet-manager-empty'));
    return;
  }
  const filtered = filterSnippets(state.snippets, state.snippetSearch, state.snippetCategory);
  if (filtered.length === 0) {
    els.snippetList.appendChild(
      emptyMessage('No snippets match your search.', 'snippet-manager-empty')
    );
    return;
  }
  filtered.forEach((snippet) => els.snippetList.appendChild(buildSnippetCard(snippet)));
}

function renderSnippets() {
  if (!els) return;
  renderSnippetSummary();
  renderSnippetCategoryOptions();
  renderSnippetFormState();
  renderSnippetList();
  updateControls();
}

function fillForm(values = {}) {
  if (!els) return;
  els.formName.value = values.name || '';
  els.formDescription.value = values.description || '';
  els.formCategory.value = values.category || '';
  els.formContent.value = values.content || '';
  markInvalidField(null);
}

function focusForm() {
  if (els && els.formName && typeof els.formName.focus === 'function') els.formName.focus();
}

function focusSearch() {
  if (els && els.search && typeof els.search.focus === 'function') els.search.focus();
}

function readFormValues() {
  return {
    name: els.formName.value,
    description: els.formDescription.value,
    category: els.formCategory.value,
    content: els.formContent.value,
  };
}

function validateForm(values) {
  const name = values.name.trim();
  if (!name) return { field: 'name', message: 'Template name is required.' };
  if (name.length > MAX_NAME_LENGTH) {
    return { field: 'name', message: `Name must be ${MAX_NAME_LENGTH} characters or fewer.` };
  }
  if (values.description.trim().length > MAX_DESCRIPTION_LENGTH) {
    return {
      field: 'description',
      message: `Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`,
    };
  }
  if (values.category.trim().length > MAX_CATEGORY_LENGTH) {
    return {
      field: 'category',
      message: `Category must be ${MAX_CATEGORY_LENGTH} characters or fewer.`,
    };
  }
  if (!values.content.trim()) return { field: 'content', message: 'Template content is required.' };
  if (values.content.length > MAX_CONTENT_LENGTH) {
    return {
      field: 'content',
      message: `Template content must be ${MAX_CONTENT_LENGTH} characters or fewer.`,
    };
  }
  return null;
}

function fillSnippetForm(values = {}) {
  if (!els) return;
  els.snippetName.value = values.name || '';
  els.snippetLanguage.value = values.language || DEFAULT_SNIPPET_LANGUAGE;
  els.snippetCategory.value = values.category || DEFAULT_SNIPPET_CATEGORY;
  els.snippetDescription.value = values.description || '';
  els.snippetCode.value = values.code || '';
  markSnippetInvalidField(null);
}

function focusSnippetForm() {
  if (els && els.snippetName && typeof els.snippetName.focus === 'function') {
    els.snippetName.focus();
  }
}

function readSnippetFormValues() {
  return {
    name: els.snippetName.value,
    language: els.snippetLanguage.value,
    category: els.snippetCategory.value,
    description: els.snippetDescription.value,
    code: els.snippetCode.value,
  };
}

function validateSnippetForm(values) {
  const name = values.name.trim();
  if (!name) return { field: 'name', message: 'Snippet name is required.' };
  if (name.length > MAX_NAME_LENGTH) {
    return { field: 'name', message: `Name must be ${MAX_NAME_LENGTH} characters or fewer.` };
  }
  if (values.language.trim().length > MAX_LANGUAGE_LENGTH) {
    return {
      field: 'language',
      message: `Language must be ${MAX_LANGUAGE_LENGTH} characters or fewer.`,
    };
  }
  if (values.description.trim().length > MAX_DESCRIPTION_LENGTH) {
    return {
      field: 'description',
      message: `Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`,
    };
  }
  if (values.category.trim().length > MAX_CATEGORY_LENGTH) {
    return {
      field: 'category',
      message: `Category must be ${MAX_CATEGORY_LENGTH} characters or fewer.`,
    };
  }
  if (!values.code.trim()) return { field: 'code', message: 'Snippet code is required.' };
  if (values.code.length > MAX_CONTENT_LENGTH) {
    return {
      field: 'code',
      message: `Snippet code must be ${MAX_CONTENT_LENGTH} characters or fewer.`,
    };
  }
  return null;
}

function handleSearchInput() {
  if (!state.open) return;
  state.search = els.search.value;
  render();
}

function handleCategoryChange() {
  if (!state.open) return;
  state.category = els.category.value;
  render();
}

function handleOpenCreate() {
  if (!state.open || state.busy || state.saving) return;
  clearStatus();
  clearImportErrors();
  clearFormError();
  clearDeleteTimer();
  state.deleteConfirmId = null;
  state.editing = { mode: 'create' };
  fillForm();
  render();
  focusForm();
}

function handleOpenEdit(template) {
  if (!state.open || !template || template.builtIn || state.busy || state.saving) return;
  clearStatus();
  clearImportErrors();
  clearFormError();
  clearDeleteTimer();
  state.deleteConfirmId = null;
  state.editing = { mode: 'edit', id: template.id };
  fillForm({
    name: template.name,
    description: template.description,
    category: template.category,
    content: template.content,
  });
  render();
  focusForm();
}

function handleOpenDuplicate(template) {
  if (!state.open || !template || state.busy || state.saving) return;
  clearStatus();
  clearImportErrors();
  clearFormError();
  clearDeleteTimer();
  state.deleteConfirmId = null;
  state.editing = { mode: 'duplicate', sourceId: template.id };
  fillForm({
    name: `${template.name} (copy)`.slice(0, MAX_NAME_LENGTH),
    description: template.description,
    category: template.category,
    content: template.content,
  });
  render();
  focusForm();
}

function handleCancelEdit() {
  if (!state.open || state.saving) return;
  state.editing = null;
  clearFormError();
  render();
}

function refreshTemplates(session) {
  if (!currentDeps) return;
  let raw;
  try {
    raw = currentDeps.listTemplates();
  } catch (err) {
    if (!isCurrent(session)) return;
    reportError(errorText(err, DEFAULT_LOAD_ERROR), 'error');
    return;
  }
  if (isThenable(raw)) {
    Promise.resolve(raw).then(
      (value) => {
        if (!isCurrent(session)) return;
        state.templates = normalizeTemplates(value);
        render();
      },
      (err) => {
        if (!isCurrent(session)) return;
        reportError(errorText(err, DEFAULT_LOAD_ERROR), 'error');
      }
    );
    return;
  }
  state.templates = normalizeTemplates(raw);
}

function applySavedTemplate(saved, session) {
  if (Array.isArray(saved)) {
    state.templates = normalizeTemplates(saved);
    return;
  }
  if (saved && typeof saved === 'object' && typeof saved.id === 'string' && saved.id) {
    const normalized = normalizeTemplate(saved, 0);
    if (normalized) {
      const exists = state.templates.some((template) => template.id === normalized.id);
      state.templates = exists
        ? state.templates.map((template) => (template.id === normalized.id ? normalized : template))
        : [...state.templates, normalized];
      return;
    }
  }
  refreshTemplates(session);
}

function handleSubmitForm() {
  if (!state.open || !state.editing || state.busy || state.saving) return;
  if (!currentDeps || !currentDeps.saveTemplate) {
    showFormError('Saving templates is not available.');
    return;
  }
  const session = state.session;
  const mode = state.editing.mode;
  const values = readFormValues();
  const validation = validateForm(values);
  if (validation) {
    showFormError(validation.message, validation.field);
    return;
  }
  clearFormError();
  clearStatus();
  clearImportErrors();

  const payload = {
    name: values.name.trim(),
    description: values.description.trim(),
    category: values.category.trim() || DEFAULT_CATEGORY,
    content: values.content,
  };
  if (mode === 'edit' && state.editing.id) payload.id = state.editing.id;

  state.saving = true;
  updateControls();

  const succeed = (saved) => {
    if (!isCurrent(session)) return;
    state.saving = false;
    state.editing = null;
    state.deleteConfirmId = null;
    state.changed = true;
    applySavedTemplate(saved, session);
    const message =
      mode === 'edit'
        ? 'Template updated.'
        : mode === 'duplicate'
          ? 'Template duplicated.'
          : 'Template saved.';
    render();
    showStatus(message, 'success');
    notify(message, 'success');
  };

  const fail = (err) => {
    if (!isCurrent(session)) return;
    state.saving = false;
    updateControls();
    const message = errorText(err, DEFAULT_SAVE_ERROR);
    showFormError(message);
    notify(message, 'error');
  };

  let result;
  try {
    result = currentDeps.saveTemplate(payload);
  } catch (err) {
    fail(err);
    return;
  }
  if (isThenable(result)) {
    Promise.resolve(result).then(succeed, fail);
    return;
  }
  succeed(result);
}

function handleRequestDelete(template) {
  if (!state.open || !template || template.builtIn) return;
  if (state.busy || state.saving) return;
  clearStatus();
  clearImportErrors();
  clearFormError();
  state.deleteConfirmId = template.id;
  armDeleteTimer();
  render();
}

function handleCancelDelete() {
  if (!state.open) return;
  clearDeleteTimer();
  state.deleteConfirmId = null;
  render();
}

function handleConfirmDelete(template) {
  if (!state.open || !template || template.builtIn) return;
  if (state.busy || state.saving) return;
  clearDeleteTimer();
  clearStatus();
  clearImportErrors();

  if (!currentDeps || !currentDeps.deleteTemplate) {
    state.deleteConfirmId = null;
    render();
    reportError('Deleting templates is not available.', 'error');
    return;
  }

  const session = state.session;
  state.busy = true;
  updateControls();

  const succeed = (result) => {
    if (!isCurrent(session)) return;
    state.busy = false;
    state.deleteConfirmId = null;
    if (result === false) {
      render();
      reportError('Template not found.', 'error');
      return;
    }
    state.templates = state.templates.filter((entry) => entry.id !== template.id);
    if (state.editing && state.editing.id === template.id) state.editing = null;
    state.changed = true;
    render();
    showStatus('Template deleted.', 'success');
    notify('Template deleted.', 'success');
  };

  const fail = (err) => {
    if (!isCurrent(session)) return;
    state.busy = false;
    state.deleteConfirmId = null;
    render();
    reportError(errorText(err, DEFAULT_DELETE_ERROR), 'error');
  };

  let result;
  try {
    result = currentDeps.deleteTemplate(template.id);
  } catch (err) {
    fail(err);
    return;
  }
  if (isThenable(result)) {
    Promise.resolve(result).then(succeed, fail);
    return;
  }
  succeed(result);
}

function handleUse(template) {
  if (!state.open || !template) return;
  if (state.busy || state.saving) return;
  clearStatus();
  clearImportErrors();
  clearFormError();

  const insertFn = currentDeps ? currentDeps.insertContent : null;
  const copyFn = currentDeps ? currentDeps.copyText : null;
  if (!insertFn && !copyFn) {
    showStatus('Inserting is not available.', 'info');
    return;
  }

  const session = state.session;
  const action = insertFn || copyFn;
  const message = insertFn ? 'Template inserted.' : 'Template copied to clipboard.';
  state.busy = true;
  updateControls();

  const succeed = () => {
    if (!isCurrent(session)) return;
    state.busy = false;
    state.changed = true;
    showStatus(message, 'success');
    notify(message, 'success');
    settle(true, { close: true });
  };

  const fail = (err) => {
    if (!isCurrent(session)) return;
    state.busy = false;
    updateControls();
    reportError(errorText(err, DEFAULT_USE_ERROR), 'error');
  };

  let result;
  try {
    result = action(template.content);
  } catch (err) {
    fail(err);
    return;
  }
  if (isThenable(result)) {
    Promise.resolve(result).then(succeed, fail);
    return;
  }
  succeed();
}

function snippetLoader() {
  if (currentDeps && currentDeps.listSnippets) return () => currentDeps.listSnippets();
  return () => callInvoke('get-snippets');
}

function handleTabClick(tab) {
  if (!state.open) return;
  setTab(tab);
}

function handleTabKeydown(event) {
  if (!state.open || !event) return;
  const key = event.key;
  let next = null;
  if (key === 'ArrowLeft' || key === 'ArrowUp') {
    next = state.tab === 'templates' ? 'snippets' : 'templates';
  } else if (key === 'ArrowRight' || key === 'ArrowDown') {
    next = state.tab === 'templates' ? 'snippets' : 'templates';
  } else if (key === 'Home') {
    next = 'templates';
  } else if (key === 'End') {
    next = 'snippets';
  }
  if (!next) return;
  event.preventDefault();
  setTab(next);
  const target = next === 'templates' ? els.tabTemplates : els.tabSnippets;
  if (target && typeof target.focus === 'function') target.focus();
}

function setTab(tab) {
  if (tab !== 'templates' && tab !== 'snippets') return;
  if (state.tab === tab) return;
  state.tab = tab;
  clearDeleteTimer();
  state.deleteConfirmId = null;
  clearSnippetDeleteTimer();
  state.snippetDeleteConfirmId = null;
  renderTabs();
  render();
  renderSnippets();
  if (tab === 'snippets') {
    const session = state.session;
    if (!state.snippetsLoaded && !state.snippetLoading) loadSnippets(session);
  }
}

function handleSnippetSearchInput() {
  if (!state.open) return;
  state.snippetSearch = els.snippetSearch.value;
  renderSnippetList();
}

function handleSnippetCategoryChange() {
  if (!state.open) return;
  state.snippetCategory = els.snippetCategoryFilter.value;
  renderSnippetList();
}

function handleSnippetOpenCreate() {
  if (
    !state.open ||
    state.busy ||
    state.saving ||
    state.snippetBusy ||
    state.snippetSaving ||
    state.snippetLoading
  ) {
    return;
  }
  clearSnippetStatus();
  clearSnippetImportErrors();
  clearSnippetFormError();
  clearSnippetDeleteTimer();
  state.snippetDeleteConfirmId = null;
  state.snippetEditing = { mode: 'create' };
  fillSnippetForm();
  renderSnippets();
  focusSnippetForm();
}

function handleSnippetOpenEdit(snippet) {
  if (
    !state.open ||
    !snippet ||
    state.busy ||
    state.saving ||
    state.snippetBusy ||
    state.snippetSaving ||
    state.snippetLoading
  ) {
    return;
  }
  clearSnippetStatus();
  clearSnippetImportErrors();
  clearSnippetFormError();
  clearSnippetDeleteTimer();
  state.snippetDeleteConfirmId = null;
  state.snippetEditing = { mode: 'edit', id: snippet.id, source: snippet };
  fillSnippetForm({
    name: snippet.name,
    language: snippet.language,
    category: snippet.category,
    description: snippet.description,
    code: snippet.code,
  });
  renderSnippets();
  focusSnippetForm();
}

function handleSnippetCancelEdit() {
  if (!state.open || state.snippetSaving) return;
  state.snippetEditing = null;
  clearSnippetFormError();
  renderSnippets();
}

function handleSnippetSubmitForm() {
  if (
    !state.open ||
    !state.snippetEditing ||
    state.busy ||
    state.saving ||
    state.snippetBusy ||
    state.snippetSaving
  ) {
    return;
  }
  const session = state.session;
  const mode = state.snippetEditing.mode;
  const source = state.snippetEditing.source || null;
  const values = readSnippetFormValues();
  const validation = validateSnippetForm(values);
  if (validation) {
    showSnippetFormError(validation.message, validation.field);
    return;
  }
  clearSnippetFormError();
  clearSnippetStatus();
  clearSnippetImportErrors();

  const fields = {
    name: values.name.trim(),
    language: values.language.trim() || DEFAULT_SNIPPET_LANGUAGE,
    category: values.category.trim() || DEFAULT_SNIPPET_CATEGORY,
    description: values.description.trim(),
    code: values.code,
    content: values.code,
  };
  const payload =
    mode === 'edit' && source
      ? { ...source, ...fields, id: source.id }
      : { id: generateSnippetId(), ...fields };

  state.snippetSaving = true;
  updateControls();

  const succeed = (saved) => {
    if (!isCurrent(session)) return;
    state.snippetSaving = false;
    state.snippetEditing = null;
    state.snippetDeleteConfirmId = null;
    state.changed = true;
    applySavedSnippet(saved, session);
    const message = mode === 'edit' ? 'Snippet updated.' : 'Snippet saved.';
    renderSnippets();
    showSnippetStatus(message, 'success');
    notify(message, 'success');
  };

  const fail = (err) => {
    if (!isCurrent(session)) return;
    state.snippetSaving = false;
    updateControls();
    const message = errorText(err, DEFAULT_SNIPPET_SAVE_ERROR);
    showSnippetFormError(message);
    notify(message, 'error');
  };

  let result;
  try {
    const saver =
      currentDeps && currentDeps.saveSnippet
        ? (entry) => currentDeps.saveSnippet(entry)
        : (entry) => callInvoke('save-snippet', entry);
    result = saver(payload);
  } catch (err) {
    fail(err);
    return;
  }
  if (isThenable(result)) {
    Promise.resolve(result).then(succeed, fail);
    return;
  }
  succeed(result);
}

function applySavedSnippet(saved, session) {
  if (Array.isArray(saved)) {
    state.snippets = normalizeSnippets(saved);
    state.snippetsLoaded = true;
    state.snippetLoadError = null;
    return;
  }
  if (saved && typeof saved === 'object' && toStr(saved.id)) {
    const savedId = toStr(saved.id);
    const existing = state.snippets.find((snippet) => snippet.id === savedId);
    const merged = existing ? { ...existing, ...saved } : saved;
    const normalized = normalizeSnippet(merged, state.snippets.length);
    if (normalized) {
      const exists = state.snippets.some((snippet) => snippet.id === normalized.id);
      state.snippets = exists
        ? state.snippets.map((snippet) => (snippet.id === normalized.id ? normalized : snippet))
        : [...state.snippets, normalized];
      state.snippetsLoaded = true;
      state.snippetLoadError = null;
      return;
    }
  }
  refreshSnippets(session);
}

function handleSnippetRequestDelete(snippet) {
  if (
    !state.open ||
    !snippet ||
    state.busy ||
    state.saving ||
    state.snippetBusy ||
    state.snippetSaving
  ) {
    return;
  }
  clearSnippetStatus();
  clearSnippetImportErrors();
  clearSnippetFormError();
  state.snippetDeleteConfirmId = snippet.id;
  armSnippetDeleteTimer();
  renderSnippets();
}

function handleSnippetCancelDelete() {
  if (!state.open) return;
  clearSnippetDeleteTimer();
  state.snippetDeleteConfirmId = null;
  renderSnippets();
}

function handleSnippetConfirmDelete(snippet) {
  if (!state.open || !snippet) return;
  if (state.busy || state.saving || state.snippetBusy || state.snippetSaving) return;
  clearSnippetDeleteTimer();
  clearSnippetStatus();
  clearSnippetImportErrors();
  clearSnippetFormError();

  const session = state.session;
  state.snippetBusy = true;
  updateControls();

  const succeed = (result) => {
    if (!isCurrent(session)) return;
    state.snippetBusy = false;
    state.snippetDeleteConfirmId = null;
    if (result === false) {
      renderSnippets();
      reportSnippetError('Snippet not found.', 'error');
      return;
    }
    if (Array.isArray(result)) {
      state.snippets = normalizeSnippets(result);
      state.snippetsLoaded = true;
      state.snippetLoadError = null;
    } else {
      state.snippets = state.snippets.filter((entry) => entry.id !== snippet.id);
    }
    if (
      state.snippetEditing &&
      state.snippetEditing.mode === 'edit' &&
      state.snippetEditing.id === snippet.id
    ) {
      state.snippetEditing = null;
    }
    state.changed = true;
    renderSnippets();
    showSnippetStatus('Snippet deleted.', 'success');
    notify('Snippet deleted.', 'success');
  };

  const fail = (err) => {
    if (!isCurrent(session)) return;
    state.snippetBusy = false;
    state.snippetDeleteConfirmId = null;
    renderSnippets();
    reportSnippetError(errorText(err, DEFAULT_SNIPPET_DELETE_ERROR), 'error');
  };

  let result;
  try {
    const deleter =
      currentDeps && currentDeps.deleteSnippet
        ? (id) => currentDeps.deleteSnippet(id)
        : (id) => callInvoke('delete-snippet', id);
    result = deleter(snippet.id);
  } catch (err) {
    fail(err);
    return;
  }
  if (isThenable(result)) {
    Promise.resolve(result).then(succeed, fail);
    return;
  }
  succeed(result);
}

function handleSnippetInsert(snippet) {
  if (!state.open || !snippet) return;
  if (state.busy || state.saving || state.snippetBusy || state.snippetSaving) return;
  clearSnippetStatus();
  clearSnippetImportErrors();
  clearSnippetFormError();

  const insertFn = currentDeps ? currentDeps.insertContent : null;
  const copyFn = currentDeps ? currentDeps.copyText : null;
  if (!insertFn && !copyFn) {
    showSnippetStatus('Inserting is not available.', 'info');
    return;
  }

  const session = state.session;
  const action = insertFn || copyFn;
  const message = insertFn ? 'Snippet inserted.' : 'Snippet copied to clipboard.';
  state.snippetBusy = true;
  updateControls();

  const succeed = () => {
    if (!isCurrent(session)) return;
    state.snippetBusy = false;
    state.changed = true;
    showSnippetStatus(message, 'success');
    notify(message, 'success');
    settle(true, { close: true });
  };

  const fail = (err) => {
    if (!isCurrent(session)) return;
    state.snippetBusy = false;
    updateControls();
    reportSnippetError(errorText(err, DEFAULT_SNIPPET_USE_ERROR), 'error');
  };

  let result;
  try {
    result = action(snippet.code);
  } catch (err) {
    fail(err);
    return;
  }
  if (isThenable(result)) {
    Promise.resolve(result).then(succeed, fail);
    return;
  }
  succeed();
}

function snippetToExportRecord(snippet) {
  return {
    id: snippet.id,
    name: snippet.name,
    language: snippet.language,
    category: snippet.category,
    description: snippet.description,
    code: snippet.code,
    content: snippet.code,
  };
}

function extractSnippetEntries(parsed) {
  if (Array.isArray(parsed)) return { entries: parsed };
  if (parsed && typeof parsed === 'object') {
    if (parsed.version !== undefined && parsed.version !== SNIPPET_FILE_VERSION) {
      return { error: `Unsupported snippets version (${String(parsed.version)}).` };
    }
    if (!Array.isArray(parsed.snippets)) {
      return { error: 'The file does not contain a snippets list.' };
    }
    return { entries: parsed.snippets };
  }
  return { error: 'The file does not contain a snippets list.' };
}

function prepareImportedSnippet(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Snippet must be an object' };
  }
  const rawName = raw.name !== undefined && raw.name !== null ? raw.name : raw.title;
  const name = toStr(rawName).trim().slice(0, MAX_NAME_LENGTH);
  if (!name) return { error: 'Snippet name is required' };
  const rawCode = raw.code !== undefined && raw.code !== null ? raw.code : raw.content;
  const codeValue = toStr(rawCode);
  if (!codeValue.trim()) return { error: 'Snippet code is required' };
  const code = codeValue.slice(0, MAX_CONTENT_LENGTH);
  const language = (toStr(raw.language).trim() || DEFAULT_SNIPPET_LANGUAGE).slice(
    0,
    MAX_LANGUAGE_LENGTH
  );
  const category = (toStr(raw.category).trim() || DEFAULT_SNIPPET_CATEGORY).slice(
    0,
    MAX_CATEGORY_LENGTH
  );
  const description = toStr(raw.description).trim().slice(0, MAX_DESCRIPTION_LENGTH);
  const explicitId = toStr(raw.id).trim();
  return {
    explicitId,
    fields: { name, language, category, description, code, content: code },
  };
}

async function handleSnippetImport() {
  if (
    !state.open ||
    state.busy ||
    state.saving ||
    state.snippetBusy ||
    state.snippetSaving ||
    state.snippetLoading
  ) {
    return;
  }
  clearSnippetStatus();
  clearSnippetImportErrors();
  clearSnippetFormError();

  const session = state.session;
  state.snippetBusy = true;
  updateControls();
  showSnippetStatus('Opening import file…', 'info');

  let fileResult;
  try {
    fileResult = await openTextFileWithFallback({
      title: 'Import Snippets',
      filters: [
        { name: 'JSON', extensions: ['json'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
  } catch (err) {
    if (!isCurrent(session)) return;
    state.snippetBusy = false;
    updateControls();
    reportSnippetError(errorText(err, DEFAULT_SNIPPET_IMPORT_ERROR), 'error');
    return;
  }
  if (!isCurrent(session)) return;

  if (
    fileResult === null ||
    fileResult === undefined ||
    (typeof fileResult === 'object' && fileResult.canceled === true)
  ) {
    state.snippetBusy = false;
    updateControls();
    showSnippetStatus('Import canceled.', 'info');
    return;
  }

  let text;
  if (typeof fileResult === 'string') text = fileResult;
  else if (typeof fileResult === 'object' && typeof fileResult.content === 'string') {
    text = fileResult.content;
  }
  if (typeof text !== 'string') {
    state.snippetBusy = false;
    updateControls();
    reportSnippetError('Could not read the selected file.', 'error');
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    state.snippetBusy = false;
    updateControls();
    reportSnippetError(`Invalid JSON: ${errorText(err, 'parse error')}`, 'error');
    return;
  }

  const extracted = extractSnippetEntries(parsed);
  if (extracted.error) {
    state.snippetBusy = false;
    updateControls();
    reportSnippetError(extracted.error, 'error');
    return;
  }

  const existingIds = new Set(state.snippets.map((snippet) => snippet.id));
  const takenIds = new Set(existingIds);
  const errors = [];
  const payloads = [];
  let skipped = 0;

  extracted.entries.forEach((rawEntry, index) => {
    const label = `Item ${index + 1}`;
    const prepared = prepareImportedSnippet(rawEntry);
    if (prepared.error) {
      skipped += 1;
      errors.push(`${label}: ${prepared.error}`);
      return;
    }
    let id;
    if (prepared.explicitId) {
      if (existingIds.has(prepared.explicitId)) {
        skipped += 1;
        errors.push(`${label}: Snippet "${prepared.explicitId}" already exists`);
        return;
      }
      id = takenIds.has(prepared.explicitId)
        ? generateUniqueSnippetId(takenIds)
        : prepared.explicitId;
    } else {
      id = generateUniqueSnippetId(takenIds);
    }
    takenIds.add(id);
    payloads.push({ label, entry: { id, ...prepared.fields } });
  });

  let imported = 0;
  let saveFailed = false;
  let needsRefresh = false;
  const saver =
    currentDeps && currentDeps.saveSnippet
      ? (entry) => currentDeps.saveSnippet(entry)
      : (entry) => callInvoke('save-snippet', entry);

  for (const item of payloads) {
    let saved;
    try {
      saved = await Promise.resolve(saver(item.entry));
    } catch (err) {
      if (!isCurrent(session)) return;
      saveFailed = true;
      skipped += 1;
      errors.push(`${item.label}: ${errorText(err, DEFAULT_SNIPPET_IMPORT_ERROR)}`);
      continue;
    }
    if (!isCurrent(session)) return;
    imported += 1;
    if (Array.isArray(saved)) {
      state.snippets = normalizeSnippets(saved);
      state.snippetsLoaded = true;
      state.snippetLoadError = null;
    } else if (saved && typeof saved === 'object' && toStr(saved.id)) {
      applySavedSnippet(saved, session);
    } else {
      needsRefresh = true;
    }
  }

  state.snippetBusy = false;
  updateControls();
  if (imported > 0) {
    state.changed = true;
    if (needsRefresh) refreshSnippets(session);
  }
  renderSnippets();

  const summary = `Imported ${imported}, skipped ${skipped}.`;
  const type = imported > 0 ? 'success' : saveFailed ? 'error' : 'info';
  showSnippetStatus(summary, type);
  renderSnippetImportErrors(errors);
  notify(summary, type);
}

async function handleSnippetExport() {
  if (
    !state.open ||
    state.busy ||
    state.saving ||
    state.snippetBusy ||
    state.snippetSaving ||
    state.snippetLoading
  ) {
    return;
  }
  clearSnippetStatus();
  clearSnippetImportErrors();
  clearSnippetFormError();

  if (state.snippets.length === 0) {
    showSnippetStatus('No snippets to export.', 'info');
    return;
  }

  const session = state.session;
  state.snippetBusy = true;
  updateControls();
  showSnippetStatus('Preparing export…', 'info');

  let content;
  try {
    content = JSON.stringify(
      {
        version: SNIPPET_FILE_VERSION,
        exportedAt: nowIstIso(),
        snippets: state.snippets.map(snippetToExportRecord),
      },
      null,
      2
    );
  } catch {
    content = '';
  }
  if (!content) {
    state.snippetBusy = false;
    updateControls();
    reportSnippetError(DEFAULT_SNIPPET_EXPORT_ERROR, 'error');
    return;
  }

  let result;
  try {
    result = await saveTextFileWithFallback({
      content,
      defaultName: `snippets-${todayIstDate()}.json`,
      title: 'Export Snippets',
      filters: [
        { name: 'JSON', extensions: ['json'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
  } catch (err) {
    if (!isCurrent(session)) return;
    state.snippetBusy = false;
    updateControls();
    reportSnippetError(errorText(err, DEFAULT_SNIPPET_EXPORT_ERROR), 'error');
    return;
  }
  if (!isCurrent(session)) return;
  state.snippetBusy = false;
  updateControls();

  if (result && typeof result === 'object' && result.canceled === true) {
    showSnippetStatus('Export canceled.', 'info');
    return;
  }
  if (
    result === true ||
    (result &&
      typeof result === 'object' &&
      result.canceled === false &&
      typeof result.path === 'string' &&
      result.path)
  ) {
    const path = result && typeof result.path === 'string' && result.path ? result.path : '';
    showSnippetStatus(path ? `Snippets exported to ${path}.` : 'Snippets exported.', 'success');
    notify('Snippets exported.', 'success');
    return;
  }
  reportSnippetError(DEFAULT_SNIPPET_EXPORT_ERROR, 'error');
}

function applyLoadedSnippets(value) {
  const hadLoadError = Boolean(state.snippetLoadError);
  state.snippets = normalizeSnippets(value);
  state.snippetsLoaded = true;
  state.snippetLoadError = null;
  state.snippetLoading = false;
  renderSnippets();
  if (hadLoadError) clearSnippetStatus();
}

function snippetLoadFailed(err, session) {
  if (!isCurrent(session)) return;
  const message = errorText(err, DEFAULT_SNIPPET_LOAD_ERROR);
  state.snippetLoading = false;
  state.snippetsLoaded = true;
  state.snippetLoadError = message;
  renderSnippets();
  showSnippetStatus(message, 'error');
}

function loadSnippets(session) {
  if (!currentDeps || state.snippetLoading) return;
  let raw;
  try {
    raw = snippetLoader()();
  } catch (err) {
    snippetLoadFailed(err, session);
    return;
  }
  if (isThenable(raw)) {
    state.snippetLoading = true;
    state.snippetLoadError = null;
    renderSnippets();
    Promise.resolve(raw).then(
      (value) => {
        if (!isCurrent(session)) return;
        applyLoadedSnippets(value);
      },
      (err) => {
        snippetLoadFailed(err, session);
      }
    );
    return;
  }
  applyLoadedSnippets(raw);
}

function refreshSnippets(session) {
  if (!currentDeps) return;
  const reportRefreshError = (err) => {
    if (!isCurrent(session)) return;
    const message = errorText(err, DEFAULT_SNIPPET_LOAD_ERROR);
    state.snippetLoadError = message;
    renderSnippets();
    reportSnippetError(message, 'error');
  };
  let raw;
  try {
    raw = snippetLoader()();
  } catch (err) {
    reportRefreshError(err);
    return;
  }
  if (isThenable(raw)) {
    Promise.resolve(raw).then(
      (value) => {
        if (!isCurrent(session)) return;
        state.snippets = normalizeSnippets(value);
        state.snippetsLoaded = true;
        state.snippetLoadError = null;
        renderSnippets();
      },
      (err) => {
        reportRefreshError(err);
      }
    );
    return;
  }
  state.snippets = normalizeSnippets(raw);
  state.snippetsLoaded = true;
  state.snippetLoadError = null;
  renderSnippets();
}

async function handleImport() {
  if (!state.open || state.busy || state.saving) return;
  clearStatus();
  clearImportErrors();
  clearFormError();

  if (!currentDeps || !currentDeps.importTemplates) {
    reportError('Importing templates is not available.', 'error');
    return;
  }

  const session = state.session;
  state.busy = true;
  updateControls();
  showStatus('Opening import file…', 'info');

  let fileResult;
  try {
    fileResult = await openTextFileWithFallback({
      title: 'Import Templates',
      filters: [
        { name: 'JSON', extensions: ['json'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
  } catch (err) {
    if (!isCurrent(session)) return;
    state.busy = false;
    updateControls();
    reportError(errorText(err, DEFAULT_IMPORT_ERROR), 'error');
    return;
  }
  if (!isCurrent(session)) return;

  if (
    fileResult === null ||
    fileResult === undefined ||
    (typeof fileResult === 'object' && fileResult.canceled === true)
  ) {
    state.busy = false;
    updateControls();
    showStatus('Import canceled.', 'info');
    return;
  }

  let text;
  if (typeof fileResult === 'string') text = fileResult;
  else if (typeof fileResult === 'object' && typeof fileResult.content === 'string') {
    text = fileResult.content;
  }
  if (typeof text !== 'string') {
    state.busy = false;
    updateControls();
    reportError('Could not read the selected file.', 'error');
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    state.busy = false;
    updateControls();
    reportError(`Invalid JSON: ${errorText(err, 'parse error')}`, 'error');
    return;
  }

  if (
    !Array.isArray(parsed) &&
    !(parsed && typeof parsed === 'object' && Array.isArray(parsed.templates))
  ) {
    state.busy = false;
    updateControls();
    reportError('The file does not contain a templates list.', 'error');
    return;
  }

  let result;
  try {
    result = await Promise.resolve(currentDeps.importTemplates(parsed));
  } catch (err) {
    if (!isCurrent(session)) return;
    state.busy = false;
    updateControls();
    reportError(errorText(err, DEFAULT_IMPORT_ERROR), 'error');
    return;
  }
  if (!isCurrent(session)) return;
  state.busy = false;

  const importedRaw = result && typeof result === 'object' ? Number(result.imported) : 0;
  const skippedRaw = result && typeof result === 'object' ? Number(result.skipped) : 0;
  const imported = Number.isFinite(importedRaw) && importedRaw > 0 ? Math.floor(importedRaw) : 0;
  const skipped = Number.isFinite(skippedRaw) && skippedRaw > 0 ? Math.floor(skippedRaw) : 0;
  const errors =
    result && Array.isArray(result.errors)
      ? result.errors.filter((entry) => typeof entry === 'string' && entry.trim())
      : [];

  const hasTemplates = Boolean(result && Array.isArray(result.templates));
  if (hasTemplates) state.templates = normalizeTemplates(result.templates);
  if (imported > 0) {
    state.changed = true;
    if (!hasTemplates) refreshTemplates(session);
  }
  render();

  const summary = `Imported ${imported}, skipped ${skipped}.`;
  const type = imported > 0 ? 'success' : 'info';
  showStatus(summary, type);
  renderImportErrors(errors);
  notify(summary, type);
}

async function handleExport() {
  if (!state.open || state.busy || state.saving) return;
  clearStatus();
  clearImportErrors();
  clearFormError();

  const customCount = state.templates.filter((template) => !template.builtIn).length;
  if (customCount === 0) {
    showStatus('No custom templates to export.', 'info');
    return;
  }
  if (!currentDeps || !currentDeps.exportTemplates) {
    reportError('Exporting templates is not available.', 'error');
    return;
  }

  const session = state.session;
  state.busy = true;
  updateControls();
  showStatus('Preparing export…', 'info');

  let exported;
  try {
    exported = await Promise.resolve(currentDeps.exportTemplates(null));
  } catch (err) {
    if (!isCurrent(session)) return;
    state.busy = false;
    updateControls();
    reportError(errorText(err, DEFAULT_EXPORT_ERROR), 'error');
    return;
  }
  if (!isCurrent(session)) return;

  let content = '';
  if (typeof exported === 'string') {
    content = exported;
  } else if (exported && typeof exported === 'object') {
    try {
      content = JSON.stringify(exported, null, 2);
    } catch {
      content = '';
    }
  }
  if (!content) {
    state.busy = false;
    updateControls();
    reportError(DEFAULT_EXPORT_ERROR, 'error');
    return;
  }

  let result;
  try {
    result = await saveTextFileWithFallback({
      content,
      defaultName: `templates-${todayIstDate()}.json`,
      title: 'Export Templates',
      filters: [
        { name: 'JSON', extensions: ['json'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
  } catch (err) {
    if (!isCurrent(session)) return;
    state.busy = false;
    updateControls();
    reportError(errorText(err, DEFAULT_EXPORT_ERROR), 'error');
    return;
  }
  if (!isCurrent(session)) return;
  state.busy = false;
  updateControls();

  if (result && typeof result === 'object' && result.canceled === true) {
    showStatus('Export canceled.', 'info');
    return;
  }
  if (
    result === true ||
    (result &&
      typeof result === 'object' &&
      result.canceled === false &&
      typeof result.path === 'string' &&
      result.path)
  ) {
    const path = result && typeof result.path === 'string' && result.path ? result.path : '';
    showStatus(path ? `Templates exported to ${path}.` : 'Templates exported.', 'success');
    notify('Templates exported.', 'success');
    return;
  }
  reportError(DEFAULT_EXPORT_ERROR, 'error');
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
  clearDeleteTimer();
  clearSnippetDeleteTimer();
  state.open = false;
  state.loading = false;
  state.busy = false;
  state.saving = false;
  state.editing = null;
  state.deleteConfirmId = null;
  state.snippetLoading = false;
  state.snippetBusy = false;
  state.snippetSaving = false;
  state.snippetEditing = null;
  state.snippetDeleteConfirmId = null;
  state.session += 1;
  const resolve = state.resolve;
  state.resolve = null;
  if (!state.settled) {
    state.settled = true;
    if (resolve) resolve(Boolean(state.changed));
  }
}

function loadTemplates(session) {
  if (!currentDeps) return;
  let raw;
  try {
    raw = currentDeps.listTemplates();
  } catch (err) {
    if (!isCurrent(session)) return;
    state.loading = false;
    state.templates = [];
    render();
    reportError(errorText(err, DEFAULT_LOAD_ERROR), 'error');
    return;
  }

  if (isThenable(raw)) {
    state.loading = true;
    render();
    Promise.resolve(raw).then(
      (value) => {
        if (!isCurrent(session)) return;
        state.loading = false;
        state.templates = normalizeTemplates(value);
        render();
      },
      (err) => {
        if (!isCurrent(session)) return;
        state.loading = false;
        state.templates = [];
        render();
        reportError(errorText(err, DEFAULT_LOAD_ERROR), 'error');
      }
    );
    return;
  }

  state.loading = false;
  state.templates = normalizeTemplates(raw);
  render();
}

/**
 * Open the Template & Snippet Manager dialog.
 *
 * @param {object} [deps]
 * @param {() => (Array<object>|Promise<Array<object>>)} [deps.listTemplates] template source
 * @param {(template: object) => (object|Array<object>|Promise<object|Array<object>>)} [deps.saveTemplate] save handler
 * @param {(id: string) => (boolean|Promise<boolean>)} [deps.deleteTemplate] delete handler
 * @param {(payload: Array<object>|object) => (object|Promise<object>)} [deps.importTemplates] import handler receiving parsed JSON
 * @param {(ids: null, options?: object) => (object|string|Promise<object|string>)} [deps.exportTemplates] export handler
 * @param {(payload: {content: string, defaultName: string, title: string, filters: Array<object>}) => (object|boolean|Promise<object|boolean>)} [deps.saveTextFile] file-save adapter; falls back to `invoke('save-text-file', payload)`
 * @param {(payload: {title: string, filters: Array<object>}) => (string|{content: string}|null|Promise<string|{content: string}|null>)} [deps.openTextFile] file-open adapter; falls back to `invoke('open-text-file-dialog', payload)`
 * @param {(markdown: string) => (void|Promise<void>)} [deps.insertContent] inserts template or snippet content into the editor
 * @param {(text: string) => (void|Promise<void>)} [deps.copyText] clipboard fallback when `insertContent` is absent
 * @param {(channel: string, payload?: any) => (any|Promise<any>)} [deps.invoke] IPC invoker used by file-dialog and snippet fallbacks
 * @param {(message: string, type?: string) => void} [deps.notify] optional toast hook
 * @param {() => (Array<object>|Promise<Array<object>>)} [deps.listSnippets] snippet source; falls back to `invoke('get-snippets')` when the Snippets tab is opened
 * @param {(snippet: object) => (object|Array<object>|Promise<object|Array<object>>)} [deps.saveSnippet] snippet save handler; falls back to `invoke('save-snippet', snippet)`
 * @param {(id: string) => (boolean|Array<object>|Promise<boolean|Array<object>>)} [deps.deleteSnippet] snippet delete handler; falls back to `invoke('delete-snippet', id)`
 * @returns {Promise<boolean>} true when a template or snippet was created, edited, deleted, imported or inserted
 */
function showTemplateManagerDialog(deps = {}) {
  return new Promise((resolve) => {
    if (state.open) closeTemplateManagerDialog();

    currentDeps = normalizeDeps(deps);
    ensureDialog();

    state.session += 1;
    const session = state.session;
    state.open = true;
    state.settled = false;
    state.resolve = resolve;
    state.loading = false;
    state.busy = false;
    state.saving = false;
    state.templates = [];
    state.search = '';
    state.category = 'All';
    state.editing = null;
    state.deleteConfirmId = null;
    state.changed = false;
    clearDeleteTimer();

    state.tab = 'templates';
    state.snippets = [];
    state.snippetsLoaded = false;
    state.snippetLoading = false;
    state.snippetLoadError = null;
    state.snippetSearch = '';
    state.snippetCategory = 'All';
    state.snippetEditing = null;
    state.snippetDeleteConfirmId = null;
    state.snippetBusy = false;
    state.snippetSaving = false;
    clearSnippetDeleteTimer();

    els.search.value = '';
    fillForm();
    clearStatus();
    clearImportErrors();
    clearFormError();
    els.snippetSearch.value = '';
    fillSnippetForm();
    clearSnippetStatus();
    clearSnippetImportErrors();
    clearSnippetFormError();
    renderTabs();
    render();
    renderSnippets();

    modalManager.open();
    focusSearch();
    loadTemplates(session);
    if (currentDeps.listSnippets) loadSnippets(session);
  });
}

/**
 * Close the Template Manager dialog, resolving any pending open promise with
 * whether a change happened.
 */
function closeTemplateManagerDialog() {
  if (!state.open) return;
  if (modalManager && modalManager.isOpen()) {
    modalManager.close();
    return;
  }
  handleModalClose();
}

/**
 * @returns {boolean} whether the Template Manager dialog is currently open
 */
function isTemplateManagerDialogOpen() {
  return Boolean(state.open && modalManager && modalManager.isOpen());
}

module.exports = {
  showTemplateManagerDialog,
  closeTemplateManagerDialog,
  isTemplateManagerDialogOpen,
};

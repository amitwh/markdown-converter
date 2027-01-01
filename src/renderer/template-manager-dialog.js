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
const MAX_CONTENT_LENGTH = 500000;
const DEFAULT_CATEGORY = 'Custom';

const DEFAULT_LOAD_ERROR = 'Could not load templates.';
const DEFAULT_SAVE_ERROR = 'Could not save template.';
const DEFAULT_DELETE_ERROR = 'Could not delete template.';
const DEFAULT_IMPORT_ERROR = 'Could not import templates.';
const DEFAULT_EXPORT_ERROR = 'Could not export templates.';
const DEFAULT_USE_ERROR = 'Could not use template.';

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
};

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
  };
  els.formFields = [els.formName, els.formDescription, els.formCategory, els.formContent];

  els.search.addEventListener('input', handleSearchInput);
  els.category.addEventListener('change', handleCategoryChange);
  els.newBtn.addEventListener('click', handleOpenCreate);
  els.importBtn.addEventListener('click', handleImport);
  els.exportBtn.addEventListener('click', handleExport);
  els.formCancel.addEventListener('click', handleCancelEdit);
  els.formSave.addEventListener('click', handleSubmitForm);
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

function emptyMessage(text) {
  const empty = document.createElement('div');
  empty.className = 'template-manager-empty';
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
  if (modalEl) modalEl.setAttribute('aria-busy', blocked ? 'true' : 'false');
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
  state.open = false;
  state.loading = false;
  state.busy = false;
  state.saving = false;
  state.editing = null;
  state.deleteConfirmId = null;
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
 * @param {(markdown: string) => (void|Promise<void>)} [deps.insertContent] inserts template content into the editor
 * @param {(text: string) => (void|Promise<void>)} [deps.copyText] clipboard fallback when `insertContent` is absent
 * @param {(channel: string, payload?: any) => (any|Promise<any>)} [deps.invoke] IPC invoker used by file-dialog fallbacks
 * @param {(message: string, type?: string) => void} [deps.notify] optional toast hook
 * @returns {Promise<boolean>} true when a template was created, edited, deleted, imported or inserted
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

    els.search.value = '';
    fillForm();
    clearStatus();
    clearImportErrors();
    clearFormError();
    renderSummary();
    renderCategoryOptions();

    modalManager.open();
    focusSearch();
    loadTemplates(session);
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

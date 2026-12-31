/**
 * Prompt Library Dialog (v5, M3.6).
 *
 * A single reusable CAMS2 modal (`#prompt-library-dialog`) backed by the pure
 * `src/plugins/built-in/ai-assistant/prompt-library.js` store. It lists the
 * built-in prompts plus user-created custom prompts, supports search and
 * category filtering, inline create/edit/delete, built-in enable/disable
 * toggles, and running/copying prompts with a shared context value.
 *
 * All user-derived strings are written with textContent / DOM attributes; only
 * the static shell and its scoped styles use innerHTML.
 *
 * @module prompt-library-dialog
 */

const {
  normalizePromptLibrary,
  listPrompts,
  searchPrompts,
  createCustomPrompt,
  updateCustomPrompt,
  deleteCustomPrompt,
  setBuiltInEnabled,
  renderUserPrompt,
  serializePromptLibrary,
} = require('../plugins/built-in/ai-assistant/prompt-library');

const DEFAULT_LOAD_ERROR = 'Could not load prompt library.';
const DEFAULT_SAVE_ERROR = 'Could not save prompt library.';
const DEFAULT_FORM_ERROR = 'Could not save prompt.';
const DEFAULT_RUN_ERROR = 'Could not run prompt.';
const DEFAULT_COPY_ERROR = 'Could not copy prompt.';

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
  library: { custom: [], disabledBuiltIns: [] },
  search: '',
  category: 'All',
  editing: null,
  deleteConfirmId: null,
};

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  return {
    getLibrary:
      typeof safe.getLibrary === 'function'
        ? safe.getLibrary
        : () => ({ custom: [], disabledBuiltIns: [] }),
    saveLibrary: typeof safe.saveLibrary === 'function' ? safe.saveLibrary : null,
    onRun: typeof safe.onRun === 'function' ? safe.onRun : null,
    copyText: typeof safe.copyText === 'function' ? safe.copyText : null,
    notify: typeof safe.notify === 'function' ? safe.notify : null,
  };
}

function isCurrent(session) {
  return Boolean(state.open && session === state.session);
}

function errorText(err, fallback) {
  const raw = err && typeof err === 'object' && typeof err.message === 'string' ? err.message : err;
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 300) : fallback;
}

function notify(message, type) {
  if (!currentDeps || !currentDeps.notify) return;
  try {
    const result = currentDeps.notify(message, type);
    if (result && typeof result.then === 'function') result.catch(() => {});
  } catch {
    // Notifications are best-effort only.
  }
}

function showStatus(message, type = 'info') {
  if (!els || !els.status) return;
  els.status.textContent = message;
  els.status.classList.remove(
    'hidden',
    'prompt-library-status--info',
    'prompt-library-status--success',
    'prompt-library-status--error'
  );
  els.status.classList.add(`prompt-library-status--${type}`);
}

function clearStatus() {
  if (!els || !els.status) return;
  els.status.textContent = '';
  els.status.classList.remove(
    'prompt-library-status--info',
    'prompt-library-status--success',
    'prompt-library-status--error'
  );
  els.status.classList.add('hidden');
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'prompt-library-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'prompt-library-title');
  modalEl.innerHTML = `
    <style>
      #prompt-library-dialog .prompt-library-controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }
      #prompt-library-dialog .prompt-library-controls input[type='search'] { flex: 1 1 200px; min-width: 0; }
      #prompt-library-dialog .prompt-library-controls select { min-width: 160px; }
      #prompt-library-dialog .prompt-library-context textarea,
      #prompt-library-dialog .prompt-library-form textarea { width: 100%; box-sizing: border-box; resize: vertical; }
      #prompt-library-dialog .prompt-library-form { border: 1px solid var(--modal-border, #e3e6ea); border-radius: var(--cams-radius-lg, 12px); padding: 14px; margin-bottom: 14px; background: var(--modal-bg-2, #f7f8fa); }
      #prompt-library-dialog .prompt-library-form h4 { margin: 0 0 10px; font-size: 14px; }
      #prompt-library-dialog .prompt-library-form .export-section { border: 0; padding: 0; margin: 0 0 8px; }
      #prompt-library-dialog .prompt-library-form .form-row { margin-bottom: 8px; }
      #prompt-library-dialog .prompt-library-form-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }
      #prompt-library-dialog .prompt-library-card { border: 1px solid var(--modal-border, #e3e6ea); border-radius: var(--cams-radius-lg, 12px); padding: 12px 14px; margin-bottom: 10px; background: var(--modal-bg, #fff); }
      #prompt-library-dialog .prompt-library-card--disabled { opacity: 0.75; background: var(--modal-bg-2, #f7f8fa); }
      #prompt-library-dialog .prompt-library-card-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
      #prompt-library-dialog .prompt-library-card-title { margin: 0; font-size: 14px; font-weight: 700; color: var(--modal-text, #1f2429); }
      #prompt-library-dialog .prompt-library-card-meta { display: flex; gap: 6px; flex-wrap: wrap; }
      #prompt-library-dialog .prompt-library-badge { display: inline-block; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--modal-border, #e3e6ea); background: var(--modal-bg-2, #f7f8fa); color: var(--modal-muted, #5e646b); font-size: 11px; font-weight: 600; }
      #prompt-library-dialog .prompt-library-badge--built-in { border-color: var(--cams-brand, #e5461f); color: var(--cams-brand, #e5461f); }
      #prompt-library-dialog .prompt-library-card-description { margin: 6px 0; color: var(--modal-muted, #5e646b); font-size: 12.5px; }
      #prompt-library-dialog .prompt-library-card-preview { margin: 0; padding: 8px 10px; max-height: 96px; overflow: auto; border-radius: var(--cams-radius-md, 8px); background: var(--modal-bg-2, #f7f8fa); color: var(--modal-text, #1f2429); font-family: var(--cams-font-mono, monospace); font-size: 11.5px; white-space: pre-wrap; }
      #prompt-library-dialog .prompt-library-card-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 10px; }
      #prompt-library-dialog .prompt-library-toggle { display: inline-flex; align-items: center; gap: 6px; margin-right: auto; font-size: 12px; color: var(--modal-muted, #5e646b); cursor: pointer; }
      #prompt-library-dialog .prompt-library-delete-warning { color: var(--cams-danger, #ef4444); font-size: 12px; font-weight: 600; }
      #prompt-library-dialog .prompt-library-empty { padding: 18px; text-align: center; color: var(--modal-muted, #5e646b); font-size: 13px; }
      #prompt-library-dialog .prompt-library-disabled { margin-top: 14px; }
      #prompt-library-dialog .prompt-library-disabled h4 { margin: 0 0 8px; font-size: 13px; color: var(--modal-muted, #5e646b); }
      #prompt-library-dialog .prompt-library-status { margin-bottom: 10px; padding: 8px 10px; border-radius: var(--cams-radius-md, 8px); font-size: 12.5px; }
      #prompt-library-dialog .prompt-library-status--info { background: var(--modal-bg-2, #f7f8fa); color: var(--modal-text, #1f2429); }
      #prompt-library-dialog .prompt-library-status--success { background: rgba(26, 122, 86, 0.12); color: var(--cams-success, #1a7a56); }
      #prompt-library-dialog .prompt-library-status--error { background: rgba(239, 68, 68, 0.12); color: var(--cams-danger, #ef4444); }
    </style>
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large prompt-library-dialog-content">
      <div class="modal-header">
        <h3 id="prompt-library-title">Prompt Library</h3>
        <button type="button" class="modal-close" id="prompt-library-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="prompt-library-status hidden" id="prompt-library-status" role="status" aria-live="polite"></div>
        <div class="export-section prompt-library-context">
          <label for="prompt-library-context">Prompt context / selection</label>
          <textarea id="prompt-library-context" rows="3" placeholder="Optional text used for {{selection}}, {{document}} and {{input}}"></textarea>
        </div>
        <div class="prompt-library-controls">
          <input type="search" id="prompt-library-search" placeholder="Search prompts…" aria-label="Search prompts" />
          <select id="prompt-library-category" aria-label="Filter by category"></select>
          <button type="button" id="prompt-library-new" class="btn btn-primary" data-action="new">New prompt</button>
        </div>
        <div class="prompt-library-form hidden" id="prompt-library-form">
          <h4 id="prompt-library-form-heading">New prompt</h4>
          <div class="form-row">
            <label for="prompt-library-form-title">Title</label>
            <input type="text" id="prompt-library-form-title" />
          </div>
          <div class="form-row">
            <label for="prompt-library-form-category">Category</label>
            <input type="text" id="prompt-library-form-category" placeholder="e.g. Writing" />
          </div>
          <div class="form-row">
            <label for="prompt-library-form-description">Description</label>
            <input type="text" id="prompt-library-form-description" />
          </div>
          <div class="export-section">
            <label for="prompt-library-form-system">System prompt</label>
            <textarea id="prompt-library-form-system" rows="3"></textarea>
          </div>
          <div class="export-section">
            <label for="prompt-library-form-user-template">User prompt template</label>
            <textarea id="prompt-library-form-user-template" rows="4" placeholder="e.g. Summarize this: {{selection}}"></textarea>
          </div>
          <div class="prompt-library-form-actions">
            <button type="button" class="btn btn-secondary" data-action="cancel-edit">Cancel</button>
            <button type="button" class="btn btn-primary" data-action="save">Save prompt</button>
          </div>
        </div>
        <div class="prompt-library-list" id="prompt-library-list"></div>
        <div class="prompt-library-disabled hidden" id="prompt-library-disabled">
          <h4>Disabled built-ins</h4>
          <div class="prompt-library-disabled-list" id="prompt-library-disabled-list"></div>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" id="prompt-library-close-footer" class="btn btn-secondary" data-close>Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    status: modalEl.querySelector('#prompt-library-status'),
    context: modalEl.querySelector('#prompt-library-context'),
    search: modalEl.querySelector('#prompt-library-search'),
    category: modalEl.querySelector('#prompt-library-category'),
    newBtn: modalEl.querySelector('#prompt-library-new'),
    form: modalEl.querySelector('#prompt-library-form'),
    formHeading: modalEl.querySelector('#prompt-library-form-heading'),
    formTitle: modalEl.querySelector('#prompt-library-form-title'),
    formCategory: modalEl.querySelector('#prompt-library-form-category'),
    formDescription: modalEl.querySelector('#prompt-library-form-description'),
    formSystem: modalEl.querySelector('#prompt-library-form-system'),
    formUserTemplate: modalEl.querySelector('#prompt-library-form-user-template'),
    formCancel: modalEl.querySelector('[data-action="cancel-edit"]'),
    formSave: modalEl.querySelector('[data-action="save"]'),
    list: modalEl.querySelector('#prompt-library-list'),
    disabledSection: modalEl.querySelector('#prompt-library-disabled'),
    disabledList: modalEl.querySelector('#prompt-library-disabled-list'),
  };

  els.search.addEventListener('input', handleSearchInput);
  els.category.addEventListener('change', handleCategoryChange);
  els.newBtn.addEventListener('click', handleOpenCreate);
  els.formCancel.addEventListener('click', handleCancelEdit);
  els.formSave.addEventListener('click', handleSubmitForm);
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

function makeButton(label, className, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.setAttribute('data-action', action);
  return button;
}

function buildCard(prompt, { disabled = false } = {}) {
  const card = document.createElement('div');
  card.className = disabled
    ? 'prompt-library-card prompt-library-card--disabled'
    : 'prompt-library-card';
  card.setAttribute('data-prompt-id', prompt.id);
  card.setAttribute('data-source', prompt.source || 'built-in');

  const header = document.createElement('div');
  header.className = 'prompt-library-card-header';

  const title = document.createElement('h4');
  title.className = 'prompt-library-card-title';
  title.textContent = prompt.title || '';

  const meta = document.createElement('div');
  meta.className = 'prompt-library-card-meta';

  const category = document.createElement('span');
  category.className = 'prompt-library-badge prompt-library-badge--category';
  category.textContent = prompt.category || '';

  const source = document.createElement('span');
  source.className = `prompt-library-badge prompt-library-badge--${prompt.source || 'built-in'}`;
  source.textContent = prompt.source === 'custom' ? 'Custom' : 'Built-in';

  meta.append(category, source);
  header.append(title, meta);

  const description = document.createElement('p');
  description.className = 'prompt-library-card-description';
  description.textContent = prompt.description || '';

  const preview = document.createElement('pre');
  preview.className = 'prompt-library-card-preview';
  preview.textContent = prompt.userTemplate || '';

  const actions = document.createElement('div');
  actions.className = 'prompt-library-card-actions';

  if (prompt.source === 'built-in') {
    const toggleLabel = document.createElement('label');
    toggleLabel.className = 'prompt-library-toggle';
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = !disabled;
    toggle.setAttribute('data-action', 'toggle');
    toggle.setAttribute(
      'aria-label',
      `${disabled ? 'Enable' : 'Disable'} ${prompt.title || 'prompt'}`
    );
    toggle.addEventListener('change', () => handleToggleBuiltIn(prompt, toggle.checked));
    const toggleText = document.createElement('span');
    toggleText.textContent = disabled ? 'Disabled' : 'Enabled';
    toggleLabel.append(toggle, toggleText);
    actions.appendChild(toggleLabel);
  }

  if (!disabled) {
    const runButton = makeButton('Run', 'btn btn-primary', 'run');
    runButton.addEventListener('click', () => handleRun(prompt));
    const copyButton = makeButton('Copy', 'btn btn-secondary', 'copy');
    copyButton.addEventListener('click', () => handleCopy(prompt));
    actions.append(runButton, copyButton);

    if (prompt.source === 'custom') {
      if (state.deleteConfirmId === prompt.id) {
        const warning = document.createElement('span');
        warning.className = 'prompt-library-delete-warning';
        warning.textContent = 'Delete this prompt?';
        const confirmButton = makeButton('Confirm delete', 'btn btn-danger', 'confirm-delete');
        confirmButton.addEventListener('click', () => handleConfirmDelete(prompt));
        const cancelButton = makeButton('Cancel', 'btn btn-secondary', 'cancel-delete');
        cancelButton.addEventListener('click', handleCancelDelete);
        actions.append(warning, confirmButton, cancelButton);
      } else {
        const editButton = makeButton('Edit', 'btn btn-secondary', 'edit');
        editButton.addEventListener('click', () => handleOpenEdit(prompt));
        const deleteButton = makeButton('Delete', 'btn btn-secondary', 'delete');
        deleteButton.addEventListener('click', () => handleRequestDelete(prompt));
        actions.append(editButton, deleteButton);
      }
    }
  }

  card.append(header, description, preview, actions);
  return card;
}

function emptyMessage(text) {
  const empty = document.createElement('div');
  empty.className = 'prompt-library-empty';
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

function filterPrompts(prompts) {
  const searched = searchPrompts(prompts, state.search);
  if (state.category === 'All') return searched;
  return searched.filter((prompt) => prompt.category === state.category);
}

function renderCategoryOptions(categories) {
  els.category.innerHTML = '';
  const allOption = document.createElement('option');
  allOption.value = 'All';
  allOption.textContent = 'All categories';
  els.category.appendChild(allOption);
  categories.forEach((category) => {
    const option = document.createElement('option');
    option.value = category;
    option.textContent = category;
    els.category.appendChild(option);
  });
  els.category.value = state.category;
}

function renderFormState() {
  if (state.editing) {
    els.form.classList.remove('hidden');
    els.formHeading.textContent = state.editing.mode === 'edit' ? 'Edit prompt' : 'New prompt';
  } else {
    els.form.classList.add('hidden');
  }
}

function render() {
  if (!els) return;

  const activeAll = listPrompts(state.library);
  const disabledIds = new Set(state.library.disabledBuiltIns);
  const allBuiltIns = listPrompts({ custom: [], disabledBuiltIns: [] });
  const disabledAll = allBuiltIns
    .filter((prompt) => disabledIds.has(prompt.id))
    .map((prompt) => ({ ...prompt, disabled: true }));

  const categories = Array.from(
    new Set([...activeAll, ...disabledAll].map((prompt) => prompt.category).filter(Boolean))
  ).sort(compareLabels);
  if (state.category !== 'All' && !categories.includes(state.category)) {
    state.category = 'All';
  }
  renderCategoryOptions(categories);
  renderFormState();

  const active = filterPrompts(activeAll);
  const disabled = filterPrompts(disabledAll);

  els.list.innerHTML = '';
  if (state.loading) {
    els.list.appendChild(emptyMessage('Loading prompts…'));
  } else if (active.length === 0) {
    els.list.appendChild(
      emptyMessage(
        activeAll.length === 0
          ? 'No prompts enabled. Enable a built-in below or create a custom prompt.'
          : 'No prompts match your search.'
      )
    );
  } else {
    active.forEach((prompt) => els.list.appendChild(buildCard(prompt)));
  }

  els.disabledList.innerHTML = '';
  if (!state.loading && disabled.length > 0) {
    disabled.forEach((prompt) =>
      els.disabledList.appendChild(buildCard(prompt, { disabled: true }))
    );
    els.disabledSection.classList.remove('hidden');
  } else {
    els.disabledSection.classList.add('hidden');
  }
}

function fillForm(values = {}) {
  if (!els) return;
  els.formTitle.value = values.title || '';
  els.formCategory.value = values.category || '';
  els.formDescription.value = values.description || '';
  els.formSystem.value = values.system || '';
  els.formUserTemplate.value = values.userTemplate || '';
}

function focusForm() {
  if (els && typeof els.formTitle.focus === 'function') els.formTitle.focus();
}

function reportError(message, type = 'error') {
  showStatus(message, type);
  notify(message, type);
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
  if (!state.open) return;
  clearStatus();
  state.editing = { mode: 'create' };
  state.deleteConfirmId = null;
  fillForm();
  render();
  focusForm();
}

function handleOpenEdit(prompt) {
  if (!state.open) return;
  clearStatus();
  state.editing = { mode: 'edit', id: prompt.id };
  state.deleteConfirmId = null;
  fillForm(prompt);
  render();
  focusForm();
}

function handleCancelEdit() {
  if (!state.open) return;
  state.editing = null;
  clearStatus();
  render();
}

function handleRequestDelete(prompt) {
  if (!state.open) return;
  clearStatus();
  state.deleteConfirmId = prompt.id;
  render();
}

function handleCancelDelete() {
  if (!state.open) return;
  state.deleteConfirmId = null;
  render();
}

function reportSaveError(err, session) {
  if (!isCurrent(session)) return;
  reportError(errorText(err, DEFAULT_SAVE_ERROR), 'error');
}

function commitLibrary(nextLibrary, successMessage, session) {
  state.library = normalizePromptLibrary(nextLibrary);
  render();

  if (!currentDeps || !currentDeps.saveLibrary) {
    showStatus(successMessage, 'success');
    notify(successMessage, 'success');
    return;
  }

  let result;
  try {
    result = currentDeps.saveLibrary(serializePromptLibrary(state.library));
  } catch (err) {
    reportSaveError(err, session);
    return;
  }

  if (result && typeof result.then === 'function') {
    Promise.resolve(result).then(
      () => {
        if (!isCurrent(session)) return;
        showStatus(successMessage, 'success');
        notify(successMessage, 'success');
      },
      (err) => reportSaveError(err, session)
    );
    return;
  }

  showStatus(successMessage, 'success');
  notify(successMessage, 'success');
}

function handleSubmitForm() {
  if (!state.open || !state.editing) return;
  clearStatus();
  const session = state.session;
  const values = {
    title: els.formTitle.value,
    category: els.formCategory.value,
    description: els.formDescription.value,
    system: els.formSystem.value,
    userTemplate: els.formUserTemplate.value,
  };

  let result;
  try {
    if (state.editing.mode === 'edit') {
      result = updateCustomPrompt(state.library, state.editing.id, values);
      if (!result) {
        reportError('Prompt not found.', 'error');
        return;
      }
    } else {
      result = createCustomPrompt(state.library, values);
    }
  } catch (err) {
    reportError(errorText(err, DEFAULT_FORM_ERROR), 'error');
    return;
  }

  state.editing = null;
  state.deleteConfirmId = null;
  commitLibrary(result.library, 'Prompt saved.', session);
}

function handleConfirmDelete(prompt) {
  if (!state.open) return;
  const exists = state.library.custom.some((entry) => entry.id === prompt.id);
  if (!exists) {
    state.deleteConfirmId = null;
    reportError('Prompt not found.', 'error');
    render();
    return;
  }
  const session = state.session;
  const next = deleteCustomPrompt(state.library, prompt.id);
  state.deleteConfirmId = null;
  if (state.editing && state.editing.id === prompt.id) state.editing = null;
  clearStatus();
  commitLibrary(next, 'Prompt deleted.', session);
}

function handleToggleBuiltIn(prompt, enabled) {
  if (!state.open) return;
  const session = state.session;
  const next = setBuiltInEnabled(state.library, prompt.id, enabled);
  state.deleteConfirmId = null;
  const message = enabled
    ? `Enabled ${prompt.title || 'prompt'}.`
    : `Disabled ${prompt.title || 'prompt'}.`;
  clearStatus();
  commitLibrary(next, message, session);
}

function buildRenderContext() {
  const value = els && els.context ? els.context.value : '';
  return { input: value, selection: value, document: value };
}

function buildCopyText(prompt, rendered) {
  const parts = [];
  if (prompt.system) parts.push(prompt.system);
  if (rendered) parts.push(rendered);
  return parts.join('\n\n');
}

async function handleRun(prompt) {
  if (!state.open) return;
  if (!currentDeps || !currentDeps.onRun) {
    reportError('Run is not available.', 'error');
    return;
  }

  const session = state.session;
  const rendered = renderUserPrompt(prompt, buildRenderContext());
  clearStatus();

  try {
    const result = currentDeps.onRun(prompt, rendered);
    if (result && typeof result.then === 'function') {
      await Promise.resolve(result);
      if (!isCurrent(session)) return;
    }
  } catch (err) {
    if (!isCurrent(session)) return;
    reportError(errorText(err, DEFAULT_RUN_ERROR), 'error');
    return;
  }

  if (!isCurrent(session)) return;
  settle(true, { close: true });
}

async function handleCopy(prompt) {
  if (!state.open) return;
  if (!currentDeps || !currentDeps.copyText) {
    reportError('Copy is not available.', 'error');
    return;
  }

  const session = state.session;
  const rendered = renderUserPrompt(prompt, buildRenderContext());
  const text = buildCopyText(prompt, rendered);
  clearStatus();

  try {
    const result = currentDeps.copyText(text);
    if (result && typeof result.then === 'function') {
      await Promise.resolve(result);
    }
  } catch (err) {
    if (!isCurrent(session)) return;
    reportError(errorText(err, DEFAULT_COPY_ERROR), 'error');
    return;
  }

  if (!isCurrent(session)) return;
  showStatus('Prompt copied to clipboard.', 'success');
  notify('Prompt copied to clipboard.', 'success');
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
  state.loading = false;
  state.editing = null;
  state.deleteConfirmId = null;
  state.session += 1;
  const resolve = state.resolve;
  state.resolve = null;
  if (!state.settled) {
    state.settled = true;
    if (resolve) resolve(false);
  }
}

function reportLoadError(err, session) {
  if (!isCurrent(session)) return;
  reportError(errorText(err, DEFAULT_LOAD_ERROR), 'error');
}

function loadLibrary(session) {
  let raw;
  try {
    raw = currentDeps.getLibrary();
  } catch (err) {
    state.loading = false;
    state.library = normalizePromptLibrary({});
    render();
    reportLoadError(err, session);
    return;
  }

  if (raw && typeof raw.then === 'function') {
    state.loading = true;
    render();
    Promise.resolve(raw).then(
      (value) => {
        if (!isCurrent(session)) return;
        state.loading = false;
        state.library = normalizePromptLibrary(value);
        render();
      },
      (err) => {
        if (!isCurrent(session)) return;
        state.loading = false;
        state.library = normalizePromptLibrary({});
        render();
        reportLoadError(err, session);
      }
    );
    return;
  }

  state.loading = false;
  state.library = normalizePromptLibrary(raw);
  render();
}

/**
 * Open the Prompt Library dialog.
 *
 * @param {object} [deps]
 * @param {() => (object|Promise<object>)} [deps.getLibrary] loads the persisted library
 * @param {(library: object) => (void|Promise<void>)} [deps.saveLibrary] persists a normalized library
 * @param {(prompt: object, renderedUserPrompt: string) => (void|Promise<void>)} [deps.onRun] runs a prompt
 * @param {(text: string) => (void|Promise<void>)} [deps.copyText] clipboard writer
 * @param {(message: string, type?: string) => void} [deps.notify] optional toast/notification hook
 * @returns {Promise<boolean>} true when a prompt was run, false on close/cancel
 */
function showPromptLibraryDialog(deps = {}) {
  return new Promise((resolve) => {
    if (state.open) closePromptLibraryDialog();

    currentDeps = normalizeDeps(deps);
    ensureDialog();

    state.session += 1;
    const session = state.session;
    state.open = true;
    state.settled = false;
    state.resolve = resolve;
    state.loading = false;
    state.library = normalizePromptLibrary({});
    state.search = '';
    state.category = 'All';
    state.editing = null;
    state.deleteConfirmId = null;

    els.search.value = '';
    els.context.value = '';
    fillForm();
    clearStatus();

    modalManager.open();
    loadLibrary(session);
  });
}

/**
 * Close the Prompt Library dialog, resolving any pending open promise with
 * false.
 */
function closePromptLibraryDialog() {
  if (!state.open) return;
  if (modalManager && modalManager.isOpen()) {
    modalManager.close();
    return;
  }
  handleModalClose();
}

/**
 * @returns {boolean} whether the Prompt Library dialog is currently open
 */
function isPromptLibraryDialogOpen() {
  return Boolean(state.open && modalManager && modalManager.isOpen());
}

module.exports = {
  showPromptLibraryDialog,
  closePromptLibraryDialog,
  isPromptLibraryDialogOpen,
};

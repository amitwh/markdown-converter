/**
 * Keyboard Shortcuts dialog (v5, M2.5).
 *
 * A single reusable CAMS2 modal (`#shortcuts-dialog`) that lists every
 * command from `DEFAULT_SHORTCUTS`, lets the user search, type or record a
 * chord, reset individual rows or all shortcuts, and persist only the
 * overrides that differ from the defaults.
 *
 * All dynamic command labels are written with textContent / DOM attributes;
 * only the static shell and its scoped styles use innerHTML.
 *
 * @module shortcuts-dialog
 */

const {
  DEFAULT_SHORTCUTS,
  formatShortcut,
  normalizeShortcut,
  resolveShortcuts,
  findConflicts,
  setShortcut,
  resetShortcut,
} = require('../utils/shortcut-map');

const DEFAULT_LOAD_ERROR = 'Could not load shortcuts.';
const DEFAULT_SAVE_ERROR = 'Could not save shortcuts.';
const SAVED_MESSAGE = 'Shortcuts saved.';
const RECORDING_CANCELLED_MESSAGE = '';
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph']);

const NAMED_KEY_TOKENS = {
  escape: 'Escape',
  esc: 'Escape',
  enter: 'Enter',
  return: 'Enter',
  space: 'Space',
  spacebar: 'Space',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
};

const CODE_TOKENS = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: 'backslash',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Semicolon: 'semicolon',
  Quote: 'quote',
  Backquote: '`',
  Space: 'Space',
  NumpadAdd: 'plus',
  NumpadSubtract: '-',
  NumpadDecimal: '.',
  NumpadDivide: '/',
  NumpadEnter: 'Enter',
  NumpadEqual: '=',
};

let modalEl = null;
let modalManager = null;
let els = null;
let currentDeps = null;
let documentListenerAttached = false;

const state = {
  open: false,
  settled: true,
  resolve: null,
  session: 0,
  loading: false,
  loaded: false,
  saving: false,
  draft: {},
  rowValues: {},
  invalidIds: new Set(),
  search: '',
  recordingId: null,
};

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  return {
    getOverrides: typeof safe.getOverrides === 'function' ? safe.getOverrides : () => ({}),
    saveOverrides: typeof safe.saveOverrides === 'function' ? safe.saveOverrides : () => {},
    notify: typeof safe.notify === 'function' ? safe.notify : null,
    onSaved: typeof safe.onSaved === 'function' ? safe.onSaved : null,
  };
}

function isThenable(value) {
  return Boolean(value && typeof value.then === 'function');
}

function isCurrent(session) {
  return Boolean(state.open && session === state.session);
}

function sanitizeErrorMessage(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 300) : fallback;
}

function errorText(err, fallback) {
  const raw = err && typeof err === 'object' && typeof err.message === 'string' ? err.message : err;
  return sanitizeErrorMessage(raw, fallback);
}

function notify(message, type) {
  if (!currentDeps || typeof currentDeps.notify !== 'function') return;
  try {
    const result = currentDeps.notify(message, type);
    if (isThenable(result)) Promise.resolve(result).catch(() => {});
  } catch {
    // Notifications are best-effort only.
  }
}

function showStatus(message, type = 'info') {
  if (!els || !els.status) return;
  const text = typeof message === 'string' ? message : '';
  els.status.textContent = text;
  els.status.classList.remove(
    'hidden',
    'shortcuts-dialog-status--info',
    'shortcuts-dialog-status--success',
    'shortcuts-dialog-status--error'
  );
  if (!text) {
    els.status.classList.add('hidden');
    return;
  }
  els.status.classList.add(`shortcuts-dialog-status--${type}`);
}

function clearStatus() {
  showStatus('', 'info');
}

function buildOverrideDiff(overrides) {
  const resolved = resolveShortcuts(overrides);
  const diff = {};
  for (const [id, entry] of Object.entries(resolved)) {
    if (entry.shortcut !== entry.defaultShortcut) diff[id] = entry.shortcut;
  }
  return diff;
}

function valuesFromDraft(draft) {
  const resolved = resolveShortcuts(draft);
  const values = {};
  for (const [id, entry] of Object.entries(resolved)) values[id] = entry.shortcut;
  return values;
}

function pruneOverride(overrides, id) {
  const resolved = resolveShortcuts(overrides)[id];
  if (resolved && resolved.shortcut === resolved.defaultShortcut) {
    return resetShortcut(overrides, id);
  }
  return overrides;
}

function conflictMessage(conflict) {
  const labels = conflict.ids.map((id) =>
    DEFAULT_SHORTCUTS[id] ? DEFAULT_SHORTCUTS[id].label : id
  );
  return `Shortcut conflict: ${conflict.shortcut} is already used by ${labels.join(', ')}.`;
}

function setControlsDisabled(disabled, { search = false } = {}) {
  if (!els) return;
  els.save.disabled = disabled;
  els.resetAll.disabled = disabled;
  if (search) els.search.disabled = disabled;
  if (els.list) {
    els.list.querySelectorAll('input, button').forEach((el) => {
      el.disabled = disabled;
    });
  }
}

function clearInvalidMarkers() {
  state.invalidIds.clear();
  if (!els || !els.list) return;
  els.list.querySelectorAll('.shortcuts-input--invalid').forEach((input) => {
    input.classList.remove('shortcuts-input--invalid');
  });
}

function getRow(id) {
  if (!els || !els.list) return null;
  return els.list.querySelector(`.shortcuts-row[data-command-id="${id}"]`);
}

function getRowInput(id) {
  const row = getRow(id);
  if (row) return row.querySelector('input[data-shortcut-input]');
  if (!els || !els.list) return null;
  return els.list.querySelector(`input[data-shortcut-input][data-command-id="${id}"]`);
}

function syncRowValuesFromDom() {
  if (!els || !els.list) return;
  els.list.querySelectorAll('input[data-shortcut-input]').forEach((input) => {
    const id = input.dataset.commandId;
    if (id) state.rowValues[id] = input.value;
  });
}

function refreshRowStates() {
  if (!els || !els.list) return;
  const effective = resolveShortcuts(state.draft);
  const conflicts = findConflicts(effective);
  const conflictByRow = new Map();
  for (const conflict of conflicts) {
    const text = conflictMessage(conflict);
    for (const id of conflict.ids) conflictByRow.set(id, text);
  }

  const rows = els.list.querySelectorAll('.shortcuts-row');
  rows.forEach((row) => {
    const id = row.dataset.commandId;
    const entry = effective[id];
    const customised = Boolean(entry && entry.customised);
    const conflictText = conflictByRow.get(id) || '';
    row.classList.toggle('shortcuts-row--customised', customised);
    row.classList.toggle('shortcuts-row--conflict', Boolean(conflictText));
    row.dataset.customised = String(customised);
    row.dataset.conflict = String(Boolean(conflictText));

    const custom = row.querySelector('.shortcuts-row-custom');
    if (custom) {
      custom.textContent = customised ? 'Custom' : '';
      custom.classList.toggle('hidden', !customised);
    }
    const conflictEl = row.querySelector('.shortcuts-row-conflict');
    if (conflictEl) {
      conflictEl.textContent = conflictText;
      conflictEl.classList.toggle('hidden', !conflictText);
    }
    const input = row.querySelector('input[data-shortcut-input]');
    if (input) input.classList.toggle('shortcuts-input--invalid', state.invalidIds.has(id));

    const recording = state.recordingId === id;
    const recordBtn = row.querySelector('[data-action="record"]');
    if (recordBtn) {
      recordBtn.textContent = recording ? 'Press keys…' : 'Record';
      if (recording) recordBtn.setAttribute('aria-pressed', 'true');
      else recordBtn.removeAttribute('aria-pressed');
    }
    row.classList.toggle('shortcuts-row--recording', recording);
  });
}

function emptyMessage(text) {
  const div = document.createElement('div');
  div.className = 'shortcuts-dialog-empty';
  div.textContent = text;
  return div;
}

function filterEntries(entries, query) {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  if (!q) return entries;
  return entries.filter((entry) => {
    const haystack = `${entry.label} ${entry.id} ${entry.shortcut} ${entry.defaultShortcut}`;
    return haystack.toLowerCase().includes(q);
  });
}

function buildRow(entry) {
  const row = document.createElement('div');
  row.className = 'shortcuts-row';
  row.dataset.commandId = entry.id;
  row.setAttribute('role', 'listitem');

  const info = document.createElement('div');
  info.className = 'shortcuts-row-info';

  const label = document.createElement('span');
  label.className = 'shortcuts-row-label';
  label.textContent = entry.label;

  const meta = document.createElement('div');
  meta.className = 'shortcuts-row-meta';
  const custom = document.createElement('span');
  custom.className = 'shortcuts-row-custom hidden';
  const conflict = document.createElement('span');
  conflict.className = 'shortcuts-row-conflict hidden';
  meta.append(custom, conflict);
  info.append(label, meta);

  const controls = document.createElement('div');
  controls.className = 'shortcuts-row-controls';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'shortcuts-input';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.dataset.commandId = entry.id;
  input.setAttribute('data-shortcut-input', '');
  input.setAttribute('aria-label', `Shortcut for ${entry.label}`);
  input.value = Object.prototype.hasOwnProperty.call(state.rowValues, entry.id)
    ? state.rowValues[entry.id]
    : entry.shortcut;
  input.addEventListener('input', () => handleRowInput(entry.id, input));
  input.addEventListener('change', () => commitRow(entry.id, input.value));
  input.addEventListener('focus', () => {
    if (state.recordingId !== null && state.recordingId !== entry.id) cancelRecording();
  });
  input.addEventListener('keydown', (event) => handleRowKeydown(event, entry.id, input));

  const recordButton = document.createElement('button');
  recordButton.type = 'button';
  recordButton.className = 'btn btn-secondary shortcuts-row-button shortcuts-row-record';
  recordButton.dataset.action = 'record';
  recordButton.dataset.commandId = entry.id;
  recordButton.textContent = 'Record';
  recordButton.setAttribute('aria-label', `Record shortcut for ${entry.label}`);
  recordButton.addEventListener('click', () => handleRecordClick(entry.id));

  const resetButton = document.createElement('button');
  resetButton.type = 'button';
  resetButton.className = 'btn btn-secondary shortcuts-row-button shortcuts-row-reset';
  resetButton.dataset.action = 'reset';
  resetButton.dataset.commandId = entry.id;
  resetButton.textContent = 'Reset';
  resetButton.setAttribute('aria-label', `Reset shortcut for ${entry.label}`);
  resetButton.addEventListener('click', () => resetRow(entry.id));

  controls.append(input, recordButton, resetButton);
  row.append(info, controls);
  return row;
}

function renderList() {
  if (!els || !els.list) return;
  els.list.textContent = '';

  if (state.loading) {
    els.list.appendChild(emptyMessage('Loading shortcuts…'));
    return;
  }
  if (!state.loaded) {
    els.list.appendChild(emptyMessage('Shortcuts are unavailable.'));
    return;
  }

  const entries = Object.values(resolveShortcuts(state.draft));
  const filtered = filterEntries(entries, state.search);
  if (filtered.length === 0) {
    els.list.appendChild(emptyMessage('No shortcuts match your search.'));
  } else {
    filtered.forEach((entry) => els.list.appendChild(buildRow(entry)));
  }
  refreshRowStates();
}

function handleRowInput(id, input) {
  if (!state.open) return;
  state.rowValues[id] = input.value;
  state.invalidIds.delete(id);
  input.classList.remove('shortcuts-input--invalid');
  clearStatus();
}

function handleRowKeydown(event, id, input) {
  if (!state.open) return;
  if (state.recordingId !== null) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    commitRow(id, input.value);
    return;
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    clearRow(id);
  }
}

function commitRow(id, rawValue) {
  if (!state.open) return false;
  const result = setShortcut(state.draft, id, rawValue);
  const input = getRowInput(id);
  if (result.error) {
    state.rowValues[id] = rawValue;
    state.invalidIds.add(id);
    if (input) {
      input.classList.add('shortcuts-input--invalid');
    }
    showStatus(result.error, 'error');
    refreshRowStates();
    return false;
  }
  const next = pruneOverride(result.overrides, id);
  state.draft = next;
  const effective = resolveShortcuts(next)[id].shortcut;
  state.rowValues[id] = effective;
  state.invalidIds.delete(id);
  if (input) {
    input.value = effective;
    input.classList.remove('shortcuts-input--invalid');
  }
  clearStatus();
  refreshRowStates();
  return true;
}

function clearRow(id) {
  if (!state.open) return;
  const result = setShortcut(state.draft, id, '');
  if (result.error) {
    showStatus(result.error, 'error');
    return;
  }
  const next = pruneOverride(result.overrides, id);
  state.draft = next;
  state.rowValues[id] = '';
  state.invalidIds.delete(id);
  const input = getRowInput(id);
  if (input) {
    input.value = '';
    input.classList.remove('shortcuts-input--invalid');
  }
  clearStatus();
  refreshRowStates();
}

function resetRow(id) {
  if (!state.open || state.loading || state.saving) return;
  if (state.recordingId !== null) cancelRecording();
  const next = resetShortcut(state.draft, id);
  state.draft = next;
  const effective = resolveShortcuts(next)[id].shortcut;
  state.rowValues[id] = effective;
  state.invalidIds.delete(id);
  const input = getRowInput(id);
  if (input) {
    input.value = effective;
    input.classList.remove('shortcuts-input--invalid');
  }
  clearStatus();
  refreshRowStates();
}

function handleResetAll() {
  if (!state.open || state.loading || state.saving) return;
  if (state.recordingId !== null) cancelRecording();
  state.draft = {};
  state.rowValues = valuesFromDraft({});
  state.invalidIds.clear();
  if (els && els.list) {
    els.list.querySelectorAll('.shortcuts-row').forEach((row) => {
      const id = row.dataset.commandId;
      const input = row.querySelector('input[data-shortcut-input]');
      if (input && id) {
        input.value = state.rowValues[id];
        input.classList.remove('shortcuts-input--invalid');
      }
    });
  }
  refreshRowStates();
  showStatus('Defaults restored — press Save to apply.', 'info');
}

function handleSearchInput() {
  if (!state.open) return;
  syncRowValuesFromDom();
  state.search = els.search.value;
  renderList();
}

function attachDocumentKeydown() {
  if (documentListenerAttached) return;
  document.addEventListener('keydown', handleDocumentKeydown);
  documentListenerAttached = true;
}

function detachDocumentKeydown() {
  if (!documentListenerAttached) return;
  document.removeEventListener('keydown', handleDocumentKeydown);
  documentListenerAttached = false;
}

function handleDocumentKeydown(event) {
  if (!state.open) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (state.recordingId !== null) cancelRecording();
    else closeShortcutsDialog();
    return;
  }
  if (state.recordingId !== null) captureRecordingKey(event);
}

function isModifierKey(key) {
  return MODIFIER_KEYS.has(key);
}

function tokenFromCode(code) {
  if (typeof code !== 'string' || !code) return null;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  return CODE_TOKENS[code] || null;
}

function keyTokenFromEvent(event) {
  if (!event) return null;
  const rawKey = typeof event.key === 'string' ? event.key : '';
  if (isModifierKey(rawKey)) return null;
  if (rawKey === ' ' || rawKey === 'Spacebar') return 'Space';
  const lower = rawKey.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(NAMED_KEY_TOKENS, lower)) {
    return NAMED_KEY_TOKENS[lower];
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(rawKey)) return rawKey.toUpperCase();
  if (rawKey.length === 1) {
    if (/[a-z]/i.test(rawKey)) return rawKey.toUpperCase();
    if (/[0-9]/.test(rawKey)) return rawKey;
    if (rawKey === '+') return 'plus';
    if (rawKey === '\\') return 'backslash';
    if (rawKey === ';') return 'semicolon';
    if (rawKey === "'") return 'quote';
    if ([',', '.', '/', '-', '=', '[', ']', '`'].includes(rawKey)) return rawKey;
    return tokenFromCode(event.code);
  }
  if (!rawKey) return tokenFromCode(event.code);
  return tokenFromCode(event.code);
}

function startRecording(id) {
  if (!state.open || state.loading || state.saving) return;
  if (state.recordingId !== null) cancelRecording();
  state.recordingId = id;
  refreshRowStates();
  const entry = resolveShortcuts(state.draft)[id];
  const input = getRowInput(id);
  if (input && typeof input.focus === 'function') input.focus();
  showStatus(
    `Recording shortcut for ${entry ? entry.label : id}. Press Escape to cancel.`,
    'info'
  );
}

function stopRecording() {
  if (state.recordingId === null) return;
  state.recordingId = null;
  refreshRowStates();
}

function cancelRecording() {
  if (state.recordingId === null) return;
  stopRecording();
  showStatus(RECORDING_CANCELLED_MESSAGE, 'info');
}

function handleRecordClick(id) {
  if (!state.open || state.loading || state.saving) return;
  if (state.recordingId === id) {
    cancelRecording();
    return;
  }
  startRecording(id);
}

function captureRecordingKey(event) {
  const id = state.recordingId;
  if (id === null) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') {
    cancelRecording();
    return;
  }
  if (isModifierKey(event.key)) return;
  const keyToken = keyTokenFromEvent(event);
  if (!keyToken) {
    stopRecording();
    showStatus('Unrecognised shortcut combination.', 'error');
    return;
  }
  const chord = formatShortcut({
    ctrl: Boolean(event.ctrlKey),
    alt: Boolean(event.altKey),
    shift: Boolean(event.shiftKey),
    meta: Boolean(event.metaKey),
    key: keyToken,
  });
  const normalized = normalizeShortcut(chord);
  if (!normalized) {
    stopRecording();
    showStatus('Unrecognised shortcut combination.', 'error');
    return;
  }

  const input = getRowInput(id);
  stopRecording();
  const result = setShortcut(state.draft, id, normalized);
  if (result.error) {
    state.rowValues[id] = normalized;
    state.invalidIds.add(id);
    if (input) {
      input.value = normalized;
      input.classList.add('shortcuts-input--invalid');
    }
    showStatus(result.error, 'error');
    refreshRowStates();
    return;
  }
  const next = pruneOverride(result.overrides, id);
  state.draft = next;
  const effective = resolveShortcuts(next)[id].shortcut;
  state.rowValues[id] = effective;
  state.invalidIds.delete(id);
  if (input) {
    input.value = effective;
    input.classList.remove('shortcuts-input--invalid');
  }
  clearStatus();
  refreshRowStates();
}

function getRawValue(id) {
  const input = getRowInput(id);
  if (input) {
    state.rowValues[id] = input.value;
    return input.value;
  }
  if (Object.prototype.hasOwnProperty.call(state.rowValues, id)) return state.rowValues[id];
  return resolveShortcuts(state.draft)[id].shortcut;
}

function validateRowsForSave() {
  clearInvalidMarkers();
  let working = {};
  for (const id of Object.keys(DEFAULT_SHORTCUTS)) {
    const raw = getRawValue(id);
    const result = setShortcut(working, id, raw, { allowConflict: true });
    if (result.error) {
      state.invalidIds.add(id);
      showStatus(result.error, 'error');
      refreshRowStates();
      return null;
    }
    working = result.overrides;
  }
  const resolved = resolveShortcuts(working);
  const conflicts = findConflicts(resolved);
  if (conflicts.length > 0) {
    conflicts[0].ids.forEach((id) => state.invalidIds.add(id));
    showStatus(conflictMessage(conflicts[0]), 'error');
    refreshRowStates();
    return null;
  }
  return buildOverrideDiff(working);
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
  state.saving = false;
  state.recordingId = null;
  detachDocumentKeydown();
  state.session += 1;
  if (!state.settled) {
    state.settled = true;
    const resolve = state.resolve;
    state.resolve = null;
    if (resolve) resolve(false);
  } else {
    state.resolve = null;
  }
}

async function handleSave() {
  if (!state.open || state.saving || state.loading || !state.loaded) return;
  if (!currentDeps) return;
  const session = state.session;
  syncRowValuesFromDom();
  const diff = validateRowsForSave();
  if (!diff) return;

  state.saving = true;
  setControlsDisabled(true, { search: true });
  showStatus('Saving…', 'info');

  try {
    await Promise.resolve(currentDeps.saveOverrides(diff));
  } catch (err) {
    if (!isCurrent(session)) return;
    state.saving = false;
    setControlsDisabled(false, { search: true });
    showStatus(errorText(err, DEFAULT_SAVE_ERROR), 'error');
    return;
  }

  if (!isCurrent(session)) return;
  state.saving = false;
  state.draft = diff;
  state.rowValues = valuesFromDraft(diff);
  state.invalidIds.clear();
  showStatus(SAVED_MESSAGE, 'success');
  notify(SAVED_MESSAGE, 'success');
  if (currentDeps && typeof currentDeps.onSaved === 'function') {
    try {
      const result = currentDeps.onSaved(diff);
      if (isThenable(result)) Promise.resolve(result).catch(() => {});
    } catch {
      // Saved-state callbacks are best-effort only.
    }
  }
  settle(true, { close: true });
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'shortcuts-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'shortcuts-dialog-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large shortcuts-dialog-content">
      <div class="modal-header">
        <h3 id="shortcuts-dialog-title">Keyboard Shortcuts</h3>
        <button type="button" class="modal-close" id="shortcuts-dialog-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="shortcuts-dialog-status hidden" id="shortcuts-dialog-status" role="status" aria-live="polite"></div>
        <div class="shortcuts-dialog-controls">
          <input type="search" id="shortcuts-dialog-search" class="shortcuts-dialog-search" aria-label="Search shortcuts" autocomplete="off" />
        </div>
        <div class="shortcuts-dialog-list" id="shortcuts-dialog-list" role="list" aria-label="Keyboard shortcuts"></div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="shortcuts-dialog-reset-all">Reset all</button>
        <span class="shortcuts-dialog-spacer"></span>
        <button type="button" class="btn btn-secondary" id="shortcuts-dialog-cancel" data-close>Cancel</button>
        <button type="button" class="btn btn-primary" id="shortcuts-dialog-save">Save</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    status: modalEl.querySelector('#shortcuts-dialog-status'),
    search: modalEl.querySelector('#shortcuts-dialog-search'),
    list: modalEl.querySelector('#shortcuts-dialog-list'),
    resetAll: modalEl.querySelector('#shortcuts-dialog-reset-all'),
    cancel: modalEl.querySelector('#shortcuts-dialog-cancel'),
    save: modalEl.querySelector('#shortcuts-dialog-save'),
  };

  els.search.addEventListener('input', handleSearchInput);
  els.search.addEventListener('focus', () => {
    if (state.recordingId !== null) cancelRecording();
  });
  els.resetAll.addEventListener('click', handleResetAll);
  els.save.addEventListener('click', handleSave);
  modalEl.addEventListener('modal:close', handleModalClose);

  const ModalManager = getModalManager();
  modalManager = new ModalManager(modalEl, { focusFirst: false, closeOnEscape: false });
}

function ensureDialog() {
  if (modalEl && modalEl.isConnected) return;
  if (modalManager && modalManager.isOpen()) modalManager.close();
  detachDocumentKeydown();
  modalEl = null;
  modalManager = null;
  els = null;
  buildDialogDom();
}

function applyLoadedOverrides(raw, session) {
  if (!isCurrent(session)) return;
  state.loading = false;
  state.loaded = true;
  state.draft = buildOverrideDiff(raw);
  state.rowValues = valuesFromDraft(state.draft);
  state.invalidIds.clear();
  renderList();
  setControlsDisabled(false);
  const conflicts = findConflicts(resolveShortcuts(state.draft));
  if (conflicts.length > 0) showStatus(conflictMessage(conflicts[0]), 'error');
  else clearStatus();
}

function handleLoadFailure(err, session) {
  if (!isCurrent(session)) return;
  state.loading = false;
  state.loaded = false;
  state.draft = {};
  state.rowValues = {};
  state.invalidIds.clear();
  renderList();
  setControlsDisabled(true);
  showStatus(errorText(err, DEFAULT_LOAD_ERROR), 'error');
}

function loadOverrides(session) {
  let raw;
  try {
    raw = currentDeps.getOverrides();
  } catch (err) {
    handleLoadFailure(err, session);
    return;
  }
  if (isThenable(raw)) {
    Promise.resolve(raw).then(
      (value) => applyLoadedOverrides(value, session),
      (err) => handleLoadFailure(err, session)
    );
    return;
  }
  applyLoadedOverrides(raw, session);
}

/**
 * Open the Keyboard Shortcuts dialog.
 *
 * @param {object} [deps]
 * @param {() => (object|Promise<object>)} [deps.getOverrides] persisted overrides map
 * @param {(overrides: object) => (void|Promise<void>)} [deps.saveOverrides] persistence writer
 * @param {(message: string, type?: string) => void} [deps.notify] optional toast hook
 * @param {(overrides: object) => void} [deps.onSaved] optional callback after a successful save
 * @returns {Promise<boolean>} true when saved, false on cancel/close
 */
function showShortcutsDialog(deps = {}) {
  return new Promise((resolve) => {
    if (state.open) closeShortcutsDialog();

    currentDeps = normalizeDeps(deps);
    ensureDialog();

    state.session += 1;
    const session = state.session;
    state.open = true;
    state.settled = false;
    state.resolve = resolve;
    state.loading = true;
    state.loaded = false;
    state.saving = false;
    state.recordingId = null;
    state.search = '';
    state.draft = {};
    state.rowValues = {};
    state.invalidIds = new Set();

    detachDocumentKeydown();
    els.search.value = '';
    els.list.textContent = '';
    showStatus('Loading shortcuts…', 'info');
    setControlsDisabled(true);
    renderList();

    modalManager.open();
    attachDocumentKeydown();
    if (els.search && typeof els.search.focus === 'function') els.search.focus();

    loadOverrides(session);
  });
}

/**
 * Close the Keyboard Shortcuts dialog, resolving any pending open promise
 * with false.
 */
function closeShortcutsDialog() {
  if (!state.open) return;
  if (modalManager && modalManager.isOpen()) {
    modalManager.close();
    return;
  }
  handleModalClose();
}

/**
 * @returns {boolean} whether the Keyboard Shortcuts dialog is currently open
 */
function isShortcutsDialogOpen() {
  return Boolean(state.open && modalManager && modalManager.isOpen());
}

module.exports = {
  showShortcutsDialog,
  closeShortcutsDialog,
  isShortcutsDialogOpen,
};

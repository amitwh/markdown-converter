/**
 * Preferences dialog (v5) — central CAMS2 modal for app-wide settings.
 *
 * Consolidates appearance, editor, privacy/export and shortcut links that
 * were previously scattered across menus. The host supplies read/write
 * adapters; this module only renders and validates form values.
 *
 * @module preferences-dialog
 */

const APP_THEMES = [
  { value: 'system', label: 'Follow System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const MONOSPACE_FONTS = [
  { value: 'jetbrains-mono', label: 'JetBrains Mono' },
  { value: 'fira-code', label: 'Fira Code' },
];

const UI_LOCALES = [
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'हिन्दी (Hindi)' },
];

const DEFAULT_PREFERENCES = Object.freeze({
  appTheme: 'system',
  editorTheme: 'atomonelight',
  monospaceFont: 'jetbrains-mono',
  monospaceLigatures: false,
  spellCheckEnabled: true,
  vimMode: false,
  syncPreviewScroll: true,
  writingGoal: 0,
  stripMetadataOnExport: true,
  locale: 'en',
});

let modalEl = null;
let modalManager = null;
let els = null;
let currentDeps = null;
let loadedPreferences = null;
let busy = false;

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  return {
    getPreferences: typeof safe.getPreferences === 'function' ? safe.getPreferences : () => ({}),
    applyPreferences: typeof safe.applyPreferences === 'function' ? safe.applyPreferences : () => {},
    openShortcuts: typeof safe.openShortcuts === 'function' ? safe.openShortcuts : null,
    openAISettings: typeof safe.openAISettings === 'function' ? safe.openAISettings : null,
    notify: typeof safe.notify === 'function' ? safe.notify : null,
  };
}

function sanitizeError(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 300) : fallback;
}

function normalizePreferences(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const appTheme = ['light', 'dark', 'system'].includes(data.appTheme) ? data.appTheme : 'system';
  const monospaceFont = ['jetbrains-mono', 'fira-code'].includes(data.monospaceFont)
    ? data.monospaceFont
    : 'jetbrains-mono';
  const goal = Number(data.writingGoal);
  const locale = ['en', 'hi'].includes(data.locale) ? data.locale : 'en';
  return {
    locale,
    appTheme,
    editorTheme:
      typeof data.editorTheme === 'string' && data.editorTheme
        ? data.editorTheme
        : DEFAULT_PREFERENCES.editorTheme,
    themes: Array.isArray(data.themes) ? data.themes : [],
    monospaceFont,
    monospaceLigatures: data.monospaceLigatures === true,
    spellCheckEnabled: data.spellCheckEnabled !== false,
    vimMode: data.vimMode === true,
    syncPreviewScroll: data.syncPreviewScroll !== false,
    writingGoal: Number.isFinite(goal) && goal > 0 ? Math.floor(goal) : 0,
    stripMetadataOnExport: data.stripMetadataOnExport !== false,
  };
}

function setStatus(message, type = '') {
  if (!els || !els.status) return;
  els.status.textContent = message || '';
  els.status.classList.toggle('preferences-status--error', type === 'error');
  els.status.classList.toggle('preferences-status--success', type === 'success');
}

function readFormValues() {
  const rawGoal = String(els.writingGoal.value ?? '').trim();
  const goalNumber = rawGoal === '' ? 0 : Number(rawGoal);
  return {
    appTheme: els.appTheme.value,
    editorTheme: els.editorTheme.value,
    monospaceFont: els.monospaceFont.value,
    monospaceLigatures: els.ligatures.checked,
    spellCheckEnabled: els.spellCheck.checked,
    vimMode: els.vimMode.checked,
    syncPreviewScroll: els.syncScroll.checked,
    writingGoal: goalNumber,
    stripMetadataOnExport: els.stripMetadata.checked,
    locale: els.locale.value,
  };
}

function computeDiff(original, next) {
  const diff = {};
  for (const key of Object.keys(DEFAULT_PREFERENCES)) {
    if (original[key] !== next[key]) diff[key] = next[key];
  }
  return diff;
}

function setControlsDisabled(disabled) {
  if (!els) return;
  for (const control of els.controls) control.disabled = disabled;
  els.save.disabled = disabled;
  els.reset.disabled = disabled;
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'preferences-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'preferences-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large preferences-dialog-content">
      <div class="modal-header">
        <h2 id="preferences-title">Preferences</h2>
        <button type="button" class="modal-close" id="preferences-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="preferences-status" id="preferences-status" role="status" aria-live="polite"></div>

        <div class="export-section preferences-section">
          <h3 class="preferences-section-title">Appearance</h3>
          <div class="form-row preferences-row">
            <label for="pref-app-theme">App appearance</label>
            <select id="pref-app-theme" data-value="1"></select>
          </div>
          <div class="form-row preferences-row">
            <label for="pref-editor-theme">Editor theme</label>
            <select id="pref-editor-theme" data-value="1"></select>
          </div>
          <div class="form-row preferences-row">
            <label for="pref-monospace-font">Monospace font</label>
            <select id="pref-monospace-font" data-value="1"></select>
          </div>
          <div class="form-row preferences-row">
            <label for="pref-locale">Interface language</label>
            <select id="pref-locale" data-value="1"></select>
          </div>
          <label class="preferences-checkbox"><input type="checkbox" id="pref-ligatures" /> Enable font ligatures</label>
        </div>

        <div class="export-section preferences-section">
          <h3 class="preferences-section-title">Editor</h3>
          <label class="preferences-checkbox"><input type="checkbox" id="pref-vim" /> Vim keybindings</label>
          <label class="preferences-checkbox"><input type="checkbox" id="pref-sync-scroll" /> Synchronise editor and preview scrolling</label>
          <label class="preferences-checkbox"><input type="checkbox" id="pref-spellcheck" /> Spell check</label>
          <div class="form-row preferences-row">
            <label for="pref-writing-goal">Writing goal (words, 0 = off)</label>
            <input type="number" id="pref-writing-goal" min="0" max="10000000" step="1" data-value="1" />
          </div>
        </div>

        <div class="export-section preferences-section">
          <h3 class="preferences-section-title">Privacy &amp; Export</h3>
          <label class="preferences-checkbox"><input type="checkbox" id="pref-strip-metadata" /> Clean AI metadata on export (default)</label>
        </div>

        <div class="export-section preferences-section">
          <h3 class="preferences-section-title">Tools</h3>
          <div class="preferences-tool-buttons">
            <button type="button" class="btn btn-secondary" id="pref-open-shortcuts">Keyboard Shortcuts…</button>
            <button type="button" class="btn btn-secondary" id="pref-open-ai">AI Assistant Settings…</button>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="pref-reset">Reset to defaults</button>
        <span class="preferences-spacer"></span>
        <button type="button" class="btn btn-secondary" id="pref-cancel" data-close>Cancel</button>
        <button type="button" class="btn btn-primary" id="pref-save">Save</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  for (const theme of APP_THEMES) {
    const option = document.createElement('option');
    option.value = theme.value;
    option.textContent = theme.label;
    modalEl.querySelector('#pref-app-theme').appendChild(option);
  }
  for (const font of MONOSPACE_FONTS) {
    const option = document.createElement('option');
    option.value = font.value;
    option.textContent = font.label;
    modalEl.querySelector('#pref-monospace-font').appendChild(option);
  }
  for (const locale of UI_LOCALES) {
    const option = document.createElement('option');
    option.value = locale.value;
    option.textContent = locale.label;
    modalEl.querySelector('#pref-locale').appendChild(option);
  }

  els = {
    status: modalEl.querySelector('#preferences-status'),
    appTheme: modalEl.querySelector('#pref-app-theme'),
    editorTheme: modalEl.querySelector('#pref-editor-theme'),
    monospaceFont: modalEl.querySelector('#pref-monospace-font'),
    locale: modalEl.querySelector('#pref-locale'),
    ligatures: modalEl.querySelector('#pref-ligatures'),
    spellCheck: modalEl.querySelector('#pref-spellcheck'),
    vimMode: modalEl.querySelector('#pref-vim'),
    syncScroll: modalEl.querySelector('#pref-sync-scroll'),
    writingGoal: modalEl.querySelector('#pref-writing-goal'),
    stripMetadata: modalEl.querySelector('#pref-strip-metadata'),
    openShortcuts: modalEl.querySelector('#pref-open-shortcuts'),
    openAI: modalEl.querySelector('#pref-open-ai'),
    reset: modalEl.querySelector('#pref-reset'),
    save: modalEl.querySelector('#pref-save'),
    cancel: modalEl.querySelector('#pref-cancel'),
  };
  els.controls = [
    els.appTheme,
    els.editorTheme,
    els.monospaceFont,
    els.locale,
    els.ligatures,
    els.spellCheck,
    els.vimMode,
    els.syncScroll,
    els.writingGoal,
    els.stripMetadata,
  ];

  els.save.addEventListener('click', handleSave);
  els.reset.addEventListener('click', handleReset);
  els.openShortcuts.addEventListener('click', () => {
    if (currentDeps && typeof currentDeps.openShortcuts === 'function') {
      modalManager.close();
      currentDeps.openShortcuts();
    } else {
      setStatus('Keyboard shortcut settings are not available.', 'error');
    }
  });
  els.openAI.addEventListener('click', () => {
    if (currentDeps && typeof currentDeps.openAISettings === 'function') {
      modalManager.close();
      currentDeps.openAISettings();
    } else {
      setStatus('AI Assistant settings are not available.', 'error');
    }
  });

  modalEl.addEventListener('modal:close', () => {
    busy = false;
    loadedPreferences = null;
    if (els) setStatus('');
  });
  modalManager = new (getModalManager())(modalEl, { focusFirst: false });
}

function populateThemes(themes) {
  if (!els) return;
  const select = els.editorTheme;
  select.textContent = '';
  if (!themes.length) {
    const current = loadedPreferences ? loadedPreferences.editorTheme : 'atomonelight';
    const option = document.createElement('option');
    option.value = current;
    option.textContent = current;
    select.appendChild(option);
    return;
  }
  for (const theme of themes) {
    if (!theme || typeof theme.id !== 'string') continue;
    const option = document.createElement('option');
    option.value = theme.id;
    option.textContent = theme.label || theme.id;
    select.appendChild(option);
  }
}

async function loadAndPopulate() {
  const raw = await Promise.resolve(currentDeps.getPreferences());
  if (!modalEl || !modalEl.classList.contains('open')) return;
  loadedPreferences = normalizePreferences(raw);
  populateThemes(loadedPreferences.themes);
  const values = loadedPreferences;
  els.appTheme.value = values.appTheme;
  els.editorTheme.value = values.editorTheme;
  els.monospaceFont.value = values.monospaceFont;
  els.locale.value = values.locale;
  els.ligatures.checked = values.monospaceLigatures;
  els.spellCheck.checked = values.spellCheckEnabled;
  els.vimMode.checked = values.vimMode;
  els.syncScroll.checked = values.syncPreviewScroll;
  els.writingGoal.value = String(values.writingGoal);
  els.stripMetadata.checked = values.stripMetadataOnExport;
  setStatus('');
}

async function handleSave() {
  if (busy || !loadedPreferences) return;
  const next = readFormValues();
  if (
    !Number.isInteger(next.writingGoal) ||
    next.writingGoal < 0 ||
    next.writingGoal > 10000000
  ) {
    setStatus('Writing goal must be a whole number between 0 and 10,000,000.', 'error');
    return;
  }
  const diff = computeDiff(loadedPreferences, next);
  if (Object.keys(diff).length === 0) {
    setStatus('No changes to save.');
    return;
  }
  busy = true;
  setControlsDisabled(true);
  setStatus('Saving…');
  try {
    await Promise.resolve(currentDeps.applyPreferences(diff));
    loadedPreferences = { ...loadedPreferences, ...diff };
    setStatus('Preferences saved.', 'success');
    if (currentDeps && typeof currentDeps.notify === 'function') {
      try {
        currentDeps.notify('Preferences saved.', 'success');
      } catch {
        // notification is best effort
      }
    }
    busy = false;
    modalManager.close();
  } catch (error) {
    busy = false;
    setControlsDisabled(false);
    setStatus(sanitizeError(error && error.message, 'Could not save preferences.'), 'error');
  }
}

function handleReset() {
  if (busy) return;
  els.appTheme.value = DEFAULT_PREFERENCES.appTheme;
  els.monospaceFont.value = DEFAULT_PREFERENCES.monospaceFont;
  els.locale.value = DEFAULT_PREFERENCES.locale;
  els.ligatures.checked = DEFAULT_PREFERENCES.monospaceLigatures;
  els.spellCheck.checked = DEFAULT_PREFERENCES.spellCheckEnabled;
  els.vimMode.checked = DEFAULT_PREFERENCES.vimMode;
  els.syncScroll.checked = DEFAULT_PREFERENCES.syncPreviewScroll;
  els.writingGoal.value = String(DEFAULT_PREFERENCES.writingGoal);
  els.stripMetadata.checked = DEFAULT_PREFERENCES.stripMetadataOnExport;
  if (loadedPreferences) els.editorTheme.value = loadedPreferences.editorTheme;
  setStatus('Defaults restored for this form — press Save to apply.');
}

/**
 * Open the Preferences modal.
 * @param {object} deps { getPreferences, applyPreferences, openShortcuts?, openAISettings?, notify? }
 */
function showPreferencesDialog(deps = {}) {
  currentDeps = normalizeDeps(deps);
  if (!modalEl || !modalEl.isConnected) {
    modalEl = null;
    els = null;
    modalManager = null;
    buildDialogDom();
  }
  loadedPreferences = null;
  busy = false;
  setStatus('');
  populateThemes([]);
  els.controls.forEach((control) => {
    control.disabled = true;
  });
  els.save.disabled = true;
  els.reset.disabled = true;
  els.openShortcuts.classList.toggle('hidden', typeof currentDeps.openShortcuts !== 'function');
  els.openAI.classList.toggle('hidden', typeof currentDeps.openAISettings !== 'function');
  modalManager.open();
  setStatus('Loading preferences…');
  loadAndPopulate()
    .then(() => {
      if (loadedPreferences) {
        els.controls.forEach((control) => {
          control.disabled = false;
        });
        els.save.disabled = false;
        els.reset.disabled = false;
      }
    })
    .catch((error) => {
      setStatus(sanitizeError(error && error.message, 'Could not load preferences.'), 'error');
    });
}

function closePreferencesDialog() {
  if (modalManager) modalManager.close();
  if (modalEl && !modalEl.isConnected) {
    modalEl = null;
    els = null;
    modalManager = null;
  }
}

function isPreferencesDialogOpen() {
  return Boolean(modalEl && modalEl.isConnected && modalEl.classList.contains('open'));
}

module.exports = {
  showPreferencesDialog,
  closePreferencesDialog,
  isPreferencesDialogOpen,
  DEFAULT_PREFERENCES,
};

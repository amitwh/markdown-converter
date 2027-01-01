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
  localOnlyMode: false,
  ragEmbeddingBackend: 'local-hash',
  ragExcludePatterns: '',
  allowRemotePlantUml: false,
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
    applyPreferences:
      typeof safe.applyPreferences === 'function' ? safe.applyPreferences : () => {},
    openShortcuts: typeof safe.openShortcuts === 'function' ? safe.openShortcuts : null,
    openAISettings: typeof safe.openAISettings === 'function' ? safe.openAISettings : null,
    openLocalModels: typeof safe.openLocalModels === 'function' ? safe.openLocalModels : null,
    openPromptLibrary: typeof safe.openPromptLibrary === 'function' ? safe.openPromptLibrary : null,
    openTemplateManager:
      typeof safe.openTemplateManager === 'function' ? safe.openTemplateManager : null,
    openPluginManager: typeof safe.openPluginManager === 'function' ? safe.openPluginManager : null,
    openDiagnostics: typeof safe.openDiagnostics === 'function' ? safe.openDiagnostics : null,
    getBackupStatus: typeof safe.getBackupStatus === 'function' ? safe.getBackupStatus : null,
    exportBackup: typeof safe.exportBackup === 'function' ? safe.exportBackup : null,
    restoreBackup: typeof safe.restoreBackup === 'function' ? safe.restoreBackup : null,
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
    localOnlyMode: data.localOnlyMode === true,
    ragEmbeddingBackend: data.ragEmbeddingBackend === 'local-gguf' ? 'local-gguf' : 'local-hash',
    ragExcludePatterns:
      typeof data.ragExcludePatterns === 'string' ? data.ragExcludePatterns.slice(0, 20000) : '',
    allowRemotePlantUml: data.allowRemotePlantUml === true,
    keyStorage: data.keyStorage && typeof data.keyStorage === 'object' ? data.keyStorage : null,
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
    localOnlyMode: els.localOnly.checked,
    ragEmbeddingBackend: els.ragBackend.value,
    ragExcludePatterns: els.ragExclude.value,
    allowRemotePlantUml: els.remotePlantUml.checked,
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

function activatePane(name) {
  if (!els || !Array.isArray(els.navItems) || !Array.isArray(els.panes)) return;
  const target = els.panes.some((pane) => pane.dataset.prefPane === name) ? name : 'appearance';
  for (const item of els.navItems) {
    const active = item.dataset.prefPane === target;
    item.classList.toggle('is-active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  for (const pane of els.panes) {
    pane.classList.toggle('hidden', pane.dataset.prefPane !== target);
  }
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
      <div class="modal-body preferences-body">
        <div class="preferences-status" id="preferences-status" role="status" aria-live="polite"></div>
        <div class="preferences-layout">
          <nav class="preferences-nav" aria-label="Preferences sections">
            <div class="preferences-nav-group">
              <p class="preferences-nav-heading">Settings</p>
              <button type="button" class="preferences-nav-item is-active" data-pref-pane="appearance" aria-controls="pref-pane-appearance">Appearance</button>
              <button type="button" class="preferences-nav-item" data-pref-pane="editor" aria-controls="pref-pane-editor">Editor</button>
              <button type="button" class="preferences-nav-item" data-pref-pane="privacy" aria-controls="pref-pane-privacy">Privacy &amp; Export</button>
              <button type="button" class="preferences-nav-item" data-pref-pane="rag" aria-controls="pref-pane-rag">Local RAG index</button>
              <button type="button" class="preferences-nav-item" data-pref-pane="backup" aria-controls="pref-pane-backup">Backup &amp; portable data</button>
            </div>
            <div class="preferences-nav-group">
              <p class="preferences-nav-heading">Tools &amp; diagnostics</p>
              <button type="button" class="preferences-nav-item preferences-nav-action" id="pref-open-ai">AI Assistant Settings…</button>
              <button type="button" class="preferences-nav-item preferences-nav-action" id="pref-open-local-models">Local GGUF Models…</button>
              <button type="button" class="preferences-nav-item preferences-nav-action" id="pref-open-prompt-library">AI Prompt Library…</button>
              <button type="button" class="preferences-nav-item preferences-nav-action" id="pref-open-template-manager">Template Manager…</button>
              <button type="button" class="preferences-nav-item preferences-nav-action" id="pref-open-plugin-manager">Plugin Manager…</button>
              <button type="button" class="preferences-nav-item preferences-nav-action" id="pref-open-diagnostics">Diagnostics &amp; Error Reports…</button>
              <button type="button" class="preferences-nav-item preferences-nav-action" id="pref-open-shortcuts">Keyboard Shortcuts…</button>
            </div>
          </nav>
          <div class="preferences-panes">
            <section class="preferences-pane" id="pref-pane-appearance" data-pref-pane="appearance" aria-label="Appearance">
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
            </section>

            <section class="preferences-pane hidden" id="pref-pane-editor" data-pref-pane="editor" aria-label="Editor">
              <h3 class="preferences-section-title">Editor</h3>
              <label class="preferences-checkbox"><input type="checkbox" id="pref-vim" /> Vim keybindings</label>
              <label class="preferences-checkbox"><input type="checkbox" id="pref-sync-scroll" /> Synchronise editor and preview scrolling</label>
              <label class="preferences-checkbox"><input type="checkbox" id="pref-spellcheck" /> Spell check</label>
              <div class="form-row preferences-row">
                <label for="pref-writing-goal">Writing goal (words, 0 = off)</label>
                <input type="number" id="pref-writing-goal" min="0" max="10000000" step="1" data-value="1" />
              </div>
            </section>

            <section class="preferences-pane hidden" id="pref-pane-privacy" data-pref-pane="privacy" aria-label="Privacy and export">
              <h3 class="preferences-section-title">Privacy &amp; Export</h3>
              <label class="preferences-checkbox"><input type="checkbox" id="pref-strip-metadata" /> Clean AI metadata on export (default)</label>
              <label class="preferences-checkbox"><input type="checkbox" id="pref-local-only" /> Local-only mode — block remote AI providers and remote PlantUML rendering</label>
              <label class="preferences-checkbox"><input type="checkbox" id="pref-remote-plantuml" /> Allow remote PlantUML rendering (opt-in; otherwise local CLI only)</label>
              <p class="preferences-note" id="pref-key-storage" role="status"></p>
            </section>

            <section class="preferences-pane hidden" id="pref-pane-rag" data-pref-pane="rag" aria-label="Local RAG index">
              <h3 class="preferences-section-title">Local RAG index</h3>
              <div class="form-row preferences-row">
                <label for="pref-rag-backend">Embedding backend</label>
                <select id="pref-rag-backend" data-value="1">
                  <option value="local-hash">Local hashed embeddings (fast, no model)</option>
                  <option value="local-gguf">Local GGUF model embeddings (neural, slower)</option>
                </select>
              </div>
              <label for="pref-rag-exclude" class="preferences-label">Excluded from AI index (one glob per line, e.g. private/**, *.draft.md)</label>
              <textarea id="pref-rag-exclude" class="preferences-textarea" rows="3" spellcheck="false" placeholder="private/**
*.draft.md"></textarea>
            </section>

            <section class="preferences-pane hidden" id="pref-pane-backup" data-pref-pane="backup" aria-label="Backup and portable data">
              <h3 class="preferences-section-title">Backup &amp; portable data</h3>
              <p class="preferences-note" id="pref-backup-status" role="status"></p>
              <p class="preferences-note">Exports settings (including the AI prompt library, export presets and shortcuts), snippets, custom templates, quick/daily notes and logos as a ZIP archive. Encrypted API keys restore only for the same OS user and machine. Restoring replaces the backed-up folders; a pre-restore rollback backup is saved in your data directory, and PageWeaver must be restarted afterwards.</p>
              <div class="preferences-tool-buttons">
                <button type="button" class="btn btn-secondary" id="pref-backup-export">Export Backup…</button>
                <button type="button" class="btn btn-secondary" id="pref-backup-restore">Restore Backup…</button>
              </div>
            </section>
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
    localOnly: modalEl.querySelector('#pref-local-only'),
    keyStorage: modalEl.querySelector('#pref-key-storage'),
    remotePlantUml: modalEl.querySelector('#pref-remote-plantuml'),
    ragBackend: modalEl.querySelector('#pref-rag-backend'),
    ragExclude: modalEl.querySelector('#pref-rag-exclude'),
    openShortcuts: modalEl.querySelector('#pref-open-shortcuts'),
    openAI: modalEl.querySelector('#pref-open-ai'),
    openLocalModels: modalEl.querySelector('#pref-open-local-models'),
    openPromptLibrary: modalEl.querySelector('#pref-open-prompt-library'),
    openTemplateManager: modalEl.querySelector('#pref-open-template-manager'),
    openPluginManager: modalEl.querySelector('#pref-open-plugin-manager'),
    openDiagnostics: modalEl.querySelector('#pref-open-diagnostics'),
    backupStatus: modalEl.querySelector('#pref-backup-status'),
    backupExport: modalEl.querySelector('#pref-backup-export'),
    backupRestore: modalEl.querySelector('#pref-backup-restore'),
    reset: modalEl.querySelector('#pref-reset'),
    save: modalEl.querySelector('#pref-save'),
    cancel: modalEl.querySelector('#pref-cancel'),
    navItems: Array.from(modalEl.querySelectorAll('.preferences-nav-item[data-pref-pane]')),
    panes: Array.from(modalEl.querySelectorAll('.preferences-pane[data-pref-pane]')),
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
    els.localOnly,
    els.remotePlantUml,
    els.ragBackend,
    els.ragExclude,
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
  const bindToolButton = (button, key, label) => {
    if (!button) return;
    button.addEventListener('click', () => {
      if (currentDeps && typeof currentDeps[key] === 'function') {
        modalManager.close();
        currentDeps[key]();
      } else {
        setStatus(`${label} is not available.`, 'error');
      }
    });
  };
  bindToolButton(els.openAI, 'openAISettings', 'AI Assistant settings');
  bindToolButton(els.openLocalModels, 'openLocalModels', 'Local GGUF Models');
  bindToolButton(els.openPromptLibrary, 'openPromptLibrary', 'AI Prompt Library');
  bindToolButton(els.openTemplateManager, 'openTemplateManager', 'Template Manager');
  bindToolButton(els.openPluginManager, 'openPluginManager', 'Plugin Manager');
  bindToolButton(els.openDiagnostics, 'openDiagnostics', 'Diagnostics & Error Reports');
  if (els.backupExport) els.backupExport.addEventListener('click', handleExportBackup);
  if (els.backupRestore) els.backupRestore.addEventListener('click', handleRestoreBackup);

  for (const item of els.navItems) {
    item.addEventListener('click', () => activatePane(item.dataset.prefPane));
  }
  const nav = modalEl.querySelector('.preferences-nav');
  if (nav) {
    nav.addEventListener('keydown', (event) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const buttons = Array.from(nav.querySelectorAll('.preferences-nav-item')).filter(
        (button) => !button.classList.contains('hidden') && !button.disabled
      );
      if (!buttons.length) return;
      const index = buttons.indexOf(document.activeElement);
      let nextIndex = 0;
      if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = buttons.length - 1;
      else if (event.key === 'ArrowDown') nextIndex = (index + 1) % buttons.length;
      else nextIndex = (index - 1 + buttons.length) % buttons.length;
      event.preventDefault();
      buttons[nextIndex].focus();
    });
  }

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

function renderBackupStatus(status) {
  if (!els || !els.backupStatus) return;
  if (!status || status.success !== true) {
    els.backupStatus.textContent =
      status && typeof status.error === 'string' && status.error.trim()
        ? status.error.trim()
        : 'Backup status is unavailable in this window.';
    els.backupStatus.classList.add('preferences-note--warn');
    return;
  }
  const counts = status.counts && typeof status.counts === 'object' ? status.counts : {};
  const present = [
    counts.settings ? 'settings' : '',
    counts.snippets ? 'snippets' : '',
    counts.templates ? 'templates' : '',
    counts.notes ? `${counts.notes} note file(s)` : '',
    counts.logos ? `${counts.logos} logo file(s)` : '',
  ].filter(Boolean);
  const location = status.portable
    ? `portable data directory (${status.source || 'custom'})`
    : 'default data directory';
  const parts = [
    `Data directory: ${status.dataDir || '(unknown)'} — ${location}.`,
    present.length ? `Current data: ${present.join(', ')}.` : 'No user data exists yet.',
    status.encryptedKeysPresent
      ? 'Encrypted API-key envelopes are present in settings (portable only on the same OS user and machine).'
      : '',
    status.warning || '',
  ].filter(Boolean);
  els.backupStatus.textContent = parts.join(' ');
  els.backupStatus.classList.toggle('preferences-note--warn', Boolean(status.warning));
}

async function loadBackupStatus() {
  if (!currentDeps || typeof currentDeps.getBackupStatus !== 'function') return;
  try {
    const status = await Promise.resolve(currentDeps.getBackupStatus());
    if (!modalEl || !modalEl.classList.contains('open')) return;
    renderBackupStatus(status);
  } catch (error) {
    if (!modalEl || !modalEl.classList.contains('open')) return;
    renderBackupStatus({ success: false, error: error && error.message });
  }
}

async function handleExportBackup() {
  if (!currentDeps || typeof currentDeps.exportBackup !== 'function' || !els) return;
  els.backupExport.disabled = true;
  setStatus('Exporting backup…');
  try {
    const result = await Promise.resolve(currentDeps.exportBackup({ includeKeys: true }));
    if (result && result.canceled === true) {
      setStatus('Backup export cancelled.');
      return;
    }
    if (!result || result.success !== true) {
      setStatus(sanitizeError(result && result.error, 'Could not export the backup.'), 'error');
      return;
    }
    const warningText =
      Array.isArray(result.warnings) && result.warnings.length
        ? ` Warnings: ${result.warnings.join(' ')}`
        : '';
    const message = `Backup exported to ${result.path} (${result.fileCount || 0} file(s)).${warningText}`;
    setStatus(message, 'success');
    if (currentDeps && typeof currentDeps.notify === 'function') {
      currentDeps.notify('Backup exported.', 'success');
    }
  } catch (error) {
    setStatus(sanitizeError(error && error.message, 'Could not export the backup.'), 'error');
  } finally {
    if (els) els.backupExport.disabled = false;
  }
}

async function handleRestoreBackup() {
  if (!currentDeps || typeof currentDeps.restoreBackup !== 'function' || !els) return;
  els.backupRestore.disabled = true;
  setStatus('Restoring backup…');
  try {
    const result = await Promise.resolve(currentDeps.restoreBackup({ mode: 'replace' }));
    if (result && result.canceled === true) {
      setStatus('Backup restore cancelled.');
      return;
    }
    if (!result || result.success !== true) {
      setStatus(sanitizeError(result && result.error, 'Could not restore the backup.'), 'error');
      return;
    }
    const rollback = result.rollbackBackupPath
      ? ` Rollback backup: ${result.rollbackBackupPath}.`
      : '';
    const message = `Backup restored (${result.restoredFiles || 0} file(s)). Restart PageWeaver to apply the restored settings.${rollback}`;
    setStatus(message, 'success');
    if (currentDeps && typeof currentDeps.notify === 'function') {
      currentDeps.notify(
        'Backup restored. Restart PageWeaver to apply the restored settings.',
        'success'
      );
    }
    await loadBackupStatus();
  } catch (error) {
    setStatus(sanitizeError(error && error.message, 'Could not restore the backup.'), 'error');
  } finally {
    if (els) els.backupRestore.disabled = false;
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
  els.localOnly.checked = values.localOnlyMode;
  els.remotePlantUml.checked = values.allowRemotePlantUml;
  els.ragBackend.value = values.ragEmbeddingBackend;
  els.ragExclude.value = values.ragExcludePatterns;
  if (els.keyStorage) {
    const info = values.keyStorage || {};
    els.keyStorage.textContent =
      typeof info.note === 'string' && info.note
        ? info.note
        : 'API keys are stored locally. Encryption status is unavailable.';
    els.keyStorage.classList.toggle('preferences-note--warn', info.strong !== true);
  }
  setStatus('');
}

async function handleSave() {
  if (busy || !loadedPreferences) return;
  const next = readFormValues();
  if (!Number.isInteger(next.writingGoal) || next.writingGoal < 0 || next.writingGoal > 10000000) {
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
  els.localOnly.checked = DEFAULT_PREFERENCES.localOnlyMode;
  els.remotePlantUml.checked = DEFAULT_PREFERENCES.allowRemotePlantUml;
  els.ragBackend.value = DEFAULT_PREFERENCES.ragEmbeddingBackend;
  els.ragExclude.value = DEFAULT_PREFERENCES.ragExcludePatterns;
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
  activatePane('appearance');
  populateThemes([]);
  els.controls.forEach((control) => {
    control.disabled = true;
  });
  els.save.disabled = true;
  els.reset.disabled = true;
  const toggle = (button, key) => {
    if (button) button.classList.toggle('hidden', typeof currentDeps[key] !== 'function');
  };
  toggle(els.openShortcuts, 'openShortcuts');
  toggle(els.openAI, 'openAISettings');
  toggle(els.openLocalModels, 'openLocalModels');
  toggle(els.openPromptLibrary, 'openPromptLibrary');
  toggle(els.openTemplateManager, 'openTemplateManager');
  toggle(els.openPluginManager, 'openPluginManager');
  toggle(els.openDiagnostics, 'openDiagnostics');
  toggle(els.backupExport, 'exportBackup');
  toggle(els.backupRestore, 'restoreBackup');
  if (els.backupStatus) {
    els.backupStatus.textContent =
      typeof currentDeps.getBackupStatus === 'function' ? 'Reading backup status…' : '';
    els.backupStatus.classList.remove('preferences-note--warn');
  }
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
      return loadBackupStatus();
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

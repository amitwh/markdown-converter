/**
 * Plugin Manager Dialog (v5, M7.2).
 *
 * A single reusable CAMS2 modal (`#plugin-manager-dialog`) that lists the
 * plugins discovered by the plugin registry. It shows summary counts, search,
 * per-plugin details (commands, sidebar panels, manifest settings), inline
 * settings editing (when adapters are supplied), optional enable/disable
 * toggles, and an optional reload action.
 *
 * All plugin-derived strings are written with textContent / DOM attributes;
 * only the static shell and its scoped styles use innerHTML.
 *
 * @module plugin-manager-dialog
 */

const DEFAULT_LOAD_ERROR = 'Could not load plugins.';
const DEFAULT_SETTINGS_ERROR = 'Could not load plugin settings.';
const DEFAULT_SAVE_ERROR = 'Could not save plugin settings.';
const DEFAULT_TOGGLE_ERROR = 'Could not update plugin.';
const DEFAULT_RELOAD_ERROR = 'Could not reload plugins.';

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
  plugins: [],
  search: '',
  openDetails: new Set(),
  settings: {},
  pluginStatus: {},
};

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  return {
    getPlugins: typeof safe.getPlugins === 'function' ? safe.getPlugins : () => [],
    getPluginSettings: typeof safe.getPluginSettings === 'function' ? safe.getPluginSettings : null,
    savePluginSetting: typeof safe.savePluginSetting === 'function' ? safe.savePluginSetting : null,
    setPluginEnabled: typeof safe.setPluginEnabled === 'function' ? safe.setPluginEnabled : null,
    reloadPlugins: typeof safe.reloadPlugins === 'function' ? safe.reloadPlugins : null,
    notify: typeof safe.notify === 'function' ? safe.notify : null,
  };
}

function isCurrent(session) {
  return Boolean(state.open && session === state.session);
}

function isThenable(value) {
  return Boolean(value && typeof value.then === 'function');
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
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
    if (isThenable(result)) Promise.resolve(result).catch(() => {});
  } catch {
    // Notifications are best-effort only.
  }
}

function showStatus(message, type = 'info') {
  if (!els || !els.status) return;
  els.status.textContent = message;
  els.status.classList.remove(
    'hidden',
    'plugin-manager-status--info',
    'plugin-manager-status--success',
    'plugin-manager-status--error'
  );
  els.status.classList.add(`plugin-manager-status--${type}`);
}

function clearStatus() {
  if (!els || !els.status) return;
  els.status.textContent = '';
  els.status.classList.remove(
    'plugin-manager-status--info',
    'plugin-manager-status--success',
    'plugin-manager-status--error'
  );
  els.status.classList.add('hidden');
}

function reportError(message, type = 'error') {
  showStatus(message, type);
  notify(message, type);
}

function setPluginStatus(pluginId, message, type) {
  state.pluginStatus[pluginId] = { message, type };
}

function toStr(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function firstArray(...candidates) {
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
  }
  return [];
}

function normalizeSettingType(type, defaultValue) {
  const raw = toStr(type).trim().toLowerCase();
  if (!raw) {
    if (typeof defaultValue === 'boolean') return 'boolean';
    if (typeof defaultValue === 'number') return 'number';
    return 'string';
  }
  if (['boolean', 'checkbox', 'bool', 'toggle'].includes(raw)) return 'boolean';
  if (['number', 'integer', 'float', 'int', 'numeric'].includes(raw)) return 'number';
  return 'string';
}

function normalizeCommands(list) {
  const commands = [];
  for (const entry of list) {
    if (!isPlainObject(entry)) continue;
    const id = toStr(entry.id);
    const label = toStr(entry.label) || toStr(entry.title) || toStr(entry.name) || id;
    const shortcut = toStr(entry.shortcut) || toStr(entry.keybinding);
    if (!id && !label) continue;
    commands.push({ id: id || label, label: label || id, shortcut });
  }
  return commands;
}

function normalizePanels(list) {
  const panels = [];
  for (const entry of list) {
    if (!isPlainObject(entry)) continue;
    const id = toStr(entry.id);
    const title = toStr(entry.title) || toStr(entry.label) || toStr(entry.name) || id;
    if (!id && !title) continue;
    panels.push({ id: id || title, title: title || id });
  }
  return panels;
}

function normalizeSettings(list) {
  const settings = [];
  const seen = new Set();
  for (const entry of list) {
    if (!isPlainObject(entry)) continue;
    const key = toStr(entry.key) || toStr(entry.id);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const label = toStr(entry.label) || toStr(entry.title) || toStr(entry.name) || key;
    settings.push({
      key,
      label,
      type: normalizeSettingType(entry.type, entry.default),
      default: entry.default,
    });
  }
  return settings;
}

function detectBuiltIn(raw, manifest, dir) {
  for (const source of [raw, manifest]) {
    for (const key of ['builtIn', 'builtin', 'isBuiltIn', 'isBuiltin']) {
      if (typeof source[key] === 'boolean') return source[key];
    }
    const label = toStr(source.source ?? source.origin).toLowerCase();
    if (label) {
      if (['built-in', 'builtin', 'built_in', 'core', 'bundled'].includes(label)) return true;
      if (['custom', 'user', 'external', 'third-party', 'installed', 'local'].includes(label)) {
        return false;
      }
    }
  }
  if (dir) {
    const normalized = dir.replace(/\\/g, '/').toLowerCase();
    if (normalized.includes('/built-in/') || normalized.endsWith('/built-in')) return true;
  }
  return false;
}

function normalizePlugin(raw, index) {
  if (!isPlainObject(raw)) return null;

  const manifest = isPlainObject(raw.manifest) ? raw.manifest : {};
  const id = toStr(raw.id) || toStr(manifest.id) || toStr(raw.name) || `plugin-${index + 1}`;
  const name = toStr(raw.name) || toStr(manifest.name) || id;
  const version = toStr(raw.version) || toStr(manifest.version);
  const description = toStr(raw.description) || toStr(manifest.description);

  const extensionPoints = isPlainObject(manifest.extensionPoints)
    ? manifest.extensionPoints
    : isPlainObject(raw.extensionPoints)
      ? raw.extensionPoints
      : {};

  const commands = normalizeCommands(
    firstArray(extensionPoints.commands, manifest.commands, raw.commands)
  );
  const panels = normalizePanels(
    firstArray(
      extensionPoints.sidebar,
      extensionPoints.panels,
      manifest.sidebar,
      manifest.panels,
      raw.sidebar,
      raw.panels
    )
  );
  const settings = normalizeSettings(
    firstArray(manifest.settings, extensionPoints.settings, raw.settings)
  );

  const dir = toStr(raw.dir);
  const active =
    typeof raw.active === 'boolean'
      ? raw.active
      : typeof raw.enabled === 'boolean'
        ? raw.enabled
        : true;

  return {
    id,
    name,
    version,
    description,
    commands,
    panels,
    settings,
    builtIn: detectBuiltIn(raw, manifest, dir),
    active,
    dir,
    manifest,
  };
}

function coerceSettingValue(setting, value) {
  if (setting.type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (value === 'true') return true;
    if (value === 'false') return false;
    return false;
  }
  if (setting.type === 'number') {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Number(value);
    }
    return '';
  }
  if (value === null || value === undefined) return '';
  return String(value);
}

function createSettingsEntry(plugin) {
  const values = {};
  for (const setting of plugin.settings) {
    values[setting.key] = coerceSettingValue(setting, setting.default);
  }
  return {
    loaded: false,
    loading: false,
    dirtyKeys: new Set(),
    values,
    initial: { ...values },
    error: null,
  };
}

function hasSettingsAdapter() {
  return Boolean(currentDeps && (currentDeps.getPluginSettings || currentDeps.savePluginSetting));
}

function hasSettingsIO(plugin) {
  return Boolean(plugin.settings.length > 0 && hasSettingsAdapter());
}

function applyLoadedSettings(plugin, entry, loaded) {
  const loadedObj = isPlainObject(loaded) ? loaded : {};
  const nextInitial = {};
  const nextValues = {};
  for (const setting of plugin.settings) {
    const hasValue = Object.prototype.hasOwnProperty.call(loadedObj, setting.key);
    const coerced = coerceSettingValue(
      setting,
      hasValue ? loadedObj[setting.key] : setting.default
    );
    nextInitial[setting.key] = coerced;
    nextValues[setting.key] = entry.dirtyKeys.has(setting.key)
      ? entry.values[setting.key]
      : coerced;
  }
  entry.initial = nextInitial;
  entry.values = nextValues;
  entry.loaded = true;
  entry.loading = false;
  entry.error = null;
}

function loadPluginSettings(plugin, session, deferRender = false) {
  if (!currentDeps || !currentDeps.getPluginSettings) return false;
  const entry = state.settings[plugin.id];
  if (!entry) return false;

  entry.loading = true;
  let raw;
  try {
    raw = currentDeps.getPluginSettings(plugin.id);
  } catch (err) {
    entry.loading = false;
    entry.error = errorText(err, DEFAULT_SETTINGS_ERROR);
    if (isCurrent(session)) reportError(entry.error, 'error');
    if (!deferRender) render();
    return true;
  }

  if (isThenable(raw)) {
    Promise.resolve(raw).then(
      (value) => {
        if (!isCurrent(session)) return;
        const current = state.settings[plugin.id];
        if (!current) return;
        applyLoadedSettings(plugin, current, value);
        render();
      },
      (err) => {
        if (!isCurrent(session)) return;
        const current = state.settings[plugin.id];
        if (!current) return;
        current.loading = false;
        current.error = errorText(err, DEFAULT_SETTINGS_ERROR);
        reportError(current.error, 'error');
        render();
      }
    );
    return false;
  }

  applyLoadedSettings(plugin, entry, raw);
  if (!deferRender) render();
  return true;
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'plugin-manager-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'plugin-manager-title');
  modalEl.innerHTML = `
    <style>
      #plugin-manager-dialog .plugin-manager-summary { margin: 0 0 10px; color: var(--modal-muted, #5e646b); font-size: 12.5px; }
      #plugin-manager-dialog .plugin-manager-controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }
      #plugin-manager-dialog .plugin-manager-controls input[type='search'] { flex: 1 1 200px; min-width: 0; }
      #plugin-manager-dialog .plugin-manager-card { border: 1px solid var(--modal-border, #e3e6ea); border-radius: var(--cams-radius-lg, 12px); padding: 12px 14px; margin-bottom: 10px; background: var(--modal-bg, #fff); }
      #plugin-manager-dialog .plugin-manager-card-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
      #plugin-manager-dialog .plugin-manager-card-title { margin: 0; font-size: 14px; font-weight: 700; color: var(--modal-text, #1f2429); }
      #plugin-manager-dialog .plugin-manager-card-meta { display: flex; gap: 6px; flex-wrap: wrap; }
      #plugin-manager-dialog .plugin-manager-badge { display: inline-block; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--modal-border, #e3e6ea); background: var(--modal-bg-2, #f7f8fa); color: var(--modal-muted, #5e646b); font-size: 11px; font-weight: 600; }
      #plugin-manager-dialog .plugin-manager-badge--built-in { border-color: var(--cams-brand, #e5461f); color: var(--cams-brand, #e5461f); }
      #plugin-manager-dialog .plugin-manager-card-description { margin: 6px 0; color: var(--modal-muted, #5e646b); font-size: 12.5px; }
      #plugin-manager-dialog .plugin-manager-card-counts { display: flex; flex-wrap: wrap; gap: 8px; margin: 6px 0; }
      #plugin-manager-dialog .plugin-manager-count { font-size: 11.5px; color: var(--modal-muted, #5e646b); }
      #plugin-manager-dialog .plugin-manager-card-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; }
      #plugin-manager-dialog .plugin-manager-toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--modal-muted, #5e646b); cursor: pointer; }
      #plugin-manager-dialog .plugin-manager-card-status { margin-top: 8px; padding: 6px 10px; border-radius: var(--cams-radius-md, 8px); font-size: 12px; }
      #plugin-manager-dialog .plugin-manager-card-status--info { background: var(--modal-bg-2, #f7f8fa); color: var(--modal-text, #1f2429); }
      #plugin-manager-dialog .plugin-manager-card-status--success { background: rgba(26, 122, 86, 0.12); color: var(--cams-success, #1a7a56); }
      #plugin-manager-dialog .plugin-manager-card-status--error { background: rgba(239, 68, 68, 0.12); color: var(--cams-danger, #ef4444); }
      #plugin-manager-dialog .plugin-manager-details { margin-top: 10px; }
      #plugin-manager-dialog .plugin-manager-details summary { cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--modal-text, #1f2429); }
      #plugin-manager-dialog .plugin-manager-detail-section { margin-top: 8px; }
      #plugin-manager-dialog .plugin-manager-detail-heading { margin: 0 0 4px; font-size: 12px; font-weight: 700; color: var(--modal-muted, #5e646b); }
      #plugin-manager-dialog .plugin-manager-detail-list { margin: 0; padding-left: 18px; font-size: 12px; color: var(--modal-text, #1f2429); }
      #plugin-manager-dialog .plugin-manager-detail-item { margin: 2px 0; }
      #plugin-manager-dialog .plugin-manager-detail-item span { margin-right: 6px; }
      #plugin-manager-dialog .plugin-manager-detail-muted { color: var(--modal-muted, #5e646b); }
      #plugin-manager-dialog .plugin-manager-details-empty { margin: 6px 0 0; color: var(--modal-muted, #5e646b); font-size: 12px; }
      #plugin-manager-dialog .plugin-manager-settings { margin-top: 10px; padding: 10px 12px; border-radius: var(--cams-radius-md, 8px); background: var(--modal-bg-2, #f7f8fa); }
      #plugin-manager-dialog .plugin-manager-settings-title { margin: 0 0 8px; font-size: 12.5px; font-weight: 700; color: var(--modal-text, #1f2429); }
      #plugin-manager-dialog .plugin-manager-setting { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; font-size: 12px; color: var(--modal-text, #1f2429); }
      #plugin-manager-dialog .plugin-manager-setting input[type='text'],
      #plugin-manager-dialog .plugin-manager-setting input[type='number'] { flex: 0 1 220px; min-width: 0; }
      #plugin-manager-dialog .plugin-manager-settings-loading,
      #plugin-manager-dialog .plugin-manager-settings-error { font-size: 12px; margin: 0 0 6px; }
      #plugin-manager-dialog .plugin-manager-settings-error { color: var(--cams-danger, #ef4444); }
      #plugin-manager-dialog .plugin-manager-settings-actions { display: flex; justify-content: flex-end; margin-top: 8px; }
      #plugin-manager-dialog .plugin-manager-empty { padding: 18px; text-align: center; color: var(--modal-muted, #5e646b); font-size: 13px; }
      #plugin-manager-dialog .plugin-manager-status { margin-bottom: 10px; padding: 8px 10px; border-radius: var(--cams-radius-md, 8px); font-size: 12.5px; }
      #plugin-manager-dialog .plugin-manager-status--info { background: var(--modal-bg-2, #f7f8fa); color: var(--modal-text, #1f2429); }
      #plugin-manager-dialog .plugin-manager-status--success { background: rgba(26, 122, 86, 0.12); color: var(--cams-success, #1a7a56); }
      #plugin-manager-dialog .plugin-manager-status--error { background: rgba(239, 68, 68, 0.12); color: var(--cams-danger, #ef4444); }
    </style>
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large plugin-manager-dialog-content">
      <div class="modal-header">
        <h3 id="plugin-manager-title">Plugin Manager</h3>
        <button type="button" class="modal-close" id="plugin-manager-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="plugin-manager-status hidden" id="plugin-manager-status" role="status" aria-live="polite"></div>
        <p class="plugin-manager-summary" id="plugin-manager-summary"></p>
        <div class="plugin-manager-controls">
          <input type="search" id="plugin-manager-search" placeholder="Search plugins…" aria-label="Search plugins" />
          <button type="button" id="plugin-manager-reload" class="btn btn-secondary hidden" data-action="reload">Reload plugins</button>
        </div>
        <div class="plugin-manager-list" id="plugin-manager-list"></div>
      </div>
      <div class="modal-footer">
        <button type="button" id="plugin-manager-close-footer" class="btn btn-secondary" data-close>Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    status: modalEl.querySelector('#plugin-manager-status'),
    summary: modalEl.querySelector('#plugin-manager-summary'),
    search: modalEl.querySelector('#plugin-manager-search'),
    reload: modalEl.querySelector('#plugin-manager-reload'),
    list: modalEl.querySelector('#plugin-manager-list'),
  };

  els.search.addEventListener('input', handleSearchInput);
  els.reload.addEventListener('click', handleReload);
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

function emptyMessage(text) {
  const empty = document.createElement('div');
  empty.className = 'plugin-manager-empty';
  empty.textContent = text;
  return empty;
}

function pluralize(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatDefault(value) {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function makeSpan(className, text) {
  const span = document.createElement('span');
  if (className) span.className = className;
  span.textContent = text;
  return span;
}

function buildCommandItem(command) {
  const item = document.createElement('li');
  item.className = 'plugin-manager-detail-item';
  item.dataset.commandId = command.id;
  const label = command.label || command.id;
  item.appendChild(makeSpan('plugin-manager-detail-label', label));
  if (command.id && command.id !== label) {
    item.appendChild(makeSpan('plugin-manager-detail-id', `(${command.id})`));
  }
  if (command.shortcut) {
    item.appendChild(makeSpan('plugin-manager-detail-shortcut', command.shortcut));
  }
  return item;
}

function buildPanelItem(panel) {
  const item = document.createElement('li');
  item.className = 'plugin-manager-detail-item';
  item.dataset.panelId = panel.id;
  item.appendChild(makeSpan('plugin-manager-detail-panel-title', panel.title || panel.id));
  if (panel.id && panel.id !== panel.title) {
    item.appendChild(makeSpan('plugin-manager-detail-panel-id', `(${panel.id})`));
  }
  return item;
}

function buildSettingDetailItem(setting) {
  const item = document.createElement('li');
  item.className = 'plugin-manager-detail-item';
  item.dataset.settingKey = setting.key;
  item.appendChild(makeSpan('plugin-manager-detail-setting-key', setting.key));
  if (setting.label && setting.label !== setting.key) {
    item.appendChild(makeSpan('plugin-manager-detail-setting-label', setting.label));
  }
  item.appendChild(makeSpan('plugin-manager-detail-setting-type', `type: ${setting.type}`));
  item.appendChild(
    makeSpan('plugin-manager-detail-setting-default', `default: ${formatDefault(setting.default)}`)
  );
  return item;
}

function appendDetailSection(details, heading, entries, buildItem) {
  if (!entries.length) return;
  const section = document.createElement('div');
  section.className = 'plugin-manager-detail-section';
  const title = document.createElement('h5');
  title.className = 'plugin-manager-detail-heading';
  title.textContent = heading;
  const list = document.createElement('ul');
  list.className = 'plugin-manager-detail-list';
  entries.forEach((entry) => list.appendChild(buildItem(entry)));
  section.append(title, list);
  details.appendChild(section);
}

function buildDetails(plugin) {
  const details = document.createElement('details');
  details.className = 'plugin-manager-details';
  details.setAttribute('data-action', 'details');
  details.dataset.pluginId = plugin.id;
  details.open = state.openDetails.has(plugin.id);
  details.addEventListener('toggle', () => {
    if (details.open) state.openDetails.add(plugin.id);
    else state.openDetails.delete(plugin.id);
  });

  const summary = document.createElement('summary');
  summary.textContent = 'Details';
  details.appendChild(summary);

  appendDetailSection(details, 'Commands', plugin.commands, buildCommandItem);
  appendDetailSection(details, 'Sidebar panels', plugin.panels, buildPanelItem);
  appendDetailSection(details, 'Settings', plugin.settings, buildSettingDetailItem);

  if (!plugin.commands.length && !plugin.panels.length && !plugin.settings.length) {
    const empty = document.createElement('p');
    empty.className = 'plugin-manager-details-empty';
    empty.textContent = 'No extension points declared.';
    details.appendChild(empty);
  }

  return details;
}

function readInputValue(setting, input) {
  if (setting.type === 'boolean') return Boolean(input.checked);
  if (setting.type === 'number') {
    if (input.value === '') return '';
    const parsed = Number(input.value);
    return Number.isFinite(parsed) ? parsed : '';
  }
  return input.value;
}

function handleSettingInput(plugin, setting, input) {
  const entry = state.settings[plugin.id];
  if (!entry) return;
  entry.values[setting.key] = readInputValue(setting, input);
  entry.dirtyKeys.add(setting.key);
}

function buildSettingInput(plugin, setting, entry) {
  const label = document.createElement('label');
  label.className = 'plugin-manager-setting';

  const text = document.createElement('span');
  text.className = 'plugin-manager-setting-label';
  text.textContent = setting.label || setting.key;

  const input = document.createElement('input');
  input.dataset.settingKey = setting.key;
  input.dataset.settingType = setting.type;
  input.setAttribute('aria-label', setting.label || setting.key);

  const value = entry.values[setting.key];
  if (setting.type === 'boolean') {
    input.type = 'checkbox';
    input.checked = Boolean(value);
  } else {
    input.type = setting.type === 'number' ? 'number' : 'text';
    if (setting.type === 'number') input.step = 'any';
    input.value = value === null || value === undefined ? '' : String(value);
  }

  const onChange = () => handleSettingInput(plugin, setting, input);
  input.addEventListener('input', onChange);
  input.addEventListener('change', onChange);

  label.append(text, input);
  return label;
}

function buildSettingsSection(plugin) {
  if (!hasSettingsIO(plugin)) return null;
  const entry = state.settings[plugin.id];
  if (!entry) return null;

  const section = document.createElement('div');
  section.className = 'plugin-manager-settings';
  section.dataset.pluginId = plugin.id;

  const title = document.createElement('h4');
  title.className = 'plugin-manager-settings-title';
  title.textContent = 'Settings';
  section.appendChild(title);

  if (entry.loading && !entry.loaded) {
    const loading = document.createElement('p');
    loading.className = 'plugin-manager-settings-loading';
    loading.textContent = 'Loading settings…';
    section.appendChild(loading);
  }
  if (entry.error) {
    const error = document.createElement('p');
    error.className = 'plugin-manager-settings-error';
    error.textContent = entry.error;
    section.appendChild(error);
  }

  plugin.settings.forEach((setting) => {
    section.appendChild(buildSettingInput(plugin, setting, entry));
  });

  if (currentDeps && currentDeps.savePluginSetting) {
    const actions = document.createElement('div');
    actions.className = 'plugin-manager-settings-actions';
    const saveButton = document.createElement('button');
    saveButton.type = 'button';
    saveButton.className = 'btn btn-primary';
    saveButton.setAttribute('data-action', 'save-settings');
    saveButton.textContent = 'Save';
    saveButton.addEventListener('click', () => handleSaveSettings(plugin));
    actions.appendChild(saveButton);
    section.appendChild(actions);
  }

  return section;
}

function buildCard(plugin) {
  const card = document.createElement('div');
  card.className = 'plugin-manager-card';
  card.dataset.pluginId = plugin.id;
  card.dataset.active = String(plugin.active);

  const header = document.createElement('div');
  header.className = 'plugin-manager-card-header';

  const title = document.createElement('h4');
  title.className = 'plugin-manager-card-title';
  title.textContent = plugin.name;

  const meta = document.createElement('div');
  meta.className = 'plugin-manager-card-meta';

  const version = document.createElement('span');
  version.className = 'plugin-manager-badge plugin-manager-badge--version';
  version.textContent = plugin.version ? `v${plugin.version}` : 'v—';

  const source = document.createElement('span');
  source.className = plugin.builtIn
    ? 'plugin-manager-badge plugin-manager-badge--built-in'
    : 'plugin-manager-badge plugin-manager-badge--custom';
  source.textContent = plugin.builtIn ? 'Built-in' : 'Custom';

  meta.append(version, source);
  header.append(title, meta);

  const description = document.createElement('p');
  description.className = 'plugin-manager-card-description';
  description.textContent = plugin.description;

  const counts = document.createElement('div');
  counts.className = 'plugin-manager-card-counts';
  const commandCount = makeSpan(
    'plugin-manager-count',
    pluralize(plugin.commands.length, 'command', 'commands')
  );
  commandCount.dataset.count = 'commands';
  const panelCount = makeSpan(
    'plugin-manager-count',
    pluralize(plugin.panels.length, 'panel', 'panels')
  );
  panelCount.dataset.count = 'panels';
  const settingCount = makeSpan(
    'plugin-manager-count',
    pluralize(plugin.settings.length, 'setting', 'settings')
  );
  settingCount.dataset.count = 'settings';
  counts.append(commandCount, panelCount, settingCount);

  const actions = document.createElement('div');
  actions.className = 'plugin-manager-card-actions';
  if (currentDeps && currentDeps.setPluginEnabled) {
    const toggleLabel = document.createElement('label');
    toggleLabel.className = 'plugin-manager-toggle';
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = plugin.active;
    toggle.setAttribute('data-action', 'toggle-enabled');
    toggle.setAttribute('aria-label', `Enabled ${plugin.name}`);
    toggle.addEventListener('change', () => handleToggleEnabled(plugin, toggle));
    const toggleText = document.createElement('span');
    toggleText.textContent = 'Enabled';
    toggleLabel.append(toggle, toggleText);
    actions.appendChild(toggleLabel);
  }

  card.append(header, description, counts, actions);

  const pluginStatus = state.pluginStatus[plugin.id];
  if (pluginStatus && pluginStatus.message) {
    const status = document.createElement('div');
    status.className = `plugin-manager-card-status plugin-manager-card-status--${pluginStatus.type}`;
    status.setAttribute('role', 'status');
    status.textContent = pluginStatus.message;
    card.appendChild(status);
  }

  card.appendChild(buildDetails(plugin));

  const settingsSection = buildSettingsSection(plugin);
  if (settingsSection) card.appendChild(settingsSection);

  return card;
}

function syncOpenDetailsFromDom() {
  if (!els || !els.list) return;
  const openDetails = els.list.querySelectorAll('details.plugin-manager-details');
  openDetails.forEach((details) => {
    const id = details.dataset.pluginId;
    if (!id) return;
    if (details.open) state.openDetails.add(id);
    else state.openDetails.delete(id);
  });
}

function filterPlugins(plugins, query) {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  if (!q) return plugins;
  return plugins.filter(
    (plugin) =>
      plugin.name.toLowerCase().includes(q) ||
      plugin.id.toLowerCase().includes(q) ||
      plugin.description.toLowerCase().includes(q)
  );
}

function renderSummary() {
  if (!els || !els.summary) return;
  const total = state.plugins.length;
  const builtIn = state.plugins.filter((plugin) => plugin.builtIn).length;
  const installed = `${total} ${total === 1 ? 'plugin' : 'plugins'} installed`;
  els.summary.textContent = `${installed} · ${builtIn} built-in`;
}

function render() {
  if (!els) return;
  syncOpenDetailsFromDom();
  renderSummary();

  if (els.reload) {
    els.reload.classList.toggle('hidden', !(currentDeps && currentDeps.reloadPlugins));
  }

  const query = state.search;
  const filtered = filterPlugins(state.plugins, query);

  els.list.textContent = '';
  if (state.loading) {
    els.list.appendChild(emptyMessage('Loading plugins…'));
    return;
  }
  if (state.plugins.length === 0) {
    els.list.appendChild(emptyMessage('No plugins installed.'));
    return;
  }
  if (filtered.length === 0) {
    els.list.appendChild(emptyMessage('No plugins match your search.'));
    return;
  }

  filtered.forEach((plugin) => els.list.appendChild(buildCard(plugin)));
}

function handleSearchInput() {
  if (!state.open) return;
  state.search = els.search.value;
  render();
}

function sameSettingValue(left, right) {
  return left === right;
}

function handleSaveSettings(plugin) {
  if (!state.open || !currentDeps || !currentDeps.savePluginSetting) return;
  const session = state.session;
  const entry = state.settings[plugin.id];
  if (!entry) return;

  const changes = [];
  for (const setting of plugin.settings) {
    const current = entry.values[setting.key];
    if (!sameSettingValue(current, entry.initial[setting.key])) {
      changes.push({ key: setting.key, value: current });
    }
  }

  if (changes.length === 0) {
    const message = 'No changes to save.';
    showStatus(message, 'info');
    setPluginStatus(plugin.id, message, 'info');
    render();
    return;
  }

  const finish = () => {
    if (!isCurrent(session)) return;
    const message = `Settings saved for ${plugin.name}.`;
    showStatus(message, 'success');
    setPluginStatus(plugin.id, message, 'success');
    notify(message, 'success');
    render();
  };

  const fail = (err) => {
    if (!isCurrent(session)) return;
    const message = errorText(err, DEFAULT_SAVE_ERROR);
    showStatus(message, 'error');
    setPluginStatus(plugin.id, message, 'error');
    notify(message, 'error');
    render();
  };

  let index = 0;
  const runNext = () => {
    while (index < changes.length) {
      const change = changes[index++];
      let result;
      try {
        result = currentDeps.savePluginSetting(plugin.id, change.key, change.value);
      } catch (err) {
        fail(err);
        return;
      }
      if (isThenable(result)) {
        Promise.resolve(result).then(
          () => {
            if (!isCurrent(session)) return;
            const current = state.settings[plugin.id];
            if (current) current.initial[change.key] = change.value;
            runNext();
          },
          (err) => fail(err)
        );
        return;
      }
      if (state.settings[plugin.id]) {
        state.settings[plugin.id].initial[change.key] = change.value;
      }
    }
    finish();
  };

  runNext();
}

function handleToggleEnabled(plugin, checkbox) {
  if (!state.open || !currentDeps || !currentDeps.setPluginEnabled) return;
  const session = state.session;
  const desired = Boolean(checkbox.checked);
  const previous = plugin.active;

  const finish = () => {
    if (!isCurrent(session)) return;
    plugin.active = desired;
    const message = `${desired ? 'Enabled' : 'Disabled'} ${plugin.name}.`;
    showStatus(message, 'success');
    setPluginStatus(plugin.id, message, 'success');
    notify(message, 'success');
    render();
  };

  const fail = (err) => {
    if (!isCurrent(session)) return;
    checkbox.checked = previous;
    plugin.active = previous;
    const message = errorText(err, DEFAULT_TOGGLE_ERROR);
    showStatus(message, 'error');
    setPluginStatus(plugin.id, message, 'error');
    notify(message, 'error');
    render();
  };

  let result;
  try {
    result = currentDeps.setPluginEnabled(plugin.id, desired);
  } catch (err) {
    fail(err);
    return;
  }
  if (isThenable(result)) {
    Promise.resolve(result).then(finish, fail);
    return;
  }
  finish();
}

function handleReload() {
  if (!state.open || !currentDeps || !currentDeps.reloadPlugins) return;
  const session = state.session;
  clearStatus();

  let result;
  try {
    result = currentDeps.reloadPlugins();
  } catch (err) {
    reportError(errorText(err, DEFAULT_RELOAD_ERROR), 'error');
    return;
  }

  if (isThenable(result)) {
    Promise.resolve(result).then(
      () => {
        if (!isCurrent(session)) return;
        loadPlugins(session, 'Plugins reloaded.');
      },
      (err) => {
        if (!isCurrent(session)) return;
        reportError(errorText(err, DEFAULT_RELOAD_ERROR), 'error');
      }
    );
    return;
  }

  loadPlugins(session, 'Plugins reloaded.');
}

function handleModalClose() {
  state.open = false;
  state.loading = false;
  state.session += 1;
  const resolve = state.resolve;
  state.resolve = null;
  if (!state.settled) {
    state.settled = true;
    if (resolve) resolve(false);
  }
}

function applyPlugins(raw, session, successMessage) {
  if (!isCurrent(session)) return;
  const list = Array.isArray(raw) ? raw : [];
  state.plugins = list.map((entry, index) => normalizePlugin(entry, index)).filter(Boolean);
  state.settings = {};
  state.pluginStatus = {};
  state.openDetails = new Set();

  for (const plugin of state.plugins) {
    if (!plugin.settings.length) continue;
    const entry = createSettingsEntry(plugin);
    if (currentDeps && currentDeps.getPluginSettings) entry.loading = true;
    state.settings[plugin.id] = entry;
  }

  render();

  let changed = false;
  if (currentDeps && currentDeps.getPluginSettings) {
    for (const plugin of state.plugins) {
      if (!plugin.settings.length) continue;
      if (loadPluginSettings(plugin, session, true)) changed = true;
    }
  }
  if (changed) render();

  const settingsFailed = Object.values(state.settings).some((entry) => entry.error);
  if (successMessage && isCurrent(session) && !settingsFailed) {
    showStatus(successMessage, 'success');
    notify(successMessage, 'success');
  }
}

function loadPlugins(session, successMessage) {
  let raw;
  try {
    raw = currentDeps.getPlugins();
  } catch (err) {
    if (!isCurrent(session)) return;
    state.loading = false;
    state.plugins = [];
    state.settings = {};
    state.pluginStatus = {};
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
        applyPlugins(value, session, successMessage);
      },
      (err) => {
        if (!isCurrent(session)) return;
        state.loading = false;
        state.plugins = [];
        state.settings = {};
        state.pluginStatus = {};
        render();
        reportError(errorText(err, DEFAULT_LOAD_ERROR), 'error');
      }
    );
    return;
  }

  state.loading = false;
  applyPlugins(raw, session, successMessage);
}

/**
 * Open the Plugin Manager dialog.
 *
 * @param {object} [deps]
 * @param {() => (Array<object>|Promise<Array<object>>)} [deps.getPlugins] plugin list source
 * @param {(pluginId: string) => (object|Promise<object>)} [deps.getPluginSettings] settings loader
 * @param {(pluginId: string, key: string, value: any) => (void|Promise<void>)} [deps.savePluginSetting] settings writer
 * @param {(pluginId: string, enabled: boolean) => (void|Promise<void>)} [deps.setPluginEnabled] optional toggle handler
 * @param {() => (void|Promise<void>)} [deps.reloadPlugins] optional reload handler
 * @param {(message: string, type?: string) => void} [deps.notify] optional toast/notification hook
 * @returns {Promise<boolean>} resolves false when the dialog closes
 */
function showPluginManagerDialog(deps = {}) {
  return new Promise((resolve) => {
    if (state.open) closePluginManagerDialog();

    currentDeps = normalizeDeps(deps);
    ensureDialog();

    state.session += 1;
    const session = state.session;
    state.open = true;
    state.settled = false;
    state.resolve = resolve;
    state.loading = false;
    state.plugins = [];
    state.search = '';
    state.openDetails = new Set();
    state.settings = {};
    state.pluginStatus = {};

    els.search.value = '';
    els.list.textContent = '';
    clearStatus();
    renderSummary();

    modalManager.open();
    loadPlugins(session);
  });
}

/**
 * Close the Plugin Manager dialog, resolving any pending open promise with
 * false.
 */
function closePluginManagerDialog() {
  if (!state.open) return;
  if (modalManager && modalManager.isOpen()) {
    modalManager.close();
    return;
  }
  handleModalClose();
}

/**
 * @returns {boolean} whether the Plugin Manager dialog is currently open
 */
function isPluginManagerDialogOpen() {
  return Boolean(state.open && modalManager && modalManager.isOpen());
}

module.exports = {
  showPluginManagerDialog,
  closePluginManagerDialog,
  isPluginManagerDialogOpen,
};

/**
 * Diagnostics & Error Reports Dialog (v5, M7.5).
 *
 * A CAMS2 modal (`#diagnostics-dialog`) for the opt-in, privacy-safe
 * diagnostics capture pipeline. It lets the user toggle local capture, review
 * redacted error events, copy or export a report, and clear stored events.
 *
 * All event, report and error text is rendered with textContent / DOM
 * attributes; only the static shell uses innerHTML.
 *
 * @module diagnostics-dialog
 */

const DEFAULT_LOAD_ERROR = 'Could not load diagnostics.';
const DEFAULT_TOGGLE_ERROR = 'Could not update diagnostics setting.';
const DEFAULT_REPORT_ERROR = 'Could not build diagnostics report.';
const DEFAULT_COPY_ERROR = 'Could not copy report.';
const DEFAULT_EXPORT_ERROR = 'Could not export diagnostics.';
const DEFAULT_CLEAR_ERROR = 'Could not clear diagnostics events.';
const CONSENT_COPY =
  'Diagnostics are off by default. When enabled, app errors are stored only on this device in a redacted form (emails, API keys, tokens and home paths removed). Nothing is uploaded automatically.';
const DEFAULT_MAX_EVENTS = 100;
const CLEAR_CONFIRM_MS = 3000;
const MAX_MESSAGE_DISPLAY = 300;
const MAX_CONTEXT_KEYS = 3;
const MAX_CONTEXT_VALUE = 60;
const MAX_CONTEXT_SUMMARY = 240;
const MAX_TIMESTAMP_LENGTH = 64;
const IST_OFFSET_MS = 330 * 60 * 1000;
const VALID_LEVELS = ['error', 'warn', 'info'];

let modalEl = null;
let modalManager = null;
let els = null;
let currentDeps = null;

const state = {
  open: false,
  settled: true,
  resolve: null,
  session: 0,
  changed: false,
  enabled: false,
  stats: null,
  events: [],
  loading: false,
  savingToggle: false,
  busy: false,
  mutationVersion: 0,
  clearArmed: false,
  clearTimer: null,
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
  return Promise.reject(new Error('Diagnostics are unavailable in this environment.'));
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  return {
    invoke: typeof safe.invoke === 'function' ? safe.invoke : fallbackInvoke,
    copyText: typeof safe.copyText === 'function' ? safe.copyText : null,
    notify: typeof safe.notify === 'function' ? safe.notify : null,
  };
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

function isCurrent(session) {
  return Boolean(state.open && session === state.session);
}

function sanitizeErrorMessage(err, fallback) {
  let raw = err;
  if (err && typeof err === 'object' && typeof err.message === 'string') raw = err.message;
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 300) : fallback;
}

function notify(message, type) {
  if (!currentDeps || !currentDeps.notify) return;
  try {
    const result = currentDeps.notify(message, type);
    if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {});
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

function truncateText(text, max) {
  const value = String(text);
  if (value.length <= max) return value;
  if (max <= 1) return value.slice(0, Math.max(0, max));
  return `${value.slice(0, max - 1)}…`;
}

function toCount(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

function normalizeStats(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const eventCount = toCount(raw.eventCount);
  const maxEvents = toCount(raw.maxEvents);
  const oldest =
    typeof raw.oldest === 'string' && raw.oldest.trim()
      ? raw.oldest.trim().slice(0, MAX_TIMESTAMP_LENGTH)
      : null;
  const newest =
    typeof raw.newest === 'string' && raw.newest.trim()
      ? raw.newest.trim().slice(0, MAX_TIMESTAMP_LENGTH)
      : null;
  return {
    enabled: raw.enabled === true,
    eventCount,
    maxEvents: maxEvents && maxEvents > 0 ? maxEvents : null,
    oldest,
    newest,
  };
}

function normalizeEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const level = VALID_LEVELS.includes(raw.level) ? raw.level : 'info';
  const context =
    raw.context && typeof raw.context === 'object' && !Array.isArray(raw.context)
      ? raw.context
      : null;
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : '',
    level,
    message: typeof raw.message === 'string' ? raw.message : '',
    stack: typeof raw.stack === 'string' ? raw.stack : '',
    context,
    appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : '',
    platform: typeof raw.platform === 'string' ? raw.platform : '',
  };
}

function normalizeEvents(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeEvent).filter(Boolean);
}

function effectiveEventCount() {
  if (state.stats && state.stats.eventCount !== null) return state.stats.eventCount;
  return state.events.length;
}

function effectiveMaxEvents() {
  if (state.stats && state.stats.maxEvents) return state.stats.maxEvents;
  return DEFAULT_MAX_EVENTS;
}

function formatTimestamp(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const capped = trimmed.slice(0, MAX_TIMESTAMP_LENGTH);
  return Number.isNaN(Date.parse(capped)) ? '' : capped;
}

function showStatus(message, type = 'info') {
  if (!els || !els.status) return;
  const safeType = ['info', 'success', 'error'].includes(type) ? type : 'info';
  els.status.textContent = message;
  els.status.classList.remove(
    'hidden',
    'diagnostics-status--info',
    'diagnostics-status--success',
    'diagnostics-status--error'
  );
  els.status.classList.add(`diagnostics-status--${safeType}`);
}

function clearStatus() {
  if (!els || !els.status) return;
  els.status.textContent = '';
  els.status.classList.remove(
    'diagnostics-status--info',
    'diagnostics-status--success',
    'diagnostics-status--error'
  );
  els.status.classList.add('hidden');
}

function reportError(message, type = 'error') {
  showStatus(message, type);
  notify(message, type);
}

function showReportPreview(text) {
  if (!els || !els.reportPreview) return;
  els.reportPreview.textContent = text;
  els.reportPreview.classList.remove('hidden');
}

function hideReportPreview() {
  if (!els || !els.reportPreview) return;
  els.reportPreview.textContent = '';
  els.reportPreview.classList.add('hidden');
}

function resetClearButton() {
  if (state.clearTimer !== null) {
    clearTimeout(state.clearTimer);
    state.clearTimer = null;
  }
  state.clearArmed = false;
  if (els && els.clear) els.clear.textContent = 'Clear events';
}

function armClearButton() {
  state.clearArmed = true;
  if (els && els.clear) els.clear.textContent = 'Confirm clear?';
  if (state.clearTimer !== null) clearTimeout(state.clearTimer);
  state.clearTimer = setTimeout(() => {
    state.clearTimer = null;
    if (!state.clearArmed) return;
    state.clearArmed = false;
    if (!state.open || !els) return;
    els.clear.textContent = 'Clear events';
    updateControls();
  }, CLEAR_CONFIRM_MS);
}

function updateControls() {
  if (!els) return;
  const blocked = state.loading || state.savingToggle || state.busy;
  const clearDisabled = blocked || !state.enabled || effectiveEventCount() === 0;
  if (clearDisabled && state.clearArmed) resetClearButton();
  els.enabled.disabled = state.savingToggle || state.busy;
  els.refresh.disabled = blocked;
  els.copyReport.disabled = blocked;
  els.exportJson.disabled = blocked;
  els.clear.disabled = clearDisabled;
  if (modalEl) modalEl.setAttribute('aria-busy', blocked ? 'true' : 'false');
}

function renderSummary() {
  if (!els || !els.summary) return;
  let text = state.enabled
    ? `${effectiveEventCount()} / ${effectiveMaxEvents()} events stored`
    : 'Diagnostics disabled';
  if (state.stats) {
    const oldest = formatTimestamp(state.stats.oldest);
    const newest = formatTimestamp(state.stats.newest);
    if (oldest) text += ` · Oldest: ${oldest}`;
    if (newest) text += ` · Newest: ${newest}`;
  }
  els.summary.textContent = text;
}

function formatContextValue(value) {
  try {
    if (value === null) return 'null';
    if (typeof value === 'string') return truncateText(value, MAX_CONTEXT_VALUE);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (typeof value === 'undefined') return 'undefined';
    const json = JSON.stringify(value);
    return truncateText(typeof json === 'string' ? json : '[Unserializable]', MAX_CONTEXT_VALUE);
  } catch {
    return '[Unserializable]';
  }
}

function summarizeContext(context) {
  if (!context || typeof context !== 'object') return '';
  let keys;
  try {
    keys = Object.keys(context);
  } catch {
    return '';
  }
  if (keys.length === 0) return '';
  const shown = keys.slice(0, MAX_CONTEXT_KEYS);
  const parts = shown.map((key) => `${key}: ${formatContextValue(context[key])}`);
  const extra = keys.length > MAX_CONTEXT_KEYS ? ` · +${keys.length - MAX_CONTEXT_KEYS} more` : '';
  return truncateText(`${parts.join(' · ')}${extra}`, MAX_CONTEXT_SUMMARY);
}

function buildEventRow(event) {
  const row = document.createElement('article');
  row.className = `diagnostics-event diagnostics-event--${event.level}`;
  row.setAttribute('data-role', 'event');
  row.dataset.level = event.level;
  if (event.id) row.dataset.eventId = event.id;

  const head = document.createElement('div');
  head.className = 'diagnostics-event-head';

  const time = document.createElement('span');
  time.className = 'diagnostics-event-time';
  time.textContent =
    typeof event.timestamp === 'string' && event.timestamp.trim()
      ? event.timestamp.trim().slice(0, MAX_TIMESTAMP_LENGTH)
      : 'Unknown time';

  const level = document.createElement('span');
  level.className = `diagnostics-event-level diagnostics-event-level--${event.level}`;
  level.textContent = event.level;

  head.append(time, level);
  row.appendChild(head);

  const message = document.createElement('p');
  message.className = 'diagnostics-event-message';
  message.textContent = truncateText(event.message || '(no message)', MAX_MESSAGE_DISPLAY);
  if (event.message) message.title = event.message;
  row.appendChild(message);

  const contextSummary = summarizeContext(event.context);
  if (contextSummary) {
    const context = document.createElement('p');
    context.className = 'diagnostics-event-context';
    context.textContent = contextSummary;
    row.appendChild(context);
  }

  if (event.stack) {
    const details = document.createElement('details');
    details.className = 'diagnostics-event-stack';
    const summary = document.createElement('summary');
    summary.textContent = 'Stack';
    const pre = document.createElement('pre');
    pre.className = 'diagnostics-event-stack-text';
    pre.textContent = event.stack;
    details.append(summary, pre);
    row.appendChild(details);
  }

  return row;
}

function renderEvents() {
  if (!els || !els.events) return;
  els.events.textContent = '';
  if (state.events.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'diagnostics-empty';
    empty.setAttribute('data-role', 'empty');
    empty.textContent = state.enabled
      ? 'No events recorded yet.'
      : 'Enable diagnostics to start capturing errors.';
    els.events.appendChild(empty);
    return;
  }
  state.events.forEach((event) => els.events.appendChild(buildEventRow(event)));
}

function render() {
  if (!els) return;
  renderSummary();
  renderEvents();
  updateControls();
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'diagnostics-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'diagnostics-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large diagnostics-dialog-content">
      <div class="modal-header">
        <h3 id="diagnostics-title">Diagnostics &amp; Error Reports</h3>
        <button type="button" class="modal-close" id="diagnostics-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="diagnostics-status hidden" id="diagnostics-status" data-role="status" role="status" aria-live="polite"></div>
        <section class="diagnostics-section diagnostics-consent" aria-labelledby="diagnostics-consent-title">
          <h4 class="diagnostics-section-title" id="diagnostics-consent-title">Local error capture</h4>
          <p class="diagnostics-consent-copy" id="diagnostics-consent-copy"></p>
          <label class="diagnostics-toggle" for="diagnostics-enabled">
            <input type="checkbox" id="diagnostics-enabled" data-role="enabled" aria-describedby="diagnostics-consent-copy" />
            <span>Enable local diagnostics capture</span>
          </label>
        </section>
        <p class="diagnostics-summary" id="diagnostics-summary" data-role="summary"></p>
        <div class="diagnostics-events" id="diagnostics-events" data-role="events"></div>
        <pre class="diagnostics-report-preview hidden" id="diagnostics-report-preview" data-role="report-preview" aria-label="Report preview"></pre>
        <div class="diagnostics-actions">
          <button type="button" class="btn btn-secondary" id="diagnostics-refresh" data-role="refresh">Refresh</button>
          <button type="button" class="btn btn-secondary" id="diagnostics-copy-report" data-role="copy-report">Copy report</button>
          <button type="button" class="btn btn-secondary" id="diagnostics-export-json" data-role="export-json">Export JSON…</button>
          <button type="button" class="btn btn-danger" id="diagnostics-clear" data-role="clear">Clear events</button>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="diagnostics-close-footer" data-role="close" data-close>Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    status: modalEl.querySelector('#diagnostics-status'),
    consentCopy: modalEl.querySelector('#diagnostics-consent-copy'),
    enabled: modalEl.querySelector('#diagnostics-enabled'),
    summary: modalEl.querySelector('#diagnostics-summary'),
    events: modalEl.querySelector('#diagnostics-events'),
    reportPreview: modalEl.querySelector('#diagnostics-report-preview'),
    refresh: modalEl.querySelector('#diagnostics-refresh'),
    copyReport: modalEl.querySelector('#diagnostics-copy-report'),
    exportJson: modalEl.querySelector('#diagnostics-export-json'),
    clear: modalEl.querySelector('#diagnostics-clear'),
  };

  els.consentCopy.textContent = CONSENT_COPY;
  els.enabled.addEventListener('change', handleToggleEnabled);
  els.refresh.addEventListener('click', handleRefresh);
  els.copyReport.addEventListener('click', handleCopyReport);
  els.exportJson.addEventListener('click', handleExportJson);
  els.clear.addEventListener('click', handleClearClick);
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

function focusEnabledCheckbox() {
  if (!els || !els.enabled || els.enabled.disabled) return;
  try {
    els.enabled.focus();
  } catch {
    // Focus is best-effort.
  }
}

function todayIstDate() {
  return new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function loadDiagnostics(session, announce) {
  if (!currentDeps) return;
  state.loading = true;
  const version = state.mutationVersion;
  updateControls();
  if (announce) showStatus('Refreshing diagnostics…', 'info');

  Promise.all([callInvoke('diagnostics:status'), callInvoke('diagnostics:list')]).then(
    ([statusResult, listResult]) => {
      if (!isCurrent(session)) return;
      state.loading = false;
      if (version !== state.mutationVersion) {
        updateControls();
        return;
      }
      const status = statusResult && typeof statusResult === 'object' ? statusResult : {};
      state.enabled = status.enabled === true;
      state.stats = normalizeStats(status.stats);
      state.events = normalizeEvents(listResult);
      if (els) els.enabled.checked = state.enabled;
      render();
      if (announce) showStatus('Diagnostics refreshed.', 'success');
    },
    (err) => {
      if (!isCurrent(session)) return;
      state.loading = false;
      updateControls();
      if (version !== state.mutationVersion) return;
      reportError(sanitizeErrorMessage(err, DEFAULT_LOAD_ERROR), 'error');
    }
  );
}

function handleRefresh() {
  if (!state.open || !currentDeps) return;
  if (state.loading || state.savingToggle || state.busy) return;
  resetClearButton();
  loadDiagnostics(state.session, true);
}

function handleToggleEnabled() {
  if (!state.open || !currentDeps || !els) return;
  if (state.savingToggle || state.busy) return;
  const session = state.session;
  const desired = Boolean(els.enabled.checked);
  const previous = state.enabled;
  state.savingToggle = true;
  state.mutationVersion += 1;
  updateControls();
  showStatus(desired ? 'Enabling diagnostics…' : 'Disabling diagnostics…', 'info');

  callInvoke('diagnostics:set-enabled', desired).then(
    (result) => {
      if (!isCurrent(session)) return;
      state.savingToggle = false;
      const payload = result && typeof result === 'object' ? result : {};
      const enabled = typeof payload.enabled === 'boolean' ? payload.enabled : desired;
      state.enabled = enabled;
      const stats = normalizeStats(payload.stats);
      if (stats) state.stats = stats;
      state.changed = true;
      els.enabled.checked = enabled;
      render();
      const message = enabled ? 'Diagnostics enabled.' : 'Diagnostics disabled.';
      showStatus(message, 'success');
      notify(message, 'success');
    },
    (err) => {
      if (!isCurrent(session)) return;
      state.savingToggle = false;
      state.enabled = previous;
      els.enabled.checked = previous;
      updateControls();
      reportError(sanitizeErrorMessage(err, DEFAULT_TOGGLE_ERROR), 'error');
    }
  );
}

function handleCopyReport() {
  if (!state.open || !currentDeps) return;
  if (state.loading || state.savingToggle || state.busy) return;
  resetClearButton();
  const session = state.session;
  state.busy = true;
  updateControls();
  showStatus('Preparing report…', 'info');

  callInvoke('diagnostics:report').then(
    (report) => {
      if (!isCurrent(session)) return;
      if (typeof report !== 'string' || !report) {
        state.busy = false;
        updateControls();
        reportError(DEFAULT_REPORT_ERROR, 'error');
        return;
      }
      if (!currentDeps.copyText) {
        state.busy = false;
        showReportPreview(report);
        updateControls();
        showStatus('Report ready — preview shown below.', 'info');
        return;
      }
      let copyResult;
      try {
        copyResult = currentDeps.copyText(report);
      } catch (err) {
        state.busy = false;
        updateControls();
        reportError(sanitizeErrorMessage(err, DEFAULT_COPY_ERROR), 'error');
        return;
      }
      Promise.resolve(copyResult).then(
        () => {
          if (!isCurrent(session)) return;
          state.busy = false;
          updateControls();
          showStatus('Report copied to clipboard.', 'success');
          notify('Report copied to clipboard.', 'success');
        },
        (err) => {
          if (!isCurrent(session)) return;
          state.busy = false;
          updateControls();
          reportError(sanitizeErrorMessage(err, DEFAULT_COPY_ERROR), 'error');
        }
      );
    },
    (err) => {
      if (!isCurrent(session)) return;
      state.busy = false;
      updateControls();
      reportError(sanitizeErrorMessage(err, DEFAULT_REPORT_ERROR), 'error');
    }
  );
}

function handleExportJson() {
  if (!state.open || !currentDeps) return;
  if (state.loading || state.savingToggle || state.busy) return;
  resetClearButton();
  const session = state.session;
  state.busy = true;
  updateControls();
  showStatus('Preparing export…', 'info');

  callInvoke('diagnostics:export').then(
    (json) => {
      if (!isCurrent(session)) return;
      if (typeof json !== 'string' || !json) {
        state.busy = false;
        updateControls();
        reportError(DEFAULT_EXPORT_ERROR, 'error');
        return;
      }
      callInvoke('save-text-file', {
        content: json,
        defaultName: `diagnostics-${todayIstDate()}.json`,
        title: 'Export Diagnostics',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      }).then(
        (result) => {
          if (!isCurrent(session)) return;
          state.busy = false;
          updateControls();
          if (result && result.canceled === true) {
            showStatus('Export canceled.', 'info');
            return;
          }
          if (
            result &&
            result.canceled === false &&
            typeof result.path === 'string' &&
            result.path
          ) {
            state.changed = true;
            showStatus(`Diagnostics exported to ${result.path}`, 'success');
            notify('Diagnostics exported.', 'success');
            return;
          }
          reportError(DEFAULT_EXPORT_ERROR, 'error');
        },
        (err) => {
          if (!isCurrent(session)) return;
          state.busy = false;
          updateControls();
          reportError(sanitizeErrorMessage(err, DEFAULT_EXPORT_ERROR), 'error');
        }
      );
    },
    (err) => {
      if (!isCurrent(session)) return;
      state.busy = false;
      updateControls();
      reportError(sanitizeErrorMessage(err, DEFAULT_EXPORT_ERROR), 'error');
    }
  );
}

function runClear() {
  if (!state.open || !currentDeps) return;
  const session = state.session;
  state.busy = true;
  state.mutationVersion += 1;
  updateControls();
  showStatus('Clearing events…', 'info');

  callInvoke('diagnostics:clear').then(
    (result) => {
      if (!isCurrent(session)) return;
      state.busy = false;
      const payload = result && typeof result === 'object' ? result : {};
      if (payload.success !== true) {
        updateControls();
        reportError(DEFAULT_CLEAR_ERROR, 'error');
        return;
      }
      state.events = [];
      const stats = normalizeStats(payload.stats);
      if (stats) {
        state.stats = stats;
      } else if (state.stats) {
        state.stats = { ...state.stats, eventCount: 0, oldest: null, newest: null };
      }
      state.changed = true;
      render();
      showStatus('Diagnostics events cleared.', 'success');
      notify('Diagnostics events cleared.', 'success');
    },
    (err) => {
      if (!isCurrent(session)) return;
      state.busy = false;
      updateControls();
      reportError(sanitizeErrorMessage(err, DEFAULT_CLEAR_ERROR), 'error');
    }
  );
}

function handleClearClick() {
  if (!state.open || !currentDeps) return;
  if (state.loading || state.savingToggle || state.busy) return;
  if (!state.enabled || effectiveEventCount() === 0) return;
  if (!state.clearArmed) {
    armClearButton();
    showStatus('Click again within 3 seconds to clear all stored events.', 'info');
    return;
  }
  resetClearButton();
  runClear();
}

function handleModalClose() {
  resetClearButton();
  state.open = false;
  state.loading = false;
  state.savingToggle = false;
  state.busy = false;
  state.session += 1;
  state.mutationVersion += 1;
  const resolve = state.resolve;
  state.resolve = null;
  if (!state.settled) {
    state.settled = true;
    if (resolve) resolve(Boolean(state.changed));
  }
}

/**
 * Open the Diagnostics & Error Reports dialog.
 *
 * @param {object} [deps]
 * @param {(channel: string, payload?: any) => (any|Promise<any>)} [deps.invoke] IPC invoker
 * @param {(text: string) => (void|Promise<void>)} [deps.copyText] optional clipboard writer
 * @param {(message: string, type?: string) => void} [deps.notify] optional toast hook
 * @returns {Promise<boolean>} true when capture was toggled, events cleared, or a report exported
 */
function showDiagnosticsDialog(deps = {}) {
  return new Promise((resolve) => {
    if (state.open) closeDiagnosticsDialog();

    currentDeps = normalizeDeps(deps);
    ensureDialog();

    state.session += 1;
    const session = state.session;
    state.open = true;
    state.settled = false;
    state.resolve = resolve;
    state.changed = false;
    state.enabled = false;
    state.stats = null;
    state.events = [];
    state.loading = false;
    state.savingToggle = false;
    state.busy = false;
    state.mutationVersion += 1;

    resetClearButton();
    clearStatus();
    hideReportPreview();
    els.enabled.checked = false;
    render();

    modalManager.open();
    focusEnabledCheckbox();
    loadDiagnostics(session, false);
  });
}

/**
 * Close the Diagnostics dialog, resolving any pending open promise with
 * whether the user changed state.
 */
function closeDiagnosticsDialog() {
  if (!state.open) return;
  if (modalManager && modalManager.isOpen()) {
    modalManager.close();
    return;
  }
  handleModalClose();
}

/**
 * @returns {boolean} whether the Diagnostics dialog is currently open
 */
function isDiagnosticsDialogOpen() {
  return Boolean(state.open && modalManager && modalManager.isOpen());
}

module.exports = {
  showDiagnosticsDialog,
  closeDiagnosticsDialog,
  isDiagnosticsDialogOpen,
};

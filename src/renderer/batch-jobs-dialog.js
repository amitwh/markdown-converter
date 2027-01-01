/**
 * Batch Jobs dialog (v5, M4.7).
 *
 * A single reusable CAMS2 modal (`#batch-jobs-dialog`) on top of the main
 * process `BatchJobManager`. It can create and start a conversion job from a
 * folder + format (+ optional saved recipe), then lists persistent jobs with
 * progress, expandable per-file results and cancel/retry/remove/clear actions.
 *
 * IPC contract (wired in src/main.js by the host):
 *   batch-jobs:list        -> Array<job> (newest first)
 *   batch-jobs:create      -> { success: true, job } | { success: false, error }
 *                             payload: { recipeId?, recipeName?, format, options,
 *                             inputFolder, outputFolder, includeSubfolders,
 *                             concurrency } (does not start the job)
 *   batch-jobs:start       -> { success: true, job } | { success: false, error }
 *                             payload: { id }
 *   batch-jobs:cancel      -> { success: true, job } | { success: false, error }
 *                             payload: { id }
 *   batch-jobs:retry       -> { success: true, job } | { success: false, error }
 *                             payload: { id }; main resets failed/cancelled
 *                             files and starts the job, so the dialog only
 *                             invokes retry.
 *   batch-jobs:remove      -> { success: boolean }   payload: { id }
 *   batch-jobs:clear       -> { success: true, removed: number }
 *   batch-jobs:pick-folder -> { canceled: true } | { canceled: false, path }
 *                             payload: { title }
 *   get-batch-recipes      -> Array<recipe> (existing channel)
 *
 * The dialog polls `batch-jobs:list` every 800 ms while open (skipping ticks
 * while a request or action is in flight) and clears the timer on close.
 * All dynamic values are written with textContent/dataset — no untrusted HTML.
 *
 * @module batch-jobs-dialog
 */

const {
  DEFAULT_FORMAT,
  DEFAULT_CONCURRENCY,
  MAX_ERROR_LENGTH,
  MAX_DISPLAY_FILES,
  formatIstTimestamp,
  jobProgress,
  formatJobSummary,
  canStartJob,
  canCancelJob,
  canRetryJob,
  canRemoveJob,
  isFinishedStatus,
  jobStatusLabel,
  fileStatusLabel,
  fileBasename,
  truncateMessage,
  normalizeJob,
  normalizeJobs,
  normalizeRecipes,
  validateNewJob,
} = require('../utils/batch-job-view');

const POLL_INTERVAL_MS = 800;
const CONFIRM_TIMEOUT_MS = 3000;
const DEFAULT_INVOKE_ERROR = 'Batch job actions are not available in this environment.';
const DEFAULT_LOAD_ERROR = 'Could not load batch jobs.';
const DEFAULT_RECIPES_ERROR = 'Could not load batch recipes.';

const BATCH_FORMATS = [
  ['html', 'HTML'],
  ['pdf', 'PDF'],
  ['pdf-enhanced', 'PDF (Enhanced)'],
  ['docx', 'DOCX'],
  ['docx-enhanced', 'DOCX (Enhanced)'],
  ['latex', 'LaTeX'],
  ['rtf', 'RTF'],
  ['odt', 'ODT'],
  ['epub', 'EPUB'],
  ['pptx', 'PowerPoint (PPTX)'],
  ['odp', 'OpenDocument Presentation (ODP)'],
  ['markdown', 'Markdown'],
  ['json', 'JSON'],
  ['yaml', 'YAML'],
  ['toml', 'TOML'],
  ['xml', 'XML'],
  ['rst', 'reStructuredText'],
  ['asciidoc', 'AsciiDoc'],
  ['mediawiki', 'MediaWiki'],
  ['org', 'Org'],
  ['textile', 'Textile'],
  ['man', 'Man page'],
  ['ipynb', 'Jupyter Notebook'],
];

const JOB_ACTIONS = {
  start: {
    channel: 'batch-jobs:start',
    pending: 'Starting job…',
    success: 'Job started.',
    failure: 'Could not start the job.',
  },
  cancel: {
    channel: 'batch-jobs:cancel',
    pending: 'Cancelling job…',
    success: 'Job cancelled.',
    failure: 'Could not cancel the job.',
  },
  retry: {
    channel: 'batch-jobs:retry',
    pending: 'Retrying failed files…',
    success: 'Job retried.',
    failure: 'Could not retry the job.',
  },
  remove: {
    channel: 'batch-jobs:remove',
    pending: 'Removing job…',
    success: 'Job removed.',
    failure: 'Could not remove the job.',
  },
};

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
  refreshing: false,
  busy: false,
  hadChange: false,
  jobs: [],
  recipes: [],
  selectedRecipeId: '',
  expandedJobs: new Set(),
  pollTimer: null,
  removeConfirmId: null,
  removeTimer: null,
  clearConfirm: false,
  clearTimer: null,
};

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function defaultInvoke(channel, payload) {
  if (typeof window !== 'undefined') {
    const bridge =
      (window.electronAPI && typeof window.electronAPI.invoke === 'function'
        ? window.electronAPI
        : null) ||
      (window.ipcRenderer && typeof window.ipcRenderer.invoke === 'function'
        ? window.ipcRenderer
        : null);
    if (bridge) {
      return payload === undefined ? bridge.invoke(channel) : bridge.invoke(channel, payload);
    }
  }
  return Promise.reject(new Error(DEFAULT_INVOKE_ERROR));
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  const invoke = typeof safe.invoke === 'function' ? safe.invoke : defaultInvoke;
  return {
    invoke,
    notify: typeof safe.notify === 'function' ? safe.notify : null,
    getBatchRecipes:
      typeof safe.getBatchRecipes === 'function'
        ? safe.getBatchRecipes
        : () => invoke('get-batch-recipes'),
  };
}

function sanitizeError(value, fallback) {
  let raw = '';
  if (typeof value === 'string') raw = value;
  else if (value && typeof value === 'object' && typeof value.message === 'string') {
    raw = value.message;
  }
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, MAX_ERROR_LENGTH) : fallback;
}

function notify(message, type) {
  if (!currentDeps || typeof currentDeps.notify !== 'function') return;
  try {
    const result = currentDeps.notify(message, type);
    if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {});
  } catch {
    // Notification is best-effort only.
  }
}

function isCurrent(session) {
  return Boolean(state.open && session === state.session);
}

function showStatus(message, type = 'info') {
  if (!els || !els.status) return;
  const status = els.status;
  const text = typeof message === 'string' ? message : '';
  status.textContent = text;
  status.classList.remove(
    'hidden',
    'batch-jobs-status--info',
    'batch-jobs-status--success',
    'batch-jobs-status--error'
  );
  if (!text) {
    status.classList.add('hidden');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    return;
  }
  const normalizedType = type === 'success' || type === 'error' ? type : 'info';
  status.classList.add(`batch-jobs-status--${normalizedType}`);
  const isError = normalizedType === 'error';
  status.setAttribute('role', isError ? 'alert' : 'status');
  status.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  if (normalizedType === 'success' || normalizedType === 'error') {
    notify(text, normalizedType);
  }
}

function clearStatus() {
  if (!els || !els.status) return;
  els.status.textContent = '';
  els.status.classList.remove(
    'batch-jobs-status--info',
    'batch-jobs-status--success',
    'batch-jobs-status--error'
  );
  els.status.classList.add('hidden');
  els.status.setAttribute('role', 'status');
  els.status.setAttribute('aria-live', 'polite');
}

function clearPollTimer() {
  if (state.pollTimer !== null) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function clearRemoveTimer() {
  if (state.removeTimer !== null) {
    clearTimeout(state.removeTimer);
    state.removeTimer = null;
  }
}

function clearClearTimer() {
  if (state.clearTimer !== null) {
    clearTimeout(state.clearTimer);
    state.clearTimer = null;
  }
}

function clearAllTimers() {
  clearPollTimer();
  clearRemoveTimer();
  clearClearTimer();
}

function findRecipe(id) {
  if (typeof id !== 'string' || !id) return null;
  return state.recipes.find((recipe) => recipe.id === id) || null;
}

function ensureFormatOption(format) {
  if (!els || !els.format || typeof format !== 'string' || !format.trim()) return;
  const exists = Array.from(els.format.options).some((option) => option.value === format);
  if (exists) return;
  const option = document.createElement('option');
  option.value = format;
  option.textContent = format.toUpperCase();
  els.format.appendChild(option);
}

function populateRecipeOptions() {
  if (!els || !els.recipe) return;
  const select = els.recipe;
  select.textContent = '';
  const custom = document.createElement('option');
  custom.value = '';
  custom.textContent = 'Custom job';
  select.appendChild(custom);
  for (const recipe of state.recipes) {
    const option = document.createElement('option');
    option.value = recipe.id;
    option.textContent = recipe.name;
    select.appendChild(option);
  }
  if (state.selectedRecipeId && !findRecipe(state.selectedRecipeId)) {
    state.selectedRecipeId = '';
  }
  select.value = state.selectedRecipeId;
}

function setBusy(value) {
  state.busy = Boolean(value);
  updateControls();
}

function updateToolbar() {
  if (!els) return;
  els.summary.textContent = formatJobSummary(state.jobs);
  const hasFinished = state.jobs.some((job) => isFinishedStatus(job.status));
  if (!hasFinished && state.clearConfirm) {
    clearClearTimer();
    state.clearConfirm = false;
  }
  els.clearFinished.disabled = state.busy || !hasFinished;
  els.clearFinished.textContent = state.clearConfirm ? 'Confirm clear?' : 'Clear finished';
  els.refresh.disabled = state.busy;
}

function updateControls() {
  if (!els) return;
  const disabled = state.busy;
  for (const control of els.formControls) {
    if (control) control.disabled = disabled;
  }
  els.createJob.disabled = disabled;
  if (modalEl) modalEl.setAttribute('aria-busy', disabled ? 'true' : 'false');
  updateToolbar();
  renderJobs();
}

function makeBadge(className, text) {
  const badge = document.createElement('span');
  badge.className = className;
  badge.textContent = text;
  return badge;
}

function makeTimestamp(label, value) {
  const formatted = formatIstTimestamp(value);
  if (!formatted) return null;
  const span = document.createElement('span');
  span.className = 'batch-jobs-timestamp';
  span.textContent = `${label}: ${formatted}`;
  return span;
}

function makeActionButton(job, action, label, className) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.dataset.action = action;
  button.textContent = label;
  button.disabled = state.busy;
  button.addEventListener('click', () => {
    handleJobAction(action, job);
  });
  return button;
}

function buildJobCard(job) {
  const card = document.createElement('div');
  card.className = 'batch-jobs-card';
  card.dataset.jobId = job.id;

  const header = document.createElement('div');
  header.className = 'batch-jobs-card-header';
  const heading = document.createElement('div');
  heading.className = 'batch-jobs-card-heading';

  const title = document.createElement('h4');
  title.className = 'batch-jobs-card-title';
  title.textContent = job.recipeName || 'Batch Job';
  heading.appendChild(title);

  const badges = document.createElement('div');
  badges.className = 'batch-jobs-card-badges';
  const formatFromOptions =
    job.options && typeof job.options.format === 'string' ? job.options.format.trim() : '';
  const operation = job.operation || formatFromOptions || 'batch';
  badges.appendChild(makeBadge('batch-jobs-badge batch-jobs-badge--operation', operation));
  badges.appendChild(
    makeBadge(`batch-jobs-badge batch-jobs-badge--${job.status}`, jobStatusLabel(job.status))
  );
  heading.appendChild(badges);
  header.appendChild(heading);
  card.appendChild(header);

  const progress = jobProgress(job);
  const progressWrap = document.createElement('div');
  progressWrap.className = 'batch-jobs-progress-wrap';
  const bar = document.createElement('div');
  bar.className = 'batch-jobs-progress';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.setAttribute('aria-valuenow', String(progress.percent));
  bar.setAttribute('aria-label', `${job.recipeName || 'Batch Job'} progress`);
  const fill = document.createElement('div');
  fill.className = 'batch-jobs-progress-fill';
  fill.style.width = `${progress.percent}%`;
  bar.appendChild(fill);
  const count = document.createElement('span');
  count.className = 'batch-jobs-progress-text';
  count.textContent = `${progress.processed} / ${progress.total} files`;
  progressWrap.append(bar, count);
  card.appendChild(progressWrap);

  const meta = document.createElement('div');
  meta.className = 'batch-jobs-card-meta';
  const created = makeTimestamp('Created', job.createdAt);
  if (created) meta.appendChild(created);
  const started = makeTimestamp('Started', job.startedAt);
  if (started) meta.appendChild(started);
  const finished = makeTimestamp('Finished', job.finishedAt);
  if (finished) meta.appendChild(finished);
  if (meta.childNodes.length > 0) card.appendChild(meta);

  const actions = document.createElement('div');
  actions.className = 'batch-jobs-card-actions';
  if (canStartJob(job.status)) {
    actions.appendChild(makeActionButton(job, 'start', 'Start', 'btn btn-primary'));
  }
  if (canCancelJob(job.status)) {
    actions.appendChild(makeActionButton(job, 'cancel', 'Cancel', 'btn btn-secondary'));
  }
  if (canRetryJob(job.status)) {
    actions.appendChild(makeActionButton(job, 'retry', 'Retry failed', 'btn btn-secondary'));
  }
  if (canRemoveJob(job.status)) {
    const confirming = state.removeConfirmId === job.id;
    actions.appendChild(
      makeActionButton(
        job,
        'remove',
        confirming ? 'Confirm remove?' : 'Remove',
        confirming ? 'btn btn-danger' : 'btn btn-secondary'
      )
    );
  }
  if (actions.childNodes.length > 0) card.appendChild(actions);

  const details = document.createElement('details');
  details.className = 'batch-jobs-files';
  if (state.expandedJobs.has(job.id)) details.open = true;
  details.addEventListener('toggle', () => {
    if (details.open) state.expandedJobs.add(job.id);
    else state.expandedJobs.delete(job.id);
  });
  const summary = document.createElement('summary');
  summary.className = 'batch-jobs-files-summary';
  summary.textContent = `Files (${job.files.length})`;
  details.appendChild(summary);

  const list = document.createElement('ul');
  list.className = 'batch-jobs-file-list';
  const shownFiles = job.files.slice(0, MAX_DISPLAY_FILES);
  for (const file of shownFiles) {
    const item = document.createElement('li');
    item.className = 'batch-jobs-file';
    const name = document.createElement('span');
    name.className = 'batch-jobs-file-name';
    name.textContent = fileBasename(file.inputPath) || file.inputPath;
    name.title = file.inputPath;
    item.append(
      name,
      makeBadge(
        `batch-jobs-file-badge batch-jobs-file-badge--${file.status}`,
        fileStatusLabel(file.status)
      )
    );
    if (file.error) {
      const errorEl = document.createElement('span');
      errorEl.className = 'batch-jobs-file-error';
      errorEl.textContent = truncateMessage(file.error, MAX_ERROR_LENGTH);
      item.appendChild(errorEl);
    }
    list.appendChild(item);
  }
  details.appendChild(list);
  if (job.files.length > MAX_DISPLAY_FILES) {
    const more = document.createElement('p');
    more.className = 'batch-jobs-files-more';
    more.textContent = `… and ${job.files.length - MAX_DISPLAY_FILES} more files`;
    details.appendChild(more);
  }
  card.appendChild(details);

  return card;
}

function renderJobs() {
  if (!els || !els.jobs) return;
  const container = els.jobs;
  container.textContent = '';

  if (state.removeConfirmId && !state.jobs.some((job) => job.id === state.removeConfirmId)) {
    clearRemoveTimer();
    state.removeConfirmId = null;
  }

  if (state.jobs.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'batch-jobs-empty';
    empty.textContent = 'No batch jobs yet.';
    container.appendChild(empty);
    return;
  }

  for (const job of state.jobs) {
    container.appendChild(buildJobCard(job));
  }
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'batch-jobs-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'batch-jobs-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large batch-jobs-dialog-content">
      <div class="modal-header">
        <h3 id="batch-jobs-title">Batch Jobs</h3>
        <button type="button" class="modal-close" id="batch-jobs-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="batch-jobs-status hidden" data-role="status" role="status" aria-live="polite"></div>

        <div class="export-section batch-jobs-section">
          <h4 class="batch-jobs-section-title">New Job</h4>
          <div class="form-row batch-jobs-row">
            <label for="batch-jobs-recipe">Recipe</label>
            <select id="batch-jobs-recipe" data-role="recipe"></select>
          </div>
          <div class="form-row batch-jobs-row">
            <label for="batch-jobs-name">Job name</label>
            <input type="text" id="batch-jobs-name" data-role="job-name" autocomplete="off" placeholder="Batch Job" />
          </div>
          <div class="form-row batch-jobs-row">
            <label for="batch-jobs-format">Output format</label>
            <select id="batch-jobs-format" data-role="format"></select>
          </div>
          <div class="form-row batch-jobs-row">
            <label for="batch-jobs-input-folder">Input folder</label>
            <div class="batch-jobs-folder-row">
              <input type="text" id="batch-jobs-input-folder" data-role="input-folder" autocomplete="off" spellcheck="false" placeholder="/path/to/markdown" />
              <button type="button" class="btn btn-secondary" data-role="browse-input">Browse…</button>
            </div>
          </div>
          <div class="form-row batch-jobs-row">
            <label for="batch-jobs-output-folder">Output folder</label>
            <div class="batch-jobs-folder-row">
              <input type="text" id="batch-jobs-output-folder" data-role="output-folder" autocomplete="off" spellcheck="false" placeholder="/path/to/output" />
              <button type="button" class="btn btn-secondary" data-role="browse-output">Browse…</button>
            </div>
          </div>
          <div class="batch-jobs-inline-row">
            <label class="batch-jobs-checkbox"><input type="checkbox" data-role="include-subfolders" checked /> Include subfolders</label>
            <div class="batch-jobs-concurrency">
              <label for="batch-jobs-concurrency">Concurrency</label>
              <input type="number" id="batch-jobs-concurrency" data-role="concurrency" min="1" max="4" step="1" value="2" />
            </div>
          </div>
          <div class="batch-jobs-create-row">
            <button type="button" class="btn btn-primary" data-role="create-job">Create &amp; Start</button>
          </div>
        </div>

        <div class="batch-jobs-toolbar">
          <span class="batch-jobs-summary" data-role="summary"></span>
          <div class="batch-jobs-toolbar-actions">
            <button type="button" class="btn btn-secondary" data-role="refresh">Refresh</button>
            <button type="button" class="btn btn-secondary" data-role="clear-finished" disabled>Clear finished</button>
          </div>
        </div>
        <div class="batch-jobs-list" data-role="jobs"></div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="batch-jobs-footer-close" data-close>Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    status: modalEl.querySelector('[data-role="status"]'),
    recipe: modalEl.querySelector('[data-role="recipe"]'),
    jobName: modalEl.querySelector('[data-role="job-name"]'),
    format: modalEl.querySelector('[data-role="format"]'),
    inputFolder: modalEl.querySelector('[data-role="input-folder"]'),
    outputFolder: modalEl.querySelector('[data-role="output-folder"]'),
    browseInput: modalEl.querySelector('[data-role="browse-input"]'),
    browseOutput: modalEl.querySelector('[data-role="browse-output"]'),
    includeSubfolders: modalEl.querySelector('[data-role="include-subfolders"]'),
    concurrency: modalEl.querySelector('[data-role="concurrency"]'),
    createJob: modalEl.querySelector('[data-role="create-job"]'),
    summary: modalEl.querySelector('[data-role="summary"]'),
    refresh: modalEl.querySelector('[data-role="refresh"]'),
    clearFinished: modalEl.querySelector('[data-role="clear-finished"]'),
    jobs: modalEl.querySelector('[data-role="jobs"]'),
  };
  els.formControls = [
    els.recipe,
    els.jobName,
    els.format,
    els.inputFolder,
    els.browseInput,
    els.outputFolder,
    els.browseOutput,
    els.includeSubfolders,
    els.concurrency,
  ];

  for (const [value, label] of BATCH_FORMATS) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    els.format.appendChild(option);
  }
  populateRecipeOptions();

  els.recipe.addEventListener('change', handleRecipeChange);
  els.browseInput.addEventListener('click', () => handleBrowse('input'));
  els.browseOutput.addEventListener('click', () => handleBrowse('output'));
  els.createJob.addEventListener('click', () => handleCreate());
  els.refresh.addEventListener('click', handleRefresh);
  els.clearFinished.addEventListener('click', handleClearFinished);
  modalEl.addEventListener('modal:close', handleModalClose);

  const ModalManager = getModalManager();
  modalManager = new ModalManager(modalEl, { focusFirst: false });
}

function ensureDialog() {
  if (modalEl && modalEl.isConnected) return;
  const oldManager = modalManager;
  if (oldManager && oldManager.isOpen()) oldManager.close();
  modalEl = null;
  modalManager = null;
  els = null;
  buildDialogDom();
}

function handleRecipeChange() {
  if (!els || state.busy) return;
  const previous = findRecipe(state.selectedRecipeId);
  const id = els.recipe.value;
  state.selectedRecipeId = id;
  const recipe = findRecipe(id);
  if (!recipe) return;
  ensureFormatOption(recipe.format);
  els.format.value = recipe.format;
  els.inputFolder.value = recipe.inputFolder || '';
  els.outputFolder.value = recipe.outputFolder || '';
  els.includeSubfolders.checked = recipe.includeSubfolders !== false;
  const currentName = String(els.jobName.value || '').trim();
  if (!currentName || (previous && currentName === previous.name)) {
    els.jobName.value = recipe.name;
  }
}

async function handleBrowse(target) {
  if (!state.open || state.busy || !els) return;
  const session = state.session;
  const title = target === 'input' ? 'Select input folder' : 'Select output folder';
  setBusy(true);
  let result;
  try {
    result = await Promise.resolve(currentDeps.invoke('batch-jobs:pick-folder', { title }));
  } catch (err) {
    if (!isCurrent(session)) return;
    setBusy(false);
    showStatus(sanitizeError(err, 'Could not open the folder picker.'), 'error');
    return;
  }
  if (!isCurrent(session)) return;
  setBusy(false);
  if (!result || result.canceled === true) return;
  const picked = typeof result.path === 'string' ? result.path.trim() : '';
  if (!picked) {
    showStatus('No folder was selected.', 'error');
    return;
  }
  if (target === 'input') els.inputFolder.value = picked;
  else els.outputFolder.value = picked;
}

async function loadRecipes(session) {
  let result;
  try {
    result = await Promise.resolve(currentDeps.getBatchRecipes());
  } catch (err) {
    if (isCurrent(session)) {
      showStatus(sanitizeError(err, DEFAULT_RECIPES_ERROR), 'error');
    }
    return;
  }
  if (!isCurrent(session)) return;
  state.recipes = normalizeRecipes(result);
  populateRecipeOptions();
}

async function refreshJobs(session, options = {}) {
  if (!isCurrent(session)) return false;
  if (state.refreshing) return false;
  state.refreshing = true;
  updateToolbar();
  let result;
  try {
    result = await Promise.resolve(currentDeps.invoke('batch-jobs:list'));
  } catch (err) {
    if (!isCurrent(session)) return false;
    state.refreshing = false;
    state.loading = false;
    updateToolbar();
    if (options.manual) showStatus(sanitizeError(err, DEFAULT_LOAD_ERROR), 'error');
    return false;
  }
  if (!isCurrent(session)) return false;
  state.refreshing = false;
  state.loading = false;
  if (!Array.isArray(result)) {
    updateToolbar();
    if (options.manual) showStatus(DEFAULT_LOAD_ERROR, 'error');
    return false;
  }
  state.jobs = normalizeJobs(result);
  renderJobs();
  updateToolbar();
  return true;
}

async function loadInitial(session) {
  await Promise.all([refreshJobs(session, { manual: true }), loadRecipes(session)]);
}

function startPolling() {
  clearPollTimer();
  state.pollTimer = setInterval(() => {
    if (!state.open || state.busy || state.refreshing) return;
    const session = state.session;
    if (!isCurrent(session)) return;
    refreshJobs(session, { manual: false });
  }, POLL_INTERVAL_MS);
}

function handleRefresh() {
  if (!state.open || state.busy || !currentDeps) return;
  refreshJobs(state.session, { manual: true });
}

function armRemoveConfirm(jobId) {
  clearRemoveTimer();
  state.removeConfirmId = jobId;
  state.removeTimer = setTimeout(() => {
    state.removeTimer = null;
    if (!state.open || state.removeConfirmId !== jobId) return;
    state.removeConfirmId = null;
    renderJobs();
  }, CONFIRM_TIMEOUT_MS);
  renderJobs();
}

function disarmRemoveConfirm() {
  clearRemoveTimer();
  state.removeConfirmId = null;
}

async function handleCreate() {
  if (!state.open || state.busy || !els) return;
  const session = state.session;
  const recipe = findRecipe(state.selectedRecipeId);
  const validation = validateNewJob({
    recipe,
    jobName: els.jobName.value,
    format: els.format.value,
    inputFolder: els.inputFolder.value,
    outputFolder: els.outputFolder.value,
    includeSubfolders: els.includeSubfolders.checked,
    concurrency: els.concurrency.value,
  });
  if (!validation.ok) {
    showStatus(validation.error, 'error');
    return;
  }

  setBusy(true);
  showStatus('Creating job…', 'info');
  let created;
  try {
    created = await Promise.resolve(currentDeps.invoke('batch-jobs:create', validation.payload));
  } catch (err) {
    if (!isCurrent(session)) return;
    setBusy(false);
    showStatus(sanitizeError(err, 'Could not create the batch job.'), 'error');
    return;
  }
  if (!isCurrent(session)) return;
  const createdJob = created && created.success === true ? normalizeJob(created.job) : null;
  if (!createdJob) {
    setBusy(false);
    showStatus(sanitizeError(created && created.error, 'Could not create the batch job.'), 'error');
    return;
  }

  state.hadChange = true;
  let started;
  let startRejected = false;
  try {
    started = await Promise.resolve(currentDeps.invoke('batch-jobs:start', { id: createdJob.id }));
  } catch (err) {
    startRejected = true;
    started = err;
  }
  if (!isCurrent(session)) return;
  setBusy(false);

  if (!startRejected && started && started.success === true) {
    showStatus('Job started.', 'success');
  } else {
    const message = startRejected
      ? sanitizeError(started, 'Could not start the job.')
      : sanitizeError(started && started.error, 'Could not start the job.');
    showStatus(`Job created, but could not start: ${message}`, 'error');
  }
  await refreshJobs(session, { manual: false });
}

async function handleJobAction(action, job) {
  if (!state.open || state.busy || !job || !job.id) return;
  const config = JOB_ACTIONS[action];
  if (!config) return;
  const session = state.session;

  if (action === 'remove') {
    if (state.removeConfirmId !== job.id) {
      armRemoveConfirm(job.id);
      return;
    }
    disarmRemoveConfirm();
  }

  setBusy(true);
  showStatus(config.pending, 'info');
  let result;
  let rejected = false;
  try {
    result = await Promise.resolve(currentDeps.invoke(config.channel, { id: job.id }));
  } catch (err) {
    rejected = true;
    result = err;
  }
  if (!isCurrent(session)) return;
  setBusy(false);

  if (action === 'remove') {
    if (!rejected && result && result.success === true) {
      state.hadChange = true;
      showStatus(config.success, 'success');
    } else {
      const message = rejected
        ? sanitizeError(result, config.failure)
        : sanitizeError(result && result.error, config.failure);
      showStatus(message, 'error');
    }
    await refreshJobs(session, { manual: false });
    return;
  }

  if (rejected || !result || result.success !== true) {
    const message = rejected
      ? sanitizeError(result, config.failure)
      : sanitizeError(result && result.error, config.failure);
    showStatus(message, 'error');
    await refreshJobs(session, { manual: false });
    return;
  }

  state.hadChange = true;
  let message = config.success;
  if (action === 'cancel') {
    const returned = normalizeJob(result.job);
    if (returned && returned.status === 'running') message = 'Cancellation requested.';
  }
  showStatus(message, 'success');
  await refreshJobs(session, { manual: false });
}

function armClearConfirm() {
  clearClearTimer();
  state.clearConfirm = true;
  updateToolbar();
  state.clearTimer = setTimeout(() => {
    state.clearTimer = null;
    if (!state.open || !state.clearConfirm) return;
    state.clearConfirm = false;
    updateToolbar();
  }, CONFIRM_TIMEOUT_MS);
}

function resetClearConfirm(update = true) {
  clearClearTimer();
  state.clearConfirm = false;
  if (update) updateToolbar();
}

function handleClearFinished() {
  if (!state.open || state.busy || !els) return;
  const hasFinished = state.jobs.some((job) => isFinishedStatus(job.status));
  if (!hasFinished) return;
  if (!state.clearConfirm) {
    armClearConfirm();
    return;
  }
  resetClearConfirm(false);
  clearFinishedJobs();
}

async function clearFinishedJobs() {
  if (!state.open || state.busy) return;
  const session = state.session;
  setBusy(true);
  showStatus('Clearing finished jobs…', 'info');
  let result;
  let rejected = false;
  try {
    result = await Promise.resolve(currentDeps.invoke('batch-jobs:clear'));
  } catch (err) {
    rejected = true;
    result = err;
  }
  if (!isCurrent(session)) return;
  setBusy(false);

  if (!rejected && result && result.success === true) {
    const removed =
      typeof result.removed === 'number' && Number.isFinite(result.removed) && result.removed > 0
        ? Math.floor(result.removed)
        : 0;
    if (removed > 0) state.hadChange = true;
    const message =
      removed > 0
        ? `Cleared ${removed} finished ${removed === 1 ? 'job' : 'jobs'}.`
        : 'No finished jobs to clear.';
    showStatus(message, 'success');
  } else {
    const message = rejected
      ? sanitizeError(result, 'Could not clear finished jobs.')
      : sanitizeError(result && result.error, 'Could not clear finished jobs.');
    showStatus(message, 'error');
  }
  await refreshJobs(session, { manual: false });
}

function handleModalClose(event) {
  if (event && event.target !== modalEl) return;
  if (!state.open) return;
  state.open = false;
  state.loading = false;
  state.busy = false;
  state.refreshing = false;
  clearAllTimers();
  state.removeConfirmId = null;
  state.clearConfirm = false;
  state.session += 1;
  clearStatus();
  state.jobs = [];
  state.recipes = [];
  state.selectedRecipeId = '';
  state.expandedJobs = new Set();
  if (els) {
    if (els.jobs) els.jobs.textContent = '';
    if (els.summary) els.summary.textContent = '';
    if (els.clearFinished) {
      els.clearFinished.textContent = 'Clear finished';
      els.clearFinished.disabled = true;
    }
    if (els.refresh) els.refresh.disabled = false;
  }
  const hadChange = state.hadChange;
  state.hadChange = false;
  state.settled = true;
  const resolve = state.resolve;
  state.resolve = null;
  if (resolve) resolve(hadChange);
}

/**
 * Open the Batch Jobs dialog.
 *
 * @param {object} [deps]
 * @param {(channel: string, payload?: unknown) => unknown} [deps.invoke] IPC bridge
 * @param {(message: string, type?: string) => void} [deps.notify] optional toast hook
 * @param {() => unknown} [deps.getBatchRecipes] optional recipe loader (defaults
 *   to invoking `get-batch-recipes`)
 * @returns {Promise<boolean>} resolves true when a job was created, started,
 *   retried, cancelled, removed or cleared before the dialog closed
 */
function showBatchJobsDialog(deps = {}) {
  return new Promise((resolve) => {
    if (state.open) closeBatchJobsDialog();

    currentDeps = normalizeDeps(deps);
    ensureDialog();

    const session = state.session + 1;
    state.session = session;
    state.open = true;
    state.settled = false;
    state.resolve = resolve;
    state.loading = true;
    state.refreshing = false;
    state.busy = false;
    state.hadChange = false;
    state.jobs = [];
    state.recipes = [];
    state.selectedRecipeId = '';
    state.expandedJobs = new Set();
    state.removeConfirmId = null;
    state.clearConfirm = false;

    els.recipe.value = '';
    populateRecipeOptions();
    els.jobName.value = '';
    els.format.value = DEFAULT_FORMAT;
    els.inputFolder.value = '';
    els.outputFolder.value = '';
    els.includeSubfolders.checked = true;
    els.concurrency.value = String(DEFAULT_CONCURRENCY);
    clearStatus();
    updateControls();

    modalManager.open();
    if (els.recipe && typeof els.recipe.focus === 'function') els.recipe.focus();
    startPolling();
    loadInitial(session);
  });
}

/**
 * Close the Batch Jobs dialog if it is open, resolving its promise with
 * whether any job change happened during the session.
 */
function closeBatchJobsDialog() {
  if (!state.open) return;
  if (modalManager && modalManager.isOpen()) {
    modalManager.close();
    return;
  }
  handleModalClose();
}

/**
 * Whether the Batch Jobs dialog is currently open.
 * @returns {boolean}
 */
function isBatchJobsDialogOpen() {
  return Boolean(state.open && modalManager && modalManager.isOpen());
}

module.exports = {
  showBatchJobsDialog,
  closeBatchJobsDialog,
  isBatchJobsDialogOpen,
};

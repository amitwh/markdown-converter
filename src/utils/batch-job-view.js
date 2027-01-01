/**
 * Pure view helpers for the Batch Jobs dialog (v5 M4.7).
 *
 * Keeps formatting, progress math, status gating and payload validation out of
 * the DOM module so they can be unit-tested without jsdom. Every helper is
 * defensive: malformed IPC data is normalized or dropped instead of thrown.
 *
 * @module utils/batch-job-view
 */

const DEFAULT_FORMAT = 'html';
const DEFAULT_CONCURRENCY = 2;
const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 4;
const DEFAULT_JOB_NAME = 'Batch Job';
const MAX_ERROR_LENGTH = 300;
const MAX_DISPLAY_FILES = 200;
const TIMESTAMP_ZONE = 'Asia/Kolkata';
const TIMESTAMP_SUFFIX = 'IST';

const JOB_STATUSES = Object.freeze([
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
  'partial',
]);
const FILE_STATUSES = Object.freeze(['pending', 'running', 'done', 'failed', 'cancelled']);
const FINISHED_STATUSES = Object.freeze(['completed', 'failed', 'cancelled', 'partial']);
const RETRYABLE_STATUSES = Object.freeze(['failed', 'partial', 'cancelled']);

const JOB_STATUS_SET = new Set(JOB_STATUSES);
const FILE_STATUS_SET = new Set(FILE_STATUSES);
const FINISHED_STATUS_SET = new Set(FINISHED_STATUSES);
const RETRYABLE_STATUS_SET = new Set(RETRYABLE_STATUSES);

const JOB_STATUS_LABELS = Object.freeze({
  queued: 'Queued',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  partial: 'Partial',
});

const FILE_STATUS_LABELS = Object.freeze({
  pending: 'Pending',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toCount(value, fallback = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

function toFiniteOrNull(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function normalizeOptions(raw) {
  if (!isPlainObject(raw)) return {};
  try {
    return JSON.parse(JSON.stringify(raw));
  } catch {
    return {};
  }
}

/**
 * Format an epoch-millisecond timestamp as `DD/MM/YYYY HH:mm IST`.
 * @param {number|string|Date|null|undefined} value
 * @returns {string} formatted timestamp, or '' when invalid/missing
 */
function formatIstTimestamp(value) {
  let date = null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    date = new Date(value);
  } else if (value instanceof Date) {
    date = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    date = new Date(value);
  }
  if (!date || Number.isNaN(date.getTime())) return '';

  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: TIMESTAMP_ZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const map = {};
    for (const part of parts) map[part.type] = part.value;
    if (!map.day || !map.month || !map.year || !map.hour || !map.minute) return '';
    return `${map.day}/${map.month}/${map.year} ${map.hour}:${map.minute} ${TIMESTAMP_SUFFIX}`;
  } catch {
    return '';
  }
}

/**
 * File progress for a job. Processed counts completed + failed + cancelled.
 * @param {Object} job
 * @returns {{total:number, completed:number, failed:number, cancelled:number, processed:number, percent:number}}
 */
function jobProgress(job) {
  const safe = isPlainObject(job) ? job : {};
  const total = toCount(safe.totalFiles, 0);
  const completed = toCount(safe.completedFiles, 0);
  const failed = toCount(safe.failedFiles, 0);
  const cancelled = toCount(safe.cancelledFiles, 0);
  const processed = completed + failed + cancelled;
  const rawPercent = total > 0 ? (processed / total) * 100 : 0;
  const percent = Math.min(100, Math.max(0, Math.round(rawPercent)));
  return { total, completed, failed, cancelled, processed, percent };
}

/**
 * Human summary for the jobs toolbar, e.g. `3 jobs · 1 running · 1 failed`.
 * @param {Array<Object>} jobs
 * @returns {string}
 */
function formatJobSummary(jobs) {
  const list = Array.isArray(jobs) ? jobs : [];
  const counts = {
    queued: 0,
    running: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    partial: 0,
  };
  for (const job of list) {
    const status = job && typeof job === 'object' ? job.status : '';
    if (Object.prototype.hasOwnProperty.call(counts, status)) counts[status] += 1;
  }
  const parts = [`${list.length} ${list.length === 1 ? 'job' : 'jobs'}`];
  if (counts.running) parts.push(`${counts.running} running`);
  if (counts.queued) parts.push(`${counts.queued} queued`);
  if (counts.failed) parts.push(`${counts.failed} failed`);
  if (counts.partial) parts.push(`${counts.partial} partial`);
  if (counts.completed) parts.push(`${counts.completed} completed`);
  if (counts.cancelled) parts.push(`${counts.cancelled} cancelled`);
  return parts.join(' · ');
}

function canStartJob(status) {
  return status === 'queued';
}

function canCancelJob(status) {
  return status === 'queued' || status === 'running';
}

function canRetryJob(status) {
  return RETRYABLE_STATUS_SET.has(status);
}

function canRemoveJob(status) {
  return status !== 'running';
}

function isFinishedStatus(status) {
  return FINISHED_STATUS_SET.has(status);
}

function jobStatusLabel(status) {
  return JOB_STATUS_LABELS[status] || 'Failed';
}

function fileStatusLabel(status) {
  return FILE_STATUS_LABELS[status] || 'Pending';
}

/**
 * Basename of a POSIX or Windows path.
 * @param {string} filePath
 * @returns {string}
 */
function fileBasename(filePath) {
  if (typeof filePath !== 'string') return '';
  const trimmed = filePath.trim();
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : trimmed;
}

/**
 * Collapse whitespace and cap a message (typically a file/persist error).
 * @param {string|Object} value
 * @param {number} [maxLength]
 * @returns {string}
 */
function truncateMessage(value, maxLength = MAX_ERROR_LENGTH) {
  let raw = '';
  if (typeof value === 'string') raw = value;
  else if (isPlainObject(value) && typeof value.message === 'string') raw = value.message;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const limit =
    typeof maxLength === 'number' && Number.isFinite(maxLength) && maxLength > 0
      ? Math.floor(maxLength)
      : MAX_ERROR_LENGTH;
  if (cleaned.length <= limit) return cleaned;
  return `${cleaned.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

function normalizeJobFile(raw, index) {
  if (!isPlainObject(raw)) return null;
  const inputPath = typeof raw.inputPath === 'string' ? raw.inputPath.trim() : '';
  if (!inputPath) return null;
  const status = FILE_STATUS_SET.has(raw.status) ? raw.status : 'pending';
  const file = {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `batch-job-file-${index}`,
    inputPath,
    status,
    attempts: toCount(raw.attempts, 0),
  };
  if (typeof raw.outputPath === 'string' && raw.outputPath.trim()) {
    file.outputPath = raw.outputPath.trim();
  }
  if (typeof raw.error === 'string' && raw.error.trim()) {
    file.error = raw.error;
  }
  return file;
}

/**
 * Normalize a job object received over IPC. Returns null when unusable.
 * @param {Object} raw
 * @returns {Object|null}
 */
function normalizeJob(raw) {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;

  const files = Array.isArray(raw.files)
    ? raw.files.map((entry, index) => normalizeJobFile(entry, index)).filter(Boolean)
    : [];
  let derivedCompleted = 0;
  let derivedFailed = 0;
  let derivedCancelled = 0;
  for (const file of files) {
    if (file.status === 'done') derivedCompleted += 1;
    else if (file.status === 'failed') derivedFailed += 1;
    else if (file.status === 'cancelled') derivedCancelled += 1;
  }
  const status = JOB_STATUS_SET.has(raw.status) ? raw.status : 'failed';
  return {
    id,
    recipeId: typeof raw.recipeId === 'string' ? raw.recipeId : '',
    recipeName: typeof raw.recipeName === 'string' ? raw.recipeName.trim() : '',
    operation: typeof raw.operation === 'string' ? raw.operation.trim() : '',
    options: normalizeOptions(raw.options),
    outputDir: typeof raw.outputDir === 'string' ? raw.outputDir : '',
    status,
    createdAt: toFiniteOrNull(raw.createdAt),
    updatedAt: toFiniteOrNull(raw.updatedAt),
    startedAt: toFiniteOrNull(raw.startedAt),
    finishedAt: toFiniteOrNull(raw.finishedAt),
    totalFiles: toCount(raw.totalFiles, files.length),
    completedFiles: toCount(raw.completedFiles, derivedCompleted),
    failedFiles: toCount(raw.failedFiles, derivedFailed),
    cancelledFiles: toCount(raw.cancelledFiles, derivedCancelled),
    files,
    concurrency: toCount(raw.concurrency, DEFAULT_CONCURRENCY),
  };
}

function normalizeJobs(list) {
  if (!Array.isArray(list)) return [];
  return list.map((entry) => normalizeJob(entry)).filter(Boolean);
}

function normalizeRecipe(raw) {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
  const format =
    typeof raw.format === 'string' && raw.format.trim() ? raw.format.trim() : DEFAULT_FORMAT;
  const recipe = {
    id,
    name,
    format,
    includeSubfolders: raw.includeSubfolders !== false,
    options: normalizeOptions(raw.options),
  };
  if (typeof raw.inputFolder === 'string' && raw.inputFolder.trim()) {
    recipe.inputFolder = raw.inputFolder.trim();
  }
  if (typeof raw.outputFolder === 'string' && raw.outputFolder.trim()) {
    recipe.outputFolder = raw.outputFolder.trim();
  }
  return recipe;
}

function normalizeRecipes(list) {
  if (!Array.isArray(list)) return [];
  return list.map((entry) => normalizeRecipe(entry)).filter(Boolean);
}

/**
 * Validate the New Job form and build the `batch-jobs:create` payload.
 *
 * @param {Object} input
 * @param {Object|null} [input.recipe] selected recipe (or null for custom)
 * @param {string} [input.jobName]
 * @param {string} [input.format]
 * @param {string} [input.inputFolder]
 * @param {string} [input.outputFolder]
 * @param {boolean} [input.includeSubfolders]
 * @param {string|number} [input.concurrency]
 * @returns {{ok:true, payload:Object}|{ok:false, error:string}}
 */
function validateNewJob(input = {}) {
  const safe = isPlainObject(input) ? input : {};
  const inputFolder = typeof safe.inputFolder === 'string' ? safe.inputFolder.trim() : '';
  if (!inputFolder) return { ok: false, error: 'Input folder is required.' };
  const outputFolder = typeof safe.outputFolder === 'string' ? safe.outputFolder.trim() : '';
  if (!outputFolder) return { ok: false, error: 'Output folder is required.' };
  const format = typeof safe.format === 'string' ? safe.format.trim() : '';
  if (!format) return { ok: false, error: 'Output format is required.' };

  let rawConcurrency;
  if (typeof safe.concurrency === 'number') rawConcurrency = safe.concurrency;
  else rawConcurrency = String(safe.concurrency ?? '').trim();
  const concurrency = rawConcurrency === '' ? NaN : Number(rawConcurrency);
  if (
    !Number.isInteger(concurrency) ||
    concurrency < MIN_CONCURRENCY ||
    concurrency > MAX_CONCURRENCY
  ) {
    return {
      ok: false,
      error: `Concurrency must be a whole number between ${MIN_CONCURRENCY} and ${MAX_CONCURRENCY}.`,
    };
  }

  const recipe = isPlainObject(safe.recipe) ? safe.recipe : null;
  const typedName = typeof safe.jobName === 'string' ? safe.jobName.trim() : '';
  const recipeName =
    typedName ||
    (recipe && typeof recipe.name === 'string' && recipe.name.trim()) ||
    DEFAULT_JOB_NAME;
  const payload = {
    recipeName,
    format,
    options: recipe ? normalizeOptions(recipe.options) : {},
    inputFolder,
    outputFolder,
    includeSubfolders: safe.includeSubfolders !== false,
    concurrency,
  };
  const recipeId = recipe && typeof recipe.id === 'string' ? recipe.id.trim() : '';
  if (recipeId) payload.recipeId = recipeId;
  return { ok: true, payload };
}

module.exports = {
  DEFAULT_FORMAT,
  DEFAULT_CONCURRENCY,
  MIN_CONCURRENCY,
  MAX_CONCURRENCY,
  DEFAULT_JOB_NAME,
  MAX_ERROR_LENGTH,
  MAX_DISPLAY_FILES,
  JOB_STATUSES,
  FILE_STATUSES,
  FINISHED_STATUSES,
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
  normalizeRecipe,
  normalizeRecipes,
  validateNewJob,
};

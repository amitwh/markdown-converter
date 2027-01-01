'use strict';

/**
 * Persistent batch conversion job manager (v5 M4.7).
 *
 * Pure CommonJS / Electron-free manager for queued file-conversion jobs. It
 * stores job snapshots in a single app-store key (default `batchJobs`, matching
 * the `store.get(key, fallback)` / `store.set(key, value)` helpers used by
 * BatchRecipes) and executes per-file work through an injected async `runner`.
 * The real conversion wiring happens elsewhere; tests inject a fake store and
 * runner (see tests/main/BatchJobManager.test.js).
 *
 * Job shape:
 *   {
 *     id, recipeId, recipeName, operation, options, outputDir,
 *     status: 'queued'|'running'|'completed'|'failed'|'cancelled'|'partial',
 *     createdAt, updatedAt, startedAt, finishedAt,
 *     totalFiles, completedFiles, failedFiles, cancelledFiles,
 *     files: [{ id, inputPath, outputPath?, status, error?, attempts,
 *               startedAt?, finishedAt?, options, progress?, message? }],
 *     concurrency
 *   }
 *
 * Runner contract:
 *   runner(jobSnapshot, fileSnapshot, { signal, update }) -> Promise<{ success }>
 *   - Resolve `{ success: true }` (optionally `{ outputPath }`) for success.
 *   - Throw, or resolve `{ success: false, error }`, to fail the file.
 *   - `signal` exposes both `cancelled` and `aborted` (plus `reason` and
 *     `throwIfAborted()`) and flips to true when the job is cancelled.
 *   - `update(patch)` merges progress/status metadata into the running file
 *     entry and persists immediately. Lifecycle fields (`id`, `inputPath`,
 *     `attempts`, `startedAt`, `finishedAt`) are protected.
 *
 * Final status rules (deterministic; evaluated once no file is pending/running):
 *   1. every file `done`                              -> `completed`
 *   2. cancel was requested and no file `failed`      -> `cancelled` (even if
 *                                                        some files completed)
 *   3. at least one file `done` (others failed/cancelled) -> `partial`
 *   4. no file `done` and at least one `failed`       -> `failed`
 *   5. otherwise (only cancelled files)               -> `cancelled`
 *
 * Cancellation of an in-flight file: if the runner fails after cancellation was
 * requested, the file is recorded as `cancelled` rather than `failed`. A runner
 * that still resolves successfully is recorded as `done`.
 *
 * Limits: jobs keep at most `maxJobs` finished (completed/failed/cancelled/
 * partial) snapshots, newest first; queued/running jobs are never pruned. Each
 * per-file error message is truncated to `maxFileLog` characters (default 500).
 * Store failures never crash a running job; the last error is exposed as
 * `manager.lastPersistError`.
 */

const DEFAULT_STORAGE_KEY = 'batchJobs';
const DEFAULT_CONCURRENCY = 2;
const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 8;
const MAX_FILES = 5000;
const DEFAULT_MAX_JOBS = 20;
const DEFAULT_MAX_FILE_LOG = 500;

const JOB_STATUSES = new Set(['queued', 'running', 'completed', 'failed', 'cancelled', 'partial']);
const FINISHED_STATUSES = new Set(['completed', 'failed', 'cancelled', 'partial']);
const FILE_STATUSES = new Set(['pending', 'running', 'done', 'failed', 'cancelled']);
const PROTECTED_FILE_FIELDS = new Set(['id', 'inputPath', 'attempts', 'startedAt', 'finishedAt']);

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toFiniteNumber(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function toErrorMessage(error, maxLength) {
  let message = '';
  if (typeof error === 'string') {
    message = error.trim();
  } else if (error instanceof Error) {
    message = (error.message || '').trim();
  } else if (isPlainObject(error) && typeof error.message === 'string') {
    message = error.message.trim();
  }
  if (!message) message = 'Conversion failed';
  if (message.length > maxLength) message = message.slice(0, maxLength);
  return message;
}

function normalizeConcurrency(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_CONCURRENCY;
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, Math.floor(value)));
}

function normalizeMaxJobs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_JOBS;
  return Math.max(0, Math.floor(value));
}

function normalizeMaxFileLog(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_FILE_LOG;
  return Math.max(1, Math.floor(value));
}

function recountJob(job) {
  let completed = 0;
  let failed = 0;
  let cancelled = 0;
  for (const file of job.files) {
    if (file.status === 'done') completed += 1;
    else if (file.status === 'failed') failed += 1;
    else if (file.status === 'cancelled') cancelled += 1;
  }
  job.totalFiles = job.files.length;
  job.completedFiles = completed;
  job.failedFiles = failed;
  job.cancelledFiles = cancelled;
}

function computeFinalStatus(job, cancelRequested) {
  const total = job.files.length;
  let done = 0;
  let failed = 0;
  let cancelled = 0;
  for (const file of job.files) {
    if (file.status === 'done') done += 1;
    else if (file.status === 'failed') failed += 1;
    else if (file.status === 'cancelled') cancelled += 1;
  }
  if (done === total) return 'completed';
  if (cancelRequested && failed === 0) return 'cancelled';
  if (done > 0) return 'partial';
  if (failed > 0) return 'failed';
  if (cancelled > 0) return 'cancelled';
  return 'failed';
}

function jobRecency(job) {
  if (typeof job.finishedAt === 'number' && Number.isFinite(job.finishedAt)) return job.finishedAt;
  if (typeof job.updatedAt === 'number' && Number.isFinite(job.updatedAt)) return job.updatedAt;
  if (typeof job.createdAt === 'number' && Number.isFinite(job.createdAt)) return job.createdAt;
  return 0;
}

/**
 * Create an in-memory store with the same synchronous get/set contract as the
 * app's settings store. Exported for tests and for callers that omit `store`.
 * @param {Object} [initial] optional initial key/value map
 * @returns {{get: Function, set: Function}}
 */
function createMemoryStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    get(key, fallback) {
      return data.has(key) ? data.get(key) : fallback;
    },
    set(key, value) {
      data.set(key, value);
    },
  };
}

function resolveStore(store) {
  if (store === undefined || store === null) return createMemoryStore();
  if (store instanceof Map) {
    return {
      get: (key, fallback) => (store.has(key) ? store.get(key) : fallback),
      set: (key, value) => store.set(key, value),
    };
  }
  if (typeof store.get === 'function' && typeof store.set === 'function') return store;
  throw new Error('store must provide get(key, fallback) and set(key, value)');
}

function normalizeStoredFile(raw, index, jobId, jobOptions, maxFileLog) {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.inputPath !== 'string' || !raw.inputPath.trim()) return null;

  const file = {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `${jobId}-file-${index}`,
    inputPath: raw.inputPath.trim(),
    status: FILE_STATUSES.has(raw.status) ? raw.status : 'pending',
    attempts:
      typeof raw.attempts === 'number' && Number.isFinite(raw.attempts) && raw.attempts >= 0
        ? Math.floor(raw.attempts)
        : 0,
    options: isPlainObject(raw.options) ? clone(raw.options) : clone(jobOptions),
  };
  if (typeof raw.outputPath === 'string' && raw.outputPath.trim()) {
    file.outputPath = raw.outputPath.trim();
  }
  if (typeof raw.error === 'string' && raw.error) {
    file.error = toErrorMessage(raw.error, maxFileLog);
  }
  if (typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt)) {
    file.startedAt = raw.startedAt;
  }
  if (typeof raw.finishedAt === 'number' && Number.isFinite(raw.finishedAt)) {
    file.finishedAt = raw.finishedAt;
  }
  if (raw.progress !== undefined) file.progress = clone(raw.progress);
  if (raw.message !== undefined) file.message = clone(raw.message);
  return file;
}

function normalizeStoredJob(raw, fallbackNow, maxFileLog) {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (!Array.isArray(raw.files)) return null;

  const id = raw.id.trim();
  const options = isPlainObject(raw.options) ? clone(raw.options) : {};
  const files = raw.files
    .map((entry, index) => normalizeStoredFile(entry, index, id, options, maxFileLog))
    .filter(Boolean);
  if (files.length === 0) return null;

  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
      ? raw.createdAt
      : fallbackNow();
  const job = {
    id,
    recipeId: typeof raw.recipeId === 'string' ? raw.recipeId : '',
    recipeName: typeof raw.recipeName === 'string' ? raw.recipeName : '',
    operation: typeof raw.operation === 'string' ? raw.operation : '',
    options,
    outputDir: typeof raw.outputDir === 'string' ? raw.outputDir : '',
    status: JOB_STATUSES.has(raw.status) ? raw.status : 'failed',
    createdAt,
    updatedAt: toFiniteNumber(raw.updatedAt, createdAt),
    startedAt:
      typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt) ? raw.startedAt : null,
    finishedAt:
      typeof raw.finishedAt === 'number' && Number.isFinite(raw.finishedAt) ? raw.finishedAt : null,
    totalFiles: files.length,
    completedFiles: 0,
    failedFiles: 0,
    cancelledFiles: 0,
    files,
    concurrency: normalizeConcurrency(raw.concurrency),
  };
  recountJob(job);
  return job;
}

function normalizeInputFile(entry, index, jobId, jobOptions, perFileOverrides) {
  let inputPath = '';
  let outputPath = '';
  let fileOptions = {};

  if (typeof entry === 'string') {
    inputPath = entry.trim();
    if (!inputPath) {
      throw new Error(`Invalid file entry at index ${index}: path must be a non-empty string`);
    }
  } else if (isPlainObject(entry)) {
    if (typeof entry.inputPath !== 'string' || !entry.inputPath.trim()) {
      throw new Error(`Invalid file entry at index ${index}: inputPath must be a non-empty string`);
    }
    inputPath = entry.inputPath.trim();
    if (entry.outputPath !== undefined && entry.outputPath !== null) {
      if (typeof entry.outputPath !== 'string') {
        throw new Error(`Invalid file entry at index ${index}: outputPath must be a string`);
      }
      outputPath = entry.outputPath.trim();
    }
    if (entry.options !== undefined && entry.options !== null) {
      if (!isPlainObject(entry.options)) {
        throw new Error(`Invalid file entry at index ${index}: options must be an object`);
      }
      fileOptions = clone(entry.options);
    }
  } else {
    throw new Error(`Invalid file entry at index ${index}: expected a path string or an object`);
  }

  const override = Object.prototype.hasOwnProperty.call(perFileOverrides, inputPath)
    ? perFileOverrides[inputPath]
    : {};
  const options = { ...clone(jobOptions), ...fileOptions, ...clone(override) };
  const file = {
    id: `${jobId}-file-${index}`,
    inputPath,
    status: 'pending',
    attempts: 0,
    options,
  };
  if (outputPath) file.outputPath = outputPath;
  return file;
}

/**
 * Create a batch job manager.
 *
 * @param {Object} [config]
 * @param {Object|Map} [config.store] settings store (`get(key, fallback)` /
 *   `set(key, value)`) or Map; omitted uses an in-memory store
 * @param {Function} [config.runner] async `(job, fileEntry, { signal, update })`
 * @param {Function} [config.now] clock returning epoch ms (default `Date.now`)
 * @param {Function} [config.idGenerator] job id generator (default `job-...`)
 * @param {number} [config.maxJobs] max finished job snapshots kept (default 20)
 * @param {number} [config.maxFileLog] max per-file error length (default 500)
 * @param {string} [config.storageKey] store key (default `'batchJobs'`)
 * @returns {Object} manager API
 */
function createBatchJobManager(config = {}) {
  if (!isPlainObject(config)) {
    throw new Error('Batch job manager options must be an object');
  }
  const store = resolveStore(config.store);
  if (
    config.runner !== undefined &&
    config.runner !== null &&
    typeof config.runner !== 'function'
  ) {
    throw new Error('runner must be a function');
  }
  if (config.now !== undefined && config.now !== null && typeof config.now !== 'function') {
    throw new Error('now must be a function');
  }
  if (
    config.idGenerator !== undefined &&
    config.idGenerator !== null &&
    typeof config.idGenerator !== 'function'
  ) {
    throw new Error('idGenerator must be a function');
  }
  const storageKey = config.storageKey === undefined ? DEFAULT_STORAGE_KEY : config.storageKey;
  if (typeof storageKey !== 'string' || !storageKey.trim()) {
    throw new Error('storageKey must be a non-empty string');
  }

  const now = typeof config.now === 'function' ? config.now : () => Date.now();
  const idGenerator =
    typeof config.idGenerator === 'function'
      ? config.idGenerator
      : () => `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const runner =
    typeof config.runner === 'function'
      ? config.runner
      : () => {
          throw new Error('No batch job runner configured');
        };
  const maxJobs = normalizeMaxJobs(config.maxJobs);
  const maxFileLog = normalizeMaxFileLog(config.maxFileLog);

  let jobs = [];
  let lastPersistError = null;
  const runtimes = new Map();
  const waiters = new Map();
  const listeners = new Set();

  function findJob(id) {
    if (typeof id !== 'string') return null;
    return jobs.find((job) => job.id === id) || null;
  }

  function sortedJobs() {
    return jobs
      .map((job, index) => ({ job, index }))
      .sort((a, b) => {
        if (b.job.createdAt !== a.job.createdAt) return b.job.createdAt - a.job.createdAt;
        if (b.job.updatedAt !== a.job.updatedAt) return b.job.updatedAt - a.job.updatedAt;
        return b.index - a.index;
      })
      .map((entry) => entry.job);
  }

  function pruneFinished() {
    const finished = [];
    jobs.forEach((job, index) => {
      if (FINISHED_STATUSES.has(job.status)) finished.push({ job, index });
    });
    if (finished.length <= maxJobs) return;
    finished.sort((a, b) => {
      const recency = jobRecency(b.job) - jobRecency(a.job);
      if (recency !== 0) return recency;
      const created = b.job.createdAt - a.job.createdAt;
      if (created !== 0) return created;
      return b.index - a.index;
    });
    const keep = new Set(finished.slice(0, maxJobs).map((entry) => entry.job));
    jobs = jobs.filter((job) => !FINISHED_STATUSES.has(job.status) || keep.has(job));
  }

  function persist() {
    pruneFinished();
    try {
      store.set(storageKey, clone(jobs));
      lastPersistError = null;
      return true;
    } catch (error) {
      lastPersistError = error;
      return false;
    }
  }

  function emit(type, job, extra) {
    if (listeners.size === 0) return;
    const baseEvent = { type, job: job ? clone(job) : null, ...(extra || {}) };
    for (const listener of Array.from(listeners)) {
      try {
        listener(clone(baseEvent));
      } catch {
        // A UI listener must never break job execution or state updates.
      }
    }
  }

  function resolveWaiters(jobId, snapshot) {
    const pending = waiters.get(jobId);
    if (!pending) return;
    waiters.delete(jobId);
    for (const waiter of pending) waiter.resolve(clone(snapshot));
  }

  function rejectWaiters(jobId, error) {
    const pending = waiters.get(jobId);
    if (!pending) return;
    waiters.delete(jobId);
    for (const waiter of pending) waiter.reject(error);
  }

  function generateJobId() {
    let base = idGenerator();
    if (typeof base !== 'string' || !base.trim()) {
      throw new Error('idGenerator must return a non-empty string');
    }
    base = base.trim();
    let id = base;
    let suffix = 2;
    while (findJob(id)) {
      id = `${base}-${suffix}`;
      suffix += 1;
    }
    return id;
  }

  function createRuntime() {
    const state = { aborted: false };
    const signal = {
      get cancelled() {
        return state.aborted;
      },
      get aborted() {
        return state.aborted;
      },
      get reason() {
        return state.aborted ? new Error('Batch job cancelled') : undefined;
      },
      throwIfAborted() {
        if (state.aborted) throw new Error('Batch job cancelled');
      },
    };
    return {
      cancelRequested: false,
      signal,
      abort() {
        state.aborted = true;
      },
    };
  }

  function markCancelled(file, ts) {
    file.status = 'cancelled';
    file.finishedAt = ts;
    delete file.error;
  }

  function finishJobNow(job, cancelRequested) {
    const ts = now();
    for (const file of job.files) {
      if (file.status === 'pending' || file.status === 'running') markCancelled(file, ts);
    }
    recountJob(job);
    job.status = computeFinalStatus(job, cancelRequested);
    job.updatedAt = ts;
    job.finishedAt = ts;
    persist();
    emit('finished', job);
    resolveWaiters(job.id, clone(job));
  }

  function finalizeJob(job, runtime) {
    const ts = now();
    const cancelRequested = Boolean(runtime && runtime.cancelRequested);
    for (const file of job.files) {
      if (file.status !== 'pending' && file.status !== 'running') continue;
      if (cancelRequested) {
        markCancelled(file, ts);
      } else {
        file.status = 'failed';
        file.error = toErrorMessage('Job execution ended unexpectedly', maxFileLog);
        file.finishedAt = ts;
      }
    }
    recountJob(job);
    job.status = computeFinalStatus(job, cancelRequested);
    job.updatedAt = ts;
    job.finishedAt = ts;
    runtimes.delete(job.id);
    persist();
    emit('finished', job);
    resolveWaiters(job.id, clone(job));
  }

  async function runFile(job, file, runtime) {
    if (runtime.cancelRequested) return;

    const startTs = now();
    file.status = 'running';
    file.attempts += 1;
    file.startedAt = startTs;
    delete file.finishedAt;
    delete file.error;
    job.updatedAt = startTs;
    recountJob(job);
    persist();
    emit('updated', job);

    if (runtime.cancelRequested) {
      const cancelTs = now();
      markCancelled(file, cancelTs);
      job.updatedAt = cancelTs;
      recountJob(job);
      persist();
      emit('updated', job);
      return;
    }

    const update = (patch) => {
      if (!isPlainObject(patch) || file.status !== 'running') return;
      let changed = false;
      for (const [key, value] of Object.entries(patch)) {
        if (PROTECTED_FILE_FIELDS.has(key) || value === undefined) continue;
        file[key] = clone(value);
        changed = true;
      }
      if (!changed) return;
      job.updatedAt = now();
      recountJob(job);
      persist();
      emit('updated', job);
    };

    const jobSnapshot = clone(job);
    const fileSnapshot = clone(file);
    let success = true;
    let result;
    let errorMessage = '';

    try {
      result = await runner(jobSnapshot, fileSnapshot, { signal: runtime.signal, update });
      if (isPlainObject(result) && result.success === false) {
        success = false;
        errorMessage = toErrorMessage(
          result.error === undefined ? 'Conversion failed' : result.error,
          maxFileLog
        );
      }
    } catch (error) {
      success = false;
      errorMessage = toErrorMessage(error, maxFileLog);
    }

    const endTs = now();
    file.finishedAt = endTs;
    if (success) {
      file.status = 'done';
      delete file.error;
      if (
        isPlainObject(result) &&
        typeof result.outputPath === 'string' &&
        result.outputPath.trim()
      ) {
        file.outputPath = result.outputPath.trim();
      }
    } else if (runtime.cancelRequested) {
      markCancelled(file, endTs);
    } else {
      file.status = 'failed';
      file.error = errorMessage;
    }
    job.updatedAt = endTs;
    recountJob(job);
    persist();
    emit('updated', job);
  }

  async function executeJob(jobId, runtime) {
    const job = findJob(jobId);
    if (!job) {
      runtimes.delete(jobId);
      return;
    }
    try {
      const concurrency = normalizeConcurrency(job.concurrency);
      const pendingCount = job.files.filter((file) => file.status === 'pending').length;
      const workerCount = Math.max(1, Math.min(concurrency, pendingCount));
      const worker = async () => {
        while (!runtime.cancelRequested) {
          const file = job.files.find((entry) => entry.status === 'pending');
          if (!file) return;
          await runFile(job, file, runtime);
        }
      };
      const workers = [];
      for (let i = 0; i < workerCount; i += 1) workers.push(worker());
      await Promise.all(workers);
    } catch (error) {
      const ts = now();
      for (const file of job.files) {
        if (file.status === 'pending' || file.status === 'running') {
          file.status = 'failed';
          file.error = toErrorMessage(error, maxFileLog);
          file.finishedAt = ts;
        }
      }
    } finally {
      finalizeJob(job, runtime);
    }
  }

  const api = {
    async listJobs() {
      return sortedJobs().map((job) => clone(job));
    },

    async getJob(id) {
      const job = findJob(id);
      return job ? clone(job) : null;
    },

    async createJob(input) {
      if (!isPlainObject(input)) throw new Error('Job input must be an object');
      if (!Array.isArray(input.files) || input.files.length === 0) {
        throw new Error('Job requires at least one file');
      }
      if (input.files.length > MAX_FILES) {
        throw new Error(`Job cannot contain more than ${MAX_FILES} files`);
      }

      let options = {};
      if (input.options !== undefined && input.options !== null) {
        if (!isPlainObject(input.options)) throw new Error('Job options must be an object');
        options = clone(input.options);
      }

      let perFileOverrides = {};
      if (input.perFileOverrides !== undefined && input.perFileOverrides !== null) {
        if (!isPlainObject(input.perFileOverrides)) {
          throw new Error('perFileOverrides must be an object keyed by inputPath');
        }
        perFileOverrides = input.perFileOverrides;
      }
      for (const [key, value] of Object.entries(perFileOverrides)) {
        if (!isPlainObject(value)) {
          throw new Error(`Invalid per-file override for "${key}": expected an object`);
        }
      }

      const id = generateJobId();
      const files = input.files.map((entry, index) =>
        normalizeInputFile(entry, index, id, options, perFileOverrides)
      );
      const ts = now();
      const job = {
        id,
        recipeId: normalizeText(input.recipeId),
        recipeName: normalizeText(input.recipeName),
        operation: normalizeText(input.operation),
        options,
        outputDir: normalizeText(input.outputDir),
        status: 'queued',
        createdAt: ts,
        updatedAt: ts,
        startedAt: null,
        finishedAt: null,
        totalFiles: files.length,
        completedFiles: 0,
        failedFiles: 0,
        cancelledFiles: 0,
        files,
        concurrency: normalizeConcurrency(input.concurrency),
      };
      jobs.push(job);
      persist();
      emit('created', job);
      return clone(job);
    },

    async startJob(id) {
      const job = findJob(id);
      if (!job) throw new Error(`Job not found: ${id}`);
      if (runtimes.has(id) || job.status === 'running') {
        throw new Error(`Job is already running: ${id}`);
      }
      if (job.status !== 'queued') throw new Error(`Job is not queued: ${id}`);

      const runtime = createRuntime();
      runtimes.set(id, runtime);
      const ts = now();
      job.status = 'running';
      job.startedAt = ts;
      job.finishedAt = null;
      job.updatedAt = ts;
      recountJob(job);
      persist();
      emit('updated', job);

      const hasPending = job.files.some((file) => file.status === 'pending');
      if (!hasPending) {
        finalizeJob(job, runtime);
        return clone(job);
      }

      const snapshot = clone(job);
      Promise.resolve()
        .then(() => executeJob(job.id, runtime))
        .catch((error) => {
          if (runtimes.get(job.id) !== runtime) return;
          const current = findJob(job.id);
          if (!current) return;
          const errorTs = now();
          for (const file of current.files) {
            if (file.status === 'pending' || file.status === 'running') {
              file.status = 'failed';
              file.error = toErrorMessage(error, maxFileLog);
              file.finishedAt = errorTs;
            }
          }
          finalizeJob(current, runtime);
        });
      return snapshot;
    },

    async cancelJob(id) {
      const job = findJob(id);
      if (!job) throw new Error(`Job not found: ${id}`);
      const runtime = runtimes.get(id);

      if (runtime) {
        if (!runtime.cancelRequested) {
          runtime.cancelRequested = true;
          runtime.abort();
          const ts = now();
          for (const file of job.files) {
            if (file.status === 'pending') markCancelled(file, ts);
          }
          recountJob(job);
          job.updatedAt = ts;
          persist();
          emit('updated', job);
        }
        return clone(job);
      }

      if (job.status === 'queued' || job.status === 'running') {
        finishJobNow(job, true);
        return clone(job);
      }

      // Already finished: idempotent no-op.
      return clone(job);
    },

    async retryFailed(id) {
      const job = findJob(id);
      if (!job) throw new Error(`Job not found: ${id}`);
      if (runtimes.has(id) || job.status === 'running') {
        throw new Error(`Cannot retry a running job: ${id}`);
      }
      const retryable = job.files.filter(
        (file) => file.status === 'failed' || file.status === 'cancelled'
      );
      if (retryable.length === 0) {
        throw new Error(`Job has no failed or cancelled files to retry: ${id}`);
      }
      const ts = now();
      for (const file of retryable) {
        file.status = 'pending';
        delete file.error;
        delete file.startedAt;
        delete file.finishedAt;
      }
      recountJob(job);
      job.status = 'queued';
      job.startedAt = null;
      job.finishedAt = null;
      job.updatedAt = ts;
      persist();
      emit('updated', job);
      return clone(job);
    },

    async removeJob(id) {
      const job = findJob(id);
      if (!job) return false;
      if (runtimes.has(id) || job.status === 'running') return false;
      jobs = jobs.filter((entry) => entry.id !== id);
      persist();
      emit('removed', null, { jobId: id });
      rejectWaiters(id, new Error(`Job was removed: ${id}`));
      return true;
    },

    async clearFinished() {
      const removedIds = jobs
        .filter((job) => FINISHED_STATUSES.has(job.status) && !runtimes.has(job.id))
        .map((job) => job.id);
      if (removedIds.length === 0) return 0;
      const removedSet = new Set(removedIds);
      jobs = jobs.filter((job) => !removedSet.has(job.id));
      persist();
      emit('cleared', null, { removedIds });
      return removedIds.length;
    },

    waitForJob(id) {
      const job = findJob(id);
      if (!job) return Promise.reject(new Error(`Job not found: ${id}`));
      if (!runtimes.has(id) && job.status !== 'queued') {
        return Promise.resolve(clone(job));
      }
      return new Promise((resolve, reject) => {
        if (!waiters.has(id)) waiters.set(id, []);
        waiters.get(id).push({ resolve, reject });
      });
    },

    subscribe(listener) {
      if (typeof listener !== 'function') throw new Error('Listener must be a function');
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  Object.defineProperty(api, 'lastPersistError', {
    enumerable: true,
    get: () => lastPersistError,
  });

  // Load persisted snapshots defensively; corrupt entries are skipped.
  let stored;
  try {
    stored = store.get(storageKey, []);
  } catch (error) {
    lastPersistError = error;
    stored = [];
  }
  if (Array.isArray(stored)) {
    const seen = new Set();
    for (const raw of stored) {
      const job = normalizeStoredJob(raw, now, maxFileLog);
      if (!job || seen.has(job.id)) continue;
      seen.add(job.id);
      jobs.push(job);
    }
  }

  return api;
}

module.exports = {
  createBatchJobManager,
  createMemoryStore,
  DEFAULT_STORAGE_KEY,
  DEFAULT_CONCURRENCY,
  MIN_CONCURRENCY,
  MAX_CONCURRENCY,
  MAX_FILES,
  DEFAULT_MAX_JOBS,
  DEFAULT_MAX_FILE_LOG,
};

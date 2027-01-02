/**
 * Host-side proxy for the Local GGUF engine.
 *
 * Presents the same interface as `createLocalLlamaManager` in `LocalLlama.js`,
 * but runs the actual manager (`node-llama-cpp`) in a child process
 * (`LocalLlamaWorker.js`). Unloading a model terminates the child so the OS
 * releases every native resource, and the next operation starts a fresh one.
 *
 * The host owns the persisted config and cached status snapshot. Requests are
 * correlated by numeric id over the child IPC channel; `generate` token
 * chunks stream back via `token` messages.
 *
 * Pure Node (no Electron imports) with injectable `spawnWorker` for tests.
 *
 * @module LocalLlamaHost
 */

const path = require('path');
const { normalizeConfig } = require('./LocalLlama');

const CONFIG_KEY = 'localLlama';
const MAX_ERROR_LENGTH = 300;

/** Collapse whitespace/control characters and cap the message length. */
function sanitizeError(error, fallback = 'Unexpected local model error.') {
  let raw = '';
  if (typeof error === 'string') raw = error;
  else if (error && typeof error.message === 'string') raw = error.message;
  else if (error !== null && error !== undefined) raw = String(error);

  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const message = cleaned || fallback;
  if (message.length <= MAX_ERROR_LENGTH) return message;
  return `${message.slice(0, MAX_ERROR_LENGTH - 3)}...`;
}

function makeHostError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function createMemoryStore() {
  const data = new Map();
  return {
    get(key, fallback) {
      return data.has(key) ? data.get(key) : fallback;
    },
    set(key, value) {
      data.set(key, value);
    },
  };
}

/** Merge defined keys from `patch` onto `base`. */
function mergeDefined(base, patch) {
  const merged = { ...base };
  if (patch && typeof patch === 'object') {
    for (const key of Object.keys(merged)) {
      if (patch[key] !== undefined) merged[key] = patch[key];
    }
  }
  return merged;
}

function modelNameFromPath(modelPath) {
  if (!modelPath || typeof modelPath !== 'string') return '';
  const parts = modelPath.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

function configsEqual(a, b) {
  return (
    a.modelPath === b.modelPath &&
    a.contextSize === b.contextSize &&
    a.gpu === b.gpu &&
    a.gpuLayers === b.gpuLayers &&
    a.maxTokens === b.maxTokens &&
    a.temperature === b.temperature
  );
}

/** Spawn the child via Electron's utilityProcess when available, else fork. */
function defaultSpawnWorker(workerPath) {
  const isElectron = Boolean(process.versions && process.versions.electron);
  if (isElectron) {
    let electron = null;
    try {
      electron = require('electron');
    } catch {
      electron = null;
    }
    if (
      electron &&
      electron.utilityProcess &&
      typeof electron.utilityProcess.fork === 'function'
    ) {
      try {
        const child = electron.utilityProcess.fork(workerPath);
        return {
          send: (message) => child.postMessage(message),
          onMessage: (handler) => child.on('message', handler),
          onExit: (handler) => child.on('exit', handler),
          kill: () => {
            try {
              child.kill();
            } catch {
              // Process may already have exited.
            }
          },
        };
      } catch {
        // Fall back to child_process.fork below.
      }
    }
  }

  const { fork } = require('child_process');
  const env = { ...process.env };
  if (isElectron) env.ELECTRON_RUN_AS_NODE = '1';
  const child = fork(workerPath, [], {
    env,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  if (child && typeof child.on === 'function') {
    child.on('error', () => {});
  }
  return {
    send: (message) => {
      try {
        if (child.connected) child.send(message);
      } catch {
        // Exit handling cleans up pending requests.
      }
    },
    onMessage: (handler) => child.on('message', handler),
    onExit: (handler) => child.on('exit', handler),
    kill: () => {
      try {
        child.kill('SIGKILL');
      } catch {
        try {
          child.kill();
        } catch {
          // Process may already have exited.
        }
      }
    },
  };
}

/**
 * Create a local model host that runs the built-in GGUF engine in a child
 * process.
 *
 * @param {object} [options]
 * @param {object} [options.store] Persistence store (`get`/`set`), keyed by `'localLlama'`
 * @param {object} [options.fsImpl] Accepted for parity with the in-process manager; filesystem validation runs in the worker
 * @param {string} [options.appVersion]
 * @param {() => Promise<object>} [options.loadModule] Injected `node-llama-cpp` loader
 * @param {string} [options.platform]
 * @param {string} [options.workerPath] Path to `LocalLlamaWorker.js`
 * @param {(workerPath: string) => object} [options.spawnWorker] Worker adapter factory
 * @param {number} [options.killExitTimeoutMs] Max wait for a killed worker to exit
 * @returns {object} Manager-compatible host API
 */
function createLocalLlamaHost({
  store,
  fsImpl,
  appVersion,
  loadModule,
  platform,
  workerPath,
  spawnWorker,
  killExitTimeoutMs = 2000,
} = {}) {
  // Reserved for interface parity; the worker validates model paths itself.
  void fsImpl;

  const storeImpl = store || createMemoryStore();
  const appVersionText =
    typeof appVersion === 'string' && appVersion.trim() ? appVersion.trim() : '';
  const runtimePlatform = typeof platform === 'string' && platform ? platform : process.platform;
  const resolvedWorkerPath = workerPath || path.join(__dirname, 'LocalLlamaWorker.js');
  const spawn = typeof spawnWorker === 'function' ? spawnWorker : defaultSpawnWorker;

  const storedConfig = (() => {
    try {
      return storeImpl.get(CONFIG_KEY, null);
    } catch {
      return null;
    }
  })();

  let config = normalizeConfig(storedConfig || {});
  let lastAvailable = null;
  let loaded = false;
  let loading = false;
  let gpuBackend = null;
  let error = null;
  let workerRecord = null;
  let disposed = false;
  let nextId = 1;
  let cachedModule = null;

  /** Pending request entries keyed by request id. */
  const pending = new Map();

  function getConfig() {
    return { ...config };
  }

  function saveConfig(patch = {}) {
    config = normalizeConfig(mergeDefined(config, patch));
    storeImpl.set(CONFIG_KEY, { ...config });
    if (workerRecord) {
      try {
        workerRecord.adapter.send({ type: 'setConfig', config: { ...config } });
      } catch {
        // Fire-and-forget; a dead worker is cleaned up by its exit event.
      }
    }
    return { ...config };
  }

  function getStatus() {
    return {
      available: lastAvailable,
      loaded,
      loading,
      modelPath: config.modelPath,
      modelName: modelNameFromPath(config.modelPath),
      gpu: config.gpu,
      gpuBackend: gpuBackend || null,
      contextSize: config.contextSize,
      gpuLayers: config.gpuLayers,
      error: error || null,
    };
  }

  function defaultLoadModule() {
    return import('node-llama-cpp');
  }

  async function ensureModule() {
    if (cachedModule) return cachedModule;
    const loader = typeof loadModule === 'function' ? loadModule : defaultLoadModule;
    const loadedModule = await loader();
    if (!loadedModule) {
      throw new Error('node-llama-cpp module could not be loaded.');
    }
    const resolved =
      typeof loadedModule.getLlama === 'function'
        ? loadedModule
        : loadedModule.default && typeof loadedModule.default.getLlama === 'function'
          ? loadedModule.default
          : loadedModule;
    cachedModule = resolved;
    return resolved;
  }

  async function checkAvailability() {
    try {
      const mod = await ensureModule();
      if (typeof mod.getLlama !== 'function') {
        lastAvailable = false;
        return {
          available: false,
          error: 'node-llama-cpp is missing the getLlama export.',
        };
      }
      lastAvailable = true;

      let version;
      try {
        if (typeof mod.getModuleVersion === 'function') {
          const resolved = await mod.getModuleVersion();
          if (typeof resolved === 'string' && resolved.trim()) version = resolved.trim();
        } else if (typeof mod.version === 'string' && mod.version.trim()) {
          version = mod.version.trim();
        }
      } catch {
        // Version lookup is optional metadata.
      }
      if (!version && appVersionText) version = appVersionText;

      const result = { available: true };
      if (version) result.version = version;
      return result;
    } catch (err) {
      lastAvailable = false;
      return { available: false, error: sanitizeError(err, 'node-llama-cpp is unavailable.') };
    }
  }

  function rejectPendingForRecord(record, message, code) {
    for (const [id, entry] of pending) {
      if (entry.record !== record) continue;
      pending.delete(id);
      entry.cleanup();
      entry.reject(makeHostError(message, code));
    }
  }

  function applyWorkerSnapshot(message) {
    if (message.status && typeof message.status === 'object') {
      const status = message.status;
      if (status.available !== undefined) lastAvailable = status.available;
      loaded = Boolean(status.loaded);
      loading = Boolean(status.loading);
      gpuBackend = status.gpuBackend || null;
      error = status.error || null;
    }
    if (message.config && typeof message.config === 'object') {
      const normalized = normalizeConfig(message.config);
      if (!configsEqual(normalized, config)) {
        config = normalized;
        try {
          storeImpl.set(CONFIG_KEY, { ...config });
        } catch {
          // Persistence failures must not break the in-flight request.
        }
      }
    }
  }

  function handleMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'token') {
      const entry = pending.get(message.id);
      if (entry && typeof entry.onToken === 'function') {
        try {
          entry.onToken(message.chunk);
        } catch {
          // Consumer token callbacks must not break message handling.
        }
      }
      return;
    }
    if (message.type !== 'response') return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    entry.cleanup();
    applyWorkerSnapshot(message);
    if (message.ok) {
      entry.resolve(message.result);
      return;
    }
    const info = message.error && typeof message.error === 'object' ? message.error : {};
    const err = makeHostError(
      typeof info.message === 'string' && info.message
        ? info.message
        : 'Local model operation failed.',
      typeof info.code === 'string' && info.code ? info.code : 'local_worker_error'
    );
    err.status = message.status;
    entry.reject(err);
  }

  function handleWorkerExit(record, code, signal) {
    if (!record) return;
    const intentional = Boolean(record.stopping);
    record.resolveExited(code, signal);
    if (workerRecord !== record) {
      // Late exit from a record already detached by unload/dispose.
      rejectPendingForRecord(
        record,
        intentional ? 'The local model was unloaded.' : 'The local model process stopped unexpectedly.',
        intentional ? 'local_unloaded' : 'local_worker_exited'
      );
      return;
    }
    workerRecord = null;
    rejectPendingForRecord(
      record,
      intentional ? 'The local model was unloaded.' : 'The local model process stopped unexpectedly.',
      intentional ? 'local_unloaded' : 'local_worker_exited'
    );
    loaded = false;
    loading = false;
    gpuBackend = null;
    if (!intentional) error = 'The local model process stopped unexpectedly.';
  }

  function createWorkerRecord() {
    const adapter = spawn(resolvedWorkerPath);
    let resolveExited;
    const exited = new Promise((resolve) => {
      resolveExited = resolve;
    });
    const record = {
      adapter,
      exited,
      resolveExited,
      stopping: false,
      stopReason: '',
    };
    workerRecord = record;
    adapter.onMessage((message) => handleMessage(message));
    adapter.onExit((code, signal) => handleWorkerExit(record, code, signal));
    try {
      adapter.send({
        type: 'init',
        config: { ...config },
        appVersion: appVersionText,
        platform: runtimePlatform,
      });
    } catch {
      // Send failures surface through the exit handler / pending rejection.
    }
    return record;
  }

  function ensureWorker() {
    if (workerRecord) return workerRecord;
    return createWorkerRecord();
  }

  function sendRequest(method, params, options = {}) {
    if (disposed) {
      return Promise.reject(
        makeHostError('The local model host was shut down.', 'local_disposed')
      );
    }

    let record;
    try {
      record = ensureWorker();
    } catch (err) {
      return Promise.reject(
        makeHostError(
          sanitizeError(err, 'The local model process could not be started.'),
          'local_worker_spawn_failed'
        )
      );
    }

    const id = nextId++;
    const { signal, onToken } = options;
    return new Promise((resolve, reject) => {
      const canListen = Boolean(signal && typeof signal.addEventListener === 'function');
      const onAbort = () => {
        try {
          record.adapter.send({ type: 'abort', id });
        } catch {
          // Ignore transport send errors for aborts.
        }
      };
      const entry = {
        resolve,
        reject,
        record,
        onToken: typeof onToken === 'function' ? onToken : null,
        cleanup: () => {
          if (canListen && typeof signal.removeEventListener === 'function') {
            signal.removeEventListener('abort', onAbort);
          }
        },
      };
      pending.set(id, entry);
      if (canListen) signal.addEventListener('abort', onAbort, { once: true });
      try {
        record.adapter.send({ type: 'request', id, method, params });
      } catch (err) {
        pending.delete(id);
        entry.cleanup();
        reject(
          makeHostError(
            sanitizeError(err, 'The local model process is unavailable.'),
            'local_worker_send_failed'
          )
        );
        return;
      }
      if (signal && signal.aborted) onAbort();
    });
  }

  function waitForExit(record) {
    return new Promise((resolve) => {
      let timer = null;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolve();
      };
      timer = setTimeout(finish, killExitTimeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
      record.exited.then(finish, finish);
    });
  }

  async function terminateWorker(message, code, stopReason) {
    const record = workerRecord;
    if (!record) return;
    record.stopping = true;
    record.stopReason = stopReason;
    workerRecord = null;
    rejectPendingForRecord(record, message, code);
    try {
      record.adapter.kill();
    } catch {
      // Kill is best-effort; the record is already detached.
    }
    await waitForExit(record);
  }

  async function detectGpu() {
    try {
      return await sendRequest('detectGpu', {});
    } catch (err) {
      return {
        available: false,
        gpuTypes: [],
        recommended: null,
        error: err && err.message ? err.message : 'GPU detection failed.',
      };
    }
  }

  async function loadModel(overrides = {}) {
    loading = true;
    error = null;
    try {
      const status = await sendRequest('loadModel', { overrides: overrides || {} });
      return status || getStatus();
    } catch (err) {
      error = err && err.message ? err.message : 'Failed to load the local model.';
      throw err;
    } finally {
      loading = false;
    }
  }

  async function generate({
    system,
    messages,
    signal,
    onToken,
    maxTokens,
    temperature,
  } = {}) {
    const wireParams = { messages };
    if (typeof system === 'string') wireParams.system = system;
    if (maxTokens !== undefined) wireParams.maxTokens = maxTokens;
    if (temperature !== undefined) wireParams.temperature = temperature;
    return sendRequest('generate', wireParams, { onToken, signal });
  }

  async function embed(texts) {
    return sendRequest('embed', { texts });
  }

  async function unloadModel() {
    await terminateWorker(
      'The local model was unloaded.',
      'local_unloaded',
      'unload'
    );
    loaded = false;
    loading = false;
    gpuBackend = null;
    error = null;
    return getStatus();
  }

  async function dispose() {
    disposed = true;
    await terminateWorker(
      'The local model host was shut down.',
      'local_disposed',
      'dispose'
    );
    loaded = false;
    loading = false;
    gpuBackend = null;
    error = null;
    return getStatus();
  }

  function isRunning() {
    return Boolean(workerRecord);
  }

  return {
    getConfig,
    saveConfig,
    checkAvailability,
    detectGpu,
    getStatus,
    loadModel,
    unloadModel,
    generate,
    embed,
    dispose,
    isRunning,
  };
}

module.exports = { createLocalLlamaHost };

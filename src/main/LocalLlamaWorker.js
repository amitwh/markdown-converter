/**
 * Child-process entry for the built-in Local GGUF engine.
 *
 * Runs under either Electron's `utilityProcess` (via `process.parentPort`) or
 * Node's `child_process.fork` (via the IPC channel). The worker owns the
 * `node-llama-cpp` manager, so the host can truly release the native model by
 * terminating this process.
 *
 * Protocol (host -> worker):
 *   - `{ type: 'init', config, appVersion, platform }`
 *   - `{ type: 'setConfig', config }`
 *   - `{ type: 'abort', id }`
 *   - `{ type: 'request', id, method, params }`
 *
 * Worker -> host:
 *   - `{ type: 'response', id, ok, result?, error?, status, config }`
 *   - `{ type: 'token', id, chunk }`
 *
 * No Electron imports and no logging to stdout.
 */

const { createLocalLlamaManager } = require('./LocalLlama');

let manager = null;
const activeGenerations = new Map();

/** Build the minimal synchronous store expected by `createLocalLlamaManager`. */
function createInitStore(config) {
  const data = new Map([['localLlama', config]]);
  return {
    data,
    get(key, fallback) {
      return data.has(key) ? data.get(key) : fallback;
    },
    set(key, value) {
      data.set(key, value);
    },
  };
}

/** Adapt to Electron's `parentPort` or Node's IPC channel. */
function createTransport() {
  const parentPort = process.parentPort;
  if (parentPort) {
    return {
      send: (message) => parentPort.postMessage(message),
      onMessage: (handler) =>
        parentPort.on('message', (event) => handler(event && event.data ? event.data : event)),
      onDisconnect: (handler) => parentPort.once('close', handler),
    };
  }
  return {
    send: (message) => {
      if (process.connected && process.send) process.send(message);
    },
    onMessage: (handler) => process.on('message', handler),
    onDisconnect: (handler) => process.on('disconnect', handler),
  };
}

const transport = createTransport();

function exitProcess() {
  process.exit(0);
}

function makeWorkerError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function safeStatus() {
  if (!manager || typeof manager.getStatus !== 'function') return null;
  try {
    return manager.getStatus();
  } catch {
    return null;
  }
}

function safeConfig() {
  if (!manager || typeof manager.getConfig !== 'function') return null;
  try {
    return manager.getConfig();
  } catch {
    return null;
  }
}

/** Send a message without letting a disconnected parent throw into handlers. */
function sendSafely(message) {
  try {
    transport.send(message);
  } catch {
    // The parent has gone away; the disconnect/exit path stops the worker.
  }
}

function replySuccess(id, result) {
  const response = {
    type: 'response',
    id,
    ok: true,
    status: safeStatus(),
    config: safeConfig(),
  };
  if (result !== undefined) response.result = result;
  sendSafely(response);
}

function replyError(id, error, fallbackCode = 'local_worker_error') {
  const message =
    error && error.message ? String(error.message) : 'Local model operation failed.';
  const code = (error && error.code) || fallbackCode;
  sendSafely({
    type: 'response',
    id,
    ok: false,
    error: { message, code },
    status: safeStatus(),
    config: safeConfig(),
  });
}

function handleInit(message) {
  if (manager) return;
  try {
    const config =
      message.config && typeof message.config === 'object' ? message.config : {};
    const store = createInitStore(config);
    manager = createLocalLlamaManager({
      store,
      appVersion: message.appVersion,
      platform: message.platform,
    });
  } catch {
    manager = null;
  }
}

async function handleRequest(message) {
  const { id, method, params } = message;
  if (!manager) {
    replyError(
      id,
      makeWorkerError('The local model worker is not initialized.', 'local_worker_not_initialized')
    );
    return;
  }

  try {
    let result;
    switch (method) {
      case 'status':
        result = manager.getStatus();
        break;
      case 'getConfig':
        result = manager.getConfig();
        break;
      case 'saveConfig':
        result = manager.saveConfig(params && params.patch);
        break;
      case 'checkAvailability':
        result = await manager.checkAvailability();
        break;
      case 'detectGpu':
        result = await manager.detectGpu();
        break;
      case 'loadModel': {
        let overrides = params;
        if (
          params &&
          typeof params === 'object' &&
          Object.prototype.hasOwnProperty.call(params, 'overrides')
        ) {
          overrides = params.overrides;
        }
        result = await manager.loadModel(overrides || {});
        break;
      }
      case 'embed':
        result = await manager.embed(params && params.texts);
        break;
      case 'generate': {
        const requestParams = params && typeof params === 'object' ? params : {};
        const controller = new AbortController();
        activeGenerations.set(id, controller);
        try {
          result = await manager.generate({
            ...requestParams,
            signal: controller.signal,
            onToken: (chunk) => sendSafely({ type: 'token', id, chunk }),
          });
        } finally {
          activeGenerations.delete(id);
        }
        break;
      }
      default:
        throw makeWorkerError(
          `Unknown local model method: ${String(method)}.`,
          'local_unknown_method'
        );
    }
    replySuccess(id, result);
  } catch (err) {
    replyError(id, err);
  }
}

function handleMessage(message) {
  if (!message || typeof message !== 'object') return;
  switch (message.type) {
    case 'init':
      handleInit(message);
      return;
    case 'setConfig':
      if (manager && typeof manager.saveConfig === 'function') {
        manager.saveConfig(message.config || {});
      }
      return;
    case 'abort': {
      const controller = activeGenerations.get(message.id);
      if (controller) controller.abort();
      return;
    }
    case 'request':
      // Sync methods reply synchronously; async methods handle their own
      // errors inside handleRequest.
      handleRequest(message).catch(() => {});
      return;
    default:
      return;
  }
}

transport.onMessage(handleMessage);
transport.onDisconnect(exitProcess);

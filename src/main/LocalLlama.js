/**
 * Local GGUF inference manager backed by `node-llama-cpp` (MIT).
 *
 * Design constraints:
 *   - `node-llama-cpp` is never imported at module load time. The library is
 *     dynamically imported on demand (`await import('node-llama-cpp')`), or
 *     through an injected `loadModule` factory for tests / alternative
 *     bundling. Simply requiring this file must not touch the dependency.
 *   - The module is pure (no Electron imports) and takes all I/O through
 *     dependencies (`fsImpl`, `store`, `loadModule`), so it runs under the
 *     Jest node environment.
 *   - GPU support is requested with `build: 'never'` so Electron never tries
 *     to compile llama.cpp from source; only prebuilt binaries are used.
 *   - Every error surfaced to callers is sanitized (whitespace collapsed,
 *     capped at ~300 characters) and never includes configuration secrets.
 *
 * @module LocalLlama
 */

const path = require('path');
const { execFile } = require('child_process');

const MAX_ERROR_LENGTH = 300;
const CONFIG_KEY = 'localLlama';

const DEFAULT_LOCAL_LLAMA_CONFIG = Object.freeze({
  modelPath: '',
  contextSize: 4096,
  gpu: 'auto',
  gpuLayers: 'auto',
  maxTokens: 1024,
  temperature: 0.7,
});

const GPU_MODES = Object.freeze(['auto', 'metal', 'cuda', 'vulkan', 'cpu']);

const CONTEXT_SIZE_MIN = 512;
const CONTEXT_SIZE_MAX = 131072;
const MAX_TOKENS_MIN = 64;
const MAX_TOKENS_MAX = 131072;
const GPU_LAYERS_MIN = 0;
const GPU_LAYERS_MAX = 999;
const EMBED_TEXT_MAX_CHARS = 4000;
const GENERATION_DRAIN_TIMEOUT_MS = 5000;
const DEFAULT_DISPOSE_TIMEOUT_MS = 15000;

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

/** Create an Error carrying a machine-readable `code`. */
function makeLocalError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function parseFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

function toBoundedInt(value, min, max, fallback) {
  const parsed = parseFiniteNumber(value);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function toBoundedFloat(value, min, max, fallback) {
  const parsed = parseFiniteNumber(value);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function normalizeModelPath(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return '';
  return trimmed;
}

function normalizeGpu(value) {
  return typeof value === 'string' && GPU_MODES.includes(value) ? value : 'auto';
}

function normalizeGpuLayers(value) {
  if (value === 'auto' || value === 'max') return value;
  const parsed = parseFiniteNumber(value);
  if (Number.isNaN(parsed)) return 'auto';
  const rounded = Math.round(parsed);
  if (rounded < GPU_LAYERS_MIN || rounded > GPU_LAYERS_MAX) return 'auto';
  return rounded;
}

/**
 * Sanitize arbitrary persisted/user configuration into a complete config.
 * Numeric fields are rounded and clamped into range; invalid values fall back
 * to the defaults. `modelPath` is trimmed and rejected if it contains control
 * characters (returns `''`).
 *
 * @param {object} [raw]
 * @returns {{modelPath:string,contextSize:number,gpu:string,gpuLayers:'auto'|'max'|number,maxTokens:number,temperature:number}}
 */
function normalizeConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const defaults = DEFAULT_LOCAL_LLAMA_CONFIG;
  return {
    modelPath: normalizeModelPath(source.modelPath),
    contextSize: toBoundedInt(
      source.contextSize,
      CONTEXT_SIZE_MIN,
      CONTEXT_SIZE_MAX,
      defaults.contextSize
    ),
    gpu: normalizeGpu(source.gpu),
    gpuLayers: normalizeGpuLayers(source.gpuLayers),
    maxTokens: toBoundedInt(source.maxTokens, MAX_TOKENS_MIN, MAX_TOKENS_MAX, defaults.maxTokens),
    temperature: toBoundedFloat(source.temperature, 0, 2, defaults.temperature),
  };
}

/**
 * Validate a GGUF model path against the filesystem.
 *
 * @param {string} modelPath
 * @param {{fsImpl?: object}} [options]
 * @returns {{ok:boolean, error?:string}}
 */
function validateModelPath(modelPath, { fsImpl = require('fs') } = {}) {
  if (typeof modelPath !== 'string' || !modelPath.trim()) {
    return { ok: false, error: 'Model path is required.' };
  }
  const filePath = modelPath.trim();
  if (/[\u0000-\u001F\u007F]/.test(filePath)) {
    return { ok: false, error: 'Model path contains invalid characters.' };
  }
  if (!/\.gguf$/i.test(filePath)) {
    return { ok: false, error: 'Model file must have a .gguf extension.' };
  }

  const fsys = fsImpl || require('fs');
  let exists = false;
  try {
    exists = Boolean(fsys.existsSync(filePath));
  } catch {
    return { ok: false, error: 'Model path could not be checked.' };
  }
  if (!exists) {
    return { ok: false, error: 'Model file was not found.' };
  }

  let stats;
  try {
    stats = fsys.statSync(filePath);
  } catch {
    return { ok: false, error: 'Model file could not be read.' };
  }
  if (!stats || typeof stats.isFile !== 'function' || !stats.isFile()) {
    return { ok: false, error: 'Model path is not a regular file.' };
  }

  try {
    if (typeof fsys.accessSync === 'function') {
      const readFlag =
        fsys.constants && typeof fsys.constants.R_OK === 'number' ? fsys.constants.R_OK : 4;
      fsys.accessSync(filePath, readFlag);
    }
  } catch {
    return { ok: false, error: 'Model file is not readable.' };
  }

  return { ok: true };
}

/**
 * Map the user-facing GPU mode to the option accepted by `getLlama`.
 * `'cpu'` maps to `false` (node-llama-cpp disables GPU acceleration with it).
 *
 * @param {string} gpu
 * @returns {'auto'|'metal'|'cuda'|'vulkan'|false}
 */
function mapGpuOption(gpu) {
  const normalized = normalizeGpu(gpu);
  return normalized === 'cpu' ? false : normalized;
}

/**
 * Map the user-facing GPU layer setting to the option accepted by
 * `llama.loadModel()`.
 *
 * @param {'auto'|'max'|number|string} value
 * @returns {'auto'|'max'|number}
 */
function mapGpuLayers(value) {
  return normalizeGpuLayers(value);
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

/** Merge defined keys from `patch` onto `base` (unknown keys are ignored later). */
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
  if (!modelPath) return '';
  const parts = modelPath.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : modelPath;
}

function extractTextContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof part.text === 'string') return part.text;
        return '';
      })
      .filter((part) => part !== '')
      .join('\n');
  }
  if (content === null || content === undefined) return '';
  return String(content);
}

/**
 * Normalize OpenAI-style chat messages into session inputs.
 *
 * @param {Array<{role:string, content:string|Array}>} messages
 * @returns {{lastUserText:string, history:Array<object>, systemFromMessages:string}}
 * @throws {Error} `local_invalid_request` for malformed messages
 */
function parseChatMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw makeLocalError('messages must be a non-empty array.', 'local_invalid_request');
  }

  const normalized = [];
  for (const raw of messages) {
    if (!raw || typeof raw !== 'object') {
      throw makeLocalError(
        'Each message must be an object with a role and content.',
        'local_invalid_request'
      );
    }
    const { role } = raw;
    if (role !== 'user' && role !== 'assistant' && role !== 'system') {
      throw makeLocalError(`Unsupported message role "${String(role)}".`, 'local_invalid_request');
    }
    normalized.push({ role, text: extractTextContent(raw.content) });
  }

  let lastUserIndex = -1;
  for (let i = normalized.length - 1; i >= 0; i -= 1) {
    if (normalized[i].role === 'user') {
      lastUserIndex = i;
      break;
    }
  }
  if (lastUserIndex === -1) {
    throw makeLocalError('At least one user message is required.', 'local_invalid_request');
  }

  const lastUserText = normalized[lastUserIndex].text;
  if (!lastUserText.trim()) {
    throw makeLocalError('The last user message must not be empty.', 'local_invalid_request');
  }

  const systemParts = normalized
    .filter((message) => message.role === 'system' && message.text.trim() !== '')
    .map((message) => message.text);

  const history = [];
  for (let i = 0; i < lastUserIndex; i += 1) {
    const message = normalized[i];
    if (message.role === 'user') {
      history.push({ type: 'user', text: message.text });
    } else if (message.role === 'assistant') {
      history.push({ type: 'model', response: [message.text] });
    }
  }

  return {
    lastUserText,
    history,
    systemFromMessages: systemParts.join('\n\n'),
  };
}

function isAbortError(error, signal) {
  if (signal && signal.aborted) return true;
  if (!error) return false;
  return error.name === 'AbortError' || error.code === 'ABORT_ERR';
}

/**
 * Create a local llama.cpp manager bound to a persistence store.
 *
 * @param {object} [deps]
 * @param {{get:(key:string, fallback:any)=>any, set:(key:string, value:any)=>void}} [deps.store]
 *   Persistence store; defaults to an in-memory store. Config is saved under
 *   the `'localLlama'` key.
 * @param {object} [deps.fsImpl] Filesystem implementation for model path
 *   validation; defaults to Node's `fs`.
 * @param {() => Promise<object>|object} [deps.loadModule] Lazy module loader;
 *   defaults to `() => import('node-llama-cpp')`. Never called at import time.
 * @param {string} [deps.appVersion] App version used as a fallback when the
 *   module does not expose its own version.
 * @param {number} [deps.disposeTimeoutMs] Maximum time to wait for each
 *   resource's `dispose()` during unload; defaults to 15000 ms.
 */
function execFileCapture(execFileImpl, command, args, options) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (error, stdout) => {
      if (settled) return;
      settled = true;
      resolve({
        ok: !error,
        error: error || null,
        stdout: typeof stdout === 'string' ? stdout : '',
      });
    };
    try {
      execFileImpl(command, args, options, done);
    } catch (error) {
      done(error, '');
    }
  });
}

/**
 * Detect an NVIDIA GPU on Windows. Prefers `nvidia-smi` for card/driver
 * details and falls back to the driver libraries (`nvcuda.dll` / `nvml.dll`)
 * present in System32. Exported for unit tests with injectable dependencies.
 *
 * @returns {Promise<{present:boolean, name:string|null, driverVersion:string|null, source:string}>}
 */
async function detectNvidiaGpu({
  platform = process.platform,
  env = process.env,
  execFileImpl = execFile,
  fsImpl = require('fs'),
} = {}) {
  if (platform !== 'win32') {
    return { present: false, name: null, driverVersion: null, source: '' };
  }
  const windowsDir = (env && (env.SystemRoot || env.windir || env.WINDIR)) || 'C:\\Windows';
  const nvidiaSmiCandidates = [
    'nvidia-smi',
    path.win32.join(windowsDir, 'System32', 'nvidia-smi.exe'),
    'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe',
  ];
  for (const command of nvidiaSmiCandidates) {
    const result = await execFileCapture(
      execFileImpl,
      command,
      ['--query-gpu=name,driver_version', '--format=csv,noheader'],
      { timeout: 4000, windowsHide: true, maxBuffer: 64 * 1024 }
    );
    if (!result.ok) continue;
    const firstLine = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (!firstLine) continue;
    const [name, driverVersion] = firstLine.split(',').map((part) => part.trim());
    return {
      present: true,
      name: name || null,
      driverVersion: driverVersion || null,
      source: 'nvidia-smi',
    };
  }
  const system32 = path.win32.join(windowsDir, 'System32');
  for (const dll of ['nvcuda.dll', 'nvml.dll']) {
    try {
      if (
        typeof fsImpl.existsSync === 'function' &&
        fsImpl.existsSync(path.win32.join(system32, dll))
      ) {
        return { present: true, name: null, driverVersion: null, source: dll };
      }
    } catch {
      // Ignore filesystem probe errors and fall through to "not present".
    }
  }
  return { present: false, name: null, driverVersion: null, source: '' };
}

function createLocalLlamaManager({
  store,
  fsImpl,
  loadModule,
  appVersion,
  platform,
  execFileImpl,
  env,
  detectNvidia,
  disposeTimeoutMs,
} = {}) {
  const fsys = fsImpl || require('fs');
  const disposeTimeout =
    typeof disposeTimeoutMs === 'number' && Number.isFinite(disposeTimeoutMs) && disposeTimeoutMs > 0
      ? disposeTimeoutMs
      : DEFAULT_DISPOSE_TIMEOUT_MS;
  const storeImpl = store || createMemoryStore();
  const appVersionText =
    typeof appVersion === 'string' && appVersion.trim() ? appVersion.trim() : '';
  const runtimePlatform = typeof platform === 'string' && platform ? platform : process.platform;
  const runtimeEnv = env && typeof env === 'object' ? env : process.env;
  const runExecFile = typeof execFileImpl === 'function' ? execFileImpl : execFile;
  const detectNvidiaFn =
    typeof detectNvidia === 'function'
      ? detectNvidia
      : () =>
          detectNvidiaGpu({
            platform: runtimePlatform,
            env: runtimeEnv,
            execFileImpl: runExecFile,
            fsImpl: fsys,
          });

  const storedConfig = (() => {
    try {
      return storeImpl.get(CONFIG_KEY, null);
    } catch {
      return null;
    }
  })();

  let config = normalizeConfig(storedConfig || {});
  let lastAvailable = null;
  let loading = false;
  let busy = false;
  let error = null;
  let gpuBackend = null;
  let cudaProbeSucceeded = false;

  let cachedModule = null;
  let llamaRef = null;
  let modelRef = null;
  let contextRef = null;
  let embeddingContextRef = null;
  const activeGenerations = new Set();
  const activeGenerationPromises = new Map();

  function defaultLoadModule() {
    return import('node-llama-cpp');
  }

  async function ensureModule() {
    if (cachedModule) return cachedModule;
    const loader = typeof loadModule === 'function' ? loadModule : defaultLoadModule;
    const loaded = await loader();
    if (!loaded) {
      throw new Error('node-llama-cpp module could not be loaded.');
    }
    const resolved =
      typeof loaded.getLlama === 'function'
        ? loaded
        : loaded.default && typeof loaded.default.getLlama === 'function'
          ? loaded.default
          : loaded;
    cachedModule = resolved;
    return resolved;
  }

  function isLoaded() {
    return Boolean(contextRef && modelRef && llamaRef);
  }

  async function safeDispose(resource, timeoutMs = disposeTimeout) {
    if (!resource || typeof resource.dispose !== 'function') return;
    let timer = null;
    try {
      await Promise.race([
        Promise.resolve().then(() => resource.dispose()),
        new Promise((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          if (timer && typeof timer.unref === 'function') timer.unref();
        }),
      ]);
    } catch {
      // Disposal is best-effort; the resource is released from our refs below.
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Dispose embedding context, context, model and llama in dependency order. */
  async function disposeActive() {
    const embedding = embeddingContextRef;
    embeddingContextRef = null;
    await safeDispose(embedding, disposeTimeout);

    const context = contextRef;
    contextRef = null;
    await safeDispose(context, disposeTimeout);

    const model = modelRef;
    modelRef = null;
    await safeDispose(model, disposeTimeout);

    const llama = llamaRef;
    llamaRef = null;
    await safeDispose(llama, disposeTimeout);
  }

  /** Return a copy of the current normalized configuration. */
  function getConfig() {
    return { ...config };
  }

  /**
   * Merge `patch` onto the current config, normalize it, persist it under
   * `'localLlama'` and return the stored config.
   */
  function saveConfig(patch = {}) {
    config = normalizeConfig(mergeDefined(config, patch));
    storeImpl.set(CONFIG_KEY, { ...config });
    return { ...config };
  }

  /** Snapshot of the manager state for the settings UI / IPC callers. */
  function getStatus() {
    return {
      available: lastAvailable,
      loaded: isLoaded(),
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

  /**
   * Check whether `node-llama-cpp` can be imported without loading a model or
   * native binary.
   *
   * @returns {Promise<{available:boolean, version?:string, error?:string}>}
   */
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

  /**
   * Probe whether the CUDA prebuilt backend can actually be loaded. Used on
   * Windows when node-llama-cpp's system library check misses CUDA (for
   * example when the CUDA runtime is not on PATH but the bundled fallback
   * backend works with the installed NVIDIA driver).
   */
  async function probeCudaBackend(mod) {
    if (cudaProbeSucceeded) return { ok: true };
    if (typeof mod.getLlama !== 'function') {
      return { ok: false, error: 'getLlama export is unavailable.' };
    }
    let llama = null;
    try {
      llama = await mod.getLlama({ gpu: 'cuda', build: 'never' });
      const backend = llama && llama.gpu === false ? 'cpu' : llama && llama.gpu;
      if (backend !== 'cuda') {
        return {
          ok: false,
          error: `CUDA backend loaded but reported "${backend || 'unknown'}" instead of cuda.`,
        };
      }
      cudaProbeSucceeded = true;
      return { ok: true };
    } catch (err) {
      return { ok: false, error: sanitizeError(err, 'CUDA backend probe failed.') };
    } finally {
      await safeDispose(llama);
    }
  }

  /**
   * Query available GPU backends from the module. Maps node-llama-cpp's
   * `false` (CPU) entry to `'cpu'`.
   *
   * @returns {Promise<{available:boolean, gpuTypes:string[], recommended:string|null, error?:string}>}
   */
  async function detectGpu() {
    try {
      const mod = await ensureModule();
      lastAvailable = true;
      if (typeof mod.getLlamaGpuTypes !== 'function') {
        return {
          available: false,
          gpuTypes: [],
          recommended: null,
          error: 'GPU detection is not supported by this node-llama-cpp build.',
        };
      }
      const raw = await mod.getLlamaGpuTypes();
      const gpuTypes = [];
      if (Array.isArray(raw)) {
        for (const entry of raw) {
          const mapped = entry === false ? 'cpu' : entry;
          if (typeof mapped === 'string' && mapped && !gpuTypes.includes(mapped)) {
            gpuTypes.push(mapped);
          }
        }
      }
      let cudaProbeError = '';
      if (!gpuTypes.includes('cuda') && runtimePlatform === 'win32') {
        let nvidia = null;
        try {
          nvidia = await detectNvidiaFn();
        } catch {
          nvidia = null;
        }
        if (nvidia && nvidia.present) {
          const probe = await probeCudaBackend(mod);
          if (probe.ok) {
            // CUDA is usable through the bundled backend even though the
            // system CUDA runtime libraries were not detected by node-llama-cpp.
            gpuTypes.unshift('cuda');
          } else {
            const label = nvidia.name ? ` (${nvidia.name})` : '';
            const reason = String(probe.error || 'unknown error').replace(/\.+$/, '');
            cudaProbeError = `NVIDIA GPU detected${label}, but the CUDA backend could not be loaded: ${reason}. Vulkan or CPU will be used.`;
          }
        }
      }
      const firstGpu = gpuTypes.find((type) => type !== 'cpu');
      const result = {
        available: true,
        gpuTypes,
        recommended: firstGpu || 'cpu',
      };
      if (cudaProbeError) result.error = sanitizeError(cudaProbeError, 'CUDA GPU detection note.');
      return result;
    } catch (err) {
      if (!cachedModule) lastAvailable = false;
      return {
        available: false,
        gpuTypes: [],
        recommended: null,
        error: sanitizeError(err, 'GPU detection failed.'),
      };
    }
  }

  /**
   * Load a GGUF model using the current config merged with `overrides`.
   *
   * The merged config is persisted via `saveConfig()` once path validation
   * passes, so the selected model survives restarts. Any previously loaded
   * context/model/llama is disposed before loading the new model.
   *
   * On failure, partial resources are disposed, `getStatus().loaded` stays
   * false, `getStatus().error` is set to a sanitized message, and an Error is
   * thrown with `code` one of:
   *   - `local_model_not_configured` — no model path
   *   - `local_model_invalid` — path failed validation
   *   - `local_llama_load_failed` — module/GPU/model/context failure
   *
   * Validation errors (`local_model_not_configured` / `local_model_invalid`)
   * are raised before an already-loaded model is touched, so a typo in a new
   * path does not destroy a working model. Failures while loading the new
   * model release the previous model and leave `loaded: false`.
   *
   * @param {object} [overrides] Partial config overrides
   * @returns {Promise<ReturnType<typeof getStatus>>}
   */
  async function loadModel(overrides = {}) {
    if (loading) {
      throw makeLocalError('A local model is already loading.', 'local_busy');
    }

    const merged = normalizeConfig(mergeDefined(config, overrides));
    if (!merged.modelPath) {
      const message = 'No GGUF model file configured.';
      error = message;
      throw makeLocalError(message, 'local_model_not_configured');
    }

    const validation = validateModelPath(merged.modelPath, { fsImpl: fsys });
    if (!validation.ok) {
      const message = validation.error || 'Invalid model path.';
      error = message;
      throw makeLocalError(message, 'local_model_invalid');
    }

    saveConfig(merged);
    loading = true;
    error = null;
    gpuBackend = null;

    try {
      await disposeActive();

      const mod = await ensureModule();
      if (typeof mod.getLlama !== 'function') {
        lastAvailable = false;
        throw new Error('node-llama-cpp is unavailable: getLlama export is missing.');
      }
      lastAvailable = true;

      let effectiveGpu = mapGpuOption(merged.gpu);
      if (effectiveGpu === 'auto' && runtimePlatform === 'win32' && cudaProbeSucceeded) {
        effectiveGpu = 'cuda';
      }
      const llama = await mod.getLlama({
        gpu: effectiveGpu,
        build: 'never',
      });
      llamaRef = llama;
      if (llama && llama.gpu === false) {
        gpuBackend = 'cpu';
      } else if (llama && typeof llama.gpu === 'string' && llama.gpu) {
        gpuBackend = llama.gpu;
      } else {
        gpuBackend = 'cpu';
      }

      try {
        if (llama && typeof llama.getVramState === 'function') {
          await llama.getVramState();
        }
      } catch {
        // VRAM reporting is best-effort.
      }

      const model = await llama.loadModel({
        modelPath: merged.modelPath,
        gpuLayers: mapGpuLayers(merged.gpuLayers),
      });
      modelRef = model;

      const context = await model.createContext({ contextSize: merged.contextSize });
      contextRef = context;

      // Clear before building the snapshot: `finally` runs after the return
      // value is evaluated, so setting this only in `finally` would report
      // `loading: true` on the successful load status.
      loading = false;
      return getStatus();
    } catch (err) {
      await disposeActive();
      gpuBackend = null;
      if (!cachedModule) lastAvailable = false;
      const message = sanitizeError(err, 'Failed to load the local model.');
      error = message;
      throw makeLocalError(message, 'local_llama_load_failed');
    } finally {
      loading = false;
    }
  }

  /**
   * Abort any in-flight generation, wait (bounded) for it to settle, then
   * dispose the loaded context/model/llama and clear busy/error state.
   *
   * @returns {Promise<ReturnType<typeof getStatus>>}
   */
  async function unloadModel() {
    loading = false;
    busy = false;

    // Abort any in-flight generations and wait for them to settle (bounded)
    // before releasing the native resources they are still using.
    for (const controller of activeGenerations) {
      try {
        controller.abort();
      } catch {
        // Aborting a controller is best-effort.
      }
    }
    if (activeGenerationPromises.size > 0) {
      const drainTimeoutMs = Math.min(disposeTimeout, GENERATION_DRAIN_TIMEOUT_MS);
      let drainTimer = null;
      try {
        await Promise.race([
          Promise.allSettled([...activeGenerationPromises.values()]),
          new Promise((resolve) => {
            drainTimer = setTimeout(resolve, drainTimeoutMs);
            if (drainTimer && typeof drainTimer.unref === 'function') drainTimer.unref();
          }),
        ]);
      } finally {
        if (drainTimer) clearTimeout(drainTimer);
      }
    }

    await disposeActive();
    error = null;
    busy = false;
    gpuBackend = null;
    return getStatus();
  }

  /**
   * Generate a chat completion with the loaded model.
   *
   * The model is loaded lazily if needed. A generation is serialized: calling
   * `generate()` while another generation/embedding is running rejects with
   * `code: 'local_busy'`.
   *
   * Aborts (an aborted `signal` or an `AbortError`) are graceful: the result
   * is `{ content, aborted: true, stopReason: 'abort', gpuBackend, modelName }`
   * where `content` is the partial text received so far. The model stays
   * loaded. Other failures throw an Error with a sanitized message and a code
   * (`local_model_not_configured`, `local_model_invalid`,
   * `local_llama_load_failed`, `local_invalid_request`, or
   * `local_generation_failed`).
   *
   * @param {object} [options]
   * @param {string} [options.system] Explicit system prompt (overrides system messages)
   * @param {Array<{role:'user'|'assistant'|'system', content:string|Array}>} options.messages
   * @param {AbortSignal} [options.signal]
   * @param {(chunk:string)=>void} [options.onToken]
   * @param {number} [options.maxTokens]
   * @param {number} [options.temperature]
   * @returns {Promise<{content:string, gpuBackend:string|null, modelName:string, aborted?:boolean, stopReason?:string}>}
   */
  async function generate({ system, messages, signal, onToken, maxTokens, temperature } = {}) {
    if (busy) {
      throw makeLocalError('A local generation is already in progress.', 'local_busy');
    }
    const parsed = parseChatMessages(messages);
    busy = true;
    let session = null;

    // Internal abort controller so unloadModel() can abort an in-flight
    // generation; a caller-supplied signal is bridged onto it.
    const internalController = new AbortController();
    const internalSignal = internalController.signal;
    const onCallerAbort = () => {
      if (!internalSignal.aborted) internalController.abort();
    };
    if (signal) {
      if (signal.aborted) {
        onCallerAbort();
      } else if (typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }
    activeGenerations.add(internalController);
    let settleGeneration;
    const generationSettled = new Promise((resolve) => {
      settleGeneration = resolve;
    });
    activeGenerationPromises.set(internalController, generationSettled);

    try {
      if (!isLoaded()) {
        if (!config.modelPath) {
          const message = 'No local model file configured. Select a GGUF model first.';
          error = message;
          throw makeLocalError(message, 'local_model_not_configured');
        }
        await loadModel();
      }

      const mod = await ensureModule();
      if (!mod || typeof mod.LlamaChatSession !== 'function') {
        throw new Error('node-llama-cpp does not expose LlamaChatSession.');
      }
      if (!contextRef || typeof contextRef.getSequence !== 'function') {
        throw new Error('The local model context is not ready.');
      }

      let systemPrompt = typeof system === 'string' ? system.trim() : '';
      if (!systemPrompt) systemPrompt = parsed.systemFromMessages;

      const sessionOptions = { contextSequence: contextRef.getSequence() };
      if (systemPrompt) sessionOptions.systemPrompt = systemPrompt;

      session = new mod.LlamaChatSession(sessionOptions);
      if (parsed.history.length > 0 && typeof session.setChatHistory === 'function') {
        session.setChatHistory(parsed.history);
      }

      const effective = normalizeConfig({
        ...config,
        maxTokens: maxTokens === undefined ? config.maxTokens : maxTokens,
        temperature: temperature === undefined ? config.temperature : temperature,
      });

      let partial = '';
      const onTextChunk = (chunk) => {
        if (typeof chunk === 'string') partial += chunk;
        if (typeof onToken === 'function') onToken(chunk);
      };

      const promptOptions = {
        maxTokens: effective.maxTokens,
        temperature: effective.temperature,
        signal: internalSignal,
        onTextChunk,
        stopOnAbortSignal: true,
      };

      let responseText;
      try {
        responseText = await session.prompt(parsed.lastUserText, promptOptions);
      } catch (err) {
        if (isAbortError(err, internalSignal)) {
          return {
            content: partial,
            aborted: true,
            stopReason: 'abort',
            gpuBackend: gpuBackend || null,
            modelName: modelNameFromPath(config.modelPath),
          };
        }
        throw err;
      }

      const content = typeof responseText === 'string' ? responseText : String(responseText ?? '');
      if (internalSignal.aborted) {
        return {
          content: content || partial,
          aborted: true,
          stopReason: 'abort',
          gpuBackend: gpuBackend || null,
          modelName: modelNameFromPath(config.modelPath),
        };
      }

      error = null;
      return {
        content,
        gpuBackend: gpuBackend || null,
        modelName: modelNameFromPath(config.modelPath),
      };
    } catch (err) {
      if (err && typeof err.code === 'string' && err.code.startsWith('local_')) {
        throw err;
      }
      const message = sanitizeError(err, 'Local generation failed.');
      error = message;
      throw makeLocalError(message, 'local_generation_failed');
    } finally {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onCallerAbort);
      }
      if (session) {
        try {
          if (typeof session.dispose === 'function') {
            await session.dispose({ disposeSequence: true });
          }
        } catch {
          // Session disposal is best-effort.
        }
      }
      activeGenerations.delete(internalController);
      activeGenerationPromises.delete(internalController);
      busy = false;
      settleGeneration();
    }
  }

  /**
   * Compute local embeddings for a list of texts using the loaded model's
   * embedding context (created lazily and cached until the model changes).
   *
   * @param {string[]} texts
   * @returns {Promise<number[][]>} plain arrays of vector components
   */
  async function embed(texts) {
    if (busy) {
      throw makeLocalError('A local generation is already in progress.', 'local_busy');
    }
    if (!Array.isArray(texts)) {
      throw makeLocalError('embed() expects an array of texts.', 'local_invalid_request');
    }
    if (texts.length === 0) return [];

    busy = true;
    try {
      if (!isLoaded()) {
        if (!config.modelPath) {
          const message = 'No local model file configured. Select a GGUF model first.';
          error = message;
          throw makeLocalError(message, 'local_model_not_configured');
        }
        await loadModel();
      }

      if (!embeddingContextRef) {
        if (!modelRef || typeof modelRef.createEmbeddingContext !== 'function') {
          throw new Error('The loaded model does not support embeddings.');
        }
        embeddingContextRef = await modelRef.createEmbeddingContext({ contextSize: 'auto' });
      }

      const vectors = [];
      for (const text of texts) {
        const input = String(text ?? '').slice(0, EMBED_TEXT_MAX_CHARS);
        const embedding = await embeddingContextRef.getEmbeddingFor(input);
        const vector = embedding && embedding.vector ? embedding.vector : embedding;
        if (!vector || typeof vector.length !== 'number') {
          throw new Error('Embedding vector was empty or invalid.');
        }
        vectors.push(Array.from(vector, (component) => Number(component)));
      }
      return vectors;
    } catch (err) {
      if (err && typeof err.code === 'string' && err.code.startsWith('local_')) {
        throw err;
      }
      const message = sanitizeError(err, 'Local embedding failed.');
      error = message;
      throw makeLocalError(message, 'local_embedding_failed');
    } finally {
      busy = false;
    }
  }

  /** Unload the model and dispose all native resources. */
  async function dispose() {
    return unloadModel();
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
  };
}

module.exports = {
  DEFAULT_LOCAL_LLAMA_CONFIG,
  GPU_MODES,
  normalizeConfig,
  validateModelPath,
  mapGpuOption,
  mapGpuLayers,
  detectNvidiaGpu,
  createLocalLlamaManager,
};

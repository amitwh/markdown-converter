/**
 * Local Models dialog (v5) — CAMS2 modal for the built-in local GGUF engine
 * (`node-llama-cpp`) and discovery of local OpenAI-compatible servers.
 *
 * The host supplies an `invoke(channel, payload)` adapter for the
 * `local-llama:*` IPC channels, an optional `onUse(selection)` callback that
 * applies a chosen model/server to the AI Assistant settings, and an optional
 * `notify(message, type)` toast hook.
 *
 * All dynamic values (model names, server labels, URLs, errors) are written
 * with textContent; only the static shell uses innerHTML.
 *
 * @module local-models-dialog
 */

const DEFAULT_CONFIG = Object.freeze({
  modelPath: '',
  gpu: 'auto',
  gpuLayers: 'auto',
  contextSize: 4096,
  maxTokens: 1024,
  temperature: 0.7,
});

const GPU_MODES = Object.freeze(['auto', 'metal', 'cuda', 'vulkan', 'cpu']);

const GPU_MODE_LABELS = Object.freeze({
  auto: 'Auto',
  metal: 'Metal',
  cuda: 'CUDA',
  vulkan: 'Vulkan',
  cpu: 'CPU',
});

const CONTEXT_SIZE_MIN = 512;
const CONTEXT_SIZE_MAX = 131072;
const MAX_TOKENS_MIN = 64;
const MAX_TOKENS_MAX = 8192;
const TEMPERATURE_MIN = 0;
const TEMPERATURE_MAX = 2;
const GPU_LAYERS_MIN = 0;
const GPU_LAYERS_MAX = 999;
const MAX_SERVER_MODELS_SHOWN = 5;

const NO_USE_TARGET_BUILTIN_MESSAGE =
  'Model saved. Select the Local GGUF provider in AI Assistant settings.';
const EMPTY_SERVERS_MESSAGE =
  'No local servers found on common ports (8080, 11434, 1234, 1337, 5001, 8000). Start one and scan again.';

let modalEl = null;
let modalManager = null;
let els = null;
let currentDeps = null;

const state = {
  open: false,
  settled: true,
  resolve: null,
  session: 0,
  busy: false,
  detecting: false,
  used: false,
};

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  return {
    invoke:
      typeof safe.invoke === 'function'
        ? safe.invoke
        : () => Promise.reject(new Error('Local model IPC is unavailable.')),
    onUse: typeof safe.onUse === 'function' ? safe.onUse : null,
    notify: typeof safe.notify === 'function' ? safe.notify : null,
  };
}

function isCurrent(session) {
  return Boolean(state.open && session === state.session);
}

function isThenable(value) {
  return Boolean(value && typeof value.then === 'function');
}

function normalizeText(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 300) : fallback;
}

function sanitizeError(value, fallback) {
  let raw = value;
  if (raw && typeof raw === 'object' && typeof raw.message === 'string') raw = raw.message;
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 300) : fallback;
}

function notifyBestEffort(message, type) {
  if (!currentDeps || typeof currentDeps.notify !== 'function') return;
  try {
    const result = currentDeps.notify(message, type);
    if (isThenable(result)) Promise.resolve(result).catch(() => {});
  } catch {
    // Notifications are best-effort only.
  }
}

async function callInvoke(channel, payload) {
  if (!currentDeps || typeof currentDeps.invoke !== 'function') {
    throw new Error('Local model IPC is unavailable.');
  }
  return currentDeps.invoke(channel, payload);
}

function modelNameFromPath(value) {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\\/g, '/').trim();
  if (!normalized) return '';
  const parts = normalized.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

function formatConfigNumber(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const trimmed = value.trim();
    if (Number.isFinite(Number(trimmed))) return trimmed;
  }
  return String(fallback);
}

function formatGpuLayers(value) {
  if (value === 'auto' || value === 'max') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.round(value));
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === 'auto' || trimmed === 'max') return trimmed;
    if (/^\d+$/.test(trimmed)) return trimmed;
  }
  return 'auto';
}

function mapServerProvider(id) {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (key === 'ollama') return 'ollama';
  if (key === 'lmstudio') return 'lmstudio';
  return 'openai-compatible';
}

function normalizeServer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = normalizeText(raw.id, '');
  const baseUrl = normalizeText(raw.baseUrl, '');
  if (!baseUrl) return null;
  const label = normalizeText(raw.label, '') || id || 'Local server';
  const models = [];
  if (Array.isArray(raw.models)) {
    for (const entry of raw.models) {
      const name = normalizeText(entry, '');
      if (name && !models.includes(name)) models.push(name);
    }
  }
  return { id, label, baseUrl, models, provider: mapServerProvider(id) };
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'local-models-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'local-models-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large local-models-dialog-content">
      <div class="modal-header">
        <h3 id="local-models-title">Local Models (GGUF)</h3>
        <button type="button" class="modal-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="local-models-status" data-role="status" role="status" aria-live="polite"></div>

        <div class="export-section local-models-section">
          <h4 class="local-models-section-title">Built-in engine &amp; hardware</h4>
          <p class="local-models-availability" data-role="availability">Checking built-in engine…</p>
          <dl class="local-models-engine-list">
            <div class="local-models-engine-row">
              <dt>Detected GPU types</dt>
              <dd data-role="gpu-types">—</dd>
            </div>
            <div class="local-models-engine-row">
              <dt>Recommended backend</dt>
              <dd data-role="gpu-recommended">—</dd>
            </div>
            <div class="local-models-engine-row">
              <dt>Platform</dt>
              <dd data-role="platform">—</dd>
            </div>
          </dl>
          <p class="local-models-gpu-error hidden" data-role="gpu-error"></p>
          <p class="local-models-note">GPU acceleration uses Vulkan / CUDA / Metal builds bundled with node-llama-cpp. CPU fallback always works; OpenCL is not a first-class llama.cpp backend.</p>
          <div class="local-models-actions">
            <button type="button" class="btn btn-secondary" data-role="detect">Refresh hardware</button>
          </div>
        </div>

        <div class="export-section local-models-section">
          <h4 class="local-models-section-title">GGUF model</h4>
          <div class="form-row local-models-field-row">
            <label for="local-models-model-path">Model file (.gguf)</label>
            <div class="local-models-path-row">
              <input type="text" id="local-models-model-path" data-role="model-path" placeholder="/path/to/model.gguf" autocomplete="off" spellcheck="false" />
              <button type="button" class="btn btn-secondary" data-role="browse">Browse…</button>
            </div>
          </div>
          <div class="form-row local-models-field-row">
            <label for="local-models-gpu">GPU backend</label>
            <select id="local-models-gpu" data-role="gpu"></select>
          </div>
          <div class="form-row local-models-field-row">
            <label for="local-models-gpu-layers">GPU layers</label>
            <input type="text" id="local-models-gpu-layers" data-role="gpu-layers" placeholder="auto / max / 0-999" autocomplete="off" />
          </div>
          <div class="form-row local-models-field-row">
            <label for="local-models-context-size">Context size</label>
            <input type="number" id="local-models-context-size" data-role="context-size" min="512" max="131072" step="1" />
          </div>
          <div class="form-row local-models-field-row">
            <label for="local-models-max-tokens">Max tokens</label>
            <input type="number" id="local-models-max-tokens" data-role="max-tokens" min="64" max="8192" step="1" />
          </div>
          <div class="form-row local-models-field-row">
            <label for="local-models-temperature">Temperature</label>
            <input type="number" id="local-models-temperature" data-role="temperature" min="0" max="2" step="0.1" />
          </div>
          <p class="local-models-loaded" data-role="loaded-status">No model loaded.</p>
          <div class="local-models-actions">
            <button type="button" class="btn btn-secondary" data-role="save-config">Save settings</button>
            <button type="button" class="btn btn-primary" data-role="load">Load model</button>
            <button type="button" class="btn btn-secondary" data-role="unload">Unload</button>
            <button type="button" class="btn btn-secondary" data-role="use-builtin">Use in AI Assistant</button>
          </div>
        </div>

        <div class="export-section local-models-section">
          <h4 class="local-models-section-title">Local servers</h4>
          <p class="local-models-note">Discover local servers on common ports (LM Studio, Ollama, llama.cpp, Jan, KoboldCpp, vLLM).</p>
          <div class="local-models-actions">
            <button type="button" class="btn btn-secondary" data-role="scan">Scan local servers</button>
          </div>
          <div class="local-models-servers" data-role="servers"></div>
          <p class="local-models-hint">External or remote servers can be added manually in AI Assistant settings.</p>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-role="close" data-close>Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    status: modalEl.querySelector('[data-role="status"]'),
    availability: modalEl.querySelector('[data-role="availability"]'),
    gpuTypes: modalEl.querySelector('[data-role="gpu-types"]'),
    gpuRecommended: modalEl.querySelector('[data-role="gpu-recommended"]'),
    platform: modalEl.querySelector('[data-role="platform"]'),
    gpuError: modalEl.querySelector('[data-role="gpu-error"]'),
    detect: modalEl.querySelector('[data-role="detect"]'),
    modelPath: modalEl.querySelector('[data-role="model-path"]'),
    browse: modalEl.querySelector('[data-role="browse"]'),
    gpu: modalEl.querySelector('[data-role="gpu"]'),
    gpuLayers: modalEl.querySelector('[data-role="gpu-layers"]'),
    contextSize: modalEl.querySelector('[data-role="context-size"]'),
    maxTokens: modalEl.querySelector('[data-role="max-tokens"]'),
    temperature: modalEl.querySelector('[data-role="temperature"]'),
    loaded: modalEl.querySelector('[data-role="loaded-status"]'),
    saveConfig: modalEl.querySelector('[data-role="save-config"]'),
    load: modalEl.querySelector('[data-role="load"]'),
    unload: modalEl.querySelector('[data-role="unload"]'),
    useBuiltin: modalEl.querySelector('[data-role="use-builtin"]'),
    scan: modalEl.querySelector('[data-role="scan"]'),
    servers: modalEl.querySelector('[data-role="servers"]'),
  };

  els.controls = [
    els.modelPath,
    els.gpu,
    els.gpuLayers,
    els.contextSize,
    els.maxTokens,
    els.temperature,
  ];
  els.buttons = [
    els.detect,
    els.browse,
    els.saveConfig,
    els.load,
    els.unload,
    els.useBuiltin,
    els.scan,
  ];

  els.detect.addEventListener('click', handleDetectRefresh);
  els.browse.addEventListener('click', handleBrowse);
  els.saveConfig.addEventListener('click', handleSaveConfig);
  els.load.addEventListener('click', handleLoad);
  els.unload.addEventListener('click', handleUnload);
  els.useBuiltin.addEventListener('click', handleUseBuiltin);
  els.scan.addEventListener('click', handleScan);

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

function showStatus(message, type = 'info') {
  if (!els || !els.status) return;
  const kind = type === 'error' || type === 'success' ? type : 'info';
  els.status.textContent = typeof message === 'string' ? message : '';
  els.status.classList.remove(
    'local-models-status--info',
    'local-models-status--success',
    'local-models-status--error'
  );
  els.status.classList.add(`local-models-status--${kind}`);
}

function clearStatus() {
  if (!els || !els.status) return;
  els.status.textContent = '';
  els.status.classList.remove(
    'local-models-status--info',
    'local-models-status--success',
    'local-models-status--error'
  );
}

function reportError(message, type = 'error') {
  const text = sanitizeError(message, 'Unexpected local model error.');
  showStatus(text, type);
  notifyBestEffort(text, type);
}

function reportSuccess(message) {
  showStatus(message, 'success');
  notifyBestEffort(message, 'success');
}

function setBusy(value) {
  state.busy = value === true;
  if (!els) return;
  for (const control of els.controls) control.disabled = state.busy;
  for (const button of els.buttons) button.disabled = state.busy;
  if (!state.busy && els.detect) els.detect.disabled = state.detecting === true;
  if (modalEl) {
    for (const button of modalEl.querySelectorAll('[data-role="use-server"]')) {
      button.disabled = state.busy;
    }
  }
}

function populateGpuOptions(gpuTypes = [], recommended = null, selected = 'auto') {
  if (!els || !els.gpu) return;
  const current = GPU_MODES.includes(selected) ? selected : 'auto';
  const detected = new Set(
    (Array.isArray(gpuTypes) ? gpuTypes : []).map((entry) => String(entry).toLowerCase())
  );
  els.gpu.textContent = '';
  for (const mode of GPU_MODES) {
    const option = document.createElement('option');
    option.value = mode;
    if (mode === 'auto') {
      option.textContent = recommended
        ? `Auto (recommended: ${recommended})`
        : GPU_MODE_LABELS.auto;
    } else if (mode === 'cpu') {
      option.textContent = detected.has('cpu') ? 'CPU (available)' : 'CPU (fallback)';
    } else {
      const label = GPU_MODE_LABELS[mode];
      option.textContent = detected.has(mode) ? `${label} (available)` : `${label} (not detected)`;
    }
    els.gpu.appendChild(option);
  }
  els.gpu.value = current;
}

function renderLoaded(status) {
  if (!els || !els.loaded) return;
  if (!status || typeof status !== 'object') {
    els.loaded.textContent = 'No model loaded.';
    els.loaded.classList.remove('local-models-loaded--active');
    return;
  }
  if (status.loaded) {
    const name =
      normalizeText(status.modelName, '') || modelNameFromPath(status.modelPath) || 'model';
    const backend = normalizeText(status.gpuBackend, '') || 'cpu';
    const contextSize = Number.isFinite(Number(status.contextSize))
      ? Number(status.contextSize)
      : '—';
    els.loaded.textContent = `Loaded ${name} on ${backend} (context ${contextSize})`;
    els.loaded.classList.add('local-models-loaded--active');
    return;
  }
  els.loaded.classList.remove('local-models-loaded--active');
  if (status.loading) {
    els.loaded.textContent = 'Loading model…';
    return;
  }
  const error = sanitizeError(status.error, '');
  if (error) {
    els.loaded.textContent = `No model loaded. Last error: ${error}`;
    return;
  }
  els.loaded.textContent = 'No model loaded.';
}

function applyConfig(config) {
  if (!els) return;
  const source = config && typeof config === 'object' ? config : {};
  els.modelPath.value =
    typeof source.modelPath === 'string' ? source.modelPath : DEFAULT_CONFIG.modelPath;
  const gpu = GPU_MODES.includes(source.gpu) ? source.gpu : DEFAULT_CONFIG.gpu;
  if (!els.gpu.querySelector(`option[value="${gpu}"]`)) {
    populateGpuOptions([], null, gpu);
  }
  els.gpu.value = gpu;
  els.gpuLayers.value = formatGpuLayers(source.gpuLayers);
  els.contextSize.value = formatConfigNumber(source.contextSize, DEFAULT_CONFIG.contextSize);
  els.maxTokens.value = formatConfigNumber(source.maxTokens, DEFAULT_CONFIG.maxTokens);
  els.temperature.value = formatConfigNumber(source.temperature, DEFAULT_CONFIG.temperature);
}

function resetView() {
  clearStatus();
  if (els && els.servers) els.servers.textContent = '';
  els.availability.textContent = 'Checking built-in engine…';
  els.availability.classList.remove('local-models-availability--error');
  els.gpuTypes.textContent = '—';
  els.gpuRecommended.textContent = '—';
  els.platform.textContent = '—';
  els.gpuError.textContent = '';
  els.gpuError.classList.add('hidden');
  populateGpuOptions([], null, 'auto');
  els.modelPath.value = DEFAULT_CONFIG.modelPath;
  els.gpu.value = DEFAULT_CONFIG.gpu;
  els.gpuLayers.value = DEFAULT_CONFIG.gpuLayers;
  els.contextSize.value = String(DEFAULT_CONFIG.contextSize);
  els.maxTokens.value = String(DEFAULT_CONFIG.maxTokens);
  els.temperature.value = String(DEFAULT_CONFIG.temperature);
  renderLoaded(null);
}

function applyDetectResult(result) {
  if (!els) return;
  const data = result && typeof result === 'object' ? result : {};
  const availability =
    data.availability && typeof data.availability === 'object' ? data.availability : {};
  const gpu = data.gpu && typeof data.gpu === 'object' ? data.gpu : {};

  if (availability.available) {
    const version = normalizeText(availability.version, '');
    els.availability.textContent = `Built-in engine ready — node-llama-cpp${
      version ? ` ${version}` : ''
    }`;
    els.availability.classList.remove('local-models-availability--error');
  } else {
    const reason = normalizeText(availability.error, '') || 'node-llama-cpp is not available.';
    els.availability.textContent = `Built-in engine unavailable — ${reason}`;
    els.availability.classList.add('local-models-availability--error');
  }

  const types = [];
  const rawTypes = Array.isArray(gpu.gpuTypes) ? gpu.gpuTypes : [];
  for (const entry of rawTypes) {
    const type = normalizeText(entry, '');
    if (type && !types.includes(type)) types.push(type);
  }
  const recommended = normalizeText(gpu.recommended, '');
  els.gpuTypes.textContent = types.length ? types.join(', ') : 'None detected';
  els.gpuRecommended.textContent = recommended || 'Auto';
  els.platform.textContent = `${normalizeText(data.platform, '') || 'unknown'} / ${
    normalizeText(data.arch, '') || 'unknown'
  }`;
  const gpuError = sanitizeError(gpu.error, '');
  if (gpuError) {
    els.gpuError.textContent = gpuError;
    els.gpuError.classList.remove('hidden');
  } else {
    els.gpuError.textContent = '';
    els.gpuError.classList.add('hidden');
  }
  populateGpuOptions(types, recommended || null, els.gpu.value || 'auto');
}

function applyDetectError(message) {
  if (!els) return;
  els.availability.textContent = `Built-in engine unavailable — ${message}`;
  els.availability.classList.add('local-models-availability--error');
  els.gpuTypes.textContent = 'None detected';
  els.gpuRecommended.textContent = 'Auto';
  els.platform.textContent = 'unknown / unknown';
  els.gpuError.textContent = '';
  els.gpuError.classList.add('hidden');
  populateGpuOptions([], null, els.gpu.value || 'auto');
}

async function detectHardware(session, { refresh = false } = {}) {
  state.detecting = true;
  if (els) els.detect.disabled = true;
  try {
    const result = await callInvoke('local-llama:detect');
    if (!isCurrent(session)) return;
    applyDetectResult(result);
    if (refresh) reportSuccess('Hardware detection refreshed.');
  } catch (error) {
    if (!isCurrent(session)) return;
    const message = sanitizeError(error && error.message, 'Could not detect local hardware.');
    applyDetectError(message);
    reportError(`Could not detect local hardware: ${message}`, 'error');
  } finally {
    if (isCurrent(session)) {
      state.detecting = false;
      if (els) els.detect.disabled = state.busy;
    }
  }
}

async function loadStatus(session) {
  try {
    const status = await callInvoke('local-llama:status');
    if (!isCurrent(session)) return;
    if (!status || typeof status !== 'object') {
      renderLoaded(null);
      return;
    }
    if (status.config && typeof status.config === 'object') applyConfig(status.config);
    renderLoaded(status);
    if (!status.loaded && typeof status.error === 'string' && status.error.trim()) {
      showStatus(sanitizeError(status.error, 'Local model error.'), 'error');
    }
  } catch (error) {
    if (!isCurrent(session)) return;
    const message = sanitizeError(error && error.message, 'Could not load local model status.');
    reportError(`Could not load local model status: ${message}`, 'error');
  }
}

function parseIntegerInput(raw) {
  if (typeof raw !== 'string') return NaN;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return NaN;
  return Number(trimmed);
}

function validateForm({ requireModelPath }) {
  if (!els) return { ok: false, message: 'The dialog is not ready.' };
  const modelPath = els.modelPath.value.trim();
  if (!modelPath) {
    if (requireModelPath) return { ok: false, message: 'Model path is required.' };
  } else if (!/\.gguf$/i.test(modelPath)) {
    return { ok: false, message: 'Model path must end with .gguf.' };
  }

  const gpu = els.gpu.value;
  if (!GPU_MODES.includes(gpu)) {
    return { ok: false, message: 'Choose a valid GPU backend.' };
  }

  const gpuLayersRaw = els.gpuLayers.value.trim();
  const gpuLayersLower = gpuLayersRaw.toLowerCase();
  let gpuLayers;
  if (gpuLayersLower === 'auto' || gpuLayersLower === 'max') {
    gpuLayers = gpuLayersLower;
  } else {
    const parsed = parseIntegerInput(gpuLayersRaw);
    if (!Number.isInteger(parsed) || parsed < GPU_LAYERS_MIN || parsed > GPU_LAYERS_MAX) {
      return {
        ok: false,
        message: `GPU layers must be auto, max, or an integer between ${GPU_LAYERS_MIN} and ${GPU_LAYERS_MAX}.`,
      };
    }
    gpuLayers = parsed;
  }

  const contextSize = parseIntegerInput(els.contextSize.value);
  if (
    !Number.isInteger(contextSize) ||
    contextSize < CONTEXT_SIZE_MIN ||
    contextSize > CONTEXT_SIZE_MAX
  ) {
    return {
      ok: false,
      message: `Context size must be a whole number between ${CONTEXT_SIZE_MIN} and ${CONTEXT_SIZE_MAX}.`,
    };
  }

  const maxTokens = parseIntegerInput(els.maxTokens.value);
  if (
    !Number.isInteger(maxTokens) ||
    maxTokens < MAX_TOKENS_MIN ||
    maxTokens > MAX_TOKENS_MAX
  ) {
    return {
      ok: false,
      message: `Max tokens must be a whole number between ${MAX_TOKENS_MIN} and ${MAX_TOKENS_MAX}.`,
    };
  }

  const temperatureRaw = els.temperature.value.trim();
  const temperature = Number(temperatureRaw);
  if (
    temperatureRaw === '' ||
    !Number.isFinite(temperature) ||
    temperature < TEMPERATURE_MIN ||
    temperature > TEMPERATURE_MAX
  ) {
    return {
      ok: false,
      message: `Temperature must be a number between ${TEMPERATURE_MIN} and ${TEMPERATURE_MAX}.`,
    };
  }

  return {
    ok: true,
    patch: { modelPath, gpu, gpuLayers, contextSize, maxTokens, temperature },
  };
}

async function applySelection(selection) {
  const session = state.session;
  if (!currentDeps || typeof currentDeps.onUse !== 'function') return false;
  try {
    const result = currentDeps.onUse(selection);
    if (isThenable(result)) await result;
  } catch (error) {
    if (isCurrent(session)) {
      reportError(sanitizeError(error && error.message, 'Could not apply the selection.'), 'error');
    }
    return false;
  }
  if (!isCurrent(session)) return false;
  state.used = true;
  if (modalManager && modalManager.isOpen()) modalManager.close();
  else handleModalClose();
  return true;
}

async function handleDetectRefresh() {
  if (state.busy || state.detecting) return;
  const session = state.session;
  showStatus('Detecting hardware…', 'info');
  await detectHardware(session, { refresh: true });
}

async function handleBrowse() {
  if (state.busy) return;
  const session = state.session;
  try {
    const result = await callInvoke('local-llama:browse-model');
    if (!isCurrent(session)) return;
    if (!result || result.canceled) return;
    const chosen = typeof result.path === 'string' ? result.path.trim() : '';
    if (chosen) els.modelPath.value = chosen;
  } catch (error) {
    if (!isCurrent(session)) return;
    const message = sanitizeError(error && error.message, 'Could not open the model picker.');
    reportError(`Could not open the model picker: ${message}`, 'error');
  }
}

async function handleSaveConfig() {
  if (state.busy) return;
  const validation = validateForm({ requireModelPath: false });
  if (!validation.ok) {
    reportError(validation.message, 'error');
    return;
  }
  const session = state.session;
  setBusy(true);
  try {
    const result = await callInvoke('local-llama:save-config', validation.patch);
    if (!isCurrent(session)) return;
    if (result && result.success === false) {
      const message = sanitizeError(result.error, 'Could not save settings.');
      const code = normalizeText(result.code, '');
      reportError(`Could not save settings: ${message}${code ? ` (${code})` : ''}`, 'error');
      return;
    }
    reportSuccess('Settings saved.');
  } catch (error) {
    if (!isCurrent(session)) return;
    const message = sanitizeError(error && error.message, 'Could not save settings.');
    reportError(`Could not save settings: ${message}`, 'error');
  } finally {
    if (isCurrent(session)) setBusy(false);
  }
}

async function handleLoad() {
  if (state.busy) return;
  const validation = validateForm({ requireModelPath: true });
  if (!validation.ok) {
    reportError(validation.message, 'error');
    return;
  }
  const session = state.session;
  const patch = validation.patch;
  const fallbackName = modelNameFromPath(patch.modelPath) || 'model';
  setBusy(true);
  showStatus(`Loading ${fallbackName}… (large models take a while)`, 'info');
  try {
    const result = await callInvoke('local-llama:load', patch);
    if (!isCurrent(session)) return;
    if (!result || result.success === false) {
      const message = sanitizeError(
        result && result.error,
        'Could not load the local model.'
      );
      const code = result && typeof result.code === 'string' ? result.code.trim() : '';
      if (result && result.status && typeof result.status === 'object') {
        renderLoaded(result.status);
      }
      reportError(`Model load failed: ${message}${code ? ` (${code})` : ''}`, 'error');
      return;
    }
    const status = result.status && typeof result.status === 'object' ? result.status : {};
    const name = normalizeText(status.modelName, '') || fallbackName;
    const backend = normalizeText(status.gpuBackend, '') || patch.gpu || 'cpu';
    const contextSize = Number.isFinite(Number(status.contextSize))
      ? Number(status.contextSize)
      : patch.contextSize;
    renderLoaded({ ...status, loaded: true, modelName: name, gpuBackend: backend, contextSize });
    const summary = `Loaded ${name} on ${backend} (context ${contextSize})`;
    reportSuccess(summary);
  } catch (error) {
    if (!isCurrent(session)) return;
    const message = sanitizeError(error && error.message, 'Could not load the local model.');
    reportError(`Model load failed: ${message}`, 'error');
  } finally {
    if (isCurrent(session)) setBusy(false);
  }
}

async function handleUnload() {
  if (state.busy) return;
  const session = state.session;
  setBusy(true);
  try {
    const result = await callInvoke('local-llama:unload');
    if (!isCurrent(session)) return;
    if (result && result.success === false) {
      const message = sanitizeError(result.error, 'Could not unload the model.');
      reportError(`Could not unload the model: ${message}`, 'error');
      return;
    }
    const status =
      result && result.status && typeof result.status === 'object'
        ? result.status
        : { loaded: false };
    renderLoaded(status);
    reportSuccess('Model unloaded.');
  } catch (error) {
    if (!isCurrent(session)) return;
    const message = sanitizeError(error && error.message, 'Could not unload the model.');
    reportError(`Could not unload the model: ${message}`, 'error');
  } finally {
    if (isCurrent(session)) setBusy(false);
  }
}

async function handleUseBuiltin() {
  if (state.busy) return;
  const validation = validateForm({ requireModelPath: true });
  if (!validation.ok) {
    reportError(validation.message, 'error');
    return;
  }
  const session = state.session;
  const patch = validation.patch;
  setBusy(true);
  try {
    const result = await callInvoke('local-llama:save-config', patch);
    if (!isCurrent(session)) return;
    if (result && result.success === false) {
      const message = sanitizeError(result.error, 'Could not save settings.');
      const code = normalizeText(result.code, '');
      reportError(`Could not save settings: ${message}${code ? ` (${code})` : ''}`, 'error');
      return;
    }
    if (currentDeps && typeof currentDeps.onUse === 'function') {
      await applySelection({ provider: 'local-gguf', model: patch.modelPath, baseUrl: '' });
      return;
    }
    showStatus(NO_USE_TARGET_BUILTIN_MESSAGE, 'info');
    notifyBestEffort(NO_USE_TARGET_BUILTIN_MESSAGE, 'info');
  } catch (error) {
    if (!isCurrent(session)) return;
    const message = sanitizeError(error && error.message, 'Could not save settings.');
    reportError(`Could not save settings: ${message}`, 'error');
  } finally {
    if (isCurrent(session)) setBusy(false);
  }
}

function renderServers(rawServers) {
  if (!els || !els.servers) return 0;
  els.servers.textContent = '';
  const servers = [];
  if (Array.isArray(rawServers)) {
    for (const raw of rawServers) {
      const server = normalizeServer(raw);
      if (server) servers.push(server);
    }
  }
  if (servers.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'local-models-empty';
    empty.textContent = EMPTY_SERVERS_MESSAGE;
    els.servers.appendChild(empty);
    return 0;
  }

  for (const server of servers) {
    const card = document.createElement('div');
    card.className = 'local-models-server';
    card.dataset.serverId = server.id;

    const header = document.createElement('div');
    header.className = 'local-models-server-header';
    const label = document.createElement('span');
    label.className = 'local-models-server-label';
    label.textContent = server.label;
    const count = document.createElement('span');
    count.className = 'local-models-server-count';
    count.textContent = `${server.models.length} model${server.models.length === 1 ? '' : 's'}`;
    header.appendChild(label);
    header.appendChild(count);

    const url = document.createElement('div');
    url.className = 'local-models-server-url';
    url.textContent = server.baseUrl;

    const models = document.createElement('div');
    models.className = 'local-models-server-models';
    const shown = server.models.slice(0, MAX_SERVER_MODELS_SHOWN);
    if (shown.length) {
      const remaining = server.models.length - shown.length;
      models.textContent = `${shown.join(', ')}${remaining > 0 ? ` +${remaining} more` : ''}`;
    } else {
      models.textContent = 'No models reported';
    }

    const actions = document.createElement('div');
    actions.className = 'local-models-server-actions';
    const useButton = document.createElement('button');
    useButton.type = 'button';
    useButton.className = 'btn btn-secondary';
    useButton.setAttribute('data-role', 'use-server');
    useButton.dataset.serverId = server.id;
    useButton.dataset.provider = server.provider;
    useButton.dataset.baseUrl = server.baseUrl;
    useButton.dataset.model = server.models[0] || '';
    useButton.dataset.serverLabel = server.label;
    useButton.textContent = 'Use';
    useButton.addEventListener('click', () => handleUseServer(server));
    actions.appendChild(useButton);

    card.appendChild(header);
    card.appendChild(url);
    card.appendChild(models);
    card.appendChild(actions);
    els.servers.appendChild(card);
  }
  return servers.length;
}

async function handleUseServer(server) {
  if (state.busy || !server) return;
  if (currentDeps && typeof currentDeps.onUse === 'function') {
    await applySelection({
      provider: server.provider,
      model: server.models[0] || '',
      baseUrl: server.baseUrl,
    });
    return;
  }
  const message = `Server "${server.label}" (${server.baseUrl}) is ready. Set provider "${server.provider}" and this base URL in AI Assistant settings.`;
  showStatus(message, 'info');
  notifyBestEffort(message, 'info');
}

async function handleScan() {
  if (state.busy) return;
  const session = state.session;
  setBusy(true);
  els.servers.textContent = '';
  showStatus('Scanning…', 'info');
  try {
    const result = await callInvoke('local-llama:scan-servers');
    if (!isCurrent(session)) return;
    if (result && result.success === false) {
      const message = sanitizeError(result.error, 'Could not scan local servers.');
      reportError(`Could not scan local servers: ${message}`, 'error');
      return;
    }
    const servers = result && Array.isArray(result.servers) ? result.servers : [];
    const count = renderServers(servers);
    if (count === 0) {
      showStatus('No local servers found.', 'info');
    } else {
      showStatus(`Found ${count} local server${count === 1 ? '' : 's'}.`, 'success');
    }
  } catch (error) {
    if (!isCurrent(session)) return;
    const message = sanitizeError(error && error.message, 'Could not scan local servers.');
    reportError(`Could not scan local servers: ${message}`, 'error');
  } finally {
    if (isCurrent(session)) setBusy(false);
  }
}

function handleModalClose() {
  state.open = false;
  state.busy = false;
  state.detecting = false;
  state.session += 1;
  const resolve = state.resolve;
  const used = state.used === true;
  state.resolve = null;
  state.used = false;
  if (!state.settled) {
    state.settled = true;
    if (resolve) resolve(used);
  }
}

/**
 * Open the Local Models dialog.
 *
 * @param {object} [deps]
 * @param {(channel: string, payload?: any) => (Promise<any>|any)} deps.invoke IPC adapter
 * @param {(selection: {provider: string, model: string, baseUrl: string}) => (void|Promise<void>)} [deps.onUse] apply a chosen model/server to AI settings
 * @param {(message: string, type?: string) => void} [deps.notify] optional toast hook
 * @returns {Promise<boolean>} resolves true when a selection was applied through `onUse`, false when closed/cancelled
 */
function showLocalModelsDialog(deps = {}) {
  return new Promise((resolve) => {
    if (state.open) closeLocalModelsDialog();

    currentDeps = normalizeDeps(deps);
    ensureDialog();

    state.session += 1;
    const session = state.session;
    state.open = true;
    state.settled = false;
    state.resolve = resolve;
    state.used = false;
    state.busy = false;
    state.detecting = false;

    resetView();
    setBusy(false);
    modalManager.open();
    if (els && els.modelPath && typeof els.modelPath.focus === 'function') {
      els.modelPath.focus();
    }

    loadStatus(session);
    detectHardware(session);
  });
}

/**
 * Close the Local Models dialog, resolving any pending open promise with
 * false when no selection was applied.
 */
function closeLocalModelsDialog() {
  if (state.open) {
    if (modalManager && modalManager.isOpen()) {
      modalManager.close();
      return;
    }
    handleModalClose();
    return;
  }
  if (modalManager && modalManager.isOpen()) modalManager.close();
}

/**
 * @returns {boolean} whether the Local Models dialog is currently open
 */
function isLocalModelsDialogOpen() {
  return Boolean(state.open && modalManager && modalManager.isOpen());
}

module.exports = {
  showLocalModelsDialog,
  closeLocalModelsDialog,
  isLocalModelsDialogOpen,
};

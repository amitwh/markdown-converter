/**
 * @jest-environment jsdom
 *
 * Tests for the reusable CAMS2 Local Models dialog (built-in GGUF engine and
 * local server discovery). Exercises the real modal DOM with injected
 * `local-llama:*` IPC adapters.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager for the dialog
window.Lucide = { createIcons: jest.fn() };

const {
  showLocalModelsDialog,
  closeLocalModelsDialog,
  isLocalModelsDialogOpen,
} = require('../src/renderer/local-models-dialog');

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function baseStatus(overrides = {}) {
  return {
    available: true,
    loaded: false,
    loading: false,
    modelPath: '',
    modelName: '',
    gpu: 'auto',
    gpuBackend: 'auto',
    contextSize: 4096,
    gpuLayers: 'auto',
    error: null,
    config: {
      modelPath: '',
      contextSize: 4096,
      gpu: 'auto',
      gpuLayers: 'auto',
      maxTokens: 1024,
      temperature: 0.7,
    },
    ...overrides,
  };
}

function baseDetect(overrides = {}) {
  return {
    availability: { available: true, version: '3.4.5' },
    gpu: { available: true, gpuTypes: ['vulkan', 'cpu'], recommended: 'vulkan' },
    platform: 'linux',
    arch: 'x64',
    ...overrides,
  };
}

function makeInvoke(handlers = {}) {
  return jest.fn(async (channel, payload) => {
    if (Object.prototype.hasOwnProperty.call(handlers, channel)) {
      const handler = handlers[channel];
      return typeof handler === 'function' ? handler(payload) : handler;
    }
    switch (channel) {
      case 'local-llama:status':
        return baseStatus();
      case 'local-llama:detect':
        return baseDetect();
      case 'local-llama:save-config':
        return { success: true, config: { ...baseStatus().config, ...(payload || {}) } };
      case 'local-llama:load': {
        const path = payload && typeof payload.modelPath === 'string' ? payload.modelPath : '';
        const name = path ? path.replace(/\\/g, '/').split('/').pop() : 'model.gguf';
        return {
          success: true,
          status: baseStatus({
            loaded: true,
            modelPath: path,
            modelName: name,
            gpuBackend: (payload && payload.gpu) || 'cpu',
            contextSize: (payload && payload.contextSize) || 4096,
          }),
        };
      }
      case 'local-llama:unload':
        return { success: true, status: baseStatus({ loaded: false }) };
      case 'local-llama:browse-model':
        return { canceled: true };
      case 'local-llama:scan-servers':
        return { success: true, servers: [] };
      default:
        return null;
    }
  });
}

function callsTo(invoke, channel) {
  return invoke.mock.calls.filter(([called]) => called === channel);
}

function dialogEl() {
  return document.getElementById('local-models-dialog');
}

function role(name, root) {
  const container = root || dialogEl();
  return container ? container.querySelector(`[data-role="${name}"]`) : null;
}

async function openLocalModels(deps) {
  const promise = showLocalModelsDialog(deps);
  await flush();
  return { promise, modal: dialogEl() };
}

function fillValid(modal, overrides = {}) {
  const values = {
    'model-path': '/models/tiny.gguf',
    gpu: 'vulkan',
    'gpu-layers': 'auto',
    'context-size': '4096',
    'max-tokens': '1024',
    temperature: '0.7',
    ...overrides,
  };
  for (const [key, value] of Object.entries(values)) {
    role(key, modal).value = value;
  }
}

function assertErrorShown(modal, pattern) {
  const status = role('status', modal);
  expect(status.textContent).toMatch(pattern);
  expect(status.classList.contains('local-models-status--error')).toBe(true);
}

afterEach(() => {
  closeLocalModelsDialog();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('Local Models dialog', () => {
  test('opens with required dialog semantics, labels and status region', async () => {
    const invoke = makeInvoke();
    const { promise, modal } = await openLocalModels({ invoke });

    expect(modal).not.toBeNull();
    expect(modal.classList.contains('modal')).toBe(true);
    expect(modal.classList.contains('open')).toBe(true);
    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.getAttribute('aria-modal')).toBe('true');
    const titleId = modal.getAttribute('aria-labelledby');
    expect(titleId).toBeTruthy();
    expect(modal.querySelector(`#${titleId}`).textContent).toBe('Local Models (GGUF)');
    expect(modal.querySelector('.modal-close i[data-lucide="x"]')).not.toBeNull();
    expect(modal.querySelector('.modal-backdrop[data-close]')).not.toBeNull();

    const status = role('status', modal);
    expect(status.getAttribute('role')).toBe('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.classList.contains('local-models-status')).toBe(true);

    for (const field of modal.querySelectorAll('input, select')) {
      expect(field.id).toBeTruthy();
      expect(modal.querySelector(`label[for="${field.id}"]`)).not.toBeNull();
    }
    expect(document.activeElement).toBe(role('model-path', modal));
    expect(isLocalModelsDialogOpen()).toBe(true);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('loads status and detect on open and renders engine and GPU details', async () => {
    const invoke = makeInvoke();
    const { promise, modal } = await openLocalModels({ invoke });

    expect(callsTo(invoke, 'local-llama:status')).toHaveLength(1);
    expect(callsTo(invoke, 'local-llama:detect')).toHaveLength(1);

    expect(role('availability', modal).textContent).toBe(
      'Built-in engine ready — node-llama-cpp 3.4.5'
    );
    expect(role('gpu-types', modal).textContent).toBe('vulkan, cpu');
    expect(role('gpu-recommended', modal).textContent).toBe('vulkan');
    expect(role('platform', modal).textContent).toBe('linux / x64');
    expect(role('gpu-error', modal).classList.contains('hidden')).toBe(true);

    const gpuSelect = role('gpu', modal);
    expect(Array.from(gpuSelect.options).map((option) => option.value)).toEqual([
      'auto',
      'metal',
      'cuda',
      'vulkan',
      'cpu',
    ]);
    const optionByValue = (value) =>
      Array.from(gpuSelect.options).find((option) => option.value === value);
    expect(optionByValue('auto').textContent).toBe('Auto (recommended: vulkan)');
    expect(optionByValue('vulkan').textContent).toBe('Vulkan (available)');
    expect(optionByValue('cuda').textContent).toBe('CUDA (not detected)');
    expect(optionByValue('cpu').textContent).toBe('CPU (available)');

    expect(modal.textContent).toContain(
      'GPU acceleration uses Vulkan / CUDA / Metal builds bundled with node-llama-cpp. CPU fallback always works; OpenCL is not a first-class llama.cpp backend.'
    );

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('renders unavailable engine and GPU details with error text', async () => {
    const invoke = makeInvoke({
      'local-llama:detect': baseDetect({
        availability: { available: false, error: 'module missing' },
        gpu: { available: false, gpuTypes: [], recommended: null, error: 'no GPU backend' },
        platform: 'win32',
        arch: 'arm64',
      }),
    });
    const { promise, modal } = await openLocalModels({ invoke });

    const availability = role('availability', modal);
    expect(availability.textContent).toContain('Built-in engine unavailable');
    expect(availability.textContent).toContain('module missing');
    expect(availability.classList.contains('local-models-availability--error')).toBe(true);
    expect(role('gpu-types', modal).textContent).toBe('None detected');
    expect(role('gpu-recommended', modal).textContent).toBe('Auto');
    expect(role('platform', modal).textContent).toBe('win32 / arm64');
    expect(role('gpu-error', modal).textContent).toBe('no GPU backend');
    expect(role('gpu-error', modal).classList.contains('hidden')).toBe(false);
    expect(Array.from(role('gpu', modal).options)).toHaveLength(5);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('Refresh hardware calls detect again and updates availability', async () => {
    let detection = 0;
    const invoke = makeInvoke({
      'local-llama:detect': () => {
        detection += 1;
        return baseDetect({
          availability: { available: true, version: detection === 1 ? '1.0.0' : '2.0.0' },
        });
      },
    });
    const { promise, modal } = await openLocalModels({ invoke });
    expect(role('availability', modal).textContent).toContain('1.0.0');

    role('detect', modal).click();
    expect(role('status', modal).textContent).toBe('Detecting hardware…');
    await flush();

    expect(callsTo(invoke, 'local-llama:detect')).toHaveLength(2);
    expect(role('availability', modal).textContent).toContain('2.0.0');
    expect(role('status', modal).textContent).toBe('Hardware detection refreshed.');
    expect(role('status', modal).classList.contains('local-models-status--success')).toBe(true);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('prefills fields from status.config and renders loaded model line', async () => {
    const invoke = makeInvoke({
      'local-llama:status': baseStatus({
        loaded: true,
        modelPath: '/models/qwen.gguf',
        modelName: 'qwen.gguf',
        gpuBackend: 'cuda',
        contextSize: 8192,
        config: {
          modelPath: '/models/qwen.gguf',
          contextSize: 8192,
          gpu: 'cuda',
          gpuLayers: 'max',
          maxTokens: 512,
          temperature: 0.2,
        },
      }),
      'local-llama:detect': baseDetect({
        gpu: { available: true, gpuTypes: ['cuda', 'cpu'], recommended: 'cuda' },
      }),
    });
    const { promise, modal } = await openLocalModels({ invoke });

    expect(role('model-path', modal).value).toBe('/models/qwen.gguf');
    expect(role('gpu', modal).value).toBe('cuda');
    expect(role('gpu-layers', modal).value).toBe('max');
    expect(role('context-size', modal).value).toBe('8192');
    expect(role('max-tokens', modal).value).toBe('512');
    expect(role('temperature', modal).value).toBe('0.2');
    expect(role('loaded-status', modal).textContent).toBe(
      'Loaded qwen.gguf on cuda (context 8192)'
    );
    expect(role('loaded-status', modal).classList.contains('local-models-loaded--active')).toBe(
      true
    );

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('browse updates the path and canceled leaves it unchanged', async () => {
    let browseResult = { canceled: false, path: '/models/picked.gguf' };
    const invoke = makeInvoke({ 'local-llama:browse-model': () => browseResult });
    const { promise, modal } = await openLocalModels({ invoke });

    role('browse', modal).click();
    await flush();
    expect(role('model-path', modal).value).toBe('/models/picked.gguf');

    browseResult = { canceled: true };
    role('model-path', modal).value = '/models/manual.gguf';
    role('browse', modal).click();
    await flush();
    expect(role('model-path', modal).value).toBe('/models/manual.gguf');
    expect(callsTo(invoke, 'local-llama:browse-model')).toHaveLength(2);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('client-side validation blocks save/load/use without invoking IPC', async () => {
    const invoke = makeInvoke();
    const { promise, modal } = await openLocalModels({ invoke });

    const scenarios = [
      { action: 'load', overrides: { 'model-path': '' }, pattern: /Model path is required/ },
      {
        action: 'use-builtin',
        overrides: { 'model-path': '' },
        pattern: /Model path is required/,
      },
      {
        action: 'load',
        overrides: { 'model-path': '/models/model.bin' },
        pattern: /\.gguf/,
      },
      {
        action: 'save-config',
        overrides: { 'model-path': '/models/model.bin' },
        pattern: /\.gguf/,
      },
      { action: 'load', overrides: { 'gpu-layers': '1000' }, pattern: /GPU layers/ },
      { action: 'load', overrides: { 'gpu-layers': 'abc' }, pattern: /GPU layers/ },
      { action: 'save-config', overrides: { 'gpu-layers': '-1' }, pattern: /GPU layers/ },
      { action: 'load', overrides: { 'context-size': '511' }, pattern: /Context size/ },
      { action: 'load', overrides: { 'context-size': '131073' }, pattern: /Context size/ },
      { action: 'save-config', overrides: { 'context-size': '4096.5' }, pattern: /Context size/ },
      { action: 'load', overrides: { 'max-tokens': '63' }, pattern: /Max tokens/ },
      { action: 'load', overrides: { 'max-tokens': '131073' }, pattern: /Max tokens/ },
      { action: 'load', overrides: { temperature: '2.5' }, pattern: /Temperature/ },
      { action: 'save-config', overrides: { temperature: '-0.1' }, pattern: /Temperature/ },
    ];

    for (const scenario of scenarios) {
      fillValid(modal, scenario.overrides);
      role(scenario.action, modal).click();
      await flush();
      assertErrorShown(modal, scenario.pattern);
    }

    expect(callsTo(invoke, 'local-llama:save-config')).toHaveLength(0);
    expect(callsTo(invoke, 'local-llama:load')).toHaveLength(0);
    expect(isLocalModelsDialogOpen()).toBe(true);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('save settings allows an empty model path and sends validated config patch', async () => {
    const invoke = makeInvoke();
    const { promise, modal } = await openLocalModels({ invoke });

    role('save-config', modal).click();
    await flush();
    expect(callsTo(invoke, 'local-llama:save-config')[0][1]).toEqual({
      modelPath: '',
      gpu: 'auto',
      gpuLayers: 'auto',
      contextSize: 4096,
      maxTokens: 1024,
      temperature: 0.7,
    });

    fillValid(modal, {
      'gpu-layers': '42',
      'context-size': '8192',
      'max-tokens': '512',
      temperature: '0.3',
    });
    role('save-config', modal).click();
    await flush();
    expect(callsTo(invoke, 'local-llama:save-config')[1][1]).toEqual({
      modelPath: '/models/tiny.gguf',
      gpu: 'vulkan',
      gpuLayers: 42,
      contextSize: 8192,
      maxTokens: 512,
      temperature: 0.3,
    });
    expect(role('status', modal).textContent).toBe('Settings saved.');
    expect(role('status', modal).classList.contains('local-models-status--success')).toBe(true);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('load disables controls, shows loading status and reports the loaded model', async () => {
    const loadDeferred = deferred();
    const invoke = makeInvoke({ 'local-llama:load': () => loadDeferred.promise });
    const { promise, modal } = await openLocalModels({ invoke });
    fillValid(modal, {
      'gpu-layers': 'max',
      'context-size': '8192',
      'max-tokens': '512',
      temperature: '0.2',
    });

    role('load', modal).click();
    expect(role('status', modal).textContent).toBe(
      'Loading tiny.gguf… (large models take a while)'
    );
    expect(role('model-path', modal).disabled).toBe(true);
    expect(role('gpu', modal).disabled).toBe(true);
    expect(role('load', modal).disabled).toBe(true);
    expect(role('save-config', modal).disabled).toBe(true);
    expect(role('scan', modal).disabled).toBe(true);
    expect(callsTo(invoke, 'local-llama:load')[0][1]).toEqual({
      modelPath: '/models/tiny.gguf',
      gpu: 'vulkan',
      gpuLayers: 'max',
      contextSize: 8192,
      maxTokens: 512,
      temperature: 0.2,
    });

    loadDeferred.resolve({
      success: true,
      status: baseStatus({
        loaded: true,
        modelPath: '/models/tiny.gguf',
        modelName: 'tiny.gguf',
        gpuBackend: 'vulkan',
        contextSize: 8192,
      }),
    });
    await flush();

    expect(role('status', modal).textContent).toBe('Loaded tiny.gguf on vulkan (context 8192)');
    expect(role('status', modal).classList.contains('local-models-status--success')).toBe(true);
    expect(role('loaded-status', modal).textContent).toBe(
      'Loaded tiny.gguf on vulkan (context 8192)'
    );
    expect(role('model-path', modal).disabled).toBe(false);
    expect(role('load', modal).disabled).toBe(false);
    expect(isLocalModelsDialogOpen()).toBe(true);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('load failure shows sanitized error, error code and re-enables controls', async () => {
    const invoke = makeInvoke({
      'local-llama:load': {
        success: false,
        error: 'model file is corrupt <b>bad</b>',
        code: 'local_llama_bad_model',
        status: baseStatus({ loaded: false, error: 'model file is corrupt' }),
      },
    });
    const { promise, modal } = await openLocalModels({ invoke });
    fillValid(modal);

    role('load', modal).click();
    await flush();

    const status = role('status', modal);
    expect(status.textContent).toContain('model file is corrupt <b>bad</b>');
    expect(status.textContent).toContain('local_llama_bad_model');
    expect(status.classList.contains('local-models-status--error')).toBe(true);
    expect(modal.querySelector('b')).toBeNull();
    expect(role('model-path', modal).disabled).toBe(false);
    expect(role('load', modal).disabled).toBe(false);
    expect(isLocalModelsDialogOpen()).toBe(true);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('unload calls IPC and updates loaded line and status', async () => {
    const invoke = makeInvoke({
      'local-llama:status': baseStatus({
        loaded: true,
        modelName: 'tiny.gguf',
        gpuBackend: 'vulkan',
        contextSize: 4096,
      }),
      'local-llama:unload': { success: true, status: baseStatus({ loaded: false }) },
    });
    const { promise, modal } = await openLocalModels({ invoke });
    expect(role('loaded-status', modal).textContent).toBe(
      'Loaded tiny.gguf on vulkan (context 4096)'
    );

    role('unload', modal).click();
    await flush();

    expect(callsTo(invoke, 'local-llama:unload')).toHaveLength(1);
    expect(role('status', modal).textContent).toBe('Model unloaded.');
    expect(role('status', modal).classList.contains('local-models-status--success')).toBe(true);
    expect(role('loaded-status', modal).textContent).toBe('No model loaded.');
    expect(role('unload', modal).disabled).toBe(false);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('Use in AI Assistant saves config, calls onUse and resolves true', async () => {
    const invoke = makeInvoke();
    const onUse = jest.fn(() => {
      expect(callsTo(invoke, 'local-llama:save-config')).toHaveLength(1);
    });
    const { promise, modal } = await openLocalModels({ invoke, onUse });
    fillValid(modal, { 'gpu-layers': 'auto' });

    role('use-builtin', modal).click();
    await flush();

    expect(callsTo(invoke, 'local-llama:save-config')).toHaveLength(1);
    expect(callsTo(invoke, 'local-llama:save-config')[0][1]).toEqual({
      modelPath: '/models/tiny.gguf',
      gpu: 'vulkan',
      gpuLayers: 'auto',
      contextSize: 4096,
      maxTokens: 1024,
      temperature: 0.7,
    });
    expect(onUse).toHaveBeenCalledWith({
      provider: 'local-gguf',
      model: '/models/tiny.gguf',
      baseUrl: '',
    });
    await expect(promise).resolves.toBe(true);
    expect(isLocalModelsDialogOpen()).toBe(false);
  });

  test('Use in AI Assistant without onUse saves, shows guidance and stays open', async () => {
    const invoke = makeInvoke();
    const notify = jest.fn();
    const { promise, modal } = await openLocalModels({ invoke, notify });
    fillValid(modal);

    role('use-builtin', modal).click();
    await flush();

    const message = 'Model saved. Select the Local GGUF provider in AI Assistant settings.';
    expect(callsTo(invoke, 'local-llama:save-config')).toHaveLength(1);
    expect(role('status', modal).textContent).toBe(message);
    expect(role('status', modal).classList.contains('local-models-status--info')).toBe(true);
    expect(notify).toHaveBeenCalledWith(message, 'info');
    expect(isLocalModelsDialogOpen()).toBe(true);
    expect(role('model-path', modal).disabled).toBe(false);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('Use in AI Assistant reports a thrown onUse error and keeps the dialog open', async () => {
    const invoke = makeInvoke();
    const onUse = jest.fn(() => {
      throw new Error('settings unavailable');
    });
    const { promise, modal } = await openLocalModels({ invoke, onUse });
    fillValid(modal);

    role('use-builtin', modal).click();
    await flush();

    expect(onUse).toHaveBeenCalledTimes(1);
    assertErrorShown(modal, /settings unavailable/);
    expect(isLocalModelsDialogOpen()).toBe(true);
    expect(role('model-path', modal).disabled).toBe(false);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('scan shows Scanning…, renders reachable servers and first five models', async () => {
    const scanDeferred = deferred();
    const invoke = makeInvoke({ 'local-llama:scan-servers': () => scanDeferred.promise });
    const { promise, modal } = await openLocalModels({ invoke });

    role('scan', modal).click();
    expect(role('status', modal).textContent).toBe('Scanning…');
    expect(role('scan', modal).disabled).toBe(true);

    scanDeferred.resolve({
      success: true,
      servers: [
        {
          id: 'ollama',
          label: 'Ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          models: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'],
        },
        {
          id: 'lmstudio',
          label: '<img src=x onerror=alert(1)> LM',
          baseUrl: 'http://127.0.0.1:1234/v1',
          models: [],
        },
      ],
    });
    await flush();

    expect(role('scan', modal).disabled).toBe(false);
    const cards = Array.from(modal.querySelectorAll('.local-models-server'));
    expect(cards).toHaveLength(2);
    expect(cards[0].dataset.serverId).toBe('ollama');
    expect(cards[0].textContent).toContain('Ollama');
    expect(cards[0].textContent).toContain('http://127.0.0.1:11434/v1');
    expect(cards[0].textContent).toContain('6 models');
    expect(cards[0].textContent).toContain('m1, m2, m3, m4, m5');
    expect(cards[0].textContent).toContain('+1 more');
    expect(cards[0].textContent).not.toContain('m6');

    const ollamaUse = cards[0].querySelector('[data-role="use-server"]');
    expect(ollamaUse).not.toBeNull();
    expect(ollamaUse.dataset.provider).toBe('ollama');
    expect(ollamaUse.dataset.baseUrl).toBe('http://127.0.0.1:11434/v1');
    expect(ollamaUse.dataset.model).toBe('m1');

    expect(cards[1].textContent).toContain('<img src=x onerror=alert(1)> LM');
    expect(cards[1].querySelector('img')).toBeNull();
    expect(cards[1].textContent).toContain('0 models');
    expect(cards[1].textContent).toContain('No models reported');
    expect(cards[1].querySelector('[data-role="use-server"]')).not.toBeNull();

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('scan with no reachable servers shows the empty message and external hint', async () => {
    const invoke = makeInvoke({ 'local-llama:scan-servers': { success: true, servers: [] } });
    const { promise, modal } = await openLocalModels({ invoke });

    role('scan', modal).click();
    await flush();

    const servers = role('servers', modal);
    expect(servers.textContent).toBe(
      'No local servers found on common ports (8080, 11434, 1234, 1337, 5001, 8000). Start one and scan again.'
    );
    expect(modal.textContent).toContain(
      'External or remote servers can be added manually in AI Assistant settings.'
    );
    expect(role('status', modal).textContent).toBe('No local servers found.');
    expect(role('scan', modal).disabled).toBe(false);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test.each([
    ['ollama', 'ollama'],
    ['lmstudio', 'lmstudio'],
    ['llamacpp', 'openai-compatible'],
    ['jan', 'openai-compatible'],
    ['koboldcpp', 'openai-compatible'],
    ['vllm', 'openai-compatible'],
  ])('use-server maps %s to provider %s and closes with selection', async (id, provider) => {
    const baseUrl = `http://127.0.0.1:9000/${id}/v1`;
    const invoke = makeInvoke({
      'local-llama:scan-servers': {
        success: true,
        servers: [{ id, label: id, baseUrl, models: ['first-model', 'second-model'] }],
      },
    });
    const onUse = jest.fn();
    const { promise, modal } = await openLocalModels({ invoke, onUse });

    role('scan', modal).click();
    await flush();
    const useButton = modal.querySelector('[data-role="use-server"]');
    expect(useButton).not.toBeNull();
    expect(useButton.dataset.provider).toBe(provider);
    expect(useButton.dataset.baseUrl).toBe(baseUrl);
    expect(useButton.dataset.model).toBe('first-model');

    useButton.click();
    await flush();

    expect(onUse).toHaveBeenCalledWith({
      provider,
      model: 'first-model',
      baseUrl,
    });
    await expect(promise).resolves.toBe(true);
    expect(isLocalModelsDialogOpen()).toBe(false);
  });

  test('use-server passes an empty model when the server reports none', async () => {
    const invoke = makeInvoke({
      'local-llama:scan-servers': {
        success: true,
        servers: [
          {
            id: 'llamacpp',
            label: 'llama.cpp server',
            baseUrl: 'http://127.0.0.1:8080/v1',
            models: [],
          },
        ],
      },
    });
    const onUse = jest.fn();
    const { promise, modal } = await openLocalModels({ invoke, onUse });

    role('scan', modal).click();
    await flush();
    modal.querySelector('[data-role="use-server"]').click();
    await flush();

    expect(onUse).toHaveBeenCalledWith({
      provider: 'openai-compatible',
      model: '',
      baseUrl: 'http://127.0.0.1:8080/v1',
    });
    await expect(promise).resolves.toBe(true);
  });

  test('use-server without onUse shows a status note and keeps the dialog open', async () => {
    const invoke = makeInvoke({
      'local-llama:scan-servers': {
        success: true,
        servers: [
          { id: 'jan', label: 'Jan', baseUrl: 'http://127.0.0.1:1337/v1', models: ['jan-model'] },
        ],
      },
    });
    const notify = jest.fn();
    const { promise, modal } = await openLocalModels({ invoke, notify });

    role('scan', modal).click();
    await flush();
    modal.querySelector('[data-role="use-server"]').click();
    await flush();

    const status = role('status', modal);
    expect(status.classList.contains('local-models-status--info')).toBe(true);
    expect(status.textContent).toContain('Jan');
    expect(status.textContent).toContain('http://127.0.0.1:1337/v1');
    expect(status.textContent).toContain('openai-compatible');
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('Jan'), 'info');
    expect(isLocalModelsDialogOpen()).toBe(true);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('resolves false on Escape, X, footer Close, backdrop and closeLocalModelsDialog', async () => {
    let promise = showLocalModelsDialog({ invoke: makeInvoke() });
    await flush();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    await expect(promise).resolves.toBe(false);
    expect(isLocalModelsDialogOpen()).toBe(false);

    promise = showLocalModelsDialog({ invoke: makeInvoke() });
    await flush();
    dialogEl().querySelector('.modal-close').click();
    await expect(promise).resolves.toBe(false);
    expect(isLocalModelsDialogOpen()).toBe(false);

    promise = showLocalModelsDialog({ invoke: makeInvoke() });
    await flush();
    role('close').click();
    await expect(promise).resolves.toBe(false);
    expect(isLocalModelsDialogOpen()).toBe(false);

    promise = showLocalModelsDialog({ invoke: makeInvoke() });
    await flush();
    dialogEl().querySelector('.modal-backdrop').click();
    await expect(promise).resolves.toBe(false);
    expect(isLocalModelsDialogOpen()).toBe(false);

    promise = showLocalModelsDialog({ invoke: makeInvoke() });
    await flush();
    expect(isLocalModelsDialogOpen()).toBe(true);
    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
    expect(isLocalModelsDialogOpen()).toBe(false);
  });

  test('rebuilds the DOM when the dialog element was detached', async () => {
    const invoke = makeInvoke();
    const first = showLocalModelsDialog({ invoke });
    await flush();
    const firstEl = dialogEl();
    expect(firstEl).not.toBeNull();
    firstEl.remove();
    expect(dialogEl()).toBeNull();

    const second = showLocalModelsDialog({ invoke });
    await expect(first).resolves.toBe(false);
    await flush();
    const rebuilt = dialogEl();
    expect(rebuilt).not.toBeNull();
    expect(rebuilt).not.toBe(firstEl);
    expect(rebuilt.isConnected).toBe(true);
    expect(isLocalModelsDialogOpen()).toBe(true);
    expect(role('availability', rebuilt).textContent).toContain('3.4.5');

    closeLocalModelsDialog();
    await expect(second).resolves.toBe(false);
  });

  test('stale detect result does not update after close or overwrite a reopened dialog', async () => {
    const detectFirst = deferred();
    let detectCalls = 0;
    const invoke = makeInvoke({
      'local-llama:detect': () => {
        detectCalls += 1;
        if (detectCalls === 1) return detectFirst.promise;
        return Promise.resolve(
          baseDetect({ availability: { available: true, version: 'fresh-7.7.7' } })
        );
      },
    });

    const first = showLocalModelsDialog({ invoke });
    await flush();
    expect(role('availability').textContent).toBe('Checking built-in engine…');
    closeLocalModelsDialog();
    await expect(first).resolves.toBe(false);

    detectFirst.resolve(baseDetect({ availability: { available: true, version: 'stale-9.9.9' } }));
    await flush();
    expect(role('availability').textContent).not.toContain('stale-9.9.9');

    const second = showLocalModelsDialog({ invoke });
    await flush();
    expect(role('availability').textContent).toContain('fresh-7.7.7');
    expect(role('availability').textContent).not.toContain('stale-9.9.9');

    closeLocalModelsDialog();
    await expect(second).resolves.toBe(false);
  });

  test('status and detect rejection show banner errors and keep the dialog usable', async () => {
    const statusInvoke = makeInvoke({
      'local-llama:status': () => Promise.reject(new Error('status channel down')),
    });
    let opened = await openLocalModels({ invoke: statusInvoke });
    let modal = opened.modal;
    assertErrorShown(modal, /Could not load local model status: status channel down/);
    expect(isLocalModelsDialogOpen()).toBe(true);
    closeLocalModelsDialog();
    await expect(opened.promise).resolves.toBe(false);

    const detectInvoke = makeInvoke({
      'local-llama:detect': () => Promise.reject(new Error('detect <b>down</b>')),
    });
    opened = await openLocalModels({ invoke: detectInvoke });
    modal = opened.modal;
    assertErrorShown(modal, /Could not detect local hardware: detect <b>down<\/b>/);
    expect(role('availability', modal).textContent).toContain('Built-in engine unavailable');
    expect(role('availability', modal).textContent).toContain('detect <b>down</b>');
    expect(modal.querySelector('b')).toBeNull();
    expect(isLocalModelsDialogOpen()).toBe(true);
    closeLocalModelsDialog();
    await expect(opened.promise).resolves.toBe(false);
  });

  test('action IPC rejections show banner errors and re-enable controls', async () => {
    const invoke = makeInvoke({
      'local-llama:load': () => Promise.reject(new Error('load ipc failed')),
      'local-llama:scan-servers': () => Promise.reject(new Error('scan ipc failed')),
    });
    const { promise, modal } = await openLocalModels({ invoke });
    fillValid(modal);

    role('load', modal).click();
    await flush();
    assertErrorShown(modal, /Model load failed: load ipc failed/);
    expect(role('load', modal).disabled).toBe(false);
    expect(role('model-path', modal).disabled).toBe(false);

    role('scan', modal).click();
    await flush();
    assertErrorShown(modal, /Could not scan local servers: scan ipc failed/);
    expect(role('scan', modal).disabled).toBe(false);
    expect(isLocalModelsDialogOpen()).toBe(true);

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('handles a missing invoke adapter without throwing', async () => {
    const promise = showLocalModelsDialog();
    await flush();

    const modal = dialogEl();
    expect(modal).not.toBeNull();
    expect(isLocalModelsDialogOpen()).toBe(true);
    expect(role('status', modal).textContent).toContain('Local model IPC is unavailable.');
    expect(role('status', modal).classList.contains('local-models-status--error')).toBe(true);
    expect(role('availability', modal).textContent).toContain('Built-in engine unavailable');

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('never renders secret fields and writes dynamic values as text', async () => {
    const invoke = makeInvoke({
      'local-llama:status': baseStatus({
        loaded: true,
        modelName: '<b>tiny.gguf</b>',
        gpuBackend: 'vulkan',
        contextSize: 2048,
        apiKey: 'top-secret-api-key',
        token: 'secret-token-value',
        config: {
          modelPath: '/models/tiny.gguf',
          contextSize: 2048,
          gpu: 'vulkan',
          gpuLayers: 'auto',
          maxTokens: 1024,
          temperature: 0.7,
          apiKey: 'config-secret-api-key',
        },
      }),
    });
    const { promise, modal } = await openLocalModels({ invoke });

    const html = modal.innerHTML;
    expect(html).not.toContain('top-secret-api-key');
    expect(html).not.toContain('secret-token-value');
    expect(html).not.toContain('config-secret-api-key');
    expect(modal.textContent).toContain('<b>tiny.gguf</b>');
    expect(modal.querySelector('b')).toBeNull();
    expect(role('loaded-status', modal).textContent).toBe(
      'Loaded <b>tiny.gguf</b> on vulkan (context 2048)'
    );

    closeLocalModelsDialog();
    await expect(promise).resolves.toBe(false);
  });
});

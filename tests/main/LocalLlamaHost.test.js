/**
 * @jest-environment node
 *
 * LocalLlamaHost tests — no real child processes and no real node-llama-cpp
 * import. `spawnWorker` and `loadModule` are injected fakes.
 */
const { createLocalLlamaHost } = require('../../src/main/LocalLlamaHost');
const { normalizeConfig } = require('../../src/main/LocalLlama');

const MODEL_PATH = '/models/qwen2.5-3b-instruct-q4_k_m.gguf';
const MODEL_NAME = 'qwen2.5-3b-instruct-q4_k_m.gguf';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function createFakeStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: jest.fn((key, fallback) => (data.has(key) ? data.get(key) : fallback)),
    set: jest.fn((key, value) => {
      data.set(key, value);
    }),
  };
}

function createFakeWorkerAdapter(options = {}) {
  let messageHandler = () => {};
  let exitHandler = () => {};
  const adapter = {
    sent: [],
    killed: false,
    exited: false,
    autoExitOnKill: options.autoExitOnKill !== false,
    send: jest.fn((message) => {
      adapter.sent.push(message);
    }),
    onMessage: jest.fn((handler) => {
      messageHandler = handler;
    }),
    onExit: jest.fn((handler) => {
      exitHandler = handler;
    }),
    kill: jest.fn(() => {
      adapter.killed = true;
      if (adapter.autoExitOnKill) {
        setTimeout(() => adapter.emitExit(0, null), 0);
      }
    }),
    emitMessage: (message) => messageHandler(message),
    emitExit: (code = 0, signal = null) => {
      if (adapter.exited) return;
      adapter.exited = true;
      exitHandler(code, signal);
    },
    requests: () => adapter.sent.filter((message) => message.type === 'request'),
    lastRequest: () => {
      const requests = adapter.sent.filter((message) => message.type === 'request');
      return requests[requests.length - 1];
    },
  };
  return adapter;
}

function createSpawnHarness(options = {}) {
  const adapters = [];
  const spawnWorker = jest.fn(() => {
    const adapter = createFakeWorkerAdapter(options);
    adapters.push(adapter);
    return adapter;
  });
  return { adapters, spawnWorker };
}

function createHost(overrides = {}) {
  const store = overrides.store || createFakeStore();
  const harness = overrides.harness || createSpawnHarness();
  const host = createLocalLlamaHost({
    store,
    spawnWorker: harness.spawnWorker,
    loadModule: async () => ({ getLlama: jest.fn() }),
    ...overrides.options,
  });
  return { host, store, harness };
}

function statusSnapshot(overrides = {}) {
  return {
    available: true,
    loaded: false,
    loading: false,
    modelPath: '',
    modelName: '',
    gpu: 'auto',
    gpuBackend: null,
    contextSize: 4096,
    gpuLayers: 'auto',
    error: null,
    ...overrides,
  };
}

function respondOk(adapter, request, result, options = {}) {
  adapter.emitMessage({
    type: 'response',
    id: request.id,
    ok: true,
    result,
    status: statusSnapshot(options.status || {}),
    config: normalizeConfig(options.config || {}),
  });
}

function respondError(adapter, request, error, options = {}) {
  adapter.emitMessage({
    type: 'response',
    id: request.id,
    ok: false,
    error,
    status: statusSnapshot(options.status || {}),
    config: normalizeConfig(options.config || {}),
  });
}

describe('LocalLlamaHost config and status', () => {
  test('returns defaults from an empty store without spawning a worker', () => {
    const store = createFakeStore();
    const harness = createSpawnHarness();
    const host = createLocalLlamaHost({
      store,
      spawnWorker: harness.spawnWorker,
      loadModule: async () => ({ getLlama: jest.fn() }),
    });

    const status = host.getStatus();
    expect(status).toEqual({
      available: null,
      loaded: false,
      loading: false,
      modelPath: '',
      modelName: '',
      gpu: 'auto',
      gpuBackend: null,
      contextSize: 4096,
      gpuLayers: 'auto',
      error: null,
    });
    expect(host.getConfig()).toEqual({
      modelPath: '',
      contextSize: 4096,
      gpu: 'auto',
      gpuLayers: 'auto',
      maxTokens: 1024,
      temperature: 0.7,
    });
    expect(host.isRunning()).toBe(false);
    expect(harness.spawnWorker).not.toHaveBeenCalled();
    expect(host.getStatus()).not.toBe(status);
  });

  test('normalizes stored config and derives status fields', () => {
    const store = createFakeStore({
      localLlama: {
        modelPath: '  C:\\models\\x.gguf  ',
        gpu: 'cuda',
        contextSize: 2048,
        maxTokens: 10,
        temperature: 9,
        gpuLayers: 'bogus',
      },
    });
    const harness = createSpawnHarness();
    const host = createLocalLlamaHost({
      store,
      spawnWorker: harness.spawnWorker,
      loadModule: async () => ({ getLlama: jest.fn() }),
    });

    expect(host.getConfig()).toEqual({
      modelPath: 'C:\\models\\x.gguf',
      contextSize: 2048,
      gpu: 'cuda',
      gpuLayers: 'auto',
      maxTokens: 64,
      temperature: 2,
    });
    expect(host.getStatus()).toMatchObject({
      modelPath: 'C:\\models\\x.gguf',
      modelName: 'x.gguf',
      gpu: 'cuda',
      contextSize: 2048,
      available: null,
      loaded: false,
      loading: false,
      gpuBackend: null,
      error: null,
    });
  });

  test('saveConfig normalizes, persists, and notifies a live worker', async () => {
    const { host, store, harness } = createHost();

    const saved = host.saveConfig({
      modelPath: '  /models/a.gguf  ',
      contextSize: 10,
      gpu: 'vulkan',
      maxTokens: 9999999,
      temperature: 9,
      unknownKey: 'ignored',
    });
    expect(saved).toEqual({
      modelPath: '/models/a.gguf',
      contextSize: 512,
      gpu: 'vulkan',
      gpuLayers: 'auto',
      maxTokens: 131072,
      temperature: 2,
    });
    expect(store.set).toHaveBeenCalledWith('localLlama', saved);
    expect(host.getConfig()).toEqual(saved);
    expect(host.getConfig()).not.toBe(saved);
    expect(harness.spawnWorker).not.toHaveBeenCalled();

    const loadPromise = host.loadModel();
    const adapter = harness.adapters[0];
    const loadRequest = adapter.lastRequest();
    const loadedStatus = statusSnapshot({
      loaded: true,
      modelPath: '/models/a.gguf',
      modelName: 'a.gguf',
      gpu: 'vulkan',
    });
    respondOk(adapter, loadRequest, loadedStatus, {
      status: loadedStatus,
      config: saved,
    });
    await loadPromise;

    const next = host.saveConfig({ contextSize: 4096 });
    expect(next).toEqual({ ...saved, contextSize: 4096 });
    expect(adapter.sent[adapter.sent.length - 1]).toEqual({
      type: 'setConfig',
      config: next,
    });
  });
});

describe('LocalLlamaHost model lifecycle', () => {
  test('loadModel spawns a worker lazily with init and updates cached status', async () => {
    const store = createFakeStore();
    const harness = createSpawnHarness();
    const host = createLocalLlamaHost({
      store,
      spawnWorker: harness.spawnWorker,
      appVersion: '5.1.5',
      platform: 'win32',
      loadModule: async () => ({ getLlama: jest.fn() }),
    });

    expect(host.isRunning()).toBe(false);
    expect(harness.spawnWorker).not.toHaveBeenCalled();

    const promise = host.loadModel({ modelPath: MODEL_PATH, gpu: 'vulkan' });
    expect(host.isRunning()).toBe(true);
    expect(host.getStatus().loading).toBe(true);
    expect(harness.spawnWorker).toHaveBeenCalledTimes(1);

    const adapter = harness.adapters[0];
    expect(adapter.sent[0]).toEqual({
      type: 'init',
      config: host.getConfig(),
      appVersion: '5.1.5',
      platform: 'win32',
    });
    const request = adapter.sent[1];
    expect(request).toEqual({
      type: 'request',
      id: request.id,
      method: 'loadModel',
      params: { overrides: { modelPath: MODEL_PATH, gpu: 'vulkan' } },
    });

    const loadedStatus = statusSnapshot({
      loaded: true,
      modelPath: MODEL_PATH,
      modelName: MODEL_NAME,
      gpu: 'vulkan',
      gpuBackend: 'vulkan',
    });
    const loadedConfig = normalizeConfig({ modelPath: MODEL_PATH, gpu: 'vulkan' });
    respondOk(adapter, request, loadedStatus, {
      status: loadedStatus,
      config: loadedConfig,
    });

    await expect(promise).resolves.toEqual(loadedStatus);
    expect(host.getStatus()).toEqual(loadedStatus);
    expect(host.getConfig()).toEqual(loadedConfig);
    expect(store.set).toHaveBeenCalledWith('localLlama', loadedConfig);
  });

  test('loadModel maps worker errors and records the failure status', async () => {
    const { host, harness } = createHost();
    const promise = host.loadModel({ modelPath: '/models/bad.gguf' });
    const adapter = harness.adapters[0];
    const request = adapter.lastRequest();
    const failureStatus = statusSnapshot({
      loaded: false,
      modelPath: '/models/bad.gguf',
      modelName: 'bad.gguf',
      error: 'bad',
    });
    const failedConfig = normalizeConfig({ modelPath: '/models/bad.gguf' });
    respondError(
      adapter,
      request,
      { message: 'bad', code: 'local_model_invalid' },
      { status: failureStatus, config: failedConfig }
    );

    const err = await promise.then(
      () => null,
      (caught) => caught
    );
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('bad');
    expect(err.code).toBe('local_model_invalid');
    expect(err.status).toEqual(failureStatus);
    expect(host.getStatus()).toMatchObject({
      loaded: false,
      loading: false,
      error: 'bad',
      modelPath: '/models/bad.gguf',
    });
    expect(host.getConfig()).toEqual(failedConfig);
  });

  test('generate forwards tokens and abort messages through the worker', async () => {
    const { host, harness } = createHost();
    const controller = new AbortController();
    const onToken = jest.fn();
    const promise = host.generate({
      system: 'Be brief.',
      messages: [{ role: 'user', content: 'Hello' }],
      maxTokens: 32,
      temperature: 0.2,
      signal: controller.signal,
      onToken,
    });
    const adapter = harness.adapters[0];
    const request = adapter.lastRequest();
    expect(request).toEqual({
      type: 'request',
      id: request.id,
      method: 'generate',
      params: {
        system: 'Be brief.',
        messages: [{ role: 'user', content: 'Hello' }],
        maxTokens: 32,
        temperature: 0.2,
      },
    });

    adapter.emitMessage({ type: 'token', id: request.id, chunk: 'Hel' });
    adapter.emitMessage({ type: 'token', id: request.id, chunk: 'lo' });
    expect(onToken.mock.calls).toEqual([['Hel'], ['lo']]);

    controller.abort();
    const abortMessage = adapter.sent.find((message) => message.type === 'abort');
    expect(abortMessage).toEqual({ type: 'abort', id: request.id });

    const result = {
      content: 'Hel',
      aborted: true,
      stopReason: 'abort',
      gpuBackend: 'cpu',
      modelName: MODEL_NAME,
    };
    respondOk(adapter, request, result, {
      status: statusSnapshot({ loaded: true, gpuBackend: 'cpu' }),
      config: host.getConfig(),
    });
    await expect(promise).resolves.toEqual(result);
  });

  test('generate sends an abort immediately when the signal is already aborted', async () => {
    const { host, harness } = createHost();
    const controller = new AbortController();
    controller.abort();
    const promise = host.generate({
      messages: [{ role: 'user', content: 'Hello' }],
      signal: controller.signal,
    });
    const adapter = harness.adapters[0];
    const [request] = adapter.requests();
    expect(adapter.sent.map((message) => message.type)).toEqual([
      'init',
      'request',
      'abort',
    ]);
    expect(adapter.sent[2]).toEqual({ type: 'abort', id: request.id });

    respondOk(
      adapter,
      request,
      { content: '', aborted: true, stopReason: 'abort', gpuBackend: null, modelName: '' },
      { config: host.getConfig() }
    );
    await expect(promise).resolves.toMatchObject({ aborted: true });
  });

  test('generate rejects with the worker error message and code', async () => {
    const { host, harness } = createHost();
    const promise = host.generate({ messages: [{ role: 'user', content: 'Hi' }] });
    const adapter = harness.adapters[0];
    const request = adapter.lastRequest();
    respondError(
      adapter,
      request,
      { message: 'A local generation is already in progress.', code: 'local_busy' },
      {
        status: statusSnapshot({
          loaded: true,
          error: 'A local generation is already in progress.',
        }),
        config: host.getConfig(),
      }
    );

    const err = await promise.then(
      () => null,
      (caught) => caught
    );
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('A local generation is already in progress.');
    expect(err.code).toBe('local_busy');
    expect(host.getStatus().error).toBe('A local generation is already in progress.');
  });

  test('unloadModel kills the worker, rejects pending work, and respawns on demand', async () => {
    const { host, harness } = createHost();
    const generation = host
      .generate({ messages: [{ role: 'user', content: 'Hi' }] })
      .then(
        () => null,
        (caught) => caught
      );
    expect(harness.spawnWorker).toHaveBeenCalledTimes(1);
    const firstAdapter = harness.adapters[0];
    expect(firstAdapter.sent[0].type).toBe('init');
    expect(host.isRunning()).toBe(true);

    const status = await host.unloadModel();
    expect(firstAdapter.killed).toBe(true);
    expect(status).toMatchObject({
      loaded: false,
      loading: false,
      gpuBackend: null,
      error: null,
    });
    expect(host.isRunning()).toBe(false);

    const generationError = await generation;
    expect(generationError).toBeInstanceOf(Error);
    expect(generationError.message).toBe('The local model was unloaded.');
    expect(generationError.code).toBe('local_unloaded');

    await flush();
    expect(host.getStatus()).toMatchObject({
      loaded: false,
      gpuBackend: null,
      error: null,
    });

    const loadPromise = host.loadModel({ modelPath: MODEL_PATH });
    expect(harness.spawnWorker).toHaveBeenCalledTimes(2);
    const secondAdapter = harness.adapters[1];
    expect(secondAdapter).not.toBe(firstAdapter);
    expect(secondAdapter.sent[0]).toMatchObject({
      type: 'init',
      config: host.getConfig(),
    });
    const request = secondAdapter.lastRequest();
    const loadedStatus = statusSnapshot({
      loaded: true,
      modelPath: MODEL_PATH,
      modelName: MODEL_NAME,
      gpuBackend: 'cpu',
    });
    respondOk(secondAdapter, request, loadedStatus, {
      status: loadedStatus,
      config: normalizeConfig({ modelPath: MODEL_PATH }),
    });
    await loadPromise;
    expect(host.getStatus().loaded).toBe(true);
  });

  test('unloadModel resolves when the worker never exits and ignores its late exit', async () => {
    const harness = createSpawnHarness({ autoExitOnKill: false });
    const { host } = createHost({ harness, options: { killExitTimeoutMs: 20 } });
    const generation = host
      .generate({ messages: [{ role: 'user', content: 'Hi' }] })
      .then(
        () => null,
        (caught) => caught
      );
    const firstAdapter = harness.adapters[0];

    const started = Date.now();
    const status = await host.unloadModel();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(firstAdapter.killed).toBe(true);
    expect(status).toMatchObject({
      loaded: false,
      loading: false,
      gpuBackend: null,
      error: null,
    });
    const generationError = await generation;
    expect(generationError.code).toBe('local_unloaded');

    const loadPromise = host.loadModel({ modelPath: MODEL_PATH });
    expect(harness.spawnWorker).toHaveBeenCalledTimes(2);
    const secondAdapter = harness.adapters[1];
    const request = secondAdapter.lastRequest();
    const loadedStatus = statusSnapshot({
      loaded: true,
      modelPath: MODEL_PATH,
      modelName: MODEL_NAME,
      gpuBackend: 'cpu',
    });
    respondOk(secondAdapter, request, loadedStatus, {
      status: loadedStatus,
      config: normalizeConfig({ modelPath: MODEL_PATH }),
    });
    await loadPromise;
    expect(host.getStatus().loaded).toBe(true);

    firstAdapter.emitExit(1, null);
    await flush();
    expect(host.isRunning()).toBe(true);
    expect(host.getStatus()).toMatchObject({
      loaded: true,
      gpuBackend: 'cpu',
      error: null,
    });
  });

  test('an unexpected worker exit rejects pending requests and marks the engine stopped', async () => {
    const { host, harness } = createHost();
    const firstLoad = host.loadModel({ modelPath: MODEL_PATH });
    const firstAdapter = harness.adapters[0];
    const firstRequest = firstAdapter.lastRequest();
    const loadedStatus = statusSnapshot({
      loaded: true,
      modelPath: MODEL_PATH,
      modelName: MODEL_NAME,
      gpuBackend: 'cpu',
    });
    respondOk(firstAdapter, firstRequest, loadedStatus, {
      status: loadedStatus,
      config: normalizeConfig({ modelPath: MODEL_PATH }),
    });
    await firstLoad;
    expect(host.getStatus().loaded).toBe(true);

    const generation = host.generate({ messages: [{ role: 'user', content: 'Hi' }] });
    firstAdapter.emitExit(1, null);

    const err = await generation.then(
      () => null,
      (caught) => caught
    );
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('The local model process stopped unexpectedly.');
    expect(err.code).toBe('local_worker_exited');
    expect(host.isRunning()).toBe(false);
    expect(host.getStatus()).toMatchObject({
      loaded: false,
      loading: false,
      gpuBackend: null,
      error: 'The local model process stopped unexpectedly.',
    });

    const nextLoad = host.loadModel();
    expect(harness.spawnWorker).toHaveBeenCalledTimes(2);
    const secondAdapter = harness.adapters[1];
    expect(secondAdapter.sent[0].type).toBe('init');
    const request = secondAdapter.lastRequest();
    const recoveredStatus = statusSnapshot({
      loaded: true,
      modelPath: MODEL_PATH,
      modelName: MODEL_NAME,
    });
    respondOk(secondAdapter, request, recoveredStatus, {
      status: recoveredStatus,
      config: host.getConfig(),
    });
    await nextLoad;
    expect(host.getStatus()).toMatchObject({ loaded: true, error: null });
  });

  test('dispose kills the worker and rejects pending and later requests', async () => {
    const { host, harness } = createHost();
    const pendingGeneration = host
      .generate({
        messages: [{ role: 'user', content: 'Hi' }],
      })
      .then(
        () => null,
        (caught) => caught
      );
    const adapter = harness.adapters[0];
    expect(host.isRunning()).toBe(true);

    const status = await host.dispose();
    expect(adapter.killed).toBe(true);
    expect(status).toMatchObject({
      loaded: false,
      loading: false,
      gpuBackend: null,
      error: null,
    });
    expect(host.isRunning()).toBe(false);

    const pendingError = await pendingGeneration;
    expect(pendingError).toBeInstanceOf(Error);
    expect(pendingError.code).toBe('local_disposed');
    expect(pendingError.message).toBe('The local model host was shut down.');

    const laterError = await host
      .generate({ messages: [{ role: 'user', content: 'Hi' }] })
      .then(
        () => null,
        (caught) => caught
      );
    expect(laterError).toBeInstanceOf(Error);
    expect(laterError.code).toBe('local_disposed');
    await expect(host.embed(['alpha'])).rejects.toMatchObject({ code: 'local_disposed' });
    expect(harness.spawnWorker).toHaveBeenCalledTimes(1);
  });

  test('detectGpu and embed proxy requests to the worker', async () => {
    const { host, harness } = createHost();
    const gpuPromise = host.detectGpu();
    const adapter = harness.adapters[0];
    const gpuRequest = adapter.lastRequest();
    expect(gpuRequest).toMatchObject({ method: 'detectGpu', params: {} });
    const gpuResult = { available: true, gpuTypes: ['vulkan', 'cpu'], recommended: 'vulkan' };
    respondOk(adapter, gpuRequest, gpuResult, { config: host.getConfig() });
    await expect(gpuPromise).resolves.toEqual(gpuResult);

    const embedPromise = host.embed(['alpha', 'beta']);
    const embedRequest = adapter.lastRequest();
    expect(embedRequest).toMatchObject({
      method: 'embed',
      params: { texts: ['alpha', 'beta'] },
    });
    const vectors = [
      [0.1, 0.2],
      [0.3, 0.4],
    ];
    respondOk(adapter, embedRequest, vectors, { config: host.getConfig() });
    await expect(embedPromise).resolves.toEqual(vectors);
  });

  test('detectGpu reports worker errors as an unavailable result', async () => {
    const { host, harness } = createHost();
    const promise = host.detectGpu();
    const adapter = harness.adapters[0];
    respondError(
      adapter,
      adapter.lastRequest(),
      { message: 'GPU detection failed.', code: 'local_generation_failed' },
      { config: host.getConfig() }
    );
    await expect(promise).resolves.toEqual({
      available: false,
      gpuTypes: [],
      recommended: null,
      error: 'GPU detection failed.',
    });
  });
});

describe('LocalLlamaHost checkAvailability', () => {
  test('uses the injected module without spawning a worker', async () => {
    const loadModule = jest.fn(async () => ({
      getLlama: jest.fn(),
      getModuleVersion: async () => '3.22.5',
    }));
    const { host, harness } = createHost({ options: { loadModule } });

    await expect(host.checkAvailability()).resolves.toEqual({
      available: true,
      version: '3.22.5',
    });
    expect(loadModule).toHaveBeenCalledTimes(1);
    expect(harness.spawnWorker).not.toHaveBeenCalled();
    expect(host.isRunning()).toBe(false);
    expect(host.getStatus().available).toBe(true);

    await expect(host.checkAvailability()).resolves.toEqual({
      available: true,
      version: '3.22.5',
    });
    expect(loadModule).toHaveBeenCalledTimes(1);
  });

  test('resolves a default export and falls back to appVersion for the version', async () => {
    const defaultExportHost = createHost({
      options: {
        loadModule: async () => ({
          default: { getLlama: jest.fn(), version: '1.2.3' },
        }),
      },
    });
    await expect(defaultExportHost.host.checkAvailability()).resolves.toEqual({
      available: true,
      version: '1.2.3',
    });

    const appVersionHost = createHost({
      options: {
        appVersion: '5.1.5',
        loadModule: async () => ({ getLlama: jest.fn() }),
      },
    });
    await expect(appVersionHost.host.checkAvailability()).resolves.toEqual({
      available: true,
      version: '5.1.5',
    });
  });

  test('reports a module without getLlama as unavailable', async () => {
    const { host, harness } = createHost({
      options: { loadModule: async () => ({ version: '3.22.5' }) },
    });
    await expect(host.checkAvailability()).resolves.toEqual({
      available: false,
      error: 'node-llama-cpp is missing the getLlama export.',
    });
    expect(host.getStatus().available).toBe(false);
    expect(harness.spawnWorker).not.toHaveBeenCalled();
  });

  test('sanitizes load failures and caps long messages', async () => {
    const { host } = createHost({
      options: {
        loadModule: async () => {
          throw new Error('cannot\tload\n  module   now');
        },
      },
    });
    await expect(host.checkAvailability()).resolves.toEqual({
      available: false,
      error: 'cannot load module now',
    });
    expect(host.getStatus().available).toBe(false);

    const longHost = createHost({
      options: {
        loadModule: async () => {
          throw new Error('x'.repeat(400));
        },
      },
    });
    const result = await longHost.host.checkAvailability();
    expect(result.available).toBe(false);
    expect(result.error).toHaveLength(300);
    expect(result.error.endsWith('...')).toBe(true);
  });
});

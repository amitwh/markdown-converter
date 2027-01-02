/**
 * @jest-environment node
 *
 * LocalLlama tests — no real node-llama-cpp import, no real filesystem, no
 * native binaries. `loadModule`, `fsImpl` and `store` are all injected fakes.
 */
const {
  DEFAULT_LOCAL_LLAMA_CONFIG,
  GPU_MODES,
  normalizeConfig,
  validateModelPath,
  mapGpuOption,
  mapGpuLayers,
  detectNvidiaGpu,
  createLocalLlamaManager,
} = require('../../src/main/LocalLlama');

const MODEL_PATH = '/models/qwen2.5-7b-instruct-q4_k_m.gguf';
const MODEL_NAME = 'qwen2.5-7b-instruct-q4_k_m.gguf';

function createFakeFs(options = {}) {
  const state = {
    exists: options.exists !== undefined ? options.exists : true,
    isFile: options.isFile !== undefined ? options.isFile : true,
    existsThrows: options.existsThrows || null,
    statThrows: options.statThrows || null,
    accessThrows: options.accessThrows || null,
  };
  const fsys = {
    constants: { R_OK: 4 },
    existsSync: jest.fn(() => {
      if (state.existsThrows) throw state.existsThrows;
      return state.exists;
    }),
    statSync: jest.fn(() => {
      if (state.statThrows) throw state.statThrows;
      return { isFile: () => state.isFile };
    }),
    accessSync: jest.fn(() => {
      if (state.accessThrows) throw state.accessThrows;
    }),
  };
  return { fsys, state };
}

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

function createFakeLlamaModule(options = {}) {
  const state = {
    version: options.version === undefined ? '3.22.5' : options.version,
    gpuTypes: options.gpuTypes !== undefined ? options.gpuTypes : ['vulkan', false],
    llamaGpu: Object.prototype.hasOwnProperty.call(options, 'llamaGpu')
      ? options.llamaGpu
      : 'vulkan',
    disposeOrder: [],
    sessionOptions: [],
    sessionHistories: [],
    sessionDisposeOptions: [],
    promptCalls: [],
    embeddingInputs: [],
    sessions: [],
    getLlamaOptions: null,
    loadModelOptions: null,
    contextOptions: null,
    embeddingContextOptions: null,
    failGetLlama: options.failGetLlama || null,
    failLoadModel: options.failLoadModel || null,
    failCreateContext: options.failCreateContext || null,
    failCreateEmbeddingContext: options.failCreateEmbeddingContext || null,
    failGetLlamaGpuTypes: options.failGetLlamaGpuTypes || null,
    failGetEmbeddingFor: options.failGetEmbeddingFor || null,
    promptHandler:
      options.promptHandler ||
      (async (prompt, promptOptions) => {
        if (promptOptions && typeof promptOptions.onTextChunk === 'function') {
          promptOptions.onTextChunk('Hello');
        }
        return 'Hello';
      }),
    embeddingHandler: options.embeddingHandler || (() => ({ vector: [0.1, 0.2, 0.3] })),
  };

  const sequence = { id: 'sequence-1' };

  const embeddingContext = {
    getEmbeddingFor: jest.fn(async (input) => {
      state.embeddingInputs.push(input);
      if (state.failGetEmbeddingFor) throw state.failGetEmbeddingFor;
      return state.embeddingHandler(input);
    }),
    dispose: jest.fn(async () => {
      state.disposeOrder.push('embeddingContext');
    }),
  };

  const context = {
    getSequence: jest.fn(() => sequence),
    dispose: jest.fn(async () => {
      state.disposeOrder.push('context');
    }),
  };

  const model = {
    createContext: jest.fn(async (contextOptions) => {
      state.contextOptions = contextOptions;
      if (state.failCreateContext) throw state.failCreateContext;
      return context;
    }),
    dispose: jest.fn(async () => {
      state.disposeOrder.push('model');
    }),
  };

  if (!options.noEmbeddingSupport) {
    model.createEmbeddingContext = jest.fn(async (embeddingOptions) => {
      state.embeddingContextOptions = embeddingOptions;
      if (state.failCreateEmbeddingContext) throw state.failCreateEmbeddingContext;
      return embeddingContext;
    });
  }

  const llama = {
    gpu: state.llamaGpu,
    getVramState: jest.fn(async () => ({ total: 1, free: 1, unifiedSize: 0 })),
    loadModel: jest.fn(async (loadOptions) => {
      state.loadModelOptions = loadOptions;
      if (state.failLoadModel) throw state.failLoadModel;
      return model;
    }),
    dispose: jest.fn(async () => {
      state.disposeOrder.push('llama');
    }),
  };

  function FakeLlamaChatSession(sessionOptions) {
    state.sessionOptions.push(sessionOptions);
    this.options = sessionOptions;
    this.setChatHistory = jest.fn((history) => {
      state.sessionHistories.push(history);
    });
    this.prompt = jest.fn(async (prompt, promptOptions) => {
      state.promptCalls.push({ prompt, options: promptOptions });
      return state.promptHandler(prompt, promptOptions);
    });
    this.dispose = jest.fn(async (disposeOptions) => {
      state.sessionDisposeOptions.push(disposeOptions);
    });
    state.sessions.push(this);
  }

  const getLlama = jest.fn(async (llamaOptions) => {
    state.getLlamaOptions = llamaOptions;
    if (state.failGetLlama) throw state.failGetLlama;
    return llama;
  });

  const getLlamaGpuTypes = jest.fn(async () => {
    if (state.failGetLlamaGpuTypes) throw state.failGetLlamaGpuTypes;
    return state.gpuTypes;
  });

  const getModuleVersion = jest.fn(async () => state.version);

  const mod = {
    getLlama,
    getLlamaGpuTypes,
    getModuleVersion,
    LlamaChatSession: FakeLlamaChatSession,
  };
  if (options.omitGetLlamaGpuTypes) delete mod.getLlamaGpuTypes;
  if (options.omitGetModuleVersion) delete mod.getModuleVersion;
  if (options.noChatSession) delete mod.LlamaChatSession;
  if (options.omitGetLlama) delete mod.getLlama;

  return {
    mod,
    state,
    llama,
    model,
    context,
    embeddingContext,
    sequence,
    getLlama,
    getLlamaGpuTypes,
    getModuleVersion,
  };
}

function makeHarness({
  moduleOptions,
  fsOptions,
  store: storeOption,
  initialStore,
  loadModule: customLoader,
  appVersion,
  platform,
  detectNvidia,
  execFileImpl,
  env,
  disposeTimeoutMs,
} = {}) {
  const fake = createFakeLlamaModule(moduleOptions);
  const fakeFs = createFakeFs(fsOptions);
  const store = storeOption || createFakeStore(initialStore);
  const loadModule = jest.fn(customLoader || (async () => fake.mod));
  const resolvedDetectNvidia =
    detectNvidia ||
    jest.fn(async () => ({ present: false, name: null, driverVersion: null, source: '' }));
  const manager = createLocalLlamaManager({
    store,
    fsImpl: fakeFs.fsys,
    loadModule,
    appVersion,
    platform,
    detectNvidia: resolvedDetectNvidia,
    execFileImpl,
    env,
    disposeTimeoutMs,
  });
  return {
    manager,
    loadModule,
    store,
    fs: fakeFs.fsys,
    fsState: fakeFs.state,
    fake,
    mod: fake.mod,
    state: fake.state,
    llama: fake.llama,
    model: fake.model,
    context: fake.context,
    embeddingContext: fake.embeddingContext,
    sequence: fake.sequence,
  };
}

async function loadedHarness(moduleOptions, managerOptions = {}) {
  const h = makeHarness({ moduleOptions, ...managerOptions });
  h.manager.saveConfig({ modelPath: MODEL_PATH });
  await h.manager.loadModel();
  return h;
}

function waitTick() {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe('LocalLlama', () => {
  describe('lazy module loading', () => {
    it('does not import node-llama-cpp on require or basic config/status usage', () => {
      // No injected loader: if the module eagerly imported node-llama-cpp
      // (not installed in this checkout) this would throw.
      const manager = createLocalLlamaManager({});
      const status = manager.getStatus();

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
      expect(manager.getConfig()).toEqual(DEFAULT_LOCAL_LLAMA_CONFIG);
      expect(manager.saveConfig({ contextSize: 2048 }).contextSize).toBe(2048);
    });

    it('never calls loadModule for status/config operations', () => {
      const h = makeHarness();
      h.manager.getStatus();
      h.manager.getConfig();
      h.manager.saveConfig({ modelPath: MODEL_PATH });
      validateModelPath(MODEL_PATH, { fsImpl: h.fs });

      expect(h.loadModule).not.toHaveBeenCalled();
    });
  });

  describe('normalizeConfig', () => {
    it('returns defaults for missing/invalid input', () => {
      expect(normalizeConfig()).toEqual(DEFAULT_LOCAL_LLAMA_CONFIG);
      expect(normalizeConfig(null)).toEqual(DEFAULT_LOCAL_LLAMA_CONFIG);
      expect(normalizeConfig('not-an-object')).toEqual(DEFAULT_LOCAL_LLAMA_CONFIG);
      expect(DEFAULT_LOCAL_LLAMA_CONFIG).toEqual({
        modelPath: '',
        contextSize: 4096,
        gpu: 'auto',
        gpuLayers: 'auto',
        maxTokens: 1024,
        temperature: 0.7,
      });
      expect(GPU_MODES).toEqual(['auto', 'metal', 'cuda', 'vulkan', 'cpu']);
    });

    it('trims modelPath and rejects non-strings and control characters', () => {
      expect(normalizeConfig({ modelPath: '  /models/a.gguf  ' }).modelPath).toBe('/models/a.gguf');
      expect(normalizeConfig({ modelPath: 42 }).modelPath).toBe('');
      expect(normalizeConfig({ modelPath: null }).modelPath).toBe('');
      expect(normalizeConfig({ modelPath: '/models/a\n.gguf' }).modelPath).toBe('');
    });

    it('rounds and clamps numeric bounds', () => {
      expect(normalizeConfig({ contextSize: 100 }).contextSize).toBe(512);
      expect(normalizeConfig({ contextSize: 999999 }).contextSize).toBe(131072);
      expect(normalizeConfig({ contextSize: 2048.6 }).contextSize).toBe(2049);
      expect(normalizeConfig({ contextSize: 'bad' }).contextSize).toBe(4096);
      expect(normalizeConfig({ contextSize: Infinity }).contextSize).toBe(4096);

      expect(normalizeConfig({ maxTokens: 1 }).maxTokens).toBe(64);
      expect(normalizeConfig({ maxTokens: 999999 }).maxTokens).toBe(131072);
      expect(normalizeConfig({ maxTokens: 512.4 }).maxTokens).toBe(512);
      expect(normalizeConfig({ maxTokens: 'bad' }).maxTokens).toBe(1024);

      expect(normalizeConfig({ temperature: -1 }).temperature).toBe(0);
      expect(normalizeConfig({ temperature: 9 }).temperature).toBe(2);
      expect(normalizeConfig({ temperature: '1.25' }).temperature).toBe(1.25);
      expect(normalizeConfig({ temperature: 'hot' }).temperature).toBe(0.7);
    });

    it('validates gpu mode and gpuLayers', () => {
      for (const mode of GPU_MODES) {
        expect(normalizeConfig({ gpu: mode }).gpu).toBe(mode);
      }
      expect(normalizeConfig({ gpu: 'CUDA' }).gpu).toBe('auto');
      expect(normalizeConfig({ gpu: 'directx' }).gpu).toBe('auto');

      expect(normalizeConfig({ gpuLayers: 'auto' }).gpuLayers).toBe('auto');
      expect(normalizeConfig({ gpuLayers: 'max' }).gpuLayers).toBe('max');
      expect(normalizeConfig({ gpuLayers: 0 }).gpuLayers).toBe(0);
      expect(normalizeConfig({ gpuLayers: 999 }).gpuLayers).toBe(999);
      expect(normalizeConfig({ gpuLayers: 12.6 }).gpuLayers).toBe(13);
      expect(normalizeConfig({ gpuLayers: '20' }).gpuLayers).toBe(20);
      expect(normalizeConfig({ gpuLayers: -1 }).gpuLayers).toBe('auto');
      expect(normalizeConfig({ gpuLayers: 1000 }).gpuLayers).toBe('auto');
      expect(normalizeConfig({ gpuLayers: 'many' }).gpuLayers).toBe('auto');
    });

    it('drops unknown keys', () => {
      const normalized = normalizeConfig({ apiKey: 'secret', extra: true });
      expect(Object.keys(normalized).sort()).toEqual(
        ['contextSize', 'gpu', 'gpuLayers', 'maxTokens', 'modelPath', 'temperature'].sort()
      );
    });
  });

  describe('validateModelPath', () => {
    it('accepts an existing readable .gguf file (case-insensitive extension)', () => {
      const { fsys } = createFakeFs();
      expect(validateModelPath(MODEL_PATH, { fsImpl: fsys })).toEqual({ ok: true });
      expect(validateModelPath('/models/a.GGUF', { fsImpl: fsys })).toEqual({ ok: true });
      expect(fsys.existsSync).toHaveBeenCalledWith(MODEL_PATH);
      expect(fsys.accessSync).toHaveBeenCalledWith(MODEL_PATH, 4);
    });

    it('rejects empty, non-string and non-gguf paths', () => {
      const { fsys } = createFakeFs();
      expect(validateModelPath('', { fsImpl: fsys })).toEqual({
        ok: false,
        error: 'Model path is required.',
      });
      expect(validateModelPath('   ', { fsImpl: fsys }).ok).toBe(false);
      expect(validateModelPath(null, { fsImpl: fsys }).ok).toBe(false);
      expect(validateModelPath('/models/a.bin', { fsImpl: fsys }).error).toMatch(/\.gguf/);
      expect(validateModelPath('/models/a.gguf\0', { fsImpl: fsys }).error).toMatch(
        /invalid characters/
      );
      expect(fsys.existsSync).not.toHaveBeenCalled();
    });

    it('reports missing files, non-files and unreadable files', () => {
      expect(
        validateModelPath(MODEL_PATH, { fsImpl: createFakeFs({ exists: false }).fsys }).error
      ).toMatch(/not found/);

      expect(
        validateModelPath(MODEL_PATH, { fsImpl: createFakeFs({ isFile: false }).fsys }).error
      ).toMatch(/not a regular file/);

      expect(
        validateModelPath(MODEL_PATH, {
          fsImpl: createFakeFs({ accessThrows: new Error('EACCES') }).fsys,
        }).error
      ).toMatch(/not readable/);
    });

    it('handles filesystem errors gracefully', () => {
      expect(
        validateModelPath(MODEL_PATH, {
          fsImpl: createFakeFs({ existsThrows: new Error('EIO') }).fsys,
        }).ok
      ).toBe(false);
      expect(
        validateModelPath(MODEL_PATH, {
          fsImpl: createFakeFs({ statThrows: new Error('EIO') }).fsys,
        }).error
      ).toMatch(/could not be read/);
    });
  });

  describe('mapGpuOption / mapGpuLayers', () => {
    it('maps GPU modes, with cpu -> false', () => {
      expect(mapGpuOption('auto')).toBe('auto');
      expect(mapGpuOption('metal')).toBe('metal');
      expect(mapGpuOption('cuda')).toBe('cuda');
      expect(mapGpuOption('vulkan')).toBe('vulkan');
      expect(mapGpuOption('cpu')).toBe(false);
      expect(mapGpuOption('bogus')).toBe('auto');
    });

    it('maps gpuLayers values', () => {
      expect(mapGpuLayers('auto')).toBe('auto');
      expect(mapGpuLayers('max')).toBe('max');
      expect(mapGpuLayers(0)).toBe(0);
      expect(mapGpuLayers(32)).toBe(32);
      expect(mapGpuLayers(999)).toBe(999);
      expect(mapGpuLayers(1000)).toBe('auto');
      expect(mapGpuLayers(-5)).toBe('auto');
      expect(mapGpuLayers('nope')).toBe('auto');
    });
  });

  describe('config persistence', () => {
    it('loads and normalizes persisted config from the store', () => {
      const h = makeHarness({
        initialStore: {
          localLlama: {
            modelPath: '  /models/stored.gguf ',
            contextSize: 999999,
            gpu: 'nope',
            gpuLayers: 12.7,
            maxTokens: 1,
            temperature: 5,
          },
        },
      });
      expect(h.store.get).toHaveBeenCalledWith('localLlama', null);
      expect(h.manager.getConfig()).toEqual({
        modelPath: '/models/stored.gguf',
        contextSize: 131072,
        gpu: 'auto',
        gpuLayers: 13,
        maxTokens: 64,
        temperature: 2,
      });
      expect(h.loadModule).not.toHaveBeenCalled();
    });

    it('saveConfig merges patch, persists under localLlama, and returns a copy', () => {
      const h = makeHarness();
      const saved = h.manager.saveConfig({ modelPath: MODEL_PATH, gpu: 'vulkan', maxTokens: 500 });

      expect(saved).toEqual({
        modelPath: MODEL_PATH,
        contextSize: 4096,
        gpu: 'vulkan',
        gpuLayers: 'auto',
        maxTokens: 500,
        temperature: 0.7,
      });
      expect(h.store.set).toHaveBeenCalledWith('localLlama', saved);
      expect(h.store.data.get('localLlama')).toEqual(saved);

      saved.gpu = 'cpu';
      expect(h.manager.getConfig().gpu).toBe('vulkan');

      h.manager.saveConfig({ contextSize: 8192 });
      expect(h.manager.getConfig().contextSize).toBe(8192);
      expect(h.manager.getConfig().modelPath).toBe(MODEL_PATH);
      expect(h.manager.getConfig().gpu).toBe('vulkan');

      h.manager.saveConfig({ gpu: 'invalid', contextSize: undefined });
      expect(h.manager.getConfig().gpu).toBe('auto');
      expect(h.manager.getConfig().contextSize).toBe(8192);
    });
  });

  describe('checkAvailability', () => {
    it('reports available and version without loading a model or native binary', async () => {
      const h = makeHarness();
      const result = await h.manager.checkAvailability();

      expect(result).toEqual({ available: true, version: '3.22.5' });
      expect(h.loadModule).toHaveBeenCalledTimes(1);
      expect(h.fake.getLlama).not.toHaveBeenCalled();
      expect(h.manager.getStatus().available).toBe(true);
      expect(h.manager.getStatus().loaded).toBe(false);

      // Cached module: a second check does not invoke the loader again.
      const second = await h.manager.checkAvailability();
      expect(second).toEqual({ available: true, version: '3.22.5' });
      expect(h.loadModule).toHaveBeenCalledTimes(1);
    });

    it('falls back to module.version and then appVersion', async () => {
      const withVersionProp = makeHarness({ appVersion: '4.19.2' });
      delete withVersionProp.mod.getModuleVersion;
      withVersionProp.mod.version = '3.20.0';
      await expect(withVersionProp.manager.checkAvailability()).resolves.toEqual({
        available: true,
        version: '3.20.0',
      });

      const h = makeHarness({
        moduleOptions: { omitGetModuleVersion: true },
        appVersion: '4.19.2',
      });
      delete h.mod.getModuleVersion;
      const first = await h.manager.checkAvailability();
      expect(first).toEqual({ available: true, version: '4.19.2' });
    });

    it('returns available:false with a truncated, sanitized loader error', async () => {
      const longMessage = `Cannot find package 'node-llama-cpp'\n    at ${'x'.repeat(500)}`;
      const h = makeHarness({
        loadModule: jest.fn(async () => {
          throw new Error(longMessage);
        }),
      });

      const result = await h.manager.checkAvailability();
      expect(result.available).toBe(false);
      expect(result.version).toBeUndefined();
      expect(result.error).toMatch(/^Cannot find package 'node-llama-cpp'/);
      expect(result.error.length).toBeLessThanOrEqual(300);
      expect(result.error).not.toMatch(/\n/);
      expect(result.error).not.toMatch(/\s{2,}/);
      expect(h.manager.getStatus().available).toBe(false);
    });

    it('returns available:false when the loader returns nothing or a module without getLlama', async () => {
      const nullHarness = makeHarness({ loadModule: jest.fn(async () => null) });
      const nullResult = await nullHarness.manager.checkAvailability();
      expect(nullResult.available).toBe(false);
      expect(nullResult.error).toMatch(/could not be loaded/);

      const noGetLlama = makeHarness({ moduleOptions: { omitGetLlama: true } });
      const noGetLlamaResult = await noGetLlama.manager.checkAvailability();
      expect(noGetLlamaResult.available).toBe(false);
      expect(noGetLlamaResult.error).toMatch(/getLlama/);
      expect(noGetLlama.manager.getStatus().available).toBe(false);
    });
  });

  describe('detectGpu', () => {
    it('maps false (CPU) to "cpu" and recommends the first GPU type', async () => {
      const h = makeHarness({ moduleOptions: { gpuTypes: ['cuda', 'vulkan', false] } });
      const result = await h.manager.detectGpu();

      expect(result).toEqual({
        available: true,
        gpuTypes: ['cuda', 'vulkan', 'cpu'],
        recommended: 'cuda',
      });
      expect(h.fake.getLlamaGpuTypes).toHaveBeenCalledTimes(1);
      expect(h.loadModule).toHaveBeenCalledTimes(1);
      expect(h.manager.getStatus().available).toBe(true);
    });

    it('deduplicates types and recommends cpu when only cpu is available', async () => {
      const h = makeHarness({ moduleOptions: { gpuTypes: [false, 'cpu'] } });
      const result = await h.manager.detectGpu();

      expect(result).toEqual({
        available: true,
        gpuTypes: ['cpu'],
        recommended: 'cpu',
      });
    });

    it('handles empty GPU lists gracefully', async () => {
      const h = makeHarness({ moduleOptions: { gpuTypes: [] } });
      const result = await h.manager.detectGpu();
      expect(result).toEqual({ available: true, gpuTypes: [], recommended: 'cpu' });
    });

    it('handles missing getLlamaGpuTypes and errors gracefully', async () => {
      const unsupported = makeHarness({ moduleOptions: { omitGetLlamaGpuTypes: true } });
      const unsupportedResult = await unsupported.manager.detectGpu();
      expect(unsupportedResult.available).toBe(false);
      expect(unsupportedResult.gpuTypes).toEqual([]);
      expect(unsupportedResult.recommended).toBeNull();
      expect(unsupportedResult.error).toMatch(/not supported/);

      const failing = makeHarness({
        moduleOptions: { failGetLlamaGpuTypes: new Error('probe   failed\nbadly') },
      });
      const failingResult = await failing.manager.detectGpu();
      expect(failingResult).toEqual({
        available: false,
        gpuTypes: [],
        recommended: null,
        error: 'probe failed badly',
      });
      // Module itself loaded fine, so availability stays known-good.
      expect(failing.manager.getStatus().available).toBe(true);
    });

    it('handles loader failure gracefully', async () => {
      const h = makeHarness({
        loadModule: jest.fn(async () => {
          throw new Error('module missing');
        }),
      });
      const result = await h.manager.detectGpu();
      expect(result).toEqual({
        available: false,
        gpuTypes: [],
        recommended: null,
        error: 'module missing',
      });
      expect(h.manager.getStatus().available).toBe(false);
    });
  });

  describe('Windows NVIDIA / CUDA detection fallback', () => {
    const RTX_INFO = {
      present: true,
      name: 'NVIDIA GeForce RTX 3060',
      driverVersion: '560.94',
      source: 'nvidia-smi',
    };

    it('detectNvidiaGpu reads GPU name and driver from nvidia-smi on Windows', async () => {
      const execFileImpl = jest.fn((command, _args, _options, callback) => {
        if (command === 'nvidia-smi') {
          callback(null, 'NVIDIA GeForce RTX 3060, 560.94\r\n', '');
        } else {
          const error = new Error('ENOENT');
          error.code = 'ENOENT';
          callback(error, '', '');
        }
      });
      const result = await detectNvidiaGpu({
        platform: 'win32',
        env: { SystemRoot: 'C:\\Windows' },
        execFileImpl,
        fsImpl: { existsSync: () => false },
      });
      expect(result).toEqual({
        present: true,
        name: 'NVIDIA GeForce RTX 3060',
        driverVersion: '560.94',
        source: 'nvidia-smi',
      });
    });

    it('falls back to the NVIDIA driver DLL in System32 when nvidia-smi is missing', async () => {
      const execFileImpl = jest.fn((_command, _args, _options, callback) => {
        const error = new Error('ENOENT');
        error.code = 'ENOENT';
        callback(error, '', '');
      });
      const result = await detectNvidiaGpu({
        platform: 'win32',
        env: { SystemRoot: 'C:\\Windows' },
        execFileImpl,
        fsImpl: { existsSync: (p) => p.endsWith('nvml.dll') },
      });
      expect(result).toEqual({
        present: true,
        name: null,
        driverVersion: null,
        source: 'nvml.dll',
      });
    });

    it('returns not present for other platforms and systems without NVIDIA', async () => {
      const execFileImpl = jest.fn();
      expect(await detectNvidiaGpu({ platform: 'linux', env: {}, execFileImpl })).toEqual({
        present: false,
        name: null,
        driverVersion: null,
        source: '',
      });
      expect(execFileImpl).not.toHaveBeenCalled();

      const notFound = jest.fn((_c, _a, _o, cb) => {
        const error = new Error('ENOENT');
        error.code = 'ENOENT';
        cb(error, '', '');
      });
      const result = await detectNvidiaGpu({
        platform: 'win32',
        env: { SystemRoot: 'C:\\Windows' },
        execFileImpl: notFound,
        fsImpl: { existsSync: () => false },
      });
      expect(result.present).toBe(false);
    });

    it('probes CUDA when an NVIDIA GPU is present and recommends it for auto loading', async () => {
      const detectNvidia = jest.fn().mockResolvedValue(RTX_INFO);
      const h = makeHarness({
        moduleOptions: { gpuTypes: ['vulkan', false], llamaGpu: 'cuda' },
        platform: 'win32',
        detectNvidia,
      });
      const result = await h.manager.detectGpu();
      expect(detectNvidia).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        available: true,
        gpuTypes: ['cuda', 'vulkan', 'cpu'],
        recommended: 'cuda',
      });
      expect(h.fake.getLlama).toHaveBeenCalledWith({ gpu: 'cuda', build: 'never' });
      expect(h.llama.dispose).toHaveBeenCalled();

      const status = await h.manager.loadModel({ modelPath: MODEL_PATH, gpu: 'auto' });
      const gpuOptions = h.fake.getLlama.mock.calls.map((call) => call[0].gpu);
      expect(gpuOptions).toEqual(['cuda', 'cuda']);
      expect(status.gpu).toBe('auto');
      expect(status.gpuBackend).toBe('cuda');
    });

    it('reports a clear error and keeps Vulkan when the CUDA backend probe fails', async () => {
      const detectNvidia = jest.fn().mockResolvedValue(RTX_INFO);
      const h = makeHarness({
        moduleOptions: {
          gpuTypes: ['vulkan', false],
          failGetLlama: new Error('prebuilt win-x64-cuda missing'),
          llamaGpu: 'cuda',
        },
        platform: 'win32',
        detectNvidia,
      });
      const result = await h.manager.detectGpu();
      expect(result.available).toBe(true);
      expect(result.gpuTypes).toEqual(['vulkan', 'cpu']);
      expect(result.recommended).toBe('vulkan');
      expect(result.error).toMatch(/NVIDIA GPU detected \(NVIDIA GeForce RTX 3060\)/);
      expect(result.error).toMatch(/CUDA backend could not be loaded/);
      expect(result.error).toMatch(/Vulkan or CPU will be used/);
      expect(result.error).not.toMatch(/\.\./);
    });

    it('does not probe or alter results when no NVIDIA GPU is detected', async () => {
      const detectNvidia = jest
        .fn()
        .mockResolvedValue({ present: false, name: null, driverVersion: null, source: '' });
      const h = makeHarness({
        moduleOptions: { gpuTypes: ['vulkan', false] },
        platform: 'win32',
        detectNvidia,
      });
      const result = await h.manager.detectGpu();
      expect(detectNvidia).toHaveBeenCalledTimes(1);
      expect(h.fake.getLlama).not.toHaveBeenCalled();
      expect(result).toEqual({
        available: true,
        gpuTypes: ['vulkan', 'cpu'],
        recommended: 'vulkan',
      });
    });

    it('does not run the Windows CUDA probe on other platforms', async () => {
      const detectNvidia = jest.fn();
      const h = makeHarness({
        moduleOptions: { gpuTypes: ['vulkan', false] },
        platform: 'linux',
        detectNvidia,
      });
      const result = await h.manager.detectGpu();
      expect(detectNvidia).not.toHaveBeenCalled();
      expect(h.fake.getLlama).not.toHaveBeenCalled();
      expect(result.gpuTypes).toEqual(['vulkan', 'cpu']);
    });
  });

  describe('loadModel / getStatus', () => {
    it('rejects an unconfigured or invalid model path before invoking the loader', async () => {
      const h = makeHarness();

      await expect(h.manager.loadModel()).rejects.toMatchObject({
        code: 'local_model_not_configured',
        message: expect.stringMatching(/No GGUF/),
      });
      expect(h.manager.getStatus().error).toMatch(/No GGUF/);
      expect(h.manager.getStatus().loaded).toBe(false);
      expect(h.loadModule).not.toHaveBeenCalled();

      await expect(
        h.manager.loadModel({ modelPath: '/models/not-a-model.bin' })
      ).rejects.toMatchObject({ code: 'local_model_invalid' });
      expect(h.manager.getStatus().error).toMatch(/\.gguf/);
      expect(h.manager.getStatus().loaded).toBe(false);
      expect(h.loadModule).not.toHaveBeenCalled();
    });

    it('loads with mapped options, records gpuBackend and persists the selected model', async () => {
      const h = makeHarness({
        moduleOptions: { llamaGpu: false },
        fsOptions: {},
      });

      const status = await h.manager.loadModel({
        modelPath: MODEL_PATH,
        gpu: 'cpu',
        gpuLayers: 24,
        contextSize: 8192,
      });

      expect(h.fake.getLlama).toHaveBeenCalledWith({ gpu: false, build: 'never' });
      expect(h.llama.loadModel).toHaveBeenCalledWith({
        modelPath: MODEL_PATH,
        gpuLayers: 24,
      });
      expect(h.model.createContext).toHaveBeenCalledWith({ contextSize: 8192 });
      expect(h.llama.getVramState).toHaveBeenCalledTimes(1);
      expect(h.context.getSequence).not.toHaveBeenCalled();

      expect(status).toEqual({
        available: true,
        loaded: true,
        loading: false,
        modelPath: MODEL_PATH,
        modelName: MODEL_NAME,
        gpu: 'cpu',
        gpuBackend: 'cpu',
        contextSize: 8192,
        gpuLayers: 24,
        error: null,
      });

      // Selected model is persisted so it survives restarts.
      expect(h.store.set).toHaveBeenCalledWith('localLlama', h.manager.getConfig());
      expect(h.store.data.get('localLlama').modelPath).toBe(MODEL_PATH);
      expect(h.manager.getConfig()).toEqual({
        modelPath: MODEL_PATH,
        contextSize: 8192,
        gpu: 'cpu',
        gpuLayers: 24,
        maxTokens: 1024,
        temperature: 0.7,
      });
    });

    it('maps auto gpu and gpuLayers "max" and maps llama.gpu string to gpuBackend', async () => {
      const h = makeHarness({ moduleOptions: { llamaGpu: 'cuda' } });
      const status = await h.manager.loadModel({
        modelPath: MODEL_PATH,
        gpu: 'auto',
        gpuLayers: 'max',
      });

      expect(h.fake.getLlama).toHaveBeenCalledWith({ gpu: 'auto', build: 'never' });
      expect(h.llama.loadModel).toHaveBeenCalledWith({
        modelPath: MODEL_PATH,
        gpuLayers: 'max',
      });
      expect(h.model.createContext).toHaveBeenCalledWith({ contextSize: 4096 });
      expect(status.gpu).toBe('auto');
      expect(status.gpuBackend).toBe('cuda');
    });

    it('passes explicit gpu types through to getLlama', async () => {
      const h = makeHarness({ moduleOptions: { llamaGpu: 'metal' } });
      await h.manager.loadModel({ modelPath: MODEL_PATH, gpu: 'metal' });
      expect(h.fake.getLlama).toHaveBeenCalledWith({ gpu: 'metal', build: 'never' });
    });

    it('disposes partial resources and records a sanitized error when context creation fails', async () => {
      const h = makeHarness({
        moduleOptions: {
          failCreateContext: new Error('model context out of memory\n  try a smaller context'),
        },
      });

      let caught;
      try {
        await h.manager.loadModel({ modelPath: MODEL_PATH, gpu: 'vulkan' });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(Error);
      expect(caught.code).toBe('local_llama_load_failed');
      expect(caught.message).toBe('model context out of memory try a smaller context');

      const status = h.manager.getStatus();
      expect(status.loaded).toBe(false);
      expect(status.loading).toBe(false);
      expect(status.gpuBackend).toBeNull();
      expect(status.error).toBe('model context out of memory try a smaller context');
      expect(status.available).toBe(true);

      expect(h.model.dispose).toHaveBeenCalledTimes(1);
      expect(h.llama.dispose).toHaveBeenCalledTimes(1);
      expect(h.context.dispose).not.toHaveBeenCalled();
    });

    it('cleans up llama when model loading fails', async () => {
      const h = makeHarness({
        moduleOptions: { failLoadModel: new Error('failed to load weights') },
      });

      await expect(h.manager.loadModel({ modelPath: MODEL_PATH })).rejects.toMatchObject({
        code: 'local_llama_load_failed',
        message: 'failed to load weights',
      });

      expect(h.llama.dispose).toHaveBeenCalledTimes(1);
      expect(h.model.dispose).not.toHaveBeenCalled();
      expect(h.manager.getStatus().loaded).toBe(false);
      expect(h.manager.getStatus().error).toBe('failed to load weights');
    });

    it('reports getLlama failures and sanitizes long errors', async () => {
      const longError = new Error(`gpu   init\nfailed ${'y'.repeat(500)}`);
      const h = makeHarness({
        moduleOptions: { failGetLlama: longError },
      });

      let caught;
      try {
        await h.manager.loadModel({ modelPath: MODEL_PATH });
      } catch (err) {
        caught = err;
      }

      expect(caught.code).toBe('local_llama_load_failed');
      expect(caught.message.startsWith('gpu init failed ')).toBe(true);
      expect(caught.message.length).toBeLessThanOrEqual(300);
      expect(caught.message).not.toMatch(/\s{2,}/);
      expect(h.manager.getStatus().error).toBe(caught.message);
      expect(h.manager.getStatus().available).toBe(true);
      expect(h.llama.dispose).not.toHaveBeenCalled();
    });

    it('handles missing getLlama and loader failures', async () => {
      const noGetLlama = makeHarness({ moduleOptions: { omitGetLlama: true } });
      await expect(noGetLlama.manager.loadModel({ modelPath: MODEL_PATH })).rejects.toMatchObject({
        code: 'local_llama_load_failed',
      });
      expect(noGetLlama.manager.getStatus().available).toBe(false);

      const loaderFails = makeHarness({
        loadModule: jest.fn(async () => {
          throw new Error('cannot import node-llama-cpp');
        }),
      });
      await expect(loaderFails.manager.loadModel({ modelPath: MODEL_PATH })).rejects.toMatchObject({
        code: 'local_llama_load_failed',
        message: 'cannot import node-llama-cpp',
      });
      expect(loaderFails.manager.getStatus().available).toBe(false);
      expect(loaderFails.manager.getStatus().error).toBe('cannot import node-llama-cpp');
    });

    it('disposes the previous model before loading another', async () => {
      const h = await loadedHarness();
      expect(h.manager.getStatus().loaded).toBe(true);
      expect(h.state.disposeOrder).toEqual([]);

      await h.manager.loadModel({ modelPath: '/models/second.gguf' });

      expect(h.state.disposeOrder).toEqual(['context', 'model', 'llama']);
      expect(h.fake.getLlama).toHaveBeenCalledTimes(2);
      expect(h.manager.getStatus().modelPath).toBe('/models/second.gguf');
      expect(h.manager.getStatus().loaded).toBe(true);
    });

    it('tracks loading state and rejects concurrent loadModel calls', async () => {
      let releaseGetLlama;
      const h = makeHarness();
      const originalLoadModel = h.fake.getLlama.getMockImplementation();
      h.fake.getLlama.mockImplementation(async (options) => {
        await new Promise((resolve) => {
          releaseGetLlama = resolve;
        });
        return originalLoadModel(options);
      });

      const pending = h.manager.loadModel({ modelPath: MODEL_PATH });
      await waitTick();

      expect(h.manager.getStatus().loading).toBe(true);
      expect(h.manager.getStatus().loaded).toBe(false);
      await expect(h.manager.loadModel({ modelPath: MODEL_PATH })).rejects.toMatchObject({
        code: 'local_busy',
      });

      releaseGetLlama();
      const status = await pending;
      expect(status.loaded).toBe(true);
      expect(status.loading).toBe(false);
    });

    it('tolerates a llama instance without getVramState or gpu fields', async () => {
      const h = makeHarness();
      // Simulate a minimal llama object (missing getVramState / gpu).
      const minimalLlama = {
        loadModel: jest.fn(async () => h.model),
        dispose: jest.fn(async () => {}),
      };
      h.fake.getLlama.mockResolvedValueOnce(minimalLlama);

      const status = await h.manager.loadModel({ modelPath: MODEL_PATH, gpu: 'auto' });
      expect(status.loaded).toBe(true);
      expect(status.gpuBackend).toBe('cpu');
    });
  });

  describe('unloadModel / dispose', () => {
    it('disposes context, model and llama and clears status', async () => {
      const h = await loadedHarness();
      h.manager.saveConfig({ modelPath: MODEL_PATH });
      expect(h.manager.getStatus().loaded).toBe(true);

      const status = await h.manager.unloadModel();

      expect(h.state.disposeOrder).toEqual(['context', 'model', 'llama']);
      expect(status).toEqual({
        available: true,
        loaded: false,
        loading: false,
        modelPath: MODEL_PATH,
        modelName: MODEL_NAME,
        gpu: 'auto',
        gpuBackend: null,
        contextSize: 4096,
        gpuLayers: 'auto',
        error: null,
      });
    });

    it('is a no-op when nothing is loaded and ignores disposal errors', async () => {
      const h = makeHarness();
      const emptyStatus = await h.manager.unloadModel();
      expect(emptyStatus.loaded).toBe(false);
      expect(emptyStatus.error).toBeNull();

      const loaded = await loadedHarness();
      loaded.context.dispose.mockRejectedValueOnce(new Error('dispose failed'));

      const status = await loaded.manager.unloadModel();
      expect(status.loaded).toBe(false);
      expect(status.error).toBeNull();
      // The rejecting context.dispose mock replaces the order-tracking impl;
      // the remaining resources are still disposed.
      expect(loaded.context.dispose).toHaveBeenCalledTimes(1);
      expect(loaded.state.disposeOrder).toEqual(['model', 'llama']);
    });

    it('dispose() is an alias for unloadModel()', async () => {
      const h = await loadedHarness();
      const status = await h.manager.dispose();
      expect(status.loaded).toBe(false);
      expect(h.state.disposeOrder).toEqual(['context', 'model', 'llama']);
    });

    it('aborts an in-flight generation before disposing resources', async () => {
      let promptStarted;
      const started = new Promise((resolve) => {
        promptStarted = resolve;
      });
      const h = makeHarness({
        moduleOptions: {
          promptHandler: (prompt, promptOptions) =>
            new Promise((resolve, reject) => {
              promptOptions.onTextChunk('Partial');
              const abortError = new Error('The operation was aborted');
              abortError.name = 'AbortError';
              promptOptions.signal.addEventListener('abort', () => reject(abortError), {
                once: true,
              });
              promptStarted();
            }),
        },
      });
      h.manager.saveConfig({ modelPath: MODEL_PATH });

      const gen = h.manager.generate({
        messages: [{ role: 'user', content: 'go' }],
        maxTokens: 50,
      });
      await started;

      const status = await h.manager.unloadModel();
      await expect(gen).resolves.toMatchObject({
        content: 'Partial',
        aborted: true,
        stopReason: 'abort',
      });
      expect(h.state.disposeOrder).toEqual(['context', 'model', 'llama']);
      expect(status.loaded).toBe(false);
      expect(status.error).toBeNull();
      expect(status.loading).toBe(false);
    });

    it('bounds disposal with disposeTimeoutMs and still disposes remaining resources', async () => {
      const h = await loadedHarness(undefined, { disposeTimeoutMs: 20 });
      h.context.dispose.mockImplementationOnce(() => new Promise(() => {}));

      const started = Date.now();
      const status = await h.manager.unloadModel();
      const elapsed = Date.now() - started;

      expect(elapsed).toBeLessThan(1000);
      expect(status.loaded).toBe(false);
      expect(status.error).toBeNull();
      expect(h.state.disposeOrder).toEqual(['model', 'llama']);
    });

    it('clears a stale error after unload', async () => {
      const h = makeHarness({
        moduleOptions: {
          promptHandler: async () => {
            throw new Error('prompt exploded');
          },
        },
      });
      h.manager.saveConfig({ modelPath: MODEL_PATH });

      await expect(
        h.manager.generate({ messages: [{ role: 'user', content: 'hi' }] })
      ).rejects.toMatchObject({ code: 'local_generation_failed' });
      expect(h.manager.getStatus().error).toBe('prompt exploded');

      const status = await h.manager.unloadModel();
      expect(status.error).toBeNull();
      expect(status.loaded).toBe(false);
    });
  });

  describe('generate', () => {
    const userMessages = [{ role: 'user', content: 'Hello' }];

    it('validates messages synchronously without touching the loader', async () => {
      const h = makeHarness();

      await expect(h.manager.generate()).rejects.toMatchObject({ code: 'local_invalid_request' });
      await expect(h.manager.generate({ messages: 'hi' })).rejects.toMatchObject({
        code: 'local_invalid_request',
      });
      await expect(h.manager.generate({ messages: [] })).rejects.toMatchObject({
        code: 'local_invalid_request',
      });
      await expect(
        h.manager.generate({ messages: [{ role: 'assistant', content: 'hi' }] })
      ).rejects.toMatchObject({
        code: 'local_invalid_request',
        message: expect.stringMatching(/user message/i),
      });
      await expect(
        h.manager.generate({ messages: [{ role: 'tool', content: 'hi' }] })
      ).rejects.toMatchObject({
        code: 'local_invalid_request',
        message: expect.stringMatching(/Unsupported message role/),
      });
      await expect(
        h.manager.generate({ messages: [{ role: 'user', content: '   ' }] })
      ).rejects.toMatchObject({ code: 'local_invalid_request' });
      await expect(h.manager.generate({ messages: [null] })).rejects.toMatchObject({
        code: 'local_invalid_request',
      });

      expect(h.loadModule).not.toHaveBeenCalled();
      expect(h.manager.getStatus().error).toBeNull();
    });

    it('rejects with local_model_not_configured when no model path is set', async () => {
      const h = makeHarness();

      await expect(h.manager.generate({ messages: userMessages })).rejects.toMatchObject({
        code: 'local_model_not_configured',
        message: expect.stringMatching(/No local model file configured/),
      });

      expect(h.loadModule).not.toHaveBeenCalled();
      expect(h.manager.getStatus().loaded).toBe(false);
      expect(h.manager.getStatus().error).toMatch(/No local model file configured/);
    });

    it('lazily loads the model, maps history/system, streams tokens and disposes the session', async () => {
      const h = makeHarness({ moduleOptions: { llamaGpu: 'vulkan' } });
      h.manager.saveConfig({ modelPath: MODEL_PATH });

      const onToken = jest.fn();
      const controller = new AbortController();
      const result = await h.manager.generate({
        signal: controller.signal,
        onToken,
        messages: [
          { role: 'system', content: 'Be concise.' },
          { role: 'user', content: 'Hi' },
          { role: 'assistant', content: [{ type: 'text', text: 'Hello!' }] },
          { role: 'user', content: 'How are you?' },
        ],
      });

      expect(result).toEqual({
        content: 'Hello',
        gpuBackend: 'vulkan',
        modelName: MODEL_NAME,
      });
      expect(h.loadModule).toHaveBeenCalledTimes(1);
      expect(h.fake.getLlama).toHaveBeenCalledWith({ gpu: 'auto', build: 'never' });
      expect(h.llama.loadModel).toHaveBeenCalledWith({
        modelPath: MODEL_PATH,
        gpuLayers: 'auto',
      });
      expect(h.model.createContext).toHaveBeenCalledWith({ contextSize: 4096 });

      expect(h.state.sessions).toHaveLength(1);
      expect(h.state.sessionOptions[0]).toEqual({
        contextSequence: h.sequence,
        systemPrompt: 'Be concise.',
      });
      expect(h.state.sessionHistories).toEqual([
        [
          { type: 'user', text: 'Hi' },
          { type: 'model', response: ['Hello!'] },
        ],
      ]);

      expect(h.state.promptCalls).toHaveLength(1);
      const call = h.state.promptCalls[0];
      expect(call.prompt).toBe('How are you?');
      expect(call.options.maxTokens).toBe(1024);
      expect(call.options.temperature).toBe(0.7);
      expect(call.options.signal).not.toBe(controller.signal);
      expect(call.options.signal.aborted).toBe(false);
      expect(call.options.stopOnAbortSignal).toBe(true);
      expect(typeof call.options.onTextChunk).toBe('function');
      call.options.onTextChunk(' again');
      expect(onToken).toHaveBeenNthCalledWith(1, 'Hello');
      expect(onToken).toHaveBeenNthCalledWith(2, ' again');

      const session = h.state.sessions[0];
      expect(session.dispose).toHaveBeenCalledWith({ disposeSequence: true });
      expect(h.state.sessionDisposeOptions).toEqual([{ disposeSequence: true }]);
      // Shared context/model/llama must never be disposed by generate().
      expect(h.context.dispose).not.toHaveBeenCalled();
      expect(h.model.dispose).not.toHaveBeenCalled();
      expect(h.llama.dispose).not.toHaveBeenCalled();
      expect(h.manager.getStatus().loaded).toBe(true);
    });

    it('prefers an explicit system prompt over system messages', async () => {
      const h = await loadedHarness();
      await h.manager.generate({
        system: 'You are a pirate.',
        messages: [
          { role: 'system', content: 'Ignored system message.' },
          { role: 'user', content: 'Hi' },
        ],
      });

      expect(h.state.sessionOptions[0].systemPrompt).toBe('You are a pirate.');
      // System messages are filtered out of history; no prior turns remain.
      expect(h.state.sessionHistories).toEqual([]);
    });

    it('joins system messages from history and ignores trailing turns after the last user message', async () => {
      const h = await loadedHarness();
      await h.manager.generate({
        messages: [
          { role: 'system', content: 'Rule one.' },
          { role: 'system', content: 'Rule two.' },
          { role: 'user', content: 'First question' },
          { role: 'assistant', content: 'First answer' },
          { role: 'user', content: 'Final question' },
          { role: 'assistant', content: 'Stale trailing answer' },
        ],
      });

      expect(h.state.sessionOptions[0].systemPrompt).toBe('Rule one.\n\nRule two.');
      expect(h.state.sessionHistories).toEqual([
        [
          { type: 'user', text: 'First question' },
          { type: 'model', response: ['First answer'] },
        ],
      ]);
      expect(h.state.promptCalls[0].prompt).toBe('Final question');
    });

    it('uses clamped per-call maxTokens/temperature overrides', async () => {
      const h = await loadedHarness();

      await h.manager.generate({
        messages: userMessages,
        maxTokens: 999999,
        temperature: 9,
      });
      expect(h.state.promptCalls[0].options.maxTokens).toBe(131072);
      expect(h.state.promptCalls[0].options.temperature).toBe(2);

      await h.manager.generate({
        messages: userMessages,
        maxTokens: 1,
        temperature: -5,
      });
      expect(h.state.promptCalls[1].options.maxTokens).toBe(64);
      expect(h.state.promptCalls[1].options.temperature).toBe(0);
    });

    it('uses configured maxTokens/temperature when not overridden', async () => {
      const h = await loadedHarness();
      h.manager.saveConfig({ maxTokens: 256, temperature: 0.2 });
      await h.manager.generate({ messages: userMessages });

      expect(h.state.promptCalls[0].options.maxTokens).toBe(256);
      expect(h.state.promptCalls[0].options.temperature).toBe(0.2);
      expect(h.state.sessionDisposeOptions).toEqual([{ disposeSequence: true }]);
    });

    it('returns partial content with aborted:true on AbortError and keeps the model loaded', async () => {
      let calls = 0;
      const h = makeHarness({
        moduleOptions: {
          promptHandler: async (prompt, options) => {
            calls += 1;
            if (calls === 1) {
              options.onTextChunk('Partial ');
              options.onTextChunk('text');
              const abortError = new Error('The operation was aborted');
              abortError.name = 'AbortError';
              throw abortError;
            }
            return 'recovered';
          },
        },
      });
      h.manager.saveConfig({ modelPath: MODEL_PATH });

      const result = await h.manager.generate({ messages: userMessages });
      expect(result).toEqual({
        content: 'Partial text',
        aborted: true,
        stopReason: 'abort',
        gpuBackend: 'vulkan',
        modelName: MODEL_NAME,
      });
      expect(h.manager.getStatus().loaded).toBe(true);
      expect(h.manager.getStatus().error).toBeNull();
      expect(h.state.sessions[0].dispose).toHaveBeenCalledWith({ disposeSequence: true });
      expect(h.context.dispose).not.toHaveBeenCalled();

      // Busy flag was reset in finally: a follow-up generation works.
      const recovered = await h.manager.generate({ messages: userMessages });
      expect(recovered.content).toBe('recovered');
    });

    it('returns aborted:true when the signal is aborted after prompt resolves', async () => {
      const controller = new AbortController();
      const h = makeHarness({
        moduleOptions: {
          promptHandler: async (prompt, options) => {
            options.onTextChunk('Hel');
            controller.abort();
            return 'Hello';
          },
        },
      });
      h.manager.saveConfig({ modelPath: MODEL_PATH });

      const result = await h.manager.generate({
        messages: userMessages,
        signal: controller.signal,
      });

      expect(result).toEqual({
        content: 'Hello',
        aborted: true,
        stopReason: 'abort',
        gpuBackend: 'vulkan',
        modelName: MODEL_NAME,
      });
      expect(h.manager.getStatus().loaded).toBe(true);
    });

    it('works without an onToken callback', async () => {
      const h = await loadedHarness();
      const result = await h.manager.generate({ messages: userMessages });
      expect(result.content).toBe('Hello');
      expect(result.aborted).toBeUndefined();
    });

    it('rejects concurrent generations with local_busy and resets busy in finally', async () => {
      let releaseFirst;
      const pending = new Promise((resolve) => {
        releaseFirst = resolve;
      });
      let calls = 0;
      const h = makeHarness({
        moduleOptions: {
          promptHandler: async () => {
            calls += 1;
            if (calls === 1) return pending;
            return `call-${calls}`;
          },
        },
      });
      h.manager.saveConfig({ modelPath: MODEL_PATH });

      const first = h.manager.generate({ messages: userMessages });
      await waitTick();

      await expect(h.manager.generate({ messages: userMessages })).rejects.toMatchObject({
        code: 'local_busy',
        message: expect.stringMatching(/already in progress/),
      });
      await expect(h.manager.embed(['hello'])).rejects.toMatchObject({ code: 'local_busy' });

      releaseFirst('first');
      await expect(first).resolves.toMatchObject({ content: 'first' });

      await expect(h.manager.generate({ messages: userMessages })).resolves.toMatchObject({
        content: 'call-2',
      });
    });

    it('sanitizes non-abort prompt errors, sets status.error, disposes the session and resets busy', async () => {
      let calls = 0;
      const h = makeHarness({
        moduleOptions: {
          promptHandler: async () => {
            calls += 1;
            if (calls === 1) throw new Error('prompt   blew\nup');
            return 'ok';
          },
        },
      });
      h.manager.saveConfig({ modelPath: MODEL_PATH });

      await expect(h.manager.generate({ messages: userMessages })).rejects.toMatchObject({
        code: 'local_generation_failed',
        message: 'prompt blew up',
      });

      expect(h.manager.getStatus().error).toBe('prompt blew up');
      expect(h.manager.getStatus().loaded).toBe(true);
      expect(h.state.sessions[0].dispose).toHaveBeenCalledWith({ disposeSequence: true });
      expect(h.context.dispose).not.toHaveBeenCalled();

      const ok = await h.manager.generate({ messages: userMessages });
      expect(ok.content).toBe('ok');
      expect(h.manager.getStatus().error).toBeNull();
    });

    it('fails cleanly when the module does not expose LlamaChatSession', async () => {
      const h = makeHarness({ moduleOptions: { noChatSession: true } });
      h.manager.saveConfig({ modelPath: MODEL_PATH });

      await expect(h.manager.generate({ messages: userMessages })).rejects.toMatchObject({
        code: 'local_generation_failed',
        message: expect.stringMatching(/LlamaChatSession/),
      });
      expect(h.manager.getStatus().error).toMatch(/LlamaChatSession/);
      expect(h.manager.getStatus().loaded).toBe(true);
    });

    it('propagates lazy-load failures and resets busy', async () => {
      const h = makeHarness({
        moduleOptions: { failCreateContext: new Error('out of VRAM') },
      });
      h.manager.saveConfig({ modelPath: MODEL_PATH });

      await expect(h.manager.generate({ messages: userMessages })).rejects.toMatchObject({
        code: 'local_llama_load_failed',
        message: 'out of VRAM',
      });
      expect(h.manager.getStatus().loaded).toBe(false);
      expect(h.manager.getStatus().error).toBe('out of VRAM');

      // busy reset -> a later call fails on load again rather than local_busy
      await expect(h.manager.generate({ messages: userMessages })).rejects.toMatchObject({
        code: 'local_llama_load_failed',
      });
    });

    it('rejects validation failures before setting busy', async () => {
      const h = await loadedHarness();
      await expect(h.manager.generate({ messages: [] })).rejects.toMatchObject({
        code: 'local_invalid_request',
      });
      // Busy was never set, so a valid call works immediately.
      const result = await h.manager.generate({ messages: userMessages });
      expect(result.content).toBe('Hello');
    });
  });

  describe('embed', () => {
    it('validates input without touching the loader', async () => {
      const h = makeHarness();
      await expect(h.manager.embed('hello')).rejects.toMatchObject({
        code: 'local_invalid_request',
      });
      await expect(h.manager.embed([])).resolves.toEqual([]);
      expect(h.loadModule).not.toHaveBeenCalled();
    });

    it('rejects with local_model_not_configured when no model path is set', async () => {
      const h = makeHarness();
      await expect(h.manager.embed(['hello'])).rejects.toMatchObject({
        code: 'local_model_not_configured',
      });
      expect(h.loadModule).not.toHaveBeenCalled();
    });

    it('lazily loads the model, caches the embedding context and returns plain arrays', async () => {
      const h = makeHarness({
        moduleOptions: {
          embeddingHandler: (text) => ({
            vector: text === 'first' ? [1, 2, 3] : [0.5, -0.25],
          }),
        },
      });
      h.manager.saveConfig({ modelPath: MODEL_PATH });

      const result = await h.manager.embed(['first', 'second']);

      expect(result).toEqual([
        [1, 2, 3],
        [0.5, -0.25],
      ]);
      expect(Array.isArray(result[0])).toBe(true);
      expect(h.loadModule).toHaveBeenCalledTimes(1);
      expect(h.model.createEmbeddingContext).toHaveBeenCalledTimes(1);
      expect(h.state.embeddingContextOptions).toEqual({ contextSize: 'auto' });
      expect(h.state.embeddingInputs).toEqual(['first', 'second']);
      expect(h.manager.getStatus().loaded).toBe(true);

      // Second call reuses the cached embedding context.
      const again = await h.manager.embed(['first']);
      expect(again).toEqual([[1, 2, 3]]);
      expect(h.model.createEmbeddingContext).toHaveBeenCalledTimes(1);
      expect(h.fake.getLlama).toHaveBeenCalledTimes(1);
      expect(h.state.sessions).toHaveLength(0);
    });

    it('truncates long inputs to 4000 characters and stringifies values', async () => {
      const h = await loadedHarness();
      const longText = 'a'.repeat(5000);

      await h.manager.embed([longText, 123]);

      expect(h.state.embeddingInputs[0]).toHaveLength(4000);
      expect(h.state.embeddingInputs[0]).toBe('a'.repeat(4000));
      expect(h.state.embeddingInputs[1]).toBe('123');
    });

    it('disposes the cached embedding context when unloading or reloading', async () => {
      const h = await loadedHarness();
      await h.manager.embed(['hello']);

      await h.manager.unloadModel();
      expect(h.state.disposeOrder).toEqual(['embeddingContext', 'context', 'model', 'llama']);

      const reload = await loadedHarness();
      await reload.manager.embed(['hello']);
      expect(reload.state.disposeOrder).toEqual([]);
      await reload.manager.loadModel({ modelPath: '/models/other.gguf' });
      expect(reload.state.disposeOrder).toEqual(['embeddingContext', 'context', 'model', 'llama']);
    });

    it('wraps embedding errors gracefully and keeps the model loaded', async () => {
      const h = makeHarness({
        moduleOptions: { failGetEmbeddingFor: new Error('embedding   failed\n badly') },
      });
      h.manager.saveConfig({ modelPath: MODEL_PATH });

      await expect(h.manager.embed(['hello'])).rejects.toMatchObject({
        code: 'local_embedding_failed',
        message: 'embedding failed badly',
      });
      expect(h.manager.getStatus().error).toBe('embedding failed badly');
      expect(h.manager.getStatus().loaded).toBe(true);
      expect(h.state.sessions).toHaveLength(0);

      // busy reset: another call fails on embeddings again, not local_busy.
      await expect(h.manager.embed(['hello'])).rejects.toMatchObject({
        code: 'local_embedding_failed',
      });
    });

    it('reports models without embedding support and embedding-context creation failures', async () => {
      const unsupported = makeHarness({ moduleOptions: { noEmbeddingSupport: true } });
      unsupported.manager.saveConfig({ modelPath: MODEL_PATH });
      await expect(unsupported.manager.embed(['hello'])).rejects.toMatchObject({
        code: 'local_embedding_failed',
        message: expect.stringMatching(/does not support embeddings/),
      });

      const fails = makeHarness({
        moduleOptions: { failCreateEmbeddingContext: new Error('no embedding context') },
      });
      fails.manager.saveConfig({ modelPath: MODEL_PATH });
      await expect(fails.manager.embed(['hello'])).rejects.toMatchObject({
        code: 'local_embedding_failed',
        message: 'no embedding context',
      });
      expect(fails.manager.getStatus().loaded).toBe(true);
    });

    it('propagates lazy-load failures', async () => {
      const h = makeHarness({
        moduleOptions: { failLoadModel: new Error('cannot load embedding model') },
      });
      h.manager.saveConfig({ modelPath: MODEL_PATH });
      await expect(h.manager.embed(['hello'])).rejects.toMatchObject({
        code: 'local_llama_load_failed',
        message: 'cannot load embedding model',
      });
      expect(h.manager.getStatus().loaded).toBe(false);
    });
  });
});

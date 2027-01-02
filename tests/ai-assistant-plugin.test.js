/**
 * @jest-environment jsdom
 *
 * Regression tests for the AI Assistant plugin: provider settings modal
 * (prefill, provider switching, validation, persistence), live status
 * updates in the chat panel, and error propagation.
 */

const { Plugin } = require('../src/plugins/built-in/ai-assistant');

const DEFAULT_MODELS = {
  openai: 'gpt-4o-mini',
  anthropic: 'claude-sonnet-5-6',
  ollama: 'llama3.1',
  lmstudio: 'local-model',
  'anthropic-compatible': 'claude-sonnet-5-6',
};

function computeStatus(settings) {
  const provider = settings.provider || '';
  let configured = false;
  if (provider) {
    const requiresKey = provider === 'openai' || provider === 'anthropic';
    const requiresBaseUrl = provider.endsWith('-compatible');
    configured =
      (!requiresKey || Boolean(settings.apiKey)) &&
      (!requiresBaseUrl || Boolean(settings.baseUrl)) &&
      (provider !== 'openai-compatible' || Boolean(settings.model));
  }
  return {
    configured,
    provider,
    model: settings.model || DEFAULT_MODELS[provider] || '',
  };
}

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function mountPlugin(initialSettings = {}) {
  const settings = { ...initialSettings };
  let panel = null;
  let completeResult = { content: 'ok' };
  let listModelsResult = { ok: true, models: [] };
  let streamStartResult = null;
  let streamCancelResult = { ok: true };
  let folderPickResult = { canceled: true };
  let listFilesResult = [];
  let readFileResult = '';
  let browseModelResult = { canceled: true };
  let unloadModelResult = { success: true };
  let localStatusResult = null;
  let saveLocalConfigResult = { success: true };
  const streamListeners = new Map();
  const setSpy = jest.fn(async (key, value) => {
    settings[key] = value;
  });
  const ipcInvoke = jest.fn(async (channel, payload) => {
    if (channel === 'ai-assistant:status') return computeStatus(settings);
    if (channel === 'ai-assistant:complete') return completeResult;
    if (channel === 'ai-assistant:stream-start') {
      return typeof streamStartResult === 'function'
        ? streamStartResult(payload)
        : streamStartResult;
    }
    if (channel === 'ai-assistant:stream-cancel') {
      return typeof streamCancelResult === 'function'
        ? streamCancelResult(payload)
        : streamCancelResult;
    }
    if (channel === 'ai-assistant:list-models') {
      return typeof listModelsResult === 'function' ? listModelsResult(payload) : listModelsResult;
    }
    if (channel === 'ai-assistant:test-connection') {
      return typeof listModelsResult === 'function' ? listModelsResult(payload) : listModelsResult;
    }
    if (channel === 'batch-jobs:pick-folder') return folderPickResult;
    if (channel === 'quick-switcher:list-files') return listFilesResult;
    if (channel === 'read-file') return readFileResult;
    if (channel === 'local-llama:browse-model') return browseModelResult;
    if (channel === 'local-llama:unload') return unloadModelResult;
    if (channel === 'local-llama:status') return localStatusResult;
    if (channel === 'local-llama:save-config') return saveLocalConfigResult;
    if (channel === 'security:confirm-remote-context') {
      return { approved: true, isRemote: false, provider: settings.provider || '' };
    }
    if (channel === 'security:storage-status') {
      return {
        available: true,
        backend: 'gnome_libsecret',
        strong: true,
        note: 'Encrypted at rest.',
        plaintextKeyCount: 0,
      };
    }
    return null;
  });
  const ipcOn = jest.fn((channel, handler) => {
    if (!streamListeners.has(channel)) streamListeners.set(channel, new Set());
    streamListeners.get(channel).add(handler);
    return () => {
      const set = streamListeners.get(channel);
      if (set) set.delete(handler);
    };
  });
  const context = {
    ipc: { invoke: ipcInvoke, on: ipcOn },
    settings: {
      get: jest.fn(async (key) => settings[key]),
      set: setSpy,
    },
    sidebar: {
      registerPanel: jest.fn((_id, opts) => {
        panel = opts;
      }),
    },
    commands: { register: jest.fn() },
    events: { on: jest.fn() },
    editor: {
      getContent: jest.fn(() => ''),
      getSelection: jest.fn(() => ''),
      insertAtCursor: jest.fn(),
    },
  };
  const plugin = new Plugin();
  plugin.init(context);
  return {
    plugin,
    context,
    settings,
    setSpy,
    ipcInvoke,
    getPanel: () => panel,
    setCompleteResult: (value) => {
      completeResult = value;
    },
    setListModelsResult: (value) => {
      listModelsResult = value;
    },
    setStreamStartResult: (value) => {
      streamStartResult = value;
    },
    setStreamCancelResult: (value) => {
      streamCancelResult = value;
    },
    setFolderPickResult: (value) => {
      folderPickResult = value;
    },
    setListFilesResult: (value) => {
      listFilesResult = value;
    },
    setReadFileResult: (value) => {
      readFileResult = value;
    },
    setBrowseModelResult: (value) => {
      browseModelResult = value;
    },
    setUnloadModelResult: (value) => {
      unloadModelResult = value;
    },
    setLocalStatusResult: (value) => {
      localStatusResult = value;
    },
    setSaveLocalConfigResult: (value) => {
      saveLocalConfigResult = value;
    },
    streamListeners,
    emitStream: (channel, payload) => {
      const handlers = streamListeners.get(channel);
      if (!handlers) return;
      [...handlers].forEach((handler) => handler(payload));
    },
  };
}

function renderChat(panel) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  panel.render(container);
  return container;
}

async function openSettings(container) {
  container.querySelector('[data-role="settings"]').click();
  const overlay = document.querySelector('.ai-settings-overlay');
  expect(overlay).not.toBeNull();
  return overlay;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('AI Assistant plugin — settings modal and chat status', () => {
  test('disables fields until prefill resolves, then switches provider live', async () => {
    const harness = mountPlugin({ provider: 'lmstudio' });
    await flush();
    const container = renderChat(harness.getPanel());
    const badge = container.querySelector('[data-role="badge"]');
    expect(badge.textContent).toBe('lmstudio · local-model');

    container.querySelector('[data-role="settings"]').click();
    const overlay = document.querySelector('.ai-settings-overlay');
    expect(overlay).not.toBeNull();
    const select = overlay.querySelector('[data-role="provider"]');
    const modelInput = overlay.querySelector('[data-role="model"]');
    const baseInput = overlay.querySelector('[data-role="baseUrl"]');
    const keyInput = overlay.querySelector('[data-role="apiKey"]');
    const tempInput = overlay.querySelector('[data-role="temperature"]');
    const saveBtn = overlay.querySelector('[data-role="save"]');

    // Guard against the async prefill racing a user selection/save.
    expect(select.disabled).toBe(true);
    expect(saveBtn.disabled).toBe(true);

    await flush();
    await flush();
    expect(select.disabled).toBe(false);
    expect(saveBtn.disabled).toBe(false);
    expect(select.value).toBe('lmstudio');

    select.value = 'openai';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(modelInput.value).toBe('');
    expect(baseInput.value).toBe('');
    expect(keyInput.value).toBe('');
    expect(baseInput.placeholder).toContain('https://api.openai.com/v1');

    modelInput.value = 'gpt-4o-mini';
    keyInput.value = 'sk-test';
    tempInput.value = '0';
    saveBtn.click();
    await flush();
    await flush();

    expect(harness.settings.provider).toBe('openai');
    expect(harness.settings.model).toBe('gpt-4o-mini');
    expect(harness.settings.baseUrl).toBe('');
    expect(harness.settings.apiKey).toBe('sk-test');
    expect(harness.settings.temperature).toBe(0);
    expect(document.querySelector('.ai-settings-overlay')).toBeNull();
    expect(badge.textContent).toBe('openai · gpt-4o-mini');
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
  });

  test('clears stale LM Studio base URL and model when switching providers', async () => {
    const harness = mountPlugin({
      provider: 'lmstudio',
      model: 'local-model',
      baseUrl: 'http://localhost:1234/v1',
      apiKey: 'old-local-key',
    });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();

    const select = overlay.querySelector('[data-role="provider"]');
    const baseInput = overlay.querySelector('[data-role="baseUrl"]');
    const modelInput = overlay.querySelector('[data-role="model"]');
    const keyInput = overlay.querySelector('[data-role="apiKey"]');
    expect(baseInput.value).toBe('http://localhost:1234/v1');

    select.value = 'openai';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(baseInput.value).toBe('');
    expect(modelInput.value).toBe('');
    expect(keyInput.value).toBe('');

    keyInput.value = 'sk-new';
    overlay.querySelector('[data-role="save"]').click();
    await flush();
    await flush();

    expect(harness.settings.provider).toBe('openai');
    expect(harness.settings.baseUrl).toBe('');
    expect(harness.settings.model).toBe('');
    expect(harness.settings.apiKey).toBe('sk-new');
    expect(container.querySelector('[data-role="badge"]').textContent).toBe('openai · gpt-4o-mini');
  });

  test('validates required fields and keeps the modal open on error', async () => {
    const harness = mountPlugin({ provider: 'openai', model: 'gpt-4o-mini' });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();

    overlay.querySelector('[data-role="save"]').click();
    await flush();

    const errorEl = overlay.querySelector('[data-role="error"]');
    expect(errorEl.textContent).toMatch(/API key/i);
    expect(errorEl.classList.contains('hidden')).toBe(false);
    expect(document.querySelector('.ai-settings-overlay')).not.toBeNull();
    expect(harness.setSpy).not.toHaveBeenCalled();
  });

  test('rejects non-http base URLs before saving', async () => {
    const harness = mountPlugin({
      provider: 'openai-compatible',
      model: 'llama3.1',
      baseUrl: 'file:///etc/passwd',
    });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();

    overlay.querySelector('[data-role="save"]').click();
    await flush();

    expect(overlay.querySelector('[data-role="error"]').textContent).toMatch(/http:\/\//);
    expect(harness.setSpy).not.toHaveBeenCalled();
  });

  test('_complete surfaces main-process error responses as thrown errors', async () => {
    const harness = mountPlugin({ provider: 'lmstudio' });
    await flush();
    harness.setCompleteResult({ error: 'AI request failed (HTTP 429).', code: 'http_429' });

    await expect(
      harness.plugin._complete({ messages: [{ role: 'user', content: 'hi' }] })
    ).rejects.toThrow('HTTP 429');
  });

  test('chat panel displays provider errors instead of a blank reply', async () => {
    const harness = mountPlugin({ provider: 'lmstudio' });
    await flush();
    harness.setCompleteResult({ error: 'Provider exploded', code: 'http_500' });
    const container = renderChat(harness.getPanel());

    const input = container.querySelector('[data-role="input"]');
    input.value = 'Hello';
    container.querySelector('[data-role="send"]').click();
    await flush();
    await flush();

    const messages = container.querySelector('[data-role="messages"]').textContent;
    expect(messages).toContain('Error: Provider exploded');
  });

  test('chat panel updates when status is refreshed without re-rendering', async () => {
    const harness = mountPlugin({ provider: 'lmstudio' });
    await flush();
    const container = renderChat(harness.getPanel());
    const badge = container.querySelector('[data-role="badge"]');
    expect(badge.textContent).toBe('lmstudio · local-model');

    harness.settings.provider = 'anthropic';
    harness.settings.apiKey = 'ak-test';
    harness.settings.model = 'claude-sonnet-5-6';
    await harness.plugin._refreshStatus();

    expect(badge.textContent).toBe('anthropic · claude-sonnet-5-6');
  });

  test('Load models populates the datalist and selects the first model', async () => {
    const harness = mountPlugin({ provider: 'openai', apiKey: 'sk-test' });
    harness.setListModelsResult({ ok: true, models: ['gpt-4o-mini', 'gpt-4.1', 'o3-mini'] });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();

    const modelInput = overlay.querySelector('[data-role="model"]');
    expect(modelInput.value).toBe('');
    overlay.querySelector('[data-role="load-models"]').click();
    await flush();
    await flush();

    const options = Array.from(overlay.querySelectorAll('[data-role="modelList"] option')).map(
      (o) => o.value
    );
    expect(options).toEqual(['gpt-4o-mini', 'gpt-4.1', 'o3-mini']);
    expect(modelInput.value).toBe('gpt-4o-mini');
    expect(overlay.querySelector('[data-role="status"]').textContent).toContain('3 model');
    const call = harness.ipcInvoke.mock.calls.find(([ch]) => ch === 'ai-assistant:list-models');
    expect(call[1]).toEqual(expect.objectContaining({ provider: 'openai', apiKey: 'sk-test' }));
  });

  test('Test connection shows provider errors inline', async () => {
    const harness = mountPlugin({ provider: 'openai', apiKey: 'sk-bad' });
    harness.setListModelsResult({ ok: false, error: 'Could not list models (HTTP 401).' });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();

    overlay.querySelector('[data-role="test"]').click();
    await flush();
    await flush();
    expect(overlay.querySelector('[data-role="error"]').textContent).toContain('HTTP 401');
    expect(overlay.querySelector('[data-role="status"]').textContent).toBe('');
  });

  test('local GGUF model field offers Select model… picker and saves the chosen path', async () => {
    const harness = mountPlugin({
      provider: 'openai',
      model: 'gpt-4o-mini',
      baseUrl: '',
      apiKey: 'sk-openai',
    });
    harness.setBrowseModelResult({ canceled: false, path: '/home/user/models/qwen.gguf' });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();

    const select = overlay.querySelector('[data-role="provider"]');
    const browseBtn = overlay.querySelector('[data-role="browse-model"]');
    const hint = overlay.querySelector('[data-role="local-hint"]');
    const modelInput = overlay.querySelector('[data-role="model"]');

    // Non-local providers keep the picker hidden.
    expect(browseBtn.hidden).toBe(true);
    expect(hint.hidden).toBe(true);

    select.value = 'local-gguf';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(browseBtn.hidden).toBe(false);
    expect(browseBtn.disabled).toBe(false);
    expect(hint.hidden).toBe(false);
    expect(modelInput.placeholder).toContain('Select model');

    browseBtn.click();
    await flush();
    await flush();
    expect(harness.ipcInvoke).toHaveBeenCalledWith('local-llama:browse-model');
    expect(modelInput.value).toBe('/home/user/models/qwen.gguf');
    expect(overlay.querySelector('[data-role="status"]').textContent).toContain('Model selected');
    expect(overlay.querySelector('[data-role="error"]').textContent).toBe('');

    overlay.querySelector('[data-role="save"]').click();
    await flush();
    await flush();
    expect(harness.settings.provider).toBe('local-gguf');
    expect(harness.settings.model).toBe('/home/user/models/qwen.gguf');
  });

  test('cancelling the model picker keeps the local GGUF path unchanged', async () => {
    const harness = mountPlugin({ provider: 'local-gguf', model: '/models/existing.gguf' });
    harness.setBrowseModelResult({ canceled: true });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();

    const modelInput = overlay.querySelector('[data-role="model"]');
    overlay.querySelector('[data-role="browse-model"]').click();
    await flush();
    await flush();
    expect(modelInput.value).toBe('/models/existing.gguf');
    expect(overlay.querySelector('[data-role="status"]').textContent).toBe('');
  });

  test('Unload model button is shown for Local GGUF and calls local-llama:unload', async () => {
    const harness = mountPlugin({ provider: 'local-gguf', model: '/models/qwen.gguf' });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();

    const unloadBtn = overlay.querySelector('[data-role="unload-model"]');
    expect(unloadBtn.hidden).toBe(false);
    expect(unloadBtn.disabled).toBe(false);
    unloadBtn.click();
    await flush();
    await flush();
    expect(harness.ipcInvoke).toHaveBeenCalledWith('local-llama:unload');
    expect(overlay.querySelector('[data-role="status"]').textContent).toContain('unloaded');

    // Hidden for remote providers.
    const select = overlay.querySelector('[data-role="provider"]');
    select.value = 'openai';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(unloadBtn.hidden).toBe(true);
  });

  test('Unload model failure is surfaced inline', async () => {
    const harness = mountPlugin({ provider: 'local-gguf', model: '/models/qwen.gguf' });
    harness.setUnloadModelResult({ error: 'Model is busy generating.' });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();
    overlay.querySelector('[data-role="unload-model"]').click();
    await flush();
    await flush();
    expect(overlay.querySelector('[data-role="error"]').textContent).toContain('Model is busy');
  });

  test('Unload model updates the usage summary from the returned status', async () => {
    const harness = mountPlugin({ provider: 'local-gguf', model: '/models/qwen.gguf' });
    harness.setLocalStatusResult({
      loaded: true,
      gpuBackend: 'cuda',
      config: { contextSize: 4096, maxTokens: 1024 },
    });
    harness.setUnloadModelResult({
      success: true,
      status: { loaded: false, gpuBackend: null },
    });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();

    const usageSummary = () => overlay.querySelector('[data-role="usage-summary"]').textContent;
    expect(usageSummary()).toContain('loaded (cuda)');

    overlay.querySelector('[data-role="unload-model"]').click();
    await flush();
    await flush();

    expect(usageSummary()).toContain('Local GGUF: not loaded');
    expect(usageSummary()).not.toContain('loaded (cuda)');
  });

  test('Unload model success without a status object still clears the usage summary', async () => {
    const harness = mountPlugin({ provider: 'local-gguf', model: '/models/qwen.gguf' });
    harness.setLocalStatusResult({
      loaded: true,
      gpuBackend: 'vulkan',
      config: { contextSize: 4096, maxTokens: 1024 },
    });
    harness.setUnloadModelResult({ success: true });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();

    const usageSummary = () => overlay.querySelector('[data-role="usage-summary"]').textContent;
    expect(usageSummary()).toContain('loaded (vulkan)');

    overlay.querySelector('[data-role="unload-model"]').click();
    await flush();
    await flush();

    expect(usageSummary()).toContain('Local GGUF: not loaded');
    expect(usageSummary()).not.toContain('loaded (vulkan)');
  });

  test('context and usage settings load, display estimates and persist with local config', async () => {
    const harness = mountPlugin({
      provider: 'local-gguf',
      model: '/models/qwen.gguf',
      contextBudget: 12000,
      contextMaxBlocks: 5,
      contextTopK: 4,
      conversations: [
        {
          id: 'c1',
          title: 'Chat',
          messages: [
            { role: 'user', content: 'x'.repeat(400) },
            { role: 'assistant', content: 'y'.repeat(400) },
          ],
          summary: 'compact summary',
          createdAt: 1,
          updatedAt: 10,
        },
      ],
    });
    harness.setLocalStatusResult({
      loaded: true,
      gpuBackend: 'vulkan',
      config: { contextSize: 8192, maxTokens: 2048 },
    });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();

    const budget = overlay.querySelector('[data-role="context-budget"]');
    expect(budget.value).toBe('12000');
    expect(overlay.querySelector('[data-role="context-max-blocks"]').value).toBe('5');
    expect(overlay.querySelector('[data-role="context-top-k"]').value).toBe('4');
    expect(overlay.querySelector('[data-role="local-context-size"]').value).toBe('8192');
    expect(overlay.querySelector('[data-role="local-max-tokens"]').value).toBe('2048');
    const usage = overlay.querySelector('[data-role="usage-summary"]').textContent;
    expect(usage).toContain('latest chat 2 messages');
    expect(usage).toContain('compacted summary');
    expect(usage).toContain('loaded (vulkan)');
    expect(usage).toContain('window 8192 tokens');

    budget.value = '16000';
    overlay.querySelector('[data-role="context-max-blocks"]').value = '6';
    overlay.querySelector('[data-role="context-top-k"]').value = '7';
    overlay.querySelector('[data-role="local-context-size"]').value = '4096';
    overlay.querySelector('[data-role="local-max-tokens"]').value = '1024';
    overlay.querySelector('[data-role="save"]').click();
    await flush();
    await flush();

    expect(harness.settings.contextBudget).toBe(16000);
    expect(harness.settings.contextMaxBlocks).toBe(6);
    expect(harness.settings.contextTopK).toBe(7);
    expect(harness.ipcInvoke).toHaveBeenCalledWith('local-llama:save-config', {
      contextSize: 4096,
      maxTokens: 1024,
    });
  });

  test('chat panel syncs when main broadcasts provider/model or local model changes', async () => {
    const harness = mountPlugin({ provider: '', model: '' });
    await flush();
    const container = renderChat(harness.getPanel());
    await flush();
    await flush();

    const badge = container.querySelector('[data-role="badge"]');
    expect(badge.textContent).toBe('Not configured');
    const handlers = harness.streamListeners.get('ai-assistant:settings-changed');
    expect(handlers && handlers.size).toBeGreaterThanOrEqual(1);

    harness.settings.provider = 'local-gguf';
    harness.settings.model = '/models/qwen2.5-7b.gguf';
    for (const handler of handlers) handler({ key: 'local-llama' });
    await flush();
    await flush();

    expect(badge.textContent).toBe('local-gguf · /models/qwen2.5-7b.gguf');
    expect(badge.classList.contains('ai-chat-badge-ok')).toBe(true);

    harness.settings.model = '/models/new-model.gguf';
    for (const handler of handlers) handler({ key: 'plugins.ai-assistant.model' });
    await flush();
    await flush();
    expect(badge.textContent).toBe('local-gguf · /models/new-model.gguf');
  });

  test('accepts Local GGUF max output tokens above the old 8192 ceiling', async () => {
    const harness = mountPlugin({ provider: 'local-gguf', model: '/models/qwen.gguf' });
    harness.setLocalStatusResult({
      loaded: false,
      gpuBackend: null,
      config: { contextSize: 32768, maxTokens: 1024 },
    });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();
    const maxTokens = overlay.querySelector('[data-role="local-max-tokens"]');
    expect(maxTokens.max).toBe('131072');
    maxTokens.value = '32768';
    overlay.querySelector('[data-role="save"]').click();
    await flush();
    await flush();
    expect(harness.ipcInvoke).toHaveBeenCalledWith('local-llama:save-config', {
      contextSize: 32768,
      maxTokens: 32768,
    });
  });

  test('rejects out-of-range context settings before saving', async () => {
    const harness = mountPlugin({ provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk' });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();
    overlay.querySelector('[data-role="context-budget"]').value = '10';
    overlay.querySelector('[data-role="save"]').click();
    await flush();
    expect(overlay.querySelector('[data-role="error"]').textContent).toContain('Context budget');
    expect(harness.setSpy).not.toHaveBeenCalled();
  });

  test('provider profiles are preserved in memory and persisted on save', async () => {
    const harness = mountPlugin({
      provider: 'openai',
      model: 'gpt-4o-mini',
      baseUrl: '',
      apiKey: 'sk-openai',
    });
    await flush();
    const container = renderChat(harness.getPanel());
    const overlay = await openSettings(container);
    await flush();
    await flush();

    const select = overlay.querySelector('[data-role="provider"]');
    const modelInput = overlay.querySelector('[data-role="model"]');
    const keyInput = overlay.querySelector('[data-role="apiKey"]');

    // Switch to Ollama: OpenAI fields are cleared, not carried over.
    select.value = 'ollama';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(keyInput.value).toBe('');
    modelInput.value = 'llama3.1';

    // Switch back to OpenAI: the in-memory profile restores the key/model.
    select.value = 'openai';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(modelInput.value).toBe('gpt-4o-mini');
    expect(keyInput.value).toBe('sk-openai');

    // Save records the active provider + profiles map for all visited ones.
    overlay.querySelector('[data-role="save"]').click();
    await flush();
    await flush();
    expect(harness.settings.provider).toBe('openai');
    expect(harness.settings.profiles).toEqual(
      expect.objectContaining({
        openai: expect.objectContaining({ model: 'gpt-4o-mini', apiKey: 'sk-openai' }),
        ollama: expect.objectContaining({ model: 'llama3.1' }),
      })
    );
  });

  test('chat panel streams through the plugin IPC wiring and persists the final reply', async () => {
    const harness = mountPlugin({ provider: 'lmstudio' });
    await flush();
    harness.setStreamStartResult({ ok: true });
    const container = renderChat(harness.getPanel());

    const input = container.querySelector('[data-role="input"]');
    input.value = 'Stream me';
    container.querySelector('[data-role="send"]').click();
    await flush();

    const startCall = harness.ipcInvoke.mock.calls.find(
      ([channel]) => channel === 'ai-assistant:stream-start'
    );
    expect(startCall).toBeDefined();
    const { requestId, request } = startCall[1];
    expect(request).toEqual({ messages: [{ role: 'user', content: 'Stream me' }] });
    expect(harness.streamListeners.get('ai-assistant:stream-chunk').size).toBe(1);

    harness.emitStream('ai-assistant:stream-chunk', { requestId, chunk: 'Streamed ' });
    harness.emitStream('ai-assistant:stream-chunk', { requestId, chunk: 'reply' });
    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'Streamed reply'
    );
    harness.emitStream('ai-assistant:stream-done', { requestId });
    await flush();
    await flush();

    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'Streamed reply'
    );
    expect(harness.streamListeners.get('ai-assistant:stream-chunk').size).toBe(0);
    const saved = harness.setSpy.mock.calls.filter(([key]) => key === 'conversations').pop();
    expect(saved).toBeDefined();
    expect(saved[1][0].messages).toEqual([
      { role: 'user', content: 'Stream me' },
      { role: 'assistant', content: 'Streamed reply' },
    ]);
  });

  test('plugin Stop button calls ai-assistant:stream-cancel and keeps partial content', async () => {
    const harness = mountPlugin({ provider: 'lmstudio' });
    await flush();
    harness.setStreamStartResult({ ok: true });
    const container = renderChat(harness.getPanel());

    const input = container.querySelector('[data-role="input"]');
    input.value = 'Stop me';
    container.querySelector('[data-role="send"]').click();
    await flush();

    const startCall = harness.ipcInvoke.mock.calls.find(
      ([channel]) => channel === 'ai-assistant:stream-start'
    );
    const { requestId } = startCall[1];
    harness.emitStream('ai-assistant:stream-chunk', { requestId, chunk: 'Partial reply' });

    const stop = container.querySelector('[data-role="stop"]');
    expect(stop.hidden).toBe(false);
    stop.click();
    await flush();

    expect(harness.ipcInvoke).toHaveBeenCalledWith('ai-assistant:stream-cancel', { requestId });
    harness.emitStream('ai-assistant:stream-error', {
      requestId,
      code: 'aborted',
      message: 'Aborted',
    });
    await flush();
    await flush();

    const messages = container.querySelector('[data-role="messages"]').textContent;
    expect(messages).toContain('Partial reply');
    expect(messages).not.toContain('Error:');
    expect(stop.hidden).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
  });
});

describe('AI Assistant plugin — folder context', () => {
  test('attaches a picked folder and sends its files as document context', async () => {
    const harness = mountPlugin({ provider: 'lmstudio', model: 'local-model' });
    harness.setFolderPickResult({ canceled: false, path: '/tmp/context-folder' });
    harness.setListFilesResult([{ path: '/tmp/context-folder/curing.md', name: 'curing.md' }]);
    harness.setReadFileResult('Concrete curing requires water for seven days.');
    await flush();
    const container = renderChat(harness.getPanel());

    const attachBtn = container.querySelector('[data-role="attach-folder"]');
    expect(attachBtn).not.toBeNull();
    expect(attachBtn.hidden).toBe(false);
    attachBtn.click();
    await flush();
    await flush();

    expect(harness.ipcInvoke).toHaveBeenCalledWith('batch-jobs:pick-folder', expect.any(Object));
    const chip = container.querySelector('[data-role="folder-chip"]');
    expect(chip.hidden).toBe(false);
    expect(chip.title).toBe('/tmp/context-folder');
    expect(container.querySelector('[data-role="folder-name"]').textContent).toBe('context-folder');
    expect(container.querySelector('[data-role="use-context"]').checked).toBe(true);

    container.querySelector('[data-role="input"]').value = 'concrete curing water';
    container.querySelector('[data-role="send"]').click();
    await flush();
    await flush();
    await flush();

    expect(harness.ipcInvoke).toHaveBeenCalledWith(
      'quick-switcher:list-files',
      expect.objectContaining({ dir: '/tmp/context-folder' })
    );
    const completeCall = harness.ipcInvoke.mock.calls.find(
      ([channel]) => channel === 'ai-assistant:complete'
    );
    expect(completeCall).toBeTruthy();
    expect(completeCall[1].system).toContain('/tmp/context-folder/curing.md');
    expect(completeCall[1].system).toContain('Concrete curing requires water');
  });
});

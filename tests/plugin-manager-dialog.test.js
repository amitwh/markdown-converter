/**
 * @jest-environment jsdom
 *
 * Tests for the reusable CAMS2 Plugin Manager dialog (v5, M7.2). Exercises the
 * real modal DOM with injected plugin/settings/toggle/reload adapters.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager for the dialog
window.Lucide = { createIcons: jest.fn() };

const {
  showPluginManagerDialog,
  closePluginManagerDialog,
  isPluginManagerDialogOpen,
} = require('../src/renderer/plugin-manager-dialog');

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

function aiPlugin(overrides = {}) {
  return {
    id: 'ai-assistant',
    name: 'AI Assistant',
    version: '1.2.0',
    description: 'Multi-provider AI help',
    dir: '/app/src/plugins/built-in/ai-assistant',
    manifest: {
      id: 'ai-assistant',
      name: 'AI Assistant',
      version: '1.2.0',
      description: 'Multi-provider AI help',
      extensionPoints: {
        sidebar: [{ id: 'chat', title: 'AI Chat', order: 40 }],
        commands: [
          { id: 'summarize-selection', label: 'AI: Summarize Selection', shortcut: 'Ctrl+Alt+S' },
          { id: 'open-chat', label: 'AI: Open Chat', shortcut: '' },
        ],
      },
      settings: [
        { key: 'provider', type: 'string', default: 'openai', label: 'Provider' },
        { key: 'temperature', type: 'number', default: 0.7, label: 'Temperature' },
        { key: 'streaming', type: 'boolean', default: true, label: 'Streaming' },
      ],
    },
    ...overrides,
  };
}

function customPlugin(overrides = {}) {
  return {
    id: 'custom-one',
    name: 'Custom One',
    version: '0.9.0',
    description: 'Adds custom magic to documents',
    builtIn: false,
    ...overrides,
  };
}

function baseDeps(overrides = {}) {
  return {
    getPlugins: jest.fn(() => [aiPlugin(), customPlugin()]),
    notify: jest.fn(),
    ...overrides,
  };
}

function settingsDeps(overrides = {}) {
  return baseDeps({
    getPluginSettings: jest.fn((pluginId) =>
      pluginId === 'ai-assistant' ? { provider: 'openai', temperature: 0.7, streaming: true } : {}
    ),
    savePluginSetting: jest.fn(),
    ...overrides,
  });
}

function dialogEl() {
  return document.getElementById('plugin-manager-dialog');
}

function statusEl() {
  return document.getElementById('plugin-manager-status');
}

function summaryEl() {
  return document.getElementById('plugin-manager-summary');
}

function searchInput() {
  return document.getElementById('plugin-manager-search');
}

function listEl() {
  return document.getElementById('plugin-manager-list');
}

function cards() {
  return Array.from(listEl().querySelectorAll('.plugin-manager-card'));
}

function cardById(id) {
  return cards().find((card) => card.dataset.pluginId === id) || null;
}

function setSearch(value) {
  searchInput().value = value;
  searchInput().dispatchEvent(new Event('input', { bubbles: true }));
}

function saveButton(card) {
  return card.querySelector('[data-action="save-settings"]');
}

function toggleInput(card) {
  return card.querySelector('[data-action="toggle-enabled"]');
}

function settingInput(card, key) {
  return card.querySelector(`input[data-setting-key="${key}"]`);
}

function setSetting(card, key, value) {
  const input = settingInput(card, key);
  if (input.type === 'checkbox') {
    input.checked = value;
  } else {
    input.value = String(value);
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

afterEach(async () => {
  closePluginManagerDialog();
  await flush();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  delete window.__xss;
});

describe('Plugin Manager dialog shell and listing', () => {
  it('opens the CAMS2 modal shell and lists plugins with summary, badges and counts', async () => {
    const deps = baseDeps();
    const promise = showPluginManagerDialog(deps);

    expect(isPluginManagerDialogOpen()).toBe(true);
    expect(dialogEl()).not.toBeNull();
    expect(dialogEl().classList.contains('modal')).toBe(true);
    expect(dialogEl().classList.contains('open')).toBe(true);
    expect(dialogEl().querySelector('.modal-content').classList.contains('large')).toBe(true);
    expect(dialogEl().getAttribute('role')).toBe('dialog');
    expect(dialogEl().getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById('plugin-manager-title').textContent).toBe('Plugin Manager');
    expect(dialogEl().querySelector('.modal-close i[data-lucide="x"]')).not.toBeNull();
    expect(document.getElementById('plugin-manager-close-footer').textContent).toBe('Close');

    expect(summaryEl().textContent).toBe('2 plugins installed · 1 built-in');
    expect(cards()).toHaveLength(2);

    const ai = cardById('ai-assistant');
    expect(ai.querySelector('.plugin-manager-card-title').textContent).toBe('AI Assistant');
    expect(ai.querySelector('.plugin-manager-badge--version').textContent).toBe('v1.2.0');
    expect(ai.querySelector('.plugin-manager-badge--built-in').textContent).toBe('Built-in');
    expect(ai.querySelector('.plugin-manager-card-description').textContent).toBe(
      'Multi-provider AI help'
    );
    expect(ai.querySelector('[data-count="commands"]').textContent).toBe('2 commands');
    expect(ai.querySelector('[data-count="panels"]').textContent).toBe('1 panel');
    expect(ai.querySelector('[data-count="settings"]').textContent).toBe('3 settings');
    expect(toggleInput(ai)).toBeNull();

    const custom = cardById('custom-one');
    expect(custom.querySelector('.plugin-manager-badge--version').textContent).toBe('v0.9.0');
    expect(custom.querySelector('.plugin-manager-badge--custom').textContent).toBe('Custom');
    expect(custom.querySelector('[data-count="commands"]').textContent).toBe('0 commands');
    expect(custom.querySelector('[data-count="panels"]').textContent).toBe('0 panels');
    expect(custom.querySelector('[data-count="settings"]').textContent).toBe('0 settings');

    expect(deps.getPlugins).toHaveBeenCalledTimes(1);
    document.getElementById('plugin-manager-close-footer').click();
    await expect(promise).resolves.toBe(false);
  });

  it('accepts the simpler plugin shape without a nested manifest', async () => {
    const simple = {
      id: 'simple-plugin',
      name: 'Simple Plugin',
      version: '1.0.0',
      description: 'A simple plugin entry',
      extensionPoints: {
        commands: [{ id: 'go', label: 'Go' }],
      },
      settings: [],
      active: false,
    };
    const deps = baseDeps({ getPlugins: jest.fn(() => [simple]) });
    const promise = showPluginManagerDialog(deps);

    const card = cardById('simple-plugin');
    expect(card).not.toBeNull();
    expect(card.querySelector('.plugin-manager-card-title').textContent).toBe('Simple Plugin');
    expect(card.querySelector('[data-count="commands"]').textContent).toBe('1 command');
    expect(card.dataset.active).toBe('false');

    const details = card.querySelector('details.plugin-manager-details');
    expect(details.querySelector('[data-command-id="go"]').textContent).toContain('Go');

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows the empty state when no plugins are installed', async () => {
    const deps = baseDeps({ getPlugins: jest.fn(() => []) });
    const promise = showPluginManagerDialog(deps);

    expect(summaryEl().textContent).toBe('0 plugins installed · 0 built-in');
    expect(listEl().querySelector('.plugin-manager-empty').textContent).toBe(
      'No plugins installed.'
    );
    expect(cards()).toHaveLength(0);

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows a loading state for async getPlugins and then renders the plugins', async () => {
    let resolvePlugins;
    const getPlugins = jest.fn(
      () =>
        new Promise((resolve) => {
          resolvePlugins = resolve;
        })
    );
    const promise = showPluginManagerDialog(baseDeps({ getPlugins }));

    expect(listEl().querySelector('.plugin-manager-empty').textContent).toBe('Loading plugins…');

    resolvePlugins([aiPlugin(), customPlugin()]);
    await flush();

    expect(cards()).toHaveLength(2);
    expect(summaryEl().textContent).toBe('2 plugins installed · 1 built-in');

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('reports sanitized load errors and still shows the empty state', async () => {
    const deps = baseDeps({
      getPlugins: jest.fn(() => {
        throw new Error('  Storage   exploded\nwhile   loading  ');
      }),
    });
    const promise = showPluginManagerDialog(deps);

    expect(statusEl().textContent).toBe('Storage exploded while loading');
    expect(statusEl().classList.contains('plugin-manager-status--error')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Storage exploded while loading', 'error');
    expect(listEl().querySelector('.plugin-manager-empty').textContent).toBe(
      'No plugins installed.'
    );

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('reports rejected async getPlugins errors', async () => {
    const getPlugins = jest.fn(() => Promise.reject(new Error('Registry offline')));
    const promise = showPluginManagerDialog(baseDeps({ getPlugins }));

    expect(listEl().querySelector('.plugin-manager-empty').textContent).toBe('Loading plugins…');
    await flush();

    expect(statusEl().textContent).toBe('Registry offline');
    expect(statusEl().classList.contains('plugin-manager-status--error')).toBe(true);
    expect(listEl().querySelector('.plugin-manager-empty').textContent).toBe(
      'No plugins installed.'
    );

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Plugin Manager search and details', () => {
  it('filters plugins by name, id and description and shows a search empty state', async () => {
    const promise = showPluginManagerDialog(baseDeps());

    setSearch('custom');
    expect(cards().map((card) => card.dataset.pluginId)).toEqual(['custom-one']);

    setSearch('AI Assistant');
    expect(cards().map((card) => card.dataset.pluginId)).toEqual(['ai-assistant']);

    setSearch('ai-assistant');
    expect(cards().map((card) => card.dataset.pluginId)).toEqual(['ai-assistant']);

    setSearch('magic');
    expect(cards().map((card) => card.dataset.pluginId)).toEqual(['custom-one']);

    setSearch('zzzz-no-match');
    expect(cards()).toHaveLength(0);
    expect(listEl().querySelector('.plugin-manager-empty').textContent).toBe(
      'No plugins match your search.'
    );

    setSearch('');
    expect(cards()).toHaveLength(2);

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('expands Details to show commands, sidebar panels and settings entries', async () => {
    const promise = showPluginManagerDialog(baseDeps());

    const card = cardById('ai-assistant');
    const details = card.querySelector('details.plugin-manager-details');
    expect(details).not.toBeNull();
    expect(details.querySelector('summary').textContent).toBe('Details');

    details.open = true;
    details.dispatchEvent(new Event('toggle'));

    const command = details.querySelector('[data-command-id="summarize-selection"]');
    expect(command).not.toBeNull();
    expect(command.textContent).toContain('AI: Summarize Selection');
    expect(command.textContent).toContain('summarize-selection');
    expect(command.textContent).toContain('Ctrl+Alt+S');

    const panel = details.querySelector('[data-panel-id="chat"]');
    expect(panel).not.toBeNull();
    expect(panel.textContent).toContain('AI Chat');
    expect(panel.textContent).toContain('chat');

    const settingsItems = details.querySelectorAll(
      '.plugin-manager-detail-section [data-setting-key]'
    );
    expect(settingsItems).toHaveLength(3);
    const provider = details.querySelector('[data-setting-key="provider"]');
    expect(provider.textContent).toContain('provider');
    expect(provider.textContent).toContain('Provider');
    expect(provider.textContent).toContain('string');
    expect(provider.textContent).toContain('default: openai');

    const temperature = details.querySelector('[data-setting-key="temperature"]');
    expect(temperature.textContent).toContain('number');
    expect(temperature.textContent).toContain('default: 0.7');

    const streaming = details.querySelector('[data-setting-key="streaming"]');
    expect(streaming.textContent).toContain('boolean');
    expect(streaming.textContent).toContain('default: true');

    const customDetails = cardById('custom-one').querySelector('details.plugin-manager-details');
    expect(customDetails.querySelector('.plugin-manager-details-empty').textContent).toBe(
      'No extension points declared.'
    );

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Plugin Manager settings', () => {
  it('loads sync settings into text, number and boolean inputs', async () => {
    const getPluginSettings = jest.fn(() => ({
      provider: 'anthropic',
      temperature: 1.5,
      streaming: false,
    }));
    const deps = settingsDeps({ getPluginSettings });
    const promise = showPluginManagerDialog(deps);

    expect(getPluginSettings).toHaveBeenCalledTimes(1);
    expect(getPluginSettings).toHaveBeenCalledWith('ai-assistant');

    const card = cardById('ai-assistant');
    const section = card.querySelector('.plugin-manager-settings');
    expect(section).not.toBeNull();
    expect(section.querySelector('.plugin-manager-settings-title').textContent).toBe('Settings');

    const provider = settingInput(card, 'provider');
    expect(provider.type).toBe('text');
    expect(provider.value).toBe('anthropic');

    const temperature = settingInput(card, 'temperature');
    expect(temperature.type).toBe('number');
    expect(temperature.value).toBe('1.5');

    const streaming = settingInput(card, 'streaming');
    expect(streaming.type).toBe('checkbox');
    expect(streaming.checked).toBe(false);

    expect(saveButton(card)).not.toBeNull();
    expect(cardById('custom-one').querySelector('.plugin-manager-settings')).toBeNull();

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('loads async settings and shows an inline loading state first', async () => {
    let resolveSettings;
    const getPluginSettings = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve;
        })
    );
    const deps = settingsDeps({ getPluginSettings });
    const promise = showPluginManagerDialog(deps);

    let card = cardById('ai-assistant');
    expect(card.querySelector('.plugin-manager-settings-loading').textContent).toBe(
      'Loading settings…'
    );

    resolveSettings({ provider: 'ollama', temperature: 0.2, streaming: false });
    await flush();

    card = cardById('ai-assistant');
    expect(card.querySelector('.plugin-manager-settings-loading')).toBeNull();
    expect(settingInput(card, 'provider').value).toBe('ollama');
    expect(settingInput(card, 'temperature').value).toBe('0.2');
    expect(settingInput(card, 'streaming').checked).toBe(false);

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('saves only changed keys and shows a success status', async () => {
    const deps = settingsDeps();
    const promise = showPluginManagerDialog(deps);

    const card = cardById('ai-assistant');
    setSetting(card, 'provider', 'anthropic');
    setSetting(card, 'temperature', '1.2');
    saveButton(card).click();

    expect(deps.savePluginSetting).toHaveBeenCalledTimes(2);
    expect(deps.savePluginSetting).toHaveBeenNthCalledWith(
      1,
      'ai-assistant',
      'provider',
      'anthropic'
    );
    expect(deps.savePluginSetting).toHaveBeenNthCalledWith(2, 'ai-assistant', 'temperature', 1.2);
    expect(deps.savePluginSetting).not.toHaveBeenCalledWith(
      'ai-assistant',
      'streaming',
      expect.anything()
    );

    expect(statusEl().textContent).toBe('Settings saved for AI Assistant.');
    expect(statusEl().classList.contains('plugin-manager-status--success')).toBe(true);
    expect(cardById('ai-assistant').querySelector('.plugin-manager-card-status').textContent).toBe(
      'Settings saved for AI Assistant.'
    );
    expect(deps.notify).toHaveBeenCalledWith('Settings saved for AI Assistant.', 'success');

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('saves a boolean toggle change as a real boolean', async () => {
    const deps = settingsDeps();
    const promise = showPluginManagerDialog(deps);

    const card = cardById('ai-assistant');
    setSetting(card, 'streaming', false);
    saveButton(card).click();

    expect(deps.savePluginSetting).toHaveBeenCalledTimes(1);
    expect(deps.savePluginSetting).toHaveBeenCalledWith('ai-assistant', 'streaming', false);

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('saves multiple changed keys sequentially when savePluginSetting is async', async () => {
    const savePluginSetting = jest.fn(() => Promise.resolve());
    const deps = settingsDeps({ savePluginSetting });
    const promise = showPluginManagerDialog(deps);

    const card = cardById('ai-assistant');
    setSetting(card, 'provider', 'anthropic');
    setSetting(card, 'temperature', '1.2');
    saveButton(card).click();

    expect(savePluginSetting).toHaveBeenCalledTimes(1);
    await flush();

    expect(savePluginSetting).toHaveBeenCalledTimes(2);
    expect(savePluginSetting).toHaveBeenNthCalledWith(1, 'ai-assistant', 'provider', 'anthropic');
    expect(savePluginSetting).toHaveBeenNthCalledWith(2, 'ai-assistant', 'temperature', 1.2);
    expect(statusEl().textContent).toBe('Settings saved for AI Assistant.');
    expect(statusEl().classList.contains('plugin-manager-status--success')).toBe(true);

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows no changes status without calling savePluginSetting', async () => {
    const deps = settingsDeps();
    const promise = showPluginManagerDialog(deps);

    const card = cardById('ai-assistant');
    saveButton(card).click();

    expect(deps.savePluginSetting).not.toHaveBeenCalled();
    expect(statusEl().textContent).toBe('No changes to save.');
    expect(statusEl().classList.contains('plugin-manager-status--info')).toBe(true);

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('catches sync save errors inline with sanitized text and keeps the edit', async () => {
    const savePluginSetting = jest.fn(() => {
      throw new Error('  Disk   full\nplease retry  ');
    });
    const deps = settingsDeps({ savePluginSetting });
    const promise = showPluginManagerDialog(deps);

    let card = cardById('ai-assistant');
    setSetting(card, 'provider', 'anthropic');
    saveButton(card).click();

    expect(statusEl().textContent).toBe('Disk full please retry');
    expect(statusEl().classList.contains('plugin-manager-status--error')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Disk full please retry', 'error');
    card = cardById('ai-assistant');
    expect(card.querySelector('.plugin-manager-card-status').textContent).toBe(
      'Disk full please retry'
    );
    expect(settingInput(card, 'provider').value).toBe('anthropic');

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('catches rejected async save calls', async () => {
    const savePluginSetting = jest.fn(() => Promise.reject(new Error('Write blocked')));
    const deps = settingsDeps({ savePluginSetting });
    const promise = showPluginManagerDialog(deps);

    const card = cardById('ai-assistant');
    setSetting(card, 'provider', 'anthropic');
    saveButton(card).click();
    await flush();

    expect(statusEl().textContent).toBe('Write blocked');
    expect(statusEl().classList.contains('plugin-manager-status--error')).toBe(true);

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows settings load errors inline and still renders default inputs', async () => {
    const getPluginSettings = jest.fn(() => {
      throw new Error('Cannot read settings file');
    });
    const deps = settingsDeps({ getPluginSettings });
    const promise = showPluginManagerDialog(deps);

    const card = cardById('ai-assistant');
    expect(card.querySelector('.plugin-manager-settings-error').textContent).toBe(
      'Cannot read settings file'
    );
    expect(statusEl().textContent).toBe('Cannot read settings file');
    expect(statusEl().classList.contains('plugin-manager-status--error')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Cannot read settings file', 'error');
    expect(settingInput(card, 'provider').value).toBe('openai');
    expect(settingInput(card, 'temperature').value).toBe('0.7');
    expect(settingInput(card, 'streaming').checked).toBe(true);

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('omits the settings section when no settings adapters are supplied', async () => {
    const promise = showPluginManagerDialog(baseDeps());

    const card = cardById('ai-assistant');
    expect(card.querySelector('.plugin-manager-settings')).toBeNull();
    expect(saveButton(card)).toBeNull();
    // The manifest settings still appear in the Details disclosure.
    expect(card.querySelector('details [data-setting-key="provider"]').textContent).toContain(
      'provider'
    );

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Plugin Manager enable toggle', () => {
  it('renders an Enabled checkbox when setPluginEnabled is supplied and calls it', async () => {
    const setPluginEnabled = jest.fn();
    const deps = baseDeps({ setPluginEnabled });
    const promise = showPluginManagerDialog(deps);

    let card = cardById('ai-assistant');
    const toggle = toggleInput(card);
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(true);
    expect(toggle.closest('label').textContent).toContain('Enabled');

    toggle.checked = false;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));

    expect(setPluginEnabled).toHaveBeenCalledWith('ai-assistant', false);
    expect(statusEl().textContent).toBe('Disabled AI Assistant.');
    expect(statusEl().classList.contains('plugin-manager-status--success')).toBe(true);
    card = cardById('ai-assistant');
    expect(card.dataset.active).toBe('false');
    expect(toggleInput(card).checked).toBe(false);

    toggleInput(card).checked = true;
    toggleInput(card).dispatchEvent(new Event('change', { bubbles: true }));

    expect(setPluginEnabled).toHaveBeenLastCalledWith('ai-assistant', true);
    expect(statusEl().textContent).toBe('Enabled AI Assistant.');
    expect(cardById('ai-assistant').dataset.active).toBe('true');

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('does not render a toggle when setPluginEnabled is absent', async () => {
    const promise = showPluginManagerDialog(baseDeps());

    expect(cardById('ai-assistant').querySelector('[data-action="toggle-enabled"]')).toBeNull();
    expect(toggleInput(cardById('custom-one'))).toBeNull();

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('reverts the checkbox and reports an error when setPluginEnabled throws', async () => {
    const setPluginEnabled = jest.fn(() => {
      throw new Error('Cannot disable plugin');
    });
    const deps = baseDeps({ setPluginEnabled });
    const promise = showPluginManagerDialog(deps);

    let card = cardById('ai-assistant');
    const toggle = toggleInput(card);
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));

    expect(toggle.checked).toBe(true);
    expect(statusEl().textContent).toBe('Cannot disable plugin');
    expect(statusEl().classList.contains('plugin-manager-status--error')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Cannot disable plugin', 'error');
    card = cardById('ai-assistant');
    expect(card.dataset.active).toBe('true');
    expect(toggleInput(card).checked).toBe(true);

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Plugin Manager reload, close and security', () => {
  it('reloads plugins through reloadPlugins and refetches getPlugins', async () => {
    const getPlugins = jest
      .fn()
      .mockReturnValueOnce([aiPlugin()])
      .mockReturnValueOnce([aiPlugin(), customPlugin()]);
    const reloadPlugins = jest.fn();
    const deps = baseDeps({ getPlugins, reloadPlugins });
    const promise = showPluginManagerDialog(deps);

    expect(cards()).toHaveLength(1);
    const reloadButton = document.getElementById('plugin-manager-reload');
    expect(reloadButton.classList.contains('hidden')).toBe(false);

    reloadButton.click();

    expect(reloadPlugins).toHaveBeenCalledTimes(1);
    expect(getPlugins).toHaveBeenCalledTimes(2);
    expect(cards()).toHaveLength(2);
    expect(summaryEl().textContent).toBe('2 plugins installed · 1 built-in');
    expect(statusEl().textContent).toBe('Plugins reloaded.');
    expect(statusEl().classList.contains('plugin-manager-status--success')).toBe(true);

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('waits for an async reloadPlugins before refetching getPlugins', async () => {
    let resolveReload;
    const reloadPlugins = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveReload = resolve;
        })
    );
    const getPlugins = jest
      .fn()
      .mockReturnValueOnce([aiPlugin()])
      .mockReturnValueOnce([aiPlugin(), customPlugin()]);
    const deps = baseDeps({ getPlugins, reloadPlugins });
    const promise = showPluginManagerDialog(deps);

    document.getElementById('plugin-manager-reload').click();

    expect(reloadPlugins).toHaveBeenCalledTimes(1);
    expect(getPlugins).toHaveBeenCalledTimes(1);

    resolveReload();
    await flush();

    expect(getPlugins).toHaveBeenCalledTimes(2);
    expect(cards()).toHaveLength(2);
    expect(statusEl().textContent).toBe('Plugins reloaded.');

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('hides the reload button when reloadPlugins is absent', async () => {
    const promise = showPluginManagerDialog(baseDeps());

    expect(document.getElementById('plugin-manager-reload').classList.contains('hidden')).toBe(
      true
    );

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('reports reload errors without refetching the list', async () => {
    const getPlugins = jest.fn(() => [aiPlugin()]);
    const reloadPlugins = jest.fn(() => {
      throw new Error('Reload failed');
    });
    const deps = baseDeps({ getPlugins, reloadPlugins });
    const promise = showPluginManagerDialog(deps);

    document.getElementById('plugin-manager-reload').click();

    expect(reloadPlugins).toHaveBeenCalledTimes(1);
    expect(getPlugins).toHaveBeenCalledTimes(1);
    expect(statusEl().textContent).toBe('Reload failed');
    expect(statusEl().classList.contains('plugin-manager-status--error')).toBe(true);

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('resolves false on Escape, X, footer Close, backdrop and closePluginManagerDialog', async () => {
    let promise = showPluginManagerDialog(baseDeps());
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    await expect(promise).resolves.toBe(false);
    expect(isPluginManagerDialogOpen()).toBe(false);

    promise = showPluginManagerDialog(baseDeps());
    dialogEl().querySelector('.modal-close').click();
    await expect(promise).resolves.toBe(false);
    expect(isPluginManagerDialogOpen()).toBe(false);

    promise = showPluginManagerDialog(baseDeps());
    document.getElementById('plugin-manager-close-footer').click();
    await expect(promise).resolves.toBe(false);
    expect(isPluginManagerDialogOpen()).toBe(false);

    promise = showPluginManagerDialog(baseDeps());
    dialogEl().querySelector('.modal-backdrop').click();
    await expect(promise).resolves.toBe(false);
    expect(isPluginManagerDialogOpen()).toBe(false);

    promise = showPluginManagerDialog(baseDeps());
    expect(isPluginManagerDialogOpen()).toBe(true);
    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
    expect(isPluginManagerDialogOpen()).toBe(false);
  });

  it('refreshes the plugin list and resets search on reopen', async () => {
    const second = customPlugin({ id: 'second', name: 'Second Plugin', description: 'Later' });
    const getPlugins = jest
      .fn()
      .mockReturnValueOnce([aiPlugin()])
      .mockReturnValueOnce([aiPlugin(), second]);
    const deps = baseDeps({ getPlugins });

    let promise = showPluginManagerDialog(deps);
    setSearch('zzzz');
    expect(cards()).toHaveLength(0);
    document.getElementById('plugin-manager-close-footer').click();
    await expect(promise).resolves.toBe(false);

    promise = showPluginManagerDialog(deps);
    expect(getPlugins).toHaveBeenCalledTimes(2);
    expect(searchInput().value).toBe('');
    expect(cards()).toHaveLength(2);
    expect(cardById('second').querySelector('.plugin-manager-card-title').textContent).toBe(
      'Second Plugin'
    );
    expect(summaryEl().textContent).toBe('2 plugins installed · 1 built-in');

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('escapes hostile plugin-derived strings in name, description, commands and labels', async () => {
    const hostile = {
      id: 'evil',
      name: '<img src=x onerror="window.__xss=1">',
      version: '<b>9.9.9</b>',
      description: '<script>window.__xss=2</script>',
      builtIn: false,
      extensionPoints: {
        commands: [
          {
            id: 'do-evil',
            label: '<svg onload="window.__xss=3">Evil Command</svg>',
            shortcut: '<b>Ctrl+E</b>',
          },
        ],
        sidebar: [{ id: 'evil-panel', title: '<i>Evil Panel</i>' }],
      },
      settings: [
        {
          key: 'evil-key',
          label: '<u>Evil Setting</u>',
          type: 'string',
          default: '<em>default</em>',
        },
      ],
    };
    const deps = settingsDeps({
      getPlugins: jest.fn(() => [hostile]),
      getPluginSettings: jest.fn(() => ({ 'evil-key': '<strong>value</strong>' })),
    });
    const promise = showPluginManagerDialog(deps);

    const card = cardById('evil');
    expect(card).not.toBeNull();
    expect(card.querySelector('img, script, svg, b, i, u, em, strong')).toBeNull();
    expect(card.querySelector('.plugin-manager-card-title').textContent).toBe(
      '<img src=x onerror="window.__xss=1">'
    );
    expect(card.querySelector('.plugin-manager-card-description').textContent).toBe(
      '<script>window.__xss=2</script>'
    );
    expect(card.querySelector('.plugin-manager-badge--version').textContent).toBe('v<b>9.9.9</b>');
    expect(card.querySelector('[data-command-id="do-evil"]').textContent).toContain(
      '<svg onload="window.__xss=3">Evil Command</svg>'
    );
    expect(card.querySelector('[data-command-id="do-evil"]').textContent).toContain(
      '<b>Ctrl+E</b>'
    );
    expect(card.querySelector('[data-panel-id="evil-panel"]').textContent).toContain(
      '<i>Evil Panel</i>'
    );
    expect(card.querySelector('.plugin-manager-settings').textContent).toContain(
      '<u>Evil Setting</u>'
    );
    expect(settingInput(card, 'evil-key').value).toBe('<strong>value</strong>');
    expect(window.__xss).toBeUndefined();

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('does not throw when notify throws during an action error', async () => {
    const deps = settingsDeps({
      savePluginSetting: jest.fn(() => {
        throw new Error('Boom');
      }),
      notify: jest.fn(() => {
        throw new Error('notify broken');
      }),
    });
    const promise = showPluginManagerDialog(deps);

    const card = cardById('ai-assistant');
    setSetting(card, 'provider', 'anthropic');
    expect(() => saveButton(card).click()).not.toThrow();
    expect(statusEl().textContent).toBe('Boom');

    closePluginManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

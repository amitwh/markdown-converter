/** @jest-environment jsdom */

require('../src/utils/ModalManager');
const {
  showPreferencesDialog,
  closePreferencesDialog,
  isPreferencesDialogOpen,
} = require('../src/renderer/preferences-dialog');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function basePrefs(overrides = {}) {
  return {
    appTheme: 'system',
    editorTheme: 'atomonelight',
    themes: [
      { id: 'atomonelight', label: 'Atom One Light' },
      { id: 'onedark', label: 'One Dark' },
    ],
    monospaceFont: 'jetbrains-mono',
    monospaceLigatures: false,
    spellCheckEnabled: true,
    vimMode: false,
    syncPreviewScroll: true,
    writingGoal: 0,
    stripMetadataOnExport: true,
    ...overrides,
  };
}

function makeDeps(overrides = {}) {
  return {
    getPreferences: jest.fn().mockResolvedValue(basePrefs()),
    applyPreferences: jest.fn().mockResolvedValue(undefined),
    notify: jest.fn(),
    ...overrides,
  };
}

async function open(deps) {
  showPreferencesDialog(deps);
  await flush();
  await flush();
  return document.getElementById('preferences-dialog');
}

afterEach(() => {
  closePreferencesDialog();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('Preferences dialog', () => {
  test('opens, loads values and populates theme options', async () => {
    const deps = makeDeps({
      getPreferences: jest.fn().mockResolvedValue(
        basePrefs({ appTheme: 'dark', monospaceFont: 'fira-code', writingGoal: 500 })
      ),
    });
    const modal = await open(deps);
    expect(isPreferencesDialogOpen()).toBe(true);
    expect(deps.getPreferences).toHaveBeenCalledTimes(1);
    expect(modal.querySelector('#pref-app-theme').value).toBe('dark');
    expect(modal.querySelector('#pref-monospace-font').value).toBe('fira-code');
    expect(modal.querySelector('#pref-writing-goal').value).toBe('500');
    expect(modal.querySelectorAll('#pref-editor-theme option')).toHaveLength(2);
    expect(modal.querySelector('#pref-editor-theme').value).toBe('atomonelight');
  });

  test('save applies only changed preferences and notifies', async () => {
    const deps = makeDeps();
    const modal = await open(deps);
    modal.querySelector('#pref-ligatures').checked = true;
    modal.querySelector('#pref-vim').checked = true;
    modal.querySelector('#pref-writing-goal').value = '750';
    modal.querySelector('#pref-save').click();
    await flush();
    await flush();

    expect(deps.applyPreferences).toHaveBeenCalledWith({
      monospaceLigatures: true,
      vimMode: true,
      writingGoal: 750,
    });
    expect(deps.notify).toHaveBeenCalledWith('Preferences saved.', 'success');
    expect(isPreferencesDialogOpen()).toBe(false);
  });

  test('save with no changes does not call apply', async () => {
    const deps = makeDeps();
    const modal = await open(deps);
    modal.querySelector('#pref-save').click();
    await flush();
    expect(deps.applyPreferences).not.toHaveBeenCalled();
    expect(modal.querySelector('#preferences-status').textContent).toMatch(/No changes/);
  });

  test('rejects invalid writing goal without applying', async () => {
    const deps = makeDeps();
    const modal = await open(deps);
    modal.querySelector('#pref-writing-goal').value = '-5';
    modal.querySelector('#pref-save').click();
    await flush();
    expect(deps.applyPreferences).not.toHaveBeenCalled();
    expect(modal.querySelector('#preferences-status').textContent).toMatch(/Writing goal/);
  });

  test('apply failure shows sanitized error and keeps dialog open', async () => {
    const deps = makeDeps({
      applyPreferences: jest.fn().mockRejectedValue(new Error('disk full <b>boom</b>')),
    });
    const modal = await open(deps);
    modal.querySelector('#pref-spellcheck').checked = false;
    modal.querySelector('#pref-save').click();
    await flush();
    await flush();
    const status = modal.querySelector('#preferences-status');
    expect(status.textContent).toContain('disk full');
    expect(status.querySelector('b')).toBeNull();
    expect(isPreferencesDialogOpen()).toBe(true);
    expect(modal.querySelector('#pref-save').disabled).toBe(false);
  });

  test('reset restores defaults in the form and applies on save', async () => {
    const deps = makeDeps({
      getPreferences: jest.fn().mockResolvedValue(
        basePrefs({
          appTheme: 'dark',
          monospaceFont: 'fira-code',
          monospaceLigatures: true,
          vimMode: true,
          writingGoal: 900,
          stripMetadataOnExport: false,
        })
      ),
    });
    const modal = await open(deps);
    modal.querySelector('#pref-reset').click();
    expect(modal.querySelector('#pref-app-theme').value).toBe('system');
    expect(modal.querySelector('#pref-monospace-font').value).toBe('jetbrains-mono');
    expect(modal.querySelector('#pref-ligatures').checked).toBe(false);
    expect(modal.querySelector('#pref-strip-metadata').checked).toBe(true);
    expect(modal.querySelector('#pref-writing-goal').value).toBe('0');
    modal.querySelector('#pref-save').click();
    await flush();
    await flush();
    expect(deps.applyPreferences).toHaveBeenCalledWith(
      expect.objectContaining({
        appTheme: 'system',
        monospaceFont: 'jetbrains-mono',
        monospaceLigatures: false,
        vimMode: false,
        writingGoal: 0,
        stripMetadataOnExport: true,
      })
    );
  });

  test('shows tool buttons only when handlers are provided and invokes them', async () => {
    const shortcuts = jest.fn();
    const aiSettings = jest.fn();
    const deps = makeDeps({ openShortcuts: shortcuts, openAISettings: aiSettings });
    const modal = await open(deps);
    const shortcutsBtn = modal.querySelector('#pref-open-shortcuts');
    expect(shortcutsBtn.classList.contains('hidden')).toBe(false);
    shortcutsBtn.click();
    expect(shortcuts).toHaveBeenCalledTimes(1);
    expect(isPreferencesDialogOpen()).toBe(false);
  });

  test('hides tool buttons when handlers are absent', async () => {
    const modal = await open(makeDeps());
    expect(modal.querySelector('#pref-open-shortcuts').classList.contains('hidden')).toBe(true);
    expect(modal.querySelector('#pref-open-ai').classList.contains('hidden')).toBe(true);
  });

  test('load error is shown safely', async () => {
    const deps = makeDeps({
      getPreferences: jest.fn().mockRejectedValue(new Error('backend offline')),
    });
    const modal = await open(deps);
    expect(modal.querySelector('#preferences-status').textContent).toContain('backend offline');
    expect(modal.querySelector('#pref-save').disabled).toBe(true);
  });

  test('cancel closes without applying', async () => {
    const deps = makeDeps();
    const modal = await open(deps);
    modal.querySelector('#pref-spellcheck').checked = false;
    modal.querySelector('#pref-cancel').click();
    expect(deps.applyPreferences).not.toHaveBeenCalled();
    expect(isPreferencesDialogOpen()).toBe(false);
  });
});

describe('Preferences dialog — v5 privacy, RAG and tools hub', () => {
  test('loads and saves local-only, RAG settings and remote PlantUML controls', async () => {
    const deps = makeDeps({
      getPreferences: jest.fn().mockResolvedValue(
        basePrefs({
          localOnlyMode: true,
          ragEmbeddingBackend: 'local-gguf',
          ragExcludePatterns: 'private/**',
          allowRemotePlantUml: true,
          keyStorage: { strong: false, note: 'Weak fallback active.' },
        })
      ),
    });
    const modal = await open(deps);
    expect(modal.querySelector('#pref-local-only').checked).toBe(true);
    expect(modal.querySelector('#pref-rag-backend').value).toBe('local-gguf');
    expect(modal.querySelector('#pref-rag-exclude').value).toBe('private/**');
    expect(modal.querySelector('#pref-remote-plantuml').checked).toBe(true);
    expect(modal.querySelector('#pref-key-storage').textContent).toContain('Weak fallback');

    modal.querySelector('#pref-local-only').checked = false;
    modal.querySelector('#pref-rag-backend').value = 'local-hash';
    modal.querySelector('#pref-rag-exclude').value = 'drafts/**, secret.md';
    modal.querySelector('#pref-remote-plantuml').checked = false;
    modal.querySelector('#pref-save').click();
    await flush();
    await flush();
    expect(deps.applyPreferences).toHaveBeenCalledWith(
      expect.objectContaining({
        localOnlyMode: false,
        ragEmbeddingBackend: 'local-hash',
        ragExcludePatterns: 'drafts/**, secret.md',
        allowRemotePlantUml: false,
      })
    );
  });

  test('tools hub buttons invoke provided launchers and hide missing ones', async () => {
    const openLocalModels = jest.fn();
    const openPromptLibrary = jest.fn();
    const openTemplateManager = jest.fn();
    const openPluginManager = jest.fn();
    const openDiagnostics = jest.fn();
    const deps = makeDeps({
      getPreferences: jest.fn().mockResolvedValue(basePrefs()),
      openLocalModels,
      openPromptLibrary,
      openTemplateManager,
      openPluginManager,
      openDiagnostics,
    });
    const modal = await open(deps);
    expect(modal.querySelector('#pref-open-local-models').classList.contains('hidden')).toBe(false);
    expect(modal.querySelector('#pref-open-ai').classList.contains('hidden')).toBe(true);
    modal.querySelector('#pref-open-local-models').click();
    await flush();
    expect(openLocalModels).toHaveBeenCalledTimes(1);

    const modal2 = await open(
      makeDeps({ getPreferences: jest.fn().mockResolvedValue(basePrefs()) })
    );
    expect(modal2.querySelector('#pref-open-local-models').classList.contains('hidden')).toBe(true);
    expect(modal2.querySelector('#pref-open-diagnostics').classList.contains('hidden')).toBe(true);
  });
});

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
      getPreferences: jest
        .fn()
        .mockResolvedValue(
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

  test('shows backup status and portable data directory details', async () => {
    const getBackupStatus = jest.fn().mockResolvedValue({
      success: true,
      dataDir: '/home/user/.config/PageWeaver',
      portable: true,
      source: 'cli',
      warning: '',
      encryptedKeysPresent: true,
      available: true,
      counts: { settings: 1, snippets: 2, templates: 1, notes: 4, logos: 1 },
    });
    const deps = makeDeps({
      getPreferences: jest.fn().mockResolvedValue(basePrefs()),
      getBackupStatus,
    });
    const modal = await open(deps);
    await flush();
    expect(getBackupStatus).toHaveBeenCalledTimes(1);
    const text = modal.querySelector('#pref-backup-status').textContent;
    expect(text).toContain('/home/user/.config/PageWeaver');
    expect(text).toContain('portable data directory (cli)');
    expect(text).toContain('4 note file(s)');
    expect(text).toContain('Encrypted API-key envelopes');
  });

  test('exports and restores backups from the Preferences modal', async () => {
    const exportBackup = jest.fn().mockResolvedValue({
      success: true,
      path: '/docs/PageWeaver-backup.zip',
      fileCount: 7,
      warnings: [],
    });
    const restoreBackup = jest.fn().mockResolvedValue({
      success: true,
      restoredFiles: 7,
      rollbackBackupPath: '/data/backups/pre-restore.zip',
      requiresRestart: true,
    });
    const getBackupStatus = jest.fn().mockResolvedValue({
      success: true,
      dataDir: '/data',
      portable: false,
      source: 'default',
      counts: { settings: 1 },
      available: true,
    });
    const deps = makeDeps({
      getPreferences: jest.fn().mockResolvedValue(basePrefs()),
      getBackupStatus,
      exportBackup,
      restoreBackup,
    });
    const modal = await open(deps);
    expect(modal.querySelector('#pref-backup-export').classList.contains('hidden')).toBe(false);
    expect(modal.querySelector('#pref-backup-restore').classList.contains('hidden')).toBe(false);

    modal.querySelector('#pref-backup-export').click();
    await flush();
    expect(exportBackup).toHaveBeenCalledWith({ includeKeys: true });
    expect(modal.querySelector('#preferences-status').textContent).toContain(
      'Backup exported to /docs/PageWeaver-backup.zip (7 file(s)).'
    );

    modal.querySelector('#pref-backup-restore').click();
    await flush();
    await flush();
    expect(restoreBackup).toHaveBeenCalledWith({ mode: 'replace' });
    expect(modal.querySelector('#preferences-status').textContent).toContain(
      'Restart PageWeaver to apply the restored settings.'
    );
    expect(modal.querySelector('#preferences-status').textContent).toContain('pre-restore.zip');
    expect(deps.notify).toHaveBeenCalledWith(
      'Backup restored. Restart PageWeaver to apply the restored settings.',
      'success'
    );
    expect(getBackupStatus).toHaveBeenCalledTimes(2);
  });

  test('reports backup export and restore failures and cancellations', async () => {
    const deps = makeDeps({
      getPreferences: jest.fn().mockResolvedValue(basePrefs()),
      getBackupStatus: jest.fn().mockResolvedValue({ success: true, dataDir: '/d', counts: {} }),
      exportBackup: jest.fn().mockResolvedValueOnce({ canceled: true }).mockResolvedValueOnce({
        success: false,
        error: 'Invalid backup output path',
      }),
      restoreBackup: jest
        .fn()
        .mockResolvedValue({ success: false, error: 'Backup archive is missing manifest.json.' }),
    });
    const modal = await open(deps);
    modal.querySelector('#pref-backup-export').click();
    await flush();
    expect(modal.querySelector('#preferences-status').textContent).toBe('Backup export cancelled.');
    modal.querySelector('#pref-backup-export').click();
    await flush();
    expect(modal.querySelector('#preferences-status').textContent).toBe(
      'Invalid backup output path'
    );

    modal.querySelector('#pref-backup-restore').click();
    await flush();
    expect(modal.querySelector('#preferences-status').textContent).toBe(
      'Backup archive is missing manifest.json.'
    );
  });

  test('uses sidebar navigation to switch preference panes', async () => {
    const deps = makeDeps({ getPreferences: jest.fn().mockResolvedValue(basePrefs()) });
    const modal = await open(deps);
    const appearancePane = modal.querySelector('#pref-pane-appearance');
    const editorPane = modal.querySelector('#pref-pane-editor');
    const privacyPane = modal.querySelector('#pref-pane-privacy');
    const appearanceNav = modal.querySelector('.preferences-nav-item[data-pref-pane="appearance"]');
    const editorNav = modal.querySelector('.preferences-nav-item[data-pref-pane="editor"]');

    expect(appearanceNav.classList.contains('is-active')).toBe(true);
    expect(appearanceNav.getAttribute('aria-current')).toBe('page');
    expect(appearancePane.classList.contains('hidden')).toBe(false);
    expect(editorPane.classList.contains('hidden')).toBe(true);

    editorNav.click();
    expect(editorNav.classList.contains('is-active')).toBe(true);
    expect(editorNav.getAttribute('aria-current')).toBe('page');
    expect(appearanceNav.classList.contains('is-active')).toBe(false);
    expect(appearanceNav.hasAttribute('aria-current')).toBe(false);
    expect(editorPane.classList.contains('hidden')).toBe(false);
    expect(appearancePane.classList.contains('hidden')).toBe(true);

    modal.querySelector('.preferences-nav-item[data-pref-pane="privacy"]').click();
    expect(privacyPane.classList.contains('hidden')).toBe(false);
    expect(editorPane.classList.contains('hidden')).toBe(true);

    // Reopening resets to the first pane.
    closePreferencesDialog();
    const reopened = await open(deps);
    expect(reopened.querySelector('#pref-pane-appearance').classList.contains('hidden')).toBe(
      false
    );
    expect(reopened.querySelector('#pref-pane-privacy').classList.contains('hidden')).toBe(true);
  });

  test('sidebar navigation supports arrow-key focus movement and lists tool actions', async () => {
    const openDiagnostics = jest.fn();
    const deps = makeDeps({
      getPreferences: jest.fn().mockResolvedValue(basePrefs()),
      openDiagnostics,
    });
    const modal = await open(deps);
    const nav = modal.querySelector('.preferences-nav');
    const items = Array.from(nav.querySelectorAll('.preferences-nav-item[data-pref-pane]'));
    expect(items.map((item) => item.dataset.prefPane)).toEqual([
      'appearance',
      'editor',
      'privacy',
      'rag',
      'backup',
    ]);
    const toolsGroup = Array.from(nav.querySelectorAll('.preferences-nav-action')).map(
      (item) => item.id
    );
    expect(toolsGroup).toEqual([
      'pref-open-ai',
      'pref-open-local-models',
      'pref-open-prompt-library',
      'pref-open-template-manager',
      'pref-open-plugin-manager',
      'pref-open-diagnostics',
      'pref-open-shortcuts',
    ]);
    items[0].focus();
    nav.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(items[1]);
    nav.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(document.activeElement).toBe(items[0]);

    modal.querySelector('#pref-open-diagnostics').click();
    await flush();
    expect(openDiagnostics).toHaveBeenCalledTimes(1);
    expect(isPreferencesDialogOpen()).toBe(false);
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

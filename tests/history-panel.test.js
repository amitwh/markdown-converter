/**
 * @jest-environment jsdom
 */

const { renderHistoryPanel } = require('../src/sidebar/history-panel');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function createDeps(historyOverrides = {}) {
  return {
    getCurrentFilePath: () => '/notes/doc.md',
    getCurrentContent: () => 'new line',
    replaceContent: jest.fn(),
    history: {
      list: jest.fn().mockResolvedValue([
        {
          id: 'v1',
          createdAt: Date.now() - 1000,
          label: 'version',
          wordCount: 2,
        },
      ]),
      read: jest.fn().mockResolvedValue('old line'),
      save: jest.fn().mockResolvedValue(true),
      delete: jest.fn().mockResolvedValue(true),
      ...historyOverrides,
    },
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('history panel diff modal', () => {
  async function openDiffModal() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, createDeps());
    container.querySelector('[data-action="diff"]').click();
    await flush();
    return container;
  }

  test('opens the diff dialog and closes it with Escape, removing the listener', async () => {
    await openDiffModal();
    expect(document.querySelector('.history-diff-dialog')).not.toBeNull();
    const removeSpy = jest.spyOn(document, 'removeEventListener');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(document.querySelector('.history-diff-dialog')).toBeNull();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    removeSpy.mockRestore();
  });

  test('close button and backdrop also remove the keydown listener', async () => {
    await openDiffModal();
    let removeSpy = jest.spyOn(document, 'removeEventListener');

    document.querySelector('.history-diff-dialog button').click();
    expect(document.querySelector('.history-diff-dialog')).toBeNull();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    removeSpy.mockRestore();

    await openDiffModal();
    const overlay = document.querySelector('.ai-settings-overlay');
    removeSpy = jest.spyOn(document, 'removeEventListener');
    overlay.click();
    expect(document.querySelector('.history-diff-dialog')).toBeNull();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    removeSpy.mockRestore();
  });
});

describe('history panel snapshot management', () => {
  // resetModules is on: require the dialog freshly inside the test so the
  // spy and the panel's lazy require share one module instance.
  function mockConfirm(result) {
    const promptDialog = require('../src/renderer/prompt-dialog');
    return jest.spyOn(promptDialog, 'showConfirmDialog').mockResolvedValue(result);
  }

  afterEach(() => {
    document.body.innerHTML = '';
    jest.restoreAllMocks();
  });

  function makeVersions(count) {
    return Array.from({ length: count }, (_, i) => ({
      id: `v${i + 1}`,
      createdAt: Date.now() - (i + 1) * 60000,
      label: `version ${i + 1}`,
      wordCount: 2,
    }));
  }

  test('shows the snapshot count and human size when usage is available', async () => {
    const deps = createDeps({
      list: jest.fn().mockResolvedValue(makeVersions(2)),
      usage: jest.fn().mockResolvedValue({ count: 2, totalBytes: 1536, versions: [] }),
    });
    const container = document.createElement('div');
    document.body.appendChild(container);

    await renderHistoryPanel(container, deps);

    expect(deps.history.usage).toHaveBeenCalledWith('/notes/doc.md');
    expect(container.querySelector('.history-summary').textContent).toBe('2 snapshots · 1.5 KB');
  });

  test('shows the snapshot count without size when usage is unavailable', async () => {
    const deps = createDeps({ list: jest.fn().mockResolvedValue(makeVersions(1)) });
    const container = document.createElement('div');
    document.body.appendChild(container);

    await renderHistoryPanel(container, deps);

    expect(container.querySelector('.history-summary').textContent).toBe('1 snapshots');
  });

  test('Prune old confirms, calls prune with keep 20, re-renders and notifies', async () => {
    const confirmSpy = mockConfirm(true);
    const deps = createDeps({
      list: jest.fn().mockResolvedValue(makeVersions(2)),
      prune: jest.fn().mockResolvedValue({ removed: 1, kept: 1, versions: [] }),
    });
    deps.notify = jest.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    container.querySelector('[data-action="prune"]').click();
    await flush();

    expect(confirmSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Prune old snapshots?',
        message: expect.stringContaining('newest 20'),
        danger: true,
      })
    );
    expect(deps.history.prune).toHaveBeenCalledWith('/notes/doc.md', 20);
    expect(deps.history.list).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.history-status').textContent).toBe('Pruned 1 old snapshot.');
    expect(deps.notify).toHaveBeenCalledWith('Pruned 1 old snapshot.', 'success');
  });

  test('Prune old respects an explicit history.maxKeep', async () => {
    mockConfirm(true);
    const deps = createDeps({
      maxKeep: 5,
      prune: jest.fn().mockResolvedValue({ removed: 0, kept: 1, versions: [] }),
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    container.querySelector('[data-action="prune"]').click();
    await flush();

    expect(deps.history.prune).toHaveBeenCalledWith('/notes/doc.md', 5);
  });

  test('cancelling the prune confirmation leaves snapshots untouched', async () => {
    mockConfirm(false);
    const deps = createDeps({
      list: jest.fn().mockResolvedValue(makeVersions(2)),
      prune: jest.fn(),
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    container.querySelector('[data-action="prune"]').click();
    await flush();

    expect(deps.history.prune).not.toHaveBeenCalled();
    expect(deps.history.delete).not.toHaveBeenCalled();
  });

  test('falls back to deleting oldest versions sequentially when prune is absent', async () => {
    mockConfirm(true);
    const versions = makeVersions(22);
    const deps = createDeps({
      list: jest.fn().mockResolvedValue(versions),
      delete: jest.fn().mockResolvedValue(true),
    });
    const order = [];
    deps.history.delete.mockImplementation(async (_doc, id) => {
      order.push(id);
      return true;
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    container.querySelector('[data-action="prune"]').click();
    await flush();

    expect(order).toEqual(['v21', 'v22']);
    expect(container.querySelector('.history-status').textContent).toBe('Pruned 2 old snapshots.');
  });

  test('Prune old shows an error status when pruning fails', async () => {
    mockConfirm(true);
    const deps = createDeps({
      prune: jest.fn().mockRejectedValue(new Error('disk read-only')),
    });
    deps.notify = jest.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    container.querySelector('[data-action="prune"]').click();
    await flush();

    expect(container.querySelector('.history-status').textContent).toBe(
      'Prune failed: disk read-only'
    );
    expect(deps.notify).toHaveBeenCalledWith('Prune failed: disk read-only', 'error');
  });

  test('Export reads the version and passes a sanitized filename and content to the exporter', async () => {
    const createdAt = new Date(2026, 11, 31, 9, 5, 7).getTime();
    const version = { id: 'v1', createdAt, label: 'manual', wordCount: 2 };
    const deps = createDeps({
      list: jest.fn().mockResolvedValue([version]),
      read: jest.fn().mockResolvedValue('snapshot body'),
    });
    deps.getCurrentFilePath = () => '/notes/My Doc.md';
    deps.exportSnapshotFile = jest.fn().mockResolvedValue(undefined);
    deps.notify = jest.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    container.querySelector('[data-action="export"]').click();
    await flush();

    expect(deps.history.read).toHaveBeenCalledWith('/notes/My Doc.md', 'v1');
    expect(deps.exportSnapshotFile).toHaveBeenCalledWith(
      'My-Doc--20261231-090507--v1.md',
      'snapshot body'
    );
    expect(container.querySelector('.history-status').textContent).toBe(
      'Exported My-Doc--20261231-090507--v1.md.'
    );
    expect(deps.notify).toHaveBeenCalledWith('Exported My-Doc--20261231-090507--v1.md.', 'success');
  });

  test('Export prefers history.export when the host provides it', async () => {
    const deps = createDeps({
      export: jest.fn().mockResolvedValue({
        id: 'v1',
        filename: 'doc--manual--v1.md',
        content: 'from export',
      }),
    });
    deps.exportSnapshotFile = jest.fn().mockResolvedValue(undefined);
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    container.querySelector('[data-action="export"]').click();
    await flush();

    expect(deps.history.export).toHaveBeenCalledWith('/notes/doc.md', 'v1');
    expect(deps.history.read).not.toHaveBeenCalled();
    expect(deps.exportSnapshotFile).toHaveBeenCalledWith('doc--manual--v1.md', 'from export');
  });

  test('Export falls back to copySnapshot when no file exporter is provided', async () => {
    const deps = createDeps({ read: jest.fn().mockResolvedValue('clipboard body') });
    deps.copySnapshot = jest.fn().mockResolvedValue(undefined);
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    container.querySelector('[data-action="export"]').click();
    await flush();

    expect(deps.copySnapshot).toHaveBeenCalledWith('clipboard body');
    expect(container.querySelector('.history-status').textContent).toBe(
      'Snapshot copied to clipboard.'
    );
  });

  test('Export builds the default timestamped filename when history.export is absent', async () => {
    const deps = createDeps({ read: jest.fn().mockResolvedValue('body') });
    deps.exportSnapshotFile = jest.fn().mockResolvedValue(undefined);
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    container.querySelector('[data-action="export"]').click();
    await flush();

    const [filename, content] = deps.exportSnapshotFile.mock.calls[0];
    expect(filename).toMatch(/^doc--\d{8}-\d{6}--v1\.md$/);
    expect(content).toBe('body');
  });

  test('Export warns when no exporter or clipboard fallback is available', async () => {
    const deps = createDeps({
      list: jest.fn().mockResolvedValue([{ id: 'v1', createdAt: Date.now(), label: 'v' }]),
      read: jest.fn().mockResolvedValue('body'),
    });
    deps.notify = jest.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    container.querySelector('[data-action="export"]').click();
    await flush();

    expect(container.querySelector('.history-status').textContent).toBe('Export unavailable.');
    expect(deps.notify).toHaveBeenCalledWith('Export unavailable.', 'warning');
  });

  test('Export shows an error status when the exporter fails', async () => {
    const deps = createDeps({ read: jest.fn().mockResolvedValue('body') });
    deps.exportSnapshotFile = jest.fn().mockRejectedValue(new Error('permission denied'));
    deps.notify = jest.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    container.querySelector('[data-action="export"]').click();
    await flush();

    expect(container.querySelector('.history-status').textContent).toBe(
      'Export failed: permission denied'
    );
    expect(deps.notify).toHaveBeenCalledWith('Export failed: permission denied', 'error');
  });

  test('Export shows an error status when reading the snapshot fails', async () => {
    const deps = createDeps({ read: jest.fn().mockRejectedValue(new Error('blob missing')) });
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    container.querySelector('[data-action="export"]').click();
    await flush();

    expect(container.querySelector('.history-status').textContent).toBe(
      'Export failed: blob missing'
    );
  });

  test('status line is accessible and survives as a role=status region', async () => {
    const deps = createDeps();
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, deps);

    const status = container.querySelector('[role="status"]');
    expect(status).not.toBeNull();
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(container.querySelector('[data-action="restore"]')).not.toBeNull();
    expect(container.querySelector('[data-action="diff"]')).not.toBeNull();
    expect(container.querySelector('[data-action="delete"]')).not.toBeNull();
  });
});

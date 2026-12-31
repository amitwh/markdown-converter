/**
 * @jest-environment jsdom
 *
 * Trash sidebar panel: empty state, entry rendering, restore/purge/empty
 * flows (inline two-step confirmations), error handling, refresh hook and
 * markup-safe rendering.
 */
const { renderTrashPanel } = require('../src/sidebar/trash-panel');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function createContainer() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  return container;
}

function makeEntry(overrides = {}) {
  return {
    id: 'e1',
    name: 'note.md',
    originalPath: '/notes/note.md',
    storedName: 'e1__note.md',
    deletedAt: 1700000000000,
    isDirectory: false,
    size: 2048,
    ...overrides,
  };
}

function makeDeps(overrides = {}) {
  return {
    listTrash: jest.fn().mockResolvedValue([]),
    restoreTrash: jest.fn().mockResolvedValue({}),
    purgeTrash: jest.fn().mockResolvedValue(true),
    emptyTrash: jest.fn().mockResolvedValue(0),
    onRestored: jest.fn(),
    notify: jest.fn(),
    ...overrides,
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('renderTrashPanel — structure and empty state', () => {
  test('renders heading, summary, actions and the empty state', async () => {
    const container = createContainer();
    const deps = makeDeps();

    await renderTrashPanel(container, deps);

    expect(container.querySelector('.trash-panel')).not.toBeNull();
    expect(container.querySelector('.ws-heading').textContent).toBe('Trash');
    expect(container.querySelector('.trash-summary').textContent).toBe('0 items · 0 B');
    expect(container.querySelector('.trash-empty').textContent).toBe('Trash is empty.');
    expect(container.querySelector('[data-action="refresh"]')).not.toBeNull();
    const emptyBtn = container.querySelector('[data-action="empty"]');
    expect(emptyBtn).not.toBeNull();
    expect(emptyBtn.disabled).toBe(true);
    expect(deps.listTrash).toHaveBeenCalledTimes(1);
  });

  test('renders nothing for an invalid container', async () => {
    await expect(renderTrashPanel(null, makeDeps())).resolves.toBeUndefined();
  });

  test('shows a status error when listing fails and does not throw', async () => {
    const container = createContainer();
    const deps = makeDeps({
      listTrash: jest.fn().mockRejectedValue(new Error('disk offline')),
    });

    await renderTrashPanel(container, deps);

    const status = container.querySelector('.trash-status');
    expect(status.textContent).toBe('Could not load trash: disk offline');
    expect(status.classList.contains('trash-status-error')).toBe(true);
    expect(container.querySelector('.trash-empty')).toBeNull();
  });

  test('shows an error when listTrash is not provided', async () => {
    const container = createContainer();
    await renderTrashPanel(container, {});
    expect(container.querySelector('.trash-status').textContent).toMatch(/unavailable/i);
  });
});

describe('renderTrashPanel — entries rendering', () => {
  test('renders entry name, deleted time, original path, size and kind', async () => {
    const entry = makeEntry();
    const container = createContainer();
    await renderTrashPanel(
      container,
      makeDeps({ listTrash: jest.fn().mockResolvedValue([entry]) })
    );

    expect(container.querySelector('.trash-summary').textContent).toBe('1 item · 2.0 KB');
    const item = container.querySelector('.trash-item');
    expect(item.dataset.id).toBe('e1');
    expect(item.querySelector('.trash-item-name').textContent).toBe('note.md');
    expect(item.querySelector('.trash-item-kind').textContent).toBe('File');
    expect(item.querySelector('.trash-item-path').textContent).toBe('/notes/note.md');
    expect(item.querySelector('.trash-item-size').textContent).toBe('2.0 KB');
    expect(item.querySelector('.trash-item-deleted').textContent).toBe(
      new Date(entry.deletedAt).toLocaleString()
    );
    expect(item.querySelector('[data-action="restore"]')).not.toBeNull();
    expect(item.querySelector('[data-action="purge"]')).not.toBeNull();
    expect(container.querySelector('.trash-empty')).toBeNull();
  });

  test('marks directories and sums sizes across entries with plural count', async () => {
    const entries = [
      makeEntry({ id: 'a', name: 'folder', isDirectory: true, size: 1048576 }),
      makeEntry({ id: 'b', name: 'small.txt', size: 512 }),
    ];
    const container = createContainer();
    await renderTrashPanel(
      container,
      makeDeps({ listTrash: jest.fn().mockResolvedValue(entries) })
    );

    expect(container.querySelector('.trash-summary').textContent).toBe('2 items · 1.0 MB');
    const items = container.querySelectorAll('.trash-item');
    expect(items).toHaveLength(2);
    expect(items[0].classList.contains('trash-item-dir')).toBe(true);
    expect(items[0].querySelector('.trash-item-kind').textContent).toBe('Folder');
    expect(items[0].querySelector('.trash-item-size').textContent).toBe('1.0 MB');
    expect(items[1].classList.contains('trash-item-dir')).toBe(false);
    expect(items[1].querySelector('.trash-item-size').textContent).toBe('512 B');
    expect(container.querySelector('[data-action="empty"]').disabled).toBe(false);
  });

  test('escapes markup in entry names and paths (textContent only)', async () => {
    const entry = makeEntry({
      name: '<img src=x onerror="window.__xss=1">',
      originalPath: '/tmp/<script>alert(1)</script>/a.md',
    });
    const container = createContainer();
    await renderTrashPanel(
      container,
      makeDeps({ listTrash: jest.fn().mockResolvedValue([entry]) })
    );

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('.trash-item-name').textContent).toBe(entry.name);
    expect(container.querySelector('.trash-item-path').textContent).toBe(entry.originalPath);
  });
});

describe('renderTrashPanel — actions', () => {
  test('Restore calls restoreTrash, onRestored, notify and re-renders', async () => {
    const entry = makeEntry();
    const restored = { ...entry, restoredTo: entry.originalPath };
    const listTrash = jest.fn().mockResolvedValueOnce([entry]).mockResolvedValueOnce([]);
    const deps = makeDeps({
      listTrash,
      restoreTrash: jest.fn().mockResolvedValue(restored),
    });
    const container = createContainer();
    await renderTrashPanel(container, deps);

    container.querySelector('[data-action="restore"]').click();
    await flush();

    expect(deps.restoreTrash).toHaveBeenCalledWith('e1');
    expect(deps.onRestored).toHaveBeenCalledWith(restored);
    expect(deps.notify).toHaveBeenCalledWith('Restored note.md', 'success');
    expect(listTrash).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.trash-empty').textContent).toBe('Trash is empty.');
  });

  test('falls back to the entry when restoreTrash resolves undefined', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      listTrash: jest.fn().mockResolvedValue([entry]),
      restoreTrash: jest.fn().mockResolvedValue(undefined),
    });
    const container = createContainer();
    await renderTrashPanel(container, deps);

    container.querySelector('[data-action="restore"]').click();
    await flush();

    expect(deps.onRestored).toHaveBeenCalledWith(entry);
  });

  test('shows a status error when restoring fails', async () => {
    const deps = makeDeps({
      listTrash: jest.fn().mockResolvedValue([makeEntry()]),
      restoreTrash: jest.fn().mockRejectedValue(new Error('destination exists')),
    });
    const container = createContainer();
    await renderTrashPanel(container, deps);

    container.querySelector('[data-action="restore"]').click();
    await flush();

    expect(container.querySelector('.trash-status').textContent).toBe('destination exists');
    expect(container.querySelector('.trash-status').classList.contains('trash-status-error')).toBe(
      true
    );
    expect(deps.notify).not.toHaveBeenCalled();
    expect(container.querySelector('.trash-item')).not.toBeNull();
  });

  test('Delete permanently requires a second confirming click', async () => {
    const entry = makeEntry();
    const listTrash = jest.fn().mockResolvedValueOnce([entry]).mockResolvedValueOnce([]);
    const deps = makeDeps({ listTrash });
    const container = createContainer();
    await renderTrashPanel(container, deps);

    const purgeBtn = container.querySelector('[data-action="purge"]');
    purgeBtn.click();
    await flush();
    expect(deps.purgeTrash).not.toHaveBeenCalled();
    expect(purgeBtn.dataset.confirming).toBe('true');
    expect(purgeBtn.textContent).toBe('Confirm delete');

    purgeBtn.click();
    await flush();
    expect(deps.purgeTrash).toHaveBeenCalledWith('e1');
    expect(deps.notify).toHaveBeenCalledWith('Deleted note.md permanently', 'success');
    expect(listTrash).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.trash-empty')).not.toBeNull();
  });

  test('resets the purge button and shows an error when purging fails', async () => {
    const deps = makeDeps({
      listTrash: jest.fn().mockResolvedValue([makeEntry()]),
      purgeTrash: jest.fn().mockRejectedValue(new Error('locked')),
    });
    const container = createContainer();
    await renderTrashPanel(container, deps);

    const purgeBtn = container.querySelector('[data-action="purge"]');
    purgeBtn.click();
    purgeBtn.click();
    await flush();

    expect(container.querySelector('.trash-status').textContent).toBe('locked');
    expect(purgeBtn.textContent).toBe('Delete permanently');
    expect(purgeBtn.dataset.confirming).toBe('false');
  });

  test('Empty Trash requires a confirm click, then calls emptyTrash and refreshes', async () => {
    const entry = makeEntry();
    const listTrash = jest.fn().mockResolvedValueOnce([entry]).mockResolvedValueOnce([]);
    const deps = makeDeps({
      listTrash,
      emptyTrash: jest.fn().mockResolvedValue(1),
    });
    const container = createContainer();
    await renderTrashPanel(container, deps);

    const emptyBtn = container.querySelector('[data-action="empty"]');
    emptyBtn.click();
    await flush();
    expect(deps.emptyTrash).not.toHaveBeenCalled();
    expect(emptyBtn.textContent).toBe('Confirm empty trash');
    expect(emptyBtn.dataset.confirming).toBe('true');

    emptyBtn.click();
    await flush();
    expect(deps.emptyTrash).toHaveBeenCalledTimes(1);
    expect(deps.notify).toHaveBeenCalledWith('Trash emptied', 'success');
    expect(listTrash).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.trash-empty').textContent).toBe('Trash is empty.');
  });

  test('shows an error and resets when emptyTrash fails', async () => {
    const deps = makeDeps({
      listTrash: jest.fn().mockResolvedValue([makeEntry()]),
      emptyTrash: jest.fn().mockRejectedValue(new Error('permission denied')),
    });
    const container = createContainer();
    await renderTrashPanel(container, deps);

    const emptyBtn = container.querySelector('[data-action="empty"]');
    emptyBtn.click();
    emptyBtn.click();
    await flush();

    expect(container.querySelector('.trash-status').textContent).toBe('permission denied');
    expect(emptyBtn.textContent).toBe('Empty Trash');
    expect(emptyBtn.dataset.confirming).toBe('false');
  });

  test('Refresh button re-invokes listTrash', async () => {
    const listTrash = jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([makeEntry()]);
    const deps = makeDeps({ listTrash });
    const container = createContainer();
    await renderTrashPanel(container, deps);

    container.querySelector('[data-action="refresh"]').click();
    await flush();

    expect(listTrash).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.trash-item-name').textContent).toBe('note.md');
  });

  test('exposes container._refreshTrashPanel which re-renders with current deps', async () => {
    const listTrash = jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([makeEntry()]);
    const container = createContainer();
    await renderTrashPanel(container, makeDeps({ listTrash }));

    expect(typeof container._refreshTrashPanel).toBe('function');
    await container._refreshTrashPanel();

    expect(listTrash).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll('.trash-item')).toHaveLength(1);
  });

  test('does not reject when notify throws during a successful action', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      listTrash: jest.fn().mockResolvedValue([entry]),
      restoreTrash: jest.fn().mockResolvedValue(entry),
      notify: jest.fn(() => {
        throw new Error('notify failed');
      }),
    });
    const container = createContainer();
    await renderTrashPanel(container, deps);

    container.querySelector('[data-action="restore"]').click();
    await flush();

    expect(deps.restoreTrash).toHaveBeenCalledWith('e1');
    expect(container.querySelector('.trash-status').textContent).toBe('');
  });
});

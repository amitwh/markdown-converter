/**
 * Trash sidebar panel — browse, restore and permanently delete items moved to
 * the recycle bin by the main-process TrashStore.
 *
 * Renders a summary (count + total size) and one row per entry with Restore,
 * Delete permanently, plus Refresh and Empty Trash actions. Destructive
 * actions use an inline two-step confirmation (first click arms the button,
 * second click performs it). All user-controlled text enters the DOM through
 * `textContent`, so markup in names or paths is displayed verbatim.
 *
 * @module TrashPanel
 */

/** Human-readable byte count ("0 B", "1.0 KB", "2.5 MB", …). */
function formatSize(bytes) {
  const value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let scaled = value / 1024;
  let index = 0;
  while (scaled >= 1024 && index < units.length - 1) {
    scaled /= 1024;
    index += 1;
  }
  return `${scaled.toFixed(1)} ${units[index]}`;
}

function errorMessage(error) {
  if (error && error.message) return String(error.message);
  return String(error);
}

function formatDeletedAt(value) {
  if (value === null || value === undefined || value === '') return 'Unknown date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
}

/**
 * Render the trash panel into `container`.
 *
 * @param {HTMLElement} container Sidebar panel content element
 * @param {object} deps
 * @param {() => Promise<Array<object>>} deps.listTrash
 * @param {(id: string) => Promise<object>} deps.restoreTrash
 * @param {(id: string) => Promise<boolean>} deps.purgeTrash
 * @param {() => Promise<number>} deps.emptyTrash
 * @param {(entry: object) => void} [deps.onRestored]
 * @param {(message: string, type: string) => void} [deps.notify]
 * @returns {Promise<void>}
 */
async function renderTrashPanel(container, deps) {
  if (!container || typeof container.appendChild !== 'function') return;
  const safeDeps = deps && typeof deps === 'object' ? deps : {};

  container.replaceChildren();
  container._refreshTrashPanel = () => renderTrashPanel(container, safeDeps);

  const panel = document.createElement('div');
  panel.className = 'ws-panel trash-panel';

  const heading = document.createElement('h3');
  heading.className = 'ws-heading';
  heading.textContent = 'Trash';
  panel.appendChild(heading);

  const summary = document.createElement('p');
  summary.className = 'ws-muted trash-summary';
  panel.appendChild(summary);

  const actions = document.createElement('div');
  actions.className = 'trash-actions';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'ws-btn ws-btn-sm trash-refresh';
  refreshBtn.dataset.action = 'refresh';
  refreshBtn.textContent = 'Refresh';

  const emptyBtn = document.createElement('button');
  emptyBtn.type = 'button';
  emptyBtn.className = 'ws-btn ws-btn-sm trash-empty-btn';
  emptyBtn.dataset.action = 'empty';
  emptyBtn.textContent = 'Empty Trash';
  emptyBtn.disabled = true;

  actions.append(refreshBtn, emptyBtn);
  panel.appendChild(actions);

  const status = document.createElement('p');
  status.className = 'trash-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  panel.appendChild(status);

  const list = document.createElement('div');
  list.className = 'ws-issues-list trash-list';
  panel.appendChild(list);

  container.appendChild(panel);

  const setError = (message) => {
    status.className = 'trash-status trash-status-error';
    status.textContent = message;
  };
  const safeNotify = (message) => {
    if (typeof safeDeps.notify !== 'function') return;
    try {
      safeDeps.notify(message, 'success');
    } catch {
      /* notification failures must not break the panel */
    }
  };
  const refresh = async () => {
    try {
      await renderTrashPanel(container, safeDeps);
    } catch (error) {
      setError(errorMessage(error));
    }
  };

  refreshBtn.addEventListener('click', () => {
    refresh();
  });

  let entries = [];
  try {
    if (typeof safeDeps.listTrash !== 'function') {
      throw new Error('Trash is unavailable.');
    }
    const listed = await safeDeps.listTrash();
    entries = Array.isArray(listed) ? listed : [];
  } catch (error) {
    setError(`Could not load trash: ${errorMessage(error)}`);
    return;
  }

  const totalSize = entries.reduce(
    (sum, entry) => sum + (Number.isFinite(entry && entry.size) ? entry.size : 0),
    0
  );
  const count = entries.length;
  summary.textContent = `${count} item${count === 1 ? '' : 's'} · ${formatSize(totalSize)}`;
  emptyBtn.disabled = count === 0;

  let emptyConfirming = false;
  const resetEmptyButton = () => {
    emptyConfirming = false;
    emptyBtn.dataset.confirming = 'false';
    emptyBtn.classList.remove('trash-btn-confirm');
    emptyBtn.textContent = 'Empty Trash';
  };
  emptyBtn.addEventListener('click', async () => {
    if (count === 0) return;
    if (!emptyConfirming) {
      emptyConfirming = true;
      emptyBtn.dataset.confirming = 'true';
      emptyBtn.classList.add('trash-btn-confirm');
      emptyBtn.textContent = 'Confirm empty trash';
      return;
    }
    if (typeof safeDeps.emptyTrash !== 'function') {
      setError('Empty trash is unavailable.');
      resetEmptyButton();
      return;
    }
    try {
      await safeDeps.emptyTrash();
    } catch (error) {
      resetEmptyButton();
      setError(errorMessage(error));
      return;
    }
    safeNotify('Trash emptied');
    await refresh();
  });

  if (entries.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'ws-muted trash-empty';
    empty.textContent = 'Trash is empty.';
    list.appendChild(empty);
    return;
  }

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const item = document.createElement('div');
    item.className = 'ws-issue-item trash-item';
    item.dataset.id = String(entry.id ?? '');
    if (entry.isDirectory) item.classList.add('trash-item-dir');

    const header = document.createElement('div');
    header.className = 'trash-item-header';

    const nameEl = document.createElement('span');
    nameEl.className = 'trash-item-name';
    nameEl.textContent = String(entry.name ?? entry.id ?? '');
    header.appendChild(nameEl);

    const kindEl = document.createElement('span');
    kindEl.className = 'trash-item-kind';
    kindEl.textContent = entry.isDirectory ? 'Folder' : 'File';
    header.appendChild(kindEl);
    item.appendChild(header);

    const meta = document.createElement('div');
    meta.className = 'ws-muted trash-item-meta';
    const deletedEl = document.createElement('span');
    deletedEl.className = 'trash-item-deleted';
    deletedEl.textContent = formatDeletedAt(entry.deletedAt);
    const sizeEl = document.createElement('span');
    sizeEl.className = 'trash-item-size';
    sizeEl.textContent = formatSize(entry.size);
    meta.append(deletedEl, document.createTextNode(' · '), sizeEl);
    item.appendChild(meta);

    const pathEl = document.createElement('div');
    pathEl.className = 'ws-muted trash-item-path';
    pathEl.textContent = String(entry.originalPath ?? '');
    item.appendChild(pathEl);

    const itemActions = document.createElement('div');
    itemActions.className = 'ws-issue-actions trash-item-actions';

    const restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'ws-btn ws-btn-sm';
    restoreBtn.dataset.action = 'restore';
    restoreBtn.textContent = 'Restore';
    restoreBtn.title = `Restore ${nameEl.textContent}`;
    restoreBtn.addEventListener('click', async () => {
      if (typeof safeDeps.restoreTrash !== 'function') {
        setError('Restore is unavailable.');
        return;
      }
      let restored;
      try {
        restored = await safeDeps.restoreTrash(entry.id);
      } catch (error) {
        setError(errorMessage(error));
        return;
      }
      const payload = restored && typeof restored === 'object' ? restored : entry;
      if (typeof safeDeps.onRestored === 'function') {
        try {
          safeDeps.onRestored(payload);
        } catch {
          /* callback failures must not break the refresh */
        }
      }
      safeNotify(`Restored ${payload.name || entry.name || 'item'}`);
      await refresh();
    });

    const purgeBtn = document.createElement('button');
    purgeBtn.type = 'button';
    purgeBtn.className = 'ws-btn ws-btn-sm';
    purgeBtn.dataset.action = 'purge';
    purgeBtn.textContent = 'Delete permanently';
    purgeBtn.title = `Delete ${nameEl.textContent} permanently`;

    let purgeConfirming = false;
    const resetPurgeButton = () => {
      purgeConfirming = false;
      purgeBtn.dataset.confirming = 'false';
      purgeBtn.classList.remove('trash-btn-confirm');
      purgeBtn.textContent = 'Delete permanently';
    };
    purgeBtn.addEventListener('click', async () => {
      if (!purgeConfirming) {
        purgeConfirming = true;
        purgeBtn.dataset.confirming = 'true';
        purgeBtn.classList.add('trash-btn-confirm');
        purgeBtn.textContent = 'Confirm delete';
        return;
      }
      if (typeof safeDeps.purgeTrash !== 'function') {
        setError('Delete is unavailable.');
        resetPurgeButton();
        return;
      }
      try {
        await safeDeps.purgeTrash(entry.id);
      } catch (error) {
        resetPurgeButton();
        setError(errorMessage(error));
        return;
      }
      safeNotify(`Deleted ${entry.name || 'item'} permanently`);
      await refresh();
    });

    itemActions.append(restoreBtn, purgeBtn);
    item.appendChild(itemActions);
    list.appendChild(item);
  }
}

module.exports = { renderTrashPanel };

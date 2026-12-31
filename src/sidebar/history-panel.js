/**
 * History sidebar panel — local version history for the current document.
 *
 * Lists snapshots captured automatically before every save (plus manual ones),
 * and offers Restore (replace editor content), Diff (side-by-side line diff
 * against the current editor content, reusing utils/line-diff), Export, and
 * Delete. Also shows a snapshot count / storage summary and a Prune control.
 *
 * @module HistoryPanel
 */

const { computeLineDiff } = require('../utils/line-diff');

const DEFAULT_PRUNE_KEEP = 20;

/** Escape text before it enters innerHTML templates. */
function esc(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** "3 min ago"-style relative time for version labels. */
function timeAgo(ts) {
  const seconds = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** Normalize a filename component; never yields a path separator. */
function sanitizePart(value, fallback) {
  const cleaned = String(value ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return cleaned || fallback;
}

/** Basename of a document path with its extension stripped. */
function basenameWithoutExt(docPath) {
  const base = String(docPath ?? '')
    .split(/[\\/]/)
    .pop();
  return base.replace(/\.[^.]+$/, '');
}

/** Local-time `YYYYMMDD-HHmmss` stamp for export filenames. */
function formatStamp(ts) {
  let date = new Date(Number(ts));
  if (Number.isNaN(date.getTime())) date = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/** Human-readable byte size. */
function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(1)} ${units[index]}`;
}

/** Build a collision-safe, path-free export filename for one version. */
function buildExportFilename(docPath, version) {
  const base = sanitizePart(basenameWithoutExt(docPath), 'document');
  const stamp = formatStamp(version.createdAt);
  const id = sanitizePart(version.id, 'version');
  return `${base}--${stamp}--${id}.md`;
}

/** Update the panel's `role="status"` notice line. */
function setPanelStatus(container, message, isError = false) {
  const status = container.querySelector('.history-status');
  if (!status) return;
  status.textContent = message;
  status.classList.toggle('history-status-error', Boolean(isError));
}

/** Optional host notification hook; never let it break the panel. */
function notify(deps, message, kind) {
  if (typeof deps?.notify !== 'function') return;
  try {
    deps.notify(message, kind);
  } catch {
    /* host notification failures are not fatal */
  }
}

/**
 * Render the history panel.
 *
 * @param {HTMLElement} container Sidebar panel content element
 * @param {object} deps
 * @param {() => string|null} deps.getCurrentFilePath Active tab's file path
 * @param {() => string} deps.getCurrentContent Live editor content
 * @param {(content: string) => void} deps.replaceContent Swap the editor's document
 * @param {object} deps.history VersionHistory api:
 *   { list(docPath), read(docPath, id), save(docPath, content, label), delete(docPath, id),
 *     prune?(docPath, keep), usage?(docPath), export?(docPath, id), maxKeep? }
 * @param {(filename: string, content: string) => (void|Promise<void>)} [deps.exportSnapshotFile]
 * @param {(content: string) => (void|Promise<void>)} [deps.copySnapshot]
 * @param {(message: string, kind: string) => void} [deps.notify]
 */
async function renderHistoryPanel(container, deps) {
  container.replaceChildren();
  const { getCurrentFilePath, getCurrentContent, replaceContent, history } = deps;

  const panel = document.createElement('div');
  panel.className = 'ws-panel';

  const heading = document.createElement('h3');
  heading.className = 'ws-heading';
  heading.textContent = 'Version History';
  panel.appendChild(heading);

  const docPath = getCurrentFilePath();
  if (!docPath) {
    const note = document.createElement('p');
    note.className = 'ws-muted';
    note.textContent =
      'Open a saved document to see its local history. Versions are captured automatically before each save.';
    panel.appendChild(note);
    container.appendChild(panel);
    return;
  }

  let versions = [];
  try {
    versions = (await history.list(docPath)) || [];
  } catch {
    /* leave the list empty */
  }

  let usage = null;
  if (typeof history.usage === 'function') {
    try {
      usage = await history.usage(docPath);
    } catch {
      usage = null;
    }
  }

  // Header summary: snapshot count, plus storage size when the host reports it
  const summary = document.createElement('p');
  summary.className = 'ws-muted history-summary';
  summary.textContent =
    usage && typeof usage.totalBytes === 'number'
      ? `${versions.length} snapshots · ${formatBytes(usage.totalBytes)}`
      : `${versions.length} snapshots`;
  panel.appendChild(summary);

  // Manual snapshot control: pin the current state before a risky edit
  const snapshotBtn = document.createElement('button');
  snapshotBtn.className = 'ws-btn ws-btn-primary';
  snapshotBtn.textContent = 'Save version now';
  snapshotBtn.addEventListener('click', async () => {
    await history.save(docPath, getCurrentContent(), 'manual');
    renderHistoryPanel(container, deps);
  });
  panel.appendChild(snapshotBtn);

  // Prune control: drop snapshots beyond the keep threshold
  const pruneBtn = document.createElement('button');
  pruneBtn.className = 'ws-btn ws-btn-sm';
  pruneBtn.dataset.action = 'prune';
  pruneBtn.textContent = 'Prune old';
  pruneBtn.addEventListener('click', async () => {
    const keep =
      Number.isInteger(history.maxKeep) && history.maxKeep >= 0
        ? history.maxKeep
        : DEFAULT_PRUNE_KEEP;
    const { showConfirmDialog } = require('../renderer/prompt-dialog');
    let confirmed = false;
    try {
      confirmed = await showConfirmDialog({
        title: 'Prune old snapshots?',
        message: `Keep the newest ${keep} snapshots and permanently delete older ones for this document?`,
        confirmLabel: 'Prune',
        danger: true,
      });
    } catch {
      confirmed = false;
    }
    if (!confirmed) {
      return;
    }
    try {
      let removed = 0;
      if (typeof history.prune === 'function') {
        const result = await history.prune(docPath, keep);
        removed = typeof result === 'number' ? result : Number(result?.removed) || 0;
      } else {
        const targets = versions.slice(keep);
        for (const target of targets) {
          const ok = await history.delete(docPath, target.id);
          if (ok !== false) removed += 1;
        }
      }
      await renderHistoryPanel(container, deps);
      const message = `Pruned ${removed} old snapshot${removed === 1 ? '' : 's'}.`;
      setPanelStatus(container, message, false);
      notify(deps, message, 'success');
    } catch (error) {
      const message = `Prune failed: ${error?.message || error}`;
      setPanelStatus(container, message, true);
      notify(deps, message, 'error');
    }
  });
  panel.appendChild(pruneBtn);

  const status = document.createElement('div');
  status.className = 'ws-muted history-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  panel.appendChild(status);

  const list = document.createElement('div');
  list.className = 'ws-issues-list';
  if (versions.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'ws-muted';
    empty.textContent = 'No versions yet — one is captured each time you save.';
    list.appendChild(empty);
  }

  for (const version of versions) {
    const item = document.createElement('div');
    item.className = 'ws-issue-item';
    const date = new Date(version.createdAt).toLocaleString();
    item.innerHTML = `
      <div class="ws-issue-type">
        <span>${esc(version.label || 'version')} · ${esc(timeAgo(version.createdAt))}</span>
      </div>
      <div class="ws-muted">${esc(date)} · ${version.wordCount ?? '?'} words</div>
      <div class="ws-issue-actions">
        <button class="ws-btn ws-btn-sm" data-action="restore">Restore</button>
        <button class="ws-btn ws-btn-sm" data-action="diff">Diff</button>
        <button class="ws-btn ws-btn-sm" data-action="export">Export</button>
        <button class="ws-btn ws-btn-sm" data-action="delete">Delete</button>
      </div>`;

    item.querySelector('[data-action="restore"]').addEventListener('click', async () => {
      const { showConfirmDialog } = require('../renderer/prompt-dialog');
      const confirmed = await showConfirmDialog({
        title: 'Restore this version?',
        message:
          'Replace the editor content with this version? (Your current text is snapped first.)',
        confirmLabel: 'Restore',
      });
      if (!confirmed) {
        return;
      }
      // Guard rail: snapshot the live content before overwriting it
      await history.save(docPath, getCurrentContent(), 'before restore');
      const content = await history.read(docPath, version.id);
      replaceContent(content);
    });

    item.querySelector('[data-action="diff"]').addEventListener('click', async () => {
      const content = await history.read(docPath, version.id);
      showDiffModal(content, getCurrentContent(), version);
    });

    item.querySelector('[data-action="export"]').addEventListener('click', async () => {
      try {
        let filename;
        let content;
        if (typeof history.export === 'function') {
          const exported = await history.export(docPath, version.id);
          filename = exported?.filename || buildExportFilename(docPath, version);
          content = exported?.content;
        } else {
          content = await history.read(docPath, version.id);
          filename = buildExportFilename(docPath, version);
        }
        if (typeof deps.exportSnapshotFile === 'function') {
          const saved = await deps.exportSnapshotFile(filename, content);
          if (saved === false) return;
          const message = `Exported ${filename}.`;
          setPanelStatus(container, message, false);
          notify(deps, message, 'success');
        } else if (typeof deps.copySnapshot === 'function') {
          await deps.copySnapshot(content);
          const message = 'Snapshot copied to clipboard.';
          setPanelStatus(container, message, false);
          notify(deps, message, 'success');
        } else {
          const message = 'Export unavailable.';
          setPanelStatus(container, message, true);
          notify(deps, message, 'warning');
        }
      } catch (error) {
        const message = `Export failed: ${error?.message || error}`;
        setPanelStatus(container, message, true);
        notify(deps, message, 'error');
      }
    });

    item.querySelector('[data-action="delete"]').addEventListener('click', async () => {
      await history.delete(docPath, version.id);
      renderHistoryPanel(container, deps);
    });

    list.appendChild(item);
  }
  panel.appendChild(list);
  container.appendChild(panel);
}

/**
 * Overlay modal showing a unified line diff (version → current).
 * Read-only; closed with its button, Esc, or backdrop click.
 */
function showDiffModal(oldText, newText, version) {
  const overlay = document.createElement('div');
  overlay.className = 'ai-settings-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');

  const body = document.createElement('div');
  body.className = 'history-diff-body';
  // computeLineDiff takes raw texts and returns {type: 'added'|'removed'|'unchanged', text}
  const diffLines = computeLineDiff(String(oldText || ''), String(newText || ''));
  for (const line of diffLines) {
    const div = document.createElement('div');
    div.className = `history-diff-line history-diff-${line.type}`;
    div.textContent =
      (line.type === 'added' ? '+ ' : line.type === 'removed' ? '- ' : '  ') + (line.text ?? '');
    body.appendChild(div);
  }

  const dialog = document.createElement('div');
  dialog.className = 'ai-settings-dialog history-diff-dialog';
  dialog.innerHTML = `<h3>Version diff — ${esc(new Date(version.createdAt).toLocaleString())}</h3>
    <p class="ai-settings-note">Red: version · Green: current editor content</p>`;
  dialog.appendChild(body);
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = 'Close';
  closeBtn.className = 'btn btn-secondary';
  dialog.appendChild(closeBtn);

  overlay.appendChild(dialog);
  document.body.appendChild(overlay);
  const onKeydown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };
  const close = () => {
    document.removeEventListener('keydown', onKeydown);
    overlay.remove();
  };
  document.addEventListener('keydown', onKeydown);
  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
}

module.exports = { renderHistoryPanel };

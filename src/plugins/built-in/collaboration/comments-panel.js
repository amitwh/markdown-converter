/**
 * Collaboration plugin — Comments sidebar panel.
 *
 * Lists the inline comment threads anchored to the current document: add a
 * comment at the cursor line, reply inline, jump to an anchor, resolve/reopen
 * or delete entries, filter resolved threads, and append a comments appendix
 * to the document. Comment persistence flows through the injected IO
 * (IPC-backed file helpers in the app; fakes in tests).
 *
 * @module CommentsPanel
 */

const store = require('./comment-store');

/** Per-container UI state (resolved filter survives re-renders). */
const panelState = new WeakMap();

function stateFor(container) {
  if (!panelState.has(container)) panelState.set(container, { showResolved: true });
  return panelState.get(container);
}

/** Escape text before it enters any innerHTML template. */
function esc(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Render the replies of one comment as escaped HTML. */
function renderReplies(replies) {
  if (!Array.isArray(replies) || replies.length === 0) return '';
  return replies
    .map((reply) => {
      const meta = [reply.author, reply.createdAt ? new Date(reply.createdAt).toLocaleString() : '']
        .filter(Boolean)
        .map(esc)
        .join(' · ');
      return `<div class="ws-reply">
        ${meta ? `<div class="ws-muted" data-role="reply-meta">${meta}</div>` : ''}
        <div class="ws-reply-text">${esc(reply.text)}</div>
      </div>`;
    })
    .join('');
}

/**
 * Render the comments panel.
 *
 * @param {HTMLElement} container Sidebar panel content element
 * @param {object} deps
 * @param {object} deps.editor Plugin editor API (getCurrentFilePath,
 *     getCurrentLine, jumpToLine, getContent)
 * @param {object} deps.io { readFile, writeFile, fileExists, ensureDirectory }
 * @param {Function} deps.pathUtil injected path module
 * @param {string} [deps.author='me'] Display name for new comments/replies
 * @param {Function} [deps.appendComments] (comments) => boolean|Promise<boolean>
 *     Appends the comments appendix to the active document
 */
async function renderCommentsPanel(container, deps) {
  container.replaceChildren();
  const { editor, io, pathUtil } = deps;
  const docPath = editor.getCurrentFilePath();
  const state = stateFor(container);

  const panel = document.createElement('div');
  panel.className = 'ws-panel';

  // --- Header ---------------------------------------------------------------
  const header = document.createElement('div');
  header.className = 'ws-section';
  const heading = document.createElement('h3');
  heading.className = 'ws-heading';
  heading.textContent = docPath ? 'Inline Comments' : 'No document open';
  header.appendChild(heading);

  if (docPath) {
    const hint = document.createElement('p');
    hint.className = 'ws-muted';
    hint.textContent =
      'Comments are stored in .comments/ next to the file. F8 jumps to the next open comment.';
    header.appendChild(hint);
  }
  panel.appendChild(header);

  if (!docPath) {
    const note = document.createElement('p');
    note.className = 'ws-muted';
    note.textContent = 'Open a saved document to annotate it.';
    panel.appendChild(note);
    container.appendChild(panel);
    return;
  }

  // --- Summary & shared feedback elements -----------------------------------
  const summary = document.createElement('p');
  summary.className = 'ws-muted';
  summary.dataset.role = 'summary';
  panel.appendChild(summary);

  const controls = document.createElement('div');
  controls.className = 'ws-comment-toolbar';

  const filterBtn = document.createElement('button');
  filterBtn.className = 'ws-btn ws-btn-sm';
  filterBtn.dataset.action = 'toggle-resolved';
  filterBtn.textContent = state.showResolved ? 'Hide resolved' : 'Show resolved';
  filterBtn.addEventListener('click', async () => {
    state.showResolved = !state.showResolved;
    await renderCommentsPanel(container, deps);
  });
  controls.appendChild(filterBtn);

  const appendBtn = document.createElement('button');
  appendBtn.className = 'ws-btn ws-btn-sm';
  appendBtn.dataset.action = 'append-comments';
  appendBtn.textContent = 'Append comments section';
  appendBtn.title = 'Export with comments';
  controls.appendChild(appendBtn);
  panel.appendChild(controls);

  const statusEl = document.createElement('p');
  statusEl.className = 'ws-muted';
  statusEl.dataset.role = 'status';
  statusEl.hidden = true;
  panel.appendChild(statusEl);

  const errorEl = document.createElement('p');
  errorEl.className = 'ws-error';
  errorEl.dataset.role = 'error';
  errorEl.hidden = true;
  panel.appendChild(errorEl);

  function reportError(err) {
    errorEl.textContent = err && err.message ? err.message : String(err);
    errorEl.hidden = false;
  }

  function setStatus(message) {
    statusEl.textContent = message;
    statusEl.hidden = false;
  }

  // --- Composer -------------------------------------------------------------
  const composer = document.createElement('div');
  composer.className = 'ws-section';
  const textarea = document.createElement('textarea');
  textarea.rows = 2;
  textarea.placeholder = 'Comment on the current line…';
  const addBtn = document.createElement('button');
  addBtn.className = 'ws-btn ws-btn-primary';
  addBtn.textContent = 'Comment on line ' + editor.getCurrentLine();
  addBtn.addEventListener('click', async () => {
    const text = textarea.value.trim();
    if (!text) return;
    try {
      const line = editor.getCurrentLine();
      const anchorText = (getLines(editor)[line - 1] || '').trim();
      const comments = await store.loadComments(docPath, io, pathUtil);
      store.addComment(comments, { line, anchorText, author: deps.author || 'me', text });
      await store.saveComments(docPath, comments, io, pathUtil);
      await renderCommentsPanel(container, deps); // re-render with fresh list
    } catch (err) {
      reportError(err);
    }
  });
  composer.appendChild(textarea);
  composer.appendChild(addBtn);
  panel.appendChild(composer);

  // --- Append export --------------------------------------------------------
  appendBtn.addEventListener('click', async () => {
    try {
      const current = await store.loadComments(docPath, io, pathUtil);
      if (current.length === 0) {
        setStatus('No comments to append.');
        return;
      }
      if (typeof deps.appendComments !== 'function') {
        setStatus('Comments export is not available.');
        return;
      }
      const result = await deps.appendComments(current);
      setStatus(
        result === false ? 'No comments to append.' : 'Comments appendix inserted at cursor.'
      );
    } catch (err) {
      reportError(err);
    }
  });

  // --- List -----------------------------------------------------------------
  let comments;
  try {
    comments = await store.loadComments(docPath, io, pathUtil);
  } catch (err) {
    reportError(err);
    container.appendChild(panel);
    return;
  }
  const lines = getLines(editor);
  const openCount = comments.filter((c) => !c.resolved).length;
  const resolvedCount = comments.length - openCount;
  summary.textContent = `${openCount} open · ${resolvedCount} resolved`;

  const visible = state.showResolved ? comments : comments.filter((c) => !c.resolved);
  const list = document.createElement('div');
  list.className = 'ws-issues-list';
  if (comments.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'ws-muted';
    empty.textContent = 'No comments yet.';
    list.appendChild(empty);
  } else if (visible.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'ws-muted';
    empty.textContent = 'No open comments.';
    list.appendChild(empty);
  }

  for (const comment of visible) {
    const status = store.anchorStatus(comment, lines);
    const item = document.createElement('div');
    item.className = 'ws-issue-item' + (comment.resolved ? ' comment-resolved' : '');
    item.dataset.commentId = comment.id;
    const date = new Date(comment.createdAt).toLocaleString();
    const repliesHtml = renderReplies(comment.replies);
    item.innerHTML = `
      <div class="ws-issue-type">
        <span data-role="meta">L${comment.line} · ${esc(comment.author)} · ${esc(date)}
          ${status !== 'ok' ? '· ' + (status === 'changed' ? 'text changed' : status === 'moved' ? 'moved' : 'gone') : ''}
        </span>
      </div>
      <div class="ws-issue-text">${esc(comment.text)}</div>
      ${comment.anchorText ? `<div class="ws-muted">> ${esc(comment.anchorText)}</div>` : ''}
      ${repliesHtml ? `<div class="ws-replies" data-role="replies">${repliesHtml}</div>` : ''}
      <div class="ws-issue-actions">
        <button class="ws-btn ws-btn-sm" data-action="jump">Go to line</button>
        <button class="ws-btn ws-btn-sm" data-action="resolve">${comment.resolved ? 'Reopen' : 'Resolve'}</button>
        <button class="ws-btn ws-btn-sm" data-action="delete">Delete</button>
      </div>
      <div class="ws-reply-form">
        <textarea class="ws-reply-input" data-role="reply-input" rows="2" placeholder="Reply…"></textarea>
        <button class="ws-btn ws-btn-sm" data-action="reply">Reply</button>
      </div>`;

    item.querySelector('[data-action="jump"]').addEventListener('click', () => {
      editor.jumpToLine(comment.line);
    });
    item.querySelector('[data-action="resolve"]').addEventListener('click', async () => {
      try {
        const updated = await store.loadComments(docPath, io, pathUtil);
        const changed = store.setResolved(updated, comment.id, !comment.resolved);
        if (!changed) {
          reportError(new Error('Comment no longer exists'));
          return;
        }
        await store.saveComments(docPath, updated, io, pathUtil);
        await renderCommentsPanel(container, deps);
      } catch (err) {
        reportError(err);
      }
    });
    item.querySelector('[data-action="delete"]').addEventListener('click', async () => {
      try {
        const updated = await store.loadComments(docPath, io, pathUtil);
        store.deleteComment(updated, comment.id);
        await store.saveComments(docPath, updated, io, pathUtil);
        await renderCommentsPanel(container, deps);
      } catch (err) {
        reportError(err);
      }
    });
    item.querySelector('[data-action="reply"]').addEventListener('click', async () => {
      const input = item.querySelector('[data-role="reply-input"]');
      const text = input.value.trim();
      if (!text) {
        reportError(new Error('Reply text is required'));
        return;
      }
      try {
        const updated = await store.loadComments(docPath, io, pathUtil);
        const result = store.addReply(updated, comment.id, {
          text,
          author: deps.author || 'me',
        });
        if (!result) {
          reportError(new Error('Comment no longer exists'));
          return;
        }
        await store.saveComments(docPath, updated, io, pathUtil);
        await renderCommentsPanel(container, deps);
      } catch (err) {
        reportError(err);
      }
    });
    list.appendChild(item);
  }
  panel.appendChild(list);

  container.appendChild(panel);
}

/** Split the live document content into lines (1-based indexing helper). */
function getLines(editor) {
  return String(editor.getContent() || '').split('\n');
}

module.exports = { renderCommentsPanel };

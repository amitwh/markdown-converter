/**
 * Comment store for the Collaboration plugin.
 *
 * Inline document comments live in a sidecar folder (`.comments/`) next to the
 * document they annotate, one JSON file per document (`<name>.json`), matching
 * the v5 collaboration design. Keeping comments out of the document itself
 * means they never ship in exports or leak into Git commits of the prose.
 *
 * A comment anchors to a line number plus the anchor line's text snippet; the
 * snippet lets the UI detect drift ("line moved / text changed") after edits
 * without storing full document positions.
 *
 * Comments are threads: each has `replies` (old sidecars without the field are
 * normalized to `[]`) and a `resolved` flag with a `resolvedAt` ISO timestamp
 * while resolved (cleared on reopen).
 *
 * All IO is injected, so the module is unit-testable and works from both the
 * renderer (via IPC file helpers) and tests (via in-memory fakes).
 *
 * @module CommentStore
 */

const COMMENT_FOLDER = '.comments';

/**
 * Path of the sidecar comments file for a document path.
 * Pure string surgery — no IO, easy to test.
 *
 * @param {string} docPath Absolute path to the markdown document
 * @param {Function} pathUtil path module (or equivalent) — injected for tests
 * @returns {string} e.g. /docs/.comments/notes.md.json
 */
function commentsFilePathFor(docPath, pathUtil) {
  const p = pathUtil;
  return p.join(p.dirname(docPath), COMMENT_FOLDER, p.basename(docPath) + '.json');
}

/**
 * Generate a reasonably unique comment id without external deps.
 */
function newCommentId(now = Date.now()) {
  return 'c' + now.toString(36) + Math.random().toString(36).slice(2, 8);
}

/**
 * Generate a reasonably unique reply id without external deps.
 */
function newReplyId(now = Date.now()) {
  return 'r' + now.toString(36) + Math.random().toString(36).slice(2, 8);
}

/** Coerce a timestamp (epoch ms number or ISO string) to epoch ms. */
function toTime(value, fallback = Date.now()) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.getTime();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return fallback;
}

/** Coerce/validate a raw reply entry into the canonical reply shape. */
function normalizeReply(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const reply = {
    id: typeof raw.id === 'string' ? raw.id : newReplyId(),
    text: typeof raw.text === 'string' ? raw.text : '',
    createdAt: toTime(raw.createdAt),
  };
  if (typeof raw.author === 'string' && raw.author) reply.author = raw.author;
  return reply;
}

/** Coerce a raw replies array (missing/invalid → []). */
function normalizeReplies(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeReply).filter(Boolean);
}

/**
 * Load all comments for a document. Missing file/corrupt JSON → [] (a fresh
 * document simply has no comments yet; a corrupt store must not crash the app).
 *
 * Async: `io.readFile`/`io.fileExists` are IPC-backed Promises in the app
 * (plain values in tests — `await` handles both).
 *
 * @param {string} docPath Document path
 * @param {object} io - { readFile: (path) => string|null, fileExists: (path) => bool }
 * @param {Function} pathUtil injected path module
 * @returns {Promise<Array<object>>} comments sorted by line then createdAt
 */
async function loadComments(docPath, io, pathUtil) {
  if (!docPath) return [];
  const file = commentsFilePathFor(docPath, pathUtil);
  try {
    if (!(await io.fileExists(file))) return [];
    const raw = await io.readFile(file);
    const data = JSON.parse(raw);
    if (!Array.isArray(data.comments)) return [];
    return normalizeComments(data.comments);
  } catch {
    return [];
  }
}

/**
 * Persist comments for a document (creates the sidecar structure on demand).
 *
 * @param {string} docPath Document path
 * @param {Array<object>} comments
 * @param {object} io - { writeFile, ensureDirectory }
 * @param {Function} pathUtil injected path module
 */
async function saveComments(docPath, comments, io, pathUtil) {
  const file = commentsFilePathFor(docPath, pathUtil);
  await io.ensureDirectory(pathUtil.dirname(file));
  await io.writeFile(
    file,
    JSON.stringify({ version: 1, doc: pathUtil.basename(docPath), comments }, null, 2)
  );
}

/** Coerce/validate raw entries into the canonical comment shape. */
function normalizeComments(raw) {
  return raw
    .filter((c) => c && typeof c === 'object' && typeof c.line === 'number')
    .map((c) => {
      const resolved = c.resolved === true;
      const comment = {
        id: typeof c.id === 'string' ? c.id : newCommentId(),
        line: Math.max(1, Math.floor(c.line)),
        anchorText: typeof c.anchorText === 'string' ? c.anchorText : '',
        author: typeof c.author === 'string' ? c.author : 'anonymous',
        text: typeof c.text === 'string' ? c.text : '',
        createdAt: toTime(c.createdAt),
        resolved,
        resolvedAt: resolved && typeof c.resolvedAt === 'string' ? c.resolvedAt : null,
        replies: normalizeReplies(c.replies),
      };
      if (c.updatedAt !== undefined) comment.updatedAt = toTime(c.updatedAt);
      return comment;
    })
    .sort((a, b) => a.line - b.line || a.createdAt - b.createdAt);
}

/**
 * Add a comment anchored to a document line.
 *
 * @param {Array<object>} comments Existing list (mutated copy returned)
 * @param {{line:number, anchorText?:string, author?:string, text:string}} input
 * @returns {object} the created comment
 */
function addComment(comments, input) {
  const comment = {
    id: newCommentId(),
    line: Math.max(1, Math.floor(input.line || 1)),
    anchorText: String(input.anchorText || '').slice(0, 200),
    author: String(input.author || 'me'),
    text: String(input.text || '').slice(0, 4000),
    createdAt: Date.now(),
    resolved: false,
    resolvedAt: null,
    replies: [],
  };
  comments.push(comment);
  return comment;
}

/**
 * Append a reply to a comment thread.
 *
 * Blank/whitespace-only text is rejected with an Error; an unknown comment id
 * returns null. `updatedAt` is refreshed only when the comment already has it.
 *
 * @param {Array<object>} comments Existing list (mutated)
 * @param {string} commentId Parent comment id
 * @param {{text:string, author?:string}} input
 * @returns {{comment: object, reply: object}|null}
 */
function addReply(comments, commentId, input = {}) {
  const comment = Array.isArray(comments) ? comments.find((c) => c.id === commentId) : null;
  if (!comment) return null;
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text) throw new Error('Reply text is required');
  const reply = {
    id: newReplyId(),
    text: text.slice(0, 4000),
    createdAt: Date.now(),
  };
  if (typeof input.author === 'string' && input.author.trim()) {
    reply.author = input.author.trim();
  }
  if (!Array.isArray(comment.replies)) comment.replies = [];
  comment.replies.push(reply);
  if (comment.updatedAt !== undefined) comment.updatedAt = Date.now();
  return { comment, reply };
}

/**
 * Remove a reply from a comment thread.
 * @returns {boolean} whether anything was removed
 */
function deleteReply(comments, commentId, replyId) {
  const comment = Array.isArray(comments) ? comments.find((c) => c.id === commentId) : null;
  if (!comment || !Array.isArray(comment.replies)) return false;
  const index = comment.replies.findIndex((r) => r.id === replyId);
  if (index === -1) return false;
  comment.replies.splice(index, 1);
  if (comment.updatedAt !== undefined) comment.updatedAt = Date.now();
  return true;
}

/**
 * Set a comment thread's resolved state, maintaining `resolvedAt`.
 * Resolving stamps an ISO timestamp (from `now`); reopening clears it to null.
 *
 * @param {Array<object>} comments Existing list (mutated)
 * @param {string} id Comment id
 * @param {boolean} resolved Desired state
 * @param {number|string|Date} [now=Date.now()] Timestamp source for `resolvedAt`
 * @returns {object|null} the updated comment, or null when the id is unknown
 */
function setResolved(comments, id, resolved, now = Date.now()) {
  const comment = Array.isArray(comments) ? comments.find((c) => c.id === id) : null;
  if (!comment) return null;
  comment.resolved = Boolean(resolved);
  comment.resolvedAt = comment.resolved ? new Date(toTime(now)).toISOString() : null;
  if (comment.updatedAt !== undefined) comment.updatedAt = Date.now();
  return comment;
}

/**
 * Toggle a comment's resolved flag by id.
 * @returns {boolean} new resolved state, or null when the id is unknown
 */
function toggleResolved(comments, id, now) {
  const comment = Array.isArray(comments) ? comments.find((c) => c.id === id) : null;
  if (!comment) return null;
  const next = !comment.resolved;
  setResolved(comments, id, next, now);
  return next;
}

/**
 * Remove a comment by id. @returns {boolean} whether anything was removed.
 */
function deleteComment(comments, id) {
  const index = comments.findIndex((c) => c.id === id);
  if (index === -1) return false;
  comments.splice(index, 1);
  return true;
}

/**
 * Find the next unresolved comment for F8-style navigation (wraps around).
 * "Next" is relative to the given line: the first unresolved comment on a
 * line > fromLine, wrapping to the top when none exist below.
 *
 * Only the thread-level `resolved` flag matters — reply count does not.
 *
 * @returns {object|null} the comment to jump to, or null when none are open
 */
function nextUnresolved(comments, fromLine) {
  const open = comments.filter((c) => !c.resolved);
  if (open.length === 0) return null;
  return open.find((c) => c.line > fromLine) || open[0];
}

/**
 * Drift check for one comment against the live document lines.
 * @returns {'ok'|'moved'|'changed'|'missing'} anchor status
 */
function anchorStatus(comment, lines) {
  if (!Array.isArray(lines) || lines.length === 0) return 'missing';
  if (comment.line > lines.length) return 'missing';
  const currentText = lines[comment.line - 1].trim();
  if (!comment.anchorText) return 'moved';
  return currentText === comment.anchorText.trim() ? 'ok' : 'changed';
}

/** Normalize text into trimmed, non-empty display lines. */
function textLines(text) {
  const raw = String(text || '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!raw) return [];
  return raw.split('\n').map((line) => line.replace(/\s+$/, ''));
}

/** Single-line quote of an anchor snippet (whitespace collapsed). */
function anchorQuote(anchorText) {
  const text = String(anchorText || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return ' — “' + text + '”';
}

/**
 * Format the comments appendix as a Markdown section.
 * Ordered deterministically by line then createdAt. Comment bodies and replies
 * render as blockquote lines so multiline text stays inside its list item.
 * Returns '' when there are no comments.
 *
 * @param {Array<object>} comments
 * @returns {string}
 */
function formatCommentsAppendix(comments) {
  if (!Array.isArray(comments) || comments.length === 0) return '';
  const ordered = [...comments].sort(
    (a, b) => (a.line || 0) - (b.line || 0) || toTime(a.createdAt, 0) - toTime(b.createdAt, 0)
  );
  const items = ordered.map((comment) => {
    const status = comment.resolved ? 'resolved' : 'open';
    const lines = [`- **Line ${comment.line}** [${status}]${anchorQuote(comment.anchorText)}`];
    for (const line of textLines(comment.text)) {
      lines.push(line ? `  > ${line}` : '  >');
    }
    for (const reply of normalizeReplies(comment.replies)) {
      const who = reply.author ? `  - **${reply.author}**:` : '  - Reply:';
      const body = textLines(reply.text);
      if (body.length === 0) continue;
      lines.push(who);
      for (const line of body) {
        lines.push(line ? `    > ${line}` : '    >');
      }
    }
    return lines.join('\n');
  });
  return '## Comments\n\n' + items.join('\n\n');
}

/**
 * Produce a copy of `markdown` with the comments appendix appended, plus the
 * appendix itself. The original content is preserved (trailing newlines are
 * collapsed so exactly one blank line separates the document from the
 * appendix); with no comments the original text is returned unchanged.
 *
 * @param {string} markdown Document content
 * @param {Array<object>} comments
 * @returns {{markdown: string, appended: string}}
 */
function exportWithComments(markdown, comments) {
  const original = typeof markdown === 'string' ? markdown : '';
  const appended = formatCommentsAppendix(comments);
  if (!appended) return { markdown: original, appended: '' };
  const base = original.replace(/\n+$/, '');
  return {
    markdown: base ? `${base}\n\n${appended}` : appended,
    appended,
  };
}

module.exports = {
  COMMENT_FOLDER,
  commentsFilePathFor,
  loadComments,
  saveComments,
  addComment,
  addReply,
  deleteReply,
  setResolved,
  toggleResolved,
  deleteComment,
  nextUnresolved,
  anchorStatus,
  formatCommentsAppendix,
  exportWithComments,
  newCommentId,
  newReplyId,
  normalizeComments,
};

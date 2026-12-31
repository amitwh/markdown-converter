/**
 * @jest-environment jsdom
 *
 * Collaboration comments panel tests — thread replies, resolve/reopen, the
 * resolved filter, append-export and error handling.
 */
const path = require('path');
const store = require('../src/plugins/built-in/collaboration/comment-store');
const { renderCommentsPanel } = require('../src/plugins/built-in/collaboration/comments-panel');
const { Plugin: CollaborationPlugin } = require('../src/plugins/built-in/collaboration/index');

const DOC_PATH = path.join('/docs', 'notes.md');
const SIDECAR = path.join('/docs', '.comments', 'notes.md.json');

/** In-memory IO fake shaped like the plugin's IPC adapters. */
function makeIo(comments = []) {
  const files = new Map();
  if (comments) files.set(SIDECAR, JSON.stringify({ version: 1, doc: 'notes.md', comments }));
  return {
    files,
    readFile: jest.fn(async (p) => (files.has(p) ? files.get(p) : null)),
    writeFile: jest.fn(async (p, c) => {
      files.set(p, c);
    }),
    fileExists: jest.fn(async (p) => files.has(p)),
    ensureDirectory: jest.fn(async () => {}),
  };
}

function makeEditor(overrides = {}) {
  return {
    getCurrentFilePath: jest.fn(() => DOC_PATH),
    getCurrentLine: jest.fn(() => 2),
    getContent: jest.fn(() => 'line one\nline two\nline three'),
    jumpToLine: jest.fn(),
    insertAtCursor: jest.fn(),
    ...overrides,
  };
}

function savedComments(io) {
  return JSON.parse(io.files.get(SIDECAR)).comments;
}

function comment(overrides = {}) {
  return {
    id: 'c1',
    line: 2,
    anchorText: 'line two',
    author: 'me',
    text: 'first comment',
    createdAt: 1700000000000,
    resolved: false,
    resolvedAt: null,
    replies: [],
    ...overrides,
  };
}

async function flush() {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

function mount(comments, depsOverrides = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const io = makeIo(comments);
  const editor = makeEditor();
  const deps = {
    editor,
    io,
    pathUtil: path,
    author: 'me',
    appendComments: jest.fn().mockResolvedValue(true),
    ...depsOverrides,
  };
  const render = () => renderCommentsPanel(container, deps);
  return { container, io, editor, deps, render };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('comments-panel — rendering', () => {
  test('renders the open/resolved summary and one item per comment', async () => {
    const { container, render } = mount([
      comment({ id: 'c1', line: 1, resolved: false }),
      comment({ id: 'c2', line: 2, resolved: true }),
      comment({ id: 'c3', line: 3, resolved: false }),
    ]);
    await render();
    expect(container.querySelector('[data-role="summary"]').textContent).toBe(
      '2 open · 1 resolved'
    );
    expect(container.querySelectorAll('.ws-issue-item')).toHaveLength(3);
    expect(container.querySelector('[data-comment-id="c2"]').className).toContain(
      'comment-resolved'
    );
  });

  test('renders replies with author, time and text', async () => {
    const reply = {
      id: 'r1',
      text: 'reply body',
      author: 'ana',
      createdAt: 1700000001000,
    };
    const { container, render } = mount([comment({ replies: [reply] })]);
    await render();
    const replyEl = container.querySelector('.ws-reply');
    expect(replyEl).not.toBeNull();
    expect(replyEl.querySelector('.ws-reply-text').textContent).toBe('reply body');
    expect(replyEl.querySelector('[data-role="reply-meta"]').textContent).toContain('ana');
    expect(replyEl.querySelector('[data-role="reply-meta"]').textContent).toContain(
      new Date(reply.createdAt).toLocaleString()
    );
  });

  test('shows the empty state when the document has no comments', async () => {
    const { container, render } = mount([]);
    await render();
    expect(container.textContent).toContain('No comments yet.');
    expect(container.querySelector('[data-role="summary"]').textContent).toBe(
      '0 open · 0 resolved'
    );
  });

  test('shows the no-document state without a composer', async () => {
    const { container, render, editor } = mount([], {
      editor: makeEditor({ getCurrentFilePath: jest.fn(() => null) }),
    });
    await render();
    expect(container.querySelector('.ws-heading').textContent).toBe('No document open');
    expect(container.querySelector('textarea')).toBeNull();
    expect(editor.getCurrentLine).not.toHaveBeenCalled();
  });

  test('jump-to-line calls editor.jumpToLine', async () => {
    const { container, render, editor } = mount([comment({ line: 3 })]);
    await render();
    container.querySelector('[data-action="jump"]').click();
    expect(editor.jumpToLine).toHaveBeenCalledWith(3);
  });
});

describe('comments-panel — replies', () => {
  test('submitting the inline reply form saves and re-renders', async () => {
    const { container, render, io } = mount([comment()]);
    await render();
    io.writeFile.mockClear();

    container.querySelector('[data-role="reply-input"]').value = '  nice point  ';
    container.querySelector('[data-action="reply"]').click();
    await flush();

    expect(io.writeFile).toHaveBeenCalledTimes(1);
    const saved = savedComments(io);
    expect(saved[0].replies).toHaveLength(1);
    expect(saved[0].replies[0]).toMatchObject({ text: 'nice point', author: 'me' });
    expect(container.querySelector('.ws-reply-text').textContent).toBe('nice point');
  });

  test('a blank reply shows an error and does not save', async () => {
    const { container, render, io } = mount([comment()]);
    await render();
    io.writeFile.mockClear();

    container.querySelector('[data-role="reply-input"]').value = '   ';
    container.querySelector('[data-action="reply"]').click();
    await flush();

    expect(io.writeFile).not.toHaveBeenCalled();
    const errorEl = container.querySelector('[data-role="error"]');
    expect(errorEl.hidden).toBe(false);
    expect(errorEl.textContent).toMatch(/required/i);
  });
});

describe('comments-panel — resolve / reopen', () => {
  test('Resolve saves resolvedAt and the re-rendered button says Reopen', async () => {
    const { container, render, io } = mount([comment()]);
    await render();
    const button = container.querySelector('[data-action="resolve"]');
    expect(button.textContent).toBe('Resolve');

    button.click();
    await flush();

    const saved = savedComments(io);
    expect(saved[0].resolved).toBe(true);
    expect(typeof saved[0].resolvedAt).toBe('string');
    expect(Number.isNaN(Date.parse(saved[0].resolvedAt))).toBe(false);
    expect(container.querySelector('[data-action="resolve"]').textContent).toBe('Reopen');
    expect(container.querySelector('.ws-issue-item').className).toContain('comment-resolved');
  });

  test('Reopen saves resolved false and clears resolvedAt', async () => {
    const { container, render, io } = mount([
      comment({ resolved: true, resolvedAt: '2026-12-31T10:00:00.000Z' }),
    ]);
    await render();
    const button = container.querySelector('[data-action="resolve"]');
    expect(button.textContent).toBe('Reopen');

    button.click();
    await flush();

    const saved = savedComments(io);
    expect(saved[0].resolved).toBe(false);
    expect(saved[0].resolvedAt).toBeNull();
    expect(container.querySelector('[data-action="resolve"]').textContent).toBe('Resolve');
  });
});

describe('comments-panel — resolved filter', () => {
  test('shows resolved comments by default and toggles them', async () => {
    const { container, render } = mount([
      comment({ id: 'c1', line: 1, resolved: false }),
      comment({ id: 'c2', line: 2, resolved: true }),
    ]);
    await render();
    expect(container.querySelectorAll('.ws-issue-item')).toHaveLength(2);
    const toggle = container.querySelector('[data-action="toggle-resolved"]');
    expect(toggle.textContent).toBe('Hide resolved');

    toggle.click();
    await flush();
    expect(container.querySelectorAll('.ws-issue-item')).toHaveLength(1);
    expect(container.querySelector('[data-comment-id="c1"]')).not.toBeNull();
    expect(container.querySelector('[data-action="toggle-resolved"]').textContent).toBe(
      'Show resolved'
    );
    expect(container.querySelector('[data-role="summary"]').textContent).toBe(
      '1 open · 1 resolved'
    );

    container.querySelector('[data-action="toggle-resolved"]').click();
    await flush();
    expect(container.querySelectorAll('.ws-issue-item')).toHaveLength(2);
  });

  test('shows a no-open-comments note when the filter hides everything', async () => {
    const { container, render } = mount([comment({ resolved: true })]);
    await render();
    container.querySelector('[data-action="toggle-resolved"]').click();
    await flush();
    expect(container.querySelectorAll('.ws-issue-item')).toHaveLength(0);
    expect(container.textContent).toContain('No open comments.');
  });
});

describe('comments-panel — append comments export', () => {
  test('calls deps.appendComments with the comments and reports success', async () => {
    const comments = [comment(), comment({ id: 'c2', line: 3, resolved: true })];
    const appendComments = jest.fn().mockResolvedValue(true);
    const { container, render } = mount(comments, { appendComments });
    await render();

    container.querySelector('[data-action="append-comments"]').click();
    await flush();

    expect(appendComments).toHaveBeenCalledTimes(1);
    expect(appendComments.mock.calls[0][0]).toHaveLength(2);
    const status = container.querySelector('[data-role="status"]');
    expect(status.hidden).toBe(false);
    expect(status.textContent).toBe('Comments appendix inserted at cursor.');
  });

  test('reports no-comments without calling the dependency when there are none', async () => {
    const appendComments = jest.fn();
    const { container, render } = mount([], { appendComments });
    await render();

    container.querySelector('[data-action="append-comments"]').click();
    await flush();

    expect(appendComments).not.toHaveBeenCalled();
    expect(container.querySelector('[data-role="status"]').textContent).toBe(
      'No comments to append.'
    );
  });

  test('reports no-comments when the dependency returns false', async () => {
    const appendComments = jest.fn().mockResolvedValue(false);
    const { container, render } = mount([comment()], { appendComments });
    await render();
    container.querySelector('[data-action="append-comments"]').click();
    await flush();
    expect(container.querySelector('[data-role="status"]').textContent).toBe(
      'No comments to append.'
    );
  });

  test('reports when the export dependency is unavailable', async () => {
    const { container, render } = mount([comment()], { appendComments: undefined });
    await render();
    container.querySelector('[data-action="append-comments"]').click();
    await flush();
    expect(container.querySelector('[data-role="status"]').textContent).toBe(
      'Comments export is not available.'
    );
  });
});

describe('comments-panel — errors and safety', () => {
  test('save failures are shown in the panel instead of thrown', async () => {
    const { container, render, io } = mount([comment()]);
    await render();
    io.writeFile.mockRejectedValueOnce(new Error('disk full'));

    container.querySelector('[data-action="resolve"]').click();
    await flush();

    const errorEl = container.querySelector('[data-role="error"]');
    expect(errorEl.hidden).toBe(false);
    expect(errorEl.textContent).toContain('disk full');
  });

  test('delete failures are shown in the panel', async () => {
    const { container, render, io } = mount([comment()]);
    await render();
    io.writeFile.mockRejectedValueOnce(new Error('read only'));

    container.querySelector('[data-action="delete"]').click();
    await flush();

    expect(container.querySelector('[data-role="error"]').textContent).toContain('read only');
  });

  test('delete removes the comment and re-renders the empty state', async () => {
    const { container, render, io } = mount([comment()]);
    await render();
    container.querySelector('[data-action="delete"]').click();
    await flush();
    expect(savedComments(io)).toHaveLength(0);
    expect(container.textContent).toContain('No comments yet.');
  });

  test('comment, reply and author text is escaped in the DOM', async () => {
    const { container, render } = mount([
      comment({
        author: '<b>evil</b>',
        anchorText: '<i>anchor</i>',
        text: '<img src=x onerror="alert(1)">',
        replies: [
          {
            id: 'r1',
            author: '<u>ana</u>',
            text: '<script>evil()</script>',
            createdAt: 1700000001000,
          },
        ],
      }),
    ]);
    await render();

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('u')).toBeNull();
    expect(container.querySelector('.ws-issue-text').textContent).toBe(
      '<img src=x onerror="alert(1)">'
    );
    expect(container.querySelector('.ws-reply-text').textContent).toBe('<script>evil()</script>');
    expect(container.innerHTML).toContain('&lt;img');
  });
});

describe('collaboration plugin — panel deps wiring', () => {
  test('appendComments inserts the appendix at the cursor and returns true', () => {
    const insertAtCursor = jest.fn();
    const plugin = new CollaborationPlugin();
    plugin.context = {
      editor: {
        getContent: () => '# Doc\n\nBody',
        insertAtCursor,
      },
    };
    const deps = plugin._panelDeps();
    const result = deps.appendComments([comment()]);

    expect(result).toBe(true);
    expect(insertAtCursor).toHaveBeenCalledTimes(1);
    const inserted = insertAtCursor.mock.calls[0][0];
    expect(inserted.startsWith('\n\n## Comments\n\n')).toBe(true);
    expect(inserted).toContain('- **Line 2** [open] — “line two”');
    expect(inserted).toContain('  > first comment');
  });

  test('appendComments returns false and inserts nothing without comments', () => {
    const insertAtCursor = jest.fn();
    const plugin = new CollaborationPlugin();
    plugin.context = {
      editor: {
        getContent: () => '# Doc',
        insertAtCursor,
      },
    };
    const deps = plugin._panelDeps();
    expect(deps.appendComments([])).toBe(false);
    expect(insertAtCursor).not.toHaveBeenCalled();
  });

  test('exportWithComments dep wraps the pure helper', () => {
    const plugin = new CollaborationPlugin();
    plugin.context = { editor: { getContent: () => '', insertAtCursor: jest.fn() } };
    const deps = plugin._panelDeps();
    const original = '# Doc';
    expect(deps.exportWithComments(original, [])).toEqual({ markdown: original, appended: '' });
    const withComments = deps.exportWithComments(original, [comment()]);
    expect(withComments.markdown).toBe(original + '\n\n' + withComments.appended);
    expect(withComments.appended).toContain('## Comments');
    expect(store.formatCommentsAppendix([comment()])).toBe(withComments.appended);
  });
});

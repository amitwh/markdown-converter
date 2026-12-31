/**
 * Collaboration comment-store tests — thread replies, resolve timestamps, and
 * the Markdown comments appendix export. Pure logic with in-memory IO fakes.
 */
const path = require('path');
const store = require('../src/plugins/built-in/collaboration/comment-store');

function makeIo(initial = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    readFile: async (p) => (files.has(p) ? files.get(p) : null),
    writeFile: async (p, c) => {
      files.set(p, c);
    },
    fileExists: async (p) => files.has(p),
    ensureDirectory: () => {},
  };
}

describe('comment-store — thread shape and normalization', () => {
  const doc = path.join('/docs', 'notes.md');
  const sidecar = path.join('/docs', '.comments', 'notes.md.json');

  test('addComment initializes replies and resolvedAt', () => {
    const comments = [];
    const c = store.addComment(comments, { line: 1, text: 'hello' });
    expect(c.replies).toEqual([]);
    expect(c.resolved).toBe(false);
    expect(c.resolvedAt).toBeNull();
  });

  test('loads legacy comments missing replies/resolvedAt/resolved', async () => {
    const io = makeIo({
      [sidecar]: JSON.stringify({
        version: 1,
        doc: 'notes.md',
        comments: [{ id: 'old', line: 3, anchorText: 'intro', author: 'me', text: 'legacy' }],
      }),
    });
    const loaded = await store.loadComments(doc, io, path);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({
      id: 'old',
      line: 3,
      text: 'legacy',
      resolved: false,
      resolvedAt: null,
      replies: [],
    });
  });

  test('normalizes replies and preserves resolvedAt while resolved', async () => {
    const io = makeIo({
      [sidecar]: JSON.stringify({
        comments: [
          {
            id: 'c1',
            line: 2,
            text: 'thread',
            resolved: true,
            resolvedAt: '2026-12-31T10:00:00.000Z',
            replies: [
              { id: 'r1', text: 'reply', author: 'ana', createdAt: 1700000000000 },
              { text: 'no id or author' },
              null,
            ],
          },
        ],
      }),
    });
    const loaded = await store.loadComments(doc, io, path);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].resolved).toBe(true);
    expect(loaded[0].resolvedAt).toBe('2026-12-31T10:00:00.000Z');
    expect(loaded[0].replies).toHaveLength(2);
    expect(loaded[0].replies[0]).toMatchObject({
      id: 'r1',
      text: 'reply',
      author: 'ana',
      createdAt: 1700000000000,
    });
    expect(loaded[0].replies[1].id).toBeTruthy();
    expect(loaded[0].replies[1].author).toBeUndefined();
  });

  test('round-trips replies and resolvedAt through save/load', async () => {
    const io = makeIo();
    const comments = [];
    const c = store.addComment(comments, { line: 4, text: 'check this' });
    store.addReply(comments, c.id, { text: 'done', author: 'ana' });
    store.setResolved(comments, c.id, true, '2026-12-31T10:00:00.000Z');
    await store.saveComments(doc, comments, io, path);

    const loaded = await store.loadComments(doc, io, path);
    expect(loaded[0].resolved).toBe(true);
    expect(loaded[0].resolvedAt).toBe('2026-12-31T10:00:00.000Z');
    expect(loaded[0].replies).toHaveLength(1);
    expect(loaded[0].replies[0]).toMatchObject({ text: 'done', author: 'ana' });
  });

  test('normalization clears resolvedAt when not resolved', async () => {
    const io = makeIo({
      [sidecar]: JSON.stringify({
        comments: [{ id: 'c1', line: 1, text: 'x', resolved: false, resolvedAt: '2026-01-01' }],
      }),
    });
    const loaded = await store.loadComments(doc, io, path);
    expect(loaded[0].resolvedAt).toBeNull();
  });
});

describe('comment-store — addReply / deleteReply', () => {
  test('addReply trims text and returns comment + reply', () => {
    const comments = [];
    const c = store.addComment(comments, { line: 1, text: 'root' });
    const result = store.addReply(comments, c.id, { text: '  a reply  ', author: 'ana' });
    expect(result).not.toBeNull();
    expect(result.comment).toBe(c);
    expect(result.reply).toMatchObject({ text: 'a reply', author: 'ana' });
    expect(typeof result.reply.id).toBe('string');
    expect(typeof result.reply.createdAt).toBe('number');
    expect(c.replies).toHaveLength(1);
  });

  test('addReply omits author when not supplied', () => {
    const comments = [];
    const c = store.addComment(comments, { line: 1, text: 'root' });
    const { reply } = store.addReply(comments, c.id, { text: 'anon' });
    expect('author' in reply).toBe(false);
  });

  test('addReply throws on blank or whitespace-only text', () => {
    const comments = [];
    const c = store.addComment(comments, { line: 1, text: 'root' });
    expect(() => store.addReply(comments, c.id, { text: '   ' })).toThrow(/required/i);
    expect(() => store.addReply(comments, c.id, {})).toThrow(/required/i);
    expect(c.replies).toHaveLength(0);
  });

  test('addReply returns null for an unknown comment id', () => {
    const comments = [];
    store.addComment(comments, { line: 1, text: 'root' });
    expect(store.addReply(comments, 'missing', { text: 'hi' })).toBeNull();
  });

  test('addReply caps very long text', () => {
    const comments = [];
    const c = store.addComment(comments, { line: 1, text: 'root' });
    const { reply } = store.addReply(comments, c.id, { text: 'x'.repeat(5000) });
    expect(reply.text.length).toBeLessThanOrEqual(4000);
  });

  test('addReply updates updatedAt only when the comment already has it', () => {
    const comments = [];
    const plain = store.addComment(comments, { line: 1, text: 'plain' });
    store.addReply(comments, plain.id, { text: 'one' });
    expect('updatedAt' in plain).toBe(false);

    const tracked = store.addComment(comments, { line: 2, text: 'tracked' });
    tracked.updatedAt = 1;
    store.addReply(comments, tracked.id, { text: 'two' });
    expect(tracked.updatedAt).toBeGreaterThan(1);
  });

  test('addReply initializes replies when a legacy comment lacks the array', () => {
    const comments = [{ id: 'legacy', line: 1, text: 'old', resolved: false }];
    const result = store.addReply(comments, 'legacy', { text: 'new reply' });
    expect(result.reply.text).toBe('new reply');
    expect(comments[0].replies).toHaveLength(1);
  });

  test('deleteReply removes a reply and reports whether anything was removed', () => {
    const comments = [];
    const c = store.addComment(comments, { line: 1, text: 'root' });
    const { reply } = store.addReply(comments, c.id, { text: 'temp' });
    expect(store.deleteReply(comments, c.id, reply.id)).toBe(true);
    expect(c.replies).toHaveLength(0);
    expect(store.deleteReply(comments, c.id, reply.id)).toBe(false);
    expect(store.deleteReply(comments, 'missing', reply.id)).toBe(false);
  });
});

describe('comment-store — resolved state', () => {
  test('setResolved stamps an ISO resolvedAt and returns the comment', () => {
    const comments = [];
    const c = store.addComment(comments, { line: 1, text: 'root' });
    const updated = store.setResolved(comments, c.id, true, '2026-12-31T10:00:00.000Z');
    expect(updated).toBe(c);
    expect(c.resolved).toBe(true);
    expect(c.resolvedAt).toBe('2026-12-31T10:00:00.000Z');
  });

  test('setResolved clears resolvedAt on reopen', () => {
    const comments = [];
    const c = store.addComment(comments, { line: 1, text: 'root' });
    store.setResolved(comments, c.id, true, '2026-12-31T10:00:00.000Z');
    store.setResolved(comments, c.id, false);
    expect(c.resolved).toBe(false);
    expect(c.resolvedAt).toBeNull();
  });

  test('setResolved accepts a numeric or Date now and returns null for unknown ids', () => {
    const comments = [];
    const c = store.addComment(comments, { line: 1, text: 'root' });
    store.setResolved(comments, c.id, true, Date.UTC(2026, 11, 31, 10));
    expect(c.resolvedAt).toBe('2026-12-31T10:00:00.000Z');
    store.setResolved(comments, c.id, true, new Date(Date.UTC(2027, 0, 1, 5, 30)));
    expect(c.resolvedAt).toBe('2027-01-01T05:30:00.000Z');
    expect(store.setResolved(comments, 'missing', true)).toBeNull();
  });

  test('toggleResolved stays compatible and maintains resolvedAt', () => {
    const comments = [];
    const c = store.addComment(comments, { line: 1, text: 'root' });
    expect(store.toggleResolved(comments, c.id, '2026-12-31T10:00:00.000Z')).toBe(true);
    expect(c.resolved).toBe(true);
    expect(c.resolvedAt).toBe('2026-12-31T10:00:00.000Z');
    expect(store.toggleResolved(comments, c.id)).toBe(false);
    expect(c.resolvedAt).toBeNull();
    expect(store.toggleResolved(comments, 'missing')).toBeNull();
  });

  test('nextUnresolved considers only the thread-level resolved flag', () => {
    const comments = [
      { id: 'a', line: 5, resolved: true, replies: [{ id: 'r1', text: 'still open?' }] },
      { id: 'b', line: 20, resolved: false, replies: [{ id: 'r2', text: 'discussion' }] },
    ];
    expect(store.nextUnresolved(comments, 1).id).toBe('b');
    expect(store.nextUnresolved(comments, 25).id).toBe('b');
  });
});

describe('comment-store — id uniqueness', () => {
  test('newCommentId and newReplyId produce distinct prefixed ids', () => {
    const commentIds = new Set(Array.from({ length: 100 }, () => store.newCommentId()));
    const replyIds = new Set(Array.from({ length: 100 }, () => store.newReplyId()));
    expect(commentIds.size).toBe(100);
    expect(replyIds.size).toBe(100);
    expect([...commentIds].every((id) => id.startsWith('c'))).toBe(true);
    expect([...replyIds].every((id) => id.startsWith('r'))).toBe(true);
  });
});

describe('comment-store — exportWithComments / formatCommentsAppendix', () => {
  const comments = [
    {
      id: 'c2',
      line: 12,
      anchorText: 'Para two',
      author: 'me',
      text: 'Second thread',
      createdAt: 2000,
      resolved: false,
      replies: [],
    },
    {
      id: 'c1',
      line: 3,
      anchorText: 'Intro line',
      author: 'me',
      text: 'First line\nSecond line',
      createdAt: 1000,
      resolved: true,
      replies: [
        { id: 'r1', text: 'Reply one\nReply two', author: 'ana', createdAt: 1500 },
        { id: 'r2', text: 'Anonymous reply', createdAt: 1600 },
      ],
    },
  ];

  test('formatCommentsAppendix returns empty string when there are no comments', () => {
    expect(store.formatCommentsAppendix([])).toBe('');
    expect(store.formatCommentsAppendix(null)).toBe('');
  });

  test('formats status markers, anchor quotes, multiline text and replies in deterministic order', () => {
    const appendix = store.formatCommentsAppendix(comments);
    expect(appendix).toBe(
      [
        '## Comments',
        '',
        '- **Line 3** [resolved] — “Intro line”',
        '  > First line',
        '  > Second line',
        '  - **ana**:',
        '    > Reply one',
        '    > Reply two',
        '  - Reply:',
        '    > Anonymous reply',
        '',
        '- **Line 12** [open] — “Para two”',
        '  > Second thread',
      ].join('\n')
    );
    // Input order is not mutated
    expect(comments[0].line).toBe(12);
  });

  test('orders same-line comments by createdAt', () => {
    const appendix = store.formatCommentsAppendix([
      { line: 2, text: 'later', createdAt: 2000, resolved: false },
      { line: 2, text: 'earlier', createdAt: 1000, resolved: false },
    ]);
    expect(appendix.indexOf('earlier')).toBeLessThan(appendix.indexOf('later'));
  });

  test('normalizes CRLF, blank lines and missing anchors', () => {
    const appendix = store.formatCommentsAppendix([
      { line: 1, text: '  no anchor\r\n\r\nsecond  ', createdAt: 1, resolved: false },
    ]);
    expect(appendix).toBe(
      ['## Comments', '', '- **Line 1** [open]', '  > no anchor', '  >', '  > second'].join('\n')
    );
  });

  test('exportWithComments returns the original markdown unchanged when there are no comments', () => {
    const original = '# Title\n\nBody\n';
    const result = store.exportWithComments(original, []);
    expect(result).toEqual({ markdown: original, appended: '' });
    expect(store.exportWithComments(original, null).markdown).toBe(original);
  });

  test('exportWithComments appends the appendix after exactly one blank line', () => {
    const appendix = store.formatCommentsAppendix(comments);
    const result = store.exportWithComments('# Doc\n\nSome text\n\n', comments);
    expect(result.appended).toBe(appendix);
    expect(result.markdown).toBe(`# Doc\n\nSome text\n\n${appendix}`);
    expect(result.markdown).not.toContain('\n\n\n## Comments');
  });

  test('exportWithComments handles an empty document', () => {
    const appendix = store.formatCommentsAppendix([comments[1]]);
    const result = store.exportWithComments('', [comments[1]]);
    expect(result.markdown).toBe(appendix);
    expect(result.markdown.startsWith('## Comments')).toBe(true);
  });
});

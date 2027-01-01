/** @jest-environment node */

/**
 * Pure conversation-store helpers for the AI Assistant chat panel: creation,
 * normalization caps, title derivation, search and immutable list mutations.
 */

const {
  DEFAULT_TITLE,
  MAX_MESSAGES_PER_CONVERSATION,
  MAX_CONVERSATIONS,
  MAX_TITLE_LENGTH,
  createConversation,
  normalizeConversations,
  deriveTitle,
  searchConversations,
  upsertConversation,
  deleteConversation,
  renameConversation,
  serializeConversations,
  parseConversationsJson,
} = require('../src/plugins/built-in/ai-assistant/conversations');

describe('createConversation', () => {
  it('creates a canonical conversation with a deterministic timestamp and generated id', () => {
    const conversation = createConversation({ now: 1700000000000 });
    expect(conversation.id).toEqual(expect.any(String));
    expect(conversation.id.length).toBeGreaterThan(0);
    expect(conversation.title).toBe(DEFAULT_TITLE);
    expect(conversation.messages).toEqual([]);
    expect(conversation.createdAt).toBe(1700000000000);
    expect(conversation.updatedAt).toBe(1700000000000);
  });

  it('honours explicit id/title/messages and normalizes roles', () => {
    const conversation = createConversation({
      id: 'conv-fixed',
      title: '  Plan  ',
      messages: [
        { role: 'user', content: 'hello' },
        { role: 'AI', content: 'hi there' },
        { role: 'model', content: 'still assistant' },
      ],
      now: 1234,
    });
    expect(conversation).toEqual({
      id: 'conv-fixed',
      title: 'Plan',
      messages: [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi there' },
        { role: 'assistant', content: 'still assistant' },
      ],
      createdAt: 1234,
      updatedAt: 1234,
    });
  });

  it('derives the title from the first user message when the title is omitted', () => {
    const conversation = createConversation({
      messages: [
        { role: 'assistant', content: 'welcome' },
        { role: 'user', content: 'Explain closures' },
      ],
      now: 5,
    });
    expect(conversation.title).toBe('Explain closures');
  });

  it('generates unique ids even for rapid creations at the same timestamp', () => {
    const ids = new Set(Array.from({ length: 20 }, () => createConversation({ now: 1000 }).id));
    expect(ids.size).toBe(20);
  });
});

describe('deriveTitle', () => {
  it('collapses whitespace and newlines into one line', () => {
    expect(deriveTitle([{ role: 'user', content: '  line one\n\n line\ttwo  ' }])).toBe(
      'line one line two'
    );
  });

  it('truncates longer titles to 48 characters ending in an ellipsis', () => {
    const title = deriveTitle([{ role: 'user', content: 'a'.repeat(80) }]);
    expect(title).toHaveLength(MAX_TITLE_LENGTH);
    expect(title.endsWith('…')).toBe(true);
    expect(title.slice(0, -1)).toBe('a'.repeat(MAX_TITLE_LENGTH - 1));
  });

  it('does not add an ellipsis when exactly at the limit', () => {
    const exact = 'b'.repeat(MAX_TITLE_LENGTH);
    expect(deriveTitle([{ role: 'user', content: exact }])).toBe(exact);
  });

  it('returns the fallback when there is no non-empty user message', () => {
    expect(deriveTitle([], 'Fallback')).toBe('Fallback');
    expect(deriveTitle([{ role: 'assistant', content: 'only ai' }], 'Fallback')).toBe('Fallback');
    expect(deriveTitle(null, '')).toBe(DEFAULT_TITLE);
  });
});

describe('normalizeConversations', () => {
  it('returns [] for non-array input', () => {
    expect(normalizeConversations(null)).toEqual([]);
    expect(normalizeConversations({})).toEqual([]);
    expect(normalizeConversations('nope')).toEqual([]);
  });

  it('drops invalid entries and sanitizes messages', () => {
    const result = normalizeConversations([
      null,
      'string',
      42,
      { title: 'no id' },
      {
        id: 'a',
        title: 'Valid',
        createdAt: 10,
        updatedAt: 20,
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'system', content: 'drop' },
          { role: 'user', content: '   ' },
          { role: 'assistant', content: 42 },
          { role: 'AI', content: 'ok' },
        ],
      },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: 'a',
      title: 'Valid',
      createdAt: 10,
      updatedAt: 20,
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'ok' },
      ],
    });
  });

  it('derives a missing title and fills timestamp fallbacks', () => {
    const [conversation] = normalizeConversations([
      { id: 'a', messages: [{ role: 'user', content: 'hello' }], updatedAt: 50 },
    ]);
    expect(conversation.title).toBe('hello');
    expect(conversation.createdAt).toBe(50);
    expect(conversation.updatedAt).toBe(50);
  });

  it('dedupes ids keeping the first occurrence', () => {
    const result = normalizeConversations([
      { id: 'dup', title: 'First', createdAt: 1, updatedAt: 10 },
      { id: 'dup', title: 'Second', createdAt: 1, updatedAt: 99 },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].title).toBe('First');
  });

  it('caps each conversation to the last 200 messages', () => {
    const messages = Array.from({ length: 250 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `m${index}`,
    }));
    const [conversation] = normalizeConversations([
      { id: 'long', title: 'Long', messages, updatedAt: 1 },
    ]);
    expect(conversation.messages).toHaveLength(MAX_MESSAGES_PER_CONVERSATION);
    expect(conversation.messages[0].content).toBe('m50');
    expect(conversation.messages[199].content).toBe('m249');
  });

  it('caps total conversations to 100 keeping the most recently updated', () => {
    const raw = Array.from({ length: 120 }, (_, index) => ({
      id: `c${index}`,
      title: `Chat ${index}`,
      createdAt: index,
      updatedAt: index,
    }));
    const result = normalizeConversations(raw);
    expect(result).toHaveLength(MAX_CONVERSATIONS);
    expect(result[0].id).toBe('c119');
    expect(result[99].id).toBe('c20');
    expect(result.some((conversation) => conversation.id === 'c0')).toBe(false);
  });

  it('sorts deterministically by updatedAt desc with createdAt/id tie-breaks', () => {
    const result = normalizeConversations([
      { id: 'b', title: 'B', createdAt: 5, updatedAt: 10 },
      { id: 'a', title: 'A', createdAt: 5, updatedAt: 10 },
      { id: 'c', title: 'C', createdAt: 9, updatedAt: 10 },
      { id: 'd', title: 'D', createdAt: 1, updatedAt: 20 },
    ]);
    expect(result.map((conversation) => conversation.id)).toEqual(['d', 'c', 'a', 'b']);
  });
});

describe('searchConversations', () => {
  const conversations = [
    {
      id: 'a',
      title: 'Budget review',
      messages: [{ role: 'user', content: 'Numbers for Q3' }],
      createdAt: 1,
      updatedAt: 10,
    },
    {
      id: 'b',
      title: 'Trip plan',
      messages: [{ role: 'assistant', content: 'Book the flight' }],
      createdAt: 2,
      updatedAt: 30,
    },
    {
      id: 'c',
      title: 'Notes',
      messages: [{ role: 'user', content: 'Remember the BUDGET' }],
      createdAt: 3,
      updatedAt: 20,
    },
  ];

  it('matches titles case-insensitively and sorts updatedAt desc', () => {
    expect(searchConversations(conversations, 'BUDGET').map((c) => c.id)).toEqual(['c', 'a']);
  });

  it('matches message content', () => {
    expect(searchConversations(conversations, 'flight').map((c) => c.id)).toEqual(['b']);
  });

  it('returns all conversations sorted for blank queries', () => {
    expect(searchConversations(conversations, '   ').map((c) => c.id)).toEqual(['b', 'c', 'a']);
  });

  it('returns [] for no matches or invalid input without mutating input', () => {
    const before = conversations.map((conversation) => conversation.id);
    expect(searchConversations(conversations, 'zzz')).toEqual([]);
    expect(searchConversations(null, 'x')).toEqual([]);
    expect(conversations.map((conversation) => conversation.id)).toEqual(before);
  });
});

describe('upsertConversation', () => {
  it('prepends a new conversation and sorts updatedAt desc without mutating', () => {
    const original = [
      { id: 'a', title: 'A', messages: [], createdAt: 1, updatedAt: 10 },
      { id: 'b', title: 'B', messages: [], createdAt: 1, updatedAt: 20 },
    ];
    const snapshot = JSON.parse(JSON.stringify(original));
    const added = { id: 'c', title: 'C', messages: [], createdAt: 30, updatedAt: 30 };
    const result = upsertConversation(original, added);
    expect(result).not.toBe(original);
    expect(result.map((conversation) => conversation.id)).toEqual(['c', 'b', 'a']);
    expect(original).toEqual(snapshot);
    expect(added).toEqual({ id: 'c', title: 'C', messages: [], createdAt: 30, updatedAt: 30 });
  });

  it('replaces an existing conversation by id', () => {
    const original = [{ id: 'a', title: 'Old', messages: [], createdAt: 1, updatedAt: 10 }];
    const updated = { id: 'a', title: 'New', messages: [], createdAt: 1, updatedAt: 50 };
    const result = upsertConversation(original, updated);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe(updated);
    expect(original[0].title).toBe('Old');
  });

  it('returns a sorted copy for invalid conversations or non-array input', () => {
    expect(upsertConversation(null, null)).toEqual([]);
    const original = [
      { id: 'a', updatedAt: 1 },
      { id: 'b', updatedAt: 5 },
    ];
    const result = upsertConversation(original, { title: 'no id' });
    expect(result.map((conversation) => conversation.id)).toEqual(['b', 'a']);
    expect(result).not.toBe(original);
  });
});

describe('deleteConversation', () => {
  it('removes the matching id and returns a new array', () => {
    const original = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const result = deleteConversation(original, 'b');
    expect(result.map((conversation) => conversation.id)).toEqual(['a', 'c']);
    expect(result).not.toBe(original);
    expect(original).toHaveLength(3);
    expect(deleteConversation(original, 'missing')).toEqual(original);
    expect(deleteConversation(null, 'x')).toEqual([]);
  });
});

describe('renameConversation', () => {
  it('trims and updates the matching conversation without mutating input', () => {
    const original = [{ id: 'a', title: 'Old', messages: [] }];
    const result = renameConversation(original, 'a', '  Renamed chat  ');
    expect(result).toHaveLength(1);
    expect(result[0].title).toBe('Renamed chat');
    expect(result[0]).not.toBe(original[0]);
    expect(original[0].title).toBe('Old');
  });

  it('ignores blank titles and unknown ids while still returning a new array', () => {
    const original = [{ id: 'a', title: 'Old' }];
    const blank = renameConversation(original, 'a', '   ');
    expect(blank).not.toBe(original);
    expect(blank).toEqual(original);
    expect(renameConversation(original, 'missing', 'New')).toEqual(original);
    expect(renameConversation(original, 'a', 'New')).not.toBe(original);
    expect(renameConversation(null, 'a', 'New')).toEqual([]);
  });
});

describe('serializeConversations', () => {
  it('returns JSON-safe normalized copies decoupled from live objects', () => {
    const live = [
      {
        id: 'a',
        title: '  Chat  ',
        createdAt: 1,
        updatedAt: 9,
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: 'yo' },
        ],
      },
    ];
    const snapshot = serializeConversations(live);
    expect(snapshot).toEqual([
      {
        id: 'a',
        title: 'Chat',
        createdAt: 1,
        updatedAt: 9,
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: 'yo' },
        ],
      },
    ]);
    live[0].messages[0].content = 'changed';
    expect(snapshot[0].messages[0].content).toBe('hi');
    expect(() => JSON.stringify(snapshot)).not.toThrow();
  });

  it('drops invalid entries and normalizes the rest', () => {
    const snapshot = serializeConversations([
      { id: 'b', title: 'B', createdAt: 1, updatedAt: 2, messages: [] },
      null,
      { title: 'no id' },
    ]);
    expect(snapshot.map((conversation) => conversation.id)).toEqual(['b']);
  });
});

describe('parseConversationsJson', () => {
  it('parses and normalizes valid JSON arrays', () => {
    const parsed = parseConversationsJson(
      JSON.stringify([{ id: 'a', title: 'A', createdAt: 1, updatedAt: 2, messages: [] }])
    );
    expect(parsed).toEqual([{ id: 'a', title: 'A', createdAt: 1, updatedAt: 2, messages: [] }]);
  });

  it('returns [] for invalid JSON, empty input and non-array payloads', () => {
    expect(parseConversationsJson('{oops')).toEqual([]);
    expect(parseConversationsJson('')).toEqual([]);
    expect(parseConversationsJson(null)).toEqual([]);
    expect(parseConversationsJson('{"conversations":[]}')).toEqual([]);
    expect(parseConversationsJson('[null, 42, {"title":"x"}]')).toEqual([]);
  });

  it('accepts an already-parsed array', () => {
    expect(parseConversationsJson([{ id: 'z', title: 'Z', createdAt: 1, updatedAt: 1 }])).toEqual([
      { id: 'z', title: 'Z', messages: [], createdAt: 1, updatedAt: 1 },
    ]);
  });
});

describe('attachments and folder persistence', () => {
  const PNG_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
  const attachment = {
    id: 'a1',
    name: 'photo.png',
    mime: 'image/png',
    size: 12,
    dataUrl: PNG_URL,
  };

  it('keeps valid attachments on persisted messages and drops invalid ones', () => {
    const [conversation] = normalizeConversations([
      {
        id: 'img',
        messages: [
          { role: 'user', content: 'look', attachments: [attachment] },
          { role: 'user', content: '', attachments: [{ name: 'bad.svg', dataUrl: 'data:image/svg+xml;base64,AAAA' }] },
          { role: 'assistant', content: 'seen' },
        ],
        createdAt: 10,
        updatedAt: 20,
        folder: '/tmp/notes',
      },
    ]);
    expect(conversation.messages).toHaveLength(2);
    expect(conversation.messages[0].attachments).toEqual([expect.objectContaining({ name: 'photo.png' })]);
    expect(conversation.messages[1]).toEqual({ role: 'assistant', content: 'seen' });
    expect(conversation.folder).toBe('/tmp/notes');
  });

  it('keeps folder and attachments through serialization round-trips', () => {
    const created = createConversation({
      id: 'c1',
      folder: '/tmp/notes',
      messages: [{ role: 'user', content: 'look', attachments: [attachment] }],
      now: 100,
    });
    expect(created.folder).toBe('/tmp/notes');
    const snapshot = serializeConversations([created]);
    expect(snapshot[0].folder).toBe('/tmp/notes');
    expect(snapshot[0].messages[0].attachments[0].name).toBe('photo.png');
    const restored = normalizeConversations(JSON.parse(JSON.stringify(snapshot)));
    expect(restored[0].folder).toBe('/tmp/notes');
    expect(restored[0].messages[0].attachments[0].dataUrl).toBe(PNG_URL);
  });

  it('derives a title from an image-only message and searches attachment names', () => {
    const created = createConversation({
      messages: [{ role: 'user', content: '', attachments: [{ ...attachment, name: 'site-plan.png' }] }],
      now: 5,
    });
    expect(created.title).toBe('Image: site-plan.png');
    expect(searchConversations([created], 'site-plan')).toHaveLength(1);
    expect(searchConversations([created], 'unrelated')).toHaveLength(0);
  });

  it('omits the folder key when no folder is attached (existing shape unchanged)', () => {
    const created = createConversation({ id: 'plain', now: 1 });
    expect(created).toEqual({
      id: 'plain',
      title: DEFAULT_TITLE,
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    });
  });
});

describe('conversation compacted summary', () => {
  const {
    normalizeConversations,
    serializeConversations,
    createConversation,
  } = require('../src/plugins/built-in/ai-assistant/conversations');

  test('preserves summary through normalization and serialization', () => {
    const conv = createConversation({ id: 'c1', summary: '  Key decisions  ', now: 100 });
    expect(conv.summary).toBe('Key decisions');
    const normalized = normalizeConversations([
      { id: 'c1', title: 't', messages: [], summary: 'Key decisions', createdAt: 1, updatedAt: 2 },
    ]);
    expect(normalized[0].summary).toBe('Key decisions');
    const serialized = serializeConversations(normalized);
    expect(serialized[0].summary).toBe('Key decisions');
    expect(serializeConversations([{ id: 'c2', title: 't', messages: [], createdAt: 1, updatedAt: 2 }])[0].summary).toBeUndefined();
  });
});

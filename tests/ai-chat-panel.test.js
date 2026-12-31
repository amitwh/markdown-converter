/** @jest-environment jsdom */

/**
 * AI Assistant chat panel tests: the original single-session behaviour plus
 * persistent multi-conversation support (load/save adapters, switching, new,
 * rename, delete, search, title derivation, error handling and setup notice).
 */

const {
  renderChatPanel,
  NEW_CHAT_OPTION,
} = require('../src/plugins/built-in/ai-assistant/chat-panel');
const { DEFAULT_TITLE } = require('../src/plugins/built-in/ai-assistant/conversations');

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function makeDeps(overrides = {}) {
  return {
    complete: jest.fn(async () => ({ content: 'Assistant reply' })),
    insertAtCursor: jest.fn(),
    getSelection: jest.fn(() => ''),
    statusInfo: { provider: 'lmstudio', model: 'local-model', configured: true },
    onOpenSettings: jest.fn(),
    ...overrides,
  };
}

function mount(deps) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const api = renderChatPanel(container, deps);
  return { container, api };
}

function sendMessage(container, text) {
  container.querySelector('[data-role="input"]').value = text;
  container.querySelector('[data-role="send"]').click();
}

function conversationOptions(container) {
  return Array.from(container.querySelectorAll('[data-role="conversation-select"] option'));
}

function optionValues(container) {
  return conversationOptions(container).map((option) => option.value);
}

function optionFor(container, id) {
  return conversationOptions(container).find((option) => option.value === id);
}

function lastSaved(saveMock) {
  return saveMock.mock.calls[saveMock.mock.calls.length - 1][0];
}

function makeConversation(id, title, overrides = {}) {
  return {
    id,
    title,
    messages: [],
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('AI chat panel — single session without persistence', () => {
  test('renders the existing markup and works as an in-memory chat', async () => {
    const deps = makeDeps();
    const { container, api } = mount(deps);

    expect(container.querySelector('[data-role="badge"]').textContent).toBe(
      'lmstudio · local-model'
    );
    for (const role of [
      'settings',
      'messages',
      'input',
      'send',
      'insert-last',
      'use-selection',
      'clear',
    ]) {
      expect(container.querySelector(`[data-role="${role}"]`)).not.toBeNull();
    }
    expect(api.updateStatus).toEqual(expect.any(Function));
    expect(api.renderBadge).toEqual(expect.any(Function));
    expect(optionValues(container)).toEqual([NEW_CHAT_OPTION, expect.any(String)]);

    sendMessage(container, 'Hello');
    await flush();
    await flush();

    let messages = container.querySelector('[data-role="messages"]').textContent;
    expect(messages).toContain('Hello');
    expect(messages).toContain('Assistant reply');
    expect(deps.complete).toHaveBeenCalledWith({
      messages: [{ role: 'user', content: 'Hello' }],
    });

    container.querySelector('[data-role="insert-last"]').click();
    expect(deps.insertAtCursor).toHaveBeenCalledWith('Assistant reply');

    container.querySelector('[data-role="clear"]').click();
    expect(container.querySelector('[data-role="messages"]').textContent).toBe('');

    sendMessage(container, 'Again');
    await flush();
    await flush();
    messages = container.querySelector('[data-role="messages"]').textContent;
    expect(messages).toContain('Again');
    expect(messages).toContain('Assistant reply');
  });

  test('use selection appends the current selection to the composer', () => {
    const deps = makeDeps({ getSelection: jest.fn(() => 'quoted text') });
    const { container } = mount(deps);
    const input = container.querySelector('[data-role="input"]');
    input.value = 'Draft';

    container.querySelector('[data-role="use-selection"]').click();
    expect(input.value).toBe('Draft\n\nquoted text');

    container.querySelector('[data-role="use-selection"]').click();
    expect(input.value).toBe('Draft\n\nquoted text\n\nquoted text');
  });

  test('updateStatus refreshes the badge, send gate and setup notice', () => {
    const { container, api } = mount(
      makeDeps({ statusInfo: { provider: '', model: '', configured: false } })
    );
    const badge = container.querySelector('[data-role="badge"]');
    const send = container.querySelector('[data-role="send"]');
    const messages = container.querySelector('[data-role="messages"]');

    expect(badge.textContent).toBe('Not configured');
    expect(send.disabled).toBe(true);
    expect(messages.textContent).toContain('Set up a provider first');

    api.updateStatus({ provider: 'openai', model: 'gpt-4o-mini', configured: true });
    expect(badge.textContent).toBe('openai · gpt-4o-mini');
    expect(send.disabled).toBe(false);
    expect(messages.textContent).toBe('');

    api.updateStatus(null);
    expect(badge.textContent).toBe('Not configured');
    expect(send.disabled).toBe(true);
    expect(messages.textContent).toContain('Set up a provider first');
  });
});

describe('AI chat panel — persistent multi-conversation support', () => {
  test('loads saved conversations on mount and shows the most recent chat', async () => {
    const older = makeConversation('c-old', 'Older chat', {
      updatedAt: 100,
      createdAt: 100,
      messages: [{ role: 'user', content: 'old question' }],
    });
    const newer = makeConversation('c-new', 'Newer chat', {
      updatedAt: 200,
      createdAt: 200,
      messages: [
        { role: 'user', content: 'new question' },
        { role: 'assistant', content: 'new answer' },
      ],
    });
    const loadConversations = jest.fn(async () => [older, newer]);
    const { container } = mount(makeDeps({ loadConversations }));

    expect(loadConversations).toHaveBeenCalledTimes(1);
    // The synchronous default render happens before the load resolves.
    expect(optionValues(container)).toHaveLength(2);

    await flush();
    expect(optionValues(container)).toEqual([NEW_CHAT_OPTION, 'c-new', 'c-old']);
    const select = container.querySelector('[data-role="conversation-select"]');
    expect(select.value).toBe('c-new');

    const labels = conversationOptions(container).map((option) => option.textContent);
    expect(labels[1]).toContain('Newer chat');
    expect(labels[1]).toMatch(/\d{2}\/\d{2}\/\d{4}/);
    expect(labels[2]).toContain('Older chat');

    const messages = container.querySelector('[data-role="messages"]').textContent;
    expect(messages).toContain('new question');
    expect(messages).toContain('new answer');
    expect(messages).not.toContain('old question');
  });

  test('keeps the default conversation when saved data is empty or invalid', async () => {
    const loadConversations = jest.fn(async () => [{ title: 'no id' }, null, 42]);
    const { container } = mount(makeDeps({ loadConversations }));
    await flush();
    const values = optionValues(container);
    expect(values).toHaveLength(2);
    expect(values[0]).toBe(NEW_CHAT_OPTION);
    expect(values[1]).not.toBe(NEW_CHAT_OPTION);
  });

  test('persists new messages to the active saved conversation', async () => {
    const first = makeConversation('c1', 'First', {
      updatedAt: 200,
      messages: [{ role: 'user', content: 'Earlier' }],
    });
    const second = makeConversation('c2', 'Second', { updatedAt: 100 });
    const saveConversations = jest.fn();
    const { container } = mount(
      makeDeps({
        loadConversations: jest.fn(async () => [first, second]),
        saveConversations,
      })
    );
    await flush();

    sendMessage(container, 'Follow up');
    await flush();
    await flush();

    expect(saveConversations).toHaveBeenCalled();
    const saved = lastSaved(saveConversations);
    const active = saved.find((conversation) => conversation.id === 'c1');
    expect(active.messages.map((message) => message.content)).toEqual([
      'Earlier',
      'Follow up',
      'Assistant reply',
    ]);
    expect(active.updatedAt).toBeGreaterThan(200);
    expect(saved.find((conversation) => conversation.id === 'c2')).toBeDefined();
  });

  test('derives the conversation title from the first user message', async () => {
    const saveConversations = jest.fn();
    const { container } = mount(makeDeps({ saveConversations }));

    sendMessage(container, 'Summarize this annual report please');
    await flush();
    await flush();

    const saved = lastSaved(saveConversations);
    expect(saved).toHaveLength(1);
    expect(saved[0].title).toBe('Summarize this annual report please');
    const activeId = container.querySelector('[data-role="conversation-select"]').value;
    expect(optionFor(container, activeId).textContent).toContain(
      'Summarize this annual report please'
    );
  });

  test('new chat creates a fresh conversation and switching restores prior messages', async () => {
    const saveConversations = jest.fn();
    const complete = jest.fn(async ({ messages }) => ({
      content:
        messages[messages.length - 1].content === 'First question'
          ? 'First answer'
          : 'Second answer',
    }));
    const { container } = mount(makeDeps({ complete, saveConversations }));
    const select = container.querySelector('[data-role="conversation-select"]');

    sendMessage(container, 'First question');
    await flush();
    await flush();
    const firstId = select.value;
    expect(container.querySelector('[data-role="messages"]').textContent).toContain('First answer');

    container.querySelector('[data-role="new-chat"]').click();
    const secondId = select.value;
    expect(secondId).not.toBe(firstId);
    expect(optionValues(container)).toHaveLength(3);
    expect(container.querySelector('[data-role="messages"]').textContent).toBe('');

    sendMessage(container, 'Second question');
    await flush();
    await flush();
    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'Second question'
    );

    select.value = firstId;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const restored = container.querySelector('[data-role="messages"]').textContent;
    expect(restored).toContain('First question');
    expect(restored).toContain('First answer');
    expect(restored).not.toContain('Second question');

    select.value = secondId;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const secondView = container.querySelector('[data-role="messages"]').textContent;
    expect(secondView).toContain('Second question');
    expect(secondView).not.toContain('First answer');

    const saved = lastSaved(saveConversations);
    expect(saved).toHaveLength(2);
    expect(saved.find((c) => c.id === firstId).messages.map((m) => m.content)).toEqual([
      'First question',
      'First answer',
    ]);
    expect(saved.find((c) => c.id === secondId).messages.map((m) => m.content)).toEqual([
      'Second question',
      'Second answer',
    ]);
  });

  test('selecting the New chat option creates another conversation', () => {
    const saveConversations = jest.fn();
    const { container } = mount(makeDeps({ saveConversations }));
    const select = container.querySelector('[data-role="conversation-select"]');
    const initialId = select.value;

    select.value = NEW_CHAT_OPTION;
    select.dispatchEvent(new Event('change', { bubbles: true }));

    expect(select.value).not.toBe(initialId);
    expect(select.value).not.toBe(NEW_CHAT_OPTION);
    expect(optionValues(container)).toHaveLength(3);
    expect(lastSaved(saveConversations)).toHaveLength(2);
  });

  test('delete removes the active conversation and selects the next recent chat', async () => {
    const first = makeConversation('c1', 'Recent', {
      updatedAt: 200,
      messages: [{ role: 'user', content: 'recent message' }],
    });
    const second = makeConversation('c2', 'Older', {
      updatedAt: 100,
      messages: [{ role: 'user', content: 'older message' }],
    });
    const saveConversations = jest.fn();
    const { container } = mount(
      makeDeps({
        loadConversations: jest.fn(async () => [first, second]),
        saveConversations,
      })
    );
    await flush();
    const select = container.querySelector('[data-role="conversation-select"]');
    expect(select.value).toBe('c1');

    container.querySelector('[data-role="delete-chat"]').click();
    expect(select.value).toBe('c2');
    expect(optionValues(container)).toEqual([NEW_CHAT_OPTION, 'c2']);
    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'older message'
    );
    expect(lastSaved(saveConversations).map((c) => c.id)).toEqual(['c2']);

    container.querySelector('[data-role="delete-chat"]').click();
    const values = optionValues(container);
    expect(values).toHaveLength(2);
    expect(values[0]).toBe(NEW_CHAT_OPTION);
    const fresh = lastSaved(saveConversations);
    expect(fresh).toHaveLength(1);
    expect(fresh[0].messages).toEqual([]);
    expect(fresh[0].title).toBe(DEFAULT_TITLE);
    expect(values[1]).toBe(fresh[0].id);
  });

  test('rename updates the conversation title inline and persists on Enter', async () => {
    const first = makeConversation('c1', 'Old name', { updatedAt: 200 });
    const saveConversations = jest.fn();
    const { container } = mount(
      makeDeps({
        loadConversations: jest.fn(async () => [first]),
        saveConversations,
      })
    );
    await flush();
    const renameRow = container.querySelector('[data-role="rename-row"]');
    expect(renameRow.classList.contains('hidden')).toBe(true);
    expect(renameRow.hidden).toBe(true);

    container.querySelector('[data-role="rename-chat"]').click();
    expect(renameRow.classList.contains('hidden')).toBe(false);
    expect(renameRow.hidden).toBe(false);
    const input = container.querySelector('[data-role="rename-input"]');
    expect(input.value).toBe('Old name');

    input.value = '  Renamed chat  ';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(renameRow.classList.contains('hidden')).toBe(true);
    expect(renameRow.hidden).toBe(true);
    expect(optionFor(container, 'c1').textContent).toContain('Renamed chat');
    expect(lastSaved(saveConversations).find((c) => c.id === 'c1').title).toBe('Renamed chat');
  });

  test('rename Escape cancels and blank titles are ignored', async () => {
    const first = makeConversation('c1', 'Keep me', { updatedAt: 200 });
    const saveConversations = jest.fn();
    const { container } = mount(
      makeDeps({
        loadConversations: jest.fn(async () => [first]),
        saveConversations,
      })
    );
    await flush();
    const renameRow = container.querySelector('[data-role="rename-row"]');
    const input = container.querySelector('[data-role="rename-input"]');

    container.querySelector('[data-role="rename-chat"]').click();
    input.value = 'Discard me';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(renameRow.hidden).toBe(true);
    expect(optionFor(container, 'c1').textContent).toContain('Keep me');
    expect(saveConversations).not.toHaveBeenCalled();

    container.querySelector('[data-role="rename-chat"]').click();
    input.value = '   ';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(renameRow.hidden).toBe(true);
    expect(optionFor(container, 'c1').textContent).toContain('Keep me');
    expect(saveConversations).not.toHaveBeenCalled();
  });

  test('rename Save and Cancel buttons control the inline editor', async () => {
    const first = makeConversation('c1', 'Old name', { updatedAt: 200 });
    const saveConversations = jest.fn();
    const { container } = mount(
      makeDeps({
        loadConversations: jest.fn(async () => [first]),
        saveConversations,
      })
    );
    await flush();
    const renameRow = container.querySelector('[data-role="rename-row"]');
    const input = container.querySelector('[data-role="rename-input"]');

    container.querySelector('[data-role="rename-chat"]').click();
    input.value = 'Via button';
    container.querySelector('[data-role="rename-save"]').click();
    expect(renameRow.hidden).toBe(true);
    expect(optionFor(container, 'c1').textContent).toContain('Via button');
    expect(lastSaved(saveConversations).find((c) => c.id === 'c1').title).toBe('Via button');

    container.querySelector('[data-role="rename-chat"]').click();
    input.value = 'Abandoned';
    container.querySelector('[data-role="rename-cancel"]').click();
    expect(renameRow.hidden).toBe(true);
    expect(optionFor(container, 'c1').textContent).toContain('Via button');
  });

  test('search filters conversation options by title and message content, keeping the active chat', async () => {
    const conversations = [
      makeConversation('c1', 'Alpha plan', {
        updatedAt: 300,
        messages: [{ role: 'user', content: 'first chat' }],
      }),
      makeConversation('c2', 'Beta notes', {
        updatedAt: 200,
        messages: [{ role: 'assistant', content: 'remember gamma' }],
      }),
      makeConversation('c3', 'Delta log', {
        updatedAt: 100,
        messages: [{ role: 'user', content: 'alpha mention inside' }],
      }),
    ];
    const { container } = mount(
      makeDeps({ loadConversations: jest.fn(async () => conversations) })
    );
    await flush();
    const search = container.querySelector('[data-role="conversation-search"]');

    search.value = 'alpha';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(optionValues(container)).toEqual([NEW_CHAT_OPTION, 'c1', 'c3']);

    search.value = 'gamma';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    // c1 stays visible because it is the active conversation.
    expect(optionValues(container)).toEqual([NEW_CHAT_OPTION, 'c1', 'c2']);

    search.value = 'zzz';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(optionValues(container)).toEqual([NEW_CHAT_OPTION, 'c1']);

    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(optionValues(container)).toEqual([NEW_CHAT_OPTION, 'c1', 'c2', 'c3']);
  });

  test('send errors are shown but never persisted as conversation messages', async () => {
    const saveConversations = jest.fn();
    const complete = jest.fn(async () => {
      throw new Error('Provider exploded');
    });
    const { container } = mount(makeDeps({ complete, saveConversations }));

    sendMessage(container, 'Hello');
    await flush();
    await flush();

    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'Error: Provider exploded'
    );
    expect(saveConversations).toHaveBeenCalled();
    const saved = lastSaved(saveConversations);
    expect(saved[0].messages).toEqual([{ role: 'user', content: 'Hello' }]);
    expect(JSON.stringify(saved)).not.toContain('Provider exploded');
  });

  test('clear chat empties the active conversation and persists the reset', async () => {
    const first = makeConversation('c1', 'Existing chat', {
      updatedAt: 200,
      messages: [
        { role: 'user', content: 'question' },
        { role: 'assistant', content: 'answer' },
      ],
    });
    const saveConversations = jest.fn();
    const { container } = mount(
      makeDeps({
        loadConversations: jest.fn(async () => [first]),
        saveConversations,
      })
    );
    await flush();

    container.querySelector('[data-role="clear"]').click();
    expect(container.querySelector('[data-role="messages"]').textContent).toBe('');
    expect(optionValues(container)).toEqual([NEW_CHAT_OPTION, 'c1']);
    const saved = lastSaved(saveConversations);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: 'c1', title: DEFAULT_TITLE, messages: [] });
  });

  test('shows the setup notice only for an empty unconfigured chat and never persists it', async () => {
    const savedChat = makeConversation('c1', 'Saved chat', {
      updatedAt: 200,
      messages: [{ role: 'user', content: 'Saved message' }],
    });
    const saveConversations = jest.fn();
    const { container } = mount(
      makeDeps({
        statusInfo: { provider: '', model: '', configured: false },
        loadConversations: jest.fn(async () => [savedChat]),
        saveConversations,
      })
    );

    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'Set up a provider first'
    );
    expect(container.querySelector('[data-role="send"]').disabled).toBe(true);

    await flush();
    const loadedText = container.querySelector('[data-role="messages"]').textContent;
    expect(loadedText).toContain('Saved message');
    expect(loadedText).not.toContain('Set up a provider first');

    container.querySelector('[data-role="new-chat"]').click();
    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'Set up a provider first'
    );
    const saved = lastSaved(saveConversations);
    const freshId = container.querySelector('[data-role="conversation-select"]').value;
    const fresh = saved.find((conversation) => conversation.id === freshId);
    expect(fresh.messages).toEqual([]);
    expect(JSON.stringify(saved)).not.toContain('Set up a provider first');
  });

  test('survives failing load and save adapters without unhandled rejections', async () => {
    const loadConversations = jest.fn(async () => {
      throw new Error('load failed');
    });
    const saveConversations = jest.fn(async () => {
      throw new Error('save failed');
    });
    const { container } = mount(makeDeps({ loadConversations, saveConversations }));
    await flush();
    expect(container.querySelector('[data-role="badge"]').textContent).toBe(
      'lmstudio · local-model'
    );

    sendMessage(container, 'Still works');
    await flush();
    await flush();
    expect(saveConversations).toHaveBeenCalled();
    const messages = container.querySelector('[data-role="messages"]').textContent;
    expect(messages).toContain('Still works');
    expect(messages).toContain('Assistant reply');
  });

  test('a reply in flight is stored in its originating conversation while another is viewed', async () => {
    const first = makeConversation('c1', 'First', {
      updatedAt: 200,
      messages: [{ role: 'user', content: 'start in first' }],
    });
    const second = makeConversation('c2', 'Second', {
      updatedAt: 100,
      messages: [{ role: 'user', content: 'start in second' }],
    });
    let resolveComplete;
    const complete = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveComplete = resolve;
        })
    );
    const saveConversations = jest.fn();
    const { container } = mount(
      makeDeps({
        complete,
        loadConversations: jest.fn(async () => [first, second]),
        saveConversations,
      })
    );
    await flush();
    const select = container.querySelector('[data-role="conversation-select"]');
    expect(select.value).toBe('c1');

    sendMessage(container, 'Pending question');
    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'Pending question'
    );
    expect(container.querySelector('[data-role="messages"] [data-role="busy"]')).not.toBeNull();

    select.value = 'c2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const secondView = container.querySelector('[data-role="messages"]').textContent;
    expect(secondView).toContain('start in second');
    expect(secondView).not.toContain('Pending question');
    expect(container.querySelector('[data-role="messages"] [data-role="busy"]')).toBeNull();

    resolveComplete({ content: 'Late reply' });
    await flush();
    await flush();
    expect(container.querySelector('[data-role="messages"]').textContent).not.toContain(
      'Late reply'
    );
    expect(container.querySelector('[data-role="messages"] [data-role="busy"]')).toBeNull();

    select.value = 'c1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const firstView = container.querySelector('[data-role="messages"]').textContent;
    expect(firstView).toContain('Pending question');
    expect(firstView).toContain('Late reply');

    const saved = lastSaved(saveConversations);
    expect(saved.find((c) => c.id === 'c1').messages.map((m) => m.content)).toEqual([
      'start in first',
      'Pending question',
      'Late reply',
    ]);
    expect(saved.find((c) => c.id === 'c2').messages.map((m) => m.content)).toEqual([
      'start in second',
    ]);
  });

  test('insert last reply follows the active conversation after switching', async () => {
    const first = makeConversation('c1', 'First', {
      updatedAt: 200,
      messages: [{ role: 'assistant', content: 'First reply' }],
    });
    const second = makeConversation('c2', 'Second', {
      updatedAt: 100,
      messages: [{ role: 'assistant', content: 'Second reply' }],
    });
    const deps = makeDeps({ loadConversations: jest.fn(async () => [first, second]) });
    const { container } = mount(deps);
    await flush();
    const select = container.querySelector('[data-role="conversation-select"]');

    container.querySelector('[data-role="insert-last"]').click();
    expect(deps.insertAtCursor).toHaveBeenLastCalledWith('First reply');

    select.value = 'c2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    container.querySelector('[data-role="insert-last"]').click();
    expect(deps.insertAtCursor).toHaveBeenLastCalledWith('Second reply');
  });
});

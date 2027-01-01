/** @jest-environment jsdom */

/**
 * AI Assistant chat action tests: message action buttons (copy, regenerate,
 * edit-and-resend), status feedback, persistence, context parity, busy guards
 * and stale-response cancellation when switching conversations.
 */

const { renderChatPanel } = require('../src/plugins/built-in/ai-assistant/chat-panel');
const { DEFAULT_TITLE } = require('../src/plugins/built-in/ai-assistant/conversations');

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const settle = async () => {
  await flush();
  await flush();
  await flush();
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

function lastSaved(saveMock) {
  return saveMock.mock.calls[saveMock.mock.calls.length - 1][0];
}

function messagesEl(container) {
  return container.querySelector('[data-role="messages"]');
}

function messagesText(container) {
  return messagesEl(container).textContent;
}

function chatStatusEl(container) {
  return container.querySelector('[data-role="chat-status"]');
}

function actionButton(container, index, action) {
  return container.querySelector(
    `[data-role="message"][data-index="${index}"] [data-action="${action}"]`
  );
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setClipboard(writeText) {
  Object.defineProperty(navigator, 'clipboard', {
    value: writeText ? { writeText } : undefined,
    configurable: true,
    writable: true,
  });
}

async function mountWithConversation(messages, depsOverrides = {}) {
  const conversation = makeConversation('c1', DEFAULT_TITLE, {
    updatedAt: 200,
    messages,
  });
  const deps = makeDeps({
    loadConversations: jest.fn(async () => [conversation]),
    ...depsOverrides,
  });
  const mounted = mount(deps);
  await flush();
  return { ...mounted, deps, conversation };
}

afterEach(() => {
  delete navigator.clipboard;
  document.body.innerHTML = '';
});

describe('AI chat — message action buttons', () => {
  test('persisted assistant replies get Copy/Regenerate and user messages get Edit', async () => {
    const { container } = await mountWithConversation([
      { role: 'user', content: 'A question' },
      { role: 'assistant', content: 'An answer' },
    ]);

    const userItem = container.querySelector('[data-role="message"][data-index="0"]');
    const assistantItem = container.querySelector('[data-role="message"][data-index="1"]');

    expect(userItem.querySelectorAll('[data-action]')).toHaveLength(1);
    expect(userItem.querySelector('[data-action="edit"]').textContent).toBe('Edit');
    expect(userItem.querySelector('[data-action="copy"]')).toBeNull();

    const assistantActions = Array.from(assistantItem.querySelectorAll('[data-action]'));
    expect(assistantActions.map((button) => button.dataset.action)).toEqual(['copy', 'regenerate']);
    expect(assistantActions.map((button) => button.textContent)).toEqual(['Copy', 'Regenerate']);
    expect(assistantItem.querySelector('[data-action="edit"]')).toBeNull();
  });

  test('live assistant replies also gain action buttons after a send', async () => {
    const { container } = mount(makeDeps());

    sendMessage(container, 'Hello');
    await settle();

    const assistantItem = container.querySelector('[data-role="message"][data-index="1"]');
    expect(assistantItem).not.toBeNull();
    expect(assistantItem.textContent).toContain('Assistant reply');
    expect(assistantItem.querySelector('[data-action="copy"]')).not.toBeNull();
    expect(assistantItem.querySelector('[data-action="regenerate"]')).not.toBeNull();
  });

  test('action buttons are absent from the setup notice', () => {
    const { container } = mount(
      makeDeps({ statusInfo: { provider: '', model: '', configured: false } })
    );

    expect(messagesText(container)).toContain('Set up a provider first');
    expect(messagesEl(container).querySelectorAll('[data-action]')).toHaveLength(0);
    expect(messagesEl(container).querySelectorAll('[data-role="message"]')).toHaveLength(0);
  });

  test('action buttons are absent from an error notice', async () => {
    const complete = jest.fn(async () => {
      throw new Error('Provider exploded');
    });
    const { container } = mount(makeDeps({ complete }));

    sendMessage(container, 'Hello');
    await settle();

    const errorItem = Array.from(messagesEl(container).querySelectorAll('.ai-chat-msg')).find(
      (item) => item.textContent.includes('Error: Provider exploded')
    );
    expect(errorItem).toBeDefined();
    expect(errorItem.querySelectorAll('[data-action]')).toHaveLength(0);
    expect(errorItem.dataset.role).toBeUndefined();
    // The user message still has its Edit action.
    expect(actionButton(container, 0, 'edit')).not.toBeNull();
  });
});

describe('AI chat — copy action', () => {
  test('copies the raw assistant reply with deps.copyText and leaves the conversation untouched', async () => {
    const copyText = jest.fn(async () => {});
    const saveConversations = jest.fn();
    const { container, deps } = await mountWithConversation(
      [
        { role: 'user', content: 'Question' },
        { role: 'assistant', content: 'Raw reply text' },
      ],
      { copyText, saveConversations }
    );

    actionButton(container, 1, 'copy').click();
    await settle();

    expect(copyText).toHaveBeenCalledWith('Raw reply text');
    expect(chatStatusEl(container).textContent).toBe('Copied response.');
    expect(chatStatusEl(container).classList.contains('ai-chat-chat-status-error')).toBe(false);
    expect(saveConversations).not.toHaveBeenCalled();
    expect(deps.complete).not.toHaveBeenCalled();
    expect(messagesText(container)).toContain('Raw reply text');
  });

  test('falls back to navigator.clipboard.writeText when copyText is not provided', async () => {
    const writeText = jest.fn(async () => {});
    setClipboard(writeText);
    const { container } = await mountWithConversation([
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'Clipboard reply' },
    ]);

    actionButton(container, 1, 'copy').click();
    await settle();

    expect(writeText).toHaveBeenCalledWith('Clipboard reply');
    expect(chatStatusEl(container).textContent).toBe('Copied response.');
  });

  test('shows Copy unavailable when neither adapter exists', async () => {
    setClipboard(undefined);
    const { container } = await mountWithConversation([
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'Reply' },
    ]);

    actionButton(container, 1, 'copy').click();
    await settle();

    expect(chatStatusEl(container).textContent).toBe('Copy unavailable.');
    expect(chatStatusEl(container).classList.contains('ai-chat-chat-status-error')).toBe(true);
  });

  test('reports copy failures in the chat status without altering the conversation', async () => {
    const copyText = jest.fn(async () => {
      throw new Error('clipboard denied');
    });
    const saveConversations = jest.fn();
    const { container } = await mountWithConversation(
      [
        { role: 'user', content: 'Question' },
        { role: 'assistant', content: 'Raw reply' },
      ],
      { copyText, saveConversations }
    );

    actionButton(container, 1, 'copy').click();
    await settle();

    expect(chatStatusEl(container).textContent).toBe('Copy failed: clipboard denied');
    expect(chatStatusEl(container).classList.contains('ai-chat-chat-status-error')).toBe(true);
    expect(saveConversations).not.toHaveBeenCalled();
    expect(messagesText(container)).toContain('Raw reply');
  });

  test('copy still works while a send request is in flight', async () => {
    const copyText = jest.fn(async () => {});
    let pending;
    const complete = jest.fn(() => {
      pending = deferred();
      return pending.promise;
    });
    const { container } = await mountWithConversation(
      [
        { role: 'user', content: 'Earlier' },
        { role: 'assistant', content: 'Existing reply' },
      ],
      { copyText, complete }
    );

    sendMessage(container, 'Follow up');
    expect(messagesEl(container).querySelector('[data-role="busy"]')).not.toBeNull();

    actionButton(container, 1, 'copy').click();
    await settle();

    expect(copyText).toHaveBeenCalledWith('Existing reply');
    expect(chatStatusEl(container).textContent).toBe('Copied response.');

    pending.resolve({ content: 'Follow-up reply' });
    await settle();
    expect(complete).toHaveBeenCalledTimes(1);
  });
});

describe('AI chat — regenerate action', () => {
  test('removes the old reply, shows a placeholder, sends history and persists the new reply', async () => {
    let pending;
    const complete = jest.fn(() => {
      pending = deferred();
      return pending.promise;
    });
    const saveConversations = jest.fn();
    const { container } = await mountWithConversation(
      [
        { role: 'user', content: 'First question' },
        { role: 'assistant', content: 'Old reply' },
      ],
      { complete, saveConversations }
    );

    actionButton(container, 1, 'regenerate').click();

    expect(messagesText(container)).toContain('Regenerating…');
    expect(messagesText(container)).toContain('First question');
    expect(messagesText(container)).not.toContain('Old reply');
    expect(messagesEl(container).querySelector('[data-role="busy"]').textContent).toBe(
      'Regenerating…'
    );
    // The truncated state is persisted before the request resolves.
    expect(lastSaved(saveConversations)[0].messages).toEqual([
      { role: 'user', content: 'First question' },
    ]);
    expect(complete).toHaveBeenCalledWith({
      messages: [{ role: 'user', content: 'First question' }],
    });

    pending.resolve({ content: 'New reply' });
    await settle();

    expect(messagesText(container)).toContain('New reply');
    expect(messagesText(container)).not.toContain('Old reply');
    expect(messagesEl(container).querySelector('[data-role="busy"]')).toBeNull();
    const newAssistant = container.querySelector('[data-role="message"][data-index="1"]');
    expect(newAssistant.querySelector('[data-action="copy"]')).not.toBeNull();
    expect(newAssistant.querySelector('[data-action="regenerate"]')).not.toBeNull();

    const saved = lastSaved(saveConversations);
    expect(saved).toHaveLength(1);
    expect(saved[0].messages).toEqual([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'New reply' },
    ]);
    expect(saved[0].updatedAt).toBeGreaterThan(200);
    expect(saved[0].title).toBe('First question');
  });

  test('regenerating an earlier reply keeps prior turns and drops later ones', async () => {
    const complete = jest.fn(async () => ({ content: 'Fresh second answer' }));
    const saveConversations = jest.fn();
    const { container } = await mountWithConversation(
      [
        { role: 'user', content: 'One' },
        { role: 'assistant', content: 'Answer one' },
        { role: 'user', content: 'Two' },
        { role: 'assistant', content: 'Answer two' },
        { role: 'user', content: 'Three' },
        { role: 'assistant', content: 'Answer three' },
      ],
      { complete, saveConversations }
    );

    actionButton(container, 3, 'regenerate').click();
    await settle();

    expect(complete).toHaveBeenCalledWith({
      messages: [
        { role: 'user', content: 'One' },
        { role: 'assistant', content: 'Answer one' },
        { role: 'user', content: 'Two' },
      ],
    });
    const text = messagesText(container);
    expect(text).toContain('One');
    expect(text).toContain('Answer one');
    expect(text).toContain('Two');
    expect(text).toContain('Fresh second answer');
    expect(text).not.toContain('Answer two');
    expect(text).not.toContain('Three');
    expect(text).not.toContain('Answer three');

    expect(lastSaved(saveConversations)[0].messages).toEqual([
      { role: 'user', content: 'One' },
      { role: 'assistant', content: 'Answer one' },
      { role: 'user', content: 'Two' },
      { role: 'assistant', content: 'Fresh second answer' },
    ]);
  });

  test('applies document context for regenerate when the toggle is enabled', async () => {
    const doc = {
      path: '/docs/curing.md',
      title: 'Curing guide',
      text: 'Concrete curing requires water.',
    };
    const buildContext = jest.fn(() => ({
      blocks: [{ path: '/docs/curing.md', startLine: 1, text: 'Concrete curing requires water.' }],
      text: '[Source: /docs/curing.md (line 1)]\nConcrete curing requires water.',
      truncated: false,
    }));
    const getDocuments = jest.fn(async () => [doc]);
    const complete = jest.fn(async () => ({ content: 'Contextual answer' }));
    const { container } = await mountWithConversation(
      [
        { role: 'user', content: 'concrete curing' },
        { role: 'assistant', content: 'Old answer' },
      ],
      { getDocuments, buildContext, complete }
    );
    container.querySelector('[data-role="use-context"]').checked = true;

    actionButton(container, 1, 'regenerate').click();
    await settle();

    expect(getDocuments).toHaveBeenCalledTimes(1);
    expect(buildContext).toHaveBeenCalledWith('concrete curing', [doc]);
    const request = complete.mock.calls[0][0];
    expect(request.messages).toEqual([{ role: 'user', content: 'concrete curing' }]);
    expect(request.system).toContain('Use the following document context when answering.');
    expect(request.system).toContain('[Source: /docs/curing.md (line 1)]');
    expect(container.querySelector('[data-role="context-status"]').textContent).toBe(
      'Used 1 context block(s) from 1 document(s)'
    );
    expect(messagesText(container)).toContain('Contextual answer');
  });

  test('skips document context for regenerate when the toggle is off', async () => {
    const getDocuments = jest.fn(async () => [{ path: '/docs/a.md', text: 'secret' }]);
    const complete = jest.fn(async () => ({ content: 'Plain answer' }));
    const { container } = await mountWithConversation(
      [
        { role: 'user', content: 'Question' },
        { role: 'assistant', content: 'Old answer' },
      ],
      { getDocuments, complete }
    );

    actionButton(container, 1, 'regenerate').click();
    await settle();

    expect(getDocuments).not.toHaveBeenCalled();
    expect(complete.mock.calls[0][0]).toEqual({
      messages: [{ role: 'user', content: 'Question' }],
    });
    expect(complete.mock.calls[0][0].system).toBeUndefined();
  });

  test('regenerate errors display an error bubble and persist no bogus assistant message', async () => {
    const complete = jest.fn(async () => {
      throw new Error('Provider exploded');
    });
    const saveConversations = jest.fn();
    const { container } = await mountWithConversation(
      [
        { role: 'user', content: 'Question' },
        { role: 'assistant', content: 'Old reply' },
      ],
      { complete, saveConversations }
    );

    actionButton(container, 1, 'regenerate').click();
    await settle();

    const text = messagesText(container);
    expect(text).toContain('Question');
    expect(text).toContain('Error: Provider exploded');
    expect(text).not.toContain('Old reply');
    expect(messagesEl(container).querySelector('[data-role="busy"]')).toBeNull();

    const errorItem = Array.from(messagesEl(container).querySelectorAll('.ai-chat-msg')).find(
      (item) => item.textContent.includes('Error: Provider exploded')
    );
    expect(errorItem).toBeDefined();
    expect(errorItem.querySelectorAll('[data-action]')).toHaveLength(0);
    expect(errorItem.dataset.role).toBeUndefined();

    const saved = lastSaved(saveConversations);
    expect(saved[0].messages).toEqual([{ role: 'user', content: 'Question' }]);
    expect(JSON.stringify(saved)).not.toContain('Provider exploded');
    expect(JSON.stringify(saved)).not.toContain('Old reply');
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
  });

  test('busy regenerate blocks concurrent sends and regenerates', async () => {
    let pending;
    const complete = jest.fn(() => {
      pending = deferred();
      return pending.promise;
    });
    const { container } = await mountWithConversation(
      [
        { role: 'user', content: 'Question' },
        { role: 'assistant', content: 'Old reply' },
      ],
      { complete }
    );

    actionButton(container, 1, 'regenerate').click();
    expect(messagesEl(container).querySelector('[data-role="busy"]')).not.toBeNull();

    const input = container.querySelector('[data-role="input"]');
    input.value = 'Queued message';
    container.querySelector('[data-role="send"]').click();
    await flush();

    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0][0]).toEqual({
      messages: [{ role: 'user', content: 'Question' }],
    });
    expect(input.value).toBe('Queued message');

    pending.resolve({ content: 'Regenerated reply' });
    await settle();
    expect(messagesText(container)).toContain('Regenerated reply');
    expect(messagesText(container)).not.toContain('Queued message');
  });

  test('switching conversations during regenerate ignores the stale reply', async () => {
    const first = makeConversation('c1', 'First', {
      updatedAt: 200,
      messages: [
        { role: 'user', content: 'First question' },
        { role: 'assistant', content: 'First old' },
      ],
    });
    const second = makeConversation('c2', 'Second', {
      updatedAt: 100,
      messages: [
        { role: 'user', content: 'Second question' },
        { role: 'assistant', content: 'Second answer' },
      ],
    });
    let pending;
    const complete = jest.fn(() => {
      pending = deferred();
      return pending.promise;
    });
    const saveConversations = jest.fn();
    const { container } = mount(
      makeDeps({
        complete,
        saveConversations,
        loadConversations: jest.fn(async () => [first, second]),
      })
    );
    await flush();
    const select = container.querySelector('[data-role="conversation-select"]');
    expect(select.value).toBe('c1');

    actionButton(container, 1, 'regenerate').click();
    expect(messagesText(container)).toContain('Regenerating…');

    select.value = 'c2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(messagesText(container)).toContain('Second answer');

    pending.resolve({ content: 'Stale reply' });
    await settle();

    expect(messagesText(container)).not.toContain('Stale reply');
    expect(messagesText(container)).toContain('Second answer');
    expect(JSON.stringify(saveConversations.mock.calls)).not.toContain('Stale reply');

    select.value = 'c1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(messagesText(container)).not.toContain('Stale reply');
    expect(messagesEl(container).querySelector('[data-role="busy"]')).toBeNull();
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
  });

  test('creating a new chat during regenerate ignores the stale reply', async () => {
    const first = makeConversation('c1', 'First', {
      updatedAt: 200,
      messages: [
        { role: 'user', content: 'First question' },
        { role: 'assistant', content: 'First old' },
      ],
    });
    let pending;
    const complete = jest.fn(() => {
      pending = deferred();
      return pending.promise;
    });
    const saveConversations = jest.fn();
    const { container } = mount(
      makeDeps({
        complete,
        saveConversations,
        loadConversations: jest.fn(async () => [first]),
      })
    );
    await flush();

    actionButton(container, 1, 'regenerate').click();
    container.querySelector('[data-role="new-chat"]').click();
    expect(messagesText(container)).toBe('');

    pending.resolve({ content: 'Stale new-chat reply' });
    await settle();

    expect(messagesText(container)).not.toContain('Stale new-chat reply');
    expect(JSON.stringify(saveConversations.mock.calls)).not.toContain('Stale new-chat reply');

    const select = container.querySelector('[data-role="conversation-select"]');
    select.value = 'c1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(messagesText(container)).not.toContain('Stale new-chat reply');
  });
});

describe('AI chat — edit and resend action', () => {
  test('populates the composer, truncates from the selected user message, persists and resends', async () => {
    const complete = jest.fn(async () => ({ content: 'Edited answer' }));
    const saveConversations = jest.fn();
    const { container } = await mountWithConversation(
      [
        { role: 'user', content: 'First' },
        { role: 'assistant', content: 'First answer' },
        { role: 'user', content: 'Second' },
        { role: 'assistant', content: 'Second answer' },
      ],
      { complete, saveConversations }
    );
    const input = container.querySelector('[data-role="input"]');

    actionButton(container, 2, 'edit').click();

    expect(input.value).toBe('Second');
    expect(chatStatusEl(container).textContent).toBe('Editing message — Send to resend.');
    const text = messagesText(container);
    expect(text).toContain('First');
    expect(text).toContain('First answer');
    expect(text).not.toContain('Second');
    expect(text).not.toContain('Second answer');
    expect(lastSaved(saveConversations)[0].messages).toEqual([
      { role: 'user', content: 'First' },
      { role: 'assistant', content: 'First answer' },
    ]);

    input.value = 'Second edited';
    container.querySelector('[data-role="send"]').click();
    await settle();

    expect(complete).toHaveBeenCalledWith({
      messages: [
        { role: 'user', content: 'First' },
        { role: 'assistant', content: 'First answer' },
        { role: 'user', content: 'Second edited' },
      ],
    });
    expect(lastSaved(saveConversations)[0].messages).toEqual([
      { role: 'user', content: 'First' },
      { role: 'assistant', content: 'First answer' },
      { role: 'user', content: 'Second edited' },
      { role: 'assistant', content: 'Edited answer' },
    ]);
    expect(messagesText(container)).toContain('Edited answer');
  });

  test('editing the first user message removes the whole conversation and keeps the title', async () => {
    const first = makeConversation('c9', 'Custom title', {
      updatedAt: 300,
      messages: [
        { role: 'user', content: 'Original question' },
        { role: 'assistant', content: 'Answer' },
      ],
    });
    const saveConversations = jest.fn();
    const { container } = mount(
      makeDeps({
        saveConversations,
        loadConversations: jest.fn(async () => [first]),
      })
    );
    await flush();

    actionButton(container, 0, 'edit').click();

    expect(container.querySelector('[data-role="input"]').value).toBe('Original question');
    expect(messagesText(container)).toBe('');
    const saved = lastSaved(saveConversations);
    expect(saved[0].title).toBe('Custom title');
    expect(saved[0].messages).toEqual([]);
    expect(saved[0].updatedAt).toBeGreaterThan(300);
  });

  test('edit action is ignored while a regenerate is in flight', async () => {
    let pending;
    const complete = jest.fn(() => {
      pending = deferred();
      return pending.promise;
    });
    const { container } = await mountWithConversation(
      [
        { role: 'user', content: 'Question' },
        { role: 'assistant', content: 'Old reply' },
      ],
      { complete }
    );

    actionButton(container, 1, 'regenerate').click();
    // The assistant message was replaced by the busy placeholder; the user
    // message keeps its Edit button, but clicking it is a no-op while busy.
    expect(actionButton(container, 1, 'regenerate')).toBeNull();
    const input = container.querySelector('[data-role="input"]');
    actionButton(container, 0, 'edit').click();
    expect(input.value).toBe('');
    expect(messagesText(container)).toContain('Question');

    pending.resolve({ content: 'Fresh reply' });
    await settle();
    expect(messagesText(container)).toContain('Fresh reply');
  });
});

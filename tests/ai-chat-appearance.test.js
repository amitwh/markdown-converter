/** @jest-environment jsdom */

/**
 * AI chat panel appearance/affordance tests: the colourful hero markup,
 * Lucide icon placeholders, empty-state welcome card and quick-prompt chips.
 */

const { renderChatPanel } = require('../src/plugins/built-in/ai-assistant/chat-panel');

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

afterEach(() => {
  document.body.innerHTML = '';
});

describe('AI chat panel — visual affordances', () => {
  test('renders Lucide icon placeholders across the panel chrome', () => {
    const { container } = mount(makeDeps());
    const icons = Array.from(container.querySelectorAll('i[data-lucide]')).map((el) =>
      el.getAttribute('data-lucide')
    );
    expect(icons).toEqual(
      expect.arrayContaining([
        'sparkles',
        'settings',
        'plus',
        'pencil',
        'trash-2',
        'search',
        'clipboard-paste',
        'square',
        'send',
        'arrow-down-to-line',
        'eraser',
      ])
    );
  });

  test('shows the welcome card with quick prompts for a configured empty chat', () => {
    const { container } = mount(makeDeps());
    const welcome = container.querySelector('[data-role="welcome"]');
    expect(welcome).not.toBeNull();
    expect(welcome.hidden).toBe(false);
    expect(welcome.classList.contains('hidden')).toBe(false);
    const suggestions = Array.from(container.querySelectorAll('[data-role="suggestion"]'));
    expect(suggestions.length).toBeGreaterThanOrEqual(4);
    expect(suggestions.map((btn) => btn.dataset.prompt)).toEqual(
      expect.arrayContaining(['Summarize this document'])
    );
    // Messages stay empty; the welcome card is a sibling, not a chat message.
    expect(container.querySelector('[data-role="messages"]').textContent).toBe('');
  });

  test('hides the welcome card when no provider is configured', () => {
    const { container } = mount(
      makeDeps({ statusInfo: { provider: '', model: '', configured: false } })
    );
    const welcome = container.querySelector('[data-role="welcome"]');
    expect(welcome.hidden).toBe(true);
    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'Set up a provider first'
    );
  });

  test('clicking a quick prompt fills the composer without sending', () => {
    const deps = makeDeps();
    const { container } = mount(deps);
    const input = container.querySelector('[data-role="input"]');
    container.querySelector('[data-role="suggestion"]').click();
    expect(input.value).toBe('Summarize this document');
    expect(deps.complete).not.toHaveBeenCalled();

    // A second quick prompt appends rather than replacing typed text.
    input.value = 'Please review';
    const second = container.querySelectorAll('[data-role="suggestion"]')[1];
    second.click();
    expect(input.value).toBe('Please review Improve the writing of this document');
  });

  test('hides the welcome card once the conversation has messages', async () => {
    const deps = makeDeps();
    const { container } = mount(deps);
    container.querySelector('[data-role="input"]').value = 'Hello';
    container.querySelector('[data-role="send"]').click();
    await flush();
    await flush();
    const welcome = container.querySelector('[data-role="welcome"]');
    expect(welcome.hidden).toBe(true);
    expect(welcome.classList.contains('hidden')).toBe(true);
  });

  test('Enter sends the message, Shift+Enter inserts a newline, and IME/dialog keys are ignored', async () => {
    const deps = makeDeps();
    const { container } = mount(deps);
    const input = container.querySelector('[data-role="input"]');

    // Shift+Enter must not send (newline stays in composer).
    input.value = 'Line one';
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })
    );
    expect(deps.complete).not.toHaveBeenCalled();
    expect(input.value).toBe('Line one');

    // IME composition Enter must not send.
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
    );
    expect(deps.complete).not.toHaveBeenCalled();

    // Numpad Enter sends and clears the composer.
    input.value = 'Send via numpad';
    const numpadEvent = new KeyboardEvent('keydown', {
      key: 'NumpadEnter',
      keyCode: 13,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(numpadEvent);
    expect(numpadEvent.defaultPrevented).toBe(true);
    expect(deps.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: expect.arrayContaining([
          expect.objectContaining({ role: 'user', content: 'Send via numpad' }),
        ]),
      })
    );
    expect(input.value).toBe('');
    await flush();
    await flush();

    // Plain Enter sends on subsequent messages too.
    deps.complete.mockClear();
    input.value = 'Second message';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    await flush();
    expect(deps.complete).toHaveBeenCalledTimes(1);
  });

  test('Enter on an empty or busy composer does not send', async () => {
    const deps = makeDeps();
    const { container } = mount(deps);
    const input = container.querySelector('[data-role="input"]');

    input.value = '   ';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(deps.complete).not.toHaveBeenCalled();

    let release;
    deps.complete.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    input.value = 'First';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    input.value = 'Second while busy';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(deps.complete).toHaveBeenCalledTimes(1);
    release({ content: 'Done' });
    await flush();
    await flush();
  });

  test('message bubbles carry role avatars and icon-prefixed action buttons', async () => {
    const conversation = {
      id: 'c1',
      title: 'Chat',
      messages: [
        { role: 'user', content: 'A question' },
        { role: 'assistant', content: 'An answer' },
      ],
      createdAt: 100,
      updatedAt: 200,
    };
    const deps = makeDeps({ loadConversations: jest.fn(async () => [conversation]) });
    const { container } = mount(deps);
    await flush();

    const userItem = container.querySelector('[data-role="message"][data-index="0"]');
    const assistantItem = container.querySelector('[data-role="message"][data-index="1"]');
    expect(userItem.querySelector('.ai-chat-msg-avatar i[data-lucide="user"]')).not.toBeNull();
    expect(
      assistantItem.querySelector('.ai-chat-msg-avatar i[data-lucide="sparkles"]')
    ).not.toBeNull();
    expect(userItem.querySelector('.ai-chat-msg-role-label').textContent).toBe('You');
    expect(assistantItem.querySelector('.ai-chat-msg-role-label').textContent).toBe('AI');

    const edit = userItem.querySelector('[data-action="edit"]');
    const copy = assistantItem.querySelector('[data-action="copy"]');
    const regenerate = assistantItem.querySelector('[data-action="regenerate"]');
    expect(edit.querySelector('i[data-lucide="pencil"]')).not.toBeNull();
    expect(copy.querySelector('i[data-lucide="copy"]')).not.toBeNull();
    expect(regenerate.querySelector('i[data-lucide="refresh-cw"]')).not.toBeNull();
    // Visible labels remain exact for assistive tech and existing tests.
    expect(edit.textContent).toBe('Edit');
    expect(copy.textContent).toBe('Copy');
    expect(regenerate.textContent).toBe('Regenerate');
  });
});

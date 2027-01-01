/** @jest-environment jsdom */

/**
 * AI Assistant chat panel — streaming + cancel (Stop) tests.
 *
 * Covers live chunk rendering, finalization/persistence, empty/error handling,
 * Stop cancellation (aborted done/error, partial content, no partial), start
 * failures with and without `deps.complete` fallback, stale/mismatched request
 * filtering, listener cleanup, navigation cancellation and non-streaming
 * compatibility.
 */

const { renderChatPanel } = require('../src/plugins/built-in/ai-assistant/chat-panel');
const { DEFAULT_TITLE } = require('../src/plugins/built-in/ai-assistant/conversations');

const CHUNK = 'ai-assistant:stream-chunk';
const DONE = 'ai-assistant:stream-done';
const ERROR = 'ai-assistant:stream-error';

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const settle = async () => {
  await flush();
  await flush();
  await flush();
};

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

function createStreamHarness(overrides = {}) {
  const listeners = new Map();
  const onStreamEvent = jest.fn((channel, handler) => {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(handler);
    return () => {
      const set = listeners.get(channel);
      if (set) set.delete(handler);
    };
  });
  const streamStart = jest.fn(async () => ({ ok: true }));
  const streamCancel = jest.fn(async () => ({ ok: true }));
  const complete = jest.fn(async () => ({ content: 'Non-streaming reply' }));
  const saveConversations = jest.fn();
  const deps = {
    complete,
    streamStart,
    streamCancel,
    onStreamEvent,
    insertAtCursor: jest.fn(),
    getSelection: jest.fn(() => ''),
    statusInfo: { provider: 'lmstudio', model: 'local-model', configured: true },
    onOpenSettings: jest.fn(),
    saveConversations,
    ...overrides,
  };
  return {
    deps,
    listeners,
    streamStart: deps.streamStart,
    streamCancel: deps.streamCancel,
    complete: deps.complete,
    saveConversations: deps.saveConversations,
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

function emit(listeners, channel, payload) {
  const set = listeners.get(channel);
  if (!set) return;
  [...set].forEach((handler) => handler(payload));
}

function emitRaw(listeners, channel, event, payload) {
  const set = listeners.get(channel);
  if (!set) return;
  [...set].forEach((handler) => handler(event, payload));
}

function listenerCount(listeners) {
  let count = 0;
  listeners.forEach((set) => {
    count += set.size;
  });
  return count;
}

function requestFrom(streamStart, callIndex = 0) {
  return streamStart.mock.calls[callIndex][0];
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

function streamingBubble(container) {
  return messagesEl(container).querySelector('[data-role="streaming"]');
}

function stopButton(container) {
  return container.querySelector('[data-role="stop"]');
}

function chatStatusEl(container) {
  return container.querySelector('[data-role="chat-status"]');
}

function actionButton(container, index, action) {
  return container.querySelector(
    `[data-role="message"][data-index="${index}"] [data-action="${action}"]`
  );
}

async function startStream(container, harness, text = 'Hello') {
  sendMessage(container, text);
  await flush();
  return requestFrom(harness.streamStart).requestId;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('AI chat streaming — live chunks and finalization', () => {
  test('streams chunks into a live bubble and finalizes with a normal assistant message', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);

    sendMessage(container, 'Hello');

    expect(harness.streamStart).toHaveBeenCalledTimes(1);
    const start = requestFrom(harness.streamStart);
    expect(start.requestId).toMatch(/^chat-/);
    expect(start.request).toEqual({ messages: [{ role: 'user', content: 'Hello' }] });
    expect(listenerCount(harness.listeners)).toBe(3);
    expect(harness.complete).not.toHaveBeenCalled();

    // The live placeholder is shown while streaming, Send is disabled and
    // the Stop control is visible/enabled.
    const placeholder = streamingBubble(container);
    expect(placeholder).not.toBeNull();
    expect(placeholder.dataset.state).toBe('generating');
    expect(placeholder.textContent).toContain('Generating…');
    expect(container.querySelector('[data-role="send"]').disabled).toBe(true);
    expect(stopButton(container).hidden).toBe(false);
    expect(stopButton(container).disabled).toBe(false);

    emit(harness.listeners, CHUNK, { requestId: start.requestId, chunk: 'Hel' });
    expect(streamingBubble(container).textContent).toContain('Hel');
    expect(streamingBubble(container).dataset.state).toBe('generating');

    emit(harness.listeners, CHUNK, { requestId: start.requestId, chunk: 'lo' });
    expect(streamingBubble(container).textContent).toContain('Hello');
    expect(streamingBubble(container).dataset.role).toBe('streaming');

    emit(harness.listeners, DONE, { requestId: start.requestId });
    await settle();

    expect(streamingBubble(container)).toBeNull();
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(stopButton(container).hidden).toBe(true);
    expect(stopButton(container).disabled).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);

    const assistantItem = container.querySelector('[data-role="message"][data-index="1"]');
    expect(assistantItem).not.toBeNull();
    expect(assistantItem.textContent).toContain('Hello');
    expect(assistantItem.querySelector('[data-action="copy"]')).not.toBeNull();
    expect(assistantItem.querySelector('[data-action="regenerate"]')).not.toBeNull();

    const saved = lastSaved(harness.saveConversations);
    expect(saved).toHaveLength(1);
    expect(saved[0].messages).toEqual([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hello' },
    ]);
    expect(harness.complete).not.toHaveBeenCalled();
  });

  test('stream-done falls back to payload.content when no chunks were accumulated', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness, 'Question');

    emit(harness.listeners, DONE, { requestId, content: 'Final payload answer' });
    await settle();

    const assistantItem = container.querySelector('[data-role="message"][data-index="1"]');
    expect(assistantItem.textContent).toContain('Final payload answer');
    const saved = lastSaved(harness.saveConversations);
    expect(saved[0].messages).toEqual([
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'Final payload answer' },
    ]);
    expect(streamingBubble(container)).toBeNull();
    expect(listenerCount(harness.listeners)).toBe(0);
  });

  test('stream-done ignores payload.content when chunks were already accumulated', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);

    emit(harness.listeners, CHUNK, { requestId, chunk: 'Accumulated' });
    emit(harness.listeners, DONE, { requestId, content: 'Ignored payload' });
    await settle();

    expect(messagesText(container)).toContain('Accumulated');
    expect(messagesText(container)).not.toContain('Ignored payload');
    expect(lastSaved(harness.saveConversations)[0].messages[1].content).toBe('Accumulated');
  });

  test('stream-done with empty content shows an error and removes the placeholder', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);

    emit(harness.listeners, DONE, { requestId });
    await settle();

    expect(streamingBubble(container)).toBeNull();
    expect(messagesText(container)).toContain('Error: AI returned an empty response.');
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(stopButton(container).hidden).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
    const saved = lastSaved(harness.saveConversations);
    expect(saved[0].messages).toEqual([{ role: 'user', content: 'Hello' }]);
  });

  test('handles raw (event, payload) listener callbacks as well as payload-only callbacks', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);

    emitRaw(harness.listeners, CHUNK, { type: 'ipc-event' }, { requestId, chunk: 'Raw' });
    expect(streamingBubble(container).textContent).toContain('Raw');
    emitRaw(harness.listeners, DONE, { type: 'ipc-event' }, { requestId });
    await settle();

    expect(messagesText(container)).toContain('Raw');
    expect(listenerCount(harness.listeners)).toBe(0);
  });

  test('supports stream listeners whose subscribe returns no cleanup function', async () => {
    const harness = createStreamHarness();
    const onStreamEvent = jest.fn((channel, handler) => {
      if (!harness.listeners.has(channel)) harness.listeners.set(channel, new Set());
      harness.listeners.get(channel).add(handler);
      return undefined;
    });
    const { container } = mount({ ...harness.deps, onStreamEvent });
    const requestId = await startStream(container, harness);

    emit(harness.listeners, CHUNK, { requestId, chunk: 'No cleanup handle' });
    emit(harness.listeners, DONE, { requestId });
    await settle();

    expect(messagesText(container)).toContain('No cleanup handle');
    expect(stopButton(container).hidden).toBe(true);
  });
});

describe('AI chat streaming — errors', () => {
  test('non-aborted stream-error removes the placeholder, shows the error and restores input', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);

    emit(harness.listeners, ERROR, {
      requestId,
      code: 'http_500',
      message: 'Provider exploded',
    });
    await settle();

    expect(streamingBubble(container)).toBeNull();
    expect(messagesText(container)).toContain('Error: Provider exploded');
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(stopButton(container).hidden).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
    expect(chatStatusEl(container).textContent).toContain('Error: Provider exploded');
    expect(chatStatusEl(container).classList.contains('ai-chat-chat-status-error')).toBe(true);

    const saved = lastSaved(harness.saveConversations);
    expect(saved[0].messages).toEqual([{ role: 'user', content: 'Hello' }]);
  });

  test('non-aborted stream-error with partial content keeps the partial reply and shows the error', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness, 'Explain curing');

    emit(harness.listeners, CHUNK, { requestId, chunk: 'Partial answer' });
    emit(harness.listeners, ERROR, {
      requestId,
      code: 'network',
      message: 'Connection lost',
    });
    await settle();

    expect(streamingBubble(container)).toBeNull();
    const partialItem = container.querySelector('[data-role="message"][data-index="1"]');
    expect(partialItem).not.toBeNull();
    expect(partialItem.textContent).toContain('Partial answer');
    expect(partialItem.querySelector('[data-action="regenerate"]')).not.toBeNull();

    const errorItem = Array.from(messagesEl(container).querySelectorAll('.ai-chat-msg')).find(
      (item) => item.textContent.includes('Error: Connection lost')
    );
    expect(errorItem).toBeDefined();
    expect(errorItem.dataset.role).toBeUndefined();
    expect(errorItem.querySelectorAll('[data-action]')).toHaveLength(0);

    const saved = lastSaved(harness.saveConversations);
    expect(saved[0].messages).toEqual([
      { role: 'user', content: 'Explain curing' },
      { role: 'assistant', content: 'Partial answer' },
    ]);
    expect(JSON.stringify(saved)).not.toContain('Connection lost');
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
  });

  test('stream-error with code aborted finalizes partial content silently', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);

    emit(harness.listeners, CHUNK, { requestId, chunk: 'Aborted partial' });
    emit(harness.listeners, ERROR, { requestId, code: 'aborted', message: 'Request aborted' });
    await settle();

    const text = messagesText(container);
    expect(text).toContain('Aborted partial');
    expect(text).not.toContain('Error:');
    expect(chatStatusEl(container).textContent).toBe('');
    expect(chatStatusEl(container).classList.contains('ai-chat-chat-status-error')).toBe(false);
    expect(lastSaved(harness.saveConversations)[0].messages).toEqual([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Aborted partial' },
    ]);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
    expect(stopButton(container).hidden).toBe(true);
  });
});

describe('AI chat streaming — Stop / cancel', () => {
  test('stop button shows during streaming and is hidden when idle', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);

    const stop = stopButton(container);
    expect(stop).not.toBeNull();
    expect(stop.getAttribute('aria-label')).toBe('Stop generating');
    expect(stop.hidden).toBe(true);
    expect(stop.disabled).toBe(true);
    expect(stop.classList.contains('hidden')).toBe(true);

    const requestId = await startStream(container, harness);
    expect(stop.hidden).toBe(false);
    expect(stop.disabled).toBe(false);
    expect(stop.classList.contains('hidden')).toBe(false);

    emit(harness.listeners, DONE, { requestId, content: 'Done' });
    await settle();
    expect(stop.hidden).toBe(true);
    expect(stop.disabled).toBe(true);
  });

  test('Stop calls streamCancel, shows Cancelling…, and finalizes partial content on aborted done', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);

    emit(harness.listeners, CHUNK, { requestId, chunk: 'Half an answer' });
    const stop = stopButton(container);
    stop.click();

    expect(harness.streamCancel).toHaveBeenCalledWith({ requestId });
    expect(chatStatusEl(container).textContent).toBe('Cancelling…');
    expect(stop.disabled).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(true);

    // Chunks arriving after Stop are ignored.
    emit(harness.listeners, CHUNK, { requestId, chunk: ' — late chunk' });
    emit(harness.listeners, DONE, { requestId });
    await settle();

    const text = messagesText(container);
    expect(text).toContain('Half an answer');
    expect(text).not.toContain('late chunk');
    expect(text).not.toContain('Error:');
    expect(chatStatusEl(container).textContent).toBe('');
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(stop.hidden).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);

    const assistantItem = container.querySelector('[data-role="message"][data-index="1"]');
    expect(assistantItem).not.toBeNull();
    expect(assistantItem.textContent).toContain('Half an answer');
    expect(lastSaved(harness.saveConversations)[0].messages).toEqual([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Half an answer' },
    ]);
  });

  test('Stop followed by aborted stream-error keeps partial content silently', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);

    emit(harness.listeners, CHUNK, { requestId, chunk: 'Kept partial' });
    stopButton(container).click();
    emit(harness.listeners, ERROR, { requestId, code: 'aborted', message: 'Aborted by user' });
    await settle();

    expect(messagesText(container)).toContain('Kept partial');
    expect(messagesText(container)).not.toContain('Aborted by user');
    expect(messagesText(container)).not.toContain('Error:');
    expect(chatStatusEl(container).textContent).toBe('');
    expect(chatStatusEl(container).classList.contains('ai-chat-chat-status-error')).toBe(false);
    expect(lastSaved(harness.saveConversations)[0].messages).toEqual([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Kept partial' },
    ]);
  });

  test('Stop with no partial content removes the placeholder and adds no message', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);

    stopButton(container).click();
    emit(harness.listeners, DONE, { requestId });
    await settle();

    expect(streamingBubble(container)).toBeNull();
    expect(messagesText(container)).not.toContain('Error:');
    expect(chatStatusEl(container).textContent).toBe('');
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(stopButton(container).hidden).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
    const saved = lastSaved(harness.saveConversations);
    expect(saved[0].messages).toEqual([{ role: 'user', content: 'Hello' }]);
  });

  test('Stop finalizes locally if streamCancel rejects', async () => {
    const harness = createStreamHarness({
      streamCancel: jest.fn(async () => {
        throw new Error('cancel ipc unavailable');
      }),
    });
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);

    emit(harness.listeners, CHUNK, { requestId, chunk: 'Partial before cancel error' });
    stopButton(container).click();
    await settle();

    expect(messagesText(container)).toContain('Partial before cancel error');
    expect(messagesText(container)).not.toContain('Error:');
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
    expect(lastSaved(harness.saveConversations)[0].messages[1].content).toBe(
      'Partial before cancel error'
    );
  });
});

describe('AI chat streaming — start failures and fallback', () => {
  test('streamStart ok:false with a non-fallback code shows the error and does not call complete', async () => {
    const harness = createStreamHarness({
      streamStart: jest.fn(async () => ({
        ok: false,
        error: 'AI Assistant is not configured',
        code: 'not_configured',
      })),
    });
    const { container } = mount(harness.deps);

    sendMessage(container, 'Hello');
    await settle();

    expect(harness.complete).not.toHaveBeenCalled();
    expect(streamingBubble(container)).toBeNull();
    expect(messagesText(container)).toContain('Error: AI Assistant is not configured');
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(stopButton(container).hidden).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
    expect(lastSaved(harness.saveConversations)[0].messages).toEqual([
      { role: 'user', content: 'Hello' },
    ]);
  });

  test.each([['unsupported'], ['no_handler']])(
    'streamStart ok:false code=%s falls back to deps.complete',
    async (code) => {
      const harness = createStreamHarness({
        streamStart: jest.fn(async () => ({ ok: false, error: 'Streaming unavailable', code })),
        complete: jest.fn(async () => ({ content: 'Fallback reply' })),
      });
      const { container } = mount(harness.deps);

      sendMessage(container, 'Hello');
      await settle();

      expect(harness.complete).toHaveBeenCalledWith({
        messages: [{ role: 'user', content: 'Hello' }],
      });
      expect(messagesText(container)).toContain('Fallback reply');
      expect(streamingBubble(container)).toBeNull();
      expect(listenerCount(harness.listeners)).toBe(0);
      expect(stopButton(container).hidden).toBe(true);
      expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
      expect(lastSaved(harness.saveConversations)[0].messages).toEqual([
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Fallback reply' },
      ]);
    }
  );

  test('streamStart rejection (unknown channel) falls back to deps.complete transparently', async () => {
    const harness = createStreamHarness({
      streamStart: jest.fn(async () => {
        throw new Error("No handler registered for 'ai-assistant:stream-start'");
      }),
      complete: jest.fn(async () => ({ content: 'Fallback after rejection' })),
    });
    const { container } = mount(harness.deps);

    sendMessage(container, 'Hello');
    await settle();

    expect(harness.complete).toHaveBeenCalledTimes(1);
    expect(messagesText(container)).toContain('Fallback after rejection');
    expect(streamingBubble(container)).toBeNull();
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
    expect(lastSaved(harness.saveConversations)[0].messages).toEqual([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Fallback after rejection' },
    ]);
  });

  test('streamStart returning null (unknown channel) falls back to deps.complete', async () => {
    const harness = createStreamHarness({
      streamStart: jest.fn(async () => null),
      complete: jest.fn(async () => ({ content: 'Null fallback' })),
    });
    const { container } = mount(harness.deps);

    sendMessage(container, 'Hello');
    await settle();

    expect(harness.complete).toHaveBeenCalledTimes(1);
    expect(messagesText(container)).toContain('Null fallback');
    expect(listenerCount(harness.listeners)).toBe(0);
  });

  test('streamStart throwing synchronously also falls back to deps.complete', async () => {
    const harness = createStreamHarness({
      streamStart: jest.fn(() => {
        throw new Error('bridge unavailable');
      }),
      complete: jest.fn(async () => ({ content: 'Sync fallback' })),
    });
    const { container } = mount(harness.deps);

    sendMessage(container, 'Hello');
    await settle();

    expect(harness.complete).toHaveBeenCalledTimes(1);
    expect(messagesText(container)).toContain('Sync fallback');
    expect(streamingBubble(container)).toBeNull();
    expect(listenerCount(harness.listeners)).toBe(0);
  });

  test('non-streaming deps (no streamStart/onStreamEvent) still use deps.complete', async () => {
    const complete = jest.fn(async () => ({ content: 'Classic reply' }));
    const { container } = mount({
      complete,
      insertAtCursor: jest.fn(),
      getSelection: jest.fn(() => ''),
      statusInfo: { provider: 'lmstudio', model: 'local-model', configured: true },
      onOpenSettings: jest.fn(),
    });

    sendMessage(container, 'Legacy');
    await settle();

    expect(complete).toHaveBeenCalledTimes(1);
    expect(messagesText(container)).toContain('Classic reply');
    expect(stopButton(container).hidden).toBe(true);
  });

  test('streamStart present without onStreamEvent falls back to deps.complete', async () => {
    const harness = createStreamHarness();
    const depsWithoutSubscribe = { ...harness.deps };
    delete depsWithoutSubscribe.onStreamEvent;
    const { container } = mount({
      ...depsWithoutSubscribe,
      complete: jest.fn(async () => ({ content: 'No subscriber fallback' })),
    });

    sendMessage(container, 'Hello');
    await settle();

    expect(depsWithoutSubscribe.streamStart).not.toHaveBeenCalled();
    expect(messagesText(container)).toContain('No subscriber fallback');
    expect(stopButton(container).hidden).toBe(true);
  });
});

describe('AI chat streaming — request filtering and listener cleanup', () => {
  test('ignores chunks, done and error events for a different requestId', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);
    const wrongId = 'chat-other-request';

    emit(harness.listeners, CHUNK, { requestId: wrongId, chunk: 'Wrong chunk' });
    expect(streamingBubble(container).textContent).not.toContain('Wrong chunk');
    expect(streamingBubble(container).textContent).toContain('Generating…');

    emit(harness.listeners, DONE, { requestId: wrongId, content: 'Wrong done' });
    emit(harness.listeners, ERROR, { requestId: wrongId, code: 'x', message: 'Wrong error' });
    await flush();
    expect(streamingBubble(container)).not.toBeNull();
    expect(messagesText(container)).not.toContain('Wrong');

    emit(harness.listeners, CHUNK, { requestId, chunk: 'Right chunk' });
    emit(harness.listeners, DONE, { requestId });
    await settle();

    expect(messagesText(container)).toContain('Right chunk');
    expect(messagesText(container)).not.toContain('Wrong');
    expect(listenerCount(harness.listeners)).toBe(0);
  });

  test('ignores late chunks/errors after done and cleans up all listeners', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);

    emit(harness.listeners, CHUNK, { requestId, chunk: 'Final' });
    emit(harness.listeners, DONE, { requestId });
    await settle();

    expect(listenerCount(harness.listeners)).toBe(0);
    const textAfterDone = messagesText(container);

    emit(harness.listeners, CHUNK, { requestId, chunk: 'LATE CHUNK' });
    emit(harness.listeners, ERROR, { requestId, code: 'late', message: 'LATE ERROR' });
    emit(harness.listeners, DONE, { requestId, content: 'LATE DONE' });
    await settle();

    expect(messagesText(container)).toBe(textAfterDone);
    expect(messagesText(container)).not.toContain('LATE');
    expect(JSON.stringify(lastSaved(harness.saveConversations))).not.toContain('LATE');
  });

  test('ignores late chunks after cancel and removes listeners', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);

    emit(harness.listeners, CHUNK, { requestId, chunk: 'Before stop' });
    stopButton(container).click();
    emit(harness.listeners, DONE, { requestId });
    await settle();

    expect(listenerCount(harness.listeners)).toBe(0);
    emit(harness.listeners, CHUNK, { requestId, chunk: 'LATE AFTER STOP' });
    emit(harness.listeners, ERROR, { requestId, code: 'late', message: 'LATE STOP ERROR' });
    await settle();

    expect(messagesText(container)).toContain('Before stop');
    expect(messagesText(container)).not.toContain('LATE');
    expect(lastSaved(harness.saveConversations)[0].messages[1].content).toBe('Before stop');
  });

  test('destroy cancels an active stream and cleans up listeners', async () => {
    const harness = createStreamHarness();
    const { container, api } = mount(harness.deps);
    const requestId = await startStream(container, harness);
    emit(harness.listeners, CHUNK, { requestId, chunk: 'In flight' });

    api.destroy();

    expect(harness.streamCancel).toHaveBeenCalledWith({ requestId });
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(container.querySelector('[data-role="stop"]')).toBeNull();
    expect(container.querySelector('.ai-chat-panel')).toBeNull();
    emit(harness.listeners, CHUNK, { requestId, chunk: 'LATE' });
    await settle();
    expect(JSON.stringify(harness.saveConversations.mock.calls)).not.toContain('In flight');
  });
});

describe('AI chat streaming — navigation cancellation', () => {
  test('switching conversations cancels the active stream, resets busy and ignores late events', async () => {
    const first = makeConversation('c1', 'First', {
      updatedAt: 200,
      messages: [{ role: 'user', content: 'First question' }],
    });
    const second = makeConversation('c2', 'Second', {
      updatedAt: 100,
      messages: [{ role: 'user', content: 'Second question' }],
    });
    const harness = createStreamHarness({
      loadConversations: jest.fn(async () => [first, second]),
    });
    const { container } = mount(harness.deps);
    await flush();
    const select = container.querySelector('[data-role="conversation-select"]');
    expect(select.value).toBe('c1');

    const requestId = await startStream(container, harness, 'Streaming question');
    emit(harness.listeners, CHUNK, { requestId, chunk: 'Partial stream' });
    expect(stopButton(container).hidden).toBe(false);

    select.value = 'c2';
    select.dispatchEvent(new Event('change', { bubbles: true }));

    expect(harness.streamCancel).toHaveBeenCalledWith({ requestId });
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(stopButton(container).hidden).toBe(true);
    expect(stopButton(container).disabled).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
    expect(streamingBubble(container)).toBeNull();
    expect(messagesText(container)).toContain('Second question');
    expect(messagesText(container)).not.toContain('Streaming question');

    emit(harness.listeners, CHUNK, { requestId, chunk: 'LATE SWITCH CHUNK' });
    emit(harness.listeners, DONE, { requestId, content: 'LATE SWITCH DONE' });
    await settle();

    select.value = 'c1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(messagesText(container)).toContain('Streaming question');
    expect(messagesText(container)).not.toContain('LATE SWITCH');
    expect(messagesText(container)).not.toContain('Partial stream');

    const saved = lastSaved(harness.saveConversations);
    const c1 = saved.find((conversation) => conversation.id === 'c1');
    expect(c1.messages).toEqual([
      { role: 'user', content: 'First question' },
      { role: 'user', content: 'Streaming question' },
    ]);
    expect(JSON.stringify(saved)).not.toContain('LATE SWITCH');
    expect(JSON.stringify(saved)).not.toContain('Partial stream');
  });

  test('new chat cancels the active stream and cleans up listeners', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness, 'Old chat question');
    emit(harness.listeners, CHUNK, { requestId, chunk: 'Old stream' });

    container.querySelector('[data-role="new-chat"]').click();

    expect(harness.streamCancel).toHaveBeenCalledWith({ requestId });
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(stopButton(container).hidden).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
    expect(messagesText(container)).toBe('');

    emit(harness.listeners, CHUNK, { requestId, chunk: 'LATE NEW CHAT' });
    emit(harness.listeners, DONE, { requestId, content: 'LATE NEW CHAT DONE' });
    await settle();
    expect(messagesText(container)).toBe('');
    expect(JSON.stringify(harness.saveConversations.mock.calls)).not.toContain('LATE NEW CHAT');
  });

  test('deleting the active chat cancels the active stream and cleans up listeners', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);
    emit(harness.listeners, CHUNK, { requestId, chunk: 'Stream in deleted chat' });

    container.querySelector('[data-role="delete-chat"]').click();

    expect(harness.streamCancel).toHaveBeenCalledWith({ requestId });
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(stopButton(container).hidden).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
    expect(messagesText(container)).toBe('');
    expect(JSON.stringify(harness.saveConversations.mock.calls)).not.toContain(
      'Stream in deleted chat'
    );
  });

  test('clear chat cancels the active stream and cleans up listeners', async () => {
    const harness = createStreamHarness();
    const { container } = mount(harness.deps);
    const requestId = await startStream(container, harness);
    emit(harness.listeners, CHUNK, { requestId, chunk: 'Stream before clear' });

    container.querySelector('[data-role="clear"]').click();

    expect(harness.streamCancel).toHaveBeenCalledWith({ requestId });
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(stopButton(container).hidden).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
    expect(messagesText(container)).toBe('');
  });
});

describe('AI chat streaming — regenerate', () => {
  test('regenerate streams a replacement reply and keeps working afterwards', async () => {
    const conversation = makeConversation('c1', DEFAULT_TITLE, {
      updatedAt: 200,
      messages: [
        { role: 'user', content: 'First question' },
        { role: 'assistant', content: 'Old reply' },
      ],
    });
    const harness = createStreamHarness({
      loadConversations: jest.fn(async () => [conversation]),
    });
    const { container } = mount(harness.deps);
    await flush();

    actionButton(container, 1, 'regenerate').click();
    await flush();

    expect(harness.streamStart).toHaveBeenCalledTimes(1);
    const firstStart = requestFrom(harness.streamStart, 0);
    expect(firstStart.request).toEqual({
      messages: [{ role: 'user', content: 'First question' }],
    });
    expect(messagesText(container)).not.toContain('Old reply');
    expect(streamingBubble(container)).not.toBeNull();
    expect(stopButton(container).hidden).toBe(false);

    emit(harness.listeners, CHUNK, { requestId: firstStart.requestId, chunk: 'New reply' });
    emit(harness.listeners, DONE, { requestId: firstStart.requestId });
    await settle();

    let assistantItem = container.querySelector('[data-role="message"][data-index="1"]');
    expect(assistantItem.textContent).toContain('New reply');
    expect(assistantItem.querySelector('[data-action="regenerate"]')).not.toBeNull();
    expect(assistantItem.querySelector('[data-action="copy"]')).not.toBeNull();
    expect(lastSaved(harness.saveConversations)[0].messages).toEqual([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'New reply' },
    ]);
    expect(stopButton(container).hidden).toBe(true);

    // Regenerate again after streaming completed.
    actionButton(container, 1, 'regenerate').click();
    await flush();
    expect(harness.streamStart).toHaveBeenCalledTimes(2);
    const secondStart = requestFrom(harness.streamStart, 1);
    expect(secondStart.requestId).not.toBe(firstStart.requestId);
    expect(streamingBubble(container)).not.toBeNull();

    emit(harness.listeners, CHUNK, { requestId: secondStart.requestId, chunk: 'Second reply' });
    emit(harness.listeners, DONE, { requestId: secondStart.requestId });
    await settle();

    assistantItem = container.querySelector('[data-role="message"][data-index="1"]');
    expect(assistantItem.textContent).toContain('Second reply');
    expect(messagesText(container)).not.toContain('New reply');
    expect(lastSaved(harness.saveConversations)[0].messages).toEqual([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'Second reply' },
    ]);
  });

  test('switching conversations during streaming regenerate cancels and ignores the stale reply', async () => {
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
    const harness = createStreamHarness({
      loadConversations: jest.fn(async () => [first, second]),
    });
    const { container } = mount(harness.deps);
    await flush();
    const select = container.querySelector('[data-role="conversation-select"]');

    actionButton(container, 1, 'regenerate').click();
    await flush();
    const requestId = requestFrom(harness.streamStart).requestId;
    emit(harness.listeners, CHUNK, { requestId, chunk: 'Stale partial' });

    select.value = 'c2';
    select.dispatchEvent(new Event('change', { bubbles: true }));

    expect(harness.streamCancel).toHaveBeenCalledWith({ requestId });
    expect(listenerCount(harness.listeners)).toBe(0);
    expect(stopButton(container).hidden).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
    expect(messagesText(container)).toContain('Second answer');

    emit(harness.listeners, CHUNK, { requestId, chunk: 'LATE REGEN' });
    emit(harness.listeners, DONE, { requestId, content: 'LATE REGEN DONE' });
    await settle();

    expect(messagesText(container)).not.toContain('LATE REGEN');
    expect(JSON.stringify(harness.saveConversations.mock.calls)).not.toContain('LATE REGEN');
    expect(JSON.stringify(harness.saveConversations.mock.calls)).not.toContain('Stale partial');
  });
});

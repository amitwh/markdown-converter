/** @jest-environment jsdom */

/**
 * Document-aware AI chat context tests: context toggle visibility, opt-in
 * context injection into completion requests, graceful failures, status line
 * and persistence isolation.
 */

const { renderChatPanel } = require('../src/plugins/built-in/ai-assistant/chat-panel');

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

function enableContext(container) {
  container.querySelector('[data-role="use-context"]').checked = true;
}

function contextStatus(container) {
  return container.querySelector('[data-role="context-status"]');
}

function lastSaved(saveMock) {
  return saveMock.mock.calls[saveMock.mock.calls.length - 1][0];
}

const CURING_DOC = {
  path: '/docs/a.md',
  title: 'Curing guide',
  text: 'Concrete curing requires water.',
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('AI chat — document context toggle', () => {
  test('hides the context toggle when getDocuments is not provided', () => {
    const { container } = mount(makeDeps());

    const toggle = container.querySelector('[data-role="context-toggle"]');
    const checkbox = container.querySelector('[data-role="use-context"]');
    expect(toggle).not.toBeNull();
    expect(toggle.hidden).toBe(true);
    expect(toggle.classList.contains('hidden')).toBe(true);
    expect(checkbox).not.toBeNull();
    expect(checkbox.checked).toBe(false);
  });

  test('shows the context toggle when getDocuments is provided', () => {
    const { container } = mount(makeDeps({ getDocuments: jest.fn(async () => [CURING_DOC]) }));

    const toggle = container.querySelector('[data-role="context-toggle"]');
    expect(toggle.hidden).toBe(false);
    expect(toggle.classList.contains('hidden')).toBe(false);
    expect(toggle.textContent).toContain('Use document context');
  });
});

describe('AI chat — context-aware sends', () => {
  test('unchecked toggle sends without calling getDocuments or passing system context', async () => {
    const getDocuments = jest.fn(async () => [CURING_DOC]);
    const deps = makeDeps({ getDocuments });
    const { container } = mount(deps);
    expect(container.querySelector('[data-role="use-context"]').checked).toBe(false);

    sendMessage(container, 'Hello');
    await settle();

    expect(getDocuments).not.toHaveBeenCalled();
    expect(deps.complete).toHaveBeenCalledWith({
      messages: [{ role: 'user', content: 'Hello' }],
    });
    expect(contextStatus(container).textContent).toBe('');
  });

  test('checked toggle injects document context as a system prompt and keeps Q/A messages', async () => {
    const getDocuments = jest.fn(async () => [CURING_DOC]);
    const deps = makeDeps({ getDocuments });
    const { container } = mount(deps);
    enableContext(container);

    sendMessage(container, 'How much water does curing need?');
    await settle();

    expect(getDocuments).toHaveBeenCalledTimes(1);
    expect(deps.complete).toHaveBeenCalledTimes(1);
    const request = deps.complete.mock.calls[0][0];
    expect(request.messages).toEqual([
      { role: 'user', content: 'How much water does curing need?' },
    ]);
    expect(request.system).toContain('Use the following document context when answering.');
    expect(request.system).toContain('Cite sources like [path:line] when relevant.');
    expect(request.system).toContain('[Source: /docs/a.md (line 1)]');
    expect(request.system).toContain('Concrete curing requires water.');

    const messagesText = container.querySelector('[data-role="messages"]').textContent;
    expect(messagesText).toContain('How much water does curing need?');
    expect(messagesText).toContain('Assistant reply');
  });

  test('status line reports block and document counts', async () => {
    const documents = [
      {
        path: '/docs/a.md',
        text: 'Concrete curing requires water.\n\nConcrete curing also needs time.',
      },
      { path: '/docs/b.md', text: 'Concrete curing benefits from shade.' },
    ];
    const deps = makeDeps({ getDocuments: jest.fn(() => documents) });
    const { container } = mount(deps);
    enableContext(container);

    sendMessage(container, 'concrete curing');
    await settle();

    expect(contextStatus(container).textContent).toBe('Used 3 context block(s) from 2 document(s)');
    expect(contextStatus(container).classList.contains('ai-chat-context-status-error')).toBe(false);
    const request = deps.complete.mock.calls[0][0];
    expect(request.system).toContain('Concrete curing requires water.');
    expect(request.system).toContain('Concrete curing also needs time.');
    expect(request.system).toContain('Concrete curing benefits from shade.');
  });

  test('uses a custom buildContext dependency and reports truncation', async () => {
    const documents = [{ path: '/docs/custom.md', text: 'raw text' }];
    const buildContext = jest.fn(() => ({
      blocks: [
        { path: '/docs/custom.md', title: 'custom', startLine: 4, text: 'custom', score: 1 },
      ],
      text: '[Source: /docs/custom.md (line 4)]\ncustom',
      totalChars: 35,
      citations: ['/docs/custom.md:4'],
      truncated: true,
    }));
    const deps = makeDeps({
      getDocuments: jest.fn(async () => documents),
      buildContext,
    });
    const { container } = mount(deps);
    enableContext(container);

    sendMessage(container, 'question');
    await settle();

    expect(buildContext).toHaveBeenCalledWith('question', documents);
    const request = deps.complete.mock.calls[0][0];
    expect(request.system).toContain('[Source: /docs/custom.md (line 4)]');
    expect(request.system).toContain('custom');
    expect(request.system).toContain('truncated');
    expect(contextStatus(container).textContent).toBe(
      'Used 1 context block(s) from 1 document(s) (truncated)'
    );
  });

  test('sends without system context when no chunks are relevant', async () => {
    const getDocuments = jest.fn(async () => [
      { path: '/docs/garden.md', text: 'Tomatoes need sunlight and water.' },
    ]);
    const deps = makeDeps({ getDocuments });
    const { container } = mount(deps);
    enableContext(container);

    sendMessage(container, 'concrete curing');
    await settle();

    expect(deps.complete).toHaveBeenCalledTimes(1);
    expect(deps.complete.mock.calls[0][0]).toEqual({
      messages: [{ role: 'user', content: 'concrete curing' }],
    });
    expect(deps.complete.mock.calls[0][0].system).toBeUndefined();
    expect(contextStatus(container).textContent).toBe('No relevant document context found.');
    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'Assistant reply'
    );
  });

  test('getDocuments rejection still sends and shows a context error status', async () => {
    const getDocuments = jest.fn(async () => {
      throw new Error('workspace unavailable');
    });
    const deps = makeDeps({ getDocuments });
    const { container } = mount(deps);
    enableContext(container);

    sendMessage(container, 'question');
    await settle();

    expect(deps.complete).toHaveBeenCalledWith({
      messages: [{ role: 'user', content: 'question' }],
    });
    expect(contextStatus(container).textContent).toBe('Context unavailable: workspace unavailable');
    expect(contextStatus(container).classList.contains('ai-chat-context-status-error')).toBe(true);
    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'Assistant reply'
    );
  });

  test('buildContext errors still send and show a context error status', async () => {
    const deps = makeDeps({
      getDocuments: jest.fn(async () => [CURING_DOC]),
      buildContext: jest.fn(() => {
        throw new Error('bad builder');
      }),
    });
    const { container } = mount(deps);
    enableContext(container);

    sendMessage(container, 'question');
    await settle();

    expect(deps.complete.mock.calls[0][0]).toEqual({
      messages: [{ role: 'user', content: 'question' }],
    });
    expect(contextStatus(container).textContent).toBe('Context unavailable: bad builder');
    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'Assistant reply'
    );
  });

  test('checked toggle without getDocuments falls back to a plain send', async () => {
    const deps = makeDeps();
    const { container } = mount(deps);
    enableContext(container);

    sendMessage(container, 'Hello');
    await settle();

    expect(deps.complete).toHaveBeenCalledWith({
      messages: [{ role: 'user', content: 'Hello' }],
    });
    expect(contextStatus(container).textContent).toBe('');
  });

  test('conversations persist only question and answer, never context or system prompts', async () => {
    const secretDoc = {
      path: '/docs/secret.md',
      text: 'Concrete curing CONTEXT_SECRET_PHRASE details.',
    };
    const saveConversations = jest.fn();
    const deps = makeDeps({
      getDocuments: jest.fn(async () => [secretDoc]),
      saveConversations,
    });
    const { container } = mount(deps);
    enableContext(container);

    sendMessage(container, 'concrete curing');
    await settle();

    expect(deps.complete.mock.calls[0][0].system).toContain('CONTEXT_SECRET_PHRASE');
    const saved = lastSaved(saveConversations);
    expect(saved).toHaveLength(1);
    expect(saved[0].messages).toEqual([
      { role: 'user', content: 'concrete curing' },
      { role: 'assistant', content: 'Assistant reply' },
    ]);
    const serialized = JSON.stringify(saved);
    expect(serialized).not.toContain('CONTEXT_SECRET_PHRASE');
    expect(serialized).not.toContain('Use the following document context');
    expect(serialized).not.toContain('Used 1 context block');
  });
});

describe('AI chat — context status lifecycle', () => {
  test('new chat and clear chat reset the context status', async () => {
    const deps = makeDeps({ getDocuments: jest.fn(async () => [CURING_DOC]) });
    const { container } = mount(deps);
    enableContext(container);

    sendMessage(container, 'concrete curing');
    await settle();
    expect(contextStatus(container).textContent).toContain('Used 1 context block');

    container.querySelector('[data-role="new-chat"]').click();
    expect(contextStatus(container).textContent).toBe('');

    sendMessage(container, 'concrete curing');
    await settle();
    expect(contextStatus(container).textContent).toContain('Used 1 context block');

    container.querySelector('[data-role="clear"]').click();
    expect(contextStatus(container).textContent).toBe('');
  });

  test('switching conversations resets the context status', async () => {
    const conversations = [
      {
        id: 'c1',
        title: 'First',
        messages: [],
        createdAt: 200,
        updatedAt: 200,
      },
      {
        id: 'c2',
        title: 'Second',
        messages: [],
        createdAt: 100,
        updatedAt: 100,
      },
    ];
    const deps = makeDeps({
      getDocuments: jest.fn(async () => [CURING_DOC]),
      loadConversations: jest.fn(async () => conversations),
    });
    const { container } = mount(deps);
    await settle();
    enableContext(container);

    sendMessage(container, 'concrete curing');
    await settle();
    expect(contextStatus(container).textContent).toContain('Used 1 context block');

    const select = container.querySelector('[data-role="conversation-select"]');
    select.value = 'c2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(contextStatus(container).textContent).toBe('');
  });

  test('a subsequent plain send clears the previous context status', async () => {
    const deps = makeDeps({ getDocuments: jest.fn(async () => [CURING_DOC]) });
    const { container } = mount(deps);
    enableContext(container);

    sendMessage(container, 'concrete curing');
    await settle();
    expect(contextStatus(container).textContent).toContain('Used 1 context block');

    container.querySelector('[data-role="use-context"]').checked = false;
    sendMessage(container, 'follow-up');
    await settle();

    expect(contextStatus(container).textContent).toBe('');
    expect(deps.complete.mock.calls[1][0]).toEqual({
      messages: [
        { role: 'user', content: 'concrete curing' },
        { role: 'assistant', content: 'Assistant reply' },
        { role: 'user', content: 'follow-up' },
      ],
    });
  });
});

describe('AI chat — persistent hybrid RAG context (v5)', () => {
  test('uses ragQuery with active document and sends cited context without reading fallback documents', async () => {
    const ragQuery = jest.fn(async () => ({
      chunks: [
        {
          path: '/notes/site.md',
          title: 'site.md',
          startLine: 4,
          heading: 'Curing',
          text: '## Curing\n\nKeep concrete moist for seven days.',
          score: 0.91,
        },
      ],
      stats: { engine: 'hybrid', files: 12, chunks: 30, queriedChunks: 30 },
    }));
    const getDocuments = jest.fn(async () => []);
    const deps = makeDeps({
      ragQuery,
      getDocuments,
      getActiveDocument: () => ({
        path: '/notes/site.md',
        dir: '/notes',
        title: 'site.md',
        text: 'Unsaved edit about moist curing.',
      }),
    });
    const { container } = mount(deps);
    enableContext(container);
    sendMessage(container, 'How long should concrete stay moist?');
    await settle();

    expect(ragQuery).toHaveBeenCalledWith({
      query: 'How long should concrete stay moist?',
      dir: '/notes',
      topK: 8,
      engine: 'hybrid',
      extraDocuments: [
        {
          path: '/notes/site.md',
          title: 'site.md',
          text: 'Unsaved edit about moist curing.',
        },
      ],
    });
    expect(getDocuments).not.toHaveBeenCalled();
    expect(deps.complete).toHaveBeenCalledTimes(1);
    const request = deps.complete.mock.calls[0][0];
    expect(request.system).toContain('Use the following document context');
    expect(request.system).toContain('[Source: /notes/site.md (line 4) — Curing]');
    expect(request.system).toContain('Keep concrete moist for seven days.');
    expect(contextStatus(container).textContent).toBe('Used 1 context block(s) from 1 document(s)');
  });

  test('sets no-context status when RAG returns no relevant chunks without falling back', async () => {
    const ragQuery = jest.fn(async () => ({
      chunks: [],
      stats: { engine: 'hybrid', files: 2, chunks: 5, queriedChunks: 5 },
    }));
    const getDocuments = jest.fn(async () => [CURING_DOC]);
    const deps = makeDeps({
      ragQuery,
      getDocuments,
      getActiveDocument: () => ({ path: '/notes/a.md', dir: '/notes', title: 'a.md', text: 'notes' }),
    });
    const { container } = mount(deps);
    enableContext(container);
    sendMessage(container, 'unrelated question');
    await settle();

    expect(ragQuery).toHaveBeenCalledTimes(1);
    expect(getDocuments).not.toHaveBeenCalled();
    expect(contextStatus(container).textContent).toBe('No relevant document context found.');
    expect(deps.complete.mock.calls[0][0].system).toBeUndefined();
  });

  test('falls back to local context builder when ragQuery reports an error', async () => {
    const ragQuery = jest.fn(async () => ({ chunks: [], error: 'index unavailable' }));
    const deps = makeDeps({
      ragQuery,
      getDocuments: jest.fn(async () => [CURING_DOC]),
      getActiveDocument: () => ({ path: '/notes/a.md', dir: '/notes', title: 'a.md', text: 'notes' }),
    });
    const { container } = mount(deps);
    enableContext(container);
    sendMessage(container, 'concrete curing water');
    await settle();

    expect(ragQuery).toHaveBeenCalledTimes(1);
    expect(deps.getDocuments).toHaveBeenCalled();
    expect(contextStatus(container).textContent).toMatch(/Used \d+ context block\(s\)/);
    expect(deps.complete.mock.calls[0][0].system).toContain('Concrete curing requires water.');
  });
});

describe('AI chat — remote consent, context inspector and configurable budget (v5)', () => {
  test('remote context is sent only after consent and inspector lists the passages', async () => {
    const confirmRemoteContext = jest.fn(async () => ({
      approved: true,
      isRemote: true,
      provider: 'openai',
    }));
    const deps = makeDeps({
      confirmRemoteContext,
      getDocuments: jest.fn(async () => [CURING_DOC]),
      statusInfo: { provider: 'openai', model: 'gpt-4o-mini', configured: true },
    });
    const { container } = mount(deps);
    enableContext(container);
    sendMessage(container, 'concrete curing water');
    await settle();

    expect(confirmRemoteContext).toHaveBeenCalledWith(
      expect.objectContaining({
        documentCount: 1,
        blockCount: 1,
        action: 'AI chat document context',
      })
    );
    expect(deps.complete.mock.calls[0][0].system).toContain('Concrete curing requires water.');
    const inspector = container.querySelector('[data-role="context-inspector"]');
    expect(inspector.hidden).toBe(false);
    const toggle = container.querySelector('[data-role="context-inspector-toggle"]');
    expect(toggle.textContent).toContain('remote');
    const blocks = container.querySelector('[data-role="context-blocks"]');
    expect(blocks.hidden).toBe(true);
    toggle.click();
    expect(blocks.hidden).toBe(false);
    expect(blocks.textContent).toContain('/docs/a.md:1');
    expect(blocks.textContent).toContain('sent to remote provider');
  });

  test('cancelled remote consent blocks context and reports status', async () => {
    const confirmRemoteContext = jest.fn(async () => ({
      approved: false,
      isRemote: true,
      cancelled: true,
      error: 'Context was not sent — cancelled by user.',
    }));
    const deps = makeDeps({
      confirmRemoteContext,
      getDocuments: jest.fn(async () => [CURING_DOC]),
    });
    const { container } = mount(deps);
    enableContext(container);
    sendMessage(container, 'concrete curing water');
    await settle();

    expect(confirmRemoteContext).toHaveBeenCalled();
    expect(deps.complete.mock.calls[0][0].system).toBeUndefined();
    expect(contextStatus(container).textContent).toContain('cancelled');
    expect(contextStatus(container).classList.contains('ai-chat-context-status-error')).toBe(true);
    expect(container.querySelector('[data-role="context-inspector"]').hidden).toBe(true);
  });

  test('local-only block status is surfaced when consent reports localOnly', async () => {
    const deps = makeDeps({
      confirmRemoteContext: jest.fn(async () => ({
        approved: false,
        isRemote: true,
        localOnly: true,
        error: 'Local-only mode is enabled.',
      })),
      getDocuments: jest.fn(async () => [CURING_DOC]),
    });
    const { container } = mount(deps);
    enableContext(container);
    sendMessage(container, 'concrete curing water');
    await settle();
    expect(contextStatus(container).textContent).toContain('local-only mode blocks');
  });

  test('custom context budget and topK flow into ragQuery and truncation', async () => {
    const ragQuery = jest.fn(async () => ({
      chunks: Array.from({ length: 5 }, (_, i) => ({
        path: `/notes/${i}.md`,
        title: `${i}.md`,
        startLine: 1,
        text: `Passage ${i} ${'detail '.repeat(30)}`,
        score: 1,
      })),
      stats: { engine: 'hybrid', files: 5, chunks: 5, queriedChunks: 5 },
    }));
    const deps = makeDeps({
      ragQuery,
      getDocuments: jest.fn(async () => []),
      getContextSettings: async () => ({ maxChars: 250, maxChunks: 2, topK: 3 }),
      getActiveDocument: () => ({ path: '/notes/a.md', dir: '/notes', title: 'a.md', text: 'note' }),
    });
    const { container } = mount(deps);
    enableContext(container);
    sendMessage(container, 'passage detail');
    await settle();

    expect(ragQuery).toHaveBeenCalledWith(
      expect.objectContaining({ topK: 3, engine: 'hybrid', dir: '/notes' })
    );
    const system = deps.complete.mock.calls[0][0].system;
    expect(system).toContain('(Some document context was truncated to fit the context budget.)');
  });
});

describe('AI chat — /compact command', () => {
  test('/compact summarises history, stores a summary and uses it on the next turn', async () => {
    const conversation = {
      id: 'c-compact',
      title: 'Long chat',
      messages: [
        { role: 'user', content: 'We decided to use Fira Code.' },
        { role: 'assistant', content: 'Noted — Fira Code it is.' },
      ],
      createdAt: 100,
      updatedAt: 200,
    };
    const saveConversations = jest.fn(async () => {});
    const deps = makeDeps({
      loadConversations: jest.fn(async () => [conversation]),
      saveConversations,
      complete: jest.fn(async (request) => {
        if (String(request.system || '').includes('compact an ongoing conversation')) {
          return { content: '- Decision: use Fira Code.' };
        }
        return { content: 'Next reply' };
      }),
    });
    const { container } = mount(deps);
    await flush();

    container.querySelector('[data-role="input"]').value = '/compact focus on decisions';
    container.querySelector('[data-role="send"]').click();
    await settle();

    const compactCall = deps.complete.mock.calls[0][0];
    expect(compactCall.system).toContain('compact an ongoing conversation');
    expect(compactCall.system).toContain('focus on decisions');
    expect(compactCall.messages[0].content).toContain('We decided to use Fira Code.');

    const summaryCard = container.querySelector('[data-role="summary"]');
    expect(summaryCard).not.toBeNull();
    expect(summaryCard.textContent).toContain('Decision: use Fira Code.');
    const saved = saveConversations.mock.calls[saveConversations.mock.calls.length - 1][0][0];
    expect(saved.summary).toBe('- Decision: use Fira Code.');
    expect(saved.messages).toEqual([]);

    // Next message includes the compacted summary in its system prompt.
    deps.complete.mockClear();
    container.querySelector('[data-role="input"]').value = 'What font did we pick?';
    container.querySelector('[data-role="send"]').click();
    await settle();
    const nextRequest = deps.complete.mock.calls[0][0];
    expect(nextRequest.system).toContain('Decision: use Fira Code.');
    expect(nextRequest.messages).toEqual([{ role: 'user', content: 'What font did we pick?' }]);
  });

  test('/compact reports nothing to compact and failures restore input', async () => {
    const conversation = {
      id: 'c-one',
      title: 'Chat',
      messages: [{ role: 'user', content: 'hello' }],
      createdAt: 1,
      updatedAt: 2,
    };
    const deps = makeDeps({
      loadConversations: jest.fn(async () => [conversation]),
      complete: jest.fn(async () => ({ error: 'Provider offline' })),
    });
    const { container } = mount(deps);
    await flush();
    const input = container.querySelector('[data-role="input"]');
    input.value = '/compact';
    container.querySelector('[data-role="send"]').click();
    await settle();
    expect(deps.complete).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-role="chat-status"]').textContent).toContain(
      'Compact failed'
    );
    expect(input.value).toBe('/compact');
    expect(container.querySelector('[data-role="summary"]')).toBeNull();
  });

  test('/compact with no history says nothing to compact', async () => {
    const conversation = {
      id: 'c-empty',
      title: 'New chat',
      messages: [],
      createdAt: 1,
      updatedAt: 2,
    };
    const deps = makeDeps({ loadConversations: jest.fn(async () => [conversation]) });
    const { container } = mount(deps);
    await flush();
    const input = container.querySelector('[data-role="input"]');
    input.value = '/compact';
    container.querySelector('[data-role="send"]').click();
    await settle();
    expect(deps.complete).not.toHaveBeenCalled();
    expect(container.querySelector('[data-role="chat-status"]').textContent).toContain(
      'Nothing to compact'
    );
  });
});

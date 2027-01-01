/** @jest-environment jsdom */

/**
 * AI chat panel — folder context, image attachments and vision guard tests.
 */

const { renderChatPanel } = require('../src/plugins/built-in/ai-assistant/chat-panel');
const { DEFAULT_TITLE } = require('../src/plugins/built-in/ai-assistant/conversations');

const PNG_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';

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

function imageFile(name = 'photo.png', overrides = {}) {
  return { name, type: 'image/png', size: 12, ...overrides };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('AI chat — folder context', () => {
  const docs = [
    {
      path: '/tmp/notes/curing.md',
      title: 'curing.md',
      text: 'Concrete curing requires water for seven days.',
    },
  ];

  test('attach-folder is shown only when a folder picker is available', () => {
    const { container: without } = mount(makeDeps());
    expect(without.querySelector('[data-role="attach-folder"]').hidden).toBe(true);

    const { container } = mount(makeDeps({ pickFolder: jest.fn() }));
    const button = container.querySelector('[data-role="attach-folder"]');
    expect(button.hidden).toBe(false);
    expect(button.classList.contains('hidden')).toBe(false);
  });

  test('picking a folder shows a chip, enables context and persists with the chat', async () => {
    const saveConversations = jest.fn();
    const getDocuments = jest.fn(async () => docs);
    const deps = makeDeps({
      pickFolder: jest.fn(async () => '/tmp/notes'),
      getDocuments,
      saveConversations,
    });
    const { container } = mount(deps);

    container.querySelector('[data-role="attach-folder"]').click();
    await flush();
    await flush();

    const chip = container.querySelector('[data-role="folder-chip"]');
    expect(chip.hidden).toBe(false);
    expect(chip.classList.contains('hidden')).toBe(false);
    expect(chip.title).toBe('/tmp/notes');
    expect(container.querySelector('[data-role="folder-name"]').textContent).toBe('notes');
    expect(container.querySelector('[data-role="use-context"]').checked).toBe(true);
    expect(container.querySelector('[data-role="context-status"]').textContent).toContain(
      'Folder attached'
    );
    expect(lastSaved(saveConversations)[0].folder).toBe('/tmp/notes');

    container.querySelector('[data-role="input"]').value = 'concrete curing water';
    container.querySelector('[data-role="send"]').click();
    await settle();

    expect(getDocuments).toHaveBeenCalledWith({ folder: '/tmp/notes' });
    const request = deps.complete.mock.calls[0][0];
    expect(request.system).toContain('/tmp/notes/curing.md');
    expect(request.system).toContain('Concrete curing requires water');
    expect(lastSaved(saveConversations)[0].folder).toBe('/tmp/notes');
  });

  test('remove-folder clears the chip and stops sending the folder in context', async () => {
    const saveConversations = jest.fn();
    const getDocuments = jest.fn(async () => docs);
    const deps = makeDeps({
      pickFolder: jest.fn(async () => '/tmp/notes'),
      getDocuments,
      saveConversations,
    });
    const { container } = mount(deps);
    container.querySelector('[data-role="attach-folder"]').click();
    await flush();
    await flush();

    container.querySelector('[data-role="clear-folder"]').click();
    const chip = container.querySelector('[data-role="folder-chip"]');
    expect(chip.hidden).toBe(true);
    expect(lastSaved(saveConversations)[0].folder).toBeUndefined();
    expect(container.querySelector('[data-role="context-status"]').textContent).toBe('');

    container.querySelector('[data-role="input"]').value = 'concrete curing';
    container.querySelector('[data-role="send"]').click();
    await settle();
    expect(getDocuments).toHaveBeenCalledWith();
  });

  test('folder is per conversation and restores when switching back', async () => {
    const first = makeConversation('c1', 'Folder chat', {
      updatedAt: 200,
      folder: '/tmp/notes',
      messages: [{ role: 'user', content: 'Earlier' }],
    });
    const second = makeConversation('c2', 'Plain chat', {
      updatedAt: 100,
      messages: [{ role: 'user', content: 'Other' }],
    });
    const { container } = mount(
      makeDeps({ loadConversations: jest.fn(async () => [first, second]) })
    );
    await flush();
    const select = container.querySelector('[data-role="conversation-select"]');
    expect(container.querySelector('[data-role="folder-chip"]').hidden).toBe(false);

    container.querySelector('[data-role="new-chat"]').click();
    expect(container.querySelector('[data-role="folder-chip"]').hidden).toBe(true);

    select.value = 'c2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(container.querySelector('[data-role="folder-chip"]').hidden).toBe(true);

    select.value = 'c1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(container.querySelector('[data-role="folder-chip"]').hidden).toBe(false);
    expect(container.querySelector('[data-role="folder-name"]').textContent).toBe('notes');
  });

  test('reports a folder picker failure without crashing', async () => {
    const deps = makeDeps({
      pickFolder: jest.fn(async () => {
        throw new Error('dialog failed');
      }),
    });
    const { container } = mount(deps);
    container.querySelector('[data-role="attach-folder"]').click();
    await flush();
    expect(container.querySelector('[data-role="chat-status"]').textContent).toBe(
      'Could not open folder picker.'
    );
  });
});

describe('AI chat — vision image attachments', () => {
  test('addImageFiles shows a preview tray and send includes images in the request', async () => {
    const saveConversations = jest.fn();
    const deps = makeDeps({
      readFileAsDataUrl: jest.fn(async () => PNG_URL),
      saveConversations,
    });
    const { container, api } = mount(deps);

    const added = await api.addImageFiles([imageFile()]);
    expect(added).toHaveLength(1);
    const tray = container.querySelector('[data-role="attachments"]');
    expect(tray.hidden).toBe(false);
    expect(tray.querySelector('img').getAttribute('alt')).toBe('photo.png');
    expect(tray.querySelector('img').getAttribute('src')).toBe(PNG_URL);

    container.querySelector('[data-role="input"]').value = 'What is this picture?';
    container.querySelector('[data-role="send"]').click();
    await settle();

    const request = deps.complete.mock.calls[0][0];
    expect(request.messages).toHaveLength(1);
    expect(request.messages[0].content).toBe('What is this picture?');
    expect(request.messages[0].attachments).toHaveLength(1);
    expect(request.messages[0].attachments[0]).toMatchObject({
      name: 'photo.png',
      mime: 'image/png',
      dataUrl: PNG_URL,
    });
    expect(request.messages[0].attachments[0].size).toBeGreaterThan(0);

    expect(container.querySelector('[data-role="attachments"]').hidden).toBe(true);
    const bubbleImg = container.querySelector(
      '[data-role="message"][data-index="0"] .ai-chat-msg-image'
    );
    expect(bubbleImg).not.toBeNull();
    expect(bubbleImg.getAttribute('src')).toBe(PNG_URL);
    expect(bubbleImg.getAttribute('alt')).toBe('photo.png');

    const saved = lastSaved(saveConversations);
    expect(saved[0].messages[0].attachments).toHaveLength(1);
    expect(saved[0].messages[0].attachments[0].name).toBe('photo.png');
  });

  test('sends image-only messages and derives the chat title from the image name', async () => {
    const saveConversations = jest.fn();
    const deps = makeDeps({
      readFileAsDataUrl: jest.fn(async () => PNG_URL),
      saveConversations,
    });
    const { container, api } = mount(deps);
    await api.addImageFiles([imageFile('diagram.png')]);

    container.querySelector('[data-role="send"]').click();
    await settle();

    const request = deps.complete.mock.calls[0][0];
    expect(request.messages[0].content).toBe('');
    expect(request.messages[0].attachments[0].name).toBe('diagram.png');
    expect(container.querySelector('[data-role="messages"]').textContent).toContain(
      'Assistant reply'
    );
    const saved = lastSaved(saveConversations);
    expect(saved[0].title).toContain('Image: diagram.png');
  });

  test('removing a pending attachment via the tray clears it', async () => {
    const deps = makeDeps({ readFileAsDataUrl: jest.fn(async () => PNG_URL) });
    const { container, api } = mount(deps);
    await api.addImageFiles([imageFile()]);
    expect(container.querySelectorAll('.ai-chat-pending-item')).toHaveLength(1);
    container.querySelector('[data-role="remove-attachment"]').click();
    expect(container.querySelectorAll('.ai-chat-pending-item')).toHaveLength(0);
    expect(container.querySelector('[data-role="attachments"]').hidden).toBe(true);
    expect(api.getPendingAttachments()).toEqual([]);
  });

  test('editing a sent message restores both its text and attachments', async () => {
    const conversation = makeConversation('c1', DEFAULT_TITLE, {
      updatedAt: 200,
      messages: [
        {
          role: 'user',
          content: 'Look at this',
          attachments: [
            {
              id: 'a1',
              name: 'photo.png',
              mime: 'image/png',
              size: 12,
              dataUrl: PNG_URL,
            },
          ],
        },
        { role: 'assistant', content: 'A reply' },
      ],
    });
    const { container } = mount(
      makeDeps({ loadConversations: jest.fn(async () => [conversation]) })
    );
    await flush();

    container.querySelector('[data-role="message"][data-index="0"] [data-action="edit"]').click();
    expect(container.querySelector('[data-role="input"]').value).toBe('Look at this');
    expect(container.querySelectorAll('.ai-chat-pending-item')).toHaveLength(1);
    expect(container.querySelector('[data-role="chat-status"]').textContent).toBe(
      'Editing message — Send to resend.'
    );
  });

  test('validates unsupported types, oversize files and the per-message limits', async () => {
    const deps = makeDeps({ readFileAsDataUrl: jest.fn(async () => PNG_URL) });
    const { container, api } = mount(deps);

    const unsupported = await api.addImageFiles([
      { name: 'notes.txt', type: 'text/plain', size: 10 },
    ]);
    expect(unsupported).toEqual([]);
    expect(container.querySelector('[data-role="chat-status"]').textContent).toBe(
      'Unsupported image type. Use PNG, JPEG, WebP or GIF.'
    );

    const tooLarge = await api.addImageFiles([
      { name: 'huge.png', type: 'image/png', size: 6 * 1024 * 1024 },
    ]);
    expect(tooLarge).toEqual([]);
    expect(container.querySelector('[data-role="chat-status"]').textContent).toBe(
      'Image is too large (maximum 5 MB).'
    );

    const many = await api.addImageFiles([
      imageFile('a.png'),
      imageFile('b.png'),
      imageFile('c.png'),
      imageFile('d.png'),
      imageFile('e.png'),
    ]);
    expect(many).toHaveLength(4);
    expect(container.querySelectorAll('.ai-chat-pending-item')).toHaveLength(4);
    expect(container.querySelector('[data-role="chat-status"]').textContent).toBe(
      'Too many images (maximum 4 per message).'
    );
  });

  test('built-in Local GGUF is text-only: attachment controls are guarded', async () => {
    const deps = makeDeps({
      statusInfo: { provider: 'local-gguf', model: 'model.gguf', configured: true },
      readFileAsDataUrl: jest.fn(async () => PNG_URL),
    });
    const { container, api } = mount(deps);
    expect(container.querySelector('[data-role="attach-image"]').disabled).toBe(true);
    const hint = container.querySelector('[data-role="vision-hint"]');
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toContain('Local GGUF is text-only');

    const added = await api.addImageFiles([imageFile()]);
    expect(added).toEqual([]);
    expect(container.querySelector('[data-role="chat-status"]').textContent).toContain(
      'Local GGUF is text-only'
    );
  });

  test('switching to Local GGUF with pending images disables Send until removed', async () => {
    const deps = makeDeps({ readFileAsDataUrl: jest.fn(async () => PNG_URL) });
    const { container, api } = mount(deps);
    await api.addImageFiles([imageFile()]);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);

    api.updateStatus({ provider: 'local-gguf', model: 'model.gguf', configured: true });
    expect(container.querySelector('[data-role="attach-image"]').disabled).toBe(true);
    expect(container.querySelector('[data-role="vision-hint"]').hidden).toBe(false);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(true);

    api.updateStatus({ provider: 'lmstudio', model: 'local-model', configured: true });
    expect(container.querySelector('[data-role="attach-image"]').disabled).toBe(false);
    expect(container.querySelector('[data-role="vision-hint"]').hidden).toBe(true);
    expect(container.querySelector('[data-role="send"]').disabled).toBe(false);
  });
});

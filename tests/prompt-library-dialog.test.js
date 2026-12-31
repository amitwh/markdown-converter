/**
 * @jest-environment jsdom
 *
 * Tests for the reusable CAMS2 Prompt Library dialog (v5, M3.6). Exercises the
 * real modal DOM with injected library/run/copy adapters.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager for the dialog
window.Lucide = { createIcons: jest.fn() };

const { BUILT_IN_PROMPTS } = require('../src/plugins/built-in/ai-assistant/prompt-library');
const {
  showPromptLibraryDialog,
  closePromptLibraryDialog,
  isPromptLibraryDialogOpen,
} = require('../src/renderer/prompt-library-dialog');

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

function baseDeps(overrides = {}) {
  return {
    getLibrary: jest.fn(() => ({ custom: [], disabledBuiltIns: [] })),
    saveLibrary: jest.fn(),
    onRun: jest.fn(),
    copyText: jest.fn(() => Promise.resolve()),
    notify: jest.fn(),
    ...overrides,
  };
}

function dialogEl() {
  return document.getElementById('prompt-library-dialog');
}

function statusEl() {
  return document.getElementById('prompt-library-status');
}

function statusText() {
  return statusEl().textContent;
}

function activeCards() {
  return Array.from(document.querySelectorAll('#prompt-library-list .prompt-library-card'));
}

function disabledCards() {
  return Array.from(
    document.querySelectorAll('#prompt-library-disabled-list .prompt-library-card')
  );
}

function cardById(id) {
  return dialogEl().querySelector(`[data-prompt-id="${id}"]`);
}

function activeCardById(id) {
  return dialogEl().querySelector(`#prompt-library-list [data-prompt-id="${id}"]`);
}

function searchInput() {
  return document.getElementById('prompt-library-search');
}

function categorySelect() {
  return document.getElementById('prompt-library-category');
}

function contextInput() {
  return document.getElementById('prompt-library-context');
}

function formEl() {
  return document.getElementById('prompt-library-form');
}

function formHeading() {
  return document.getElementById('prompt-library-form-heading');
}

function setSearch(value) {
  searchInput().value = value;
  searchInput().dispatchEvent(new Event('input', { bubbles: true }));
}

function setCategory(value) {
  categorySelect().value = value;
  categorySelect().dispatchEvent(new Event('change', { bubbles: true }));
}

function setToggle(card, enabled) {
  const toggle = card.querySelector('[data-action="toggle"]');
  toggle.checked = enabled;
  toggle.dispatchEvent(new Event('change', { bubbles: true }));
}

function clickAction(card, action) {
  card.querySelector(`[data-action="${action}"]`).click();
}

function fillForm(values = {}) {
  document.getElementById('prompt-library-form-title').value = values.title || '';
  document.getElementById('prompt-library-form-category').value = values.category || '';
  document.getElementById('prompt-library-form-description').value = values.description || '';
  document.getElementById('prompt-library-form-system').value = values.system || '';
  document.getElementById('prompt-library-form-user-template').value = values.userTemplate || '';
}

function openNewForm() {
  document.getElementById('prompt-library-new').click();
}

function saveForm() {
  dialogEl().querySelector('[data-action="save"]').click();
}

function customPrompt(overrides = {}) {
  return {
    id: 'custom_1',
    title: 'Custom Prompt',
    category: 'Writing',
    description: 'A custom description.',
    system: 'You are a custom assistant.',
    userTemplate: 'Custom template: {{input}}',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

afterEach(async () => {
  closePromptLibraryDialog();
  await flush();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('Prompt Library dialog shell', () => {
  it('opens the CAMS2 modal shell and lists every built-in prompt', async () => {
    const promise = showPromptLibraryDialog(baseDeps());

    expect(isPromptLibraryDialogOpen()).toBe(true);
    expect(dialogEl()).not.toBeNull();
    expect(dialogEl().classList.contains('open')).toBe(true);
    expect(dialogEl().getAttribute('role')).toBe('dialog');
    expect(dialogEl().getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById('prompt-library-title').textContent).toBe('Prompt Library');
    expect(dialogEl().querySelector('.modal-close i[data-lucide="x"]')).not.toBeNull();
    expect(document.getElementById('prompt-library-close-footer').textContent).toBe('Close');

    const cards = activeCards();
    expect(cards).toHaveLength(BUILT_IN_PROMPTS.length);

    const summarize = activeCardById('builtin-summarize');
    expect(summarize.dataset.source).toBe('built-in');
    expect(summarize.querySelector('.prompt-library-card-title').textContent).toBe('Summarize');
    expect(summarize.querySelector('.prompt-library-badge--category').textContent).toBe('Writing');
    expect(summarize.querySelector('.prompt-library-badge--built-in').textContent).toBe('Built-in');
    expect(summarize.querySelector('.prompt-library-card-description').textContent).toMatch(
      /summary/i
    );
    expect(summarize.querySelector('.prompt-library-card-preview').textContent).toContain(
      '{{selection}}'
    );
    expect(summarize.querySelector('[data-action="run"]')).not.toBeNull();
    expect(summarize.querySelector('[data-action="copy"]')).not.toBeNull();
    expect(summarize.querySelector('[data-action="toggle"]').checked).toBe(true);

    document.getElementById('prompt-library-close-footer').click();
    await expect(promise).resolves.toBe(false);
  });

  it('renders custom prompts from getLibrary with custom badge and edit/delete actions', async () => {
    const library = { custom: [customPrompt({ id: 'custom_1' })], disabledBuiltIns: [] };
    const promise = showPromptLibraryDialog(baseDeps({ getLibrary: jest.fn(() => library) }));

    const card = activeCardById('custom_1');
    expect(card).not.toBeNull();
    expect(card.dataset.source).toBe('custom');
    expect(card.querySelector('.prompt-library-card-title').textContent).toBe('Custom Prompt');
    expect(card.querySelector('.prompt-library-badge--custom').textContent).toBe('Custom');
    expect(card.querySelector('.prompt-library-card-description').textContent).toBe(
      'A custom description.'
    );
    expect(card.querySelector('.prompt-library-card-preview').textContent).toBe(
      'Custom template: {{input}}'
    );
    expect(card.querySelector('[data-action="edit"]')).not.toBeNull();
    expect(card.querySelector('[data-action="delete"]')).not.toBeNull();
    expect(card.querySelector('[data-action="toggle"]')).toBeNull();

    dialogEl().querySelector('.modal-close').click();
    await expect(promise).resolves.toBe(false);
  });

  it('loads an async library and shows a loading state while pending', async () => {
    let resolveLibrary;
    const getLibrary = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveLibrary = resolve;
        })
    );
    const promise = showPromptLibraryDialog(baseDeps({ getLibrary }));

    expect(dialogEl().querySelector('#prompt-library-list .prompt-library-empty').textContent).toBe(
      'Loading prompts…'
    );

    resolveLibrary({
      custom: [customPrompt({ id: 'custom_async', title: 'Async Prompt' })],
      disabledBuiltIns: [],
    });
    await flush();

    const card = activeCardById('custom_async');
    expect(card).not.toBeNull();
    expect(card.querySelector('.prompt-library-card-title').textContent).toBe('Async Prompt');
    expect(activeCards()).toHaveLength(BUILT_IN_PROMPTS.length + 1);

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows an error status when getLibrary fails and still renders built-ins', async () => {
    const deps = baseDeps({
      getLibrary: jest.fn(() => {
        throw new Error('Storage broken');
      }),
    });
    const promise = showPromptLibraryDialog(deps);

    expect(statusText()).toBe('Storage broken');
    expect(statusEl().classList.contains('prompt-library-status--error')).toBe(true);
    expect(activeCards()).toHaveLength(BUILT_IN_PROMPTS.length);
    expect(deps.notify).toHaveBeenCalledWith('Storage broken', 'error');

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Prompt Library search and filtering', () => {
  it('filters prompts by search across title, description, category and system', async () => {
    const promise = showPromptLibraryDialog(baseDeps());

    setSearch('proofread');
    expect(activeCards().map((card) => card.dataset.promptId)).toEqual(['builtin-proofread']);

    setSearch('secretary');
    expect(activeCards().map((card) => card.dataset.promptId)).toEqual(['builtin-meeting-minutes']);

    setSearch('Keep a Changelog');
    expect(activeCards().map((card) => card.dataset.promptId)).toEqual(['builtin-changelog']);

    setSearch('BUSINESS');
    expect(activeCards()).toHaveLength(3);

    setSearch('zzzz-no-match');
    expect(activeCards()).toHaveLength(0);
    expect(dialogEl().querySelector('#prompt-library-list .prompt-library-empty').textContent).toBe(
      'No prompts match your search.'
    );

    setSearch('');
    expect(activeCards()).toHaveLength(BUILT_IN_PROMPTS.length);

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('filters prompts by category and includes custom categories in the select', async () => {
    const library = {
      custom: [customPrompt({ id: 'custom_1', title: 'Alpha', category: 'Research' })],
      disabledBuiltIns: [],
    };
    const promise = showPromptLibraryDialog(baseDeps({ getLibrary: jest.fn(() => library) }));

    const options = Array.from(categorySelect().options).map((option) => option.value);
    expect(options).toEqual(['All', 'Business', 'Editing', 'Research', 'Technical', 'Writing']);

    setCategory('Technical');
    const technicalCards = activeCards();
    expect(technicalCards).toHaveLength(3);
    technicalCards.forEach((card) => {
      expect(card.querySelector('.prompt-library-badge--category').textContent).toBe('Technical');
    });

    setCategory('Research');
    expect(activeCards().map((card) => card.dataset.promptId)).toEqual(['custom_1']);

    setCategory('All');
    expect(activeCards()).toHaveLength(BUILT_IN_PROMPTS.length + 1);

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('combines search and category filters and shows the empty state', async () => {
    const promise = showPromptLibraryDialog(baseDeps());

    setCategory('Technical');
    setSearch('proofread');
    expect(activeCards()).toHaveLength(0);
    expect(dialogEl().querySelector('#prompt-library-list .prompt-library-empty').textContent).toBe(
      'No prompts match your search.'
    );

    setSearch('release');
    expect(activeCards().map((card) => card.dataset.promptId)).toEqual([
      'builtin-changelog',
      'builtin-release-notes',
    ]);

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Prompt Library running and copying', () => {
  it('runs a prompt with the context mapped to input, selection and document, then resolves true', async () => {
    const deps = baseDeps();
    const promise = showPromptLibraryDialog(deps);
    contextInput().value = 'The quarterly report shows growth.';

    const card = activeCardById('builtin-summarize');
    clickAction(card, 'run');

    await expect(promise).resolves.toBe(true);
    expect(isPromptLibraryDialogOpen()).toBe(false);
    expect(deps.onRun).toHaveBeenCalledTimes(1);

    const [prompt, rendered] = deps.onRun.mock.calls[0];
    expect(prompt.id).toBe('builtin-summarize');
    expect(prompt.title).toBe('Summarize');
    expect(prompt.source).toBe('built-in');
    expect(rendered).toBe('Summarize the following text:\n\nThe quarterly report shows growth.');
  });

  it('maps the context textarea to all three document tokens and leaves title empty', async () => {
    const library = {
      custom: [
        customPrompt({
          id: 'custom_ctx',
          title: 'Context Check',
          userTemplate: '[{{input}}|{{selection}}|{{document}}|{{title}}]',
        }),
      ],
      disabledBuiltIns: [],
    };
    const deps = baseDeps({ getLibrary: jest.fn(() => library) });
    const promise = showPromptLibraryDialog(deps);
    contextInput().value = 'CTX';

    clickAction(activeCardById('custom_ctx'), 'run');

    await expect(promise).resolves.toBe(true);
    expect(deps.onRun.mock.calls[0][1]).toBe('[CTX|CTX|CTX|]');
  });

  it('renders missing context tokens as empty strings', async () => {
    const deps = baseDeps();
    const promise = showPromptLibraryDialog(deps);

    clickAction(activeCardById('builtin-summarize'), 'run');

    await expect(promise).resolves.toBe(true);
    expect(deps.onRun.mock.calls[0][1]).toBe('Summarize the following text:\n\n');
  });

  it('waits for an async onRun and closes after it resolves', async () => {
    const deps = baseDeps({ onRun: jest.fn(() => Promise.resolve()) });
    const promise = showPromptLibraryDialog(deps);

    clickAction(activeCardById('builtin-proofread'), 'run');
    expect(isPromptLibraryDialogOpen()).toBe(true);
    await flush();

    await expect(promise).resolves.toBe(true);
    expect(isPromptLibraryDialogOpen()).toBe(false);
  });

  it('shows an error and stays open when onRun rejects or throws', async () => {
    const rejecting = baseDeps({
      onRun: jest.fn(() => Promise.reject(new Error('Provider offline'))),
    });
    const promise = showPromptLibraryDialog(rejecting);

    clickAction(activeCardById('builtin-proofread'), 'run');
    await flush();
    expect(statusText()).toBe('Provider offline');
    expect(statusEl().classList.contains('prompt-library-status--error')).toBe(true);
    expect(isPromptLibraryDialogOpen()).toBe(true);

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);

    const throwing = baseDeps({
      onRun: jest.fn(() => {
        throw new Error('Run failed');
      }),
    });
    const secondPromise = showPromptLibraryDialog(throwing);
    clickAction(activeCardById('builtin-proofread'), 'run');
    expect(statusText()).toBe('Run failed');
    expect(isPromptLibraryDialogOpen()).toBe(true);

    closePromptLibraryDialog();
    await expect(secondPromise).resolves.toBe(false);
  });

  it('copies the system prompt and rendered user prompt via copyText', async () => {
    const deps = baseDeps();
    const promise = showPromptLibraryDialog(deps);
    contextInput().value = 'hello world';

    clickAction(activeCardById('builtin-proofread'), 'copy');
    await flush();

    expect(deps.copyText).toHaveBeenCalledTimes(1);
    const copied = deps.copyText.mock.calls[0][0];
    const proofread = BUILT_IN_PROMPTS.find((prompt) => prompt.id === 'builtin-proofread');
    expect(copied).toBe(`${proofread.system}\n\nProofread this text:\n\nhello world`);
    expect(statusText()).toBe('Prompt copied to clipboard.');
    expect(statusEl().classList.contains('prompt-library-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Prompt copied to clipboard.', 'success');
    expect(isPromptLibraryDialogOpen()).toBe(true);

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('copies only the rendered prompt when the custom prompt has no system text', async () => {
    const library = {
      custom: [customPrompt({ id: 'custom_copy', system: '', userTemplate: 'Hello {{input}}' })],
      disabledBuiltIns: [],
    };
    const deps = baseDeps({ getLibrary: jest.fn(() => library) });
    const promise = showPromptLibraryDialog(deps);
    contextInput().value = 'World';

    clickAction(activeCardById('custom_copy'), 'copy');
    await flush();

    expect(deps.copyText).toHaveBeenCalledWith('Hello World');

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows a copy error and stays open when copyText rejects', async () => {
    const deps = baseDeps({
      copyText: jest.fn(() => Promise.reject(new Error('Clipboard denied'))),
    });
    const promise = showPromptLibraryDialog(deps);

    clickAction(activeCardById('builtin-proofread'), 'copy');
    await flush();

    expect(statusText()).toBe('Clipboard denied');
    expect(statusEl().classList.contains('prompt-library-status--error')).toBe(true);
    expect(isPromptLibraryDialogOpen()).toBe(true);

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Prompt Library custom prompt management', () => {
  it('creates a custom prompt inline, saves the normalized library and shows the new card', async () => {
    const deps = baseDeps();
    const promise = showPromptLibraryDialog(deps);

    openNewForm();
    expect(formEl().classList.contains('hidden')).toBe(false);
    expect(formHeading().textContent).toBe('New prompt');

    fillForm({
      title: 'My Summary',
      category: 'Writing',
      description: 'A custom summary',
      system: 'Be brief.',
      userTemplate: 'Summarize {{document}}',
    });
    saveForm();

    expect(deps.saveLibrary).toHaveBeenCalledTimes(1);
    const saved = deps.saveLibrary.mock.calls[0][0];
    expect(saved.custom).toHaveLength(1);
    expect(saved.custom[0].id).toMatch(/^custom_/);
    expect(saved.custom[0].title).toBe('My Summary');
    expect(saved.custom[0].category).toBe('Writing');
    expect(saved.custom[0].description).toBe('A custom summary');
    expect(saved.custom[0].system).toBe('Be brief.');
    expect(saved.custom[0].userTemplate).toBe('Summarize {{document}}');
    expect(saved.disabledBuiltIns).toEqual([]);

    expect(formEl().classList.contains('hidden')).toBe(true);
    expect(statusText()).toBe('Prompt saved.');
    expect(statusEl().classList.contains('prompt-library-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Prompt saved.', 'success');

    const card = cardById(saved.custom[0].id);
    expect(card).not.toBeNull();
    expect(card.querySelector('.prompt-library-card-title').textContent).toBe('My Summary');
    expect(card.querySelector('.prompt-library-badge--custom').textContent).toBe('Custom');

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('defaults a blank category to General when creating', async () => {
    const deps = baseDeps();
    const promise = showPromptLibraryDialog(deps);

    openNewForm();
    fillForm({ title: 'No Category', userTemplate: 'Run {{input}}' });
    saveForm();

    const saved = deps.saveLibrary.mock.calls[0][0];
    expect(saved.custom[0].category).toBe('General');

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows validation errors for invalid forms and keeps the form open', async () => {
    const deps = baseDeps();
    const promise = showPromptLibraryDialog(deps);

    openNewForm();
    fillForm({ title: '', userTemplate: 'Do {{input}}' });
    saveForm();
    expect(statusText()).toBe('Title is required.');
    expect(statusEl().classList.contains('prompt-library-status--error')).toBe(true);
    expect(deps.saveLibrary).not.toHaveBeenCalled();
    expect(formEl().classList.contains('hidden')).toBe(false);

    fillForm({ title: 'Valid title', userTemplate: '   ' });
    saveForm();
    expect(statusText()).toBe('User prompt template is required.');
    expect(deps.saveLibrary).not.toHaveBeenCalled();

    fillForm({ title: 'Valid title', userTemplate: 'x'.repeat(8001) });
    saveForm();
    expect(statusText()).toBe('User prompt template must be 8000 characters or fewer.');
    expect(deps.saveLibrary).not.toHaveBeenCalled();
    expect(formEl().classList.contains('hidden')).toBe(false);

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows a save error from a rejected saveLibrary without throwing', async () => {
    const deps = baseDeps({
      saveLibrary: jest.fn(() => Promise.reject(new Error('Disk full'))),
    });
    const promise = showPromptLibraryDialog(deps);

    openNewForm();
    fillForm({ title: 'Persisted?', userTemplate: 'Do {{input}}' });
    saveForm();
    await flush();

    expect(statusText()).toBe('Disk full');
    expect(statusEl().classList.contains('prompt-library-status--error')).toBe(true);
    expect(isPromptLibraryDialogOpen()).toBe(true);
    expect(dialogEl().querySelector('[data-prompt-id^="custom_"]')).not.toBeNull();

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows a synchronous saveLibrary failure and still renders the change', async () => {
    const deps = baseDeps({
      saveLibrary: jest.fn(() => {
        throw new Error('Read-only storage');
      }),
    });
    const promise = showPromptLibraryDialog(deps);

    openNewForm();
    fillForm({ title: 'Unsaved', userTemplate: 'Do {{input}}' });
    saveForm();

    expect(statusText()).toBe('Read-only storage');
    expect(statusEl().classList.contains('prompt-library-status--error')).toBe(true);
    expect(dialogEl().querySelector('[data-prompt-id^="custom_"]')).not.toBeNull();
    expect(isPromptLibraryDialogOpen()).toBe(true);

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('edits a custom prompt inline and saves the updated library', async () => {
    const initial = {
      custom: [customPrompt({ id: 'custom_edit', title: 'Old Title' })],
      disabledBuiltIns: [],
    };
    const snapshot = JSON.parse(JSON.stringify(initial));
    const deps = baseDeps({ getLibrary: jest.fn(() => initial) });
    const promise = showPromptLibraryDialog(deps);

    clickAction(activeCardById('custom_edit'), 'edit');
    expect(formEl().classList.contains('hidden')).toBe(false);
    expect(formHeading().textContent).toBe('Edit prompt');
    expect(document.getElementById('prompt-library-form-title').value).toBe('Old Title');
    expect(document.getElementById('prompt-library-form-category').value).toBe('Writing');
    expect(document.getElementById('prompt-library-form-description').value).toBe(
      'A custom description.'
    );
    expect(document.getElementById('prompt-library-form-system').value).toBe(
      'You are a custom assistant.'
    );
    expect(document.getElementById('prompt-library-form-user-template').value).toBe(
      'Custom template: {{input}}'
    );

    fillForm({
      title: 'New Title',
      category: 'Editing',
      description: 'New description',
      system: 'New system',
      userTemplate: 'New template: {{selection}}',
    });
    saveForm();

    expect(deps.saveLibrary).toHaveBeenCalledTimes(1);
    const saved = deps.saveLibrary.mock.calls[0][0];
    expect(saved.custom).toHaveLength(1);
    expect(saved.custom[0].id).toBe('custom_edit');
    expect(saved.custom[0].title).toBe('New Title');
    expect(saved.custom[0].category).toBe('Editing');
    expect(saved.custom[0].description).toBe('New description');
    expect(saved.custom[0].system).toBe('New system');
    expect(saved.custom[0].userTemplate).toBe('New template: {{selection}}');
    expect(saved.custom[0].createdAt).toBe('2026-01-01T00:00:00.000Z');

    expect(
      activeCardById('custom_edit').querySelector('.prompt-library-card-title').textContent
    ).toBe('New Title');
    expect(formEl().classList.contains('hidden')).toBe(true);
    expect(initial).toEqual(snapshot);

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('cancels the inline form without saving', async () => {
    const deps = baseDeps();
    const promise = showPromptLibraryDialog(deps);

    openNewForm();
    fillForm({ title: 'Discard me', userTemplate: 'Do {{input}}' });
    dialogEl().querySelector('[data-action="cancel-edit"]').click();

    expect(formEl().classList.contains('hidden')).toBe(true);
    expect(deps.saveLibrary).not.toHaveBeenCalled();
    expect(dialogEl().querySelector('[data-prompt-id^="custom_"]')).toBeNull();

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('deletes a custom prompt only after inline confirmation', async () => {
    const initial = { custom: [customPrompt({ id: 'custom_del' })], disabledBuiltIns: [] };
    const deps = baseDeps({ getLibrary: jest.fn(() => initial) });
    const promise = showPromptLibraryDialog(deps);

    clickAction(activeCardById('custom_del'), 'delete');
    expect(deps.saveLibrary).not.toHaveBeenCalled();
    expect(activeCardById('custom_del')).not.toBeNull();
    expect(activeCardById('custom_del').querySelector('[data-action="delete"]')).toBeNull();
    expect(
      activeCardById('custom_del').querySelector('[data-action="confirm-delete"]')
    ).not.toBeNull();
    expect(activeCardById('custom_del').textContent).toContain('Delete this prompt?');

    clickAction(activeCardById('custom_del'), 'cancel-delete');
    expect(activeCardById('custom_del')).not.toBeNull();
    expect(deps.saveLibrary).not.toHaveBeenCalled();

    clickAction(activeCardById('custom_del'), 'delete');
    clickAction(activeCardById('custom_del'), 'confirm-delete');

    expect(deps.saveLibrary).toHaveBeenCalledTimes(1);
    expect(deps.saveLibrary.mock.calls[0][0].custom).toEqual([]);
    expect(cardById('custom_del')).toBeNull();
    expect(statusText()).toBe('Prompt deleted.');
    expect(initial.custom).toHaveLength(1);

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Prompt Library built-in toggles', () => {
  it('disables and re-enables a built-in prompt through the card toggle', async () => {
    const deps = baseDeps();
    const promise = showPromptLibraryDialog(deps);

    let card = activeCardById('builtin-summarize');
    expect(card).not.toBeNull();
    setToggle(card, false);

    expect(deps.saveLibrary).toHaveBeenCalledTimes(1);
    expect(deps.saveLibrary.mock.calls[0][0].disabledBuiltIns).toEqual(['builtin-summarize']);
    expect(activeCardById('builtin-summarize')).toBeNull();

    card = dialogEl().querySelector(
      '#prompt-library-disabled-list [data-prompt-id="builtin-summarize"]'
    );
    expect(card).not.toBeNull();
    expect(card.classList.contains('prompt-library-card--disabled')).toBe(true);
    expect(card.querySelector('[data-action="toggle"]').checked).toBe(false);
    expect(card.querySelector('[data-action="run"]')).toBeNull();
    expect(card.querySelector('[data-action="copy"]')).toBeNull();
    expect(document.getElementById('prompt-library-disabled').classList.contains('hidden')).toBe(
      false
    );
    expect(statusText()).toBe('Disabled Summarize.');

    setToggle(card, true);
    expect(deps.saveLibrary).toHaveBeenCalledTimes(2);
    expect(deps.saveLibrary.mock.calls[1][0].disabledBuiltIns).toEqual([]);
    card = activeCardById('builtin-summarize');
    expect(card).not.toBeNull();
    expect(card.querySelector('[data-action="toggle"]').checked).toBe(true);
    expect(document.getElementById('prompt-library-disabled').classList.contains('hidden')).toBe(
      true
    );
    expect(statusText()).toBe('Enabled Summarize.');

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('lists persisted disabled built-ins separately and offers an empty state when all are disabled', async () => {
    const allDisabled = BUILT_IN_PROMPTS.map((prompt) => prompt.id);
    const deps = baseDeps({
      getLibrary: jest.fn(() => ({ custom: [], disabledBuiltIns: allDisabled })),
    });
    const promise = showPromptLibraryDialog(deps);

    expect(activeCards()).toHaveLength(0);
    expect(dialogEl().querySelector('#prompt-library-list .prompt-library-empty').textContent).toBe(
      'No prompts enabled. Enable a built-in below or create a custom prompt.'
    );
    expect(disabledCards()).toHaveLength(BUILT_IN_PROMPTS.length);
    expect(document.getElementById('prompt-library-disabled').classList.contains('hidden')).toBe(
      false
    );

    const firstDisabled = disabledCards()[0];
    expect(firstDisabled.querySelector('.prompt-library-card-preview')).not.toBeNull();
    expect(firstDisabled.querySelector('.prompt-library-card-description')).not.toBeNull();
    setToggle(firstDisabled, true);

    expect(activeCards()).toHaveLength(1);
    expect(deps.saveLibrary.mock.calls[0][0].disabledBuiltIns).toHaveLength(
      BUILT_IN_PROMPTS.length - 1
    );

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Prompt Library closing, reuse and escaping', () => {
  it('resolves false on Escape, X, footer Close and closePromptLibraryDialog', async () => {
    const escapePromise = showPromptLibraryDialog(baseDeps());
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    await expect(escapePromise).resolves.toBe(false);
    expect(isPromptLibraryDialogOpen()).toBe(false);

    const closePromise = showPromptLibraryDialog(baseDeps());
    dialogEl().querySelector('.modal-close').click();
    await expect(closePromise).resolves.toBe(false);

    const footerPromise = showPromptLibraryDialog(baseDeps());
    document.getElementById('prompt-library-close-footer').click();
    await expect(footerPromise).resolves.toBe(false);

    const programmaticPromise = showPromptLibraryDialog(baseDeps());
    expect(isPromptLibraryDialogOpen()).toBe(true);
    closePromptLibraryDialog();
    await expect(programmaticPromise).resolves.toBe(false);
    expect(isPromptLibraryDialogOpen()).toBe(false);
  });

  it('reuses a single modal element and resets transient controls between opens', async () => {
    const first = showPromptLibraryDialog(baseDeps());
    const modal = dialogEl();
    setSearch('proofread');
    setCategory('Editing');
    contextInput().value = 'stale context';
    document.getElementById('prompt-library-close-footer').click();
    await expect(first).resolves.toBe(false);

    const second = showPromptLibraryDialog(baseDeps());
    expect(dialogEl()).toBe(modal);
    expect(document.querySelectorAll('#prompt-library-dialog')).toHaveLength(1);
    expect(searchInput().value).toBe('');
    expect(contextInput().value).toBe('');
    expect(categorySelect().value).toBe('All');
    expect(activeCards()).toHaveLength(BUILT_IN_PROMPTS.length);

    closePromptLibraryDialog();
    await expect(second).resolves.toBe(false);
  });

  it('renders user-derived prompt fields and error messages as text, not markup', async () => {
    const payload = '<img src=x onerror="window.__xss=1">';
    const library = {
      custom: [
        customPrompt({
          id: 'custom_xss',
          title: payload,
          category: '<b>Cat</b>',
          description: '<script>window.__xss=2</script>',
          system: '<i>sys</i>',
          userTemplate: '<svg onload="window.__xss=3">{{input}}',
        }),
      ],
      disabledBuiltIns: [],
    };
    const deps = baseDeps({ getLibrary: jest.fn(() => library) });
    const promise = showPromptLibraryDialog(deps);

    const card = activeCardById('custom_xss');
    expect(card.querySelector('.prompt-library-card-title').textContent).toBe(payload);
    expect(card.querySelector('.prompt-library-card-description').textContent).toBe(
      '<script>window.__xss=2</script>'
    );
    expect(card.querySelector('.prompt-library-card-preview').textContent).toBe(
      '<svg onload="window.__xss=3">{{input}}'
    );
    expect(card.querySelector('img')).toBeNull();
    expect(card.querySelector('script')).toBeNull();
    expect(card.querySelector('svg')).toBeNull();
    const categoryOption = Array.from(categorySelect().options).find(
      (option) => option.value === '<b>Cat</b>'
    );
    expect(categoryOption).toBeTruthy();
    expect(categoryOption.textContent).toBe('<b>Cat</b>');
    expect(dialogEl().querySelector('option b')).toBeNull();
    expect(window.__xss).toBeUndefined();

    closePromptLibraryDialog();
    await expect(promise).resolves.toBe(false);

    const errorPromise = showPromptLibraryDialog(
      baseDeps({
        getLibrary: jest.fn(() => {
          throw new Error('<img src=x onerror="window.__xss=4">');
        }),
      })
    );
    expect(statusText()).toBe('<img src=x onerror="window.__xss=4">');
    expect(dialogEl().querySelector('img')).toBeNull();
    expect(window.__xss).toBeUndefined();

    closePromptLibraryDialog();
    await expect(errorPromise).resolves.toBe(false);
  });
});

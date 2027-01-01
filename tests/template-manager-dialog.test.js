/**
 * @jest-environment jsdom
 *
 * Tests for the CAMS2 Template & Snippet Manager dialog (v5 M5.7). Exercises
 * the real modal DOM with injected store adapters and file/editor callbacks.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager for the dialog
window.Lucide = { createIcons: jest.fn() };

const fs = require('fs');
const path = require('path');

const {
  showTemplateManagerDialog,
  closeTemplateManagerDialog,
  isTemplateManagerDialogOpen,
} = require('../src/renderer/template-manager-dialog');

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function builtInTemplate(overrides = {}) {
  return {
    id: 'blog-post',
    name: 'Blog Post',
    description: 'Article with frontmatter',
    category: 'Content',
    content: '# Blog Post Title\n\nWrite your introduction here.',
    builtIn: true,
    ...overrides,
  };
}

function customTemplate(overrides = {}) {
  return {
    id: 'custom-one',
    name: 'Custom One',
    description: 'My custom template',
    category: 'Writing',
    content: '# Custom One\n\nCustom body text',
    builtIn: false,
    ...overrides,
  };
}

function baseTemplates() {
  return [
    builtInTemplate(),
    builtInTemplate({
      id: 'meeting-notes',
      name: 'Meeting Notes',
      description: 'Agenda, notes, action items',
      category: 'Notes',
      content: '# Meeting Notes\n\nAgenda',
    }),
    customTemplate(),
  ];
}

function baseDeps(overrides = {}) {
  return {
    listTemplates: jest.fn(() => baseTemplates()),
    saveTemplate: jest.fn((template) => ({
      ...template,
      id: template.id || 'saved-template',
      builtIn: false,
    })),
    deleteTemplate: jest.fn(() => true),
    importTemplates: jest.fn(() => ({
      imported: 1,
      skipped: 0,
      errors: [],
      templates: [...baseTemplates(), customTemplate({ id: 'imported', name: 'Imported' })],
    })),
    exportTemplates: jest.fn(() => ({
      version: 1,
      exportedAt: '2027-01-01T12:00:00.000+05:30',
      templates: [customTemplate()],
    })),
    saveTextFile: jest.fn(() => ({ canceled: false, path: '/tmp/templates.json' })),
    openTextFile: jest.fn(() => ({
      path: '/tmp/import.json',
      content: JSON.stringify({ templates: [{ name: 'Imported', content: '# Imported' }] }),
    })),
    insertContent: jest.fn(),
    copyText: jest.fn(),
    notify: jest.fn(),
    ...overrides,
  };
}

function dialogEl() {
  return document.getElementById('template-manager-dialog');
}

function statusEl() {
  return document.getElementById('template-manager-status');
}

function statusText() {
  return statusEl().textContent;
}

function q(role) {
  const modal = dialogEl();
  return modal ? modal.querySelector(`[data-role="${role}"]`) : null;
}

function listEl() {
  return document.getElementById('template-manager-list');
}

function cards() {
  return Array.from(document.querySelectorAll('#template-manager-list .template-manager-card'));
}

function cardById(id) {
  const modal = dialogEl();
  if (!modal) return null;
  return modal.querySelector(`#template-manager-list [data-template-id="${id}"]`);
}

function clickRole(card, role) {
  const button = card.querySelector(`[data-role="${role}"]`);
  if (!button) throw new Error(`Missing action: ${role}`);
  button.click();
}

function searchInput() {
  return document.getElementById('template-manager-search');
}

function categorySelect() {
  return document.getElementById('template-manager-category');
}

function setSearch(value) {
  searchInput().value = value;
  searchInput().dispatchEvent(new Event('input', { bubbles: true }));
}

function setCategory(value) {
  categorySelect().value = value;
  categorySelect().dispatchEvent(new Event('change', { bubbles: true }));
}

function formEl() {
  return document.getElementById('template-manager-form');
}

function formHeading() {
  return document.getElementById('template-manager-form-heading');
}

function formError() {
  return document.getElementById('template-manager-form-error');
}

function formField(name) {
  return document.getElementById(`template-manager-form-${name}`);
}

function fillForm(values = {}) {
  formField('name').value = values.name ?? '';
  formField('description').value = values.description ?? '';
  formField('category').value = values.category ?? '';
  formField('content').value = values.content ?? '';
}

function openNewForm() {
  q('new').click();
}

function saveForm() {
  q('save').click();
}

function importErrors() {
  return document.getElementById('template-manager-import-errors');
}

function importErrorItems() {
  return Array.from(importErrors().querySelectorAll('li')).map((item) => item.textContent);
}

afterEach(async () => {
  jest.useRealTimers();
  closeTemplateManagerDialog();
  await flush();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  delete window.__xss;
});

describe('Template Manager dialog shell and listing', () => {
  it('opens the CAMS2 modal shell and lists built-in and custom templates', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    expect(isTemplateManagerDialogOpen()).toBe(true);
    expect(dialogEl()).not.toBeNull();
    expect(dialogEl().classList.contains('modal')).toBe(true);
    expect(dialogEl().classList.contains('open')).toBe(true);
    expect(dialogEl().querySelector('.modal-content').classList.contains('large')).toBe(true);
    expect(dialogEl().getAttribute('role')).toBe('dialog');
    expect(dialogEl().getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById('template-manager-title').textContent).toBe(
      'Templates & Snippets'
    );
    expect(dialogEl().querySelector('.modal-close i[data-lucide="x"]')).not.toBeNull();
    expect(dialogEl().querySelector('.modal-backdrop').hasAttribute('data-close')).toBe(true);
    expect(document.getElementById('template-manager-close-footer').textContent).toBe('Close');
    expect(statusEl().getAttribute('role')).toBe('status');
    expect(statusEl().getAttribute('aria-live')).toBe('polite');
    expect(statusEl().classList.contains('hidden')).toBe(true);
    expect(dialogEl().getAttribute('aria-busy')).toBe('false');
    expect(document.activeElement).toBe(searchInput());

    expect(q('summary').textContent).toBe('3 templates · 2 built-in · 1 custom');
    expect(cards()).toHaveLength(3);
    expect(deps.listTemplates).toHaveBeenCalledTimes(1);

    const builtIn = cardById('blog-post');
    expect(builtIn.dataset.builtIn).toBe('true');
    expect(builtIn.querySelector('.template-manager-card-title').textContent).toBe('Blog Post');
    expect(builtIn.querySelector('.template-manager-badge--category').textContent).toBe('Content');
    expect(builtIn.querySelector('.template-manager-badge--built-in').textContent).toBe('Built-in');
    expect(builtIn.querySelector('.template-manager-badge--custom')).toBeNull();
    expect(builtIn.querySelector('.template-manager-card-description').textContent).toBe(
      'Article with frontmatter'
    );
    expect(builtIn.querySelector('.template-manager-card-preview').textContent).toContain(
      '# Blog Post Title'
    );
    expect(builtIn.querySelector('[data-role="use"]')).not.toBeNull();
    expect(builtIn.querySelector('[data-role="duplicate"]')).not.toBeNull();
    expect(builtIn.querySelector('[data-role="edit"]')).toBeNull();
    expect(builtIn.querySelector('[data-role="delete"]')).toBeNull();

    const custom = cardById('custom-one');
    expect(custom.dataset.builtIn).toBe('false');
    expect(custom.querySelector('.template-manager-badge--custom').textContent).toBe('Custom');
    expect(custom.querySelector('.template-manager-badge--category').textContent).toBe('Writing');
    expect(custom.querySelector('[data-role="edit"]')).not.toBeNull();
    expect(custom.querySelector('[data-role="delete"]')).not.toBeNull();
    expect(custom.querySelector('[data-role="duplicate"]')).toBeNull();

    document.getElementById('template-manager-close-footer').click();
    await expect(promise).resolves.toBe(false);
    expect(isTemplateManagerDialogOpen()).toBe(false);
  });

  it('truncates long previews and labels empty content', async () => {
    const longContent = `# Long\n${'a'.repeat(300)}`;
    const deps = baseDeps({
      listTemplates: jest.fn(() => [
        customTemplate({ id: 'long', content: longContent }),
        customTemplate({ id: 'empty', name: 'Empty', content: '   ' }),
      ]),
    });
    const promise = showTemplateManagerDialog(deps);

    const longPreview = cardById('long').querySelector('.template-manager-card-preview');
    expect(longPreview.textContent).toHaveLength(161);
    expect(longPreview.textContent.endsWith('…')).toBe(true);
    expect(cardById('empty').querySelector('.template-manager-card-preview').textContent).toBe(
      '(No content)'
    );

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows a loading state with disabled controls while listTemplates is pending', async () => {
    const pending = deferred();
    const deps = baseDeps({ listTemplates: jest.fn(() => pending.promise) });
    const promise = showTemplateManagerDialog(deps);

    expect(q('new').disabled).toBe(true);
    expect(q('import').disabled).toBe(true);
    expect(q('export').disabled).toBe(true);
    expect(dialogEl().getAttribute('aria-busy')).toBe('true');
    expect(listEl().querySelector('.template-manager-empty').textContent).toBe(
      'Loading templates…'
    );

    pending.resolve(baseTemplates());
    await flush();

    expect(cards()).toHaveLength(3);
    expect(q('new').disabled).toBe(false);
    expect(q('import').disabled).toBe(false);
    expect(q('export').disabled).toBe(false);
    expect(dialogEl().getAttribute('aria-busy')).toBe('false');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('reports synchronous and asynchronous load failures and keeps the dialog usable', async () => {
    const syncDeps = baseDeps({
      listTemplates: jest.fn(() => {
        throw new Error('Storage offline');
      }),
    });
    const first = showTemplateManagerDialog(syncDeps);
    expect(statusText()).toBe('Storage offline');
    expect(statusEl().classList.contains('template-manager-status--error')).toBe(true);
    expect(syncDeps.notify).toHaveBeenCalledWith('Storage offline', 'error');
    expect(listEl().querySelector('.template-manager-empty').textContent).toBe(
      'No templates available.'
    );
    expect(q('new').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const asyncDeps = baseDeps({
      listTemplates: jest.fn(() => Promise.reject(new Error('Async failure'))),
    });
    const second = showTemplateManagerDialog(asyncDeps);
    await flush();
    expect(statusText()).toBe('Async failure');
    expect(statusEl().classList.contains('template-manager-status--error')).toBe(true);
    expect(q('new').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });

  it('shows the no-templates empty state', async () => {
    const deps = baseDeps({ listTemplates: jest.fn(() => []) });
    const promise = showTemplateManagerDialog(deps);

    expect(cards()).toHaveLength(0);
    expect(listEl().querySelector('.template-manager-empty').textContent).toBe(
      'No templates available.'
    );
    expect(q('summary').textContent).toBe('0 templates · 0 built-in · 0 custom');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Template Manager search and category filtering', () => {
  it('filters by search across name, description, category and content', async () => {
    const promise = showTemplateManagerDialog(baseDeps());

    setSearch('meeting');
    expect(cards().map((card) => card.dataset.templateId)).toEqual(['meeting-notes']);

    setSearch('frontmatter');
    expect(cards().map((card) => card.dataset.templateId)).toEqual(['blog-post']);

    setSearch('writing');
    expect(cards().map((card) => card.dataset.templateId)).toEqual(['custom-one']);

    setSearch('custom body');
    expect(cards().map((card) => card.dataset.templateId)).toEqual(['custom-one']);

    setSearch('zzzz-no-match');
    expect(cards()).toHaveLength(0);
    expect(listEl().querySelector('.template-manager-empty').textContent).toBe(
      'No templates match your search.'
    );

    setSearch('');
    expect(cards()).toHaveLength(3);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('filters by category and populates the category select and form datalist', async () => {
    const promise = showTemplateManagerDialog(baseDeps());

    const options = Array.from(categorySelect().options).map((option) => option.value);
    expect(options).toEqual(['All', 'Content', 'Notes', 'Writing']);
    expect(categorySelect().options[0].textContent).toBe('All categories');
    const datalistOptions = Array.from(
      document.getElementById('template-manager-category-options').options
    ).map((option) => option.value);
    expect(datalistOptions).toEqual(['Content', 'Notes', 'Writing']);

    setCategory('Content');
    expect(cards().map((card) => card.dataset.templateId)).toEqual(['blog-post']);
    setCategory('Writing');
    expect(cards().map((card) => card.dataset.templateId)).toEqual(['custom-one']);
    setCategory('All');
    expect(cards()).toHaveLength(3);

    setCategory('Notes');
    setSearch('blog');
    expect(cards()).toHaveLength(0);
    expect(listEl().querySelector('.template-manager-empty').textContent).toBe(
      'No templates match your search.'
    );

    setSearch('');
    setCategory('All');
    expect(cards()).toHaveLength(3);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Template Manager create and edit', () => {
  it('opens the new form, saves a trimmed payload without an id and adds the card', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    openNewForm();
    expect(formEl().classList.contains('hidden')).toBe(false);
    expect(formHeading().textContent).toBe('New template');
    expect(document.activeElement).toBe(formField('name'));

    fillForm({
      name: '  My Snippet  ',
      description: '  Reusable snippet  ',
      category: '  Writing  ',
      content: '# Snippet\n\nBody',
    });
    saveForm();

    expect(deps.saveTemplate).toHaveBeenCalledTimes(1);
    expect(deps.saveTemplate.mock.calls[0][0]).toEqual({
      name: 'My Snippet',
      description: 'Reusable snippet',
      category: 'Writing',
      content: '# Snippet\n\nBody',
    });
    expect(deps.saveTemplate.mock.calls[0][0]).not.toHaveProperty('id');

    const card = cardById('saved-template');
    expect(card).not.toBeNull();
    expect(card.querySelector('.template-manager-card-title').textContent).toBe('My Snippet');
    expect(card.querySelector('.template-manager-badge--custom').textContent).toBe('Custom');
    expect(formEl().classList.contains('hidden')).toBe(true);
    expect(statusText()).toBe('Template saved.');
    expect(statusEl().classList.contains('template-manager-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Template saved.', 'success');
    expect(q('summary').textContent).toBe('4 templates · 2 built-in · 2 custom');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('defaults a blank category to Custom', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    openNewForm();
    fillForm({ name: 'No Category', content: 'Body' });
    saveForm();

    expect(deps.saveTemplate.mock.calls[0][0].category).toBe('Custom');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('validates the form inline and marks invalid fields without calling saveTemplate', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    openNewForm();
    fillForm({ name: '   ', content: 'Body' });
    saveForm();
    expect(formError().textContent).toBe('Template name is required.');
    expect(formError().classList.contains('hidden')).toBe(false);
    expect(formField('name').getAttribute('aria-invalid')).toBe('true');
    expect(formField('content').getAttribute('aria-invalid')).toBeNull();
    expect(deps.saveTemplate).not.toHaveBeenCalled();
    expect(formEl().classList.contains('hidden')).toBe(false);

    fillForm({ name: 'Valid', content: '   ' });
    saveForm();
    expect(formError().textContent).toBe('Template content is required.');
    expect(formField('content').getAttribute('aria-invalid')).toBe('true');
    expect(formField('name').getAttribute('aria-invalid')).toBeNull();
    expect(deps.saveTemplate).not.toHaveBeenCalled();

    fillForm({ name: 'x'.repeat(121), content: 'Body' });
    saveForm();
    expect(formError().textContent).toBe('Name must be 120 characters or fewer.');
    expect(deps.saveTemplate).not.toHaveBeenCalled();

    fillForm({ name: 'Valid', description: 'd'.repeat(501), content: 'Body' });
    saveForm();
    expect(formError().textContent).toBe('Description must be 500 characters or fewer.');
    expect(deps.saveTemplate).not.toHaveBeenCalled();

    fillForm({ name: 'Valid', category: 'c'.repeat(61), content: 'Body' });
    saveForm();
    expect(formError().textContent).toBe('Category must be 60 characters or fewer.');
    expect(deps.saveTemplate).not.toHaveBeenCalled();

    fillForm({ name: 'Valid', content: 'x'.repeat(500001) });
    saveForm();
    expect(formError().textContent).toBe('Template content must be 500000 characters or fewer.');
    expect(deps.saveTemplate).not.toHaveBeenCalled();

    fillForm({ name: 'Valid', content: 'Body' });
    saveForm();
    expect(formError().classList.contains('hidden')).toBe(true);
    expect(deps.saveTemplate).toHaveBeenCalledTimes(1);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('cancels the form without saving', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    openNewForm();
    fillForm({ name: 'Discard', content: 'Body' });
    q('cancel-edit').click();

    expect(formEl().classList.contains('hidden')).toBe(true);
    expect(deps.saveTemplate).not.toHaveBeenCalled();
    expect(cardById('saved-template')).toBeNull();

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('edits a custom template, preserves its id and updates the card', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    clickRole(cardById('custom-one'), 'edit');
    expect(formEl().classList.contains('hidden')).toBe(false);
    expect(formHeading().textContent).toBe('Edit template');
    expect(formField('name').value).toBe('Custom One');
    expect(formField('description').value).toBe('My custom template');
    expect(formField('category').value).toBe('Writing');
    expect(formField('content').value).toBe('# Custom One\n\nCustom body text');
    expect(document.activeElement).toBe(formField('name'));

    fillForm({
      name: 'Custom One v2',
      description: 'Updated description',
      category: 'Editing',
      content: '# Custom One v2',
    });
    saveForm();

    expect(deps.saveTemplate).toHaveBeenCalledWith({
      id: 'custom-one',
      name: 'Custom One v2',
      description: 'Updated description',
      category: 'Editing',
      content: '# Custom One v2',
    });
    expect(cardById('custom-one').querySelector('.template-manager-card-title').textContent).toBe(
      'Custom One v2'
    );
    expect(
      cardById('custom-one').querySelector('.template-manager-card-description').textContent
    ).toBe('Updated description');
    expect(cards()).toHaveLength(3);
    expect(formEl().classList.contains('hidden')).toBe(true);
    expect(statusText()).toBe('Template updated.');
    expect(deps.notify).toHaveBeenCalledWith('Template updated.', 'success');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('duplicates a built-in template into a new custom copy', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    clickRole(cardById('blog-post'), 'duplicate');
    expect(formEl().classList.contains('hidden')).toBe(false);
    expect(formHeading().textContent).toBe('Duplicate template');
    expect(formField('name').value).toBe('Blog Post (copy)');
    expect(formField('description').value).toBe('Article with frontmatter');
    expect(formField('category').value).toBe('Content');
    expect(formField('content').value).toBe('# Blog Post Title\n\nWrite your introduction here.');

    formField('name').value = 'My Blog Post';
    saveForm();

    expect(deps.saveTemplate).toHaveBeenCalledWith({
      name: 'My Blog Post',
      description: 'Article with frontmatter',
      category: 'Content',
      content: '# Blog Post Title\n\nWrite your introduction here.',
    });
    expect(deps.saveTemplate.mock.calls[0][0]).not.toHaveProperty('id');
    expect(
      cardById('saved-template').querySelector('.template-manager-badge--custom').textContent
    ).toBe('Custom');
    expect(cards()).toHaveLength(4);
    expect(statusText()).toBe('Template duplicated.');
    expect(deps.notify).toHaveBeenCalledWith('Template duplicated.', 'success');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('shows save failures inline and keeps the form open for both sync and async errors', async () => {
    const deps = baseDeps({
      saveTemplate: jest.fn(() => Promise.reject(new Error('Disk full'))),
    });
    const promise = showTemplateManagerDialog(deps);

    openNewForm();
    fillForm({ name: 'Persisted?', content: 'Body' });
    saveForm();
    await flush();

    expect(formError().textContent).toBe('Disk full');
    expect(formError().classList.contains('hidden')).toBe(false);
    expect(formEl().classList.contains('hidden')).toBe(false);
    expect(statusEl().classList.contains('hidden')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Disk full', 'error');
    expect(q('save').disabled).toBe(false);
    expect(isTemplateManagerDialogOpen()).toBe(true);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);

    const throwing = baseDeps({
      saveTemplate: jest.fn(() => {
        throw new Error('Read-only storage');
      }),
    });
    const second = showTemplateManagerDialog(throwing);
    openNewForm();
    fillForm({ name: 'Unsaved', content: 'Body' });
    saveForm();
    expect(formError().textContent).toBe('Read-only storage');
    expect(q('save').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });

  it('shows an error when the save adapter is missing', async () => {
    const deps = baseDeps({ saveTemplate: undefined });
    const promise = showTemplateManagerDialog(deps);

    openNewForm();
    fillForm({ name: 'No saver', content: 'Body' });
    saveForm();
    expect(formError().textContent).toBe('Saving templates is not available.');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Template Manager deletion', () => {
  it('requires inline confirmation and deletes only after the second click', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    clickRole(cardById('custom-one'), 'delete');
    expect(deps.deleteTemplate).not.toHaveBeenCalled();
    expect(cardById('custom-one')).not.toBeNull();
    expect(cardById('custom-one').querySelector('[data-role="delete"]')).toBeNull();
    expect(cardById('custom-one').querySelector('[data-role="edit"]')).toBeNull();
    expect(cardById('custom-one').querySelector('[data-role="confirm-delete"]')).not.toBeNull();
    expect(cardById('custom-one').textContent).toContain('Delete this template?');

    clickRole(cardById('custom-one'), 'cancel-delete');
    expect(cardById('custom-one').querySelector('[data-role="delete"]')).not.toBeNull();
    expect(deps.deleteTemplate).not.toHaveBeenCalled();

    clickRole(cardById('custom-one'), 'delete');
    clickRole(cardById('custom-one'), 'confirm-delete');

    expect(deps.deleteTemplate).toHaveBeenCalledWith('custom-one');
    expect(cardById('custom-one')).toBeNull();
    expect(cards()).toHaveLength(2);
    expect(statusText()).toBe('Template deleted.');
    expect(statusEl().classList.contains('template-manager-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Template deleted.', 'success');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('resets the confirm state after the timeout', async () => {
    jest.useFakeTimers();
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    clickRole(cardById('custom-one'), 'delete');
    expect(cardById('custom-one').querySelector('[data-role="confirm-delete"]')).not.toBeNull();

    jest.advanceTimersByTime(2999);
    expect(cardById('custom-one').querySelector('[data-role="confirm-delete"]')).not.toBeNull();

    jest.advanceTimersByTime(5);
    expect(cardById('custom-one').querySelector('[data-role="confirm-delete"]')).toBeNull();
    expect(cardById('custom-one').querySelector('[data-role="delete"]')).not.toBeNull();
    expect(deps.deleteTemplate).not.toHaveBeenCalled();

    jest.useRealTimers();
    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('treats a false result as not found and keeps the card', async () => {
    const deps = baseDeps({ deleteTemplate: jest.fn(() => false) });
    const promise = showTemplateManagerDialog(deps);

    clickRole(cardById('custom-one'), 'delete');
    clickRole(cardById('custom-one'), 'confirm-delete');

    expect(cardById('custom-one')).not.toBeNull();
    expect(statusText()).toBe('Template not found.');
    expect(statusEl().classList.contains('template-manager-status--error')).toBe(true);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows delete failures and keeps the dialog open', async () => {
    const deps = baseDeps({
      deleteTemplate: jest.fn(() => Promise.reject(new Error('Permission denied'))),
    });
    const promise = showTemplateManagerDialog(deps);

    clickRole(cardById('custom-one'), 'delete');
    clickRole(cardById('custom-one'), 'confirm-delete');
    await flush();

    expect(cardById('custom-one')).not.toBeNull();
    expect(statusText()).toBe('Permission denied');
    expect(statusEl().classList.contains('template-manager-status--error')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Permission denied', 'error');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('never offers delete or edit for built-in templates', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    const builtIn = cardById('blog-post');
    expect(builtIn.querySelector('[data-role="delete"]')).toBeNull();
    expect(builtIn.querySelector('[data-role="edit"]')).toBeNull();
    expect(builtIn.querySelector('[data-role="confirm-delete"]')).toBeNull();

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows an error when the delete adapter is missing', async () => {
    const deps = baseDeps({ deleteTemplate: undefined });
    const promise = showTemplateManagerDialog(deps);

    clickRole(cardById('custom-one'), 'delete');
    clickRole(cardById('custom-one'), 'confirm-delete');

    expect(statusText()).toBe('Deleting templates is not available.');
    expect(cardById('custom-one')).not.toBeNull();

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Template Manager import', () => {
  it('imports parsed JSON, shows the summary and errors, and refreshes the list', async () => {
    const extra = customTemplate({ id: 'imported', name: 'Imported' });
    const deps = baseDeps({
      importTemplates: jest.fn(() => ({
        imported: 2,
        skipped: 1,
        errors: ['Item 2: Template name is required'],
        templates: [...baseTemplates(), extra],
      })),
    });
    const promise = showTemplateManagerDialog(deps);

    q('import').click();
    await flush();

    expect(deps.openTextFile).toHaveBeenCalledTimes(1);
    const openPayload = deps.openTextFile.mock.calls[0][0];
    expect(openPayload.filters).toEqual(
      expect.arrayContaining([{ name: 'JSON', extensions: ['json'] }])
    );
    expect(deps.importTemplates).toHaveBeenCalledWith({
      templates: [{ name: 'Imported', content: '# Imported' }],
    });
    expect(statusText()).toBe('Imported 2, skipped 1.');
    expect(statusEl().classList.contains('template-manager-status--success')).toBe(true);
    expect(importErrorItems()).toEqual(['Item 2: Template name is required']);
    expect(importErrors().classList.contains('hidden')).toBe(false);
    expect(deps.notify).toHaveBeenCalledWith('Imported 2, skipped 1.', 'success');
    expect(cardById('imported')).not.toBeNull();
    expect(cards()).toHaveLength(4);
    expect(q('import').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('reports skipped-only imports as info with the error list', async () => {
    const deps = baseDeps({
      importTemplates: jest.fn(() => ({
        imported: 0,
        skipped: 2,
        errors: [
          'Item 1: Template "blog-post" already exists',
          'Item 2: Template name is required',
        ],
        templates: baseTemplates(),
      })),
    });
    const promise = showTemplateManagerDialog(deps);

    q('import').click();
    await flush();

    expect(statusText()).toBe('Imported 0, skipped 2.');
    expect(statusEl().classList.contains('template-manager-status--info')).toBe(true);
    expect(importErrorItems()).toHaveLength(2);
    expect(cards()).toHaveLength(3);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('rejects invalid JSON and wrong payloads without calling importTemplates', async () => {
    const invalidJson = baseDeps({
      openTextFile: jest.fn(() => ({ path: '/tmp/bad.json', content: '{ not json' })),
    });
    const first = showTemplateManagerDialog(invalidJson);
    q('import').click();
    await flush();

    expect(statusText().startsWith('Invalid JSON:')).toBe(true);
    expect(statusEl().classList.contains('template-manager-status--error')).toBe(true);
    expect(invalidJson.importTemplates).not.toHaveBeenCalled();
    expect(invalidJson.notify).toHaveBeenCalledWith(statusText(), 'error');
    expect(q('import').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const wrongShape = baseDeps({
      openTextFile: jest.fn(() => ({ path: '/tmp/shape.json', content: '{"templates":"nope"}' })),
    });
    const second = showTemplateManagerDialog(wrongShape);
    q('import').click();
    await flush();
    expect(statusText()).toBe('The file does not contain a templates list.');
    expect(wrongShape.importTemplates).not.toHaveBeenCalled();

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });

  it('handles canceled file selection and unreadable content', async () => {
    const canceled = baseDeps({ openTextFile: jest.fn(() => null) });
    const first = showTemplateManagerDialog(canceled);
    q('import').click();
    await flush();
    expect(statusText()).toBe('Import canceled.');
    expect(canceled.importTemplates).not.toHaveBeenCalled();
    expect(q('import').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const canceledFlag = baseDeps({ openTextFile: jest.fn(() => ({ canceled: true })) });
    const second = showTemplateManagerDialog(canceledFlag);
    q('import').click();
    await flush();
    expect(statusText()).toBe('Import canceled.');
    expect(canceledFlag.importTemplates).not.toHaveBeenCalled();

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);

    const unreadable = baseDeps({ openTextFile: jest.fn(() => ({ path: '/tmp/x.json' })) });
    const third = showTemplateManagerDialog(unreadable);
    q('import').click();
    await flush();
    expect(statusText()).toBe('Could not read the selected file.');
    expect(unreadable.importTemplates).not.toHaveBeenCalled();

    closeTemplateManagerDialog();
    await expect(third).resolves.toBe(false);
  });

  it('disables controls while the import is pending and re-enables on open failure', async () => {
    const pendingOpen = deferred();
    const deps = baseDeps({ openTextFile: jest.fn(() => pendingOpen.promise) });
    const promise = showTemplateManagerDialog(deps);

    q('import').click();
    expect(q('import').disabled).toBe(true);
    expect(q('new').disabled).toBe(true);
    expect(q('export').disabled).toBe(true);
    expect(dialogEl().getAttribute('aria-busy')).toBe('true');
    expect(statusText()).toBe('Opening import file…');

    pendingOpen.reject(new Error('Dialog exploded'));
    await flush();

    expect(statusText()).toBe('Dialog exploded');
    expect(q('import').disabled).toBe(false);
    expect(dialogEl().getAttribute('aria-busy')).toBe('false');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows an error when openTextFile rejects or importTemplates rejects', async () => {
    const openFailure = baseDeps({
      openTextFile: jest.fn(() => Promise.reject(new Error('Access denied'))),
    });
    const first = showTemplateManagerDialog(openFailure);
    q('import').click();
    await flush();
    expect(statusText()).toBe('Access denied');
    expect(openFailure.importTemplates).not.toHaveBeenCalled();
    expect(q('import').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const importFailure = baseDeps({
      importTemplates: jest.fn(() => Promise.reject(new Error('Save failed'))),
    });
    const second = showTemplateManagerDialog(importFailure);
    q('import').click();
    await flush();
    expect(statusText()).toBe('Save failed');
    expect(importFailure.notify).toHaveBeenCalledWith('Save failed', 'error');
    expect(q('import').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });

  it('falls back to invoke open-text-file-dialog and accepts raw string content', async () => {
    const invoke = jest.fn((channel) => {
      if (channel === 'open-text-file-dialog') {
        return Promise.resolve({
          path: '/tmp/t.json',
          content: JSON.stringify([{ name: 'A', content: 'B' }]),
        });
      }
      return Promise.reject(new Error(`Unexpected channel: ${channel}`));
    });
    const deps = baseDeps({ openTextFile: undefined, invoke });
    const promise = showTemplateManagerDialog(deps);

    q('import').click();
    await flush();

    expect(invoke).toHaveBeenCalledWith('open-text-file-dialog', expect.any(Object));
    expect(invoke.mock.calls[0][1].filters).toEqual(
      expect.arrayContaining([{ name: 'JSON', extensions: ['json'] }])
    );
    expect(deps.importTemplates).toHaveBeenCalledWith([{ name: 'A', content: 'B' }]);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('refreshes via listTemplates when the import result omits templates', async () => {
    const templatesRef = { current: baseTemplates() };
    const deps = baseDeps({
      listTemplates: jest.fn(() => templatesRef.current),
      importTemplates: jest.fn(() => {
        templatesRef.current = [
          ...templatesRef.current,
          customTemplate({ id: 'imported-two', name: 'Imported Two' }),
        ];
        return { imported: 1, skipped: 0, errors: [] };
      }),
    });
    const promise = showTemplateManagerDialog(deps);

    q('import').click();
    await flush();

    expect(cardById('imported-two')).not.toBeNull();
    expect(deps.listTemplates).toHaveBeenCalledTimes(2);
    expect(statusText()).toBe('Imported 1, skipped 0.');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('shows an error when the import adapter is missing', async () => {
    const deps = baseDeps({ importTemplates: undefined });
    const promise = showTemplateManagerDialog(deps);

    q('import').click();
    await flush();
    expect(statusText()).toBe('Importing templates is not available.');
    expect(statusEl().classList.contains('template-manager-status--error')).toBe(true);
    expect(deps.openTextFile).not.toHaveBeenCalled();

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Template Manager export', () => {
  it('exports custom templates via saveTextFile with pretty JSON and an IST-named file', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    q('export').click();
    await flush();

    expect(deps.exportTemplates).toHaveBeenCalledWith(null);
    expect(deps.saveTextFile).toHaveBeenCalledTimes(1);
    const payload = deps.saveTextFile.mock.calls[0][0];
    const parsedContent = JSON.parse(payload.content);
    expect(parsedContent).toEqual({
      version: 1,
      exportedAt: '2027-01-01T12:00:00.000+05:30',
      templates: [customTemplate()],
    });
    expect(payload.content.split('\n').length).toBeGreaterThan(1);
    expect(payload.defaultName).toMatch(/^templates-\d{4}-\d{2}-\d{2}\.json$/);
    expect(payload.title).toBe('Export Templates');
    expect(payload.filters).toEqual(
      expect.arrayContaining([{ name: 'JSON', extensions: ['json'] }])
    );

    expect(statusText()).toBe('Templates exported to /tmp/templates.json.');
    expect(statusEl().classList.contains('template-manager-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Templates exported.', 'success');
    expect(q('export').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows info and does not call adapters when there are no custom templates', async () => {
    const deps = baseDeps({ listTemplates: jest.fn(() => [builtInTemplate()]) });
    const promise = showTemplateManagerDialog(deps);

    q('export').click();
    await flush();

    expect(statusText()).toBe('No custom templates to export.');
    expect(statusEl().classList.contains('template-manager-status--info')).toBe(true);
    expect(deps.exportTemplates).not.toHaveBeenCalled();
    expect(deps.saveTextFile).not.toHaveBeenCalled();

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('handles export cancellation without notifying', async () => {
    const deps = baseDeps({ saveTextFile: jest.fn(() => ({ canceled: true })) });
    const promise = showTemplateManagerDialog(deps);

    q('export').click();
    await flush();

    expect(statusText()).toBe('Export canceled.');
    expect(statusEl().classList.contains('template-manager-status--info')).toBe(true);
    expect(deps.notify).not.toHaveBeenCalled();
    expect(q('export').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows export errors for rejected adapters and malformed results', async () => {
    const rejection = baseDeps({
      saveTextFile: jest.fn(() => Promise.reject(new Error('Disk full'))),
    });
    const first = showTemplateManagerDialog(rejection);
    q('export').click();
    await flush();
    expect(statusText()).toBe('Disk full');
    expect(statusEl().classList.contains('template-manager-status--error')).toBe(true);
    expect(q('export').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const badResult = baseDeps({ saveTextFile: jest.fn(() => ({ canceled: false })) });
    const second = showTemplateManagerDialog(badResult);
    q('export').click();
    await flush();
    expect(statusText()).toBe('Could not export templates.');

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);

    const exportReject = baseDeps({
      exportTemplates: jest.fn(() => Promise.reject(new Error('Export failed'))),
    });
    const third = showTemplateManagerDialog(exportReject);
    q('export').click();
    await flush();
    expect(statusText()).toBe('Export failed');
    expect(exportReject.saveTextFile).not.toHaveBeenCalled();

    closeTemplateManagerDialog();
    await expect(third).resolves.toBe(false);
  });

  it('uses a string export payload directly and falls back to invoke save-text-file', async () => {
    const invoke = jest.fn((channel) => {
      if (channel === 'save-text-file')
        return Promise.resolve({ canceled: false, path: '/tmp/out.json' });
      return Promise.reject(new Error(`Unexpected channel: ${channel}`));
    });
    const deps = baseDeps({
      exportTemplates: jest.fn(() => '{"version":1,"templates":[]}'),
      saveTextFile: undefined,
      invoke,
    });
    const promise = showTemplateManagerDialog(deps);

    q('export').click();
    await flush();

    expect(invoke).toHaveBeenCalledWith('save-text-file', expect.any(Object));
    const payload = invoke.mock.calls[0][1];
    expect(payload.content).toBe('{"version":1,"templates":[]}');
    expect(payload.defaultName).toMatch(/^templates-\d{4}-\d{2}-\d{2}\.json$/);
    expect(statusText()).toBe('Templates exported to /tmp/out.json.');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows an error when exportTemplates returns nothing or the adapter is missing', async () => {
    const empty = baseDeps({ exportTemplates: jest.fn(() => null) });
    const first = showTemplateManagerDialog(empty);
    q('export').click();
    await flush();
    expect(statusText()).toBe('Could not export templates.');
    expect(empty.saveTextFile).not.toHaveBeenCalled();

    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const missing = baseDeps({ exportTemplates: undefined });
    const second = showTemplateManagerDialog(missing);
    q('export').click();
    await flush();
    expect(statusText()).toBe('Exporting templates is not available.');
    expect(statusEl().classList.contains('template-manager-status--error')).toBe(true);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });
});

describe('Template Manager insert and copy', () => {
  it('inserts template content via insertContent and resolves true', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    clickRole(cardById('custom-one'), 'use');

    expect(deps.insertContent).toHaveBeenCalledTimes(1);
    expect(deps.insertContent).toHaveBeenCalledWith('# Custom One\n\nCustom body text');
    expect(deps.notify).toHaveBeenCalledWith('Template inserted.', 'success');
    await expect(promise).resolves.toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(false);
    expect(statusText()).toBe('Template inserted.');
  });

  it('inserts a built-in template as well', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);

    clickRole(cardById('blog-post'), 'use');

    expect(deps.insertContent).toHaveBeenCalledWith(
      '# Blog Post Title\n\nWrite your introduction here.'
    );
    await expect(promise).resolves.toBe(true);
  });

  it('falls back to copyText when insertContent is absent', async () => {
    const deps = baseDeps({ insertContent: undefined });
    const promise = showTemplateManagerDialog(deps);

    clickRole(cardById('custom-one'), 'use');

    expect(deps.copyText).toHaveBeenCalledWith('# Custom One\n\nCustom body text');
    expect(deps.notify).toHaveBeenCalledWith('Template copied to clipboard.', 'success');
    await expect(promise).resolves.toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(false);
    expect(statusText()).toBe('Template copied to clipboard.');
  });

  it('shows info and stays open when neither insert nor copy is available', async () => {
    const deps = baseDeps({ insertContent: undefined, copyText: undefined });
    const promise = showTemplateManagerDialog(deps);

    clickRole(cardById('custom-one'), 'use');
    expect(statusText()).toBe('Inserting is not available.');
    expect(statusEl().classList.contains('template-manager-status--info')).toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(true);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('reports async and sync insert failures and stays open', async () => {
    const asyncDeps = baseDeps({
      insertContent: jest.fn(() => Promise.reject(new Error('Editor locked'))),
    });
    const first = showTemplateManagerDialog(asyncDeps);
    clickRole(cardById('custom-one'), 'use');
    await flush();

    expect(statusText()).toBe('Editor locked');
    expect(statusEl().classList.contains('template-manager-status--error')).toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(true);
    expect(q('new').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const syncDeps = baseDeps({
      insertContent: jest.fn(() => {
        throw new Error('Insert failed');
      }),
    });
    const second = showTemplateManagerDialog(syncDeps);
    clickRole(cardById('custom-one'), 'use');
    expect(statusText()).toBe('Insert failed');
    expect(isTemplateManagerDialogOpen()).toBe(true);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });

  it('disables controls while an async insert is pending', async () => {
    const pending = deferred();
    const deps = baseDeps({ insertContent: jest.fn(() => pending.promise) });
    const promise = showTemplateManagerDialog(deps);

    clickRole(cardById('custom-one'), 'use');
    expect(q('new').disabled).toBe(true);
    expect(dialogEl().getAttribute('aria-busy')).toBe('true');

    pending.resolve();
    await expect(promise).resolves.toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(false);
  });
});

describe('Template Manager closing, lifecycle and races', () => {
  it('resolves false on Escape, X, backdrop, footer Close and programmatic close', async () => {
    const escapePromise = showTemplateManagerDialog(baseDeps());
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    await expect(escapePromise).resolves.toBe(false);
    expect(isTemplateManagerDialogOpen()).toBe(false);

    const closePromise = showTemplateManagerDialog(baseDeps());
    dialogEl().querySelector('.modal-close').click();
    await expect(closePromise).resolves.toBe(false);

    const backdropPromise = showTemplateManagerDialog(baseDeps());
    dialogEl().querySelector('.modal-backdrop').click();
    await expect(backdropPromise).resolves.toBe(false);

    const footerPromise = showTemplateManagerDialog(baseDeps());
    document.getElementById('template-manager-close-footer').click();
    await expect(footerPromise).resolves.toBe(false);

    const programmaticPromise = showTemplateManagerDialog(baseDeps());
    expect(isTemplateManagerDialogOpen()).toBe(true);
    closeTemplateManagerDialog();
    await expect(programmaticPromise).resolves.toBe(false);
    expect(isTemplateManagerDialogOpen()).toBe(false);
  });

  it('reuses a single modal element and resets transient controls between opens', async () => {
    const first = showTemplateManagerDialog(baseDeps());
    const modal = dialogEl();
    setSearch('meeting');
    setCategory('Notes');
    openNewForm();
    fillForm({ name: 'Stale', content: 'Stale content' });
    document.getElementById('template-manager-close-footer').click();
    await expect(first).resolves.toBe(false);

    const second = showTemplateManagerDialog(baseDeps());
    expect(dialogEl()).toBe(modal);
    expect(document.querySelectorAll('#template-manager-dialog')).toHaveLength(1);
    expect(searchInput().value).toBe('');
    expect(categorySelect().value).toBe('All');
    expect(formEl().classList.contains('hidden')).toBe(true);
    expect(statusEl().classList.contains('hidden')).toBe(true);
    expect(formField('name').value).toBe('');
    expect(formField('content').value).toBe('');
    expect(cards()).toHaveLength(3);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });

  it('rebuilds a detached dialog DOM when reopened', async () => {
    const deps = baseDeps();
    const first = showTemplateManagerDialog(deps);
    const firstEl = dialogEl();
    firstEl.remove();
    expect(firstEl.isConnected).toBe(false);

    const second = showTemplateManagerDialog(deps);
    const rebuilt = dialogEl();
    expect(rebuilt).not.toBeNull();
    expect(rebuilt).not.toBe(firstEl);
    expect(rebuilt.isConnected).toBe(true);
    expect(rebuilt.classList.contains('open')).toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(true);
    expect(cards()).toHaveLength(3);
    await expect(first).resolves.toBe(false);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });

  it('creates a fresh dialog element after the old one was removed while closed', async () => {
    const deps = baseDeps();
    const first = showTemplateManagerDialog(deps);
    const firstEl = dialogEl();
    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);
    firstEl.remove();

    const second = showTemplateManagerDialog(deps);
    const rebuilt = dialogEl();
    expect(rebuilt).not.toBeNull();
    expect(rebuilt).not.toBe(firstEl);
    expect(rebuilt.classList.contains('open')).toBe(true);
    expect(cards()).toHaveLength(3);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });

  it('ignores a pending load that resolves after the dialog closes', async () => {
    const pending = deferred();
    const deps = baseDeps({ listTemplates: jest.fn(() => pending.promise) });
    const promise = showTemplateManagerDialog(deps);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);

    pending.resolve([customTemplate({ id: 'late', name: '<script>window.__xss=1</script>' })]);
    await flush();

    expect(dialogEl().querySelectorAll('.template-manager-card')).toHaveLength(0);
    expect(isTemplateManagerDialogOpen()).toBe(false);
    expect(window.__xss).toBeUndefined();
  });

  it('ignores a pending save that resolves after the dialog closes', async () => {
    const pending = deferred();
    const deps = baseDeps({ saveTemplate: jest.fn(() => pending.promise) });
    const promise = showTemplateManagerDialog(deps);

    openNewForm();
    fillForm({ name: 'Late save', content: 'Body' });
    saveForm();
    expect(q('save').disabled).toBe(true);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);

    pending.resolve({ id: 'late-save', name: 'Late save', content: 'Body', builtIn: false });
    await flush();

    expect(deps.notify).not.toHaveBeenCalled();
    expect(statusEl().classList.contains('hidden')).toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(false);
  });

  it('ignores a pending export that settles after the dialog closes', async () => {
    const pending = deferred();
    const deps = baseDeps({ exportTemplates: jest.fn(() => pending.promise) });
    const promise = showTemplateManagerDialog(deps);

    q('export').click();
    await flush();
    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);

    pending.reject(new Error('late error'));
    await flush();

    expect(statusText()).not.toBe('late error');
    expect(statusEl().classList.contains('template-manager-status--error')).toBe(false);
    expect(deps.saveTextFile).not.toHaveBeenCalled();
    expect(deps.notify).not.toHaveBeenCalled();
  });

  it('sanitizes invoke fallback rejections and keeps rendered text inert', async () => {
    const long = 'A'.repeat(400);
    const invoke = jest.fn((channel) => {
      if (channel === 'save-text-file') {
        return Promise.reject(new Error(`  <img src=x onerror="window.__xss=1">\n\t${long}  `));
      }
      return Promise.reject(new Error(`Unexpected channel: ${channel}`));
    });
    const deps = baseDeps({ saveTextFile: undefined, invoke });
    const promise = showTemplateManagerDialog(deps);

    q('export').click();
    await flush();

    const status = statusEl();
    expect(status.classList.contains('template-manager-status--error')).toBe(true);
    expect(status.textContent.length).toBe(300);
    expect(status.textContent.startsWith('<img src=x onerror="window.__xss=1"> ')).toBe(true);
    expect(status.textContent).not.toContain('\n');
    expect(status.querySelector('img')).toBeNull();
    expect(window.__xss).toBeUndefined();
    expect(deps.notify).toHaveBeenCalledWith(status.textContent, 'error');
    expect(q('export').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('renders user-derived template fields and error messages as text, not markup', async () => {
    const payload = '<img src=x onerror="window.__xss=1">';
    const templates = [
      customTemplate({
        id: 'xss-card',
        name: payload,
        description: '<script>window.__xss=2</script>',
        category: '<b>Cat</b>',
        content: '<svg onload="window.__xss=3">{{input}}',
      }),
    ];
    const deps = baseDeps({
      listTemplates: jest.fn(() => templates),
      importTemplates: jest.fn(() => ({
        imported: 1,
        skipped: 1,
        errors: ['<img src=x onerror="window.__xss=4">'],
        templates,
      })),
    });
    const promise = showTemplateManagerDialog(deps);

    const card = cardById('xss-card');
    expect(card.querySelector('.template-manager-card-title').textContent).toBe(payload);
    expect(card.querySelector('.template-manager-card-description').textContent).toBe(
      '<script>window.__xss=2</script>'
    );
    expect(card.querySelector('.template-manager-card-preview').textContent).toBe(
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

    q('import').click();
    await flush();
    expect(importErrorItems()).toEqual(['<img src=x onerror="window.__xss=4">']);
    expect(importErrors().querySelector('img')).toBeNull();
    expect(window.__xss).toBeUndefined();

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);

    const errorPromise = showTemplateManagerDialog(
      baseDeps({
        listTemplates: jest.fn(() => {
          throw new Error('<img src=x onerror="window.__xss=5">');
        }),
      })
    );
    expect(statusText()).toBe('<img src=x onerror="window.__xss=5">');
    expect(dialogEl().querySelector('img')).toBeNull();
    expect(window.__xss).toBeUndefined();

    closeTemplateManagerDialog();
    await expect(errorPromise).resolves.toBe(false);
  });
});

describe('Source hygiene', () => {
  it('has no forbidden implementation markers in the dialog source', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../src/renderer/template-manager-dialog.js'),
      'utf8'
    );
    const withoutAttributePlaceholders = source.replace(/\bplaceholder="[^"]*"/gi, '');
    expect(source).not.toMatch(/\b(TODO|FIXME|XXX|HACK)\b/);
    expect(source.toLowerCase()).not.toContain('not implemented');
    expect(source.toLowerCase()).not.toContain('coming soon');
    expect(source.toLowerCase()).not.toContain('for now');
    expect(source.toLowerCase()).not.toContain('in a real app');
    expect(source.toLowerCase()).not.toContain('mock data');
    expect(source.toLowerCase()).not.toContain('hardcoded for demo');
    expect(withoutAttributePlaceholders.toLowerCase()).not.toContain('placeholder');
    expect(source).not.toMatch(/\bstub\b/i);
    expect(source).not.toMatch(/localStorage|sessionStorage/);
    expect(source).not.toMatch(/console\.(log|debug|info|warn|error)/);
  });

  it('has no forbidden implementation markers in the store source', () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/main/TemplateStore.js'), 'utf8');
    expect(source).not.toMatch(/\b(TODO|FIXME|XXX|HACK)\b/);
    expect(source.toLowerCase()).not.toContain('not implemented');
    expect(source.toLowerCase()).not.toContain('coming soon');
    expect(source.toLowerCase()).not.toContain('for now');
    expect(source.toLowerCase()).not.toContain('mock data');
    expect(source.toLowerCase()).not.toContain('placeholder');
    expect(source).not.toMatch(/\bstub\b/i);
  });
});

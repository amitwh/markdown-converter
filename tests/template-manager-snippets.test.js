/**
 * @jest-environment jsdom
 *
 * Tests for the snippet manager inside the CAMS2 Template & Snippet Manager
 * dialog (v5 M5.7). Exercises the real modal DOM with injected adapters,
 * invoke fallbacks, keyboard navigation, deletion and async race handling.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager for the dialog
window.Lucide = { createIcons: jest.fn() };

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

function template(overrides = {}) {
  return {
    id: 'blog-post',
    name: 'Blog Post',
    description: 'Article with frontmatter',
    category: 'Content',
    content: '# Blog Post',
    builtIn: true,
    ...overrides,
  };
}

function snippet(overrides = {}) {
  return {
    id: 'snip-1',
    name: 'Log Debug',
    language: 'javascript',
    category: 'Debugging',
    description: 'Prints a debug line',
    code: 'console.log("debug", value);',
    ...overrides,
  };
}

function baseSnippets() {
  return [
    snippet(),
    snippet({
      id: 'snip-2',
      name: 'Python Loop',
      language: 'python',
      category: 'Utility',
      description: 'Iterate a list',
      code: 'for item in items:\n    print(item)',
    }),
    snippet({
      id: 'legacy-1',
      name: 'Legacy Echo',
      code: undefined,
      content: 'echo hello',
      language: undefined,
      category: undefined,
      description: undefined,
    }),
  ];
}

function baseDeps(overrides = {}) {
  return {
    listTemplates: jest.fn(() => [template()]),
    saveTemplate: jest.fn((entry) => ({
      ...entry,
      id: entry.id || 'saved-template',
      builtIn: false,
    })),
    deleteTemplate: jest.fn(() => true),
    insertContent: jest.fn(),
    copyText: jest.fn(),
    notify: jest.fn(),
    listSnippets: jest.fn(() => baseSnippets()),
    saveSnippet: jest.fn((entry) => ({ ...entry })),
    deleteSnippet: jest.fn(() => true),
    ...overrides,
  };
}

function dialogEl() {
  return document.getElementById('template-manager-dialog');
}

function q(role) {
  const modal = dialogEl();
  return modal ? modal.querySelector(`[data-role="${role}"]`) : null;
}

function templateCards() {
  return Array.from(document.querySelectorAll('#template-manager-list .template-manager-card'));
}

function snippetCards() {
  return Array.from(
    document.querySelectorAll('#template-manager-snippet-list .snippet-manager-card')
  );
}

function snippetCardById(id) {
  const modal = dialogEl();
  if (!modal) return null;
  return modal.querySelector(`#template-manager-snippet-list [data-snippet-id="${id}"]`);
}

function cardTitle(card) {
  return card.querySelector('.snippet-manager-card-title').textContent;
}

function clickRole(card, role) {
  const button = card.querySelector(`[data-role="${role}"]`);
  if (!button) throw new Error(`Missing action: ${role}`);
  button.click();
}

function snippetSearch() {
  return document.getElementById('template-manager-snippet-search');
}

function snippetCategoryFilter() {
  return document.getElementById('template-manager-snippet-category-filter');
}

function setSnippetSearch(value) {
  snippetSearch().value = value;
  snippetSearch().dispatchEvent(new Event('input', { bubbles: true }));
}

function setSnippetCategory(value) {
  snippetCategoryFilter().value = value;
  snippetCategoryFilter().dispatchEvent(new Event('change', { bubbles: true }));
}

function snippetForm() {
  return document.getElementById('template-manager-snippet-form');
}

function snippetFormHeading() {
  return document.getElementById('template-manager-snippet-form-heading');
}

function snippetFormError() {
  return document.getElementById('template-manager-snippet-form-error');
}

function snippetField(role) {
  return q(`snippet-${role}`);
}

function fillSnippetForm(values = {}) {
  snippetField('name').value = 'name' in values ? values.name : '';
  snippetField('language').value = 'language' in values ? values.language : 'text';
  snippetField('category').value = 'category' in values ? values.category : 'General';
  snippetField('description').value = 'description' in values ? values.description : '';
  snippetField('code').value = 'code' in values ? values.code : '';
}

function snippetStatus() {
  return document.getElementById('template-manager-snippet-status');
}

function snippetImportButton() {
  return q('snippet-import');
}

function snippetExportButton() {
  return q('snippet-export');
}

function snippetImportErrors() {
  return document.getElementById('template-manager-snippet-import-errors');
}

function snippetImportErrorItems() {
  return Array.from(snippetImportErrors().querySelectorAll('li')).map((item) => item.textContent);
}

function exportPayload(snippets, overrides = {}) {
  return {
    version: 1,
    exportedAt: '2027-01-01T12:00:00.000+05:30',
    snippets,
    ...overrides,
  };
}

function statusEl() {
  return document.getElementById('template-manager-status');
}

function openSnippetsTab() {
  q('tab-snippets').click();
}

async function openSnippetDialog(deps) {
  const promise = showTemplateManagerDialog(deps);
  await flush();
  openSnippetsTab();
  await flush();
  return { promise };
}

afterEach(async () => {
  jest.useRealTimers();
  closeTemplateManagerDialog();
  await flush();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  delete window.__xss;
});

describe('Snippet manager tabs and loading', () => {
  it('renders accessible tabs with templates active by default and toggles panels', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);
    await flush();

    const tabTemplates = q('tab-templates');
    const tabSnippets = q('tab-snippets');
    const panelTemplates = q('panel-templates');
    const panelSnippets = q('panel-snippets');

    expect(tabTemplates.getAttribute('role')).toBe('tab');
    expect(tabSnippets.getAttribute('role')).toBe('tab');
    expect(tabTemplates.textContent).toBe('Templates');
    expect(tabSnippets.textContent).toBe('Snippets');
    expect(tabTemplates.getAttribute('aria-selected')).toBe('true');
    expect(tabSnippets.getAttribute('aria-selected')).toBe('false');
    expect(tabTemplates.getAttribute('aria-controls')).toBe(panelTemplates.id);
    expect(tabSnippets.getAttribute('aria-controls')).toBe(panelSnippets.id);
    expect(tabTemplates.tabIndex).toBe(0);
    expect(tabSnippets.tabIndex).toBe(-1);
    expect(panelTemplates.getAttribute('role')).toBe('tabpanel');
    expect(panelSnippets.getAttribute('role')).toBe('tabpanel');
    expect(panelTemplates.getAttribute('aria-labelledby')).toBe(tabTemplates.id);
    expect(panelSnippets.getAttribute('aria-labelledby')).toBe(tabSnippets.id);
    expect(panelTemplates.classList.contains('hidden')).toBe(false);
    expect(panelSnippets.classList.contains('hidden')).toBe(true);
    expect(templateCards()).toHaveLength(1);
    expect(snippetCards()).toHaveLength(3);
    expect(deps.listSnippets).toHaveBeenCalledTimes(1);

    openSnippetsTab();
    expect(tabTemplates.getAttribute('aria-selected')).toBe('false');
    expect(tabSnippets.getAttribute('aria-selected')).toBe('true');
    expect(tabTemplates.tabIndex).toBe(-1);
    expect(tabSnippets.tabIndex).toBe(0);
    expect(panelTemplates.classList.contains('hidden')).toBe(true);
    expect(panelSnippets.classList.contains('hidden')).toBe(false);

    q('tab-templates').click();
    expect(panelTemplates.classList.contains('hidden')).toBe(false);
    expect(panelSnippets.classList.contains('hidden')).toBe(true);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('resets to the Templates tab and clears snippet state between opens', async () => {
    const first = showTemplateManagerDialog(baseDeps());
    await flush();
    openSnippetsTab();
    setSnippetSearch('python');
    setSnippetCategory('Utility');
    q('snippet-new').click();
    fillSnippetForm({ name: 'Stale', code: 'stale()' });
    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const deps = baseDeps();
    const second = showTemplateManagerDialog(deps);
    await flush();
    expect(q('tab-templates').getAttribute('aria-selected')).toBe('true');
    expect(q('panel-templates').classList.contains('hidden')).toBe(false);
    expect(q('panel-snippets').classList.contains('hidden')).toBe(true);
    expect(snippetSearch().value).toBe('');
    expect(snippetCategoryFilter().value).toBe('All');
    expect(snippetForm().classList.contains('hidden')).toBe(true);
    expect(snippetField('name').value).toBe('');
    expect(snippetField('code').value).toBe('');
    expect(snippetStatus().classList.contains('hidden')).toBe(true);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });

  it('normalizes legacy code/content shapes, defaults and missing ids', async () => {
    const deps = baseDeps({
      listSnippets: jest.fn(() => [
        snippet(),
        snippet({
          id: 'both-1',
          name: 'Both Fields',
          code: 'preferred code',
          content: 'legacy content',
        }),
        snippet({
          id: 'legacy-1',
          name: 'Legacy Echo',
          code: undefined,
          content: 'echo hello',
          language: undefined,
          category: undefined,
          description: undefined,
        }),
        { name: 'No Id', code: 'bare()' },
      ]),
    });
    const promise = showTemplateManagerDialog(deps);
    await flush();

    expect(snippetCards()).toHaveLength(4);
    expect(q('snippet-summary').textContent).toBe('4 snippets');

    const primary = snippetCardById('snip-1');
    expect(primary.querySelector('.snippet-manager-badge--language').textContent).toBe(
      'javascript'
    );
    expect(primary.querySelector('.snippet-manager-badge--category').textContent).toBe('Debugging');
    expect(primary.querySelector('.snippet-manager-card-description').textContent).toBe(
      'Prints a debug line'
    );
    expect(primary.querySelector('.snippet-manager-card-preview').textContent).toBe(
      'console.log("debug", value);'
    );

    const both = snippetCardById('both-1');
    expect(both.querySelector('.snippet-manager-card-preview').textContent).toBe('preferred code');

    const legacy = snippetCardById('legacy-1');
    expect(legacy.querySelector('.snippet-manager-card-preview').textContent).toBe('echo hello');
    expect(legacy.querySelector('.snippet-manager-badge--language').textContent).toBe('text');
    expect(legacy.querySelector('.snippet-manager-badge--category').textContent).toBe('General');
    expect(legacy.querySelector('.snippet-manager-card-description')).toBeNull();

    const noId = snippetCardById('snippet-4');
    expect(noId).not.toBeNull();
    expect(cardTitle(noId)).toBe('No Id');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows a loading state while snippets load without blocking the template panel', async () => {
    const pending = deferred();
    const deps = baseDeps({ listSnippets: jest.fn(() => pending.promise) });
    const promise = showTemplateManagerDialog(deps);

    expect(templateCards()).toHaveLength(1);
    expect(q('new').disabled).toBe(false);
    expect(q('snippet-new').disabled).toBe(true);
    expect(dialogEl().getAttribute('aria-busy')).toBe('true');
    expect(
      document.querySelector('#template-manager-snippet-list .snippet-manager-empty').textContent
    ).toBe('Loading snippets…');

    pending.resolve([snippet()]);
    await flush();

    expect(snippetCards()).toHaveLength(1);
    expect(q('snippet-new').disabled).toBe(false);
    expect(dialogEl().getAttribute('aria-busy')).toBe('false');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows empty and error states for failing snippet sources without breaking templates', async () => {
    const empty = baseDeps({ listSnippets: jest.fn(() => []) });
    const first = showTemplateManagerDialog(empty);
    await flush();
    openSnippetsTab();
    expect(snippetCards()).toHaveLength(0);
    expect(
      document.querySelector('#template-manager-snippet-list .snippet-manager-empty').textContent
    ).toBe('No snippets saved yet.');
    expect(q('snippet-summary').textContent).toBe('0 snippets');
    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const rejected = baseDeps({
      listSnippets: jest.fn(() => Promise.reject(new Error('Snippet store offline'))),
    });
    const second = showTemplateManagerDialog(rejected);
    await flush();
    expect(templateCards()).toHaveLength(1);
    expect(statusEl().classList.contains('hidden')).toBe(true);
    expect(rejected.notify).not.toHaveBeenCalled();

    openSnippetsTab();
    expect(
      document.querySelector('#template-manager-snippet-list .snippet-manager-empty').textContent
    ).toBe('Could not load snippets.');
    expect(snippetStatus().textContent).toBe('Snippet store offline');
    expect(snippetStatus().classList.contains('snippet-manager-status--error')).toBe(true);
    expect(q('snippet-new').disabled).toBe(false);
    expect(q('new').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);

    const throwing = baseDeps({
      listSnippets: jest.fn(() => {
        throw new Error('Bad snippet store');
      }),
    });
    const third = showTemplateManagerDialog(throwing);
    expect(statusEl().classList.contains('hidden')).toBe(true);
    expect(throwing.notify).not.toHaveBeenCalled();
    openSnippetsTab();
    expect(snippetStatus().textContent).toBe('Bad snippet store');
    expect(snippetStatus().classList.contains('snippet-manager-status--error')).toBe(true);

    closeTemplateManagerDialog();
    await expect(third).resolves.toBe(false);
  });

  it('defers fallback invoke get-snippets until the Snippets tab opens', async () => {
    const invoke = jest.fn((channel) => {
      if (channel === 'get-snippets') return Promise.resolve([snippet()]);
      return Promise.reject(new Error(`Unexpected channel: ${channel}`));
    });
    const deps = baseDeps({
      listSnippets: undefined,
      saveSnippet: undefined,
      deleteSnippet: undefined,
      invoke,
    });
    const promise = showTemplateManagerDialog(deps);

    expect(invoke).not.toHaveBeenCalled();
    expect(templateCards()).toHaveLength(1);

    openSnippetsTab();
    expect(invoke).toHaveBeenCalledWith('get-snippets');
    await flush();

    expect(snippetCards()).toHaveLength(1);
    expect(cardTitle(snippetCardById('snip-1'))).toBe('Log Debug');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('keeps template operations working when no snippet dependencies are provided', async () => {
    const invoke = jest.fn(() => Promise.reject(new Error('Unexpected channel')));
    const deps = baseDeps({
      listSnippets: undefined,
      saveSnippet: undefined,
      deleteSnippet: undefined,
      invoke,
    });
    const promise = showTemplateManagerDialog(deps);

    expect(templateCards()).toHaveLength(1);
    expect(q('summary').textContent).toBe('1 template · 1 built-in · 0 custom');
    expect(statusEl().classList.contains('hidden')).toBe(true);
    expect(invoke).not.toHaveBeenCalled();

    openSnippetsTab();
    await flush();
    expect(invoke).toHaveBeenCalledWith('get-snippets');
    expect(snippetStatus().textContent).toBe('Unexpected channel');
    expect(statusEl().classList.contains('hidden')).toBe(true);
    expect(deps.notify).not.toHaveBeenCalled();

    q('tab-templates').click();
    q('new').click();
    document.getElementById('template-manager-form-name').value = 'Plain Template';
    document.getElementById('template-manager-form-content').value = 'Body';
    q('save').click();
    expect(deps.saveTemplate).toHaveBeenCalledTimes(1);
    expect(statusEl().textContent).toBe('Template saved.');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });
});

describe('Snippet manager search and category filtering', () => {
  it('filters snippets by name, language, category, description and code', async () => {
    const promise = showTemplateManagerDialog(baseDeps());
    await flush();
    openSnippetsTab();

    expect(snippetCards().map((card) => card.dataset.snippetId)).toEqual([
      'snip-1',
      'snip-2',
      'legacy-1',
    ]);

    setSnippetSearch('python');
    expect(snippetCards().map((card) => card.dataset.snippetId)).toEqual(['snip-2']);

    setSnippetSearch('debugging');
    expect(snippetCards().map((card) => card.dataset.snippetId)).toEqual(['snip-1']);

    setSnippetSearch('iterate');
    expect(snippetCards().map((card) => card.dataset.snippetId)).toEqual(['snip-2']);

    setSnippetSearch('echo hello');
    expect(snippetCards().map((card) => card.dataset.snippetId)).toEqual(['legacy-1']);

    setSnippetSearch('zzzz-no-match');
    expect(snippetCards()).toHaveLength(0);
    expect(
      document.querySelector('#template-manager-snippet-list .snippet-manager-empty').textContent
    ).toBe('No snippets match your search.');

    setSnippetSearch('');
    expect(snippetCards()).toHaveLength(3);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('populates category filter and datalist from snippets and combines with search', async () => {
    const promise = showTemplateManagerDialog(baseDeps());
    await flush();
    openSnippetsTab();

    const options = Array.from(snippetCategoryFilter().options).map((option) => option.value);
    expect(options).toEqual(['All', 'Debugging', 'General', 'Utility']);
    expect(snippetCategoryFilter().options[0].textContent).toBe('All categories');
    const datalist = Array.from(
      document.getElementById('template-manager-snippet-category-options').options
    ).map((option) => option.value);
    expect(datalist).toEqual(['Debugging', 'General', 'Utility']);

    setSnippetCategory('Debugging');
    expect(snippetCards().map((card) => card.dataset.snippetId)).toEqual(['snip-1']);
    setSnippetCategory('General');
    expect(snippetCards().map((card) => card.dataset.snippetId)).toEqual(['legacy-1']);
    setSnippetCategory('All');
    expect(snippetCards()).toHaveLength(3);

    setSnippetCategory('Utility');
    setSnippetSearch('debug');
    expect(snippetCards()).toHaveLength(0);
    expect(
      document.querySelector('#template-manager-snippet-list .snippet-manager-empty').textContent
    ).toBe('No snippets match your search.');

    setSnippetSearch('');
    setSnippetCategory('All');
    expect(snippetCards()).toHaveLength(3);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Snippet manager create and edit', () => {
  it('validates new snippets inline without calling saveSnippet', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    q('snippet-new').click();
    expect(snippetForm().classList.contains('hidden')).toBe(false);
    expect(snippetFormHeading().textContent).toBe('New snippet');
    expect(snippetField('language').value).toBe('text');
    expect(snippetField('category').value).toBe('General');
    expect(document.activeElement).toBe(snippetField('name'));

    fillSnippetForm({ name: '   ', code: 'code()' });
    q('snippet-form-save').click();
    expect(snippetFormError().textContent).toBe('Snippet name is required.');
    expect(snippetFormError().classList.contains('hidden')).toBe(false);
    expect(snippetField('name').getAttribute('aria-invalid')).toBe('true');
    expect(snippetField('code').getAttribute('aria-invalid')).toBeNull();

    fillSnippetForm({ name: 'Valid', code: '   ' });
    q('snippet-form-save').click();
    expect(snippetFormError().textContent).toBe('Snippet code is required.');
    expect(snippetField('code').getAttribute('aria-invalid')).toBe('true');
    expect(snippetField('name').getAttribute('aria-invalid')).toBeNull();

    fillSnippetForm({ name: 'x'.repeat(121), code: 'code()' });
    q('snippet-form-save').click();
    expect(snippetFormError().textContent).toBe('Name must be 120 characters or fewer.');

    fillSnippetForm({ name: 'Valid', language: 'l'.repeat(41), code: 'code()' });
    q('snippet-form-save').click();
    expect(snippetFormError().textContent).toBe('Language must be 40 characters or fewer.');
    expect(snippetField('language').getAttribute('aria-invalid')).toBe('true');

    fillSnippetForm({ name: 'Valid', description: 'd'.repeat(501), code: 'code()' });
    q('snippet-form-save').click();
    expect(snippetFormError().textContent).toBe('Description must be 500 characters or fewer.');

    fillSnippetForm({ name: 'Valid', category: 'c'.repeat(61), code: 'code()' });
    q('snippet-form-save').click();
    expect(snippetFormError().textContent).toBe('Category must be 60 characters or fewer.');

    fillSnippetForm({ name: 'Valid', code: 'x'.repeat(500001) });
    q('snippet-form-save').click();
    expect(snippetFormError().textContent).toBe('Snippet code must be 500000 characters or fewer.');

    expect(deps.saveSnippet).not.toHaveBeenCalled();
    expect(snippetForm().classList.contains('hidden')).toBe(false);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('creates a snippet with both code and content fields and updates the list', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    q('snippet-new').click();
    fillSnippetForm({
      name: '  Trim Me  ',
      language: '  javascript  ',
      category: '  Snippets  ',
      description: '  Useful helper  ',
      code: 'const x = 1;',
    });
    q('snippet-form-save').click();

    expect(deps.saveSnippet).toHaveBeenCalledTimes(1);
    const payload = deps.saveSnippet.mock.calls[0][0];
    expect(payload).toEqual({
      id: expect.any(String),
      name: 'Trim Me',
      language: 'javascript',
      category: 'Snippets',
      description: 'Useful helper',
      code: 'const x = 1;',
      content: 'const x = 1;',
    });
    expect(payload.id.length).toBeGreaterThan(0);

    const card = snippetCardById(payload.id);
    expect(card).not.toBeNull();
    expect(cardTitle(card)).toBe('Trim Me');
    expect(card.querySelector('.snippet-manager-badge--language').textContent).toBe('javascript');
    expect(card.querySelector('.snippet-manager-badge--category').textContent).toBe('Snippets');
    expect(card.querySelector('.snippet-manager-card-description').textContent).toBe(
      'Useful helper'
    );
    expect(card.querySelector('.snippet-manager-card-preview').textContent).toBe('const x = 1;');
    expect(snippetForm().classList.contains('hidden')).toBe(true);
    expect(snippetStatus().textContent).toBe('Snippet saved.');
    expect(snippetStatus().classList.contains('snippet-manager-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Snippet saved.', 'success');
    expect(q('snippet-summary').textContent).toBe('4 snippets');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('defaults blank language and category and handles array save results', async () => {
    const saved = [
      ...baseSnippets(),
      snippet({ id: 'array-saved', name: 'Array Saved', language: 'text', category: 'General' }),
    ];
    const deps = baseDeps({ saveSnippet: jest.fn(() => saved) });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    q('snippet-new').click();
    fillSnippetForm({ name: 'Blank Defaults', language: '  ', category: '  ', code: 'body()' });
    q('snippet-form-save').click();

    const payload = deps.saveSnippet.mock.calls[0][0];
    expect(payload.language).toBe('text');
    expect(payload.category).toBe('General');
    expect(payload.description).toBe('');
    expect(payload.content).toBe('body()');
    expect(snippetCardById('array-saved')).not.toBeNull();
    expect(snippetCards()).toHaveLength(4);
    expect(snippetStatus().textContent).toBe('Snippet saved.');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('refreshes through listSnippets when saveSnippet returns no payload', async () => {
    let stored = baseSnippets();
    const deps = baseDeps({
      listSnippets: jest.fn(() => stored),
      saveSnippet: jest.fn((entry) => {
        stored = [...stored, { ...entry, id: 'refreshed-id' }];
        return undefined;
      }),
    });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    q('snippet-new').click();
    fillSnippetForm({ name: 'Refresh Me', code: 'refresh()' });
    q('snippet-form-save').click();

    expect(deps.listSnippets).toHaveBeenCalledTimes(2);
    expect(snippetCardById('refreshed-id')).not.toBeNull();
    expect(snippetCards()).toHaveLength(4);
    expect(snippetStatus().textContent).toBe('Snippet saved.');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('edits a snippet preserving id and extra fields and syncs code/content', async () => {
    const stored = snippet({
      id: 'edit-me',
      name: 'Original',
      code: 'old()',
      content: 'old()',
      pinned: true,
      createdAt: '2027-01-01T10:00:00.000+05:30',
    });
    const deps = baseDeps({
      listSnippets: jest.fn(() => [stored]),
      saveSnippet: jest.fn((entry) => ({ ...entry })),
    });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    clickRole(snippetCardById('edit-me'), 'snippet-edit');
    expect(snippetForm().classList.contains('hidden')).toBe(false);
    expect(snippetFormHeading().textContent).toBe('Edit snippet');
    expect(snippetField('name').value).toBe('Original');
    expect(snippetField('language').value).toBe('javascript');
    expect(snippetField('category').value).toBe('Debugging');
    expect(snippetField('description').value).toBe('Prints a debug line');
    expect(snippetField('code').value).toBe('old()');
    expect(document.activeElement).toBe(snippetField('name'));

    fillSnippetForm({
      name: 'Updated',
      language: 'typescript',
      category: 'Utility',
      description: 'Updated description',
      code: 'newCode();',
    });
    q('snippet-form-save').click();

    expect(deps.saveSnippet).toHaveBeenCalledWith({
      id: 'edit-me',
      name: 'Updated',
      language: 'typescript',
      category: 'Utility',
      description: 'Updated description',
      code: 'newCode();',
      content: 'newCode();',
      pinned: true,
      createdAt: '2027-01-01T10:00:00.000+05:30',
    });
    const card = snippetCardById('edit-me');
    expect(cardTitle(card)).toBe('Updated');
    expect(card.querySelector('.snippet-manager-card-preview').textContent).toBe('newCode();');
    expect(snippetCards()).toHaveLength(1);
    expect(snippetForm().classList.contains('hidden')).toBe(true);
    expect(snippetStatus().textContent).toBe('Snippet updated.');
    expect(deps.notify).toHaveBeenCalledWith('Snippet updated.', 'success');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('edits a legacy content-only snippet and saves both fields', async () => {
    const deps = baseDeps({
      listSnippets: jest.fn(() => [
        { id: 'legacy-edit', name: 'Legacy', content: 'legacyCode();' },
      ]),
    });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    clickRole(snippetCardById('legacy-edit'), 'snippet-edit');
    expect(snippetField('code').value).toBe('legacyCode();');
    expect(snippetField('language').value).toBe('text');
    expect(snippetField('category').value).toBe('General');
    q('snippet-form-save').click();

    expect(deps.saveSnippet.mock.calls[0][0]).toEqual({
      id: 'legacy-edit',
      name: 'Legacy',
      language: 'text',
      category: 'General',
      description: '',
      code: 'legacyCode();',
      content: 'legacyCode();',
    });

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('cancels the snippet form without saving', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    q('snippet-new').click();
    fillSnippetForm({ name: 'Discard', code: 'discard()' });
    q('snippet-form-cancel').click();

    expect(snippetForm().classList.contains('hidden')).toBe(true);
    expect(deps.saveSnippet).not.toHaveBeenCalled();

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows save failures inline and keeps the form open for sync and async errors', async () => {
    const deps = baseDeps({
      saveSnippet: jest.fn(() => Promise.reject(new Error('Disk full'))),
    });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    q('snippet-new').click();
    fillSnippetForm({ name: 'Persisted?', code: 'body()' });
    q('snippet-form-save').click();
    await flush();

    expect(snippetFormError().textContent).toBe('Disk full');
    expect(snippetFormError().classList.contains('hidden')).toBe(false);
    expect(snippetForm().classList.contains('hidden')).toBe(false);
    expect(snippetStatus().classList.contains('hidden')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Disk full', 'error');
    expect(q('snippet-form-save').disabled).toBe(false);
    expect(isTemplateManagerDialogOpen()).toBe(true);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);

    const throwing = baseDeps({
      saveSnippet: jest.fn(() => {
        throw new Error('Read-only storage');
      }),
    });
    const second = showTemplateManagerDialog(throwing);
    await flush();
    openSnippetsTab();
    q('snippet-new').click();
    fillSnippetForm({ name: 'Unsaved', code: 'body()' });
    q('snippet-form-save').click();
    expect(snippetFormError().textContent).toBe('Read-only storage');
    expect(q('snippet-form-save').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });

  it('uses invoke save-snippet with the canonical payload when no adapter is injected', async () => {
    const stored = [snippet()];
    const invoke = jest.fn((channel, payload) => {
      if (channel === 'get-snippets') return Promise.resolve(stored);
      if (channel === 'save-snippet') return Promise.resolve([...stored, payload]);
      return Promise.reject(new Error(`Unexpected channel: ${channel}`));
    });
    const deps = baseDeps({
      listSnippets: undefined,
      saveSnippet: undefined,
      deleteSnippet: undefined,
      invoke,
    });
    const promise = showTemplateManagerDialog(deps);
    openSnippetsTab();
    await flush();

    q('snippet-new').click();
    fillSnippetForm({ name: 'Via Invoke', language: 'bash', category: 'Shell', code: 'ls -la' });
    q('snippet-form-save').click();
    await flush();

    const call = invoke.mock.calls.find(([channel]) => channel === 'save-snippet');
    expect(call).toBeTruthy();
    expect(call[1]).toEqual({
      id: expect.any(String),
      name: 'Via Invoke',
      language: 'bash',
      category: 'Shell',
      description: '',
      code: 'ls -la',
      content: 'ls -la',
    });
    expect(snippetCards()).toHaveLength(2);
    expect(snippetStatus().textContent).toBe('Snippet saved.');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });
});

describe('Snippet manager deletion', () => {
  it('requires inline confirmation and deletes only after the second click', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    clickRole(snippetCardById('snip-1'), 'snippet-delete');
    expect(deps.deleteSnippet).not.toHaveBeenCalled();
    const card = snippetCardById('snip-1');
    expect(card).not.toBeNull();
    expect(card.querySelector('[data-role="snippet-delete"]')).toBeNull();
    expect(card.querySelector('[data-role="snippet-edit"]')).toBeNull();
    expect(card.querySelector('[data-role="snippet-confirm-delete"]')).not.toBeNull();
    expect(card.textContent).toContain('Delete this snippet?');

    clickRole(snippetCardById('snip-1'), 'snippet-cancel-delete');
    expect(snippetCardById('snip-1').querySelector('[data-role="snippet-delete"]')).not.toBeNull();
    expect(deps.deleteSnippet).not.toHaveBeenCalled();

    clickRole(snippetCardById('snip-1'), 'snippet-delete');
    clickRole(snippetCardById('snip-1'), 'snippet-confirm-delete');

    expect(deps.deleteSnippet).toHaveBeenCalledWith('snip-1');
    expect(snippetCardById('snip-1')).toBeNull();
    expect(snippetCards()).toHaveLength(2);
    expect(snippetStatus().textContent).toBe('Snippet deleted.');
    expect(snippetStatus().classList.contains('snippet-manager-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Snippet deleted.', 'success');
    expect(q('snippet-summary').textContent).toBe('2 snippets');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('resets the confirm state after the 3 second timeout', async () => {
    jest.useFakeTimers();
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);
    openSnippetsTab();

    clickRole(snippetCardById('snip-1'), 'snippet-delete');
    expect(
      snippetCardById('snip-1').querySelector('[data-role="snippet-confirm-delete"]')
    ).not.toBeNull();

    jest.advanceTimersByTime(2999);
    expect(
      snippetCardById('snip-1').querySelector('[data-role="snippet-confirm-delete"]')
    ).not.toBeNull();

    jest.advanceTimersByTime(5);
    expect(
      snippetCardById('snip-1').querySelector('[data-role="snippet-confirm-delete"]')
    ).toBeNull();
    expect(snippetCardById('snip-1').querySelector('[data-role="snippet-delete"]')).not.toBeNull();
    expect(deps.deleteSnippet).not.toHaveBeenCalled();

    jest.useRealTimers();
    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('accepts an updated array from deleteSnippet and handles not found', async () => {
    const deps = baseDeps({
      deleteSnippet: jest.fn(() => [snippet({ id: 'snip-2', name: 'Python Loop' })]),
    });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    clickRole(snippetCardById('snip-1'), 'snippet-delete');
    clickRole(snippetCardById('snip-1'), 'snippet-confirm-delete');

    expect(snippetCards()).toHaveLength(1);
    expect(snippetCardById('snip-1')).toBeNull();
    expect(snippetCardById('snip-2')).not.toBeNull();

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);

    const notFound = baseDeps({ deleteSnippet: jest.fn(() => false) });
    const second = showTemplateManagerDialog(notFound);
    await flush();
    openSnippetsTab();
    clickRole(snippetCardById('snip-1'), 'snippet-delete');
    clickRole(snippetCardById('snip-1'), 'snippet-confirm-delete');

    expect(snippetCardById('snip-1')).not.toBeNull();
    expect(snippetStatus().textContent).toBe('Snippet not found.');
    expect(snippetStatus().classList.contains('snippet-manager-status--error')).toBe(true);
    expect(notFound.notify).toHaveBeenCalledWith('Snippet not found.', 'error');

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });

  it('shows delete failures and reverts the confirmation state', async () => {
    const deps = baseDeps({
      deleteSnippet: jest.fn(() => Promise.reject(new Error('Permission denied'))),
    });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    clickRole(snippetCardById('snip-1'), 'snippet-delete');
    clickRole(snippetCardById('snip-1'), 'snippet-confirm-delete');
    await flush();

    const card = snippetCardById('snip-1');
    expect(card).not.toBeNull();
    expect(card.querySelector('[data-role="snippet-delete"]')).not.toBeNull();
    expect(card.querySelector('[data-role="snippet-confirm-delete"]')).toBeNull();
    expect(snippetStatus().textContent).toBe('Permission denied');
    expect(snippetStatus().classList.contains('snippet-manager-status--error')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Permission denied', 'error');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('uses invoke delete-snippet when no adapter is injected', async () => {
    let stored = [snippet(), snippet({ id: 'snip-2', name: 'Second' })];
    const invoke = jest.fn((channel, payload) => {
      if (channel === 'get-snippets') return Promise.resolve(stored);
      if (channel === 'delete-snippet') {
        stored = stored.filter((entry) => entry.id !== payload);
        return Promise.resolve(stored);
      }
      return Promise.reject(new Error(`Unexpected channel: ${channel}`));
    });
    const deps = baseDeps({
      listSnippets: undefined,
      saveSnippet: undefined,
      deleteSnippet: undefined,
      invoke,
    });
    const promise = showTemplateManagerDialog(deps);
    openSnippetsTab();
    await flush();

    clickRole(snippetCardById('snip-1'), 'snippet-delete');
    clickRole(snippetCardById('snip-1'), 'snippet-confirm-delete');
    await flush();

    expect(invoke).toHaveBeenCalledWith('delete-snippet', 'snip-1');
    expect(snippetCardById('snip-1')).toBeNull();
    expect(snippetCards()).toHaveLength(1);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });
});

describe('Snippet manager insert and busy states', () => {
  it('inserts snippet code via insertContent, notifies and resolves true', async () => {
    const deps = baseDeps();
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    clickRole(snippetCardById('snip-1'), 'snippet-insert');

    expect(deps.insertContent).toHaveBeenCalledTimes(1);
    expect(deps.insertContent).toHaveBeenCalledWith('console.log("debug", value);');
    expect(deps.copyText).not.toHaveBeenCalled();
    expect(deps.notify).toHaveBeenCalledWith('Snippet inserted.', 'success');
    await expect(promise).resolves.toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(false);
    expect(snippetStatus().textContent).toBe('Snippet inserted.');
  });

  it('falls back to copyText when insertContent is absent', async () => {
    const deps = baseDeps({ insertContent: undefined });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    clickRole(snippetCardById('legacy-1'), 'snippet-insert');

    expect(deps.copyText).toHaveBeenCalledWith('echo hello');
    expect(deps.notify).toHaveBeenCalledWith('Snippet copied to clipboard.', 'success');
    await expect(promise).resolves.toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(false);
    expect(snippetStatus().textContent).toBe('Snippet copied to clipboard.');
  });

  it('shows info and stays open when neither insert nor copy is available', async () => {
    const deps = baseDeps({ insertContent: undefined, copyText: undefined });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    clickRole(snippetCardById('snip-1'), 'snippet-insert');
    expect(snippetStatus().textContent).toBe('Inserting is not available.');
    expect(snippetStatus().classList.contains('snippet-manager-status--info')).toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(true);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('reports sync and async insert failures and stays open', async () => {
    const asyncDeps = baseDeps({
      insertContent: jest.fn(() => Promise.reject(new Error('Editor locked'))),
    });
    const first = showTemplateManagerDialog(asyncDeps);
    await flush();
    openSnippetsTab();
    clickRole(snippetCardById('snip-1'), 'snippet-insert');
    await flush();

    expect(snippetStatus().textContent).toBe('Editor locked');
    expect(snippetStatus().classList.contains('snippet-manager-status--error')).toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(true);
    expect(q('snippet-new').disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const syncDeps = baseDeps({
      insertContent: jest.fn(() => {
        throw new Error('Insert failed');
      }),
    });
    const second = showTemplateManagerDialog(syncDeps);
    await flush();
    openSnippetsTab();
    clickRole(snippetCardById('snip-1'), 'snippet-insert');
    expect(snippetStatus().textContent).toBe('Insert failed');
    expect(isTemplateManagerDialogOpen()).toBe(true);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);
  });

  it('disables snippet controls while an async insert is pending', async () => {
    const pending = deferred();
    const deps = baseDeps({ insertContent: jest.fn(() => pending.promise) });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    clickRole(snippetCardById('snip-1'), 'snippet-insert');
    expect(q('snippet-new').disabled).toBe(true);
    expect(q('snippet-form-save').disabled).toBe(true);
    expect(snippetSearch().disabled).toBe(true);
    expect(snippetCategoryFilter().disabled).toBe(true);
    expect(snippetCardById('snip-1').querySelector('[data-role="snippet-insert"]').disabled).toBe(
      true
    );
    expect(dialogEl().getAttribute('aria-busy')).toBe('true');

    pending.resolve();
    await expect(promise).resolves.toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(false);
  });

  it('disables snippet controls while a save is pending and re-enables on failure', async () => {
    const pending = deferred();
    const deps = baseDeps({ saveSnippet: jest.fn(() => pending.promise) });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();
    q('snippet-new').click();
    fillSnippetForm({ name: 'Pending Save', code: 'pending()' });
    q('snippet-form-save').click();

    expect(q('snippet-form-save').disabled).toBe(true);
    expect(q('snippet-form-cancel').disabled).toBe(true);
    expect(q('snippet-new').disabled).toBe(true);
    expect(snippetSearch().disabled).toBe(true);
    expect(snippetField('name').disabled).toBe(true);
    expect(snippetField('code').disabled).toBe(true);
    expect(dialogEl().getAttribute('aria-busy')).toBe('true');

    pending.reject(new Error('Save failed'));
    await flush();

    expect(q('snippet-form-save').disabled).toBe(false);
    expect(q('snippet-form-cancel').disabled).toBe(false);
    expect(q('snippet-new').disabled).toBe(false);
    expect(snippetField('code').disabled).toBe(false);
    expect(dialogEl().getAttribute('aria-busy')).toBe('false');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Snippet manager accessibility, XSS safety and races', () => {
  it('supports arrow-key tab navigation with roving focus', async () => {
    const promise = showTemplateManagerDialog(baseDeps());
    await flush();

    const tabTemplates = q('tab-templates');
    const tabSnippets = q('tab-snippets');
    tabTemplates.focus();
    tabTemplates.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    );
    expect(tabSnippets.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabSnippets);
    expect(q('panel-snippets').classList.contains('hidden')).toBe(false);

    tabSnippets.focus();
    tabSnippets.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })
    );
    expect(tabTemplates.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabTemplates);

    tabTemplates.focus();
    tabTemplates.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })
    );
    expect(tabSnippets.getAttribute('aria-selected')).toBe('true');

    tabSnippets.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })
    );
    expect(tabTemplates.getAttribute('aria-selected')).toBe('true');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('labels snippet form fields and exposes live status and alert regions', async () => {
    const promise = showTemplateManagerDialog(baseDeps());
    await flush();

    expect(q('snippets-status').getAttribute('role')).toBe('status');
    expect(q('snippets-status').getAttribute('aria-live')).toBe('polite');
    expect(q('snippet-form-error').getAttribute('role')).toBe('alert');
    for (const id of [
      'template-manager-snippet-search',
      'template-manager-snippet-category-filter',
      'template-manager-snippet-name',
      'template-manager-snippet-language',
      'template-manager-snippet-category',
      'template-manager-snippet-description',
      'template-manager-snippet-code',
    ]) {
      expect(document.getElementById(id)).not.toBeNull();
    }
    for (const field of ['name', 'language', 'category', 'description', 'code']) {
      const input = snippetField(field);
      const label = dialogEl().querySelector(`label[for="${input.id}"]`);
      expect(label).not.toBeNull();
      expect(label.textContent.length).toBeGreaterThan(0);
    }
    const languages = Array.from(
      document.getElementById('template-manager-snippet-language-options').options
    ).map((option) => option.value);
    expect(languages).toEqual(expect.arrayContaining(['text', 'markdown', 'javascript', 'python']));

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('renders untrusted snippet fields and errors as text, not markup', async () => {
    const payload = '<img src=x onerror="window.__xss=1">';
    const snippets = [
      snippet({
        id: 'xss-snippet',
        name: payload,
        language: '<b>js</b>',
        category: '<script>window.__xss=2</script>',
        description: '<svg onload="window.__xss=3">',
        code: '<img src=x onerror="window.__xss=4">',
      }),
    ];
    const deps = baseDeps({
      listSnippets: jest.fn(() => snippets),
      saveSnippet: jest.fn(() => Promise.reject(new Error('<img src=x onerror="window.__xss=5">'))),
    });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    const card = snippetCardById('xss-snippet');
    expect(cardTitle(card)).toBe(payload);
    expect(card.querySelector('.snippet-manager-badge--language').textContent).toBe('<b>js</b>');
    expect(card.querySelector('.snippet-manager-badge--category').textContent).toBe(
      '<script>window.__xss=2</script>'
    );
    expect(card.querySelector('.snippet-manager-card-description').textContent).toBe(
      '<svg onload="window.__xss=3">'
    );
    expect(card.querySelector('.snippet-manager-card-preview').textContent).toBe(
      '<img src=x onerror="window.__xss=4">'
    );
    expect(card.querySelector('img')).toBeNull();
    expect(card.querySelector('script')).toBeNull();
    expect(card.querySelector('svg')).toBeNull();
    const categoryOption = Array.from(snippetCategoryFilter().options).find(
      (option) => option.value === '<script>window.__xss=2</script>'
    );
    expect(categoryOption).toBeTruthy();
    expect(categoryOption.textContent).toBe('<script>window.__xss=2</script>');
    expect(dialogEl().querySelector('option script')).toBeNull();
    expect(window.__xss).toBeUndefined();

    clickRole(card, 'snippet-edit');
    fillSnippetForm({ name: 'Valid', code: 'valid()' });
    q('snippet-form-save').click();
    await flush();
    expect(snippetFormError().textContent).toBe('<img src=x onerror="window.__xss=5">');
    expect(snippetFormError().querySelector('img')).toBeNull();
    expect(window.__xss).toBeUndefined();

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('ignores pending snippet loads and saves that settle after closing', async () => {
    const loadPending = deferred();
    const loadDeps = baseDeps({ listSnippets: jest.fn(() => loadPending.promise) });
    const first = showTemplateManagerDialog(loadDeps);
    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    loadPending.resolve([snippet({ id: 'late', name: '<script>window.__xss=1</script>' })]);
    await flush();
    expect(snippetCards()).toHaveLength(0);
    expect(loadDeps.notify).not.toHaveBeenCalled();
    expect(snippetStatus().classList.contains('hidden')).toBe(true);
    expect(window.__xss).toBeUndefined();

    const savePending = deferred();
    const saveDeps = baseDeps({ saveSnippet: jest.fn(() => savePending.promise) });
    const second = showTemplateManagerDialog(saveDeps);
    await flush();
    openSnippetsTab();
    q('snippet-new').click();
    fillSnippetForm({ name: 'Late save', code: 'late()' });
    q('snippet-form-save').click();
    expect(q('snippet-form-save').disabled).toBe(true);

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);

    savePending.resolve({ id: 'late-save', name: 'Late save', code: 'late()' });
    await flush();
    expect(saveDeps.notify).not.toHaveBeenCalled();
    expect(snippetStatus().classList.contains('hidden')).toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(false);

    const third = showTemplateManagerDialog(baseDeps());
    await flush();
    expect(q('snippet-form-save').disabled).toBe(false);
    expect(snippetForm().classList.contains('hidden')).toBe(true);
    expect(snippetCards()).toHaveLength(3);

    closeTemplateManagerDialog();
    await expect(third).resolves.toBe(false);
  });

  it('ignores pending snippet deletes that settle after closing', async () => {
    const pending = deferred();
    const deps = baseDeps({ deleteSnippet: jest.fn(() => pending.promise) });
    const promise = showTemplateManagerDialog(deps);
    await flush();
    openSnippetsTab();

    clickRole(snippetCardById('snip-1'), 'snippet-delete');
    clickRole(snippetCardById('snip-1'), 'snippet-confirm-delete');
    expect(dialogEl().getAttribute('aria-busy')).toBe('true');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);

    pending.reject(new Error('late delete error'));
    await flush();
    expect(deps.notify).not.toHaveBeenCalled();
    expect(snippetStatus().classList.contains('hidden')).toBe(true);
    expect(isTemplateManagerDialogOpen()).toBe(false);
  });
});

describe('Snippet manager JSON export', () => {
  it('exports normalized snippets as versioned pretty JSON via saveTextFile', async () => {
    const deps = baseDeps({
      saveTextFile: jest.fn(() => ({ canceled: false, path: '/tmp/snippets.json' })),
    });
    const { promise } = await openSnippetDialog(deps);

    snippetExportButton().click();
    await flush();

    expect(deps.saveTextFile).toHaveBeenCalledTimes(1);
    const payload = deps.saveTextFile.mock.calls[0][0];
    const parsed = JSON.parse(payload.content);
    expect(parsed.version).toBe(1);
    expect(parsed.exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+05:30$/);
    expect(parsed.snippets).toEqual([
      {
        id: 'snip-1',
        name: 'Log Debug',
        language: 'javascript',
        category: 'Debugging',
        description: 'Prints a debug line',
        code: 'console.log("debug", value);',
        content: 'console.log("debug", value);',
      },
      {
        id: 'snip-2',
        name: 'Python Loop',
        language: 'python',
        category: 'Utility',
        description: 'Iterate a list',
        code: 'for item in items:\n    print(item)',
        content: 'for item in items:\n    print(item)',
      },
      {
        id: 'legacy-1',
        name: 'Legacy Echo',
        language: 'text',
        category: 'General',
        description: '',
        code: 'echo hello',
        content: 'echo hello',
      },
    ]);
    expect(payload.content.split('\n').length).toBeGreaterThan(1);
    expect(payload.defaultName).toMatch(/^snippets-\d{4}-\d{2}-\d{2}\.json$/);
    expect(payload.title).toBe('Export Snippets');
    expect(payload.filters).toEqual(
      expect.arrayContaining([{ name: 'JSON', extensions: ['json'] }])
    );
    expect(snippetStatus().textContent).toBe('Snippets exported to /tmp/snippets.json.');
    expect(snippetStatus().classList.contains('snippet-manager-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Snippets exported.', 'success');
    expect(snippetExportButton().disabled).toBe(false);
    expect(snippetImportButton().disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows info and does not open a save dialog when there are no snippets', async () => {
    const deps = baseDeps({
      listSnippets: jest.fn(() => []),
      saveTextFile: jest.fn(),
    });
    const { promise } = await openSnippetDialog(deps);

    snippetExportButton().click();
    await flush();

    expect(snippetStatus().textContent).toBe('No snippets to export.');
    expect(snippetStatus().classList.contains('snippet-manager-status--info')).toBe(true);
    expect(deps.saveTextFile).not.toHaveBeenCalled();
    expect(snippetExportButton().disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('handles export cancellation, pathless success and failures', async () => {
    const canceled = baseDeps({ saveTextFile: jest.fn(() => ({ canceled: true })) });
    const { promise: first } = await openSnippetDialog(canceled);
    snippetExportButton().click();
    await flush();
    expect(snippetStatus().textContent).toBe('Export canceled.');
    expect(snippetStatus().classList.contains('snippet-manager-status--info')).toBe(true);
    expect(canceled.notify).not.toHaveBeenCalled();
    expect(snippetExportButton().disabled).toBe(false);
    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const pathless = baseDeps({ saveTextFile: jest.fn(() => true) });
    const { promise: second } = await openSnippetDialog(pathless);
    snippetExportButton().click();
    await flush();
    expect(snippetStatus().textContent).toBe('Snippets exported.');
    expect(snippetStatus().classList.contains('snippet-manager-status--success')).toBe(true);
    expect(pathless.notify).toHaveBeenCalledWith('Snippets exported.', 'success');
    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);

    const failing = baseDeps({
      saveTextFile: jest.fn(() => Promise.reject(new Error('Disk full'))),
    });
    const { promise: third } = await openSnippetDialog(failing);
    snippetExportButton().click();
    await flush();
    expect(snippetStatus().textContent).toBe('Disk full');
    expect(snippetStatus().classList.contains('snippet-manager-status--error')).toBe(true);
    expect(failing.notify).toHaveBeenCalledWith('Disk full', 'error');
    expect(snippetExportButton().disabled).toBe(false);
    closeTemplateManagerDialog();
    await expect(third).resolves.toBe(false);
  });

  it('disables snippet controls while the export is pending and re-enables on success', async () => {
    const pending = deferred();
    const deps = baseDeps({ saveTextFile: jest.fn(() => pending.promise) });
    const { promise } = await openSnippetDialog(deps);

    snippetExportButton().click();
    expect(snippetExportButton().disabled).toBe(true);
    expect(snippetImportButton().disabled).toBe(true);
    expect(q('snippet-new').disabled).toBe(true);
    expect(snippetSearch().disabled).toBe(true);
    expect(dialogEl().getAttribute('aria-busy')).toBe('true');
    expect(snippetStatus().textContent).toBe('Preparing export…');

    pending.resolve({ canceled: false, path: '/tmp/snippets.json' });
    await flush();

    expect(snippetStatus().textContent).toBe('Snippets exported to /tmp/snippets.json.');
    expect(snippetExportButton().disabled).toBe(false);
    expect(snippetImportButton().disabled).toBe(false);
    expect(snippetSearch().disabled).toBe(false);
    expect(dialogEl().getAttribute('aria-busy')).toBe('false');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Snippet manager JSON import', () => {
  it('imports a versioned payload, saves each snippet and refreshes the list', async () => {
    const imported = [
      snippet({
        id: 'snip-new-1',
        name: 'Array Map',
        language: 'javascript',
        category: 'Arrays',
        description: 'Maps items',
        code: 'items.map(fn)',
      }),
      snippet({
        id: 'snip-new-2',
        name: 'SQL Count',
        language: 'sql',
        category: 'Database',
        description: '',
        code: 'SELECT COUNT(*) FROM t;',
      }),
    ];
    const deps = baseDeps({
      openTextFile: jest.fn(() => ({
        path: '/tmp/snippets.json',
        content: JSON.stringify(exportPayload(imported)),
      })),
    });
    const { promise } = await openSnippetDialog(deps);

    snippetImportButton().click();
    await flush();

    expect(deps.openTextFile).toHaveBeenCalledTimes(1);
    const openPayload = deps.openTextFile.mock.calls[0][0];
    expect(openPayload.title).toBe('Import Snippets');
    expect(openPayload.filters).toEqual(
      expect.arrayContaining([{ name: 'JSON', extensions: ['json'] }])
    );
    expect(deps.saveSnippet).toHaveBeenCalledTimes(2);
    expect(deps.saveSnippet).toHaveBeenNthCalledWith(1, {
      id: 'snip-new-1',
      name: 'Array Map',
      language: 'javascript',
      category: 'Arrays',
      description: 'Maps items',
      code: 'items.map(fn)',
      content: 'items.map(fn)',
    });
    expect(deps.saveSnippet).toHaveBeenNthCalledWith(2, {
      id: 'snip-new-2',
      name: 'SQL Count',
      language: 'sql',
      category: 'Database',
      description: '',
      code: 'SELECT COUNT(*) FROM t;',
      content: 'SELECT COUNT(*) FROM t;',
    });
    expect(snippetCards()).toHaveLength(5);
    expect(snippetCardById('snip-new-1')).not.toBeNull();
    expect(snippetCardById('snip-new-2')).not.toBeNull();
    expect(snippetStatus().textContent).toBe('Imported 2, skipped 0.');
    expect(snippetStatus().classList.contains('snippet-manager-status--success')).toBe(true);
    expect(snippetImportErrors().classList.contains('hidden')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Imported 2, skipped 0.', 'success');
    expect(snippetImportButton().disabled).toBe(false);
    expect(snippetExportButton().disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('skips existing ids and assigns new ids for in-batch duplicates and missing ids', async () => {
    const entries = [
      snippet({ id: 'snip-1', name: 'Overwrite Attempt', code: 'evil()' }),
      snippet({ id: 'batch-1', name: 'First Batch', code: 'one()' }),
      snippet({ id: 'batch-1', name: 'Second Batch', code: 'two()' }),
      { name: 'No Id Snippet', code: 'three()' },
    ];
    const deps = baseDeps({
      openTextFile: jest.fn(() => ({
        path: '/tmp/snippets.json',
        content: JSON.stringify(exportPayload(entries)),
      })),
    });
    const { promise } = await openSnippetDialog(deps);

    snippetImportButton().click();
    await flush();

    expect(deps.saveSnippet).toHaveBeenCalledTimes(3);
    const saved = deps.saveSnippet.mock.calls.map((call) => call[0]);
    expect(saved.map((entry) => entry.name)).toEqual([
      'First Batch',
      'Second Batch',
      'No Id Snippet',
    ]);
    expect(saved[0].id).toBe('batch-1');
    expect(saved[1].id).not.toBe('batch-1');
    expect(saved[1].id).toMatch(/^snippet-/);
    expect(saved[2].id).toMatch(/^snippet-/);
    expect(saved[2].id).not.toBe(saved[1].id);

    expect(snippetStatus().textContent).toBe('Imported 3, skipped 1.');
    expect(snippetStatus().classList.contains('snippet-manager-status--success')).toBe(true);
    expect(snippetImportErrorItems()).toEqual(['Item 1: Snippet "snip-1" already exists']);
    expect(snippetImportErrors().classList.contains('hidden')).toBe(false);
    expect(snippetCardById('snip-1').querySelector('.snippet-manager-card-title').textContent).toBe(
      'Log Debug'
    );
    expect(snippetCards()).toHaveLength(6);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('imports a plain array using title/content aliases and clamps field lengths', async () => {
    const entries = [
      {
        title: '  Alias Snippet  ',
        content: 'legacy body',
        category: '  Misc  ',
        description: '  keep me  ',
        language: '  ',
      },
      {
        name: 'L'.repeat(200),
        language: 'x'.repeat(50),
        category: 'c'.repeat(80),
        description: 'd'.repeat(600),
        code: 'y'.repeat(500005),
      },
    ];
    const deps = baseDeps({
      openTextFile: jest.fn(() => ({
        path: '/tmp/array.json',
        content: JSON.stringify(entries),
      })),
    });
    const { promise } = await openSnippetDialog(deps);

    snippetImportButton().click();
    await flush();

    expect(deps.saveSnippet).toHaveBeenCalledTimes(2);
    const saved = deps.saveSnippet.mock.calls.map((call) => call[0]);
    expect(saved[0]).toMatchObject({
      name: 'Alias Snippet',
      language: 'text',
      category: 'Misc',
      description: 'keep me',
      code: 'legacy body',
      content: 'legacy body',
    });
    expect(saved[0].id).toMatch(/^snippet-/);
    expect(saved[1].name).toHaveLength(120);
    expect(saved[1].language).toHaveLength(40);
    expect(saved[1].category).toHaveLength(60);
    expect(saved[1].description).toHaveLength(500);
    expect(saved[1].code).toHaveLength(500000);
    expect(saved[1].content).toHaveLength(500000);
    expect(snippetStatus().textContent).toBe('Imported 2, skipped 0.');
    expect(snippetCards()).toHaveLength(5);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('skips invalid entries with per-item errors and keeps existing snippets', async () => {
    const entries = [
      null,
      { name: 'Missing Code' },
      { name: '   ', code: 'x()' },
      { name: 'Empty Content', content: '   ' },
      { name: 'Valid One', code: 'ok()' },
      'not-an-object',
    ];
    const deps = baseDeps({
      openTextFile: jest.fn(() => ({
        path: '/tmp/mixed.json',
        content: JSON.stringify(entries),
      })),
    });
    const { promise } = await openSnippetDialog(deps);

    snippetImportButton().click();
    await flush();

    expect(deps.saveSnippet).toHaveBeenCalledTimes(1);
    expect(deps.saveSnippet.mock.calls[0][0]).toMatchObject({
      name: 'Valid One',
      language: 'text',
      category: 'General',
      description: '',
      code: 'ok()',
      content: 'ok()',
    });
    expect(snippetStatus().textContent).toBe('Imported 1, skipped 5.');
    expect(snippetStatus().classList.contains('snippet-manager-status--success')).toBe(true);
    expect(snippetImportErrorItems()).toEqual([
      'Item 1: Snippet must be an object',
      'Item 2: Snippet code is required',
      'Item 3: Snippet name is required',
      'Item 4: Snippet code is required',
      'Item 6: Snippet must be an object',
    ]);
    expect(snippetImportErrors().classList.contains('hidden')).toBe(false);
    expect(snippetCards()).toHaveLength(4);
    expect(snippetCardById('snip-1')).not.toBeNull();

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('rejects invalid JSON, wrong shapes and unsupported versions without changing snippets', async () => {
    const invalidJson = baseDeps({
      openTextFile: jest.fn(() => ({ path: '/tmp/bad.json', content: '{ not json' })),
    });
    const { promise: first } = await openSnippetDialog(invalidJson);
    snippetImportButton().click();
    await flush();
    expect(snippetStatus().textContent.startsWith('Invalid JSON:')).toBe(true);
    expect(snippetStatus().classList.contains('snippet-manager-status--error')).toBe(true);
    expect(invalidJson.saveSnippet).not.toHaveBeenCalled();
    expect(snippetCards()).toHaveLength(3);
    expect(snippetImportButton().disabled).toBe(false);
    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const wrongShape = baseDeps({
      openTextFile: jest.fn(() => ({
        path: '/tmp/shape.json',
        content: JSON.stringify({ snippets: 'nope' }),
      })),
    });
    const { promise: second } = await openSnippetDialog(wrongShape);
    snippetImportButton().click();
    await flush();
    expect(snippetStatus().textContent).toBe('The file does not contain a snippets list.');
    expect(snippetStatus().classList.contains('snippet-manager-status--error')).toBe(true);
    expect(wrongShape.saveSnippet).not.toHaveBeenCalled();
    expect(snippetCards()).toHaveLength(3);
    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);

    const oldVersion = baseDeps({
      openTextFile: jest.fn(() => ({
        path: '/tmp/version.json',
        content: JSON.stringify({ version: 2, snippets: [] }),
      })),
    });
    const { promise: third } = await openSnippetDialog(oldVersion);
    snippetImportButton().click();
    await flush();
    expect(snippetStatus().textContent).toBe('Unsupported snippets version (2).');
    expect(snippetStatus().classList.contains('snippet-manager-status--error')).toBe(true);
    expect(oldVersion.saveSnippet).not.toHaveBeenCalled();
    closeTemplateManagerDialog();
    await expect(third).resolves.toBe(false);
  });

  it('handles canceled selection and unreadable file content', async () => {
    const canceled = baseDeps({ openTextFile: jest.fn(() => null) });
    const { promise: first } = await openSnippetDialog(canceled);
    snippetImportButton().click();
    await flush();
    expect(snippetStatus().textContent).toBe('Import canceled.');
    expect(snippetStatus().classList.contains('snippet-manager-status--info')).toBe(true);
    expect(canceled.saveSnippet).not.toHaveBeenCalled();
    expect(snippetImportButton().disabled).toBe(false);
    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const canceledFlag = baseDeps({ openTextFile: jest.fn(() => ({ canceled: true })) });
    const { promise: second } = await openSnippetDialog(canceledFlag);
    snippetImportButton().click();
    await flush();
    expect(snippetStatus().textContent).toBe('Import canceled.');
    expect(canceledFlag.saveSnippet).not.toHaveBeenCalled();
    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(false);

    const unreadable = baseDeps({ openTextFile: jest.fn(() => ({ path: '/tmp/x.json' })) });
    const { promise: third } = await openSnippetDialog(unreadable);
    snippetImportButton().click();
    await flush();
    expect(snippetStatus().textContent).toBe('Could not read the selected file.');
    expect(snippetStatus().classList.contains('snippet-manager-status--error')).toBe(true);
    expect(unreadable.saveSnippet).not.toHaveBeenCalled();
    closeTemplateManagerDialog();
    await expect(third).resolves.toBe(false);
  });

  it('accepts an empty list without changing existing snippets', async () => {
    const deps = baseDeps({
      openTextFile: jest.fn(() => ({
        path: '/tmp/empty.json',
        content: JSON.stringify({ version: 1, snippets: [] }),
      })),
    });
    const { promise } = await openSnippetDialog(deps);

    snippetImportButton().click();
    await flush();

    expect(deps.saveSnippet).not.toHaveBeenCalled();
    expect(snippetStatus().textContent).toBe('Imported 0, skipped 0.');
    expect(snippetStatus().classList.contains('snippet-manager-status--info')).toBe(true);
    expect(snippetImportErrors().classList.contains('hidden')).toBe(true);
    expect(snippetCards()).toHaveLength(3);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('applies updated snippet arrays returned by saveSnippet', async () => {
    const store = baseSnippets();
    const deps = baseDeps({
      openTextFile: jest.fn(() => ({
        path: '/tmp/array-result.json',
        content: JSON.stringify([{ id: 'arr-1', name: 'From Array', code: 'arr()' }]),
      })),
      saveSnippet: jest.fn((entry) => {
        store.push({ ...entry });
        return store;
      }),
    });
    const { promise } = await openSnippetDialog(deps);

    snippetImportButton().click();
    await flush();

    expect(deps.saveSnippet).toHaveBeenCalledTimes(1);
    expect(snippetCardById('arr-1')).not.toBeNull();
    expect(snippetCards()).toHaveLength(4);
    expect(snippetStatus().textContent).toBe('Imported 1, skipped 0.');
    expect(snippetStatus().classList.contains('snippet-manager-status--success')).toBe(true);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('refreshes via listSnippets when saveSnippet returns no payload', async () => {
    let store = baseSnippets();
    const deps = baseDeps({
      listSnippets: jest.fn(() => store),
      openTextFile: jest.fn(() => ({
        path: '/tmp/refresh.json',
        content: JSON.stringify([{ id: 'undef-1', name: 'Needs Refresh', code: 'r()' }]),
      })),
      saveSnippet: jest.fn((entry) => {
        store = [...store, { ...entry }];
      }),
    });
    const { promise } = await openSnippetDialog(deps);

    snippetImportButton().click();
    await flush();

    expect(deps.listSnippets).toHaveBeenCalledTimes(2);
    expect(snippetCardById('undef-1')).not.toBeNull();
    expect(snippetCards()).toHaveLength(4);
    expect(snippetStatus().textContent).toBe('Imported 1, skipped 0.');

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('reports saveSnippet failures, keeps existing snippets and re-enables controls', async () => {
    const deps = baseDeps({
      openTextFile: jest.fn(() => ({
        path: '/tmp/fail.json',
        content: JSON.stringify([{ id: 'fail-1', name: 'Will Fail', code: 'fail()' }]),
      })),
      saveSnippet: jest.fn(() => Promise.reject(new Error('Disk full'))),
    });
    const { promise } = await openSnippetDialog(deps);

    snippetImportButton().click();
    await flush();

    expect(snippetStatus().textContent).toBe('Imported 0, skipped 1.');
    expect(snippetStatus().classList.contains('snippet-manager-status--error')).toBe(true);
    expect(snippetImportErrorItems()).toEqual(['Item 1: Disk full']);
    expect(deps.notify).toHaveBeenCalledWith('Imported 0, skipped 1.', 'error');
    expect(snippetCards()).toHaveLength(3);
    expect(snippetImportButton().disabled).toBe(false);
    expect(snippetExportButton().disabled).toBe(false);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('disables snippet controls while the import dialog or save is pending', async () => {
    const pendingOpen = deferred();
    const openDeps = baseDeps({ openTextFile: jest.fn(() => pendingOpen.promise) });
    const { promise: first } = await openSnippetDialog(openDeps);

    snippetImportButton().click();
    expect(snippetImportButton().disabled).toBe(true);
    expect(snippetExportButton().disabled).toBe(true);
    expect(q('snippet-new').disabled).toBe(true);
    expect(snippetSearch().disabled).toBe(true);
    expect(dialogEl().getAttribute('aria-busy')).toBe('true');
    expect(snippetStatus().textContent).toBe('Opening import file…');

    pendingOpen.reject(new Error('Access denied'));
    await flush();
    expect(snippetStatus().textContent).toBe('Access denied');
    expect(snippetStatus().classList.contains('snippet-manager-status--error')).toBe(true);
    expect(snippetImportButton().disabled).toBe(false);
    expect(snippetExportButton().disabled).toBe(false);
    expect(dialogEl().getAttribute('aria-busy')).toBe('false');
    closeTemplateManagerDialog();
    await expect(first).resolves.toBe(false);

    const pendingSave = deferred();
    const saveDeps = baseDeps({
      openTextFile: jest.fn(() => ({
        path: '/tmp/slow.json',
        content: JSON.stringify([{ id: 'slow-1', name: 'Slow', code: 'slow()' }]),
      })),
      saveSnippet: jest.fn(() => pendingSave.promise),
    });
    const { promise: second } = await openSnippetDialog(saveDeps);

    snippetImportButton().click();
    await flush();
    expect(saveDeps.saveSnippet).toHaveBeenCalledTimes(1);
    expect(snippetImportButton().disabled).toBe(true);
    expect(snippetExportButton().disabled).toBe(true);
    expect(q('snippet-new').disabled).toBe(true);
    expect(snippetSearch().disabled).toBe(true);
    expect(dialogEl().getAttribute('aria-busy')).toBe('true');

    pendingSave.resolve({ ...saveDeps.saveSnippet.mock.calls[0][0] });
    await flush();
    expect(snippetStatus().textContent).toBe('Imported 1, skipped 0.');
    expect(snippetImportButton().disabled).toBe(false);
    expect(snippetExportButton().disabled).toBe(false);
    expect(q('snippet-new').disabled).toBe(false);
    expect(dialogEl().getAttribute('aria-busy')).toBe('false');

    closeTemplateManagerDialog();
    await expect(second).resolves.toBe(true);
  });

  it('falls back to invoke dialogs and re-imports the same file without overwriting', async () => {
    const payloadJson = JSON.stringify(
      exportPayload([snippet({ id: 'inv-1', name: 'Invoke Snippet', code: 'invoke()' })])
    );
    let store = baseSnippets();
    const invoke = jest.fn((channel, arg) => {
      if (channel === 'get-snippets') return Promise.resolve(store);
      if (channel === 'open-text-file-dialog') {
        return Promise.resolve({ path: '/tmp/snippets.json', content: payloadJson });
      }
      if (channel === 'save-text-file') {
        return Promise.resolve({ canceled: false, path: '/tmp/exported-snippets.json' });
      }
      if (channel === 'save-snippet') {
        store = [...store, arg];
        return Promise.resolve(store);
      }
      return Promise.reject(new Error(`Unexpected channel: ${channel}`));
    });
    const deps = baseDeps({
      listSnippets: undefined,
      saveSnippet: undefined,
      openTextFile: undefined,
      saveTextFile: undefined,
      invoke,
    });
    const { promise } = await openSnippetDialog(deps);
    expect(snippetCards()).toHaveLength(3);

    snippetImportButton().click();
    await flush();

    const openCall = invoke.mock.calls.find(([channel]) => channel === 'open-text-file-dialog');
    expect(openCall).toBeTruthy();
    expect(openCall[1].title).toBe('Import Snippets');
    expect(openCall[1].filters).toEqual(
      expect.arrayContaining([{ name: 'JSON', extensions: ['json'] }])
    );
    const saveSnippetCalls = invoke.mock.calls.filter(([channel]) => channel === 'save-snippet');
    expect(saveSnippetCalls).toHaveLength(1);
    expect(saveSnippetCalls[0][1]).toMatchObject({
      id: 'inv-1',
      name: 'Invoke Snippet',
      code: 'invoke()',
    });
    expect(snippetCardById('inv-1')).not.toBeNull();
    expect(snippetCards()).toHaveLength(4);
    expect(snippetStatus().textContent).toBe('Imported 1, skipped 0.');

    snippetExportButton().click();
    await flush();
    const saveCall = invoke.mock.calls.find(([channel]) => channel === 'save-text-file');
    expect(saveCall).toBeTruthy();
    const exportedPayload = JSON.parse(saveCall[1].content);
    expect(exportedPayload.version).toBe(1);
    expect(exportedPayload.snippets.map((entry) => entry.id)).toContain('inv-1');
    expect(saveCall[1].defaultName).toMatch(/^snippets-\d{4}-\d{2}-\d{2}\.json$/);
    expect(snippetStatus().textContent).toBe('Snippets exported to /tmp/exported-snippets.json.');

    snippetImportButton().click();
    await flush();
    const saveSnippetCallsAfter = invoke.mock.calls.filter(
      ([channel]) => channel === 'save-snippet'
    );
    expect(saveSnippetCallsAfter).toHaveLength(1);
    expect(snippetStatus().textContent).toBe('Imported 0, skipped 1.');
    expect(snippetStatus().classList.contains('snippet-manager-status--info')).toBe(true);
    expect(snippetImportErrorItems()).toEqual(['Item 1: Snippet "inv-1" already exists']);
    expect(snippetCards()).toHaveLength(4);

    closeTemplateManagerDialog();
    await expect(promise).resolves.toBe(true);
  });
});

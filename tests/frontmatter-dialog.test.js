/**
 * @jest-environment jsdom
 *
 * Tests for the v5 front matter editor dialog (CAMS2 modal built on
 * ModalManager). Follows the DOM/ModalManager helpers from
 * prompt-dialog.test.js and ai-slop-dialog.test.js.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager

const {
  showFrontmatterDialog,
  closeFrontmatterDialog,
  isFrontmatterDialogOpen,
} = require('../src/renderer/frontmatter-dialog');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function modalEl() {
  return document.getElementById('frontmatter-dialog');
}

function rawInput() {
  return modalEl().querySelector('[data-role="raw"]');
}

function statusEl() {
  return modalEl().querySelector('[role="alert"]');
}

function previewEl() {
  return modalEl().querySelector('[data-role="preview"]');
}

function saveButton() {
  return modalEl().querySelector('.modal-footer .btn-primary');
}

function cancelButton() {
  return modalEl().querySelector('.modal-footer .btn-secondary');
}

function setRaw(value) {
  const input = rawInput();
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function dispatchKey(target, key, init = {}) {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  );
}

function makeDeps(initialDoc, overrides = {}) {
  const holder = { doc: initialDoc };
  const deps = {
    getMarkdown: jest.fn(() => holder.doc),
    onReplaceDocument: jest.fn((text) => {
      holder.doc = text;
    }),
    notify: jest.fn(),
    ...overrides,
  };
  return { deps, holder };
}

afterEach(() => {
  closeFrontmatterDialog();
  const el = modalEl();
  if (el) el.remove();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('front matter dialog: open and edit state', () => {
  test('opens with existing front matter raw, shell, focus and preview', async () => {
    const doc = '---\ntitle: Hello\ntags: [notes, docs]\n---\n\n# Heading\n';
    const { deps } = makeDeps(doc);
    const promise = showFrontmatterDialog(deps);
    const modal = modalEl();

    expect(modal).not.toBeNull();
    expect(isFrontmatterDialogOpen()).toBe(true);
    expect(modal.classList.contains('modal')).toBe(true);
    expect(modal.classList.contains('open')).toBe(true);
    expect(modal.classList.contains('hidden')).toBe(false);
    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.getAttribute('aria-modal')).toBe('true');

    const heading = modal.querySelector('.modal-header h3');
    expect(heading.textContent).toBe('Front Matter');
    expect(heading.id).toBe(modal.getAttribute('aria-labelledby'));
    expect(modal.querySelector('.modal-close i[data-lucide="x"]')).not.toBeNull();
    expect(modal.querySelector('.modal-content.large')).not.toBeNull();
    expect(modal.querySelector('.modal-backdrop[data-close]')).not.toBeNull();

    expect(rawInput().value).toBe('title: Hello\ntags: [notes, docs]');
    expect(rawInput().placeholder).toBe('title: My Document\ntags: [notes]');
    expect(document.activeElement).toBe(rawInput());
    expect(statusEl().textContent).toBe('');
    expect(saveButton().disabled).toBe(false);

    const rows = previewEl().querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('title');
    expect(rows[0].textContent).toContain('Hello');
    expect(rows[1].textContent).toContain('tags');
    expect(rows[1].textContent).toContain('[notes, docs]');

    cancelButton().click();
    await expect(promise).resolves.toBe(false);
  });

  test('creates new front matter with a blank line before the document', async () => {
    const { deps } = makeDeps('# Doc\n\nBody\n');
    const promise = showFrontmatterDialog(deps);

    expect(rawInput().value).toBe('');
    expect(saveButton().disabled).toBe(true);

    setRaw('title: New\ntags: [a, b]');
    expect(saveButton().disabled).toBe(false);
    expect(statusEl().textContent).toBe('');

    saveButton().click();
    await expect(promise).resolves.toBe(true);

    expect(deps.onReplaceDocument).toHaveBeenCalledTimes(1);
    expect(deps.onReplaceDocument).toHaveBeenCalledWith(
      '---\ntitle: New\ntags: [a, b]\n---\n\n# Doc\n\nBody\n'
    );
    expect(deps.notify).toHaveBeenCalledWith('Front matter saved.', 'success');
    expect(isFrontmatterDialogOpen()).toBe(false);
  });

  test('creates the block alone for an empty document', async () => {
    const { deps } = makeDeps('');
    const promise = showFrontmatterDialog(deps);

    setRaw('title: Solo');
    saveButton().click();

    await expect(promise).resolves.toBe(true);
    expect(deps.onReplaceDocument).toHaveBeenCalledWith('---\ntitle: Solo\n---\n');
  });

  test('preserves the body exactly when updating existing front matter', async () => {
    const body = '\n## Heading\n\n---\n\nend  \n\n';
    const doc = '---\ntitle: Old\n---\n' + body;
    const { deps } = makeDeps(doc);
    const promise = showFrontmatterDialog(deps);

    setRaw('title: New');
    saveButton().click();

    await expect(promise).resolves.toBe(true);
    expect(deps.onReplaceDocument).toHaveBeenCalledWith('---\ntitle: New\n---\n' + body);
  });

  test('preserves CRLF line endings and the body exactly', async () => {
    const body = '\r\n# Heading\r\n\r\n---\r\nend  \r\n';
    const doc = '---\r\ntitle: Old\r\ntags: [a]\r\n---\r\n' + body;
    const { deps } = makeDeps(doc);
    const promise = showFrontmatterDialog(deps);

    // Textareas normalize CRLF to LF in the DOM.
    expect(rawInput().value).toBe('title: Old\ntags: [a]');

    setRaw('title: New\ncount: 2');
    saveButton().click();

    await expect(promise).resolves.toBe(true);
    expect(deps.onReplaceDocument).toHaveBeenCalledWith(
      '---\r\ntitle: New\r\ncount: 2\r\n---\r\n' + body
    );
  });

  test('preserves a leading UTF-8 BOM', async () => {
    const doc = '\uFEFF---\ntitle: Old\n---\nBody\n';
    const { deps } = makeDeps(doc);
    const promise = showFrontmatterDialog(deps);

    expect(rawInput().value).toBe('title: Old');
    setRaw('title: New');
    saveButton().click();

    await expect(promise).resolves.toBe(true);
    expect(deps.onReplaceDocument).toHaveBeenCalledWith('\uFEFF---\ntitle: New\n---\nBody\n');
  });

  test('removes the front matter block when the raw text is cleared', async () => {
    const doc = '---\ntitle: Old\ntags: [a]\n---\n# Heading\n\nBody\n';
    const { deps } = makeDeps(doc);
    const promise = showFrontmatterDialog(deps);

    expect(rawInput().value).toBe('title: Old\ntags: [a]');
    setRaw('');

    expect(saveButton().disabled).toBe(false);
    saveButton().click();

    await expect(promise).resolves.toBe(true);
    expect(deps.onReplaceDocument).toHaveBeenCalledWith('# Heading\n\nBody\n');
  });

  test('leaves a document without front matter unchanged when Save cannot run', async () => {
    const { deps } = makeDeps('# Doc\n');
    const promise = showFrontmatterDialog(deps);
    let settled = false;
    promise.then(() => {
      settled = true;
    });

    expect(saveButton().disabled).toBe(true);
    dispatchKey(rawInput(), 'Enter', { ctrlKey: true });
    await flush();

    expect(settled).toBe(false);
    expect(deps.onReplaceDocument).not.toHaveBeenCalled();
    expect(isFrontmatterDialogOpen()).toBe(true);

    cancelButton().click();
    await expect(promise).resolves.toBe(false);
  });
});

describe('front matter dialog: validation', () => {
  test('shows live Line X errors and disables Save for malformed YAML', async () => {
    const { deps } = makeDeps('---\ntitle: Good\n---\nbody');
    const promise = showFrontmatterDialog(deps);

    setRaw('title: "unterminated');

    expect(statusEl().textContent).toMatch(/^Line 2:/);
    expect(statusEl().textContent).toContain('Unterminated double-quoted string on line 2');
    expect(saveButton().disabled).toBe(true);

    setRaw('title: Fixed');
    expect(statusEl().textContent).toBe('');
    expect(saveButton().disabled).toBe(false);

    cancelButton().click();
    await expect(promise).resolves.toBe(false);
  });

  test('clicking Save with invalid raw keeps the modal open and resolves nothing', async () => {
    const { deps } = makeDeps('---\ntitle: Good\n---\nbody');
    const promise = showFrontmatterDialog(deps);
    let settled = false;
    promise.then(() => {
      settled = true;
    });

    // Set the value without an input event: the Save click must re-validate.
    rawInput().value = 'title: "broken';
    saveButton().click();
    await flush();

    expect(settled).toBe(false);
    expect(deps.onReplaceDocument).not.toHaveBeenCalled();
    expect(isFrontmatterDialogOpen()).toBe(true);
    expect(statusEl().textContent).toContain('Line 2:');
    expect(saveButton().disabled).toBe(true);

    cancelButton().click();
    await expect(promise).resolves.toBe(false);
  });

  test('Ctrl+Enter on invalid YAML does not save or close', async () => {
    const { deps } = makeDeps('---\ntitle: Good\n---\nbody');
    const promise = showFrontmatterDialog(deps);
    let settled = false;
    promise.then(() => {
      settled = true;
    });

    setRaw('title: "broken');
    dispatchKey(rawInput(), 'Enter', { ctrlKey: true });
    await flush();

    expect(settled).toBe(false);
    expect(deps.onReplaceDocument).not.toHaveBeenCalled();
    expect(isFrontmatterDialogOpen()).toBe(true);

    cancelButton().click();
    await expect(promise).resolves.toBe(false);
  });

  test('reports malformed existing front matter on open and disables Save', async () => {
    const doc = '---\ntitle: "broken\nnot a mapping\n---\nbody';
    const { deps } = makeDeps(doc);
    const promise = showFrontmatterDialog(deps);

    expect(rawInput().value).toBe('title: "broken\nnot a mapping');
    expect(statusEl().textContent).toContain('Line 2:');
    expect(statusEl().textContent).toContain('Line 3:');
    expect(saveButton().disabled).toBe(true);

    cancelButton().click();
    await expect(promise).resolves.toBe(false);
  });

  test('treats a horizontal rule later in the document as body, not front matter', async () => {
    const doc = '# Title\n\n---\n\nNot frontmatter\n\n---\n';
    const { deps } = makeDeps(doc);
    const promise = showFrontmatterDialog(deps);

    expect(rawInput().value).toBe('');
    expect(saveButton().disabled).toBe(true);
    expect(previewEl().textContent).toContain('No front matter.');

    setRaw('title: With Rule');
    saveButton().click();

    await expect(promise).resolves.toBe(true);
    expect(deps.onReplaceDocument).toHaveBeenCalledWith('---\ntitle: With Rule\n---\n\n' + doc);
  });

  test('renders preview values safely via textContent', async () => {
    const { deps } = makeDeps('---\ntitle: Good\n---\nbody');
    const promise = showFrontmatterDialog(deps);

    setRaw('title: <img src=x onerror=alert(1)>');

    const preview = previewEl();
    expect(preview.querySelectorAll('img')).toHaveLength(0);
    expect(preview.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(preview.querySelector('tbody tr th').textContent).toBe('title');

    cancelButton().click();
    await expect(promise).resolves.toBe(false);
  });
});

describe('front matter dialog: save, errors and settlement', () => {
  test('saves with Ctrl+Enter; plain Enter does not trigger a save', async () => {
    const { deps } = makeDeps('---\ntitle: Old\n---\nbody');
    const promise = showFrontmatterDialog(deps);

    setRaw('title: Enter');
    dispatchKey(rawInput(), 'Enter');
    await flush();
    expect(deps.onReplaceDocument).not.toHaveBeenCalled();
    expect(isFrontmatterDialogOpen()).toBe(true);

    dispatchKey(rawInput(), 'Enter', { ctrlKey: true });
    await expect(promise).resolves.toBe(true);
    expect(deps.onReplaceDocument).toHaveBeenCalledWith('---\ntitle: Enter\n---\nbody');
    expect(isFrontmatterDialogOpen()).toBe(false);
  });

  test('saves with Cmd+Enter', async () => {
    const { deps } = makeDeps('---\ntitle: Old\n---\nbody');
    const promise = showFrontmatterDialog(deps);

    setRaw('title: Meta');
    dispatchKey(rawInput(), 'Enter', { metaKey: true });

    await expect(promise).resolves.toBe(true);
    expect(deps.onReplaceDocument).toHaveBeenCalledWith('---\ntitle: Meta\n---\nbody');
  });

  test('awaits an async onReplaceDocument before resolving', async () => {
    let finishReplace;
    const { deps } = makeDeps('---\ntitle: Old\n---\nbody', {
      onReplaceDocument: jest.fn(
        () =>
          new Promise((resolve) => {
            finishReplace = resolve;
          })
      ),
    });
    const promise = showFrontmatterDialog(deps);
    let settled = false;
    promise.then(() => {
      settled = true;
    });

    setRaw('title: Async');
    saveButton().click();
    await flush();

    expect(deps.onReplaceDocument).toHaveBeenCalledWith('---\ntitle: Async\n---\nbody');
    expect(settled).toBe(false);
    expect(isFrontmatterDialogOpen()).toBe(true);

    finishReplace();
    await expect(promise).resolves.toBe(true);
    expect(isFrontmatterDialogOpen()).toBe(false);
  });

  test('shows an error and stays open when onReplaceDocument rejects', async () => {
    const { deps } = makeDeps('---\ntitle: Old\n---\nbody', {
      onReplaceDocument: jest.fn(() => Promise.reject(new Error('Disk is full'))),
    });
    const promise = showFrontmatterDialog(deps);
    let settled = false;
    promise.then(() => {
      settled = true;
    });

    setRaw('title: New');
    saveButton().click();
    await flush();

    expect(settled).toBe(false);
    expect(isFrontmatterDialogOpen()).toBe(true);
    expect(statusEl().textContent).toBe('Disk is full');
    expect(statusEl().classList.contains('frontmatter-status--error')).toBe(true);
    expect(deps.onReplaceDocument).toHaveBeenCalledWith('---\ntitle: New\n---\nbody');

    cancelButton().click();
    await expect(promise).resolves.toBe(false);
  });

  test('shows an error and stays open when onReplaceDocument throws synchronously', async () => {
    const { deps } = makeDeps('---\ntitle: Old\n---\nbody', {
      onReplaceDocument: jest.fn(() => {
        throw new Error('Write failed');
      }),
    });
    const promise = showFrontmatterDialog(deps);
    let settled = false;
    promise.then(() => {
      settled = true;
    });

    setRaw('title: New');
    saveButton().click();
    await flush();

    expect(settled).toBe(false);
    expect(isFrontmatterDialogOpen()).toBe(true);
    expect(statusEl().textContent).toBe('Write failed');

    cancelButton().click();
    await expect(promise).resolves.toBe(false);
  });

  test('Cancel resolves false and closes the modal', async () => {
    const { deps } = makeDeps('---\ntitle: Old\n---\nbody');
    const promise = showFrontmatterDialog(deps);

    cancelButton().click();

    await expect(promise).resolves.toBe(false);
    expect(isFrontmatterDialogOpen()).toBe(false);
    expect(modalEl().classList.contains('open')).toBe(false);
    expect(deps.onReplaceDocument).not.toHaveBeenCalled();
  });

  test('Escape resolves false and closes the modal', async () => {
    const { deps } = makeDeps('---\ntitle: Old\n---\nbody');
    const promise = showFrontmatterDialog(deps);

    dispatchKey(document, 'Escape');

    await expect(promise).resolves.toBe(false);
    expect(isFrontmatterDialogOpen()).toBe(false);
    expect(deps.onReplaceDocument).not.toHaveBeenCalled();
  });

  test('backdrop click resolves false and closes the modal', async () => {
    const { deps } = makeDeps('---\ntitle: Old\n---\nbody');
    const promise = showFrontmatterDialog(deps);

    modalEl().querySelector('.modal-backdrop').click();

    await expect(promise).resolves.toBe(false);
    expect(isFrontmatterDialogOpen()).toBe(false);
  });

  test('close (X) button resolves false', async () => {
    const { deps } = makeDeps('---\ntitle: Old\n---\nbody');
    const promise = showFrontmatterDialog(deps);

    modalEl().querySelector('.modal-close').click();

    await expect(promise).resolves.toBe(false);
    expect(isFrontmatterDialogOpen()).toBe(false);
  });

  test('closeFrontmatterDialog resolves a pending open promise with false', async () => {
    const { deps } = makeDeps('---\ntitle: Old\n---\nbody');
    const promise = showFrontmatterDialog(deps);

    closeFrontmatterDialog();

    await expect(promise).resolves.toBe(false);
    expect(isFrontmatterDialogOpen()).toBe(false);
  });

  test('resolves exactly once when save and close triggers are both fired', async () => {
    const results = [];
    const { deps } = makeDeps('---\ntitle: Old\n---\nbody');
    const promise = showFrontmatterDialog(deps).then((value) => {
      results.push(value);
      return value;
    });

    setRaw('title: Once');
    saveButton().click();
    cancelButton().click();
    dispatchKey(document, 'Escape');

    await promise;
    await flush();
    expect(results).toEqual([true]);
    expect(deps.onReplaceDocument).toHaveBeenCalledTimes(1);
    expect(isFrontmatterDialogOpen()).toBe(false);
  });

  test('reopening reuses the modal and shows the updated markdown', async () => {
    const { deps, holder } = makeDeps('---\ntitle: One\n---\nBody\n');
    const first = showFrontmatterDialog(deps);
    const element = modalEl();

    setRaw('title: Two');
    saveButton().click();
    await expect(first).resolves.toBe(true);
    expect(holder.doc).toBe('---\ntitle: Two\n---\nBody\n');

    const second = showFrontmatterDialog(deps);
    expect(modalEl()).toBe(element);
    expect(isFrontmatterDialogOpen()).toBe(true);
    expect(rawInput().value).toBe('title: Two');

    cancelButton().click();
    await expect(second).resolves.toBe(false);
  });
});

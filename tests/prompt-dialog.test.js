/**
 * @jest-environment jsdom
 *
 * Tests for the shared promise-based CAMS2 prompt dialogs that replace
 * window.prompt() (unsupported in Electron renderers).
 */

require('../src/utils/ModalManager'); // sets window.ModalManager
const {
  showFormDialog,
  showPromptDialog,
  showConfirmDialog,
} = require('../src/renderer/prompt-dialog');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function currentModal() {
  const modals = document.querySelectorAll('.modal');
  return modals[modals.length - 1] || null;
}

function primaryButton(modal) {
  return modal.querySelector('.modal-footer .btn-primary');
}

function secondaryButton(modal) {
  return modal.querySelector('.modal-footer .btn-secondary');
}

function dispatchKey(target, key, init = {}) {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  );
}

afterEach(() => {
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('showFormDialog', () => {
  test('renders the modal shell, header, footer and aria attributes', async () => {
    const promise = showFormDialog({
      title: 'Test Dialog',
      confirmLabel: 'Apply',
      cancelLabel: 'Dismiss',
      fields: [{ name: 'name', label: 'Name', type: 'text', value: 'hello' }],
    });
    const modal = currentModal();

    expect(modal).not.toBeNull();
    expect(modal.classList.contains('modal')).toBe(true);
    expect(modal.classList.contains('hidden')).toBe(false);
    expect(modal.classList.contains('open')).toBe(true);
    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.getAttribute('aria-modal')).toBe('true');

    const heading = modal.querySelector('.modal-header h3');
    expect(heading.textContent).toBe('Test Dialog');
    const labelledBy = modal.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(heading.id).toBe(labelledBy);
    expect(modal.querySelector('.modal-close i[data-lucide="x"]')).not.toBeNull();
    expect(modal.querySelector('.modal-content.small')).not.toBeNull();
    expect(modal.querySelector('.modal-backdrop[data-close]')).not.toBeNull();

    const field = modal.querySelector('.modal-body .export-section');
    const label = field.querySelector('label');
    const input = field.querySelector('input');
    expect(label.textContent).toBe('Name');
    expect(label.getAttribute('for')).toBe(input.id);
    expect(input.value).toBe('hello');

    expect(secondaryButton(modal).textContent).toBe('Dismiss');
    expect(primaryButton(modal).textContent).toBe('Apply');

    secondaryButton(modal).click();
    await expect(promise).resolves.toBeNull();
  });

  test('returns an object with raw string values for multiple fields', async () => {
    const promise = showFormDialog({
      title: 'Multi',
      fields: [
        { name: 'name', label: 'Name', type: 'text', value: '' },
        { name: 'content', label: 'Content', type: 'textarea', value: '', rows: 8 },
        { name: 'count', label: 'Count', type: 'number', value: 3 },
      ],
    });
    const modal = currentModal();
    modal.querySelector('input[name="name"]').value = '  custom  ';
    modal.querySelector('textarea[name="content"]').value = '# X\nbody';
    modal.querySelector('input[name="count"]').value = '42';

    primaryButton(modal).click();

    await expect(promise).resolves.toEqual({
      name: '  custom  ',
      content: '# X\nbody',
      count: '42',
    });
    expect(currentModal()).toBeNull();
  });

  test('Enter in a single-line input submits', async () => {
    const promise = showPromptDialog({ title: 'Prompt', label: 'Name' });
    const modal = currentModal();
    const input = modal.querySelector('input');
    input.value = 'via-enter';
    dispatchKey(input, 'Enter');

    await expect(promise).resolves.toBe('via-enter');
  });

  test('plain Enter in a textarea does not submit, Ctrl+Enter does', async () => {
    let resolved = false;
    let result;
    const promise = showFormDialog({
      title: 'Body',
      fields: [{ name: 'content', label: 'Content', type: 'textarea', value: '' }],
    }).then((value) => {
      resolved = true;
      result = value;
      return value;
    });
    const modal = currentModal();
    const textarea = modal.querySelector('textarea');
    textarea.value = 'line 1';

    dispatchKey(textarea, 'Enter');
    await flush();
    expect(resolved).toBe(false);

    dispatchKey(textarea, 'Enter', { ctrlKey: true });
    await promise;
    expect(result).toEqual({ content: 'line 1' });
  });
});

describe('showPromptDialog', () => {
  test('resolves the raw submitted string (callers trim)', async () => {
    const promise = showPromptDialog({
      title: 'Save Export Preset',
      label: 'Preset name',
      defaultValue: 'My Preset',
    });
    const modal = currentModal();
    const input = modal.querySelector('input');
    expect(input.value).toBe('My Preset');
    input.value = '  padded name  ';

    primaryButton(modal).click();

    await expect(promise).resolves.toBe('  padded name  ');
  });

  test('resolves null when Cancel is clicked', async () => {
    const promise = showPromptDialog({ title: 'Prompt', label: 'Name' });
    const modal = currentModal();
    secondaryButton(modal).click();

    await expect(promise).resolves.toBeNull();
    expect(currentModal()).toBeNull();
  });

  test('resolves null on Escape', async () => {
    const promise = showPromptDialog({ title: 'Prompt', label: 'Name' });
    dispatchKey(document, 'Escape');

    await expect(promise).resolves.toBeNull();
    expect(currentModal()).toBeNull();
  });

  test('resolves null on backdrop click', async () => {
    const promise = showPromptDialog({ title: 'Prompt', label: 'Name' });
    const modal = currentModal();
    modal.querySelector('.modal-backdrop').click();

    await expect(promise).resolves.toBeNull();
    expect(currentModal()).toBeNull();
  });

  test('resolves null on close (X) click', async () => {
    const promise = showPromptDialog({ title: 'Prompt', label: 'Name' });
    const modal = currentModal();
    modal.querySelector('.modal-close').click();

    await expect(promise).resolves.toBeNull();
  });

  test('resolves exactly once even if a second close is triggered', async () => {
    const results = [];
    const promise = showPromptDialog({ title: 'Prompt', label: 'Name' }).then((value) => {
      results.push(value);
      return value;
    });
    const modal = currentModal();
    modal.querySelector('input').value = 'once';

    const confirm = primaryButton(modal);
    const cancel = secondaryButton(modal);
    confirm.click();
    cancel.click();
    dispatchKey(document, 'Escape');

    await promise;
    await flush();
    expect(results).toEqual(['once']);
    expect(currentModal()).toBeNull();
  });
});

describe('showConfirmDialog', () => {
  test('renders message and resolves true on confirm', async () => {
    const promise = showConfirmDialog({
      title: 'Delete preset?',
      message: 'This cannot be undone.',
      confirmLabel: 'Delete',
      cancelLabel: 'Keep',
      danger: true,
    });
    const modal = currentModal();
    expect(modal.querySelector('.modal-header h3').textContent).toBe('Delete preset?');
    expect(modal.querySelector('.confirm-dialog-message').textContent).toBe(
      'This cannot be undone.'
    );
    expect(secondaryButton(modal).textContent).toBe('Keep');
    const primary = primaryButton(modal);
    expect(primary.textContent).toBe('Delete');
    expect(primary.classList.contains('btn-danger')).toBe(true);

    primary.click();
    await expect(promise).resolves.toBe(true);
    expect(currentModal()).toBeNull();
  });

  test('renders password fields as masked inputs', async () => {
    const promise = showFormDialog({
      title: 'Password Required',
      fields: [{ name: 'password', label: 'Enter PDF password', type: 'password' }],
      confirmLabel: 'Unlock PDF',
    });
    const modal = currentModal();
    const input = modal.querySelector('input[type="password"]');
    const firstInput = modal.querySelector('.modal-body input');
    expect(input).toBe(firstInput);
    expect(input).not.toBeNull();
    expect(input.type).toBe('password');
    input.value = 's3cret';
    primaryButton(modal).click();
    await expect(promise).resolves.toEqual({ password: 's3cret' });
  });

  test('resolves false when cancelled', async () => {
    const promise = showConfirmDialog({ title: 'Run?', message: 'Side effects' });
    secondaryButton(currentModal()).click();
    await expect(promise).resolves.toBe(false);
    expect(currentModal()).toBeNull();
  });

  test('resolves false on Escape and backdrop click', async () => {
    const first = showConfirmDialog({ title: 'One' });
    dispatchKey(document, 'Escape');
    await expect(first).resolves.toBe(false);

    const second = showConfirmDialog({ title: 'Two' });
    currentModal().querySelector('.modal-backdrop').click();
    await expect(second).resolves.toBe(false);
  });
});

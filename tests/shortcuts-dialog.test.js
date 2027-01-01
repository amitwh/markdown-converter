/**
 * @jest-environment jsdom
 *
 * Tests for the reusable CAMS2 Keyboard Shortcuts dialog (v5, M2.5).
 */

require('../src/utils/ModalManager'); // sets window.ModalManager for the dialog
window.Lucide = { createIcons: jest.fn() };

const { DEFAULT_SHORTCUTS } = require('../src/utils/shortcut-map');
const {
  showShortcutsDialog,
  closeShortcutsDialog,
  isShortcutsDialogOpen,
} = require('../src/renderer/shortcuts-dialog');

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

function makeDeps(overrides = {}) {
  return {
    getOverrides: jest.fn().mockResolvedValue({}),
    saveOverrides: jest.fn().mockResolvedValue(undefined),
    notify: jest.fn(),
    ...overrides,
  };
}

function dialogEl() {
  return document.getElementById('shortcuts-dialog');
}

function rowEl(id) {
  const modal = dialogEl();
  return modal ? modal.querySelector(`.shortcuts-row[data-command-id="${id}"]`) : null;
}

function inputEl(id) {
  const row = rowEl(id);
  return row ? row.querySelector('input[data-shortcut-input]') : null;
}

function recordBtn(id) {
  const row = rowEl(id);
  return row ? row.querySelector('[data-action="record"]') : null;
}

function resetBtn(id) {
  const row = rowEl(id);
  return row ? row.querySelector('[data-action="reset"]') : null;
}

function statusEl() {
  return document.getElementById('shortcuts-dialog-status');
}

function setInput(id, value, { commit = true } = {}) {
  const input = inputEl(id);
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  if (commit) input.dispatchEvent(new Event('change', { bubbles: true }));
  return input;
}

function pressKey(target, init) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

async function open(deps = makeDeps()) {
  const promise = showShortcutsDialog(deps);
  await flush();
  await flush();
  return { modal: dialogEl(), promise, deps };
}

afterEach(() => {
  closeShortcutsDialog();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('Keyboard Shortcuts dialog', () => {
  test('opens and renders every default command', async () => {
    const deps = makeDeps();
    const { modal, promise } = await open(deps);
    // the open promise settles only when the dialog closes
    let settled = false;
    promise.then(() => {
      settled = true;
    });

    expect(isShortcutsDialogOpen()).toBe(true);
    expect(modal).not.toBeNull();
    expect(modal.classList.contains('modal')).toBe(true);
    expect(modal.classList.contains('open')).toBe(true);
    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.getAttribute('aria-modal')).toBe('true');
    expect(modal.getAttribute('aria-labelledby')).toBe('shortcuts-dialog-title');
    expect(modal.querySelector('#shortcuts-dialog-title').textContent).toBe('Keyboard Shortcuts');
    expect(modal.querySelector('.modal-close [data-lucide="x"]')).not.toBeNull();
    expect(modal.querySelector('.modal-backdrop').hasAttribute('data-close')).toBe(true);

    const rows = modal.querySelectorAll('.shortcuts-row');
    expect(rows).toHaveLength(Object.keys(DEFAULT_SHORTCUTS).length);
    expect(inputEl('command-palette').value).toBe('Ctrl+Shift+P');
    expect(inputEl('quick-switcher').value).toBe('Ctrl+P');
    expect(inputEl('writing-goal').value).toBe('');
    expect(rowEl('command-palette').dataset.customised).toBe('false');
    expect(modal.querySelectorAll('.shortcuts-row--conflict')).toHaveLength(0);
    expect(deps.getOverrides).toHaveBeenCalledTimes(1);
    await flush();
    expect(settled).toBe(false);
  });

  test('loads overrides, marks customised rows and shows loaded conflicts', async () => {
    const deps = makeDeps({
      getOverrides: jest.fn().mockResolvedValue({
        'quick-switcher': 'Ctrl+Alt+J',
        find: '',
        'new-tab': 'Ctrl+K',
      }),
    });
    const { modal } = await open(deps);

    expect(inputEl('quick-switcher').value).toBe('Ctrl+Alt+J');
    expect(rowEl('quick-switcher').dataset.customised).toBe('true');
    expect(rowEl('quick-switcher').querySelector('.shortcuts-row-custom').classList.contains('hidden')).toBe(false);
    expect(inputEl('find').value).toBe('');
    expect(rowEl('find').dataset.customised).toBe('true');
    expect(inputEl('command-palette').value).toBe('Ctrl+Shift+P');
    expect(rowEl('command-palette').dataset.customised).toBe('false');

    expect(rowEl('new-tab').classList.contains('shortcuts-row--conflict')).toBe(true);
    expect(rowEl('inline-ai').classList.contains('shortcuts-row--conflict')).toBe(true);
    expect(rowEl('new-tab').querySelector('.shortcuts-row-conflict').textContent).toContain('Ctrl+K');
    expect(statusEl().textContent).toMatch(/conflict/i);
    expect(modal.querySelectorAll('.shortcuts-row--conflict')).toHaveLength(2);
  });

  test('filters commands with the search input', async () => {
    await open();
    const modal = dialogEl();
    const search = modal.querySelector('#shortcuts-dialog-search');

    search.value = 'palette';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(modal.querySelectorAll('.shortcuts-row')).toHaveLength(1);
    expect(modal.querySelector('.shortcuts-row-label').textContent).toBe('Command Palette');

    search.value = 'zzzz-no-match';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(modal.querySelectorAll('.shortcuts-row')).toHaveLength(0);
    expect(modal.querySelector('.shortcuts-dialog-empty').textContent).toMatch(/No shortcuts match/);

    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(modal.querySelectorAll('.shortcuts-row')).toHaveLength(Object.keys(DEFAULT_SHORTCUTS).length);
  });

  test('edits a shortcut via input and saves only the changed override', async () => {
    const onSaved = jest.fn();
    const deps = makeDeps({ onSaved });
    const { promise } = await open(deps);

    setInput('new-tab', 'ctrl+alt+n');
    expect(inputEl('new-tab').value).toBe('Ctrl+Alt+N');
    expect(rowEl('new-tab').dataset.customised).toBe('true');

    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();

    expect(deps.saveOverrides).toHaveBeenCalledWith({ 'new-tab': 'Ctrl+Alt+N' });
    expect(deps.notify).toHaveBeenCalledWith('Shortcuts saved.', 'success');
    expect(onSaved).toHaveBeenCalledWith({ 'new-tab': 'Ctrl+Alt+N' });
    expect(isShortcutsDialogOpen()).toBe(false);
    await expect(promise).resolves.toBe(true);
  });

  test('commits a typed shortcut with Enter without closing', async () => {
    await open();
    const input = inputEl('new-tab');
    input.value = 'mod+alt+n';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    pressKey(input, { key: 'Enter' });

    expect(input.value).toBe('Ctrl+Alt+N');
    expect(rowEl('new-tab').dataset.customised).toBe('true');
    expect(isShortcutsDialogOpen()).toBe(true);
  });

  test('records chords for letters, F-keys, arrows and punctuation', async () => {
    const deps = makeDeps();
    await open(deps);

    recordBtn('new-tab').click();
    expect(recordBtn('new-tab').textContent).toMatch(/Press keys/);
    expect(rowEl('new-tab').classList.contains('shortcuts-row--recording')).toBe(true);
    pressKey(inputEl('new-tab'), { key: 'n', code: 'KeyN', ctrlKey: true, shiftKey: true });
    expect(inputEl('new-tab').value).toBe('Ctrl+Shift+N');
    expect(recordBtn('new-tab').textContent).toBe('Record');
    expect(rowEl('new-tab').classList.contains('shortcuts-row--recording')).toBe(false);

    recordBtn('find').click();
    pressKey(inputEl('find'), { key: ',', code: 'Comma', ctrlKey: true });
    expect(inputEl('find').value).toBe('Ctrl+,');

    recordBtn('zen-mode').click();
    pressKey(inputEl('zen-mode'), { key: 'F9', code: 'F9' });
    expect(inputEl('zen-mode').value).toBe('F9');

    recordBtn('daily-note').click();
    pressKey(inputEl('daily-note'), { key: 'ArrowUp', code: 'ArrowUp', altKey: true });
    expect(inputEl('daily-note').value).toBe('Alt+ArrowUp');

    recordBtn('quick-note').click();
    pressKey(inputEl('quick-note'), { key: '/', code: 'Slash', ctrlKey: true, shiftKey: true });
    expect(inputEl('quick-note').value).toBe('Ctrl+Shift+/');

    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();
    expect(deps.saveOverrides).toHaveBeenCalledWith({
      'new-tab': 'Ctrl+Shift+N',
      find: 'Ctrl+,',
      'zen-mode': 'F9',
      'daily-note': 'Alt+ArrowUp',
      'quick-note': 'Ctrl+Shift+/',
    });
  });

  test('ignores modifier-only keydowns while recording', async () => {
    await open();
    recordBtn('new-tab').click();
    const input = inputEl('new-tab');
    pressKey(input, { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
    expect(rowEl('new-tab').classList.contains('shortcuts-row--recording')).toBe(true);
    expect(input.value).toBe('Ctrl+T');

    pressKey(input, { key: 'n', code: 'KeyN', ctrlKey: true });
    expect(input.value).toBe('Ctrl+N');
    expect(recordBtn('new-tab').textContent).toBe('Record');
  });

  test('rejects invalid chords and keeps the dialog open on save', async () => {
    const deps = makeDeps();
    await open(deps);

    setInput('new-tab', 'Ctrl+Banana');
    expect(statusEl().textContent).toMatch(/Unrecognised/);
    expect(statusEl().classList.contains('shortcuts-dialog-status--error')).toBe(true);
    expect(inputEl('new-tab').classList.contains('shortcuts-input--invalid')).toBe(true);
    expect(inputEl('new-tab').value).toBe('Ctrl+Banana');
    expect(rowEl('new-tab').dataset.customised).toBe('false');

    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();
    expect(deps.saveOverrides).not.toHaveBeenCalled();
    expect(isShortcutsDialogOpen()).toBe(true);
    expect(statusEl().textContent).toMatch(/Unrecognised/);
  });

  test('rejects conflicting shortcuts from input and recording', async () => {
    const deps = makeDeps();
    await open(deps);

    setInput('new-tab', 'Ctrl+P');
    expect(statusEl().textContent).toMatch(/already used by Quick Switcher/i);
    expect(inputEl('new-tab').classList.contains('shortcuts-input--invalid')).toBe(true);
    expect(inputEl('new-tab').value).toBe('Ctrl+P');
    expect(rowEl('new-tab').dataset.customised).toBe('false');

    recordBtn('find').click();
    pressKey(inputEl('find'), { key: 'k', code: 'KeyK', ctrlKey: true });
    expect(statusEl().textContent).toMatch(/already used by Inline AI Assist/i);
    expect(inputEl('find').value).toBe('Ctrl+K');
    expect(rowEl('find').dataset.customised).toBe('false');
    expect(recordBtn('find').textContent).toBe('Record');

    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();
    expect(deps.saveOverrides).not.toHaveBeenCalled();
    expect(isShortcutsDialogOpen()).toBe(true);
    expect(statusEl().textContent).toMatch(/already used/i);
  });

  test('rejects loaded conflicts on save until resolved', async () => {
    const deps = makeDeps({
      getOverrides: jest.fn().mockResolvedValue({ 'new-tab': 'Ctrl+P' }),
    });
    await open(deps);

    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();
    expect(deps.saveOverrides).not.toHaveBeenCalled();
    expect(isShortcutsDialogOpen()).toBe(true);
    expect(statusEl().textContent).toMatch(/Shortcut conflict: Ctrl\+P/);

    resetBtn('new-tab').click();
    expect(rowEl('new-tab').dataset.customised).toBe('false');
    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();
    expect(deps.saveOverrides).toHaveBeenCalledWith({});
    expect(isShortcutsDialogOpen()).toBe(false);
  });

  test('clears a shortcut with Backspace or Delete and preserves the explicit empty override', async () => {
    const deps = makeDeps();
    await open(deps);

    pressKey(inputEl('find'), { key: 'Backspace' });
    expect(inputEl('find').value).toBe('');
    expect(rowEl('find').dataset.customised).toBe('true');

    pressKey(inputEl('new-tab'), { key: 'Delete' });
    expect(inputEl('new-tab').value).toBe('');
    expect(rowEl('new-tab').dataset.customised).toBe('true');

    // clearing a command that is unbound by default is not a customisation
    pressKey(inputEl('writing-goal'), { key: 'Backspace' });
    expect(inputEl('writing-goal').value).toBe('');
    expect(rowEl('writing-goal').dataset.customised).toBe('false');

    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();
    expect(deps.saveOverrides).toHaveBeenCalledWith({ find: '', 'new-tab': '' });
  });

  test('clearing one command leaves other bindings untouched', async () => {
    await open();
    pressKey(inputEl('find'), { key: 'Backspace' });
    expect(inputEl('find').value).toBe('');
    expect(inputEl('new-tab').value).toBe('Ctrl+T');
    expect(statusEl().textContent).toBe('');
  });

  test('per-row reset restores the default and removes its override', async () => {
    const deps = makeDeps({
      getOverrides: jest.fn().mockResolvedValue({ 'new-tab': 'Ctrl+Alt+N', find: '' }),
    });
    await open(deps);

    resetBtn('new-tab').click();
    expect(inputEl('new-tab').value).toBe('Ctrl+T');
    expect(rowEl('new-tab').dataset.customised).toBe('false');
    expect(rowEl('new-tab').querySelector('.shortcuts-row-custom').classList.contains('hidden')).toBe(true);
    expect(rowEl('find').dataset.customised).toBe('true');

    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();
    expect(deps.saveOverrides).toHaveBeenCalledWith({ find: '' });
  });

  test('reset all restores every default and saves an empty override map', async () => {
    const deps = makeDeps({
      getOverrides: jest.fn().mockResolvedValue({ 'new-tab': 'Ctrl+Alt+N', find: '' }),
    });
    await open(deps);

    dialogEl().querySelector('#shortcuts-dialog-reset-all').click();
    expect(inputEl('new-tab').value).toBe('Ctrl+T');
    expect(inputEl('find').value).toBe('Ctrl+F');
    expect(rowEl('new-tab').dataset.customised).toBe('false');
    expect(rowEl('find').dataset.customised).toBe('false');
    expect(statusEl().textContent).toMatch(/Defaults restored/);

    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();
    expect(deps.saveOverrides).toHaveBeenCalledWith({});
    expect(isShortcutsDialogOpen()).toBe(false);
  });

  test('save writes the correct override diff including cleared and default-equal entries', async () => {
    const deps = makeDeps({
      getOverrides: jest.fn().mockResolvedValue({
        find: 'Ctrl+Shift+F',
        'new-tab': 'Ctrl+Alt+N',
      }),
    });
    await open(deps);

    setInput('find', 'Ctrl+F'); // back to default -> override removed
    setInput('quick-switcher', 'ctrl+alt+j'); // new canonical override
    pressKey(inputEl('new-tab'), { key: 'Backspace' }); // explicit empty override

    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();

    expect(deps.saveOverrides).toHaveBeenCalledWith({
      'quick-switcher': 'Ctrl+Alt+J',
      'new-tab': '',
    });
    expect(isShortcutsDialogOpen()).toBe(false);
  });

  test('validates and saves rows that are hidden by the search filter', async () => {
    const deps = makeDeps();
    await open(deps);

    setInput('quick-switcher', 'Ctrl+Alt+J');
    const search = dialogEl().querySelector('#shortcuts-dialog-search');
    search.value = 'palette';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(dialogEl().querySelectorAll('.shortcuts-row')).toHaveLength(1);

    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();
    expect(deps.saveOverrides).toHaveBeenCalledWith({ 'quick-switcher': 'Ctrl+Alt+J' });
  });

  test('reopens cleanly after the dialog DOM is detached', async () => {
    const firstDeps = makeDeps({
      getOverrides: jest.fn().mockResolvedValue({ 'new-tab': 'Ctrl+Alt+N' }),
    });
    const firstPromise = showShortcutsDialog(firstDeps);
    await flush();
    await flush();
    const firstModal = dialogEl();
    expect(firstModal).not.toBeNull();
    firstModal.remove();
    expect(document.getElementById('shortcuts-dialog')).toBeNull();

    const secondDeps = makeDeps({
      getOverrides: jest.fn().mockResolvedValue({ find: '' }),
    });
    const secondPromise = showShortcutsDialog(secondDeps);
    await flush();
    await flush();

    const secondModal = dialogEl();
    expect(secondModal).not.toBe(firstModal);
    expect(secondModal.isConnected).toBe(true);
    expect(isShortcutsDialogOpen()).toBe(true);
    expect(secondDeps.getOverrides).toHaveBeenCalledTimes(1);
    expect(inputEl('find').value).toBe('');
    expect(rowEl('find').dataset.customised).toBe('true');
    expect(inputEl('new-tab').value).toBe('Ctrl+T');
    await expect(firstPromise).resolves.toBe(false);

    closeShortcutsDialog();
    await expect(secondPromise).resolves.toBe(false);
  });

  test('cancel, close button and backdrop close without saving', async () => {
    const deps = makeDeps();
    const { promise } = await open(deps);
    setInput('new-tab', 'Ctrl+Alt+N');

    dialogEl().querySelector('#shortcuts-dialog-cancel').click();
    expect(isShortcutsDialogOpen()).toBe(false);
    expect(deps.saveOverrides).not.toHaveBeenCalled();
    await expect(promise).resolves.toBe(false);

    const second = await open(deps);
    dialogEl().querySelector('.modal-close').click();
    expect(isShortcutsDialogOpen()).toBe(false);
    await expect(second.promise).resolves.toBe(false);

    const third = await open(deps);
    dialogEl().querySelector('.modal-backdrop').click();
    expect(isShortcutsDialogOpen()).toBe(false);
    await expect(third.promise).resolves.toBe(false);

    const fourth = await open(deps);
    closeShortcutsDialog();
    expect(isShortcutsDialogOpen()).toBe(false);
    await expect(fourth.promise).resolves.toBe(false);
  });

  test('Escape cancels recording without closing; a second Escape closes', async () => {
    const deps = makeDeps();
    const { promise } = await open(deps);

    recordBtn('new-tab').click();
    expect(rowEl('new-tab').classList.contains('shortcuts-row--recording')).toBe(true);
    pressKey(inputEl('new-tab'), { key: 'Escape' });

    expect(isShortcutsDialogOpen()).toBe(true);
    expect(rowEl('new-tab').classList.contains('shortcuts-row--recording')).toBe(false);
    expect(recordBtn('new-tab').textContent).toBe('Record');
    expect(inputEl('new-tab').value).toBe('Ctrl+T');
    expect(statusEl().textContent).toBe('');

    pressKey(inputEl('new-tab'), { key: 'Escape' });
    expect(isShortcutsDialogOpen()).toBe(false);
    await expect(promise).resolves.toBe(false);
  });

  test('save failure shows a sanitized error and keeps the dialog open', async () => {
    const deps = makeDeps({
      saveOverrides: jest.fn().mockRejectedValue(new Error('disk full <b>boom</b>')),
    });
    const { promise } = await open(deps);
    setInput('new-tab', 'Ctrl+Alt+N');
    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();

    const status = statusEl();
    expect(status.textContent).toContain('disk full');
    expect(status.querySelector('b')).toBeNull();
    expect(status.classList.contains('shortcuts-dialog-status--error')).toBe(true);
    expect(isShortcutsDialogOpen()).toBe(true);
    expect(dialogEl().querySelector('#shortcuts-dialog-save').disabled).toBe(false);
    expect(inputEl('new-tab').disabled).toBe(false);
    expect(deps.notify).not.toHaveBeenCalled();

    let settled = false;
    promise.then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);
  });

  test('load failure is shown safely and disables saving', async () => {
    const deps = makeDeps({
      getOverrides: jest.fn().mockRejectedValue(new Error('backend offline')),
    });
    await open(deps);
    expect(statusEl().textContent).toContain('backend offline');
    expect(statusEl().classList.contains('shortcuts-dialog-status--error')).toBe(true);
    expect(dialogEl().querySelector('#shortcuts-dialog-save').disabled).toBe(true);
    expect(dialogEl().querySelector('#shortcuts-dialog-reset-all').disabled).toBe(true);
    expect(dialogEl().querySelector('.shortcuts-dialog-empty').textContent).toMatch(/unavailable/i);
    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    expect(deps.saveOverrides).not.toHaveBeenCalled();
  });

  test('accepts synchronous getOverrides and saveOverrides adapters', async () => {
    const deps = makeDeps({
      getOverrides: jest.fn(() => ({ 'new-tab': 'Ctrl+Alt+N' })),
      saveOverrides: jest.fn(),
    });
    const promise = showShortcutsDialog(deps);
    expect(inputEl('new-tab').value).toBe('Ctrl+Alt+N');
    expect(rowEl('new-tab').dataset.customised).toBe('true');

    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    await flush();
    expect(deps.saveOverrides).toHaveBeenCalledWith({ 'new-tab': 'Ctrl+Alt+N' });
    await expect(promise).resolves.toBe(true);
  });

  test('cancelling while a save is pending resolves false and ignores the late result', async () => {
    let resolveSave;
    const deps = makeDeps({
      saveOverrides: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveSave = resolve;
          })
      ),
    });
    const { promise } = await open(deps);
    setInput('new-tab', 'Ctrl+Alt+N');
    dialogEl().querySelector('#shortcuts-dialog-save').click();
    await flush();
    expect(deps.saveOverrides).toHaveBeenCalledWith({ 'new-tab': 'Ctrl+Alt+N' });

    dialogEl().querySelector('#shortcuts-dialog-cancel').click();
    await expect(promise).resolves.toBe(false);
    resolveSave();
    await flush();
    await flush();
    expect(deps.notify).not.toHaveBeenCalled();
    expect(isShortcutsDialogOpen()).toBe(false);
  });

  test('ignores a stale load result after the dialog is closed and reopened', async () => {
    let resolveFirst;
    const firstGet = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
    );
    const firstPromise = showShortcutsDialog(makeDeps({ getOverrides: firstGet }));
    await flush();
    expect(isShortcutsDialogOpen()).toBe(true);

    const secondDeps = makeDeps({
      getOverrides: jest.fn().mockResolvedValue({ 'new-tab': 'Ctrl+Alt+N' }),
    });
    const second = await open(secondDeps);

    resolveFirst({ find: '' });
    await flush();
    await flush();

    expect(inputEl('new-tab').value).toBe('Ctrl+Alt+N');
    expect(rowEl('new-tab').dataset.customised).toBe('true');
    expect(inputEl('find').value).toBe('Ctrl+F');
    expect(rowEl('find').dataset.customised).toBe('false');
    expect(isShortcutsDialogOpen()).toBe(true);

    closeShortcutsDialog();
    await expect(firstPromise).resolves.toBe(false);
    await expect(second.promise).resolves.toBe(false);
  });
});

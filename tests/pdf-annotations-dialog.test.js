/**
 * @jest-environment jsdom
 *
 * Tests for the PDF Annotations, Signature & Redaction dialog. Exercises the
 * real dialog DOM in jsdom with the IPC bridge passed as a fake, following
 * the ModalManager-backed pattern used by lint-dialog.test.js and
 * preferences-dialog.test.js.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager for the dialog
window.Lucide = { createIcons: jest.fn() };

const fs = require('fs');
const path = require('path');
const {
  showPdfAnnotationsDialog,
  closePdfAnnotationsDialog,
  isPdfAnnotationsDialogOpen,
} = require('../src/renderer/pdf-annotations-dialog');

const TRUE_REDACTION_WARNING =
  'True redaction was not available; the area was covered with an opaque box instead.';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function dialogEl() {
  return document.getElementById('pdf-annotations-dialog');
}

function q(role) {
  return dialogEl().querySelector(`[data-role="${role}"]`);
}

function isOpen() {
  return Boolean(dialogEl() && dialogEl().classList.contains('open'));
}

function baseDeps(overrides = {}) {
  return {
    invoke: jest.fn().mockResolvedValue({ success: true, message: 'Done.' }),
    notify: jest.fn(),
    ...overrides,
  };
}

function setAction(action) {
  const select = q('action');
  select.value = action;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

async function submit(deps) {
  q('apply').click();
  await flush();
  return deps;
}

describe('PDF Annotations dialog', () => {
  afterEach(() => {
    closePdfAnnotationsDialog();
    document.body.innerHTML = '';
    document.body.style.overflow = '';
  });

  test('opens with modal attributes, title, close icon and initial PDF path', async () => {
    const deps = baseDeps({ getInitialPdfPath: () => '/tmp/report.pdf' });
    const promise = showPdfAnnotationsDialog(deps);

    expect(isPdfAnnotationsDialogOpen()).toBe(true);
    expect(isOpen()).toBe(true);
    expect(dialogEl().getAttribute('role')).toBe('dialog');
    expect(dialogEl().getAttribute('aria-modal')).toBe('true');
    expect(dialogEl().getAttribute('aria-labelledby')).toBe('pdf-annotations-title');
    expect(document.getElementById('pdf-annotations-title').textContent).toBe(
      'PDF Annotations, Signature & Redaction'
    );
    expect(dialogEl().querySelector('.modal-close i[data-lucide="x"]')).not.toBeNull();
    expect(dialogEl().querySelector('.modal-backdrop[data-close]')).not.toBeNull();
    expect(q('status').getAttribute('role')).toBe('status');
    expect(q('input-path').value).toBe('/tmp/report.pdf');
    expect(document.activeElement).toBe(q('input-path'));

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('prefills an async initial PDF path and ignores non-PDF paths', async () => {
    let promise = showPdfAnnotationsDialog(
      baseDeps({ getInitialPdfPath: () => Promise.resolve('/tmp/notes.md') })
    );
    await flush();
    expect(q('input-path').value).toBe('');
    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(false);

    promise = showPdfAnnotationsDialog(
      baseDeps({ getInitialPdfPath: () => Promise.resolve('/tmp/other.PDF') })
    );
    await flush();
    expect(q('input-path').value).toBe('/tmp/other.PDF');
    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('browses input, output and image paths and leaves values on cancel', async () => {
    const invoke = jest
      .fn()
      .mockResolvedValueOnce({ canceled: false, path: '/docs/in.pdf' })
      .mockResolvedValueOnce({ canceled: false, path: '/docs/out.pdf' })
      .mockResolvedValueOnce({ canceled: true })
      .mockResolvedValueOnce({ canceled: false, path: '/docs/sig.png' });
    const promise = showPdfAnnotationsDialog(baseDeps({ invoke }));

    q('browse-input').click();
    await flush();
    expect(q('input-path').value).toBe('/docs/in.pdf');
    expect(invoke).toHaveBeenCalledWith('pdf:annotations-pick-file', { kind: 'pdf' });

    q('browse-output').click();
    await flush();
    expect(q('output-path').value).toBe('/docs/out.pdf');
    expect(invoke).toHaveBeenCalledWith('pdf:annotations-pick-file', { kind: 'output' });

    q('browse-input').click();
    await flush();
    expect(q('input-path').value).toBe('/docs/in.pdf');

    q('browse-image').click();
    await flush();
    expect(q('image-path').value).toBe('/docs/sig.png');
    expect(invoke).toHaveBeenLastCalledWith('pdf:annotations-pick-file', { kind: 'image' });

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('switches actions, section visibility, apply labels and resets status/results', async () => {
    const invoke = jest.fn().mockResolvedValue({
      success: true,
      annotations: [{ page: 1, type: 'note', contents: 'Hi', author: 'Ada', rect: [1, 2, 3, 4] }],
      message: 'Found 1 annotation(s)',
    });
    const deps = baseDeps({ invoke });
    const promise = showPdfAnnotationsDialog(deps);

    expect(q('output-section').classList.contains('hidden')).toBe(true);
    expect(q('geometry').classList.contains('hidden')).toBe(true);
    expect(q('note-fields').classList.contains('hidden')).toBe(true);
    expect(q('sign-section').classList.contains('hidden')).toBe(true);
    expect(q('delete-section').classList.contains('hidden')).toBe(true);
    expect(q('redact-section').classList.contains('hidden')).toBe(true);
    expect(q('apply').textContent).toBe('List annotations');

    q('input-path').value = '/docs/in.pdf';
    await submit(deps);
    expect(dialogEl().querySelectorAll('.pdf-annotations-item')).toHaveLength(1);

    setAction('add-note');
    expect(q('status').textContent).toBe('');
    expect(q('results').textContent).toBe('');
    expect(q('output-section').classList.contains('hidden')).toBe(false);
    expect(q('geometry').classList.contains('hidden')).toBe(false);
    expect(q('note-fields').classList.contains('hidden')).toBe(false);
    expect(q('sign-section').classList.contains('hidden')).toBe(true);
    expect(q('delete-section').classList.contains('hidden')).toBe(true);
    expect(q('redact-section').classList.contains('hidden')).toBe(true);
    expect(q('apply').textContent).toBe('Add note');

    setAction('sign');
    expect(q('sign-section').classList.contains('hidden')).toBe(false);
    expect(q('geometry').classList.contains('hidden')).toBe(false);
    expect(q('note-fields').classList.contains('hidden')).toBe(true);
    expect(q('apply').textContent).toBe('Add signature');

    setAction('delete');
    expect(q('delete-section').classList.contains('hidden')).toBe(false);
    expect(q('geometry').classList.contains('hidden')).toBe(true);
    expect(q('apply').textContent).toBe('Delete annotation');

    setAction('redact');
    expect(q('redact-section').classList.contains('hidden')).toBe(false);
    expect(q('geometry').classList.contains('hidden')).toBe(false);
    expect(q('apply').textContent).toBe('Redact area');

    setAction('add-highlight');
    expect(q('note-fields').classList.contains('hidden')).toBe(false);
    expect(q('geometry').classList.contains('hidden')).toBe(false);
    expect(q('apply').textContent).toBe('Add highlight');
    expect(q('color').value).toBe('#ffd54a');

    setAction('add-underline');
    expect(q('apply').textContent).toBe('Add underline');
    expect(q('color').value).toBe('#ffd54a');

    setAction('list');
    expect(q('output-section').classList.contains('hidden')).toBe(true);
    expect(q('apply').textContent).toBe('List annotations');
    expect(q('color').value).toBe('#e5461f');

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('lists annotations and renders rows with page, type, author, contents and rect', async () => {
    const invoke = jest.fn().mockResolvedValue({
      success: true,
      message: 'Found 2 annotation(s)',
      annotations: [
        { page: 1, type: 'note', contents: 'Check this', author: 'Ada', rect: [72, 72, 200, 60] },
        { page: 2, type: 'highlight', contents: '', author: '', rect: [10, 20, 30, 40] },
      ],
    });
    const deps = baseDeps({ invoke });
    const promise = showPdfAnnotationsDialog(deps);
    q('input-path').value = '  /docs/in.pdf  ';
    await submit(deps);

    expect(invoke).toHaveBeenCalledWith('pdf:annotations', {
      action: 'list',
      inputPath: '/docs/in.pdf',
    });
    const rows = dialogEl().querySelectorAll('.pdf-annotations-item');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Page 1');
    expect(rows[0].textContent).toContain('note');
    expect(rows[0].textContent).toContain('Author: Ada');
    expect(rows[0].textContent).toContain('Check this');
    expect(rows[0].textContent).toContain('x=72, y=72, width=200, height=60');
    expect(rows[1].textContent).toContain('Page 2');
    expect(rows[1].textContent).toContain('highlight');
    expect(q('status').textContent).toBe('Found 2 annotation(s)');
    expect(q('status').classList.contains('pdf-annotations-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Found 2 annotation(s)', 'success');

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('shows the empty state when listing finds no annotations', async () => {
    const deps = baseDeps({
      invoke: jest.fn().mockResolvedValue({ success: true, annotations: [], message: 'Found 0' }),
    });
    const promise = showPdfAnnotationsDialog(deps);
    q('input-path').value = '/docs/in.pdf';
    await submit(deps);

    expect(dialogEl().querySelector('.pdf-annotations-empty').textContent).toBe(
      'No annotations found.'
    );
    expect(dialogEl().querySelectorAll('.pdf-annotations-item')).toHaveLength(0);

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('validates add-note contents, output path and geometry', async () => {
    const deps = baseDeps();
    const promise = showPdfAnnotationsDialog(deps);
    setAction('add-note');
    q('input-path').value = '/docs/in.pdf';

    q('contents').value = 'Text';
    q('apply').click();
    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('status').textContent).toMatch(/output PDF path/i);
    expect(q('status').classList.contains('pdf-annotations-status--error')).toBe(true);

    q('overwrite').checked = true;
    q('contents').value = '   ';
    q('apply').click();
    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('status').textContent).toMatch(/contents/i);

    q('contents').value = 'Text';
    q('page').value = '0';
    q('apply').click();
    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('status').textContent).toMatch(/Page/);

    q('page').value = '1.5';
    q('apply').click();
    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('status').textContent).toMatch(/whole number/);

    q('page').value = '1';
    q('width').value = '0';
    q('apply').click();
    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('status').textContent).toMatch(/Width/);

    q('width').value = '200';
    q('x').value = '-5';
    q('apply').click();
    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('status').textContent).toMatch(/x must be/);

    q('x').value = '72';
    q('height').value = 'abc';
    q('apply').click();
    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('status').textContent).toMatch(/Height/);

    q('height').value = '60';
    q('color').value = '   ';
    q('apply').click();
    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('status').textContent).toMatch(/Color/);

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('rejects output equal to input until overwrite is ticked', async () => {
    const deps = baseDeps();
    const promise = showPdfAnnotationsDialog(deps);
    setAction('add-note');
    q('input-path').value = '/docs/in.pdf';
    q('output-path').value = '/docs/in.pdf';
    q('contents').value = 'Text';
    q('apply').click();

    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('status').textContent).toMatch(/Overwrite original/);
    expect(q('status').classList.contains('pdf-annotations-status--error')).toBe(true);

    q('overwrite').checked = true;
    q('overwrite').dispatchEvent(new Event('change', { bubbles: true }));
    expect(q('output-path').disabled).toBe(true);
    expect(q('browse-output').disabled).toBe(true);

    await submit(deps);
    expect(deps.invoke).toHaveBeenCalledWith('pdf:annotations', {
      action: 'add-note',
      inputPath: '/docs/in.pdf',
      outputPath: '/docs/in.pdf',
      overwrite: true,
      page: 1,
      x: 72,
      y: 72,
      width: 200,
      height: 60,
      contents: 'Text',
      color: '#e5461f',
    });

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('builds the add-note payload with parsed numbers, trimmed strings and optional fields', async () => {
    const deps = baseDeps();
    const promise = showPdfAnnotationsDialog(deps);
    setAction('add-note');
    q('input-path').value = '  /docs/in.pdf  ';
    q('output-path').value = '  /docs/out.pdf  ';
    q('page').value = '2';
    q('x').value = '10.5';
    q('y').value = '20';
    q('width').value = '150';
    q('height').value = '40';
    q('contents').value = '  Review this clause  ';
    q('author').value = '  Ada  ';
    q('color').value = '  #123456  ';
    await submit(deps);

    expect(deps.invoke).toHaveBeenCalledWith('pdf:annotations', {
      action: 'add-note',
      inputPath: '/docs/in.pdf',
      outputPath: '/docs/out.pdf',
      page: 2,
      x: 10.5,
      y: 20,
      width: 150,
      height: 40,
      contents: 'Review this clause',
      author: 'Ada',
      color: '#123456',
    });
    expect(deps.invoke.mock.calls[0][1]).not.toHaveProperty('overwrite');

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('builds highlight and underline payloads and keeps a user-edited color', async () => {
    const deps = baseDeps();
    const promise = showPdfAnnotationsDialog(deps);
    q('input-path').value = '/docs/in.pdf';

    setAction('add-highlight');
    q('output-path').value = '/docs/highlight.pdf';
    q('contents').value = '  mark  ';
    q('author').value = '  Ada  ';
    await submit(deps);
    expect(deps.invoke).toHaveBeenLastCalledWith('pdf:annotations', {
      action: 'add-highlight',
      inputPath: '/docs/in.pdf',
      outputPath: '/docs/highlight.pdf',
      page: 1,
      x: 72,
      y: 72,
      width: 200,
      height: 60,
      color: '#ffd54a',
      contents: 'mark',
      author: 'Ada',
    });

    setAction('add-underline');
    q('output-path').value = '/docs/underline.pdf';
    q('contents').value = '';
    q('author').value = '';
    q('color').value = '#00aa00';
    q('color').dispatchEvent(new Event('input', { bubbles: true }));
    await submit(deps);
    const underlinePayload = deps.invoke.mock.calls[deps.invoke.mock.calls.length - 1][1];
    expect(underlinePayload).toEqual({
      action: 'add-underline',
      inputPath: '/docs/in.pdf',
      outputPath: '/docs/underline.pdf',
      page: 1,
      x: 72,
      y: 72,
      width: 200,
      height: 60,
      color: '#00aa00',
    });
    expect(underlinePayload).not.toHaveProperty('contents');
    expect(underlinePayload).not.toHaveProperty('author');

    setAction('add-highlight');
    expect(q('color').value).toBe('#00aa00');

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('builds the sign payload and requires an image path', async () => {
    const deps = baseDeps();
    const promise = showPdfAnnotationsDialog(deps);
    setAction('sign');
    q('input-path').value = '/docs/in.pdf';
    q('output-path').value = '/docs/signed.pdf';
    q('apply').click();
    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('status').textContent).toMatch(/signature image/i);

    q('image-path').value = '  /docs/sig.png  ';
    q('signer').value = '  Ada Lovelace  ';
    q('page').value = '3';
    q('x').value = '100';
    q('y').value = '200';
    q('width').value = '180';
    q('height').value = '70';
    await submit(deps);

    expect(deps.invoke).toHaveBeenCalledWith('pdf:annotations', {
      action: 'sign',
      inputPath: '/docs/in.pdf',
      outputPath: '/docs/signed.pdf',
      page: 3,
      x: 100,
      y: 200,
      width: 180,
      height: 70,
      imagePath: '/docs/sig.png',
      signer: 'Ada Lovelace',
    });

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('builds the redact payload, honours trueRemoval and warns on fallback', async () => {
    const invoke = jest.fn().mockResolvedValue({
      success: true,
      trueRemoval: false,
      message: 'Redacted area covered on page 2',
    });
    const deps = baseDeps({ invoke });
    const promise = showPdfAnnotationsDialog(deps);
    setAction('redact');
    q('input-path').value = '/docs/in.pdf';
    q('output-path').value = '/docs/redacted.pdf';
    q('redact-fill').value = '  #111111  ';
    q('page').value = '2';
    expect(q('true-removal').checked).toBe(true);

    await submit(deps);
    expect(invoke).toHaveBeenLastCalledWith('pdf:annotations', {
      action: 'redact',
      inputPath: '/docs/in.pdf',
      outputPath: '/docs/redacted.pdf',
      page: 2,
      x: 72,
      y: 72,
      width: 200,
      height: 60,
      fill: '#111111',
      trueRemoval: true,
    });
    expect(dialogEl().querySelector('.pdf-annotations-result-warning')).not.toBeNull();
    expect(dialogEl().querySelector('.pdf-annotations-result-warning').textContent).toBe(
      TRUE_REDACTION_WARNING
    );
    expect(dialogEl().querySelector('.pdf-annotations-result-message').textContent).toBe(
      'Redacted area covered on page 2'
    );

    q('true-removal').checked = false;
    await submit(deps);
    expect(invoke).toHaveBeenLastCalledWith(
      'pdf:annotations',
      expect.objectContaining({ action: 'redact', trueRemoval: false })
    );

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('does not show the fallback warning when true removal succeeded', async () => {
    const invoke = jest.fn().mockResolvedValue({
      success: true,
      trueRemoval: true,
      message: 'Rasterized page 1 and removed content',
    });
    const deps = baseDeps({ invoke });
    const promise = showPdfAnnotationsDialog(deps);
    setAction('redact');
    q('input-path').value = '/docs/in.pdf';
    q('overwrite').checked = true;
    await submit(deps);

    expect(dialogEl().querySelector('.pdf-annotations-result-warning')).toBeNull();
    expect(dialogEl().querySelector('.pdf-annotations-result-message').textContent).toBe(
      'Rasterized page 1 and removed content'
    );

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('builds the delete payload and validates the index', async () => {
    const deps = baseDeps();
    const promise = showPdfAnnotationsDialog(deps);
    setAction('delete');
    q('input-path').value = '/docs/in.pdf';
    q('output-path').value = '/docs/deleted.pdf';
    q('delete-page').value = '2';
    q('delete-index').value = '-1';
    q('apply').click();
    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('status').textContent).toMatch(/Index/);

    q('delete-index').value = '3';
    await submit(deps);
    expect(deps.invoke).toHaveBeenCalledWith('pdf:annotations', {
      action: 'delete',
      inputPath: '/docs/in.pdf',
      outputPath: '/docs/deleted.pdf',
      page: 2,
      index: 3,
    });

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('shows result failures and sanitizes invoke rejections', async () => {
    const deps = baseDeps({
      invoke: jest
        .fn()
        .mockResolvedValueOnce({ success: false, error: '  Bad   PDF <b>data</b>  ' })
        .mockRejectedValueOnce(new Error(`   disk   full  ${'x'.repeat(400)}`)),
    });
    const promise = showPdfAnnotationsDialog(deps);
    q('input-path').value = '/docs/in.pdf';

    await submit(deps);
    expect(q('status').textContent).toBe('Bad PDF <b>data</b>');
    expect(q('status').querySelector('b')).toBeNull();
    expect(q('status').classList.contains('pdf-annotations-status--error')).toBe(true);
    expect(deps.notify).toHaveBeenLastCalledWith('Bad PDF <b>data</b>', 'error');

    await submit(deps);
    const text = q('status').textContent;
    expect(text.startsWith('disk full')).toBe(true);
    expect(text.length).toBeLessThanOrEqual(300);
    expect(q('status').classList.contains('pdf-annotations-status--error')).toBe(true);

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('disables controls while an operation is in flight', async () => {
    let resolveInvoke;
    const invoke = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveInvoke = resolve;
        })
    );
    const deps = baseDeps({ invoke });
    const promise = showPdfAnnotationsDialog(deps);
    setAction('add-note');
    q('input-path').value = '/docs/in.pdf';
    q('output-path').value = '/docs/out.pdf';
    q('contents').value = 'Hello';
    q('apply').click();

    expect(q('apply').disabled).toBe(true);
    expect(q('input-path').disabled).toBe(true);
    expect(q('browse-input').disabled).toBe(true);
    expect(q('output-path').disabled).toBe(true);
    expect(q('browse-output').disabled).toBe(true);
    expect(q('action').disabled).toBe(true);
    expect(q('overwrite').disabled).toBe(true);
    expect(q('contents').disabled).toBe(true);
    expect(q('status').textContent).toMatch(/Applying changes/);

    resolveInvoke({ success: true, message: 'Added note' });
    await flush();
    expect(q('apply').disabled).toBe(false);
    expect(q('input-path').disabled).toBe(false);
    expect(q('output-path').disabled).toBe(false);
    expect(q('status').textContent).toBe('Added note');

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('gracefully reports a missing invoke bridge', async () => {
    const promise = showPdfAnnotationsDialog({ notify: jest.fn() });
    q('input-path').value = '/docs/in.pdf';
    q('apply').click();
    expect(q('status').textContent).toMatch(/unavailable/);
    expect(q('status').classList.contains('pdf-annotations-status--error')).toBe(true);

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('resolves false on Escape, close button, backdrop and closePdfAnnotationsDialog', async () => {
    let promise = showPdfAnnotationsDialog(baseDeps());
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    await expect(promise).resolves.toBe(false);
    expect(isPdfAnnotationsDialogOpen()).toBe(false);
    expect(isOpen()).toBe(false);
    expect(dialogEl().classList.contains('hidden')).toBe(true);

    promise = showPdfAnnotationsDialog(baseDeps());
    dialogEl().querySelector('.modal-close').click();
    await expect(promise).resolves.toBe(false);
    expect(isPdfAnnotationsDialogOpen()).toBe(false);

    promise = showPdfAnnotationsDialog(baseDeps());
    dialogEl().querySelector('.modal-backdrop').click();
    await expect(promise).resolves.toBe(false);
    expect(isPdfAnnotationsDialogOpen()).toBe(false);

    promise = showPdfAnnotationsDialog(baseDeps());
    expect(isPdfAnnotationsDialogOpen()).toBe(true);
    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(false);
    expect(isPdfAnnotationsDialogOpen()).toBe(false);
  });

  test('resolves true when closed after a successful operation', async () => {
    const deps = baseDeps({
      invoke: jest.fn().mockResolvedValue({ success: true, message: 'Added note' }),
    });
    const promise = showPdfAnnotationsDialog(deps);
    setAction('add-note');
    q('input-path').value = '/docs/in.pdf';
    q('overwrite').checked = true;
    q('contents').value = 'Hello';
    await submit(deps);
    expect(q('status').classList.contains('pdf-annotations-status--success')).toBe(true);

    dialogEl().querySelector('.modal-close').click();
    await expect(promise).resolves.toBe(true);
  });

  test('rebuilds the dialog when the modal was detached from the DOM', async () => {
    const firstDeps = baseDeps();
    const firstPromise = showPdfAnnotationsDialog(firstDeps);
    q('input-path').value = '/docs/first.pdf';
    const oldModal = dialogEl();
    oldModal.remove();
    expect(isPdfAnnotationsDialogOpen()).toBe(false);

    const secondDeps = baseDeps({ getInitialPdfPath: () => '/docs/second.pdf' });
    const secondPromise = showPdfAnnotationsDialog(secondDeps);
    await expect(firstPromise).resolves.toBe(false);
    expect(isPdfAnnotationsDialogOpen()).toBe(true);
    expect(dialogEl()).not.toBe(oldModal);
    expect(document.querySelectorAll('#pdf-annotations-dialog')).toHaveLength(1);
    expect(q('input-path').value).toBe('/docs/second.pdf');
    expect(q('output-path').value).toBe('');
    expect(q('action').value).toBe('list');

    await submit(secondDeps);
    expect(secondDeps.invoke).toHaveBeenCalledWith('pdf:annotations', {
      action: 'list',
      inputPath: '/docs/second.pdf',
    });
    expect(firstDeps.invoke).not.toHaveBeenCalled();

    closePdfAnnotationsDialog();
    await expect(secondPromise).resolves.toBe(true);
  });

  test('ignores a late async result after the dialog was closed mid-operation', async () => {
    let resolveInvoke;
    const invoke = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveInvoke = resolve;
        })
    );
    const deps = baseDeps({ invoke });
    const promise = showPdfAnnotationsDialog(deps);
    q('input-path').value = '/docs/in.pdf';
    q('apply').click();
    expect(q('apply').disabled).toBe(true);

    dialogEl().querySelector('.modal-backdrop').click();
    await expect(promise).resolves.toBe(false);
    expect(isPdfAnnotationsDialogOpen()).toBe(false);
    expect(q('status').textContent).toBe('');

    resolveInvoke({ success: true, annotations: [], message: 'Found 0 annotation(s)' });
    await flush();

    expect(isPdfAnnotationsDialogOpen()).toBe(false);
    expect(q('status').textContent).toBe('');
    expect(dialogEl().querySelectorAll('.pdf-annotations-item')).toHaveLength(0);
    expect(q('apply').disabled).toBe(false);
    expect(deps.notify).not.toHaveBeenCalled();
  });

  test('renders the redaction verification report with checks and saves it', async () => {
    const invoke = jest.fn().mockImplementation((channel) => {
      if (channel === 'pdf:annotations') {
        return Promise.resolve({
          success: true,
          trueRemoval: true,
          verified: true,
          message: 'Rasterized page 2',
          verification: {
            verified: true,
            method: 'rasterized',
            page: 2,
            summary: 'TRUE REDACTION VERIFIED — page 2 was rasterized.',
            checks: [
              { id: 'area-text-removable', label: 'No selectable text', status: 'pass', detail: 'Clean.' },
              { id: 'page-rasterized', label: 'Page rasterized', status: 'pass', detail: 'Image page.' },
            ],
            removedTokenCount: 3,
            leakedTokenCount: 0,
            generatedAt: '01/01/2027 16:51 (IST)',
          },
        });
      }
      if (channel === 'save-text-file') return Promise.resolve({ canceled: false, path: '/tmp/r.json' });
      return Promise.resolve({});
    });
    const deps = baseDeps({ invoke });
    const promise = showPdfAnnotationsDialog(deps);
    setAction('redact');
    q('input-path').value = '/docs/in.pdf';
    q('output-path').value = '/docs/out.pdf';
    q('page').value = '2';
    await submit(deps);

    const card = dialogEl().querySelector('.pdf-annotations-verification');
    expect(card).not.toBeNull();
    expect(card.classList.contains('is-verified')).toBe(true);
    expect(card.querySelector('.pdf-annotations-verification-title').textContent).toBe(
      'True redaction verified'
    );
    expect(card.querySelector('.pdf-annotations-verification-summary').textContent).toContain(
      'TRUE REDACTION VERIFIED'
    );
    expect(card.querySelectorAll('.pdf-annotations-verification-check')).toHaveLength(2);
    expect(card.querySelector('.pdf-annotations-verification-meta').textContent).toContain(
      'Method: rasterized'
    );
    expect(card.querySelector('.pdf-annotations-verification-meta').textContent).toContain(
      'Extractable in output: 0'
    );

    card.querySelector('.pdf-annotations-verification-save').click();
    await flush();
    const saveCall = invoke.mock.calls.find(([channel]) => channel === 'save-text-file');
    expect(saveCall).toBeTruthy();
    expect(saveCall[1].defaultName).toBe('redaction-verification-page-2.json');
    expect(JSON.parse(saveCall[1].content)).toMatchObject({
      verified: true,
      method: 'rasterized',
    });
    expect(deps.notify).toHaveBeenCalledWith('Redaction verification report saved.', 'success');

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('warns clearly when redaction verification fails', async () => {
    const invoke = jest.fn().mockResolvedValue({
      success: true,
      trueRemoval: false,
      verified: false,
      message: 'Covered the selected area',
      verification: {
        verified: false,
        method: 'cover-only',
        page: 1,
        summary: 'VISUAL COVER ONLY — NOT A SECURE REDACTION.',
        checks: [
          { id: 'page-rasterized', label: 'Page rasterized', status: 'fail', detail: 'Text layer remains.' },
        ],
        removedTokenCount: 5,
        leakedTokenCount: 5,
      },
    });
    const deps = baseDeps({ invoke });
    const promise = showPdfAnnotationsDialog(deps);
    setAction('redact');
    q('input-path').value = '/docs/in.pdf';
    q('overwrite').checked = true;
    await submit(deps);

    const card = dialogEl().querySelector('.pdf-annotations-verification');
    expect(card.classList.contains('is-unverified')).toBe(true);
    expect(card.querySelector('.pdf-annotations-verification-title').textContent).toBe(
      'Not verified — not a secure redaction'
    );
    expect(card.querySelector('[class*="is-fail"]')).not.toBeNull();
    expect(card.querySelector('.pdf-annotations-verification-meta').textContent).toContain(
      'Extractable in output: 5'
    );

    closePdfAnnotationsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('has no forbidden implementation markers', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../src/renderer/pdf-annotations-dialog.js'),
      'utf8'
    );
    expect(source).not.toMatch(/\b(TODO|FIXME|XXX|HACK)\b/);
    expect(source.toLowerCase()).not.toContain('not implemented');
    expect(source.toLowerCase()).not.toContain('coming soon');
    expect(source.toLowerCase()).not.toContain('for now');
    expect(source.toLowerCase()).not.toContain('in a real app');
    expect(source.toLowerCase()).not.toContain('mock data');
    expect(source.toLowerCase()).not.toContain('hardcoded for demo');
    expect(source.toLowerCase()).not.toContain('placeholder');
    expect(source).not.toMatch(/\bstub\b/i);
    expect(source).not.toMatch(/localStorage|sessionStorage/);
    expect(source).not.toMatch(/console\.(log|debug|info|warn|error)/);
  });
});

/**
 * @jest-environment jsdom
 *
 * Tests for the v5 Publish dialog (CAMS2 modal built on ModalManager).
 * Follows the DOM/ModalManager harness pattern from preferences-dialog.test.js
 * and frontmatter-dialog.test.js.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager
window.Lucide = { createIcons: jest.fn() };

const fs = require('fs');
const path = require('path');

const {
  showPublishDialog,
  closePublishDialog,
  isPublishDialogOpen,
} = require('../src/renderer/publish-dialog');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const BASE_DOC = Object.freeze({
  title: 'Release Notes',
  markdown: '# Release\n\nBody text\n',
  html: '<h1>Release</h1><p>Body text</p>',
  css: 'body { color: #111; }',
  baseDir: '/docs/notes',
  filename: 'release.md',
});

const BUNDLE_SUCCESS = Object.freeze({
  success: true,
  outputPath: '/tmp/publish/site.html',
  warnings: [],
  assetsInlined: 0,
});

const GIST_SUCCESS = Object.freeze({
  success: true,
  id: 'abc123',
  htmlUrl: 'https://gist.github.com/abc123',
  rawUrl: 'https://gist.githubusercontent.com/raw/abc123',
});

function makeDeps(doc = BASE_DOC, overrides = {}) {
  return {
    getDocument: jest.fn(() => doc),
    invoke: jest.fn().mockResolvedValue(BUNDLE_SUCCESS),
    notify: jest.fn(),
    copyText: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function modalEl() {
  return document.getElementById('publish-dialog');
}

function q(role) {
  const modal = modalEl();
  return modal ? modal.querySelector(`[data-role="${role}"]`) : null;
}

function statusEl() {
  return q('status');
}

function statusText() {
  return statusEl() ? statusEl().textContent : '';
}

function isStatusHidden() {
  return !statusEl() || statusEl().classList.contains('hidden');
}

async function open(deps, { wait = true } = {}) {
  const promise = showPublishDialog(deps);
  if (wait) {
    await flush();
    await flush();
  }
  return { modal: modalEl(), promise, deps };
}

function setValue(role, value) {
  const el = q(role);
  el.value = value;
  return el;
}

function click(role) {
  q(role).click();
}

afterEach(() => {
  closePublishDialog();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('Publish dialog: shell and document prefill', () => {
  test('opens with the CAMS2 modal shell and prefills the synchronous document', async () => {
    const deps = makeDeps();
    const promise = showPublishDialog(deps);

    const modal = modalEl();
    expect(modal).not.toBeNull();
    expect(isPublishDialogOpen()).toBe(true);
    expect(modal.classList.contains('modal')).toBe(true);
    expect(modal.classList.contains('open')).toBe(true);
    expect(modal.classList.contains('hidden')).toBe(false);
    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.getAttribute('aria-modal')).toBe('true');

    const heading = modal.querySelector('.modal-header h3');
    expect(heading.textContent).toBe('Publish');
    expect(heading.id).toBe(modal.getAttribute('aria-labelledby'));
    expect(modal.querySelector('.modal-close i[data-lucide="x"]')).not.toBeNull();
    expect(modal.querySelector('.modal-backdrop[data-close]')).not.toBeNull();
    expect(modal.querySelector('.modal-content.large')).not.toBeNull();
    expect(q('close').hasAttribute('data-close')).toBe(true);
    expect(q('close').textContent).toBe('Close');

    // Labels are associated with every form control.
    for (const id of [
      'publish-title',
      'publish-description',
      'publish-gist-filename',
      'publish-gist-format',
      'publish-gist-visibility',
      'publish-gist-token',
    ]) {
      expect(modal.querySelector(`label[for="${id}"]`)).not.toBeNull();
    }

    expect(q('title').value).toBe('Release Notes');
    expect(q('description').value).toBe('');
    expect(q('gist-filename').value).toBe('release.md');
    expect(q('gist-format').value).toBe('markdown');
    expect(q('gist-visibility').value).toBe('secret');
    expect(q('gist-token').type).toBe('password');
    expect(q('gist-token').value).toBe('');
    expect(q('gist-token').getAttribute('autocomplete')).toBe('off');
    expect(q('gist-token').placeholder).toBe(
      'GitHub token with gist scope (or leave blank to use GITHUB_TOKEN)'
    );

    expect(isStatusHidden()).toBe(true);
    expect(statusText()).toBe('');
    expect(q('export-bundle').disabled).toBe(false);
    expect(q('publish-gist').disabled).toBe(false);
    expect(q('open-gist').disabled).toBe(true);
    expect(q('copy-gist-url').disabled).toBe(true);
    expect(q('open-gist').classList.contains('hidden')).toBe(true);
    expect(q('copy-gist-url').classList.contains('hidden')).toBe(true);
    expect(q('gist-result').classList.contains('hidden')).toBe(true);

    expect(document.activeElement).toBe(q('title'));

    const copy = modal.querySelector('.publish-description').textContent;
    expect(copy).toMatch(/local images/i);
    expect(copy).toMatch(/CSS/i);
    expect(copy).toMatch(/remote fonts|CDNs/i);
    expect(copy).toMatch(/offline/i);

    q('close').click();
    await expect(promise).resolves.toBe(false);
    expect(isPublishDialogOpen()).toBe(false);
  });

  test('sanitises document strings and derives safe defaults', async () => {
    const deps = makeDeps({
      title: '  Multi   Space  ',
      markdown: 'md body',
      html: '',
      css: null,
      baseDir: '  /docs  ',
      filename: '../escape.md',
    });
    const { promise } = await open(deps);

    expect(q('title').value).toBe('Multi Space');
    expect(q('gist-filename').value).toBe('document.md');
    expect(q('description').value).toBe('');

    click('export-bundle');
    await flush();
    expect(deps.invoke).toHaveBeenCalledWith('publish:save-bundle', {
      title: 'Multi Space',
      html: '',
      css: '',
      markdown: 'md body',
      description: '',
      baseDir: '/docs',
    });
    expect(deps.invoke.mock.calls[0][1].baseDir).toBe('/docs');
    q('close').click();
    await expect(promise).resolves.toBe(true);
  });

  test('handles empty documents with defaults and blocks empty Gist content', async () => {
    for (const raw of [{}, null, undefined]) {
      const deps = makeDeps(BASE_DOC, { getDocument: jest.fn(() => raw) });
      const { promise } = await open(deps);

      expect(q('title').value).toBe('Untitled');
      expect(q('description').value).toBe('');
      expect(q('gist-filename').value).toBe('document.md');
      expect(q('gist-format').value).toBe('markdown');
      expect(q('gist-visibility').value).toBe('secret');
      expect(isStatusHidden()).toBe(true);

      click('publish-gist');
      await flush();
      expect(deps.invoke).not.toHaveBeenCalled();
      expect(statusEl().classList.contains('publish-status--error')).toBe(true);
      expect(statusText()).toMatch(/content is empty/i);

      closePublishDialog();
      await expect(promise).resolves.toBe(false);
    }
  });

  test('loads an asynchronous document and focuses the title afterwards', async () => {
    let resolveDoc;
    const deps = makeDeps(undefined, {
      getDocument: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveDoc = resolve;
          })
      ),
    });
    const promise = showPublishDialog(deps);

    expect(isPublishDialogOpen()).toBe(true);
    expect(statusText()).toContain('Loading document');
    expect(q('title').disabled).toBe(true);
    expect(q('export-bundle').disabled).toBe(true);

    resolveDoc(BASE_DOC);
    await flush();
    await flush();

    expect(q('title').value).toBe('Release Notes');
    expect(q('gist-filename').value).toBe('release.md');
    expect(q('title').disabled).toBe(false);
    expect(q('export-bundle').disabled).toBe(false);
    expect(isStatusHidden()).toBe(true);
    expect(document.activeElement).toBe(q('title'));
    expect(deps.getDocument).toHaveBeenCalledTimes(1);

    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('shows a sanitized error and defaults when getDocument fails', async () => {
    const deps = makeDeps(undefined, {
      getDocument: jest.fn().mockRejectedValue(new Error('cannot read <b>doc</b>')),
    });
    const { promise } = await open(deps);

    expect(q('title').value).toBe('Untitled');
    expect(q('gist-filename').value).toBe('document.md');
    expect(q('export-bundle').disabled).toBe(false);
    expect(statusEl().classList.contains('publish-status--error')).toBe(true);
    expect(statusText()).toContain('cannot read');
    expect(statusEl().querySelector('b')).toBeNull();

    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('ignores a late document load after the dialog is closed', async () => {
    let resolveDoc;
    const deps = makeDeps(undefined, {
      getDocument: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveDoc = resolve;
          })
      ),
    });
    const promise = showPublishDialog(deps);
    expect(isPublishDialogOpen()).toBe(true);

    closePublishDialog();
    await expect(promise).resolves.toBe(false);

    resolveDoc(BASE_DOC);
    await flush();
    await flush();

    expect(isPublishDialogOpen()).toBe(false);
    expect(q('title').value).toBe('');
    expect(statusText()).toBe('');
  });
});

describe('Publish dialog: self-contained HTML bundle', () => {
  test('exports with the expected payload and reports success, warnings and assets', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue({
        success: true,
        outputPath: '/out/site.html',
        warnings: ['Skipped remote image <b>https://cdn.example/x.png</b>'],
        assetsInlined: 2,
      }),
    });
    const { promise } = await open(deps);
    setValue('title', '  Edited Title  ');
    setValue('description', '  Edited description  ');

    click('export-bundle');
    await flush();
    await flush();

    expect(deps.invoke).toHaveBeenCalledTimes(1);
    expect(deps.invoke).toHaveBeenCalledWith('publish:save-bundle', {
      title: 'Edited Title',
      html: BASE_DOC.html,
      css: BASE_DOC.css,
      markdown: BASE_DOC.markdown,
      description: 'Edited description',
      baseDir: BASE_DOC.baseDir,
    });

    expect(statusEl().classList.contains('publish-status--success')).toBe(true);
    expect(statusEl().classList.contains('publish-status--error')).toBe(false);
    expect(statusEl().getAttribute('role')).toBe('status');
    expect(statusText()).toContain('Exported to /out/site.html');
    expect(statusText()).toContain('2 local asset(s) inlined');
    expect(statusText()).toContain('Skipped remote image');
    expect(statusEl().querySelector('b')).toBeNull();
    expect(deps.notify).toHaveBeenCalledWith('Exported to /out/site.html', 'success');
    expect(isPublishDialogOpen()).toBe(true);
    expect(q('export-bundle').disabled).toBe(false);

    q('close').click();
    await expect(promise).resolves.toBe(true);
  });

  test('reports a clean success message with a zero asset count', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue(BUNDLE_SUCCESS),
    });
    const { promise } = await open(deps);

    click('export-bundle');
    await flush();

    expect(statusText()).toContain('Exported to /tmp/publish/site.html');
    expect(statusText()).toContain('0 local asset(s) inlined');
    expect(statusEl().classList.contains('publish-status--success')).toBe(true);
    expect(statusEl().querySelector('.publish-warnings')).toBeNull();

    q('close').click();
    await expect(promise).resolves.toBe(true);
  });

  test('treats a cancelled export as info, not an error', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue({ success: false, canceled: true }),
    });
    const { promise } = await open(deps);

    click('export-bundle');
    await flush();

    expect(deps.invoke).toHaveBeenCalledTimes(1);
    expect(statusEl().classList.contains('publish-status--info')).toBe(true);
    expect(statusEl().classList.contains('publish-status--error')).toBe(false);
    expect(statusEl().getAttribute('role')).toBe('status');
    expect(statusText()).toMatch(/cancel/i);
    expect(isPublishDialogOpen()).toBe(true);

    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('shows sanitized bundle errors from the result and keeps the dialog usable', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue({
        success: false,
        error: 'disk <b>full</b> while writing',
      }),
    });
    const { promise } = await open(deps);

    click('export-bundle');
    await flush();

    expect(statusEl().classList.contains('publish-status--error')).toBe(true);
    expect(statusEl().getAttribute('role')).toBe('alert');
    expect(statusText()).toContain('disk');
    expect(statusText()).toContain('full');
    expect(statusEl().querySelector('b')).toBeNull();
    expect(q('export-bundle').disabled).toBe(false);
    expect(q('title').disabled).toBe(false);
    expect(isPublishDialogOpen()).toBe(true);

    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('handles a rejected invoke during bundle export', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockRejectedValue(new Error('backend offline <script>x</script>')),
    });
    const { promise } = await open(deps);

    click('export-bundle');
    await flush();
    await flush();

    expect(statusEl().classList.contains('publish-status--error')).toBe(true);
    expect(statusText()).toContain('backend offline');
    expect(statusEl().querySelector('script')).toBeNull();
    expect(q('export-bundle').disabled).toBe(false);
    expect(isPublishDialogOpen()).toBe(true);

    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('disables form controls while an export is running', async () => {
    let resolveInvoke;
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveInvoke = resolve;
          })
      ),
    });
    const { promise } = await open(deps);

    click('export-bundle');
    expect(q('title').disabled).toBe(true);
    expect(q('description').disabled).toBe(true);
    expect(q('gist-filename').disabled).toBe(true);
    expect(q('gist-format').disabled).toBe(true);
    expect(q('gist-visibility').disabled).toBe(true);
    expect(q('gist-token').disabled).toBe(true);
    expect(q('export-bundle').disabled).toBe(true);
    expect(q('publish-gist').disabled).toBe(true);
    expect(q('close').disabled).toBe(false);

    resolveInvoke(BUNDLE_SUCCESS);
    await flush();
    await flush();

    expect(q('title').disabled).toBe(false);
    expect(q('export-bundle').disabled).toBe(false);
    expect(q('publish-gist').disabled).toBe(false);
    expect(statusText()).toContain('Exported to');

    closePublishDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('ignores a late export response after the dialog is closed', async () => {
    let resolveInvoke;
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveInvoke = resolve;
          })
      ),
    });
    const promise = showPublishDialog(deps);
    await flush();

    click('export-bundle');
    expect(deps.invoke).toHaveBeenCalledTimes(1);
    closePublishDialog();
    await expect(promise).resolves.toBe(false);

    resolveInvoke({
      success: true,
      outputPath: '/late/site.html',
      warnings: ['late warning'],
      assetsInlined: 4,
    });
    await flush();
    await flush();

    expect(isPublishDialogOpen()).toBe(false);
    expect(statusText()).not.toContain('/late/site.html');
    expect(statusText()).not.toContain('late warning');
    expect(deps.notify).not.toHaveBeenCalledWith(expect.stringContaining('Exported'), 'success');
  });

  test('a rejected fallback invoke is reported gracefully', async () => {
    const promise = showPublishDialog({ getDocument: () => BASE_DOC });
    await flush();

    click('export-bundle');
    await flush();
    await flush();

    expect(statusEl().classList.contains('publish-status--error')).toBe(true);
    expect(statusText()).toMatch(/not available/i);
    expect(isPublishDialogOpen()).toBe(true);

    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Publish dialog: GitHub Gist', () => {
  test('validates the filename before calling invoke', async () => {
    const deps = makeDeps(BASE_DOC);
    const { promise } = await open(deps);

    const invalid = [
      '',
      '   ',
      'sub/report.md',
      'sub\\report.md',
      '../report.md',
      'report..md',
      'report.pdf',
      'report',
      '.md',
      '..',
    ];
    for (const filename of invalid) {
      setValue('gist-filename', filename);
      click('publish-gist');
      await flush();
      expect(deps.invoke).not.toHaveBeenCalled();
      expect(statusEl().classList.contains('publish-status--error')).toBe(true);
      expect(statusText()).toMatch(/filename/i);
      expect(isPublishDialogOpen()).toBe(true);
    }

    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('publishes Markdown as a secret Gist by default, trims the token and clears it', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue(GIST_SUCCESS),
    });
    const { promise } = await open(deps);

    expect(q('gist-visibility').value).toBe('secret');
    setValue('gist-filename', 'notes.md');
    setValue('gist-token', '  ghp_secret123  ');
    click('publish-gist');
    await flush();
    await flush();

    expect(deps.invoke).toHaveBeenCalledTimes(1);
    expect(deps.invoke).toHaveBeenCalledWith('publish:gist', {
      token: 'ghp_secret123',
      filename: 'notes.md',
      content: BASE_DOC.markdown,
      description: 'Release Notes',
      isPublic: false,
    });
    expect(statusText()).toContain('Published to GitHub Gist.');
    expect(statusEl().classList.contains('publish-status--success')).toBe(true);
    expect(q('gist-result').classList.contains('hidden')).toBe(false);
    expect(q('open-gist').classList.contains('hidden')).toBe(false);
    expect(q('copy-gist-url').classList.contains('hidden')).toBe(false);
    expect(q('open-gist').disabled).toBe(false);
    expect(q('copy-gist-url').disabled).toBe(false);
    expect(q('gist-token').value).toBe('');
    expect(deps.notify).toHaveBeenCalledWith('Published to GitHub Gist.', 'success');
    // Never auto-opens the browser.
    expect(deps.invoke.mock.calls.some(([channel]) => channel === 'open-external')).toBe(false);

    q('close').click();
    await expect(promise).resolves.toBe(true);
  });

  test('sends rendered HTML, the description and public visibility when selected', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue(GIST_SUCCESS),
    });
    const { promise } = await open(deps);

    const format = setValue('gist-format', 'html');
    format.dispatchEvent(new Event('change', { bubbles: true }));
    expect(q('gist-content-hint').textContent).toMatch(/HTML/i);
    setValue('description', '  Shared notes  ');
    setValue('gist-filename', 'page.html');
    setValue('gist-visibility', 'public');
    setValue('gist-token', '   ');

    click('publish-gist');
    await flush();
    await flush();

    expect(deps.invoke).toHaveBeenCalledWith('publish:gist', {
      token: '',
      filename: 'page.html',
      content: BASE_DOC.html,
      description: 'Shared notes',
      isPublic: true,
    });
    expect(statusText()).toContain('Published to GitHub Gist.');

    closePublishDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('falls back to the title for the Gist description when description is blank', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue(GIST_SUCCESS),
    });
    const { promise } = await open(deps);
    setValue('gist-filename', 'plain.txt');
    setValue('gist-token', 'ghp_ok');

    click('publish-gist');
    await flush();

    expect(deps.invoke.mock.calls[0][1]).toMatchObject({
      filename: 'plain.txt',
      description: 'Release Notes',
    });
    expect(deps.invoke.mock.calls[0][1].content).toBe(BASE_DOC.markdown);

    closePublishDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('rejects HTML format when rendered HTML is empty', async () => {
    const deps = makeDeps(
      { ...BASE_DOC, html: '' },
      {
        invoke: jest.fn().mockResolvedValue(GIST_SUCCESS),
      }
    );
    const { promise } = await open(deps);
    setValue('gist-format', 'html');
    setValue('gist-token', 'ghp_ok');

    click('publish-gist');
    await flush();

    expect(deps.invoke).not.toHaveBeenCalled();
    expect(statusEl().classList.contains('publish-status--error')).toBe(true);
    expect(statusText()).toMatch(/HTML/i);
    expect(isPublishDialogOpen()).toBe(true);

    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('treats whitespace-only rendered HTML as empty', async () => {
    const deps = makeDeps(
      { ...BASE_DOC, html: '   \n  ' },
      {
        invoke: jest.fn().mockResolvedValue(GIST_SUCCESS),
      }
    );
    const { promise } = await open(deps);
    setValue('gist-format', 'html');
    click('publish-gist');
    await flush();

    expect(deps.invoke).not.toHaveBeenCalled();
    expect(statusText()).toMatch(/No rendered HTML/i);
    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('allows a blank token and passes it through for the main-process fallback', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue(GIST_SUCCESS),
    });
    const { promise } = await open(deps);

    expect(q('gist-token').value).toBe('');
    click('publish-gist');
    await flush();

    expect(deps.invoke).toHaveBeenCalledWith(
      'publish:gist',
      expect.objectContaining({ token: '' })
    );
    expect(statusText()).toContain('Published to GitHub Gist.');

    closePublishDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('accepts .markdown, .html and .txt gist filenames', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue(GIST_SUCCESS),
    });
    const { promise } = await open(deps);

    for (const filename of ['doc.markdown', 'doc.html', 'doc.txt', 'UPPER.MD']) {
      deps.invoke.mockClear();
      setValue('gist-filename', filename);
      click('publish-gist');
      await flush();
      expect(deps.invoke).toHaveBeenCalledWith(
        'publish:gist',
        expect.objectContaining({ filename })
      );
    }

    closePublishDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('shows sanitized Gist errors from the result and redacts the token', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue({
        success: false,
        error: 'GitHub rejected token ghp_topsecret <img src=x> because scope',
      }),
    });
    const { promise } = await open(deps);
    setValue('gist-token', '  ghp_topsecret  ');

    click('publish-gist');
    await flush();
    await flush();

    expect(statusEl().classList.contains('publish-status--error')).toBe(true);
    expect(statusEl().getAttribute('role')).toBe('alert');
    expect(statusText()).toContain('GitHub rejected');
    expect(statusText()).not.toContain('ghp_topsecret');
    expect(statusText()).toContain('[redacted]');
    expect(statusEl().querySelector('img')).toBeNull();
    expect(q('gist-token').value).toBe('');
    expect(q('gist-result').classList.contains('hidden')).toBe(true);
    expect(deps.notify).not.toHaveBeenCalledWith(
      expect.stringContaining('ghp_topsecret'),
      expect.anything()
    );
    expect(isPublishDialogOpen()).toBe(true);

    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('handles a rejected Gist invoke and redacts the token', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockRejectedValue(new Error('network failed for ghp_topsecret')),
    });
    const { promise } = await open(deps);
    setValue('gist-token', 'ghp_topsecret');

    click('publish-gist');
    await flush();
    await flush();

    expect(statusEl().classList.contains('publish-status--error')).toBe(true);
    expect(statusText()).toContain('network failed');
    expect(statusText()).not.toContain('ghp_topsecret');
    expect(q('gist-token').value).toBe('');
    expect(q('publish-gist').disabled).toBe(false);
    expect(isPublishDialogOpen()).toBe(true);

    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('a rejected fallback invoke during Gist publish is handled gracefully', async () => {
    const promise = showPublishDialog({ getDocument: () => BASE_DOC });
    await flush();

    click('publish-gist');
    await flush();
    await flush();

    expect(statusEl().classList.contains('publish-status--error')).toBe(true);
    expect(statusText()).toMatch(/not available/i);
    expect(isPublishDialogOpen()).toBe(true);

    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Publish dialog: Gist link actions', () => {
  test('Open button calls open-external with the html URL and never auto-opens', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValueOnce(GIST_SUCCESS).mockResolvedValueOnce(true),
    });
    const { promise } = await open(deps);
    setValue('gist-token', 'ghp_ok');

    click('publish-gist');
    await flush();
    expect(deps.invoke).toHaveBeenCalledTimes(1);
    expect(deps.invoke.mock.calls[0][0]).toBe('publish:gist');

    click('open-gist');
    await flush();
    expect(deps.invoke).toHaveBeenCalledTimes(2);
    expect(deps.invoke).toHaveBeenCalledWith('open-external', GIST_SUCCESS.htmlUrl);
    // The published status remains visible.
    expect(statusText()).toContain('Published to GitHub Gist.');

    closePublishDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('Open button rejects non-http(s) URLs without invoking open-external', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue({
        success: true,
        id: 'bad',
        htmlUrl: 'javascript:alert(1)',
        rawUrl: 'https://gist.githubusercontent.com/raw/bad',
      }),
    });
    const { promise } = await open(deps);

    click('publish-gist');
    await flush();
    expect(deps.invoke).toHaveBeenCalledTimes(1);

    click('open-gist');
    await flush();
    expect(deps.invoke).toHaveBeenCalledTimes(1);
    expect(statusEl().classList.contains('publish-status--error')).toBe(true);
    expect(statusText()).toMatch(/http/i);

    // Copy still works with the safe raw URL.
    click('copy-gist-url');
    await flush();
    expect(deps.copyText).toHaveBeenCalledWith('https://gist.githubusercontent.com/raw/bad');

    closePublishDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('Copy URL prefers rawUrl, falls back to htmlUrl and reports status', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue(GIST_SUCCESS),
    });
    const { promise } = await open(deps);

    click('publish-gist');
    await flush();
    click('copy-gist-url');
    await flush();
    await flush();

    expect(deps.copyText).toHaveBeenCalledWith(GIST_SUCCESS.rawUrl);
    expect(statusEl().classList.contains('publish-status--success')).toBe(true);
    expect(statusText()).toContain('copied');

    // Re-publish with only htmlUrl present.
    deps.copyText.mockClear();
    deps.invoke.mockResolvedValueOnce({
      success: true,
      id: 'no-raw',
      htmlUrl: 'https://gist.github.com/no-raw',
      rawUrl: null,
    });
    click('publish-gist');
    await flush();
    click('copy-gist-url');
    await flush();

    expect(deps.copyText).toHaveBeenCalledWith('https://gist.github.com/no-raw');

    closePublishDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('handles copy failure and missing copyText without closing', async () => {
    const copyText = jest.fn().mockRejectedValue(new Error('clipboard denied <b>bad</b>'));
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue(GIST_SUCCESS),
      copyText,
    });
    const { promise } = await open(deps);

    click('publish-gist');
    await flush();
    click('copy-gist-url');
    await flush();
    await flush();

    expect(statusEl().classList.contains('publish-status--error')).toBe(true);
    expect(statusText()).toContain('clipboard denied');
    expect(statusEl().querySelector('b')).toBeNull();
    expect(isPublishDialogOpen()).toBe(true);

    closePublishDialog();
    await expect(promise).resolves.toBe(true);

    // No copyText adapter at all.
    const noCopyDeps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue(GIST_SUCCESS),
      copyText: null,
    });
    const second = await open(noCopyDeps);
    click('publish-gist');
    await flush();
    click('copy-gist-url');
    await flush();
    expect(statusEl().classList.contains('publish-status--error')).toBe(true);
    expect(statusText()).toMatch(/not available/i);
    closePublishDialog();
    await expect(second.promise).resolves.toBe(true);
  });

  test('shows a sanitized error when open-external rejects', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest
        .fn()
        .mockResolvedValueOnce(GIST_SUCCESS)
        .mockRejectedValueOnce(new Error('blocked <b>url</b>')),
    });
    const { promise } = await open(deps);

    click('publish-gist');
    await flush();
    click('open-gist');
    await flush();
    await flush();

    expect(statusEl().classList.contains('publish-status--error')).toBe(true);
    expect(statusText()).toContain('blocked');
    expect(statusEl().querySelector('b')).toBeNull();
    expect(isPublishDialogOpen()).toBe(true);

    closePublishDialog();
    await expect(promise).resolves.toBe(true);
  });
});

describe('Publish dialog: lifecycle, token hygiene and races', () => {
  test('clears the token on close and on reopen, and resets form state', async () => {
    const first = await open(makeDeps(BASE_DOC));
    setValue('title', 'Changed');
    setValue('description', 'Changed description');
    setValue('gist-format', 'html');
    setValue('gist-visibility', 'public');
    setValue('gist-token', 'ghp_reopen_secret');

    closePublishDialog();
    await expect(first.promise).resolves.toBe(false);
    expect(q('gist-token').value).toBe('');

    const second = await open(
      makeDeps({ ...BASE_DOC, title: 'Second Doc', filename: 'second.md' })
    );
    expect(modalEl()).toBe(first.modal);
    expect(q('gist-token').value).toBe('');
    expect(q('title').value).toBe('Second Doc');
    expect(q('description').value).toBe('');
    expect(q('gist-filename').value).toBe('second.md');
    expect(q('gist-format').value).toBe('markdown');
    expect(q('gist-visibility').value).toBe('secret');
    expect(q('gist-result').classList.contains('hidden')).toBe(true);
    expect(statusText()).toBe('');

    closePublishDialog();
    await expect(second.promise).resolves.toBe(false);
  });

  test('Close button, header X, backdrop, Escape and closePublishDialog all resolve false', async () => {
    const first = await open(makeDeps());
    q('close').click();
    await expect(first.promise).resolves.toBe(false);
    expect(isPublishDialogOpen()).toBe(false);

    const second = await open(makeDeps());
    modalEl().querySelector('.modal-close').click();
    await expect(second.promise).resolves.toBe(false);
    expect(isPublishDialogOpen()).toBe(false);

    const third = await open(makeDeps());
    modalEl().querySelector('.modal-backdrop').click();
    await expect(third.promise).resolves.toBe(false);
    expect(isPublishDialogOpen()).toBe(false);

    const fourth = await open(makeDeps());
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    await expect(fourth.promise).resolves.toBe(false);
    expect(isPublishDialogOpen()).toBe(false);

    const fifth = await open(makeDeps());
    closePublishDialog();
    await expect(fifth.promise).resolves.toBe(false);
    expect(isPublishDialogOpen()).toBe(false);
  });

  test('resolves true when anything succeeded even if closing after a later cancel', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest
        .fn()
        .mockResolvedValueOnce({
          success: true,
          outputPath: '/tmp/first.html',
          warnings: [],
          assetsInlined: 0,
        })
        .mockResolvedValueOnce({ success: false, canceled: true }),
    });
    const { promise } = await open(deps);

    click('export-bundle');
    await flush();
    expect(statusText()).toContain('Exported to /tmp/first.html');

    click('export-bundle');
    await flush();
    expect(statusEl().classList.contains('publish-status--info')).toBe(true);

    q('close').click();
    await expect(promise).resolves.toBe(true);
  });

  test('rebuilds the dialog when its DOM was detached', async () => {
    const firstDeps = makeDeps({ ...BASE_DOC, title: 'First Doc' });
    const firstPromise = showPublishDialog(firstDeps);
    await flush();
    await flush();
    const firstModal = modalEl();
    expect(firstModal).not.toBeNull();
    firstModal.remove();
    expect(document.getElementById('publish-dialog')).toBeNull();

    const secondDeps = makeDeps({ ...BASE_DOC, title: 'Second Doc', filename: 'second.md' });
    const secondPromise = showPublishDialog(secondDeps);
    await flush();
    await flush();

    const secondModal = modalEl();
    expect(secondModal).not.toBe(firstModal);
    expect(secondModal.isConnected).toBe(true);
    expect(isPublishDialogOpen()).toBe(true);
    expect(q('title').value).toBe('Second Doc');
    expect(q('gist-filename').value).toBe('second.md');
    await expect(firstPromise).resolves.toBe(false);

    closePublishDialog();
    await expect(secondPromise).resolves.toBe(false);
  });

  test('closing while a Gist publish is pending ignores the late response after reopen', async () => {
    let resolveGist;
    const firstDeps = makeDeps(BASE_DOC, {
      invoke: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveGist = resolve;
          })
      ),
    });
    const firstPromise = showPublishDialog(firstDeps);
    await flush();
    setValue('gist-filename', 'notes.md');
    setValue('gist-token', 'ghp_late_secret');
    click('publish-gist');
    await flush();
    expect(firstDeps.invoke).toHaveBeenCalledTimes(1);

    closePublishDialog();
    await expect(firstPromise).resolves.toBe(false);

    const secondDeps = makeDeps({ ...BASE_DOC, title: 'Fresh Doc', filename: 'fresh.md' });
    const secondPromise = showPublishDialog(secondDeps);
    await flush();
    await flush();
    expect(q('title').value).toBe('Fresh Doc');
    expect(q('gist-token').value).toBe('');

    resolveGist({
      success: true,
      id: 'late',
      htmlUrl: 'https://gist.github.com/late',
      rawUrl: 'https://gist.githubusercontent.com/raw/late',
    });
    await flush();
    await flush();

    expect(isPublishDialogOpen()).toBe(true);
    expect(q('gist-result').classList.contains('hidden')).toBe(true);
    expect(statusText()).not.toContain('Published to GitHub Gist.');
    expect(statusText()).toBe('');
    expect(q('gist-token').value).toBe('');
    expect(depsNotifyCalls(secondDeps)).toEqual([]);

    closePublishDialog();
    await expect(secondPromise).resolves.toBe(false);
  });

  test('closing while an export is pending leaves no controls stuck or stale status', async () => {
    let resolveInvoke;
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveInvoke = resolve;
          })
      ),
    });
    const promise = showPublishDialog(deps);
    await flush();

    click('export-bundle');
    closePublishDialog();
    await expect(promise).resolves.toBe(false);

    resolveInvoke({ success: true, outputPath: '/late.html', warnings: [], assetsInlined: 1 });
    await flush();
    await flush();

    expect(isPublishDialogOpen()).toBe(false);
    expect(statusText()).not.toContain('/late.html');
    expect(deps.notify).not.toHaveBeenCalled();
  });

  test('notifications never contain the Gist token', async () => {
    const deps = makeDeps(BASE_DOC, {
      invoke: jest.fn().mockResolvedValue({
        success: false,
        error: 'bad token ghp_notify_secret',
      }),
    });
    const { promise } = await open(deps);
    setValue('gist-token', 'ghp_notify_secret');

    click('publish-gist');
    await flush();
    await flush();

    for (const call of deps.notify.mock.calls) {
      expect(JSON.stringify(call)).not.toContain('ghp_notify_secret');
    }
    expect(statusText()).not.toContain('ghp_notify_secret');
    expect(q('gist-token').value).toBe('');

    closePublishDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('reopening while open resolves the previous promise and starts a fresh session', async () => {
    const firstDeps = makeDeps({ ...BASE_DOC, title: 'First' });
    const firstPromise = showPublishDialog(firstDeps);
    await flush();

    const secondDeps = makeDeps({ ...BASE_DOC, title: 'Second' });
    const secondPromise = showPublishDialog(secondDeps);
    await flush();
    await flush();

    await expect(firstPromise).resolves.toBe(false);
    expect(isPublishDialogOpen()).toBe(true);
    expect(q('title').value).toBe('Second');

    closePublishDialog();
    await expect(secondPromise).resolves.toBe(false);
  });

  test('has no forbidden implementation markers and does not persist the token', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../src/renderer/publish-dialog.js'),
      'utf8'
    );
    expect(source).not.toMatch(/\b(TODO|FIXME|XXX|HACK)\b/);
    expect(source.toLowerCase()).not.toContain('not implemented');
    expect(source.toLowerCase()).not.toContain('coming soon');
    expect(source.toLowerCase()).not.toContain('for now');
    expect(source.toLowerCase()).not.toContain('in a real app');
    expect(source.toLowerCase()).not.toContain('mock data');
    expect(source.toLowerCase()).not.toContain('hardcoded for demo');
    expect(source).not.toMatch(/\bstub\b/i);
    expect(source).not.toMatch(/localStorage|sessionStorage/);
    expect(source).not.toMatch(/console\.(log|debug|info|warn|error)/);
  });
});

function depsNotifyCalls(deps) {
  return deps.notify.mock.calls;
}

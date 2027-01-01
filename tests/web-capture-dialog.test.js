/** @jest-environment jsdom */

require('../src/utils/ModalManager');
window.Lucide = { createIcons: jest.fn() };

const {
  showWebCaptureDialog,
  closeWebCaptureDialog,
  isWebCaptureDialogOpen,
} = require('../src/renderer/web-capture-dialog');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function dialogEl() {
  return document.getElementById('web-capture-dialog');
}

describe('Web Capture dialog', () => {
  afterEach(() => {
    closeWebCaptureDialog();
    document.body.innerHTML = '';
    document.body.style.overflow = '';
  });

  test('opens with modal attributes and URL focus', () => {
    showWebCaptureDialog({ invoke: jest.fn(), insertMarkdown: jest.fn(), notify: jest.fn() });
    const el = dialogEl();
    expect(isWebCaptureDialogOpen()).toBe(true);
    expect(el.getAttribute('role')).toBe('dialog');
    expect(el.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(el.querySelector('#web-capture-url'));
  });

  test('captures a URL, previews the Markdown, and inserts it into a new tab', async () => {
    const invoke = jest.fn().mockResolvedValue({
      success: true,
      title: 'Example Article',
      siteName: 'Example',
      capturedAt: '2027-01-01T17:00:00+05:30',
      markdown: 'Body text.',
      document: '---\ntitle: "Example Article"\n---\n\n# Example Article\n\nBody text.',
    });
    const insertMarkdown = jest.fn();
    const notify = jest.fn();
    showWebCaptureDialog({ invoke, insertMarkdown, notify });
    const el = dialogEl();
    el.querySelector('#web-capture-url').value = 'https://example.com/article';
    el.querySelector('#web-capture-run').click();
    await flush();

    expect(invoke).toHaveBeenCalledWith('web-capture:url', {
      url: 'https://example.com/article',
    });
    expect(el.querySelector('#web-capture-preview-wrap').classList.contains('hidden')).toBe(false);
    expect(el.querySelector('#web-capture-preview').textContent).toContain('# Example Article');
    expect(el.querySelector('#web-capture-meta').textContent).toContain('Title: Example Article');
    expect(el.querySelector('#web-capture-meta').textContent).toContain('Site: Example');
    expect(el.querySelector('#web-capture-status').textContent).toMatch(/Page captured/);
    expect(el.querySelector('#web-capture-insert').disabled).toBe(false);

    el.querySelector('#web-capture-insert').click();
    expect(insertMarkdown).toHaveBeenCalledWith(
      expect.stringContaining('Body text.'),
      'Example Article'
    );
    expect(notify).toHaveBeenCalledWith('Captured Markdown inserted into a new tab.', 'success');
    expect(isWebCaptureDialogOpen()).toBe(false);
  });

  test('rejects invalid URLs without invoking IPC', async () => {
    const invoke = jest.fn();
    showWebCaptureDialog({ invoke, insertMarkdown: jest.fn() });
    const el = dialogEl();
    el.querySelector('#web-capture-url').value = 'ftp://example.com/file';
    el.querySelector('#web-capture-run').click();
    await flush();
    expect(invoke).not.toHaveBeenCalled();
    expect(el.querySelector('#web-capture-status').textContent).toMatch(/valid http/i);
    expect(
      el.querySelector('#web-capture-status').classList.contains('web-capture-status--error')
    ).toBe(true);
  });

  test('shows capture failures from the main process', async () => {
    const invoke = jest.fn().mockResolvedValue({
      success: false,
      error: 'Could not fetch the page (HTTP 404).',
    });
    showWebCaptureDialog({ invoke, insertMarkdown: jest.fn() });
    const el = dialogEl();
    el.querySelector('#web-capture-url').value = 'https://example.com/missing';
    el.querySelector('#web-capture-run').click();
    await flush();
    expect(el.querySelector('#web-capture-status').textContent).toBe(
      'Could not fetch the page (HTTP 404).'
    );
    expect(el.querySelector('#web-capture-insert').disabled).toBe(true);
    expect(el.querySelector('#web-capture-preview-wrap').classList.contains('hidden')).toBe(true);
  });

  test('submits on Enter in the URL field', async () => {
    const invoke = jest.fn().mockResolvedValue({
      success: true,
      title: '',
      document: '# Captured\n\nText',
    });
    showWebCaptureDialog({ invoke, insertMarkdown: jest.fn() });
    const el = dialogEl();
    const input = el.querySelector('#web-capture-url');
    input.value = 'https://example.com';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test('imports browser bookmarks and inserts the grouped list', async () => {
    const invoke = jest.fn().mockImplementation((channel) => {
      if (channel === 'web-capture:import-bookmarks') {
        return Promise.resolve({
          success: true,
          count: 2,
          fileName: 'bookmarks.html',
          markdown: '# Imported bookmarks\n\n- [A](https://example.com/a)',
        });
      }
      return Promise.resolve({});
    });
    const insertMarkdown = jest.fn();
    showWebCaptureDialog({ invoke, insertMarkdown });
    const el = dialogEl();
    el.querySelector('#web-capture-import').click();
    await flush();
    expect(invoke).toHaveBeenCalledWith('web-capture:import-bookmarks');
    expect(el.querySelector('#web-capture-meta').textContent).toContain('2 bookmark(s)');
    expect(el.querySelector('#web-capture-preview').textContent).toContain(
      '[A](https://example.com/a)'
    );
    el.querySelector('#web-capture-insert').click();
    expect(insertMarkdown).toHaveBeenCalledWith(
      expect.stringContaining('Imported bookmarks'),
      'Imported bookmarks'
    );
  });

  test('cancelled bookmark import leaves the dialog quiet', async () => {
    const invoke = jest.fn().mockResolvedValue({ canceled: true });
    showWebCaptureDialog({ invoke, insertMarkdown: jest.fn() });
    const el = dialogEl();
    el.querySelector('#web-capture-import').click();
    await flush();
    expect(el.querySelector('#web-capture-status').textContent).toBe('');
    expect(el.querySelector('#web-capture-insert').disabled).toBe(true);
  });
});

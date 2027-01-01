/**
 * VSDX multi-page chooser helpers for the sandboxed flowchart editor.
 * The editor modules are ESM, so they load with a dynamic import under Jest's
 * experimental VM modules (jsdom environment for the modal interactions).
 */
const fs = require('fs');
const path = require('path');

describe('vsdx page chooser', () => {
  let chooserModule;

  beforeAll(async () => {
    chooserModule = await import('../src/flowchart-editor/vsdx-page-chooser.js');
  });

  function mountChooser() {
    document.body.innerHTML =
      '<button id="import">Import</button>' +
      '<div id="overlay" hidden></div>' +
      '<div id="modal" hidden>' +
      '<form id="form">' +
      '<select id="select"></select>' +
      '<button id="cancel" type="button">Cancel</button>' +
      '<button id="confirm" type="submit">Import</button>' +
      '</form></div>';
    const importButton = document.getElementById('import');
    const elements = {
      overlay: document.getElementById('overlay'),
      modal: document.getElementById('modal'),
      form: document.getElementById('form'),
      select: document.getElementById('select'),
      cancelButton: document.getElementById('cancel'),
    };
    importButton.focus();
    return { importButton, elements };
  }

  const PAGES = [
    { index: 0, name: 'Start Page' },
    { index: 1, name: 'Details' },
    { index: 2, name: '' },
  ];

  test('buildPageChooserOptions lists names with fallbacks and selects the first page', () => {
    const { elements } = mountChooser();
    chooserModule.buildPageChooserOptions(elements.select, PAGES);
    const options = Array.from(elements.select.options);
    expect(options.map((option) => option.value)).toEqual(['0', '1', '2']);
    expect(options.map((option) => option.textContent)).toEqual([
      'Start Page',
      'Details',
      'Page 3',
    ]);
    expect(elements.select.selectedIndex).toBe(0);
  });

  test('shows the modal, focuses the select and resolves the chosen index on submit', async () => {
    const { importButton, elements } = mountChooser();
    const chooser = chooserModule.openVsdxPageChooser(PAGES, elements);

    expect(elements.modal.hidden).toBe(false);
    expect(elements.overlay.hidden).toBe(false);
    expect(document.activeElement).toBe(elements.select);

    elements.select.value = '1';
    elements.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await expect(chooser.promise).resolves.toBe(1);
    expect(elements.modal.hidden).toBe(true);
    expect(elements.overlay.hidden).toBe(true);
    expect(elements.select.options).toHaveLength(0);
    expect(elements.select.selectedIndex).toBe(-1);
    expect(document.activeElement).toBe(importButton);
  });

  test('Enter on the select confirms the selection; Enter on a button is left alone', async () => {
    const { elements } = mountChooser();
    const chooser = chooserModule.openVsdxPageChooser(PAGES, elements);

    elements.select.value = '1';
    elements.select.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );
    await expect(chooser.promise).resolves.toBe(1);

    const second = chooserModule.openVsdxPageChooser(PAGES, elements);
    let resolved = false;
    second.promise.then(() => {
      resolved = true;
    });
    elements.cancelButton.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );
    await Promise.resolve();
    expect(resolved).toBe(false);
    second.cancel();
    await expect(second.promise).resolves.toBeNull();
  });

  test('cancel button, overlay click and cancel() all resolve null and reset', async () => {
    for (const mode of ['button', 'overlay', 'cancel']) {
      const { importButton, elements } = mountChooser();
      const chooser = chooserModule.openVsdxPageChooser(PAGES, elements);
      if (mode === 'button') elements.cancelButton.click();
      else if (mode === 'overlay') elements.overlay.click();
      else chooser.cancel();

      await expect(chooser.promise).resolves.toBeNull();
      expect(elements.modal.hidden).toBe(true);
      expect(elements.overlay.hidden).toBe(true);
      expect(elements.select.options).toHaveLength(0);
      expect(document.activeElement).toBe(importButton);
    }
  });

  test('resolves null when the chooser DOM is unavailable', async () => {
    const chooser = chooserModule.openVsdxPageChooser(PAGES, {});
    await expect(chooser.promise).resolves.toBeNull();
    chooser.cancel();
  });

  test('flowchart generator HTML wires the hidden accessible page chooser', () => {
    const html = fs.readFileSync(path.join(__dirname, '../src/flowchart-generator.html'), 'utf8');
    for (const id of [
      'fc-page-overlay',
      'fc-page-modal',
      'fc-page-form',
      'fc-page-select',
      'fc-page-cancel',
      'fc-page-confirm',
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toMatch(/<div[^>]*id="fc-page-overlay"[^>]*hidden/);
    const modalTag = html.match(/<div[^>]*id="fc-page-modal"[^>]*>/);
    expect(modalTag).not.toBeNull();
    expect(modalTag[0]).toContain('role="dialog"');
    expect(modalTag[0]).toContain('aria-modal="true"');
    expect(modalTag[0]).toContain('aria-labelledby="fc-page-modal-title"');
    expect(modalTag[0]).toContain('hidden');
    expect(html).toContain('for="fc-page-select"');
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
  });
});

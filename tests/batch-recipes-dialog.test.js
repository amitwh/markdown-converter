/**
 * Tests for the Batch Conversion Recipes dialog UI (v5 M4.7).
 * Exercises the recipe dropdown / apply / save / delete flows against a jsdom
 * replica of the #batch-dialog markup, with the electron IPC surface mocked —
 * following tests/export-presets-dialog.test.js.
 */

jest.mock('electron', () => ({
  ipcRenderer: {
    invoke: jest.fn(),
    send: jest.fn(),
    on: jest.fn(),
    once: jest.fn(),
    removeAllListeners: jest.fn(),
  },
}));

const { ipcRenderer } = require('electron');
const { initBatchRecipes, refreshBatchRecipes } = require('../src/renderer/batch-recipes');

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

/**
 * Minimal replica of the #batch-dialog markup in src/index.html — only the
 * elements the batch recipes module reads or writes.
 */
function buildDialogFixture() {
  document.body.innerHTML = `
    <div id="batch-dialog" class="modal">
      <div class="export-section batch-recipes">
        <label for="batch-recipe-select">Batch Recipe:</label>
        <div class="preset-controls">
          <select id="batch-recipe-select">
            <option value="">Custom / no recipe</option>
          </select>
          <button id="save-batch-recipe-btn" type="button">Save recipe</button>
          <button id="delete-batch-recipe-btn" type="button" disabled>Delete</button>
        </div>
      </div>
      <input type="text" id="batch-input-folder" />
      <input type="text" id="batch-output-folder" />
      <select id="batch-format">
        <option value="html">HTML</option>
        <option value="pdf">PDF</option>
        <option value="docx">DOCX</option>
      </select>
      <input type="checkbox" id="batch-include-subfolders" checked />
    </div>`;
}

const pdfRecipe = {
  id: 'batch-pdf1',
  name: 'PDF report',
  format: 'pdf',
  inputFolder: '/in',
  outputFolder: '/out',
  includeSubfolders: false,
  options: { toc: true, tocDepth: 4, metadata: { title: 'Report' } },
  createdAt: 1000,
  updatedAt: 2000,
};

const htmlRecipe = {
  id: 'batch-html1',
  name: 'Quick HTML',
  format: 'html',
  includeSubfolders: true,
  options: { toc: false },
  createdAt: 500,
  updatedAt: 1500,
};

function select(recipeId) {
  const selectEl = document.getElementById('batch-recipe-select');
  selectEl.value = recipeId;
  selectEl.dispatchEvent(new Event('change'));
}

function optionValues() {
  return Array.from(document.querySelectorAll('#batch-recipe-select option')).map((o) => o.value);
}

function promptDialog() {
  return document.querySelector('.modal-content.small')?.closest('.modal') || null;
}

function submitPrompt(value) {
  const modal = promptDialog();
  if (!modal) throw new Error('prompt dialog is not open');
  modal.querySelector('.modal-body input').value = value;
  modal.querySelector('.modal-footer .btn-primary').click();
}

function cancelPrompt() {
  const modal = promptDialog();
  if (!modal) throw new Error('prompt dialog is not open');
  modal.querySelector('.modal-footer .btn-secondary').click();
}

describe('Batch recipes dialog', () => {
  let notify;
  let getOptions;
  let setOptions;
  let currentOptions;

  function mockLoad(recipes) {
    ipcRenderer.invoke.mockImplementation((channel) => {
      if (channel === 'get-batch-recipes') return Promise.resolve(recipes);
      return Promise.resolve(recipes);
    });
  }

  async function initWith(recipes, options = {}) {
    mockLoad(recipes);
    await initBatchRecipes({ notify, getOptions, setOptions, ...options });
    await flush();
  }

  beforeEach(() => {
    buildDialogFixture();
    ipcRenderer.invoke.mockReset();
    notify = jest.fn();
    currentOptions = { toc: false, template: 'default' };
    getOptions = jest.fn(() => currentOptions);
    setOptions = jest.fn((options) => {
      currentOptions = options;
    });
  });

  describe('loading recipes', () => {
    it('loads recipes via get-batch-recipes and populates the dropdown after the custom option', async () => {
      await initWith([pdfRecipe, htmlRecipe]);

      expect(ipcRenderer.invoke).toHaveBeenCalledWith('get-batch-recipes');
      expect(optionValues()).toEqual(['', 'batch-pdf1', 'batch-html1']);
      const labels = Array.from(document.querySelectorAll('#batch-recipe-select option')).map(
        (o) => o.textContent
      );
      expect(labels).toEqual(['Custom / no recipe', 'PDF report', 'Quick HTML']);
      expect(document.getElementById('batch-recipe-select').value).toBe('');
      expect(document.getElementById('delete-batch-recipe-btn').disabled).toBe(true);
    });

    it('shows just the custom option when there are no saved recipes', async () => {
      await initWith([]);
      expect(optionValues()).toEqual(['']);
      expect(document.getElementById('delete-batch-recipe-btn').disabled).toBe(true);
    });

    it('survives a rejected get-batch-recipes call and warns instead of throwing', async () => {
      ipcRenderer.invoke.mockRejectedValue(new Error('disk'));
      await initBatchRecipes({ notify, getOptions, setOptions });
      await flush();

      expect(optionValues()).toEqual(['']);
      expect(document.getElementById('delete-batch-recipe-btn').disabled).toBe(true);
      expect(notify).toHaveBeenCalledWith('Failed to load batch recipes.', 'warning');
    });

    it('is a safe no-op when the batch dialog markup is missing', async () => {
      document.body.innerHTML = '';
      await expect(initBatchRecipes({ notify, getOptions, setOptions })).resolves.toEqual([]);
      await expect(refreshBatchRecipes()).resolves.toEqual([]);
      expect(ipcRenderer.invoke).not.toHaveBeenCalled();
    });
  });

  describe('selecting a recipe', () => {
    it('applies format, folders and subfolder checkbox, and sets advanced options', async () => {
      await initWith([pdfRecipe]);

      select('batch-pdf1');

      expect(document.getElementById('batch-format').value).toBe('pdf');
      expect(document.getElementById('batch-input-folder').value).toBe('/in');
      expect(document.getElementById('batch-output-folder').value).toBe('/out');
      expect(document.getElementById('batch-include-subfolders').checked).toBe(false);
      expect(setOptions).toHaveBeenCalledWith(pdfRecipe.options);
      expect(currentOptions).toEqual(pdfRecipe.options);
      expect(document.getElementById('delete-batch-recipe-btn').disabled).toBe(false);
    });

    it('dispatches input/change events so existing batch form validation re-runs', async () => {
      await initWith([pdfRecipe]);
      const inputListener = jest.fn();
      const outputListener = jest.fn();
      const formatListener = jest.fn();
      const subfolderListener = jest.fn();
      document.getElementById('batch-input-folder').addEventListener('input', inputListener);
      document.getElementById('batch-output-folder').addEventListener('input', outputListener);
      document.getElementById('batch-format').addEventListener('change', formatListener);
      document
        .getElementById('batch-include-subfolders')
        .addEventListener('change', subfolderListener);

      select('batch-pdf1');

      expect(inputListener).toHaveBeenCalled();
      expect(outputListener).toHaveBeenCalled();
      expect(formatListener).toHaveBeenCalled();
      expect(subfolderListener).toHaveBeenCalled();
    });

    it('clears stale folders and defaults the checkbox on when the recipe has none', async () => {
      await initWith([htmlRecipe]);
      document.getElementById('batch-input-folder').value = '/stale-in';
      document.getElementById('batch-output-folder').value = '/stale-out';
      document.getElementById('batch-include-subfolders').checked = false;

      select('batch-html1');

      expect(document.getElementById('batch-input-folder').value).toBe('');
      expect(document.getElementById('batch-output-folder').value).toBe('');
      expect(document.getElementById('batch-include-subfolders').checked).toBe(true);
      expect(setOptions).toHaveBeenCalledWith(htmlRecipe.options);
    });

    it('leaves the format untouched when the recipe format is not in the dropdown', async () => {
      await initWith([{ ...htmlRecipe, format: 'unknown-format' }]);
      document.getElementById('batch-format').value = 'docx';

      select('batch-html1');

      expect(document.getElementById('batch-format').value).toBe('docx');
    });

    it('resets the selection to custom without overwriting fields when "Custom" is chosen', async () => {
      await initWith([pdfRecipe]);
      select('batch-pdf1');
      setOptions.mockClear();

      select('');

      expect(document.getElementById('delete-batch-recipe-btn').disabled).toBe(true);
      expect(setOptions).not.toHaveBeenCalled();
      expect(document.getElementById('batch-format').value).toBe('pdf');
      expect(document.getElementById('batch-input-folder').value).toBe('/in');
    });
  });

  describe('saving the current settings as a recipe', () => {
    it('prompts for a name and invokes save-batch-recipe with the current dialog values', async () => {
      await initWith([]);
      document.getElementById('batch-format').value = 'docx';
      document.getElementById('batch-input-folder').value = '/source';
      document.getElementById('batch-output-folder').value = '/target';
      document.getElementById('batch-include-subfolders').checked = false;
      currentOptions = { toc: true, metadata: { title: 'Batch' } };

      document.getElementById('save-batch-recipe-btn').click();
      expect(promptDialog()).not.toBeNull();
      const defaultInput = promptDialog().querySelector('.modal-body input');
      expect(defaultInput.value).toBe('My Batch Recipe');
      submitPrompt('  Monthly DOCX  ');
      await flush();

      expect(ipcRenderer.invoke).toHaveBeenCalledWith(
        'save-batch-recipe',
        expect.objectContaining({
          name: 'Monthly DOCX',
          format: 'docx',
          inputFolder: '/source',
          outputFolder: '/target',
          includeSubfolders: false,
          options: { toc: true, metadata: { title: 'Batch' } },
        })
      );
      const saved = ipcRenderer.invoke.mock.calls.find((c) => c[0] === 'save-batch-recipe')[1];
      expect(saved.id).toMatch(/^batch-/);
      expect(saved.options).not.toBe(currentOptions);
      expect(notify).toHaveBeenCalledWith('Recipe "Monthly DOCX" saved.', 'success');
    });

    it('omits blank folders from the saved payload', async () => {
      await initWith([]);
      document.getElementById('batch-format').value = 'html';

      document.getElementById('save-batch-recipe-btn').click();
      submitPrompt('No folders');
      await flush();

      const saved = ipcRenderer.invoke.mock.calls.find((c) => c[0] === 'save-batch-recipe')[1];
      expect(saved).not.toHaveProperty('inputFolder');
      expect(saved).not.toHaveProperty('outputFolder');
    });

    it('reuses the selected recipe id and default name so saving overwrites it', async () => {
      await initWith([pdfRecipe]);
      select('batch-pdf1');

      document.getElementById('save-batch-recipe-btn').click();
      expect(promptDialog().querySelector('.modal-body input').value).toBe('PDF report');
      submitPrompt('PDF report v2');
      await flush();

      const saved = ipcRenderer.invoke.mock.calls.find((c) => c[0] === 'save-batch-recipe')[1];
      expect(saved.id).toBe('batch-pdf1');
      expect(saved.name).toBe('PDF report v2');
    });

    it('re-renders the dropdown from the saved list and selects the saved recipe', async () => {
      ipcRenderer.invoke.mockImplementation((channel, payload) => {
        if (channel === 'get-batch-recipes') return Promise.resolve([]);
        return Promise.resolve([{ ...payload, createdAt: 1, updatedAt: 2 }]);
      });
      await initBatchRecipes({ notify, getOptions, setOptions });
      await flush();

      document.getElementById('save-batch-recipe-btn').click();
      submitPrompt('Saved Recipe');
      await flush();

      const saved = ipcRenderer.invoke.mock.calls.find((c) => c[0] === 'save-batch-recipe')[1];
      expect(optionValues()).toEqual(['', saved.id]);
      expect(document.getElementById('batch-recipe-select').value).toBe(saved.id);
      expect(document.getElementById('delete-batch-recipe-btn').disabled).toBe(false);
    });

    it('does nothing when the user cancels the name prompt', async () => {
      await initWith([]);

      document.getElementById('save-batch-recipe-btn').click();
      cancelPrompt();
      await flush();

      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(1); // only the initial get
      expect(notify).not.toHaveBeenCalled();
    });

    it('warns and skips the save when the name is empty', async () => {
      await initWith([]);

      document.getElementById('save-batch-recipe-btn').click();
      submitPrompt('   ');
      await flush();

      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledWith('Recipe name cannot be empty.', 'warning');
    });

    it('warns without throwing when the save IPC call rejects', async () => {
      ipcRenderer.invoke.mockImplementation((channel) =>
        channel === 'get-batch-recipes'
          ? Promise.resolve([pdfRecipe])
          : Promise.reject(new Error('disk'))
      );
      await initBatchRecipes({ notify, getOptions, setOptions });
      await flush();

      document.getElementById('save-batch-recipe-btn').click();
      submitPrompt('Will fail');
      await flush();

      expect(notify).toHaveBeenCalledWith(
        'Failed to save batch recipe. Please try again.',
        'warning'
      );
      expect(optionValues()).toEqual(['', 'batch-pdf1']);
    });
  });

  describe('deleting a recipe', () => {
    it('asks for confirmation and invokes delete-batch-recipe with the selected id', async () => {
      await initWith([pdfRecipe, htmlRecipe]);
      select('batch-pdf1');
      ipcRenderer.invoke.mockImplementation((channel) =>
        channel === 'delete-batch-recipe'
          ? Promise.resolve([htmlRecipe])
          : Promise.resolve([pdfRecipe, htmlRecipe])
      );

      document.getElementById('delete-batch-recipe-btn').click();
      const dialog = document.querySelector('.modal.open');
      expect(dialog).not.toBeNull();
      expect(dialog.querySelector('.confirm-dialog-message').textContent).toContain('PDF report');
      dialog.querySelector('.modal-footer .btn-primary').click();
      await flush();

      expect(ipcRenderer.invoke).toHaveBeenCalledWith('delete-batch-recipe', 'batch-pdf1');
      expect(optionValues()).toEqual(['', 'batch-html1']);
      expect(document.getElementById('batch-recipe-select').value).toBe('');
      expect(document.getElementById('delete-batch-recipe-btn').disabled).toBe(true);
      expect(notify).toHaveBeenCalledWith('Recipe "PDF report" deleted.', 'success');
    });

    it('does not invoke delete when the user cancels the confirmation', async () => {
      await initWith([pdfRecipe]);
      select('batch-pdf1');

      document.getElementById('delete-batch-recipe-btn').click();
      document.querySelector('.modal.open .modal-footer .btn-secondary').click();
      await flush();

      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(1); // only the initial get
      expect(optionValues()).toEqual(['', 'batch-pdf1']);
      expect(document.getElementById('batch-recipe-select').value).toBe('batch-pdf1');
      expect(notify).not.toHaveBeenCalled();
    });

    it('does nothing when no recipe is selected', async () => {
      await initWith([pdfRecipe]);

      document.getElementById('delete-batch-recipe-btn').click();
      await flush();

      expect(document.querySelector('.modal.open')).toBeNull();
      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(1);
    });

    it('warns without throwing when the delete IPC call rejects', async () => {
      await initWith([pdfRecipe]);
      select('batch-pdf1');
      ipcRenderer.invoke.mockImplementation((channel) =>
        channel === 'delete-batch-recipe' ? Promise.reject(new Error('disk')) : Promise.resolve([])
      );

      document.getElementById('delete-batch-recipe-btn').click();
      document.querySelector('.modal.open .modal-footer .btn-primary').click();
      await flush();

      expect(notify).toHaveBeenCalledWith(
        'Failed to delete batch recipe. Please try again.',
        'warning'
      );
      expect(optionValues()).toEqual(['', 'batch-pdf1']);
      expect(document.getElementById('batch-recipe-select').value).toBe('batch-pdf1');
    });
  });

  describe('refreshBatchRecipes selection handling', () => {
    it('keeps the selection when the selected recipe still exists', async () => {
      await initWith([pdfRecipe, htmlRecipe]);
      select('batch-pdf1');
      mockLoad([pdfRecipe, htmlRecipe]);

      await refreshBatchRecipes();
      await flush();

      expect(document.getElementById('batch-recipe-select').value).toBe('batch-pdf1');
      expect(document.getElementById('delete-batch-recipe-btn').disabled).toBe(false);
    });

    it('clears the selection when the selected recipe disappears', async () => {
      await initWith([pdfRecipe, htmlRecipe]);
      select('batch-pdf1');
      mockLoad([htmlRecipe]);

      await refreshBatchRecipes();
      await flush();

      expect(document.getElementById('batch-recipe-select').value).toBe('');
      expect(document.getElementById('delete-batch-recipe-btn').disabled).toBe(true);
    });

    it('resets the selection when preserveSelection is false', async () => {
      await initWith([pdfRecipe]);
      select('batch-pdf1');
      mockLoad([pdfRecipe]);

      await refreshBatchRecipes({ preserveSelection: false });
      await flush();

      expect(document.getElementById('batch-recipe-select').value).toBe('');
      expect(document.getElementById('delete-batch-recipe-btn').disabled).toBe(true);
    });
  });
});

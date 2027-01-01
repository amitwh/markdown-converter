/**
 * Batch Conversion Recipes UI (v5 M4.7).
 *
 * Recipe dropdown + save/delete controls for the Batch Convert dialog
 * (#batch-dialog in src/index.html). Recipes are owned by the main process and
 * persisted in settings.json (`batchRecipes` key) through three invoke
 * channels — get-batch-recipes / save-batch-recipe / delete-batch-recipe — so
 * they survive restarts like every other app setting.
 *
 * Construction mirrors src/renderer/export-presets.js: the raw `ipcRenderer`
 * invoke surface (nodeIntegration is enabled for this renderer) and the CAMS2
 * prompt/confirm dialogs from ./prompt-dialog. Every DOM access is guarded —
 * the module must stay inert when the batch dialog markup is absent.
 *
 * Advanced batch options live in renderer.js (`currentBatchOptions`, captured
 * from the export dialog's `batch-options` mode). The renderer injects
 * `getOptions`/`setOptions` hooks via initBatchRecipes(); without hooks the
 * module falls back to `window.__batchOptions`.
 */

const { ipcRenderer } = require('electron');
const { showPromptDialog, showConfirmDialog } = require('./prompt-dialog');

const CUSTOM_RECIPE_LABEL = 'Custom / no recipe';
const DEFAULT_RECIPE_NAME = 'My Batch Recipe';

let currentRecipes = [];
let selectedRecipeId = null;
let notify = (message, type) => console.warn(`Batch recipes (${type}): ${message}`);
let getBatchOptions = () => (typeof window !== 'undefined' ? window.__batchOptions : null);
let setBatchOptions = (options) => {
  if (typeof window !== 'undefined') window.__batchOptions = options;
};

// ============================================
// DOM helpers (all element access is guarded)
// ============================================

function elementById(id) {
  return document.getElementById(id);
}

function valueOf(id) {
  const el = elementById(id);
  return el ? el.value : '';
}

function isChecked(id) {
  const el = elementById(id);
  return !!(el && el.checked);
}

function cloneOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return {};
  try {
    return JSON.parse(JSON.stringify(options));
  } catch {
    return {};
  }
}

function readCurrentOptions() {
  try {
    return cloneOptions(typeof getBatchOptions === 'function' ? getBatchOptions() : null);
  } catch (error) {
    console.error('Failed to read batch options:', error);
    return {};
  }
}

function createRecipeId() {
  return `batch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// ============================================
// Capture / apply helpers
// ============================================

/**
 * Snapshot the batch dialog's fields into a recipe payload.
 * @param {Object|null} selected recipe being overwritten, if any
 * @returns {Object} recipe payload ready for save-batch-recipe
 */
function captureRecipeFromDialog(selected) {
  const recipe = {
    id: selected ? selected.id : createRecipeId(),
    name: '',
    format: valueOf('batch-format') || 'html',
    includeSubfolders: elementById('batch-include-subfolders')
      ? isChecked('batch-include-subfolders')
      : true,
    options: readCurrentOptions(),
  };
  const inputFolder = valueOf('batch-input-folder').trim();
  const outputFolder = valueOf('batch-output-folder').trim();
  if (inputFolder) recipe.inputFolder = inputFolder;
  if (outputFolder) recipe.outputFolder = outputFolder;
  return recipe;
}

/**
 * Apply a recipe to the batch dialog fields and advanced options, dispatching
 * input/change events so the renderer's existing form validation re-runs.
 * @param {Object} recipe recipe to apply
 */
function applyRecipeToDialog(recipe) {
  const formatSelect = elementById('batch-format');
  if (formatSelect) {
    const format = typeof recipe.format === 'string' ? recipe.format : 'html';
    const hasOption = Array.from(formatSelect.options).some((option) => option.value === format);
    if (hasOption) formatSelect.value = format;
    formatSelect.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const inputFolder = elementById('batch-input-folder');
  if (inputFolder) {
    inputFolder.value = typeof recipe.inputFolder === 'string' ? recipe.inputFolder : '';
    inputFolder.dispatchEvent(new Event('input', { bubbles: true }));
    inputFolder.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const outputFolder = elementById('batch-output-folder');
  if (outputFolder) {
    outputFolder.value = typeof recipe.outputFolder === 'string' ? recipe.outputFolder : '';
    outputFolder.dispatchEvent(new Event('input', { bubbles: true }));
    outputFolder.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const subfolders = elementById('batch-include-subfolders');
  if (subfolders) {
    subfolders.checked = recipe.includeSubfolders !== false;
    subfolders.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const options = cloneOptions(recipe.options);
  try {
    if (typeof setBatchOptions === 'function') setBatchOptions(options);
  } catch (error) {
    console.error('Failed to apply batch recipe options:', error);
  }
}

// ============================================
// Dropdown rendering + selection
// ============================================

function updateDeleteButton() {
  const deleteButton = elementById('delete-batch-recipe-btn');
  if (deleteButton) deleteButton.disabled = !selectedRecipeId;
}

function renderRecipes() {
  if (!currentRecipes.some((recipe) => recipe.id === selectedRecipeId)) {
    selectedRecipeId = null;
  }

  const select = elementById('batch-recipe-select');
  if (select) {
    select.replaceChildren();
    const custom = document.createElement('option');
    custom.value = '';
    custom.textContent = CUSTOM_RECIPE_LABEL;
    select.appendChild(custom);
    currentRecipes.forEach((recipe) => {
      const option = document.createElement('option');
      option.value = recipe.id;
      option.textContent = recipe.name;
      select.appendChild(option);
    });
    select.value = selectedRecipeId || '';
  }

  updateDeleteButton();
}

function handleRecipeSelection() {
  const select = elementById('batch-recipe-select');
  const recipeId = select ? select.value : '';
  if (!recipeId) {
    selectedRecipeId = null;
    updateDeleteButton();
    return;
  }
  const recipe = currentRecipes.find((candidate) => candidate.id === recipeId);
  if (!recipe) {
    selectedRecipeId = null;
    if (select) select.value = '';
    updateDeleteButton();
    return;
  }
  selectedRecipeId = recipe.id;
  applyRecipeToDialog(recipe);
  updateDeleteButton();
}

// ============================================
// IPC-backed recipe operations
// ============================================

/**
 * Fetch recipes from the main process and repopulate the dropdown.
 * @param {{preserveSelection?: boolean}} options pass preserveSelection:false
 *   when the dialog is reset (e.g. opened fresh) so the dropdown returns to
 *   "Custom / no recipe"
 * @returns {Promise<Array<Object>>} the loaded recipes
 */
async function refreshBatchRecipes({ preserveSelection = true } = {}) {
  if (!preserveSelection) {
    selectedRecipeId = null;
    const selectEl = elementById('batch-recipe-select');
    if (selectEl) selectEl.value = '';
    updateDeleteButton();
  }
  if (!elementById('batch-recipe-select')) {
    currentRecipes = [];
    selectedRecipeId = null;
    updateDeleteButton();
    return [];
  }
  try {
    const recipes = await ipcRenderer.invoke('get-batch-recipes');
    currentRecipes = Array.isArray(recipes) ? recipes : [];
  } catch (error) {
    console.error('Failed to load batch recipes:', error);
    currentRecipes = [];
    notify('Failed to load batch recipes.', 'warning');
  }
  renderRecipes();
  return currentRecipes;
}

async function saveCurrentAsRecipe() {
  const selected = currentRecipes.find((recipe) => recipe.id === selectedRecipeId);
  const defaultName = selected ? selected.name : DEFAULT_RECIPE_NAME;
  const answer = await showPromptDialog({
    title: 'Save Batch Recipe',
    label: 'Recipe name',
    defaultValue: defaultName,
    confirmLabel: 'Save',
  });
  if (answer === null) return; // user cancelled the prompt
  const name = typeof answer === 'string' ? answer.trim() : '';
  if (!name) {
    notify('Recipe name cannot be empty.', 'warning');
    return;
  }

  // A selected recipe is overwritten (same id); otherwise a new id is minted.
  // The main process re-validates and remains the source of truth.
  const recipe = captureRecipeFromDialog(selected);
  recipe.name = name;
  try {
    const recipes = await ipcRenderer.invoke('save-batch-recipe', recipe);
    currentRecipes = Array.isArray(recipes) ? recipes : currentRecipes;
    selectedRecipeId = recipe.id;
    if (!currentRecipes.some((candidate) => candidate.id === selectedRecipeId)) {
      const byName = currentRecipes.filter((candidate) => candidate.name === name).pop();
      selectedRecipeId = byName ? byName.id : null;
    }
    renderRecipes();
    notify(`Recipe "${name}" saved.`, 'success');
  } catch (error) {
    console.error('Failed to save batch recipe:', error);
    notify('Failed to save batch recipe. Please try again.', 'warning');
  }
}

async function deleteSelectedRecipe() {
  const recipe = currentRecipes.find((candidate) => candidate.id === selectedRecipeId);
  if (!recipe) return;
  const confirmed = await showConfirmDialog({
    title: 'Delete batch recipe?',
    message: `Are you sure you want to delete the batch recipe "${recipe.name}"?`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!confirmed) return;
  try {
    const recipes = await ipcRenderer.invoke('delete-batch-recipe', recipe.id);
    currentRecipes = Array.isArray(recipes) ? recipes : currentRecipes;
    if (selectedRecipeId === recipe.id) selectedRecipeId = null;
    renderRecipes();
    notify(`Recipe "${recipe.name}" deleted.`, 'success');
  } catch (error) {
    console.error('Failed to delete batch recipe:', error);
    notify('Failed to delete batch recipe. Please try again.', 'warning');
  }
}

// ============================================
// Initialization
// ============================================

/**
 * Wire the batch recipe controls. Call once after DOM ready.
 * @param {{notify?: Function, getOptions?: Function, setOptions?: Function}} options
 * @returns {Promise<Array<Object>>} resolves with the loaded recipes
 */
function initBatchRecipes(options = {}) {
  if (typeof options.notify === 'function') notify = options.notify;
  if (typeof options.getOptions === 'function') getBatchOptions = options.getOptions;
  if (typeof options.setOptions === 'function') setBatchOptions = options.setOptions;

  selectedRecipeId = null;
  const select = elementById('batch-recipe-select');
  const saveButton = elementById('save-batch-recipe-btn');
  const deleteButton = elementById('delete-batch-recipe-btn');
  if (select) select.addEventListener('change', handleRecipeSelection);
  if (saveButton) saveButton.addEventListener('click', saveCurrentAsRecipe);
  if (deleteButton) deleteButton.addEventListener('click', deleteSelectedRecipe);
  updateDeleteButton();
  if (!select) return Promise.resolve([]);
  return refreshBatchRecipes({ preserveSelection: false });
}

module.exports = { initBatchRecipes, refreshBatchRecipes };

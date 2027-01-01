'use strict';

/**
 * Batch conversion recipe persistence (v5 M4.7).
 *
 * Pure list operations over the `batchRecipes` array kept in the app's
 * settings.json store (the `store.get`/`store.set` helpers defined in
 * src/main.js). The store is injected so the logic is unit-testable with a
 * fake store (see tests/main/BatchRecipes.test.js); src/main.js wires these
 * functions to the get-batch-recipes / save-batch-recipe /
 * delete-batch-recipe invoke channels.
 *
 * Recipe shape:
 *   {
 *     id: string,                 // always `batch-...`
 *     name: string,               // trimmed, 1..120 chars
 *     format: string,             // output format id, defaults to 'html'
 *     inputFolder?: string,       // omitted when empty
 *     outputFolder?: string,      // omitted when empty
 *     includeSubfolders: boolean, // defaults to true
 *     options: Object,            // advanced export options snapshot
 *     createdAt: number,          // epoch ms
 *     updatedAt: number           // epoch ms; list is sorted desc by this
 *   }
 */

const RECIPES_KEY = 'batchRecipes';
const MAX_RECIPES = 100;
const MAX_NAME_LENGTH = 120;
const ID_PATTERN = /^batch-[a-z0-9][a-z0-9_-]*$/i;

function toTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function sortRecipes(recipes) {
  return recipes.slice().sort((a, b) => toTimestamp(b.updatedAt) - toTimestamp(a.updatedAt));
}

/**
 * Read the stored recipes, defensively skipping corrupt data, newest first.
 * @param {{get: Function, set: Function}} store settings store
 * @returns {Array<Object>} recipes sorted by updatedAt descending
 */
function loadRecipes(store) {
  const stored = store.get(RECIPES_KEY, []);
  if (!Array.isArray(stored)) return [];
  return sortRecipes(
    stored.filter(
      (recipe) =>
        recipe &&
        typeof recipe === 'object' &&
        typeof recipe.id === 'string' &&
        ID_PATTERN.test(recipe.id) &&
        typeof recipe.name === 'string'
    )
  );
}

/**
 * Validate, normalize, and upsert a recipe by id. A missing or non-conforming
 * id gets a newly generated `batch-...` id (insert); an existing id is
 * replaced (update) while keeping its original createdAt. The returned list
 * is persisted to the store and sorted by updatedAt descending.
 * @param {{get: Function, set: Function}} store settings store
 * @param {Object} recipe raw recipe payload
 * @returns {Array<Object>} the updated recipe list (also persisted)
 * @throws when the recipe is not an object, the name is empty, or the cap is hit
 */
function saveRecipe(store, recipe) {
  if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) {
    throw new Error('Recipe must be an object');
  }
  const name = typeof recipe.name === 'string' ? recipe.name.trim().slice(0, MAX_NAME_LENGTH) : '';
  if (!name) {
    throw new Error('Recipe name is required');
  }

  const recipes = loadRecipes(store);
  const incomingId = typeof recipe.id === 'string' ? recipe.id.trim() : '';
  const id = ID_PATTERN.test(incomingId) ? incomingId : createRecipeId();
  const existing = recipes.find((entry) => entry.id === id);
  const updatedAt = nextTimestamp(recipes);
  const createdAt = existing ? existing.createdAt || updatedAt : updatedAt;

  const entry = {
    id,
    name,
    format: normalizeFormat(recipe.format),
    includeSubfolders: recipe.includeSubfolders !== false,
    options: normalizeOptions(recipe.options),
    createdAt,
    updatedAt,
  };

  const inputFolder = normalizeFolder(recipe.inputFolder);
  if (inputFolder) entry.inputFolder = inputFolder;
  const outputFolder = normalizeFolder(recipe.outputFolder);
  if (outputFolder) entry.outputFolder = outputFolder;

  const others = recipes.filter((candidate) => candidate.id !== id);
  if (!existing && others.length >= MAX_RECIPES) {
    throw new Error(`Cannot store more than ${MAX_RECIPES} batch recipes`);
  }
  const next = sortRecipes([...others, entry]);
  store.set(RECIPES_KEY, next);
  return next;
}

/**
 * Remove the recipe with the given id (idempotent).
 * @param {{get: Function, set: Function}} store settings store
 * @param {string} recipeId
 * @returns {Array<Object>} the updated recipe list (also persisted)
 */
function deleteRecipe(store, recipeId) {
  const recipes = loadRecipes(store).filter((recipe) => recipe.id !== recipeId);
  store.set(RECIPES_KEY, recipes);
  return recipes;
}

function normalizeFormat(format) {
  return typeof format === 'string' && format.trim() ? format.trim() : 'html';
}

function normalizeFolder(folder) {
  return typeof folder === 'string' ? folder.trim() : '';
}

function normalizeOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return {};
  try {
    return JSON.parse(JSON.stringify(options));
  } catch {
    return {};
  }
}

function nextTimestamp(recipes) {
  const latest = recipes.reduce((max, recipe) => Math.max(max, toTimestamp(recipe.updatedAt)), 0);
  return Math.max(Date.now(), latest + 1);
}

function createRecipeId() {
  return `batch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

module.exports = {
  loadRecipes,
  saveRecipe,
  deleteRecipe,
  RECIPES_KEY,
  MAX_RECIPES,
  MAX_NAME_LENGTH,
};

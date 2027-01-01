/**
 * @jest-environment node
 *
 * Tests for the batch-conversion recipe persistence module (v5 M4.7).
 * Pure list logic over the settings store's `batchRecipes` array; the store is
 * injected, mirroring tests/main/ExportPresets.test.js.
 */

const BatchRecipes = require('../../src/main/BatchRecipes');

function createStore(initial = {}) {
  const data = { ...initial };
  return {
    get: (key, defaultValue) => (data[key] === undefined ? defaultValue : data[key]),
    set: (key, value) => {
      data[key] = value;
    },
    data,
  };
}

describe('BatchRecipes', () => {
  describe('loadRecipes', () => {
    test('returns an empty array when nothing is stored', () => {
      expect(BatchRecipes.loadRecipes(createStore())).toEqual([]);
    });

    test('returns stored recipes sorted by updatedAt descending', () => {
      const store = createStore({
        batchRecipes: [
          { id: 'batch-old', name: 'Old', format: 'html', updatedAt: 100 },
          { id: 'batch-new', name: 'New', format: 'pdf', updatedAt: 300 },
          { id: 'batch-mid', name: 'Mid', format: 'docx', updatedAt: 200 },
        ],
      });
      expect(BatchRecipes.loadRecipes(store).map((r) => r.id)).toEqual([
        'batch-new',
        'batch-mid',
        'batch-old',
      ]);
    });

    test('returns an empty array when the stored value is corrupt (not an array)', () => {
      expect(BatchRecipes.loadRecipes(createStore({ batchRecipes: 'garbage' }))).toEqual([]);
      expect(BatchRecipes.loadRecipes(createStore({ batchRecipes: { a: 1 } }))).toEqual([]);
    });

    test('drops malformed entries (missing fields or non-batch id) from the stored array', () => {
      const store = createStore({
        batchRecipes: [
          { id: 'batch-good', name: 'Good', format: 'pdf', updatedAt: 5 },
          { name: 'No id', updatedAt: 4 },
          { id: 'batch-no-name', updatedAt: 3 },
          { id: 'legacy-id', name: 'Wrong prefix', updatedAt: 2 },
          null,
        ],
      });
      const recipes = BatchRecipes.loadRecipes(store);
      expect(recipes).toHaveLength(1);
      expect(recipes[0].id).toBe('batch-good');
    });
  });

  describe('saveRecipe', () => {
    test('adds a new recipe with a generated batch- id, defaults, and persists it', () => {
      const store = createStore();
      const recipes = BatchRecipes.saveRecipe(store, {
        name: '  Monthly PDFs  ',
        format: 'pdf',
        inputFolder: '/docs',
        outputFolder: '/out',
        includeSubfolders: false,
        options: { toc: true, tocDepth: 3 },
      });

      expect(recipes).toHaveLength(1);
      const recipe = recipes[0];
      expect(recipe.id).toMatch(/^batch-/);
      expect(recipe.name).toBe('Monthly PDFs');
      expect(recipe.format).toBe('pdf');
      expect(recipe.inputFolder).toBe('/docs');
      expect(recipe.outputFolder).toBe('/out');
      expect(recipe.includeSubfolders).toBe(false);
      expect(recipe.options).toEqual({ toc: true, tocDepth: 3 });
      expect(typeof recipe.createdAt).toBe('number');
      expect(recipe.updatedAt).toBe(recipe.createdAt);
      expect(store.data.batchRecipes).toEqual(recipes);
    });

    test('defaults format to html, includeSubfolders to true, and options to {}', () => {
      const store = createStore();
      const recipes = BatchRecipes.saveRecipe(store, { name: 'Bare' });
      expect(recipes[0].format).toBe('html');
      expect(recipes[0].includeSubfolders).toBe(true);
      expect(recipes[0].options).toEqual({});
      expect(recipes[0]).not.toHaveProperty('inputFolder');
      expect(recipes[0]).not.toHaveProperty('outputFolder');
    });

    test('omits blank folders and trims provided ones', () => {
      const store = createStore();
      const recipes = BatchRecipes.saveRecipe(store, {
        name: 'Folders',
        inputFolder: '   ',
        outputFolder: '  /out  ',
      });
      expect(recipes[0]).not.toHaveProperty('inputFolder');
      expect(recipes[0].outputFolder).toBe('/out');
    });

    test('upserts by id — saving with an existing id replaces the entry and keeps createdAt', () => {
      const store = createStore({
        batchRecipes: [
          {
            id: 'batch-pdf',
            name: 'Old name',
            format: 'pdf',
            includeSubfolders: true,
            options: { toc: false },
            createdAt: 1000,
            updatedAt: 1000,
          },
        ],
      });
      const recipes = BatchRecipes.saveRecipe(store, {
        id: 'batch-pdf',
        name: 'New name',
        format: 'docx',
        inputFolder: '/new-in',
        includeSubfolders: false,
        options: { toc: true },
      });

      expect(recipes).toHaveLength(1);
      expect(recipes[0]).toMatchObject({
        id: 'batch-pdf',
        name: 'New name',
        format: 'docx',
        inputFolder: '/new-in',
        includeSubfolders: false,
        options: { toc: true },
        createdAt: 1000,
      });
      expect(recipes[0].updatedAt).toBeGreaterThan(1000);
      expect(store.data.batchRecipes).toEqual(recipes);
    });

    test('appends a new recipe and sorts by updatedAt descending', () => {
      const store = createStore({
        batchRecipes: [
          {
            id: 'batch-first',
            name: 'First',
            format: 'pdf',
            options: {},
            createdAt: 1000,
            updatedAt: 1000,
          },
        ],
      });
      const recipes = BatchRecipes.saveRecipe(store, {
        name: 'Second',
        format: 'html',
      });

      expect(recipes).toHaveLength(2);
      expect(recipes.map((r) => r.name)).toEqual(['Second', 'First']);
    });

    test('moves an updated older recipe to the top of the list', () => {
      const store = createStore({
        batchRecipes: [
          {
            id: 'batch-old',
            name: 'Old',
            format: 'html',
            options: {},
            createdAt: 1000,
            updatedAt: 1000,
          },
          {
            id: 'batch-new',
            name: 'New',
            format: 'pdf',
            options: {},
            createdAt: 2000,
            updatedAt: 2000,
          },
        ],
      });
      const recipes = BatchRecipes.saveRecipe(store, { id: 'batch-old', name: 'Old renamed' });
      expect(recipes.map((r) => r.id)).toEqual(['batch-old', 'batch-new']);
    });

    test('throws when the recipe is not an object', () => {
      const store = createStore();
      expect(() => BatchRecipes.saveRecipe(store, null)).toThrow('Recipe must be an object');
      expect(() => BatchRecipes.saveRecipe(store, 'nope')).toThrow('Recipe must be an object');
      expect(() => BatchRecipes.saveRecipe(store, [])).toThrow('Recipe must be an object');
    });

    test('throws when the name is missing or empty after trimming', () => {
      const store = createStore();
      expect(() => BatchRecipes.saveRecipe(store, { name: '   ' })).toThrow(
        'Recipe name is required'
      );
      expect(() => BatchRecipes.saveRecipe(store, { format: 'pdf' })).toThrow(
        'Recipe name is required'
      );
    });

    test('trims the name and caps it at 120 characters', () => {
      const store = createStore();
      const short = BatchRecipes.saveRecipe(store, { name: '  Spaced  ' });
      expect(short[0].name).toBe('Spaced');

      const long = BatchRecipes.saveRecipe(store, { name: 'x'.repeat(200) });
      expect(long[0].name).toHaveLength(BatchRecipes.MAX_NAME_LENGTH);
    });

    test('preserves a valid batch- id and normalizes any other id to a fresh batch- id', () => {
      const store = createStore();
      const valid = BatchRecipes.saveRecipe(store, { id: 'batch-custom-1', name: 'Valid id' });
      expect(valid.find((r) => r.name === 'Valid id').id).toBe('batch-custom-1');

      const invalid = BatchRecipes.saveRecipe(store, { id: 'not-a-batch-id', name: 'Invalid id' });
      const saved = invalid.find((r) => r.name === 'Invalid id');
      expect(saved.id).toMatch(/^batch-/);
      expect(saved.id).not.toBe('not-a-batch-id');
    });

    test('dedupes duplicate stored ids on save', () => {
      const store = createStore({
        batchRecipes: [
          { id: 'batch-dup', name: 'One', format: 'html', options: {}, updatedAt: 1 },
          { id: 'batch-dup', name: 'Two', format: 'pdf', options: {}, updatedAt: 2 },
        ],
      });
      const recipes = BatchRecipes.saveRecipe(store, { id: 'batch-dup', name: 'Three' });
      expect(recipes).toHaveLength(1);
      expect(recipes[0].name).toBe('Three');
    });

    test('treats non-object and array options as {} and deep-clones stored options', () => {
      const store = createStore();
      const first = BatchRecipes.saveRecipe(store, { name: 'Bad options', options: ['a'] });
      expect(first[0].options).toEqual({});

      const source = { toc: true, metadata: { title: 'Doc' } };
      const second = BatchRecipes.saveRecipe(store, { name: 'Cloned', options: source });
      source.metadata.title = 'Changed';
      const cloned = second.find((r) => r.name === 'Cloned');
      expect(cloned.options).toEqual({ toc: true, metadata: { title: 'Doc' } });
    });

    test('refuses to add beyond the recipe cap', () => {
      const full = Array.from({ length: BatchRecipes.MAX_RECIPES }, (_, i) => ({
        id: `batch-${i}`,
        name: `Recipe ${i}`,
        format: 'pdf',
        options: {},
        updatedAt: i,
      }));
      const store = createStore({ batchRecipes: full });
      expect(() => BatchRecipes.saveRecipe(store, { name: 'One too many' })).toThrow(
        /more than \d+ batch recipes/
      );
    });

    test('still allows updating an existing recipe when the list is full', () => {
      const full = Array.from({ length: BatchRecipes.MAX_RECIPES }, (_, i) => ({
        id: `batch-${i}`,
        name: `Recipe ${i}`,
        format: 'pdf',
        options: {},
        updatedAt: i,
      }));
      const store = createStore({ batchRecipes: full });
      const recipes = BatchRecipes.saveRecipe(store, { id: 'batch-7', name: 'Updated' });
      expect(recipes).toHaveLength(BatchRecipes.MAX_RECIPES);
      expect(recipes.find((r) => r.id === 'batch-7').name).toBe('Updated');
    });

    test('generates distinct ids for successive new recipes', () => {
      const store = createStore();
      const first = BatchRecipes.saveRecipe(store, { name: 'A' });
      const second = BatchRecipes.saveRecipe(store, { name: 'B' });
      const idA = first[0].id;
      const idB = second.find((recipe) => recipe.name === 'B').id;
      expect(idA).not.toBe(idB);
      expect(new Set(second.map((recipe) => recipe.id)).size).toBe(2);
    });
  });

  describe('deleteRecipe', () => {
    test('removes the recipe with the given id and returns the updated list', () => {
      const store = createStore({
        batchRecipes: [
          { id: 'batch-1', name: 'Keep', format: 'pdf', options: {}, updatedAt: 2 },
          { id: 'batch-2', name: 'Drop', format: 'html', options: {}, updatedAt: 1 },
        ],
      });
      const recipes = BatchRecipes.deleteRecipe(store, 'batch-2');
      expect(recipes).toHaveLength(1);
      expect(recipes[0].id).toBe('batch-1');
      expect(store.data.batchRecipes).toEqual(recipes);
    });

    test('is idempotent when the id does not exist', () => {
      const store = createStore({
        batchRecipes: [{ id: 'batch-1', name: 'Keep', format: 'pdf', options: {}, updatedAt: 1 }],
      });
      const recipes = BatchRecipes.deleteRecipe(store, 'batch-missing');
      expect(recipes).toHaveLength(1);
      expect(store.data.batchRecipes).toHaveLength(1);
    });
  });
});

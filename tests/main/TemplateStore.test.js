/**
 * @jest-environment node
 *
 * Tests for the template/snippet store (v5 M5.7). Uses real temp directories
 * for persistence tests and fake fs/store adapters for failure and fallback
 * paths.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const TemplateStore = require('../../src/main/TemplateStore');
const {
  createTemplateStore,
  BUILT_IN_TEMPLATES,
  STORE_KEY,
  FILE_VERSION,
  MAX_TEMPLATES,
  MAX_NAME_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_CATEGORY_LENGTH,
  MAX_CONTENT_LENGTH,
  MAX_TOTAL_CONTENT_LENGTH,
  MAX_FILE_BYTES,
  DEFAULT_CATEGORY,
  slugify,
  formatIstIso,
} = TemplateStore;

const NOW = 1_700_000_000_000;
const tmpDirs = [];

function makeTempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-store-'));
  tmpDirs.push(dir);
  return { dir, filePath: path.join(dir, 'custom-templates.json') };
}

function createTempStore(overrides = {}) {
  const { dir, filePath } = makeTempFile();
  const store = createTemplateStore({ filePath, now: NOW, ...overrides });
  return { store, dir, filePath };
}

function createMemorySettingsStore(initial = {}) {
  const data = { ...initial };
  return {
    get: (key, fallback) => (data[key] === undefined ? fallback : data[key]),
    set: (key, value) => {
      data[key] = value;
    },
    data,
  };
}

function deferredFs(dataFileContent, extras = {}) {
  return {
    readFileSync(target, encoding) {
      if (target === '/virtual/custom-templates.json') {
        if (dataFileContent instanceof Error) throw dataFileContent;
        return dataFileContent;
      }
      return fs.readFileSync(target, encoding);
    },
    writeFileSync: jest.fn(),
    mkdirSync: jest.fn(),
    renameSync: jest.fn(),
    ...extras,
  };
}

afterEach(() => {
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

describe('TemplateStore built-ins', () => {
  test('exposes the 14 built-in templates with metadata and real file content', () => {
    const { store } = createTempStore();
    const templates = store.listTemplates();

    expect(BUILT_IN_TEMPLATES).toHaveLength(14);
    expect(templates).toHaveLength(14);
    expect(templates.map((t) => t.id)).toEqual([
      'blog-post',
      'meeting-notes',
      'technical-spec',
      'changelog',
      'readme',
      'project-plan',
      'api-docs',
      'tutorial',
      'release-notes',
      'comparison',
      'inspection-test-report',
      'calculation-note',
      'revision-approval-sheet',
      'project-glossary',
    ]);
    expect(templates.map((t) => t.name)).toEqual([
      'Blog Post',
      'Meeting Notes',
      'Technical Spec',
      'Changelog',
      'README',
      'Project Plan',
      'API Docs',
      'Tutorial',
      'Release Notes',
      'Comparison',
      'Inspection & Test Report',
      'Calculation Note',
      'Revision & Approval Sheet',
      'Project Glossary',
    ]);

    for (const template of templates) {
      expect(template.builtIn).toBe(true);
      expect(template.description.length).toBeGreaterThan(0);
      expect(template.category.length).toBeGreaterThan(0);
      expect(template.content.length).toBeGreaterThan(0);
      expect(template.createdAt).toBeNull();
      expect(template.updatedAt).toBeNull();
    }

    const changelog = store.getTemplate('changelog');
    expect(changelog).toMatchObject({
      id: 'changelog',
      name: 'Changelog',
      description: 'Keep a Changelog format',
      builtIn: true,
    });
    expect(changelog.content).toContain('# Changelog');
    expect(store.getTemplate('blog-post').content).toContain('Blog Post Title');
    expect(store.getTemplate('meeting-notes').category).toBe('Notes');
  });

  test('returns null for unknown, empty or non-string template ids', () => {
    const { store } = createTempStore();
    expect(store.getTemplate('missing')).toBeNull();
    expect(store.getTemplate('')).toBeNull();
    expect(store.getTemplate(null)).toBeNull();
    expect(store.getTemplate(42)).toBeNull();
  });

  test('falls back to bundled starter content when template files cannot be read', () => {
    const failingFs = {
      readFileSync: () => {
        throw Object.assign(new Error('not found'), { code: 'ENOENT' });
      },
      writeFileSync: jest.fn(),
      mkdirSync: jest.fn(),
      renameSync: jest.fn(),
    };
    const store = createTemplateStore({ fsImpl: failingFs });
    const templates = store.listTemplates();

    expect(templates).toHaveLength(14);
    for (const template of templates) {
      expect(template.content).toMatch(/^# /);
      expect(template.content.length).toBeGreaterThan(20);
    }
    expect(store.getTemplate('changelog').content).toContain('Changelog');
  });

  test('returns cloned records so callers cannot mutate store state', () => {
    const { store } = createTempStore();
    const first = store.listTemplates();
    first[0].content = 'mutated';
    first[0].name = 'Mutated';
    expect(store.getTemplate('blog-post').content).not.toBe('mutated');
    expect(store.getTemplate('blog-post').name).toBe('Blog Post');
  });
});

describe('TemplateStore saveTemplate', () => {
  test('creates a custom template with a slug id, defaults and timestamps', () => {
    const { store } = createTempStore();
    const saved = store.saveTemplate({
      name: '  Release Checklist  ',
      description: '  Steps before shipping  ',
      content: '# Release Checklist\n\n- [ ] Tests pass\n',
    });

    expect(saved).toEqual({
      id: 'release-checklist',
      name: 'Release Checklist',
      description: 'Steps before shipping',
      category: DEFAULT_CATEGORY,
      content: '# Release Checklist\n\n- [ ] Tests pass\n',
      builtIn: false,
      createdAt: NOW,
      updatedAt: NOW,
    });

    const list = store.listTemplates();
    expect(list).toHaveLength(15);
    expect(list[14].id).toBe('release-checklist');
    expect(list[0].id).toBe('blog-post');
  });

  test('defaults description to an empty string and keeps a provided category', () => {
    const { store } = createTempStore();
    const saved = store.saveTemplate({
      name: 'Snippet',
      category: '  Writing  ',
      content: 'Hello',
    });
    expect(saved.description).toBe('');
    expect(saved.category).toBe('Writing');
  });

  test('rejects non-object payloads, missing names and non-string content', () => {
    const { store } = createTempStore();
    expect(() => store.saveTemplate(null)).toThrow('Template must be an object');
    expect(() => store.saveTemplate('nope')).toThrow('Template must be an object');
    expect(() => store.saveTemplate([])).toThrow('Template must be an object');
    expect(() => store.saveTemplate({ content: 'x' })).toThrow('Template name is required');
    expect(() => store.saveTemplate({ name: '   ', content: 'x' })).toThrow(
      'Template name is required'
    );
    expect(() => store.saveTemplate({ name: 'No content' })).toThrow(
      'Template content must be a string'
    );
    expect(() => store.saveTemplate({ name: 'Bad content', content: 42 })).toThrow(
      'Template content must be a string'
    );
  });

  test('caps name, description and category lengths and strips control characters', () => {
    const { store } = createTempStore();
    const saved = store.saveTemplate({
      name: `  My\u0000 Template\u0007  `,
      description: `Line one\nLine two\u0001 ${'d'.repeat(MAX_DESCRIPTION_LENGTH + 50)}`,
      category: `Cat\u0002 ${'c'.repeat(MAX_CATEGORY_LENGTH + 20)}`,
      content: `A\u0000B\u0001C\nD\tE${'x'.repeat(MAX_CONTENT_LENGTH - 20)}`.slice(
        0,
        MAX_CONTENT_LENGTH
      ),
    });

    expect(saved.name).toBe('My Template');
    expect(saved.name.length).toBeLessThanOrEqual(MAX_NAME_LENGTH);
    expect(saved.description.startsWith('Line one Line two d')).toBe(true);
    expect(saved.description).toHaveLength(MAX_DESCRIPTION_LENGTH);
    expect(saved.category).toHaveLength(MAX_CATEGORY_LENGTH);
    expect(saved.content.startsWith('ABC\nD\tE')).toBe(true);
    expect(saved.content).not.toContain('\u0000');
    expect(saved.content).not.toContain('\u0001');

    const longName = store.saveTemplate({ name: 'n'.repeat(200), content: 'ok' });
    expect(longName.name).toHaveLength(MAX_NAME_LENGTH);
  });

  test('rejects content over the 500k character cap', () => {
    const { store } = createTempStore();
    expect(() =>
      store.saveTemplate({ name: 'Huge', content: 'x'.repeat(MAX_CONTENT_LENGTH + 1) })
    ).toThrow(`Template content must be ${MAX_CONTENT_LENGTH} characters or fewer`);
    expect(() =>
      store.saveTemplate({ name: 'Exact', content: 'x'.repeat(MAX_CONTENT_LENGTH) })
    ).not.toThrow();
  });

  test('rejects overwriting any built-in id explicitly, regardless of casing', () => {
    const { store } = createTempStore();
    expect(() => store.saveTemplate({ id: 'blog-post', name: 'Hijack', content: 'evil' })).toThrow(
      'Cannot overwrite built-in template "blog-post"'
    );
    expect(() => store.saveTemplate({ id: 'BLOG-POST', name: 'Hijack', content: 'evil' })).toThrow(
      'Cannot overwrite built-in template "blog-post"'
    );
    expect(store.getTemplate('blog-post').name).toBe('Blog Post');
    expect(store.listTemplates()).toHaveLength(14);
  });

  test('generates unique slugs from the name when id is missing, invalid or collides', () => {
    const { store } = createTempStore();
    const first = store.saveTemplate({ name: 'Daily Standup', content: 'one' });
    const second = store.saveTemplate({ name: 'Daily Standup', content: 'two' });
    const third = store.saveTemplate({
      id: 'Not A Valid Id!',
      name: 'Daily Standup',
      content: 'three',
    });

    expect(first.id).toBe('daily-standup');
    expect(second.id).toBe('daily-standup-2');
    expect(third.id).toBe('daily-standup-3');
    expect(new Set(store.listTemplates().map((t) => t.id)).size).toBe(17);
  });

  test('avoids built-in ids when slugifying a colliding custom name', () => {
    const { store } = createTempStore();
    const copy = store.saveTemplate({ name: 'Blog Post', content: 'Custom body' });
    expect(copy.id).toBe('blog-post-2');
    expect(copy.name).toBe('Blog Post');
    expect(store.getTemplate('blog-post').content).toContain('Blog Post Title');
  });

  test('normalizes an explicit valid id to lowercase and updates in place', () => {
    const { store } = createTempStore();
    const created = store.saveTemplate({
      id: 'My-Snippet',
      name: 'My Snippet',
      content: 'first',
    });
    expect(created.id).toBe('my-snippet');

    const updated = store.saveTemplate({
      id: 'my-snippet',
      name: 'My Snippet v2',
      description: 'updated',
      category: 'Writing',
      content: 'second',
    });
    expect(updated.id).toBe('my-snippet');
    expect(updated.name).toBe('My Snippet v2');
    expect(updated.content).toBe('second');
    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.updatedAt).toBeGreaterThan(created.updatedAt);
    expect(store.listTemplates().filter((t) => !t.builtIn)).toHaveLength(1);
  });

  test('sorts custom templates by updatedAt descending', () => {
    let clock = NOW;
    const { store } = createTempStore({ now: () => clock });
    const a = store.saveTemplate({ name: 'Alpha', content: 'a' });
    clock += 1000;
    const b = store.saveTemplate({ name: 'Beta', content: 'b' });
    clock += 1000;
    store.saveTemplate({ id: a.id, name: 'Alpha', content: 'a2' });

    const custom = store.listTemplates().filter((t) => !t.builtIn);
    expect(custom.map((t) => t.id)).toEqual(['alpha', 'beta']);
    expect(custom[0].updatedAt).toBeGreaterThan(custom[1].updatedAt);
    expect(custom[0].createdAt).toBe(a.createdAt);
    expect(b.createdAt).toBe(NOW + 1000);
  });

  test('enforces the template count cap but still allows updates at the cap', () => {
    const { store } = createTempStore();
    for (let i = 0; i < MAX_TEMPLATES; i += 1) {
      store.saveTemplate({ name: `Template ${i}`, content: `body ${i}` });
    }
    expect(store.listTemplates().filter((t) => !t.builtIn)).toHaveLength(MAX_TEMPLATES);
    expect(() => store.saveTemplate({ name: 'One Too Many', content: 'x' })).toThrow(
      `Cannot store more than ${MAX_TEMPLATES} templates`
    );

    const updated = store.saveTemplate({ id: 'template-0', name: 'Template Zero', content: 'ok' });
    expect(updated.name).toBe('Template Zero');
    expect(store.listTemplates().filter((t) => !t.builtIn)).toHaveLength(MAX_TEMPLATES);
  });

  test('enforces the total content size cap on create and update', () => {
    const { store } = createTempStore();
    const chunk = 'x'.repeat(MAX_CONTENT_LENGTH);
    for (let i = 0; i < 4; i += 1) {
      store.saveTemplate({ id: `chunk-${i}`, name: `Chunk ${i}`, content: chunk });
    }
    const remaining = MAX_TOTAL_CONTENT_LENGTH - 4 * MAX_CONTENT_LENGTH;
    const fits = store.saveTemplate({
      id: 'fits',
      name: 'Fits',
      content: 'y'.repeat(remaining),
    });
    expect(fits.id).toBe('fits');
    expect(() => store.saveTemplate({ id: 'overflow', name: 'Overflow', content: 'z' })).toThrow(
      `Total template content must be ${MAX_TOTAL_CONTENT_LENGTH} characters or fewer`
    );

    expect(() =>
      store.saveTemplate({ id: 'fits', name: 'Fits', content: 'y'.repeat(remaining + 1) })
    ).toThrow(/Total template content/);
  });

  test('wraps synchronous write failures in a clear error', () => {
    const fakeFs = {
      readFileSync: () => {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      },
      writeFileSync: () => {
        throw new Error('disk full');
      },
      mkdirSync: jest.fn(),
      renameSync: jest.fn(),
    };
    const store = createTemplateStore({
      fsImpl: fakeFs,
      filePath: '/virtual/custom-templates.json',
    });
    expect(() => store.saveTemplate({ name: 'Broken', content: 'x' })).toThrow(
      'Could not save templates: disk full'
    );
  });
});

describe('TemplateStore deleteTemplate', () => {
  test('deletes custom templates and returns false for missing ids', () => {
    const { store } = createTempStore();
    store.saveTemplate({ id: 'keep', name: 'Keep', content: 'k' });
    store.saveTemplate({ id: 'drop', name: 'Drop', content: 'd' });

    expect(store.deleteTemplate('drop')).toBe(true);
    expect(store.getTemplate('drop')).toBeNull();
    expect(store.deleteTemplate('drop')).toBe(false);
    expect(store.deleteTemplate('missing')).toBe(false);
    expect(store.deleteTemplate('')).toBe(false);
    expect(store.deleteTemplate(null)).toBe(false);
    expect(
      store
        .listTemplates()
        .filter((t) => !t.builtIn)
        .map((t) => t.id)
    ).toEqual(['keep']);
  });

  test('refuses to delete built-in templates', () => {
    const { store } = createTempStore();
    expect(store.deleteTemplate('blog-post')).toBe(false);
    expect(store.deleteTemplate('BLOG-POST')).toBe(false);
    expect(store.getTemplate('blog-post')).not.toBeNull();
    expect(store.listTemplates()).toHaveLength(14);
  });
});

describe('TemplateStore persistence', () => {
  test('writes a versioned JSON file and reloads it in a fresh store instance', () => {
    const { store, dir, filePath } = createTempStore();
    store.saveTemplate({
      name: 'Persisted',
      description: 'Survives reload',
      category: 'Notes',
      content: '# Persisted\n',
    });

    expect(fs.existsSync(filePath)).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    expect(onDisk.version).toBe(FILE_VERSION);
    expect(onDisk.templates).toHaveLength(1);
    expect(onDisk.templates[0]).toMatchObject({
      id: 'persisted',
      name: 'Persisted',
      description: 'Survives reload',
      category: 'Notes',
      content: '# Persisted\n',
      builtIn: false,
    });

    const restarted = createTemplateStore({ filePath, now: NOW });
    const reloaded = restarted.getTemplate('persisted');
    expect(reloaded).toMatchObject({
      id: 'persisted',
      name: 'Persisted',
      content: '# Persisted\n',
    });
    expect(restarted.listTemplates()).toHaveLength(15);
    expect(dir).toBeTruthy();
  });

  test('creates missing parent directories on save', () => {
    const { dir } = makeTempFile();
    const filePath = path.join(dir, 'nested', 'deeper', 'custom-templates.json');
    const store = createTemplateStore({ filePath, now: NOW });

    store.saveTemplate({ name: 'Nested', content: 'body' });
    expect(fs.existsSync(filePath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).templates[0].id).toBe('nested');
  });

  test('uses an injected settings store when no filePath is given', () => {
    const settings = createMemorySettingsStore();
    const store = createTemplateStore({ store: settings, now: NOW });
    store.saveTemplate({ name: 'Stored', content: 'body' });

    expect(Array.isArray(settings.data[STORE_KEY])).toBe(true);
    expect(settings.data[STORE_KEY]).toHaveLength(1);
    expect(settings.data[STORE_KEY][0].id).toBe('stored');

    const restarted = createTemplateStore({ store: settings, now: NOW });
    expect(restarted.getTemplate('stored').content).toBe('body');
    expect(restarted.deleteTemplate('stored')).toBe(true);
    expect(settings.data[STORE_KEY]).toEqual([]);
  });

  test('accepts a versioned object stored in the settings store and ignores bare-array garbage', () => {
    const settings = createMemorySettingsStore({
      [STORE_KEY]: {
        version: 1,
        templates: [{ id: 'from-settings', name: 'From Settings', content: 'body' }],
      },
    });
    const store = createTemplateStore({ store: settings });
    expect(store.getTemplate('from-settings').name).toBe('From Settings');

    const badSettings = createMemorySettingsStore({ [STORE_KEY]: 'garbage' });
    const badStore = createTemplateStore({ store: badSettings });
    expect(badStore.listTemplates()).toHaveLength(14);
    expect(badStore.getWarnings().join(' ')).toMatch(/invalid structure/);
  });

  test('keeps an in-memory list when neither filePath nor store is supplied', () => {
    const store = createTemplateStore({ now: NOW });
    store.saveTemplate({ id: 'local', name: 'Local', content: 'body' });
    expect(store.getTemplate('local').content).toBe('body');
    expect(store.deleteTemplate('local')).toBe(true);
    expect(store.getTemplate('local')).toBeNull();
  });

  test('warns when the settings store throws on read or write', () => {
    const throwingRead = {
      get: () => {
        throw new Error('read denied');
      },
      set: jest.fn(),
    };
    const readStore = createTemplateStore({ store: throwingRead });
    expect(readStore.listTemplates()).toHaveLength(14);
    expect(readStore.getWarnings()[0]).toMatch(/Could not read templates: read denied/);

    const throwingWrite = {
      get: () => [],
      set: () => {
        throw new Error('write denied');
      },
    };
    const writeStore = createTemplateStore({ store: throwingWrite });
    expect(() => writeStore.saveTemplate({ name: 'Fail', content: 'x' })).toThrow(
      /Could not save templates: write denied/
    );
  });
});

describe('TemplateStore corrupt file handling', () => {
  test('treats a missing or empty file as an empty custom list without warnings', () => {
    const { store } = createTempStore();
    expect(store.listTemplates()).toHaveLength(14);
    expect(store.getWarnings()).toEqual([]);

    const filePath = path.join(makeTempFile().dir, 'empty.json');
    fs.writeFileSync(filePath, '   \n');
    const emptyStore = createTemplateStore({ filePath });
    expect(emptyStore.listTemplates()).toHaveLength(14);
    expect(emptyStore.getWarnings()).toEqual([]);
  });

  test('recovers from invalid JSON with built-ins intact and a warning', () => {
    const { filePath } = makeTempFile();
    fs.writeFileSync(filePath, '{"version":1,"templates":[{');
    const store = createTemplateStore({ filePath });

    expect(store.listTemplates()).toHaveLength(14);
    expect(store.getWarnings()).toHaveLength(1);
    expect(store.getWarnings()[0]).toMatch(/corrupt/i);
  });

  test('recovers from wrong shapes and unsupported versions with warnings', () => {
    const wrongShapePath = path.join(makeTempFile().dir, 'shape.json');
    fs.writeFileSync(wrongShapePath, JSON.stringify({ version: 1, templates: 'nope' }));
    const shapeStore = createTemplateStore({ filePath: wrongShapePath });
    expect(shapeStore.listTemplates()).toHaveLength(14);
    expect(shapeStore.getWarnings()[0]).toMatch(/invalid structure/);

    const wrongVersionPath = path.join(makeTempFile().dir, 'version.json');
    fs.writeFileSync(
      wrongVersionPath,
      JSON.stringify({ version: 2, templates: [{ id: 'x', name: 'X', content: 'y' }] })
    );
    const versionStore = createTemplateStore({ filePath: wrongVersionPath });
    expect(versionStore.listTemplates()).toHaveLength(14);
    expect(versionStore.getWarnings()[0]).toMatch(/Unsupported templates file version \(2\)/);
  });

  test('ignores files larger than the read cap', () => {
    const fakeFs = deferredFs('x'.repeat(MAX_FILE_BYTES + 1));
    const store = createTemplateStore({
      fsImpl: fakeFs,
      filePath: '/virtual/custom-templates.json',
    });
    expect(store.listTemplates()).toHaveLength(14);
    expect(store.getWarnings()[0]).toMatch(/too large/);
  });

  test('warns instead of crashing when the data file cannot be read', () => {
    const fakeFs = deferredFs(Object.assign(new Error('permission denied'), { code: 'EACCES' }));
    const store = createTemplateStore({
      fsImpl: fakeFs,
      filePath: '/virtual/custom-templates.json',
    });
    expect(store.listTemplates()).toHaveLength(14);
    expect(store.getWarnings()[0]).toMatch(/Could not read templates file: permission denied/);
  });

  test('drops malformed, duplicate and built-in-colliding stored entries with one warning', () => {
    const { filePath } = makeTempFile();
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        templates: [
          { id: 'valid', name: 'Valid', content: 'keep', createdAt: 10, updatedAt: 20 },
          { id: 'blog-post', name: 'Hijack', content: 'drop' },
          { id: 'valid', name: 'Duplicate', content: 'drop' },
          { id: 'BAD ID', name: 'Bad id', content: 'drop' },
          { id: 'no-name', content: 'drop' },
          { id: 'no-content', name: 'No content' },
          { id: 'ok-too', name: 'OK', content: 'keep too', updatedAt: 30 },
          null,
        ],
      })
    );
    const store = createTemplateStore({ filePath, now: NOW });
    const custom = store.listTemplates().filter((t) => !t.builtIn);

    expect(custom.map((t) => t.id)).toEqual(['ok-too', 'valid']);
    expect(custom.find((t) => t.id === 'valid')).toMatchObject({
      name: 'Valid',
      content: 'keep',
      builtIn: false,
      createdAt: 10,
      updatedAt: 20,
    });
    expect(store.getWarnings()[0]).toMatch(/Skipped 6 invalid stored templates/);
  });

  test('accepts a bare array on disk and normalizes missing timestamps', () => {
    const { filePath } = makeTempFile();
    fs.writeFileSync(filePath, JSON.stringify([{ id: 'bare', name: 'Bare', content: 'body' }]));
    const store = createTemplateStore({ filePath, now: NOW });
    expect(store.getTemplate('bare')).toMatchObject({
      id: 'bare',
      createdAt: 0,
      updatedAt: 0,
    });
    expect(store.getWarnings()).toEqual([]);
  });

  test('recovers from a corrupt file and can save again over it', () => {
    const { filePath } = createTempStore();
    fs.writeFileSync(filePath, 'not json at all');
    const store = createTemplateStore({ filePath, now: NOW });
    expect(store.listTemplates()).toHaveLength(14);

    const saved = store.saveTemplate({ name: 'Recovered', content: 'ok' });
    expect(saved.id).toBe('recovered');
    const onDisk = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    expect(onDisk.templates).toHaveLength(1);
    expect(onDisk.templates[0].id).toBe('recovered');
  });
});

describe('TemplateStore importTemplates', () => {
  test('imports from a bare array and from a versioned object', () => {
    const { store } = createTempStore();
    const fromArray = store.importTemplates([
      { name: 'Array Import', category: 'Notes', content: 'a' },
      {
        id: 'explicit-id',
        name: 'Explicit',
        description: 'desc',
        content: 'b',
        createdAt: 100,
        updatedAt: 200,
      },
    ]);

    expect(fromArray.imported).toBe(2);
    expect(fromArray.skipped).toBe(0);
    expect(fromArray.errors).toEqual([]);
    expect(fromArray.templates).toHaveLength(16);
    expect(store.getTemplate('array-import')).toMatchObject({
      id: 'array-import',
      name: 'Array Import',
      category: 'Notes',
      builtIn: false,
      createdAt: NOW,
    });
    expect(store.getTemplate('explicit-id')).toMatchObject({
      description: 'desc',
      createdAt: 100,
      updatedAt: 200,
    });

    const fromObject = store.importTemplates(
      JSON.stringify({
        version: 1,
        templates: [{ name: 'Object Import', content: 'c' }],
      })
    );
    expect(fromObject.imported).toBe(1);
    expect(store.getTemplate('object-import')).not.toBeNull();
  });

  test('reports invalid JSON, unsupported versions and wrong top-level shapes without throwing', () => {
    const { store } = createTempStore();
    const badJson = store.importTemplates('{ not json');
    expect(badJson).toMatchObject({ imported: 0, skipped: 0 });
    expect(badJson.errors[0]).toMatch(/^Invalid JSON:/);
    expect(badJson.templates).toHaveLength(14);

    const wrongShape = store.importTemplates({ templates: 'nope' });
    expect(wrongShape.imported).toBe(0);
    expect(wrongShape.errors[0]).toMatch(/must be an array or an object/);

    const nullInput = store.importTemplates(null);
    expect(nullInput.errors[0]).toMatch(/must be an array or an object/);

    const wrongVersion = store.importTemplates({ version: 3, templates: [] });
    expect(wrongVersion.errors[0]).toMatch(/Unsupported templates version \(3\)/);
  });

  test('skips invalid entries with per-entry errors while importing valid ones', () => {
    const { store } = createTempStore();
    const result = store.importTemplates([
      null,
      [],
      { content: 'no name' },
      { name: 'No content' },
      { name: 'Bad content', content: 42 },
      { name: 'Too big', content: 'x'.repeat(MAX_CONTENT_LENGTH + 1) },
      { name: 'Good', content: 'ok' },
    ]);

    expect(result.imported).toBe(1);
    expect(result.skipped).toBe(6);
    expect(result.errors).toEqual([
      'Item 1: Template must be an object',
      'Item 2: Template must be an object',
      'Item 3: Template name is required',
      'Item 4: Template content must be a string',
      'Item 5: Template content must be a string',
      `Item 6: Template content must be ${MAX_CONTENT_LENGTH} characters or fewer`,
    ]);
    expect(result.templates).toHaveLength(15);
    expect(
      store
        .listTemplates()
        .filter((t) => !t.builtIn)
        .map((t) => t.id)
    ).toEqual(['good']);
  });

  test('never overwrites built-in templates, even with overwrite enabled', () => {
    const { store } = createTempStore();
    const result = store.importTemplates(
      [
        { id: 'blog-post', name: 'Hijack', content: 'evil' },
        { id: 'BLOG-POST', name: 'Hijack 2', content: 'evil' },
        { name: 'Blog Post', content: 'custom copy' },
      ],
      { overwrite: true }
    );

    expect(result.imported).toBe(1);
    expect(result.skipped).toBe(2);
    expect(result.errors[0]).toMatch(/Cannot overwrite built-in template "blog-post"/);
    expect(result.errors[1]).toMatch(/Cannot overwrite built-in template "blog-post"/);
    expect(store.getTemplate('blog-post').name).toBe('Blog Post');
    expect(store.getTemplate('blog-post').content).toContain('Blog Post Title');
    expect(store.getTemplate('blog-post-2').content).toBe('custom copy');
  });

  test('skips existing custom ids unless overwrite is true, preserving createdAt on overwrite', () => {
    const { store } = createTempStore();
    const original = store.saveTemplate({
      id: 'shared',
      name: 'Original',
      category: 'Notes',
      content: 'old content',
    });

    const skipped = store.importTemplates([
      { id: 'shared', name: 'Replacement', content: 'new content' },
    ]);
    expect(skipped.imported).toBe(0);
    expect(skipped.skipped).toBe(1);
    expect(skipped.errors[0]).toBe('Item 1: Template "shared" already exists');
    expect(store.getTemplate('shared').name).toBe('Original');

    const overwritten = store.importTemplates(
      [
        {
          id: 'shared',
          name: 'Replacement',
          description: 'new desc',
          category: 'Writing',
          content: 'new content',
          createdAt: 1,
        },
      ],
      { overwrite: true }
    );
    expect(overwritten.imported).toBe(1);
    expect(overwritten.skipped).toBe(0);
    expect(overwritten.errors).toEqual([]);
    const updated = store.getTemplate('shared');
    expect(updated).toMatchObject({
      id: 'shared',
      name: 'Replacement',
      description: 'new desc',
      category: 'Writing',
      content: 'new content',
      createdAt: original.createdAt,
    });
    expect(updated.updatedAt).toBeGreaterThan(original.updatedAt);
    expect(store.listTemplates().filter((t) => !t.builtIn)).toHaveLength(1);
  });

  test('assigns fresh ids for missing, invalid and duplicate-in-batch ids', () => {
    const { store } = createTempStore();
    const result = store.importTemplates([
      { name: 'Snippet', content: 'one' },
      { id: 'snippet', name: 'Snippet', content: 'two' },
      { id: 'INVALID ID', name: 'Snippet', content: 'three' },
      { name: 'Another', content: 'four' },
      { name: 'Another', content: 'five' },
    ]);

    expect(result.imported).toBe(5);
    expect(
      store
        .listTemplates()
        .filter((t) => !t.builtIn)
        .map((t) => t.id)
        .sort()
    ).toEqual(['another', 'another-2', 'snippet', 'snippet-2', 'snippet-3']);
    expect(store.getTemplate('snippet').content).toBe('one');
    expect(store.getTemplate('snippet-2').content).toBe('two');
  });

  test('ignores prototype-related keys and never pollutes Object.prototype', () => {
    const { store } = createTempStore();
    const payload = JSON.parse(
      '{"version":1,"templates":[' +
        '{"__proto__":{"polluted":true},"name":"Safe","content":"body"},' +
        '{"__proto__":{"name":"Proto Name","content":"evil"}},' +
        '{"constructor":{"prototype":{"pollutedAgain":true}},"name":"Ctor","content":"ok"},' +
        '{"name":"Proto Template","content":"ok","__proto__":{"extra":"ignored"}}' +
        ']}'
    );
    const result = store.importTemplates(payload);

    expect(result.imported).toBe(3);
    expect(result.skipped).toBe(1);
    expect(result.errors[0]).toBe('Item 2: Template name is required');
    expect(store.getTemplate('safe').name).toBe('Safe');
    expect(store.getTemplate('ctor').name).toBe('Ctor');
    expect(store.getTemplate('proto-template').name).toBe('Proto Template');
    expect({}.polluted).toBeUndefined();
    expect({}.pollutedAgain).toBeUndefined();
    expect(Object.prototype.polluted).toBeUndefined();
    expect(Object.prototype.pollutedAgain).toBeUndefined();

    const inherited = Object.create({ name: 'Inherited', content: 'evil' });
    const inheritedResult = store.importTemplates([inherited]);
    expect(inheritedResult.imported).toBe(0);
    expect(inheritedResult.skipped).toBe(1);
    expect(inheritedResult.errors[0]).toBe('Item 1: Template name is required');
  });

  test('enforces the template count cap during import', () => {
    const { store } = createTempStore();
    for (let i = 0; i < MAX_TEMPLATES; i += 1) {
      store.saveTemplate({ id: `tpl-${i}`, name: `Tpl ${i}`, content: 'body' });
    }
    const result = store.importTemplates([
      { name: 'Over One', content: 'a' },
      { name: 'Over Two', content: 'b' },
    ]);
    expect(result.imported).toBe(0);
    expect(result.skipped).toBe(2);
    expect(result.errors[0]).toBe(`Item 1: Template limit reached (${MAX_TEMPLATES})`);
    expect(store.listTemplates().filter((t) => !t.builtIn)).toHaveLength(MAX_TEMPLATES);
  });

  test('enforces the total content cap during import and skips overflowing entries', () => {
    const { store } = createTempStore();
    const chunk = 'x'.repeat(MAX_CONTENT_LENGTH);
    for (let i = 0; i < 4; i += 1) {
      store.saveTemplate({ id: `base-${i}`, name: `Base ${i}`, content: chunk });
    }
    const remaining = MAX_TOTAL_CONTENT_LENGTH - 4 * MAX_CONTENT_LENGTH;
    const result = store.importTemplates([
      { id: 'big', name: 'Big', content: 'y'.repeat(remaining + 1) },
      { id: 'small', name: 'Small', content: 'y'.repeat(remaining) },
    ]);
    expect(result.imported).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.errors[0]).toBe('Item 1: Total template content limit exceeded');
    expect(store.getTemplate('small')).not.toBeNull();
  });

  test('imports from a JSON string with timestamps and persists the result', () => {
    const { store, filePath } = createTempStore();
    const result = store.importTemplates(
      JSON.stringify({
        version: 1,
        exportedAt: '2027-01-01T12:00:00.000+05:30',
        templates: [
          {
            id: 'portable',
            name: 'Portable',
            description: 'From export',
            category: 'Custom',
            content: '# Portable',
            builtIn: false,
            createdAt: '2026-12-31T10:00:00.000+05:30',
            updatedAt: '2026-12-31T11:00:00.000+05:30',
          },
        ],
      })
    );
    expect(result.imported).toBe(1);
    const imported = store.getTemplate('portable');
    expect(imported.createdAt).toBe(Date.parse('2026-12-31T10:00:00.000+05:30'));
    expect(imported.updatedAt).toBe(Date.parse('2026-12-31T11:00:00.000+05:30'));

    const reloaded = createTemplateStore({ filePath, now: NOW });
    expect(reloaded.getTemplate('portable').name).toBe('Portable');
  });

  test('rejects oversized JSON strings and does not write when nothing was imported', () => {
    const fakeFs = deferredFs('[]');
    const store = createTemplateStore({
      fsImpl: fakeFs,
      filePath: '/virtual/custom-templates.json',
    });
    const tooLarge = store.importTemplates('x'.repeat(MAX_FILE_BYTES + 1));
    expect(tooLarge.imported).toBe(0);
    expect(tooLarge.errors[0]).toBe('Import file is too large.');

    const nothing = store.importTemplates([{ name: '' }]);
    expect(nothing.imported).toBe(0);
    expect(fakeFs.writeFileSync).not.toHaveBeenCalled();
  });
});

describe('TemplateStore exportTemplates', () => {
  test('exports custom templates only by default with a versioned IST timestamp', () => {
    const { store } = createTempStore();
    store.saveTemplate({ name: 'Custom One', content: 'body' });

    const exported = store.exportTemplates();
    expect(exported.version).toBe(FILE_VERSION);
    expect(exported.exportedAt).toBe(formatIstIso(NOW));
    expect(exported.exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+05:30$/);
    expect(exported.templates).toHaveLength(1);
    expect(exported.templates[0]).toMatchObject({
      id: 'custom-one',
      name: 'Custom One',
      description: '',
      category: DEFAULT_CATEGORY,
      content: 'body',
      builtIn: false,
    });
  });

  test('formats exportedAt in IST regardless of UTC date rollover', () => {
    // 2027-01-01T20:30:00Z is 2027-01-02T02:00:00+05:30 in IST.
    expect(formatIstIso(Date.parse('2027-01-01T20:30:00.000Z'))).toBe(
      '2027-01-02T02:00:00.000+05:30'
    );
    const { store } = createTempStore({ now: Date.parse('2027-01-01T20:30:00.000Z') });
    expect(store.exportTemplates().exportedAt).toBe('2027-01-02T02:00:00.000+05:30');
  });

  test('includes built-ins when includeBuiltIn is true and filters by ids', () => {
    const { store } = createTempStore();
    store.saveTemplate({ id: 'alpha', name: 'Alpha', content: 'a' });
    store.saveTemplate({ id: 'beta', name: 'Beta', content: 'b' });

    const all = store.exportTemplates(null, { includeBuiltIn: true });
    expect(all.templates).toHaveLength(16);
    expect(all.templates.filter((t) => t.builtIn)).toHaveLength(14);

    const filteredCustom = store.exportTemplates(['alpha']);
    expect(filteredCustom.templates.map((t) => t.id)).toEqual(['alpha']);

    const filteredMixed = store.exportTemplates(['alpha', 'changelog', 'missing'], {
      includeBuiltIn: true,
    });
    expect(filteredMixed.templates.map((t) => t.id)).toEqual(['changelog', 'alpha']);

    const optionsObject = store.exportTemplates({ includeBuiltIn: true });
    expect(optionsObject.templates).toHaveLength(16);
    expect(optionsObject.templates.filter((t) => t.builtIn)).toHaveLength(14);
  });

  test('exports an empty template list when no custom templates exist', () => {
    const { store } = createTempStore();
    const exported = store.exportTemplates(null);
    expect(exported).toEqual({
      version: FILE_VERSION,
      exportedAt: formatIstIso(NOW),
      templates: [],
    });
  });

  test('round-trips an export through importTemplates', () => {
    const { store } = createTempStore();
    store.saveTemplate({
      name: 'Round Trip',
      description: 'desc',
      category: 'Writing',
      content: '# Round Trip\n',
    });
    const exported = store.exportTemplates(null);

    const { store: other } = createTempStore();
    const result = other.importTemplates(exported);
    expect(result.imported).toBe(1);
    expect(other.getTemplate('round-trip')).toMatchObject({
      name: 'Round Trip',
      description: 'desc',
      category: 'Writing',
      content: '# Round Trip\n',
      builtIn: false,
    });
    expect(other.getTemplate('round-trip').createdAt).toBe(exported.templates[0].createdAt);
  });
});

describe('TemplateStore helpers', () => {
  test('slugify normalizes accents, punctuation and whitespace', () => {
    expect(slugify('  Café Guide!!  ')).toBe('cafe-guide');
    expect(slugify('API Docs v2.0')).toBe('api-docs-v2-0');
    expect(slugify('___')).toBe('');
    expect(slugify('a'.repeat(100))).toHaveLength(60);
  });

  test('formatIstIso keeps the +05:30 offset', () => {
    expect(formatIstIso(0)).toBe('1970-01-01T05:30:00.000+05:30');
  });
});

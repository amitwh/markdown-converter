const fs = require('fs');
const path = require('path');
const {
  validateManifest,
  SUPPORTED_API_VERSIONS,
  DEFAULT_API_VERSION,
  ALLOWED_PERMISSIONS,
  ALLOWED_SETTING_TYPES,
} = require('../src/plugins/manifest-validator');
const { PluginLoader } = require('../src/plugins/plugin-loader');

const VALID_MINIMAL = {
  id: 'test-plugin',
  name: 'Test Plugin',
  version: '1.0.0',
  description: 'A test plugin',
};

const VALID_V2 = {
  id: 'full-plugin',
  name: 'Full Plugin',
  version: '2.1.0-beta.1+build.5',
  description: 'Exercises every optional manifest field',
  icon: 'puzzle',
  apiVersion: 2,
  extensionPoints: {
    sidebar: [
      { id: 'panel', title: 'Panel', order: 20 },
      { id: 'other-panel', title: 'Other Panel' },
    ],
    commands: [
      { id: 'run', label: 'Run It', shortcut: 'Ctrl+Alt+R', handler: 'run' },
      { id: 'clear', label: 'Clear' },
    ],
    statusBar: { indicators: ['timer'] },
  },
  settings: [
    { key: 'name', type: 'string', default: 'world', label: 'Name' },
    { key: 'count', type: 'number', default: 3, label: 'Count' },
    { key: 'enabled', type: 'boolean', default: true, label: 'Enabled' },
    { key: 'theme', type: 'select', default: 'dark', label: 'Theme' },
  ],
  permissions: ['filesystem:read', 'network', 'clipboard'],
  entry: 'dist/index.js',
};

function errorsOf(manifest, options) {
  return validateManifest(manifest, options).errors;
}

describe('manifest-validator', () => {
  test('exposes SDK constants', () => {
    expect(SUPPORTED_API_VERSIONS).toEqual([1, 2]);
    expect(DEFAULT_API_VERSION).toBe(1);
    expect(ALLOWED_PERMISSIONS).toEqual([
      'filesystem:read',
      'filesystem:write',
      'network',
      'clipboard',
      'notifications',
    ]);
    expect(ALLOWED_SETTING_TYPES).toEqual(['string', 'number', 'boolean', 'select']);
  });

  test('accepts a minimal manifest and normalizes apiVersion to 1', () => {
    const manifest = { ...VALID_MINIMAL };
    const result = validateManifest(manifest);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual(['Manifest does not declare apiVersion; defaulting to 1']);
    expect(result.normalized).toEqual({ ...VALID_MINIMAL, apiVersion: 1 });
    expect(result.normalized).not.toBe(manifest);
    expect(manifest.apiVersion).toBeUndefined();
  });

  test('accepts a full v2 manifest and deep-clones containers in normalized output', () => {
    const manifest = JSON.parse(JSON.stringify(VALID_V2));
    const result = validateManifest(manifest);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.normalized).toEqual(VALID_V2);
    expect(result.normalized).not.toBe(manifest);
    expect(result.normalized.extensionPoints).not.toBe(manifest.extensionPoints);
    expect(result.normalized.extensionPoints.sidebar[0]).not.toBe(
      manifest.extensionPoints.sidebar[0]
    );
    expect(result.normalized.extensionPoints.statusBar).toEqual({ indicators: ['timer'] });
    expect(result.normalized.settings).not.toBe(manifest.settings);
    expect(result.normalized.settings[0]).not.toBe(manifest.settings[0]);
    expect(result.normalized.permissions).not.toBe(manifest.permissions);
  });

  test('rejects non-object manifests without throwing', () => {
    for (const value of [null, undefined, [], 'plugin', 42]) {
      const result = validateManifest(value);
      expect(result.valid).toBe(false);
      expect(result.errors).toEqual(['Manifest must be an object']);
      expect(result.normalized).toBeUndefined();
    }
  });

  test('reports missing required fields with legacy messages', () => {
    for (const field of ['id', 'name', 'version', 'description']) {
      const manifest = { ...VALID_MINIMAL };
      delete manifest[field];
      const result = validateManifest(manifest);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(`Manifest missing required field: ${field}`);
      expect(result.normalized).toBeUndefined();
    }
  });

  test('rejects empty, whitespace-only and oversized required strings', () => {
    expect(errorsOf({ ...VALID_MINIMAL, name: '   ' })).toEqual([
      'Manifest field "name" must be a non-empty string',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, description: ' \t ' })).toEqual([
      'Manifest field "description" must be a non-empty string',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, name: 'a'.repeat(121) })).toEqual([
      'Manifest field "name" must be at most 120 characters',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, description: 'a'.repeat(501) })).toEqual([
      'Manifest field "description" must be at most 500 characters',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, id: 123 })).toEqual([
      'Manifest field "id" must be a string',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, name: 123 })).toEqual([
      'Manifest field "name" must be a string',
    ]);
  });

  test('validates id format and length', () => {
    expect(validateManifest({ ...VALID_MINIMAL, id: 'my.plugin_v2-test' }).valid).toBe(true);
    expect(validateManifest({ ...VALID_MINIMAL, id: '_sample' }).valid).toBe(true);
    expect(validateManifest({ ...VALID_MINIMAL, id: 'a'.repeat(80) }).valid).toBe(true);

    for (const badId of ['Bad-ID', '-leading', '.dot', 'has space', 'a'.repeat(81), 'é']) {
      const result = validateManifest({ ...VALID_MINIMAL, id: badId });
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toMatch(/Manifest field "id" must/);
    }
  });

  test('rejects duplicate ids from loadedIds (Set or array)', () => {
    const setResult = validateManifest(VALID_MINIMAL, {
      loadedIds: new Set(['test-plugin']),
    });
    expect(setResult.valid).toBe(false);
    expect(setResult.errors).toEqual(['Duplicate plugin id: "test-plugin"']);

    const arrayResult = validateManifest(VALID_MINIMAL, { loadedIds: ['test-plugin'] });
    expect(arrayResult.valid).toBe(false);
    expect(arrayResult.errors).toEqual(['Duplicate plugin id: "test-plugin"']);
  });

  test('validates semver-ish versions', () => {
    for (const version of ['0.0.1', '1.2.3', '10.20.30-rc.1', '1.0.0+build']) {
      expect(validateManifest({ ...VALID_MINIMAL, version }).valid).toBe(true);
    }
    for (const version of ['v1.0.0', '1.0', '1.0.0.0', '1.0.x', 'latest', ' 1.0.0']) {
      const result = validateManifest({ ...VALID_MINIMAL, version });
      expect(result.valid).toBe(false);
      expect(result.errors).toEqual([
        'Manifest field "version" must be a semver string matching MAJOR.MINOR.PATCH',
      ]);
    }
    expect(errorsOf({ ...VALID_MINIMAL, version: 100 })).toEqual([
      'Manifest field "version" must be a string',
    ]);
  });

  test('validates optional icon', () => {
    expect(validateManifest({ ...VALID_MINIMAL, icon: 'star' }).valid).toBe(true);
    expect(errorsOf({ ...VALID_MINIMAL, icon: 7 })).toEqual([
      'Manifest field "icon" must be a string',
    ]);
  });

  test('validates apiVersion 1 and 2, rejecting unsupported and non-integer values', () => {
    expect(validateManifest({ ...VALID_MINIMAL, apiVersion: 1 }).warnings).toEqual([]);
    expect(validateManifest({ ...VALID_MINIMAL, apiVersion: 2 }).warnings).toEqual([]);
    expect(validateManifest({ ...VALID_MINIMAL, apiVersion: 2 }).normalized.apiVersion).toBe(2);

    expect(errorsOf({ ...VALID_MINIMAL, apiVersion: 3 })).toEqual([
      'Unsupported apiVersion: 3 (supported: 1, 2)',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, apiVersion: 0 })).toEqual([
      'Unsupported apiVersion: 0 (supported: 1, 2)',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, apiVersion: 1.5 })).toEqual([
      'Manifest field "apiVersion" must be an integer number',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, apiVersion: '2' })).toEqual([
      'Manifest field "apiVersion" must be an integer number',
    ]);
  });

  test('validates extensionPoints container shape', () => {
    expect(errorsOf({ ...VALID_MINIMAL, extensionPoints: [] })).toEqual([
      'Manifest field "extensionPoints" must be an object',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, extensionPoints: 'none' })).toEqual([
      'Manifest field "extensionPoints" must be an object',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, extensionPoints: { sidebar: 'nope' } })).toEqual([
      'Manifest field "extensionPoints.sidebar" must be an array',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, extensionPoints: { commands: 'nope' } })).toEqual([
      'Manifest field "extensionPoints.commands" must be an array',
    ]);
  });

  test('validates sidebar entries and duplicate ids', () => {
    expect(
      validateManifest({
        ...VALID_MINIMAL,
        extensionPoints: {
          sidebar: [{ id: 'chat', title: 'Chat', order: 1 }],
        },
      })
    ).toMatchObject({ valid: true });

    const base = { ...VALID_MINIMAL, extensionPoints: { sidebar: [] } };
    expect(
      errorsOf({
        ...base,
        extensionPoints: { sidebar: ['bad'] },
      })
    ).toEqual(['Manifest field "extensionPoints.sidebar[0]" must be an object']);
    expect(
      errorsOf({
        ...base,
        extensionPoints: { sidebar: [{ title: 'No ID' }] },
      })
    ).toEqual(['Manifest field "extensionPoints.sidebar[0].id" is required']);
    expect(
      errorsOf({
        ...base,
        extensionPoints: { sidebar: [{ id: 'Bad ID', title: 'Bad' }] },
      })
    ).toEqual([
      expect.stringMatching(/Manifest field "extensionPoints\.sidebar\[0\]\.id" must match/),
    ]);
    expect(
      errorsOf({
        ...base,
        extensionPoints: { sidebar: [{ id: 'chat', title: '   ' }] },
      })
    ).toEqual(['Manifest field "extensionPoints.sidebar[0].title" must be a non-empty string']);
    expect(
      errorsOf({
        ...base,
        extensionPoints: { sidebar: [{ id: 'chat', title: 'Chat', order: 'first' }] },
      })
    ).toEqual(['Manifest field "extensionPoints.sidebar[0].order" must be a finite number']);
    expect(
      errorsOf({
        ...base,
        extensionPoints: {
          sidebar: [
            { id: 'chat', title: 'Chat' },
            { id: 'chat', title: 'Duplicate' },
          ],
        },
      })
    ).toEqual(['Duplicate sidebar id: "chat"']);
  });

  test('validates command entries and duplicate ids', () => {
    expect(
      validateManifest({
        ...VALID_MINIMAL,
        extensionPoints: {
          commands: [
            { id: 'run', label: 'Run', shortcut: '', handler: 'run' },
            { id: 'stop', label: 'Stop' },
          ],
        },
      })
    ).toMatchObject({ valid: true });

    const errors = errorsOf({
      ...VALID_MINIMAL,
      extensionPoints: {
        commands: [
          { id: 'run', label: 'Run', shortcut: 5, handler: 9 },
          { id: 'run', label: ' ' },
          { id: 'Bad ID', label: 'Bad' },
          'nope',
        ],
      },
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        'Manifest field "extensionPoints.commands[0].shortcut" must be a string',
        'Manifest field "extensionPoints.commands[0].handler" must be a string',
        'Duplicate command id: "run"',
        'Manifest field "extensionPoints.commands[1].label" must be a non-empty string',
        expect.stringMatching(/extensionPoints\.commands\[2\]\.id" must match/),
        'Manifest field "extensionPoints.commands[3]" must be an object',
      ])
    );
  });

  test('validates settings entries, types, defaults and duplicate keys', () => {
    expect(
      validateManifest({
        ...VALID_MINIMAL,
        settings: [
          { key: 'name', type: 'string', default: '', label: 'Name' },
          { key: 'count', type: 'number', default: 0, label: 'Count' },
          { key: 'flag', type: 'boolean', default: false, label: 'Flag' },
          { key: 'mode', type: 'select', default: 'a', label: 'Mode' },
        ],
      })
    ).toMatchObject({ valid: true });

    expect(errorsOf({ ...VALID_MINIMAL, settings: 'nope' })).toEqual([
      'Manifest field "settings" must be an array',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, settings: ['nope'] })).toEqual([
      'Manifest field "settings[0]" must be an object',
    ]);

    const errors = errorsOf({
      ...VALID_MINIMAL,
      settings: [
        { type: 'string', default: 'x', label: 'No key' },
        { key: '1bad', type: 'string', default: 'x', label: 'Bad key' },
        { key: 'dup', type: 'string', default: 'x', label: 'First' },
        { key: 'dup', type: 'wat', label: 'Second' },
        { key: 'missingDefault', type: 'number', label: 'Missing default' },
        { key: 'wrongDefault', type: 'number', default: 'x', label: 'Wrong default' },
        { key: 'badBool', type: 'boolean', default: 1, label: 'Bad bool' },
        { key: 'badSelect', type: 'select', default: 2, label: 'Bad select' },
      ],
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        'Manifest field "settings[0].key" is required',
        expect.stringMatching(/settings\[1\]\.key" must match/),
        'Duplicate setting key: "dup"',
        expect.stringMatching(
          /settings\[3\]\.type" must be one of: string, number, boolean, select/
        ),
        'Manifest field "settings[4].default" is required',
        'Manifest field "settings[5].default" must be a valid number value',
        'Manifest field "settings[6].default" must be a valid boolean value',
        'Manifest field "settings[7].default" must be a valid select value',
      ])
    );
  });

  test('treats unknown permissions as warnings and validates permission entries', () => {
    const unknown = validateManifest({
      ...VALID_MINIMAL,
      permissions: ['network', 'telemetry', 'gpu'],
    });
    expect(unknown.valid).toBe(true);
    expect(unknown.warnings).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Unknown permission: "telemetry"/),
        expect.stringMatching(/Unknown permission: "gpu"/),
      ])
    );
    expect(unknown.normalized.permissions).toEqual(['network', 'telemetry', 'gpu']);

    const allowed = validateManifest({
      ...VALID_MINIMAL,
      permissions: [...ALLOWED_PERMISSIONS],
    });
    expect(allowed.valid).toBe(true);
    expect(allowed.warnings).toEqual(
      expect.arrayContaining(['Manifest does not declare apiVersion; defaulting to 1'])
    );
    expect(allowed.warnings.some((warning) => warning.startsWith('Unknown permission'))).toBe(
      false
    );

    expect(errorsOf({ ...VALID_MINIMAL, permissions: 'network' })).toEqual([
      'Manifest field "permissions" must be an array',
    ]);
    expect(errorsOf({ ...VALID_MINIMAL, permissions: ['', 5] })).toEqual([
      'Manifest field "permissions[0]" must be a non-empty string',
      'Manifest field "permissions[1]" must be a non-empty string',
    ]);
  });

  test('validates entry as a safe relative path', () => {
    for (const entry of ['index.js', 'dist/index.js', './dist/index.js', 'lib\\entry.js']) {
      expect(validateManifest({ ...VALID_MINIMAL, entry }).valid).toBe(true);
    }
    for (const entry of [
      '',
      '/etc/passwd',
      '\\windows\\system32',
      'C:\\plugin\\index.js',
      'file:///index.js',
      '../outside.js',
      'a/../../b.js',
      'a\\..\\b.js',
      'bad\0path.js',
    ]) {
      const result = validateManifest({ ...VALID_MINIMAL, entry });
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toMatch(/Manifest field "entry"/);
    }
    expect(errorsOf({ ...VALID_MINIMAL, entry: 42 })).toEqual([
      'Manifest field "entry" must be a non-empty relative path',
    ]);
  });

  test('ignores unknown top-level and extensionPoint fields', () => {
    const result = validateManifest({
      ...VALID_MINIMAL,
      author: 'someone',
      futureField: { anything: true },
      extensionPoints: {
        statusBar: { indicators: ['word-count'] },
        exportFormats: [{ id: 'summary', label: 'Summary', extension: 'txt' }],
      },
    });
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.normalized.futureField).toEqual({ anything: true });
    expect(result.normalized.extensionPoints.exportFormats).toHaveLength(1);
  });

  test('all built-in manifests validate successfully', () => {
    const builtInDir = path.join(__dirname, '..', 'src', 'plugins', 'built-in');
    const dirs = fs
      .readdirSync(builtInDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(dirs.length).toBeGreaterThan(0);

    for (const dir of dirs) {
      const manifestPath = path.join(builtInDir, dir, 'manifest.json');
      if (!fs.existsSync(manifestPath)) continue;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const result = validateManifest(manifest);
      expect({ dir, errors: result.errors }).toEqual({ dir, errors: [] });
      expect(result.valid).toBe(true);
      expect(result.normalized.id).toBe(manifest.id);
    }
  });

  test('PluginLoader rejects invalid manifests with validator messages', () => {
    const loader = new PluginLoader([]);

    expect(() => loader.validateManifest({ ...VALID_MINIMAL, id: 'Bad ID' })).toThrow(
      /^Invalid plugin manifest: Manifest field "id" must match/
    );
    expect(() => loader.validateManifest({ ...VALID_MINIMAL, version: '1.0' })).toThrow(
      /^Invalid plugin manifest: Manifest field "version" must be a semver string/
    );
    expect(() => loader.validateManifest({ ...VALID_MINIMAL, apiVersion: 3 })).toThrow(
      /^Invalid plugin manifest: Unsupported apiVersion: 3/
    );
    expect(() => loader.validateManifest({ ...VALID_MINIMAL, entry: '../x.js' })).toThrow(
      /^Invalid plugin manifest: Manifest field "entry" must not contain "\.\." segments/
    );
    expect(() =>
      loader.validateManifest({
        ...VALID_MINIMAL,
        extensionPoints: {
          sidebar: [
            { id: 'chat', title: 'Chat' },
            { id: 'chat', title: 'Dup' },
          ],
        },
      })
    ).toThrow(/^Invalid plugin manifest: Duplicate sidebar id: "chat"/);
    expect(() => loader.validateManifest(null)).toThrow(
      'Invalid plugin manifest: manifest must be an object'
    );
  });

  test('PluginLoader preserves legacy missing-field and duplicate-id messages', () => {
    const loader = new PluginLoader([]);
    expect(() => loader.validateManifest({ ...VALID_MINIMAL, id: undefined })).toThrow(
      'Manifest missing required field: id'
    );
    expect(() => loader.validateManifest({ ...VALID_MINIMAL, name: '' })).toThrow(
      'Manifest missing required field: name'
    );
    expect(() => loader.validateManifest({ ...VALID_MINIMAL, version: undefined })).toThrow(
      'Manifest missing required field: version'
    );
    expect(() => loader.validateManifest({ ...VALID_MINIMAL, description: '' })).toThrow(
      'Manifest missing required field: description'
    );

    loader.loadedIds = new Set(['test-plugin']);
    expect(() => loader.validateManifest(VALID_MINIMAL)).toThrow(
      'Duplicate plugin id: "test-plugin"'
    );
  });

  test('PluginLoader accepts valid v2 and minimal manifests', () => {
    const loader = new PluginLoader([]);
    expect(loader.validateManifest(VALID_MINIMAL)).toBe(true);
    expect(loader.validateManifest(VALID_V2)).toBe(true);
  });
});

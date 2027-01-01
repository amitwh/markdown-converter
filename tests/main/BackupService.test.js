/**
 * @jest-environment node
 *
 * BackupService tests — backup archive creation, inspection, restore,
 * rollback safety and portable data-directory resolution.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');
const BackupService = require('../../src/main/BackupService');

function makeTempDir(prefix = 'pw-backup-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function seedUserData(dir) {
  fs.mkdirSync(path.join(dir, 'notes', 'daily'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'notes', 'templates'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'logos'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify(
      {
        theme: 'atomonelight',
        vimMode: true,
        localOnlyMode: true,
        exportPresets: [{ name: 'Print A4' }],
        'plugins.ai-assistant.promptLibrary': { custom: [{ id: 'p1', title: 'Mine' }] },
        'plugins.ai-assistant.apiKey': 'pwenc:v1:ZW5jcnlwdGVk',
        'plugins.ai-assistant.profiles': { openai: { apiKey: 'pwenc:v1:cHJvZmlsZQ==' } },
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(dir, 'snippets.json'),
    JSON.stringify([{ id: 's1', name: 'Signature', content: '-- Amit' }])
  );
  fs.writeFileSync(
    path.join(dir, 'custom-templates.json'),
    JSON.stringify({ templates: [{ id: 't1', name: 'My Template' }] })
  );
  fs.writeFileSync(path.join(dir, 'notes', 'quick-notes.md'), '# Quick notes\n\nRemember this.\n');
  fs.writeFileSync(path.join(dir, 'notes', 'daily', '2027-01-01.md'), '# Daily\n\nEntry.\n');
  fs.writeFileSync(path.join(dir, 'notes', 'templates', 'daily.md'), '# Daily template\n');
  fs.writeFileSync(
    path.join(dir, 'logos', 'header.png'),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
  );
}

describe('resolvePortableDataDir', () => {
  let tmp;
  beforeEach(() => {
    tmp = makeTempDir('pw-portable-');
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('returns null when no override is present', () => {
    const result = BackupService.resolvePortableDataDir({ argv: ['electron', '.'], env: {} });
    expect(result.dataDir).toBeNull();
    expect(result.portable).toBe(false);
    expect(result.source).toBe('');
  });

  test('resolves --data-dir=<path> and creates the directory', () => {
    const target = path.join(tmp, 'custom-data');
    const result = BackupService.resolvePortableDataDir({
      argv: ['pageweaver', `--data-dir=${target}`],
      env: {},
    });
    expect(result.dataDir).toBe(target);
    expect(result.source).toBe('cli');
    expect(result.portable).toBe(true);
    expect(fs.existsSync(target)).toBe(true);
  });

  test('resolves --user-data-dir <path> (two-argument form)', () => {
    const target = path.join(tmp, 'two-arg');
    const result = BackupService.resolvePortableDataDir({
      argv: ['pageweaver', '--user-data-dir', target],
      env: {},
    });
    expect(result.dataDir).toBe(target);
    expect(result.source).toBe('cli');
  });

  test('uses PAGEWEAVER_DATA_DIR when no CLI flag is given', () => {
    const target = path.join(tmp, 'env-dir');
    const result = BackupService.resolvePortableDataDir({
      argv: ['pageweaver'],
      env: { PAGEWEAVER_DATA_DIR: target },
    });
    expect(result.dataDir).toBe(target);
    expect(result.source).toBe('env');
  });

  test('CLI flag takes priority over environment', () => {
    const cli = path.join(tmp, 'cli');
    const env = path.join(tmp, 'env');
    const result = BackupService.resolvePortableDataDir({
      argv: ['pageweaver', `--data-dir=${cli}`],
      env: { PAGEWEAVER_DATA_DIR: env, PORTABLE_EXECUTABLE_DIR: path.join(tmp, 'port') },
    });
    expect(result.dataDir).toBe(cli);
    expect(result.source).toBe('cli');
  });

  test('uses PORTABLE_EXECUTABLE_DIR for electron-builder portable builds', () => {
    const portableDir = path.join(tmp, 'usb');
    fs.mkdirSync(portableDir, { recursive: true });
    const result = BackupService.resolvePortableDataDir({
      argv: ['pageweaver.exe'],
      env: { PORTABLE_EXECUTABLE_DIR: portableDir },
    });
    expect(result.dataDir).toBe(path.join(portableDir, 'PageWeaverData'));
    expect(result.source).toBe('portable');
    expect(result.portable).toBe(true);
  });

  test('reports a warning when the data directory cannot be created', () => {
    const blocker = path.join(tmp, 'file-blocker');
    fs.writeFileSync(blocker, 'not a directory');
    const result = BackupService.resolvePortableDataDir({
      argv: ['pageweaver', `--data-dir=${path.join(blocker, 'child')}`],
      env: {},
    });
    expect(result.dataDir).toBeNull();
    expect(result.warning).toMatch(/Could not use data directory/);
  });
});

describe('createBackupArchive', () => {
  let tmp, userData;
  beforeEach(() => {
    tmp = makeTempDir();
    userData = path.join(tmp, 'userdata');
    fs.mkdirSync(userData, { recursive: true });
    seedUserData(userData);
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('creates a versioned archive with manifest and all data categories', async () => {
    const now = new Date('2027-01-01T10:00:00.000Z');
    const result = await BackupService.createBackupArchive({
      userDataDir: userData,
      appVersion: '5.0.0',
      now,
    });
    expect(result.success).toBe(true);
    expect(result.fileCount).toBe(7);
    expect(result.manifest).toMatchObject({
      app: 'pageweaver',
      schemaVersion: 1,
      appVersion: '5.0.0',
      createdAt: '2027-01-01T15:30:00+05:30',
      includeKeys: true,
      encryptedKeysIncluded: true,
    });
    expect(result.manifest.categories).toMatchObject({
      settings: 1,
      snippets: 1,
      templates: 2,
      notes: 2,
      logos: 1,
    });

    const zip = await JSZip.loadAsync(result.bytes);
    expect(zip.file('manifest.json')).not.toBeNull();
    expect(zip.file('data/settings.json')).not.toBeNull();
    expect(zip.file('data/snippets.json')).not.toBeNull();
    expect(zip.file('data/custom-templates.json')).not.toBeNull();
    expect(zip.file('data/notes/quick-notes.md')).not.toBeNull();
    expect(zip.file('data/notes/daily/2027-01-01.md')).not.toBeNull();
    expect(zip.file('data/notes/templates/daily.md')).not.toBeNull();
    expect(zip.file('data/logos/header.png')).not.toBeNull();

    const settings = JSON.parse(await zip.file('data/settings.json').async('string'));
    expect(settings).toMatchObject({ theme: 'atomonelight', vimMode: true, localOnlyMode: true });
    expect(settings['plugins.ai-assistant.apiKey']).toBe('pwenc:v1:ZW5jcnlwdGVk');
    expect(settings.exportPresets).toEqual([{ name: 'Print A4' }]);
  });

  test('can exclude encrypted API keys while keeping prompts and presets', async () => {
    const result = await BackupService.createBackupArchive({
      userDataDir: userData,
      includeKeys: false,
    });
    expect(result.success).toBe(true);
    expect(result.manifest.encryptedKeysIncluded).toBe(false);
    const zip = await JSZip.loadAsync(result.bytes);
    const settings = JSON.parse(await zip.file('data/settings.json').async('string'));
    expect(settings['plugins.ai-assistant.apiKey']).toBeUndefined();
    expect(settings['plugins.ai-assistant.profiles']).toBeUndefined();
    expect(settings['plugins.ai-assistant.promptLibrary']).toBeTruthy();
    expect(settings.exportPresets).toBeTruthy();
  });

  test('honours category include filters', async () => {
    const result = await BackupService.createBackupArchive({
      userDataDir: userData,
      include: { notes: false, logos: false, snippets: false },
    });
    expect(result.success).toBe(true);
    const zip = await JSZip.loadAsync(result.bytes);
    expect(zip.file('data/settings.json')).not.toBeNull();
    expect(zip.file('data/custom-templates.json')).not.toBeNull();
    expect(zip.file('data/snippets.json')).toBeNull();
    expect(zip.file('data/notes/quick-notes.md')).toBeNull();
    expect(zip.file('data/logos/header.png')).toBeNull();
  });

  test('fails loudly when settings.json is corrupt JSON', async () => {
    fs.writeFileSync(path.join(userData, 'settings.json'), '{ not json');
    const result = await BackupService.createBackupArchive({ userDataDir: userData });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/settings\.json is not valid JSON/);
  });

  test('handles an empty user data directory', async () => {
    const empty = path.join(tmp, 'empty');
    fs.mkdirSync(empty);
    const result = await BackupService.createBackupArchive({ userDataDir: empty });
    expect(result.success).toBe(true);
    expect(result.fileCount).toBe(0);
    expect(result.manifest.categories).toEqual({
      settings: 0,
      snippets: 0,
      templates: 0,
      notes: 0,
      logos: 0,
    });
  });
});

describe('inspectBackupArchive and restoreBackupArchive', () => {
  let tmp, source, target;
  let archive;
  beforeEach(async () => {
    tmp = makeTempDir();
    source = path.join(tmp, 'source');
    target = path.join(tmp, 'target');
    fs.mkdirSync(source, { recursive: true });
    fs.mkdirSync(target, { recursive: true });
    seedUserData(source);
    const created = await BackupService.createBackupArchive({
      userDataDir: source,
      appVersion: '5.0.0',
      now: new Date('2027-01-01T10:00:00.000Z'),
    });
    archive = created.bytes;
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('inspects a valid backup', async () => {
    const inspected = await BackupService.inspectBackupArchive(archive);
    expect(inspected.success).toBe(true);
    expect(inspected.fileCount).toBe(7);
    expect(inspected.manifest.appVersion).toBe('5.0.0');
    expect(inspected.files.map((file) => file.rel)).toContain('notes/daily/2027-01-01.md');
  });

  test('restores into an empty data directory without a rollback backup', async () => {
    const result = await BackupService.restoreBackupArchive(archive, {
      userDataDir: target,
      now: new Date('2027-01-01T11:00:00.000Z'),
    });
    expect(result.success).toBe(true);
    expect(result.restoredFiles).toBe(7);
    expect(result.rollbackBackupPath).toBeNull();
    expect(result.requiresRestart).toBe(true);
    expect(result.restoredCategories).toMatchObject({ settings: 1, snippets: 1, logos: 1 });

    expect(fs.readFileSync(path.join(target, 'notes', 'daily', '2027-01-01.md'), 'utf-8')).toBe(
      '# Daily\n\nEntry.\n'
    );
    expect(fs.readFileSync(path.join(target, 'logos', 'header.png'))).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
    );
    const settings = JSON.parse(fs.readFileSync(path.join(target, 'settings.json'), 'utf-8'));
    expect(settings.localOnlyMode).toBe(true);
  });

  test('overwrites existing data in replace mode and saves a rollback backup first', async () => {
    fs.writeFileSync(
      path.join(target, 'settings.json'),
      JSON.stringify({ theme: 'old-theme', marker: 'before-restore' })
    );
    fs.mkdirSync(path.join(target, 'notes', 'daily'), { recursive: true });
    fs.writeFileSync(path.join(target, 'notes', 'daily', 'stale.md'), 'stale note');
    fs.mkdirSync(path.join(target, 'notes', 'templates'), { recursive: true });
    fs.writeFileSync(path.join(target, 'notes', 'templates', 'keep-template.md'), 'template');

    const result = await BackupService.restoreBackupArchive(archive, {
      userDataDir: target,
      now: new Date('2027-01-01T11:00:00.000Z'),
    });
    expect(result.success).toBe(true);
    expect(result.rollbackBackupPath).toMatch(/backups[\\/]pre-restore-2027-01-01-16-30-00\.zip$/);
    expect(fs.existsSync(result.rollbackBackupPath)).toBe(true);

    // Rollback archive captures the pre-restore state.
    const rollback = await BackupService.inspectBackupArchive(
      fs.readFileSync(result.rollbackBackupPath)
    );
    expect(rollback.success).toBe(true);
    const rollbackZip = await JSZip.loadAsync(fs.readFileSync(result.rollbackBackupPath));
    const rollbackSettings = JSON.parse(
      await rollbackZip.file('data/settings.json').async('string')
    );
    expect(rollbackSettings.marker).toBe('before-restore');

    const settings = JSON.parse(fs.readFileSync(path.join(target, 'settings.json'), 'utf-8'));
    expect(settings.theme).toBe('atomonelight');
    expect(fs.existsSync(path.join(target, 'notes', 'daily', 'stale.md'))).toBe(false);
    expect(
      fs.readFileSync(path.join(target, 'notes', 'daily', '2027-01-01.md'), 'utf-8')
    ).toContain('Entry.');
    // Templates present in the backup replace the current templates folder.
    expect(fs.existsSync(path.join(target, 'notes', 'templates', 'keep-template.md'))).toBe(false);
    expect(fs.existsSync(path.join(target, 'notes', 'templates', 'daily.md'))).toBe(true);
  });

  test('merge mode keeps extra current notes while overwriting matching files', async () => {
    fs.mkdirSync(path.join(target, 'notes', 'daily'), { recursive: true });
    fs.writeFileSync(path.join(target, 'notes', 'daily', 'extra.md'), 'keep me');
    fs.writeFileSync(path.join(target, 'notes', 'daily', '2027-01-01.md'), 'old version');

    const result = await BackupService.restoreBackupArchive(archive, {
      userDataDir: target,
      mode: 'merge',
    });
    expect(result.success).toBe(true);
    expect(fs.existsSync(path.join(target, 'notes', 'daily', 'extra.md'))).toBe(true);
    expect(
      fs.readFileSync(path.join(target, 'notes', 'daily', '2027-01-01.md'), 'utf-8')
    ).toContain('Entry.');
  });

  test('creates an archive with no notes and does not wipe current notes on restore', async () => {
    const settingsOnly = path.join(tmp, 'settings-only');
    fs.mkdirSync(settingsOnly, { recursive: true });
    fs.writeFileSync(path.join(settingsOnly, 'settings.json'), JSON.stringify({ theme: 'dark' }));
    const small = await BackupService.createBackupArchive({ userDataDir: settingsOnly });

    fs.mkdirSync(path.join(target, 'notes', 'daily'), { recursive: true });
    fs.writeFileSync(path.join(target, 'notes', 'daily', 'keep.md'), 'keep');
    const result = await BackupService.restoreBackupArchive(small.bytes, { userDataDir: target });
    expect(result.success).toBe(true);
    expect(fs.existsSync(path.join(target, 'notes', 'daily', 'keep.md'))).toBe(true);
    const settings = JSON.parse(fs.readFileSync(path.join(target, 'settings.json'), 'utf-8'));
    expect(settings.theme).toBe('dark');
  });

  test('rejects invalid, non-PageWeaver, newer-schema and unsafe archives', async () => {
    expect((await BackupService.inspectBackupArchive(Buffer.from('not a zip'))).success).toBe(
      false
    );

    const noManifest = new JSZip();
    noManifest.file('data/settings.json', '{}');
    const noManifestBytes = await noManifest.generateAsync({ type: 'nodebuffer' });
    expect((await BackupService.inspectBackupArchive(noManifestBytes)).error).toMatch(
      /missing manifest/
    );

    const wrongApp = new JSZip();
    wrongApp.file('manifest.json', JSON.stringify({ app: 'other', schemaVersion: 1 }));
    wrongApp.file('data/settings.json', '{}');
    const wrongAppBytes = await wrongApp.generateAsync({ type: 'nodebuffer' });
    expect((await BackupService.inspectBackupArchive(wrongAppBytes)).error).toMatch(
      /not a PageWeaver backup/
    );

    const newer = new JSZip();
    newer.file('manifest.json', JSON.stringify({ app: 'pageweaver', schemaVersion: 99 }));
    newer.file('data/settings.json', '{}');
    const newerBytes = await newer.generateAsync({ type: 'nodebuffer' });
    expect((await BackupService.inspectBackupArchive(newerBytes)).error).toMatch(
      /newer PageWeaver version/
    );

    const unsafe = new JSZip();
    unsafe.file('manifest.json', JSON.stringify({ app: 'pageweaver', schemaVersion: 1 }));
    unsafe.file('data/../../evil.js', 'bad');
    const unsafeBytes = await unsafe.generateAsync({ type: 'nodebuffer' });
    const unsafeResult = await BackupService.inspectBackupArchive(unsafeBytes);
    expect(unsafeResult.success).toBe(false);
    expect(unsafeResult.error).toMatch(/unsafe or unknown path/);

    const unknown = new JSZip();
    unknown.file('manifest.json', JSON.stringify({ app: 'pageweaver', schemaVersion: 1 }));
    unknown.file('data/other.json', '{}');
    const unknownBytes = await unknown.generateAsync({ type: 'nodebuffer' });
    expect((await BackupService.inspectBackupArchive(unknownBytes)).error).toMatch(
      /unsafe or unknown path/
    );
  });

  test('rejects a backup whose settings.json is corrupt without touching current data', async () => {
    const corrupt = new JSZip();
    corrupt.file('manifest.json', JSON.stringify({ app: 'pageweaver', schemaVersion: 1 }));
    corrupt.file('data/settings.json', '{ broken');
    const corruptBytes = await corrupt.generateAsync({ type: 'nodebuffer' });
    fs.writeFileSync(path.join(target, 'settings.json'), JSON.stringify({ keep: true }));
    const result = await BackupService.restoreBackupArchive(corruptBytes, { userDataDir: target });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not valid JSON/);
    const current = JSON.parse(fs.readFileSync(path.join(target, 'settings.json'), 'utf-8'));
    expect(current.keep).toBe(true);
  });

  test('normalizeEntryPath rejects traversal and absolute paths', () => {
    expect(BackupService.normalizeEntryPath('data/settings.json')).toEqual({
      zipPath: 'data/settings.json',
      rel: 'settings.json',
    });
    expect(BackupService.normalizeEntryPath('data/../evil.json')).toBeNull();
    expect(BackupService.normalizeEntryPath('data/notes/../../evil.md')).toBeNull();
    expect(BackupService.normalizeEntryPath('/data/settings.json')).toBeNull();
    expect(BackupService.normalizeEntryPath('C:/data/settings.json')).toBeNull();
    expect(BackupService.normalizeEntryPath('data/notes/../../../etc/passwd')).toBeNull();
    expect(BackupService.normalizeEntryPath('data/notes/daily/2027-01-01.md')).not.toBeNull();
    expect(BackupService.normalizeEntryPath('data/logos/header.png')).not.toBeNull();
  });
});

describe('getBackupStatus', () => {
  let tmp;
  beforeEach(() => {
    tmp = makeTempDir();
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('reports data directory, portable state, counts and encrypted key presence', () => {
    const userData = path.join(tmp, 'data');
    fs.mkdirSync(userData, { recursive: true });
    seedUserData(userData);
    const status = BackupService.getBackupStatus({
      userDataDir: userData,
      portableInfo: { portable: true, source: 'cli', warning: '' },
    });
    expect(status.success).toBe(true);
    expect(status.dataDir).toBe(userData);
    expect(status.portable).toBe(true);
    expect(status.source).toBe('cli');
    expect(status.available).toBe(true);
    expect(status.encryptedKeysPresent).toBe(true);
    expect(status.counts.settings).toBe(1);
    expect(status.counts.snippets).toBe(1);
    expect(status.counts.logos).toBe(1);
    expect(status.counts.notes).toBeGreaterThanOrEqual(2);
  });

  test('reports an empty data directory honestly', () => {
    const status = BackupService.getBackupStatus({ userDataDir: tmp });
    expect(status.available).toBe(false);
    expect(status.portable).toBe(false);
    expect(status.source).toBe('default');
    expect(status.encryptedKeysPresent).toBe(false);
  });
});

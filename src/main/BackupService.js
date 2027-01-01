'use strict';

/**
 * Backup, restore and portable data-directory support.
 *
 * Pure main-process module (no Electron imports). Backups are zip archives
 * with a versioned `manifest.json` plus `data/<relative userData path>`
 * entries. Only an explicit allowlist of user-data artefacts is archived:
 *
 *  - settings.json (app settings, AI prompt library, export presets, shortcut
 *    overrides, encrypted API-key envelopes unless `includeKeys: false`)
 *  - snippets.json (snippet manager)
 *  - custom-templates.json (user templates)
 *  - notes/** (quick notes, daily notes, daily-note templates)
 *  - logos/** (saved header/footer logos)
 *
 * Restore validates the manifest schema, rejects unsafe zip paths (traversal,
 * absolute paths, unknown locations), validates JSON entries, creates a
 * pre-restore rollback backup of current data, and writes files atomically.
 *
 * Portable data directory resolution reads `--data-dir=<path>` /
 * `--user-data-dir=<path>` (also `--data-dir <path>`), `PAGEWEAVER_DATA_DIR`,
 * then electron-builder's `PORTABLE_EXECUTABLE_DIR` (creating
 * `<dir>/PageWeaverData`).
 *
 * @module BackupService
 */

const fs = require('fs');
const pathUtil = require('path');
const AtomicFile = require('./AtomicFile');

const BACKUP_APP_ID = 'pageweaver';
const BACKUP_PRODUCT = 'ConcreteInfo PageWeaver';
const BACKUP_SCHEMA_VERSION = 1;
const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
const MAX_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_ENTRIES = 2000;
const MAX_WALK_DEPTH = 10;
const IST_OFFSET_MINUTES = 330;

const TOP_LEVEL_FILES = ['settings.json', 'snippets.json', 'custom-templates.json'];
const CATEGORIES = ['settings', 'snippets', 'templates', 'notes', 'logos'];

function istIso(date = new Date()) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MINUTES * 60 * 1000);
  return shifted.toISOString().replace(/\.\d{3}Z$/, '+05:30');
}

function fileStamp(date = new Date()) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MINUTES * 60 * 1000);
  return shifted
    .toISOString()
    .replace(/\.\d{3}Z$/, '')
    .replace(/[:T]/g, '-');
}

function defaultInclude(overrides = {}) {
  const result = {};
  for (const category of CATEGORIES) {
    result[category] = !(overrides && overrides[category] === false);
  }
  return result;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonObject(buffer, label) {
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(buffer).toString('utf-8'));
  } catch {
    throw new Error(`${label} is not valid JSON; cannot create a verified backup.`);
  }
  return parsed;
}

function categoryForRelativePath(rel) {
  if (rel === 'settings.json') return 'settings';
  if (rel === 'snippets.json') return 'snippets';
  if (rel === 'custom-templates.json') return 'templates';
  if (rel.startsWith('notes/templates/')) return 'templates';
  if (rel.startsWith('notes/')) return 'notes';
  if (rel.startsWith('logos/')) return 'logos';
  return '';
}

function isAllowedUserDataPath(rel) {
  if (typeof rel !== 'string' || !rel) return false;
  if (TOP_LEVEL_FILES.includes(rel)) return true;
  if (rel.startsWith('notes/') && rel.length > 'notes/'.length) return true;
  if (rel.startsWith('logos/') && rel.length > 'logos/'.length) return true;
  return false;
}

function normalizeEntryPath(entryName) {
  const normalized = String(entryName || '').replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null;
  if (normalized.includes('\0')) return null;
  const parts = normalized.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  if (parts[0] !== 'data' || parts.length < 2) return null;
  const rel = parts.slice(1).join('/');
  if (!isAllowedUserDataPath(rel)) return null;
  return { zipPath: normalized, rel };
}

function safeResolvedPath(userDataDir, rel, pathImpl = pathUtil) {
  const root = pathImpl.resolve(userDataDir);
  const target = pathImpl.resolve(root, ...rel.split('/'));
  const relative = pathImpl.relative(root, target);
  if (!relative || relative.startsWith('..') || pathImpl.isAbsolute(relative)) {
    throw new Error(`Refusing to access a path outside the data directory: ${rel}`);
  }
  return { root, target };
}

function writeBinaryAtomic(filePath, buffer, fsImpl = fs, pathImpl = pathUtil) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fsImpl.mkdirSync(pathImpl.dirname(filePath), { recursive: true });
    fsImpl.writeFileSync(tmp, buffer);
    fsImpl.renameSync(tmp, filePath);
    return true;
  } catch {
    try {
      fsImpl.unlinkSync(tmp);
    } catch {
      // best effort cleanup
    }
    return false;
  }
}

function walkDirectory(rootDir, relBase, fsImpl, pathImpl, out, options, depth = 0) {
  if (depth > MAX_WALK_DEPTH) {
    options.warnings.push(`Skipped ${relBase}: directory nesting is too deep.`);
    return;
  }
  let entries;
  try {
    entries = fsImpl.readdirSync(rootDir, { withFileTypes: true });
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      options.warnings.push(`Could not read ${relBase}: ${error.message}`);
    }
    return;
  }
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string') continue;
    if (entry.name.startsWith('.')) continue;
    const full = pathImpl.join(rootDir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (out.length >= MAX_ENTRIES) {
      options.warnings.push(`Stopped after ${MAX_ENTRIES} files; backup is incomplete.`);
      return;
    }
    let stat;
    try {
      stat = fsImpl.lstatSync(full);
    } catch (error) {
      options.warnings.push(`Could not inspect ${rel}: ${error.message}`);
      continue;
    }
    if (stat.isSymbolicLink()) {
      options.warnings.push(`Skipped symbolic link ${rel}.`);
      continue;
    }
    if (stat.isDirectory()) {
      walkDirectory(full, rel, fsImpl, pathImpl, out, options, depth + 1);
    } else if (stat.isFile()) {
      if (stat.size > MAX_ENTRY_BYTES) {
        options.warnings.push(
          `Skipped ${rel}: file exceeds the ${Math.round(MAX_ENTRY_BYTES / 1024 / 1024)} MB backup entry limit.`
        );
        continue;
      }
      out.push({ rel, fullPath: full, size: stat.size });
    }
  }
}

/**
 * Resolve an external/portable data directory from CLI flags or environment.
 *
 * @param {{ argv?: string[], env?: object, execPath?: string,
 *           mkdirSync?: Function, pathImpl?: object }} [options]
 * @returns {{ dataDir: string|null, source: 'cli'|'env'|'portable'|'',
 *            portable: boolean, warning: string }}
 */
function resolvePortableDataDir(options = {}) {
  const argv = Array.isArray(options.argv) ? options.argv.map((value) => String(value)) : [];
  const env = options.env && typeof options.env === 'object' ? options.env : {};
  const pathImpl = options.pathImpl || pathUtil;
  let rawDir = '';
  let source = '';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--data-dir' || arg === '--user-data-dir') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        rawDir = next;
        source = 'cli';
        i++;
      }
    } else if (arg.startsWith('--data-dir=')) {
      rawDir = arg.slice('--data-dir='.length);
      source = 'cli';
    } else if (arg.startsWith('--user-data-dir=')) {
      rawDir = arg.slice('--user-data-dir='.length);
      source = 'cli';
    }
  }
  if (!rawDir && typeof env.PAGEWEAVER_DATA_DIR === 'string' && env.PAGEWEAVER_DATA_DIR.trim()) {
    rawDir = env.PAGEWEAVER_DATA_DIR.trim();
    source = 'env';
  }
  if (
    !rawDir &&
    typeof env.PORTABLE_EXECUTABLE_DIR === 'string' &&
    env.PORTABLE_EXECUTABLE_DIR.trim()
  ) {
    rawDir = pathImpl.join(env.PORTABLE_EXECUTABLE_DIR.trim(), 'PageWeaverData');
    source = 'portable';
  }
  if (!rawDir || !rawDir.trim()) {
    return { dataDir: null, source: '', portable: false, warning: '' };
  }
  rawDir = rawDir.trim();
  if (rawDir.length > 1024) {
    return {
      dataDir: null,
      source: '',
      portable: false,
      warning: 'Ignored data directory: path is too long.',
    };
  }
  const resolved = pathImpl.resolve(rawDir);
  const mkdir = options.mkdirSync || fs.mkdirSync;
  try {
    mkdir(resolved, { recursive: true });
  } catch (error) {
    return {
      dataDir: null,
      source: '',
      portable: false,
      warning: `Could not use data directory ${resolved}: ${error.message}`,
    };
  }
  return { dataDir: resolved, source, portable: true, warning: '' };
}

/**
 * Collect the files that should be archived from a userData directory.
 * Exported for status/inspection use.
 */
function collectBackupFiles(options = {}) {
  const fsImpl = options.fsImpl || fs;
  const pathImpl = options.pathImpl || pathUtil;
  const userDataDir = pathImpl.resolve(options.userDataDir || '');
  const include = defaultInclude(options.include);
  const includeKeys = options.includeKeys !== false;
  const now = options.now instanceof Date ? options.now : new Date();
  const files = [];
  const warnings = [];
  const walkOptions = { warnings };
  let encryptedKeysIncluded = false;

  const addTopLevel = (name, category) => {
    if (!include[category]) return;
    const fullPath = pathImpl.join(userDataDir, name);
    let stat;
    try {
      stat = fsImpl.lstatSync(fullPath);
    } catch {
      return;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) return;
    if (stat.size > MAX_ENTRY_BYTES) {
      warnings.push(`Skipped ${name}: file exceeds the backup entry limit.`);
      return;
    }
    files.push({ rel: name, category, fullPath, size: stat.size });
  };

  addTopLevel('settings.json', 'settings');
  addTopLevel('snippets.json', 'snippets');
  addTopLevel('custom-templates.json', 'templates');

  const settingsEntry = files.find((entry) => entry.rel === 'settings.json');
  if (settingsEntry) {
    let parsed;
    try {
      parsed = parseJsonObject(fsImpl.readFileSync(settingsEntry.fullPath), 'settings.json');
    } catch (error) {
      if (error && error.message && error.message.includes('not valid JSON')) throw error;
      throw new Error(`Could not read settings.json: ${error.message}`);
    }
    if (!isPlainObject(parsed)) {
      throw new Error('settings.json must contain a JSON object; cannot create a verified backup.');
    }
    encryptedKeysIncluded = Boolean(
      parsed['plugins.ai-assistant.apiKey'] || parsed['plugins.ai-assistant.profiles']
    );
    if (!includeKeys) {
      delete parsed['plugins.ai-assistant.apiKey'];
      delete parsed['plugins.ai-assistant.profiles'];
      encryptedKeysIncluded = false;
    }
    settingsEntry.content = Buffer.from(JSON.stringify(parsed, null, 2), 'utf-8');
  }
  for (const name of ['snippets.json', 'custom-templates.json']) {
    const entry = files.find((item) => item.rel === name);
    if (!entry) continue;
    let parsed;
    try {
      parsed = parseJsonObject(fsImpl.readFileSync(entry.fullPath), name);
    } catch (error) {
      throw error;
    }
    if (parsed === null || typeof parsed !== 'object') {
      throw new Error(
        `${name} must contain a JSON object or array; cannot create a verified backup.`
      );
    }
    entry.content = Buffer.from(JSON.stringify(parsed, null, 2), 'utf-8');
  }

  if (include.notes) {
    const notesRoot = pathImpl.join(userDataDir, 'notes');
    const collected = [];
    walkDirectory(notesRoot, 'notes', fsImpl, pathImpl, collected, walkOptions);
    for (const item of collected) {
      let content;
      try {
        content = fsImpl.readFileSync(item.fullPath);
      } catch (error) {
        warnings.push(`Could not read ${item.rel}: ${error.message}`);
        continue;
      }
      files.push({
        rel: item.rel,
        category: categoryForRelativePath(item.rel),
        fullPath: item.fullPath,
        size: item.size,
        content,
      });
    }
  }
  if (include.logos) {
    const logosRoot = pathImpl.join(userDataDir, 'logos');
    const collected = [];
    walkDirectory(logosRoot, 'logos', fsImpl, pathImpl, collected, walkOptions);
    for (const item of collected) {
      let content;
      try {
        content = fsImpl.readFileSync(item.fullPath);
      } catch (error) {
        warnings.push(`Could not read ${item.rel}: ${error.message}`);
        continue;
      }
      files.push({
        rel: item.rel,
        category: 'logos',
        fullPath: item.fullPath,
        size: item.size,
        content,
      });
    }
  }

  for (const entry of files) {
    if (!entry.content) entry.content = fsImpl.readFileSync(entry.fullPath);
  }

  return { files, warnings, include, includeKeys, encryptedKeysIncluded, userDataDir, now };
}

/**
 * Create a versioned zip backup of the user's PageWeaver data.
 *
 * @param {{ userDataDir: string, appVersion?: string, now?: Date,
 *           include?: object, includeKeys?: boolean, fsImpl?: object,
 *           pathImpl?: object, JSZipImpl?: Function }} options
 * @returns {Promise<{ success: boolean, bytes?: Buffer, manifest?: object,
 *           fileCount?: number, totalBytes?: number, warnings?: string[],
 *           error?: string }>}
 */
async function createBackupArchive(options = {}) {
  if (!options.userDataDir) return { success: false, error: 'userDataDir is required' };
  const JSZip = options.JSZipImpl || require('jszip');
  const now = options.now instanceof Date ? options.now : new Date();
  let collected;
  try {
    collected = collectBackupFiles({ ...options, now });
  } catch (error) {
    return { success: false, error: error.message };
  }
  const { files, warnings, include, includeKeys, encryptedKeysIncluded } = collected;
  const categoryCounts = {};
  for (const category of CATEGORIES) categoryCounts[category] = 0;
  let totalBytes = 0;
  const zip = new JSZip();
  for (const entry of files) {
    zip.file(`data/${entry.rel}`, entry.content);
    totalBytes += entry.content.length;
    categoryCounts[entry.category] = (categoryCounts[entry.category] || 0) + 1;
  }
  const manifest = {
    app: BACKUP_APP_ID,
    product: BACKUP_PRODUCT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: typeof options.appVersion === 'string' ? options.appVersion : '',
    createdAt: istIso(now),
    include: { ...include },
    includeKeys: includeKeys !== false,
    encryptedKeysIncluded,
    fileCount: files.length,
    totalBytes,
    categories: categoryCounts,
    warnings,
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  let bytes;
  try {
    bytes = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });
  } catch (error) {
    return { success: false, error: `Could not build backup archive: ${error.message}` };
  }
  return {
    success: true,
    bytes,
    manifest,
    fileCount: files.length,
    totalBytes,
    warnings,
  };
}

async function loadZipEntries(buffer, JSZipImpl) {
  const JSZip = JSZipImpl || require('jszip');
  const zip = await JSZip.loadAsync(buffer);
  const entries = [];
  const rejected = [];
  zip.forEach((relativePath, file) => {
    if (file.dir) return;
    entries.push({ zipPath: relativePath, file });
  });
  return { zip, entries, rejected };
}

/**
 * Inspect a backup archive without writing anything.
 */
async function inspectBackupArchive(buffer, options = {}) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (!bytes.length) return { success: false, error: 'Backup file is empty.' };
  if (bytes.length > MAX_ARCHIVE_BYTES) {
    return {
      success: false,
      error: `Backup archive exceeds the ${Math.round(MAX_ARCHIVE_BYTES / 1024 / 1024)} MB limit.`,
    };
  }
  let loaded;
  try {
    loaded = await loadZipEntries(bytes, options.JSZipImpl);
  } catch (error) {
    return { success: false, error: `Not a valid backup archive: ${error.message}` };
  }
  if (loaded.entries.length > MAX_ENTRIES + 1) {
    return {
      success: false,
      error: `Backup archive contains too many entries (limit ${MAX_ENTRIES}).`,
    };
  }
  const manifestEntry = loaded.entries.find((entry) => entry.zipPath === 'manifest.json');
  if (!manifestEntry) {
    return { success: false, error: 'Backup archive is missing manifest.json.' };
  }
  let manifest;
  try {
    manifest = JSON.parse(await manifestEntry.file.async('string'));
  } catch {
    return { success: false, error: 'Backup manifest is not valid JSON.' };
  }
  if (!isPlainObject(manifest) || manifest.app !== BACKUP_APP_ID) {
    return { success: false, error: 'This file is not a PageWeaver backup archive.' };
  }
  if (manifest.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return {
      success: false,
      error:
        manifest.schemaVersion > BACKUP_SCHEMA_VERSION
          ? `Backup schema version ${manifest.schemaVersion} was created by a newer PageWeaver version and cannot be restored by this version.`
          : `Unsupported backup schema version: ${manifest.schemaVersion}.`,
    };
  }
  const dataEntries = [];
  let totalBytes = 0;
  for (const entry of loaded.entries) {
    if (entry.zipPath === 'manifest.json') continue;
    const normalized = normalizeEntryPath(entry.zipPath);
    if (!normalized) {
      return {
        success: false,
        error: `Backup archive contains an unsafe or unknown path: ${entry.zipPath}`,
      };
    }
    const uncompressed =
      entry.file && entry.file._data && typeof entry.file._data.uncompressedSize === 'number'
        ? entry.file._data.uncompressedSize
        : null;
    if (uncompressed !== null && uncompressed > MAX_ENTRY_BYTES) {
      return { success: false, error: `Backup entry is too large: ${normalized.rel}` };
    }
    dataEntries.push({ ...normalized, file: entry.file, uncompressedSize: uncompressed });
    if (dataEntries.length > MAX_ENTRIES) {
      return {
        success: false,
        error: `Backup archive contains too many files (limit ${MAX_ENTRIES}).`,
      };
    }
  }
  // Decompress entries once to validate sizes and JSON payloads.
  const files = [];
  for (const entry of dataEntries) {
    let content;
    try {
      content = await entry.file.async('nodebuffer');
    } catch (error) {
      return {
        success: false,
        error: `Could not read ${entry.rel} from the backup: ${error.message}`,
      };
    }
    if (content.length > MAX_ENTRY_BYTES) {
      return { success: false, error: `Backup entry is too large: ${entry.rel}` };
    }
    totalBytes += content.length;
    if (totalBytes > MAX_ARCHIVE_BYTES) {
      return { success: false, error: 'Backup contents exceed the uncompressed size limit.' };
    }
    if (entry.rel === 'settings.json') {
      let parsed;
      try {
        parsed = JSON.parse(content.toString('utf-8'));
      } catch {
        return { success: false, error: 'Backup settings.json is not valid JSON.' };
      }
      if (!isPlainObject(parsed)) {
        return { success: false, error: 'Backup settings.json must contain a JSON object.' };
      }
    }
    if (entry.rel === 'snippets.json' || entry.rel === 'custom-templates.json') {
      try {
        const parsed = JSON.parse(content.toString('utf-8'));
        if (parsed === null || typeof parsed !== 'object') {
          return { success: false, error: `Backup ${entry.rel} has an unexpected JSON shape.` };
        }
      } catch {
        return { success: false, error: `Backup ${entry.rel} is not valid JSON.` };
      }
    }
    files.push({
      rel: entry.rel,
      category: categoryForRelativePath(entry.rel),
      content,
      size: content.length,
    });
  }
  return {
    success: true,
    manifest,
    files,
    fileCount: files.length,
    totalBytes,
  };
}

function removeDirectoryContents(dirPath, fsImpl, pathImpl, { preserveRelative } = {}) {
  let entries;
  try {
    entries = fsImpl.readdirSync(dirPath, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string') continue;
    const full = pathImpl.join(dirPath, entry.name);
    const relative = preserveRelative ? `${preserveRelative}/${entry.name}` : entry.name;
    if (preserveRelative && relative === preserveRelative) continue;
    let stat;
    try {
      stat = fsImpl.lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      fsImpl.unlinkSync(full);
    } else if (stat.isDirectory()) {
      if (preserveRelative && preserveRelative.startsWith(`${relative}/`)) {
        removeDirectoryContents(full, fsImpl, pathImpl, {
          preserveRelative: preserveRelative.slice(relative.length + 1),
        });
      } else {
        fsImpl.rmSync(full, { recursive: true, force: true });
      }
    } else {
      fsImpl.unlinkSync(full);
    }
  }
}

function countExistingData(userDataDir, fsImpl, pathImpl) {
  const counts = { settings: 0, snippets: 0, templates: 0, notes: 0, logos: 0 };
  for (const name of ['settings.json', 'snippets.json', 'custom-templates.json']) {
    try {
      if (fsImpl.statSync(pathImpl.join(userDataDir, name)).isFile()) {
        counts[categoryForRelativePath(name)]++;
      }
    } catch {
      // missing
    }
  }
  for (const [dirName, category] of [
    ['notes', 'notes'],
    ['logos', 'logos'],
  ]) {
    const root = pathImpl.join(userDataDir, dirName);
    const files = [];
    walkDirectory(root, dirName, fsImpl, pathImpl, files, { warnings: [] });
    counts[category] += files.length;
  }
  return counts;
}

/**
 * Restore a backup archive into a userData directory.
 *
 * @param {Buffer|Uint8Array} buffer
 * @param {{ userDataDir: string, mode?: 'replace'|'merge', appVersion?: string,
 *           now?: Date, fsImpl?: object, pathImpl?: object,
 *           JSZipImpl?: Function, skipRollback?: boolean,
 *           include?: object }} options
 */
async function restoreBackupArchive(buffer, options = {}) {
  if (!options.userDataDir) return { success: false, error: 'userDataDir is required' };
  const fsImpl = options.fsImpl || fs;
  const pathImpl = options.pathImpl || pathUtil;
  const mode = options.mode === 'merge' ? 'merge' : 'replace';
  const now = options.now instanceof Date ? options.now : new Date();
  const userDataDir = pathImpl.resolve(options.userDataDir);
  const inspected = await inspectBackupArchive(buffer, { JSZipImpl: options.JSZipImpl });
  if (!inspected.success) return inspected;
  const { manifest, files } = inspected;
  const include = defaultInclude(options.include || manifest.include || {});
  const filteredFiles = files.filter((file) => include[file.category] !== false);

  const warnings = [];
  let rollbackBackupPath = null;
  if (options.skipRollback !== true) {
    const existing = countExistingData(userDataDir, fsImpl, pathImpl);
    const hasExisting = Object.values(existing).some((count) => count > 0);
    if (hasExisting) {
      const rollback = await createBackupArchive({
        userDataDir,
        appVersion: options.appVersion || manifest.appVersion || '',
        now,
        fsImpl,
        pathImpl,
        JSZipImpl: options.JSZipImpl,
      });
      if (!rollback.success) {
        return {
          success: false,
          error: `Could not create a pre-restore rollback backup; restore was aborted (${rollback.error}).`,
        };
      }
      const backupsDir = pathImpl.join(userDataDir, 'backups');
      try {
        fsImpl.mkdirSync(backupsDir, { recursive: true });
        const target = pathImpl.join(backupsDir, `pre-restore-${fileStamp(now)}.zip`);
        fsImpl.writeFileSync(target, rollback.bytes);
        rollbackBackupPath = target;
      } catch (error) {
        return {
          success: false,
          error: `Could not write the pre-restore rollback backup; restore was aborted (${error.message}).`,
        };
      }
    }
  }

  // Validate every target path before mutating anything.
  const targets = [];
  for (const file of filteredFiles) {
    let resolved;
    try {
      resolved = safeResolvedPath(userDataDir, file.rel, pathImpl);
    } catch (error) {
      return { success: false, error: error.message };
    }
    targets.push({ ...file, targetPath: resolved.target });
  }

  try {
    const restoredCategories = {};
    if (mode === 'replace') {
      // Only clear a folder domain when the backup actually supplies files for
      // that domain; an empty category must not wipe current data.
      const hasNotesTemplates = targets.some((file) => file.rel.startsWith('notes/templates/'));
      if (hasNotesTemplates) {
        const templatesDir = pathImpl.join(userDataDir, 'notes', 'templates');
        fsImpl.rmSync(templatesDir, { recursive: true, force: true });
      }
      const hasNotes = targets.some(
        (file) => file.rel.startsWith('notes/') && !file.rel.startsWith('notes/templates/')
      );
      if (hasNotes) {
        const notesDir = pathImpl.join(userDataDir, 'notes');
        removeDirectoryContents(notesDir, fsImpl, pathImpl, { preserveRelative: 'templates' });
      }
      const hasLogos = targets.some((file) => file.rel.startsWith('logos/'));
      if (hasLogos) {
        const logosDir = pathImpl.join(userDataDir, 'logos');
        fsImpl.rmSync(logosDir, { recursive: true, force: true });
      }
    }
    for (const file of targets) {
      let written;
      if (file.rel.endsWith('.json')) {
        written = AtomicFile.writeTextAtomic(
          file.targetPath,
          file.content.toString('utf-8'),
          fsImpl
        );
      } else {
        written = writeBinaryAtomic(file.targetPath, file.content, fsImpl, pathImpl);
      }
      if (!written) {
        return {
          success: false,
          error: `Failed to write restored file: ${file.rel}. A pre-restore backup is available.`,
          rollbackBackupPath,
        };
      }
      restoredCategories[file.category] = (restoredCategories[file.category] || 0) + 1;
    }
    if (manifest.encryptedKeysIncluded || manifest.includeKeys !== false) {
      const settings = targets.find((file) => file.rel === 'settings.json');
      if (settings) {
        try {
          const parsed = JSON.parse(settings.content.toString('utf-8'));
          if (parsed['plugins.ai-assistant.apiKey'] || parsed['plugins.ai-assistant.profiles']) {
            warnings.push(
              'The backup contains encrypted API-key envelopes. They restore only for the same OS user on the same machine; elsewhere they cannot be decrypted and must be re-entered.'
            );
          }
        } catch {
          // already validated during inspect
        }
      }
    }
    return {
      success: true,
      restoredFiles: targets.length,
      restoredCategories,
      warnings,
      rollbackBackupPath,
      requiresRestart: true,
      manifest,
      mode,
    };
  } catch (error) {
    return { success: false, error: `Restore failed: ${error.message}`, rollbackBackupPath };
  }
}

/**
 * Report the current data directory, portable state, and what backup would include.
 */
function getBackupStatus(options = {}) {
  const fsImpl = options.fsImpl || fs;
  const pathImpl = options.pathImpl || pathUtil;
  const userDataDir = pathImpl.resolve(options.userDataDir || '');
  const portableInfo = options.portableInfo || {};
  const counts = countExistingData(userDataDir, fsImpl, pathImpl);
  let encryptedKeysPresent = false;
  try {
    const raw = fsImpl.readFileSync(pathImpl.join(userDataDir, 'settings.json'), 'utf-8');
    const parsed = JSON.parse(raw);
    encryptedKeysPresent = Boolean(
      parsed && (parsed['plugins.ai-assistant.apiKey'] || parsed['plugins.ai-assistant.profiles'])
    );
  } catch {
    encryptedKeysPresent = false;
  }
  return {
    success: true,
    dataDir: userDataDir,
    portable: portableInfo.portable === true,
    source:
      typeof portableInfo.source === 'string' && portableInfo.source
        ? portableInfo.source
        : 'default',
    warning: typeof portableInfo.warning === 'string' ? portableInfo.warning : '',
    counts,
    encryptedKeysPresent,
    available: Object.values(counts).some((count) => count > 0),
  };
}

module.exports = {
  BACKUP_APP_ID,
  BACKUP_PRODUCT,
  BACKUP_SCHEMA_VERSION,
  CATEGORIES,
  MAX_ARCHIVE_BYTES,
  MAX_ENTRY_BYTES,
  resolvePortableDataDir,
  collectBackupFiles,
  createBackupArchive,
  inspectBackupArchive,
  restoreBackupArchive,
  getBackupStatus,
  categoryForRelativePath,
  normalizeEntryPath,
  istIso,
};

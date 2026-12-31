'use strict';

/**
 * Recycle-bin storage for deleted workspace files and directories.
 *
 * Layout under `<trashDir>`:
 *   - `index.json` — manifest `{ version: 1, entries: [...] }`
 *   - `<id>__<safeName>` — the trashed payload (file or directory)
 *
 * Every entry records enough to restore the payload to its original absolute
 * path. All fs/path access is injectable so the store can be unit-tested
 * without Electron. Ids and stored names are strictly validated and stored
 * paths are resolved inside the trash directory, so a crafted manifest cannot
 * point the store (or `purge`) at arbitrary filesystem locations.
 *
 * @module TrashStore
 */

const DEFAULT_PATH = require('path');

const MANIFEST_FILENAME = 'index.json';
const MANIFEST_VERSION = 1;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_STORED_NAME_LENGTH = 240;

/** Resolve the trash root for a userData directory (pure helper). */
function getTrashDir(userDataDir, pathUtil = DEFAULT_PATH) {
  if (typeof userDataDir !== 'string' || userDataDir.trim().length === 0) {
    throw new Error('userDataDir must be a non-empty string');
  }
  if (userDataDir.includes('\0')) {
    throw new Error('userDataDir must not contain null bytes');
  }
  return pathUtil.join(userDataDir, 'trash');
}

function requireIo(io) {
  if (!io || typeof io !== 'object') {
    throw new Error('TrashStore requires an io object');
  }
  if (!io.fs) {
    throw new Error('TrashStore requires io.fs');
  }
  const pathUtil = io.pathUtil || DEFAULT_PATH;
  const trashDir = resolveTrashDir(io, pathUtil);
  return { fs: io.fs, pathUtil, trashDir };
}

function resolveTrashDir(io, pathUtil = (io && io.pathUtil) || DEFAULT_PATH) {
  if (!io || typeof io !== 'object') {
    throw new Error('TrashStore requires an io object');
  }
  if (typeof io.trashDir === 'string') {
    if (io.trashDir.trim().length === 0) {
      throw new Error('Trash directory must be a non-empty path');
    }
    if (io.trashDir.includes('\0')) {
      throw new Error('Trash directory must not contain null bytes');
    }
    return pathUtil.resolve(io.trashDir);
  }
  if (typeof io.userDataDir === 'string' && io.userDataDir.trim().length > 0) {
    return pathUtil.resolve(getTrashDir(io.userDataDir, pathUtil));
  }
  throw new Error('TrashStore requires io.trashDir');
}

function isValidId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id) && !id.includes('..');
}

function isSafeStoredName(value) {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > MAX_STORED_NAME_LENGTH) return false;
  if (value.trim() !== value) return false;
  if (value.includes('\0') || value.includes('/') || value.includes('\\')) return false;
  if (value.includes('..')) return false;
  if (value === '.' || value === MANIFEST_FILENAME) return false;
  if (/^[a-zA-Z]:/.test(value)) return false;
  return true;
}

/** Resolve a manifest stored name strictly inside `trashDir` (null if unsafe). */
function resolveStoredPath(io, trashDir, storedName) {
  if (!isSafeStoredName(storedName)) return null;
  const pathUtil = io.pathUtil || DEFAULT_PATH;
  const base = pathUtil.resolve(trashDir);
  const candidate = pathUtil.resolve(base, storedName);
  const prefix = base.endsWith(pathUtil.sep) ? base : base + pathUtil.sep;
  if (!candidate.startsWith(prefix)) return null;
  return candidate;
}

/** Filesystem-safe display name used in `<id>__<safeName>`. */
function safeNameFor(name) {
  const raw = typeof name === 'string' ? name : '';
  const cleaned = raw
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[._-]+/, '')
    .slice(0, 100);
  return cleaned.length > 0 ? cleaned : 'item';
}

function resolveNow(io) {
  if (!io || io.now === undefined || io.now === null) return Date.now();
  const value = typeof io.now === 'function' ? io.now() : io.now;
  return Number.isFinite(value) ? value : Date.now();
}

function generateId(now, takenIds) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const suffix = Math.random().toString(36).slice(2, 8) || String(attempt);
    const id = `${now.toString(36)}-${suffix}`;
    if (isValidId(id) && !takenIds.has(id)) return id;
  }
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}

/** Normalise one raw manifest entry; returns null when it is unsafe/malformed. */
function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!isValidId(raw.id)) return null;
  if (!isSafeStoredName(raw.storedName)) return null;
  if (typeof raw.originalPath !== 'string' || raw.originalPath.length === 0) return null;
  if (raw.originalPath.includes('\0')) return null;

  let deletedAt = raw.deletedAt;
  if (typeof deletedAt === 'string') deletedAt = Date.parse(deletedAt);
  if (!Number.isFinite(deletedAt)) deletedAt = 0;

  return {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : raw.id,
    originalPath: raw.originalPath,
    storedName: raw.storedName,
    deletedAt,
    isDirectory: Boolean(raw.isDirectory),
    size: Number.isFinite(raw.size) && raw.size >= 0 ? raw.size : 0,
  };
}

/**
 * Read the manifest entries. Missing/corrupt manifests and malformed entries
 * are ignored so a bad index never blocks trash access.
 *
 * @returns {Array<{id, name, originalPath, storedName, deletedAt, isDirectory, size}>}
 */
function readManifest(io) {
  const { fs, pathUtil, trashDir } = requireIo(io);
  const file = pathUtil.join(trashDir, MANIFEST_FILENAME);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return [];
  }
  const rawEntries = Array.isArray(parsed)
    ? parsed
    : parsed && Array.isArray(parsed.entries)
      ? parsed.entries
      : [];
  const seen = new Set();
  const entries = [];
  for (const raw of rawEntries) {
    const entry = normalizeEntry(raw);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  return entries;
}

/** Atomic manifest write (temp file + rename); cleans the temp file on failure. */
function writeManifest(io, entries) {
  const { fs, pathUtil, trashDir } = requireIo(io);
  fs.mkdirSync(trashDir, { recursive: true });
  const file = pathUtil.join(trashDir, MANIFEST_FILENAME);
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const payload = JSON.stringify({ version: MANIFEST_VERSION, entries }, null, 2);
  try {
    fs.writeFileSync(tmp, payload, 'utf-8');
    fs.renameSync(tmp, file);
  } catch (error) {
    try {
      if (typeof fs.rmSync === 'function') fs.rmSync(tmp, { force: true });
      else fs.unlinkSync(tmp);
    } catch {
      /* temp cleanup is best-effort */
    }
    throw error;
  }
}

function list(io) {
  return readManifest(io).sort((a, b) => {
    if (b.deletedAt !== a.deletedAt) return b.deletedAt - a.deletedAt;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
}

function directorySize(fs, pathUtil, dir) {
  let total = 0;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const child = pathUtil.join(dir, name);
    let childStat;
    try {
      childStat = fs.lstatSync(child);
    } catch {
      continue;
    }
    if (childStat.isDirectory()) {
      total += directorySize(fs, pathUtil, child);
    } else if (childStat.isFile()) {
      total += Number.isFinite(childStat.size) ? childStat.size : 0;
    }
  }
  return total;
}

function isExdev(error) {
  return Boolean(error && error.code === 'EXDEV');
}

/** Rename, falling back to recursive copy + delete across devices (EXDEV). */
function movePath(fs, source, destination) {
  try {
    fs.renameSync(source, destination);
    return;
  } catch (error) {
    if (!isExdev(error)) throw error;
  }
  try {
    fs.cpSync(source, destination, { recursive: true });
    fs.rmSync(source, { recursive: true, force: false });
  } catch (error) {
    try {
      fs.rmSync(destination, { recursive: true, force: true });
    } catch {
      /* rollback cleanup is best-effort */
    }
    throw error;
  }
}

/**
 * Move a file or directory into the trash and record it in the manifest.
 *
 * @param {string} sourcePath Existing path to trash
 * @param {object} io { fs, pathUtil, trashDir, now?, id? }
 * @returns {object} the newly created manifest entry
 * @throws {Error} on invalid input, missing source, or fs failures
 */
function moveToTrash(sourcePath, io) {
  const { fs, pathUtil, trashDir } = requireIo(io);
  if (typeof sourcePath !== 'string' || sourcePath.trim().length === 0) {
    throw new Error('Source path must be a non-empty string');
  }
  if (sourcePath.includes('\0')) {
    throw new Error('Source path must not contain null bytes');
  }

  const originalPath = pathUtil.resolve(sourcePath);
  let stat;
  try {
    stat = fs.lstatSync(originalPath);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new Error(`Source does not exist: ${originalPath}`);
    }
    throw new Error(`Cannot read source: ${originalPath}`);
  }

  const isDirectory = typeof stat.isDirectory === 'function' && stat.isDirectory();
  const size = isDirectory
    ? directorySize(fs, pathUtil, originalPath)
    : Number.isFinite(stat.size)
      ? stat.size
      : 0;
  const name = pathUtil.basename(originalPath) || 'item';
  const deletedAt = resolveNow(io);

  fs.mkdirSync(trashDir, { recursive: true });
  const existing = readManifest(io);
  const existingIds = new Set(existing.map((entry) => entry.id));

  let id;
  if (io.id !== undefined) {
    if (!isValidId(io.id)) throw new Error('Invalid trash id');
    if (existingIds.has(io.id)) throw new Error(`Trash id already exists: ${io.id}`);
    id = io.id;
  } else {
    id = generateId(deletedAt, existingIds);
  }

  const safeName = safeNameFor(name);
  let storedName = `${id}__${safeName}`;
  let destination = resolveStoredPath(io, trashDir, storedName);
  if (!destination) throw new Error('Invalid trash destination');
  let suffix = 2;
  while (fs.existsSync(destination)) {
    storedName = `${id}__${safeName}-${suffix}`;
    destination = resolveStoredPath(io, trashDir, storedName);
    if (!destination) throw new Error('Invalid trash destination');
    suffix += 1;
  }

  try {
    movePath(fs, originalPath, destination);
  } catch (error) {
    throw new Error(`Failed to move item to trash: ${error.message}`);
  }

  const entry = { id, name, originalPath, storedName, deletedAt, isDirectory, size };
  try {
    writeManifest(io, [entry, ...existing]);
  } catch (error) {
    // Roll back so the payload is not stranded outside the manifest.
    try {
      movePath(fs, destination, originalPath);
    } catch {
      /* rollback is best-effort */
    }
    throw new Error(`Failed to update trash manifest: ${error.message}`);
  }
  return entry;
}

/**
 * Restore one trashed item to its original path.
 *
 * @param {string} id Trash entry id
 * @param {object} io
 * @returns {object} the entry plus `restoredTo` (absolute destination path)
 * @throws {Error} on invalid id, missing entry/payload, existing destination,
 *   or fs failures
 */
function restore(id, io) {
  if (!isValidId(id)) throw new Error('Invalid trash id');
  const { fs, pathUtil, trashDir } = requireIo(io);
  const entries = readManifest(io);
  const entry = entries.find((candidate) => candidate.id === id);
  if (!entry) throw new Error('Trash entry not found');

  const storedPath = resolveStoredPath(io, trashDir, entry.storedName);
  if (!storedPath) throw new Error('Invalid trash entry');
  if (!fs.existsSync(storedPath)) throw new Error('Trashed item is missing');

  const destination = pathUtil.resolve(entry.originalPath);
  if (fs.existsSync(destination)) {
    throw new Error('Restore destination already exists');
  }
  try {
    fs.mkdirSync(pathUtil.dirname(destination), { recursive: true });
  } catch (error) {
    throw new Error(`Cannot create restore folder: ${error.message}`);
  }
  try {
    movePath(fs, storedPath, destination);
  } catch (error) {
    throw new Error(`Failed to restore item: ${error.message}`);
  }
  try {
    writeManifest(
      io,
      entries.filter((candidate) => candidate.id !== id)
    );
  } catch (error) {
    try {
      movePath(fs, destination, storedPath);
    } catch {
      /* rollback is best-effort */
    }
    throw new Error(`Failed to update trash manifest: ${error.message}`);
  }
  return { ...entry, restoredTo: destination };
}

/**
 * Permanently delete one trashed item.
 *
 * @returns {boolean} true when an entry was found and removed
 */
function purge(id, io) {
  if (!isValidId(id)) return false;
  const { fs, trashDir } = requireIo(io);
  const entries = readManifest(io);
  const entry = entries.find((candidate) => candidate.id === id);
  if (!entry) return false;

  const storedPath = resolveStoredPath(io, trashDir, entry.storedName);
  if (storedPath) {
    try {
      fs.rmSync(storedPath, { recursive: true, force: true });
    } catch (error) {
      throw new Error(`Failed to delete trashed item: ${error.message}`);
    }
  }
  writeManifest(
    io,
    entries.filter((candidate) => candidate.id !== id)
  );
  return true;
}

/**
 * Permanently delete every trashed item and clear the manifest.
 *
 * @returns {number} number of entries removed
 */
function purgeAll(io) {
  const { fs, trashDir } = requireIo(io);
  const entries = readManifest(io);
  if (entries.length === 0) return 0;

  for (const entry of entries) {
    const storedPath = resolveStoredPath(io, trashDir, entry.storedName);
    if (!storedPath) continue;
    try {
      fs.rmSync(storedPath, { recursive: true, force: true });
    } catch (error) {
      throw new Error(`Failed to delete trashed item: ${error.message}`);
    }
  }
  writeManifest(io, []);
  return entries.length;
}

const emptyTrash = purgeAll;

module.exports = {
  list,
  moveToTrash,
  restore,
  purge,
  purgeAll,
  emptyTrash,
  getTrashDir,
  readManifest,
};

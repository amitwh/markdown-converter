/**
 * Local document version history ("timemachine lite").
 *
 * Every time a file is saved, the previous on-disk content is snapshotted to
 * <userData>/versions/<hash-of-path>/<timestamp>.md plus a meta.json index.
 * Users browse/restore/diff versions from the History sidebar panel —
 * recovery from a bad edit no longer depends on Git.
 *
 * Design notes:
 *   - Versions store the content that is about to be REPLACED (pre-save), so
 *     the newest version is always the last state before the current one.
 *   - `maxKeep` prunes oldest entries per document (default 20).
 *   - Version ids are `<ms-timestamp>-<suffix>`; strict format validation on
 *     read prevents path traversal via crafted ids.
 *   - All fs/path access is injectable for unit tests.
 *
 * @module VersionHistory
 */

const DEFAULT_MAX_KEEP = 20;

/** Inject a crypto-like object (Node's crypto by default). */
function defaultCrypto() {
  return require('crypto');
}

/**
 * Stable per-document storage folder name: first 16 hex chars of the sha1 of
 * the absolute path. Avoids OS path-length and illegal-character issues.
 */
function folderFor(docPath, pathUtil, crypto) {
  const hash = crypto.createHash('sha1').update(String(docPath)).digest('hex').slice(0, 16);
  return pathUtil.join('by-path', hash);
}

/** Build a fresh version id for "now" (sortable + filesystem-safe). */
function newVersionId(now = Date.now()) {
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Version ids must be strictly alphanumeric-dash to stay inside the folder. */
function isValidVersionId(id) {
  return typeof id === 'string' && /^[a-z0-9-]{6,64}$/.test(id);
}

/**
 * Clamp a keep count to a non-negative integer.
 * Non-numeric values fall back to the default; negatives become 0.
 */
function clampKeep(keep, fallback = DEFAULT_MAX_KEEP) {
  const n = Number(keep);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.floor(n));
}

/**
 * Drop entries beyond `keep` (newest-first metadata) and unlink their blobs.
 * Mutates `meta.versions` in place.
 */
function pruneEntries({ dir, meta, keep, fs, pathUtil }) {
  const versions = Array.isArray(meta.versions) ? meta.versions : [];
  const kept = versions.slice(0, keep);
  const removedEntries = versions.slice(keep);
  for (const entry of removedEntries) {
    if (!entry || !isValidVersionId(entry.id)) continue;
    try {
      fs.unlinkSync(pathUtil.join(dir, `${entry.id}.md`));
    } catch {
      /* already gone */
    }
  }
  meta.versions = kept;
  return { removed: removedEntries.length, kept: kept.length };
}

/** Normalize a filename component; never yields a path separator. */
function sanitizePart(value, fallback) {
  const cleaned = String(value ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return cleaned || fallback;
}

/** Basename without its extension, using the injected path utility when present. */
function docBaseName(docPath, pathUtil) {
  if (pathUtil && typeof pathUtil.basename === 'function') {
    const base = pathUtil.basename(String(docPath));
    const ext = typeof pathUtil.extname === 'function' ? pathUtil.extname(base) : '';
    return ext ? base.slice(0, -ext.length) : base;
  }
  return String(docPath)
    .split(/[\\/]/)
    .pop()
    .replace(/\.[^.]+$/, '');
}

/**
 * Snapshot one version of a document.
 *
 * @param {object} args
 * @param {string} args.docPath Absolute path of the document
 * @param {string} args.content The content to snapshot
 * @param {string} [args.label='auto-save'] How it was captured
 * @param {number} [args.maxKeep] Prune to this many versions per document
 * @param {object} args.io { rootDir, fs, pathUtil, crypto } — rootDir is the
 *   versions root (main passes <userData>/versions)
 * @returns {{id, createdAt, label, wordCount}} the stored version meta
 */
function saveVersion({ docPath, content, label = 'auto-save', maxKeep = DEFAULT_MAX_KEEP, io }) {
  const { rootDir, fs, pathUtil, crypto = defaultCrypto() } = io;
  const dir = pathUtil.join(rootDir, folderFor(docPath, pathUtil, crypto));
  fs.mkdirSync(dir, { recursive: true });

  const id = newVersionId();
  const createdAt = Date.now();
  const wordCount = String(content || '')
    .split(/\s+/)
    .filter(Boolean).length;

  // meta.json is the index; the .md blob is the content
  const metaPath = pathUtil.join(dir, 'meta.json');
  let meta = { doc: docPath, versions: [] };
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
  } catch {
    /* first version for this document */
  }
  if (!Array.isArray(meta.versions)) meta.versions = [];

  const entry = { id, createdAt, label, wordCount };
  meta.versions.unshift(entry);
  // Write the blob first so pruning with maxKeep=0 cannot leave an orphan.
  fs.writeFileSync(pathUtil.join(dir, `${id}.md`), String(content ?? ''), 'utf-8');
  // Prune oldest beyond maxKeep (entries are newest-first)
  pruneEntries({ dir, meta, keep: clampKeep(maxKeep, Infinity), fs, pathUtil });

  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');
  return entry;
}

/**
 * List versions for a document, newest first.
 * @returns {Array<{id, createdAt, label, wordCount}>}
 */
function listVersions({ docPath, io }) {
  const { rootDir, fs, pathUtil, crypto = defaultCrypto() } = io;
  const metaPath = pathUtil.join(rootDir, folderFor(docPath, pathUtil, crypto), 'meta.json');
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    return Array.isArray(meta.versions) ? meta.versions : [];
  } catch {
    return [];
  }
}

/**
 * Read one version's content.
 * @throws when the id is malformed or the version is missing
 */
function readVersion({ docPath, id, io }) {
  if (!isValidVersionId(id)) throw new Error('Invalid version id');
  const { rootDir, fs, pathUtil, crypto = defaultCrypto() } = io;
  const file = pathUtil.join(rootDir, folderFor(docPath, pathUtil, crypto), `${id}.md`);
  return fs.readFileSync(file, 'utf-8');
}

/**
 * Delete one version (also repairs the index if a blob is already gone).
 * @returns {boolean} whether the version was found and removed
 */
function deleteVersion({ docPath, id, io }) {
  if (!isValidVersionId(id)) return false;
  const { rootDir, fs, pathUtil, crypto = defaultCrypto() } = io;
  const dir = pathUtil.join(rootDir, folderFor(docPath, pathUtil, crypto));
  const metaPath = pathUtil.join(dir, 'meta.json');
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
  } catch {
    return false;
  }
  const before = meta.versions?.length || 0;
  meta.versions = (meta.versions || []).filter((v) => v.id !== id);
  if (meta.versions.length === before) return false;
  try {
    fs.unlinkSync(pathUtil.join(dir, `${id}.md`));
  } catch {
    /* blob already missing — index repair is the important part */
  }
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');
  return true;
}

/**
 * Prune a document's history down to the newest `keep` versions.
 * Deletes the older `.md` blobs and rewrites meta.json.
 *
 * @param {object} args
 * @param {string} args.docPath Absolute path of the document
 * @param {number} [args.keep=DEFAULT_MAX_KEEP] Versions to keep (clamped to >= 0 int)
 * @param {object} args.io { rootDir, fs, pathUtil, crypto }
 * @returns {{removed: number, kept: number, versions: Array<object>}}
 */
function pruneVersions({ docPath, keep = DEFAULT_MAX_KEEP, io } = {}) {
  if (typeof docPath !== 'string' || !docPath || !io) {
    return { removed: 0, kept: 0, versions: [] };
  }
  const { rootDir, fs, pathUtil, crypto = defaultCrypto() } = io;
  const dir = pathUtil.join(rootDir, folderFor(docPath, pathUtil, crypto));
  const metaPath = pathUtil.join(dir, 'meta.json');
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
  } catch {
    return { removed: 0, kept: 0, versions: [] };
  }
  if (!Array.isArray(meta.versions)) meta.versions = [];

  const { removed, kept } = pruneEntries({
    dir,
    meta,
    keep: clampKeep(keep, DEFAULT_MAX_KEEP),
    fs,
    pathUtil,
  });
  if (removed > 0) {
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');
  }
  return { removed, kept, versions: meta.versions };
}

/**
 * Report blob sizes for a document's versions.
 *
 * @param {object} args
 * @param {string} args.docPath
 * @param {object} args.io
 * @returns {{count: number, totalBytes: number, versions: Array<{id: string, bytes: number}>}}
 */
function storageUsage({ docPath, io } = {}) {
  if (typeof docPath !== 'string' || !docPath || !io) {
    return { count: 0, totalBytes: 0, versions: [] };
  }
  const { rootDir, fs, pathUtil, crypto = defaultCrypto() } = io;
  const dir = pathUtil.join(rootDir, folderFor(docPath, pathUtil, crypto));
  const versions = listVersions({ docPath, io }).map((version) => {
    let bytes = 0;
    try {
      const stat = fs.statSync(pathUtil.join(dir, `${version.id}.md`));
      bytes = Number(stat?.size) || 0;
    } catch {
      /* missing blob counts as 0 bytes */
    }
    return { id: version.id, bytes };
  });
  const totalBytes = versions.reduce((sum, v) => sum + v.bytes, 0);
  return { count: versions.length, totalBytes, versions };
}

/**
 * Export one version as a standalone Markdown file payload.
 * Filename shape: `<doc-base>--<label>--<id>.md` (sanitized).
 *
 * @param {object} args
 * @param {string} args.docPath
 * @param {string} args.id
 * @param {object} args.io
 * @returns {{id, filename, content, label, createdAt}}
 */
function exportVersion({ docPath, id, io } = {}) {
  if (typeof docPath !== 'string' || !docPath) throw new Error('Invalid document path');
  if (!isValidVersionId(id)) throw new Error('Invalid version id');
  if (!io) throw new Error('Missing IO');
  const meta = listVersions({ docPath, io }).find((v) => v.id === id);
  if (!meta) throw new Error('Version not found');
  const content = readVersion({ docPath, id, io });
  const base = sanitizePart(docBaseName(docPath, io.pathUtil), 'document');
  const label = meta.label ?? 'version';
  const filename = `${base}--${sanitizePart(label, 'version')}--${id}.md`;
  return { id, filename, content, label, createdAt: meta.createdAt ?? null };
}

module.exports = {
  DEFAULT_MAX_KEEP,
  saveVersion,
  listVersions,
  readVersion,
  deleteVersion,
  newVersionId,
  isValidVersionId,
  folderFor,
  pruneVersions,
  storageUsage,
  exportVersion,
};

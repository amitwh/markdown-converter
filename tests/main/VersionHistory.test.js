/**
 * @jest-environment node
 *
 * VersionHistory tests with a temp-dir-backed IO bundle: capture-before-save
 * semantics, per-document isolation, pruning, and id validation.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  saveVersion,
  listVersions,
  readVersion,
  deleteVersion,
  isValidVersionId,
  folderFor,
  DEFAULT_MAX_KEEP,
  pruneVersions,
  storageUsage,
  exportVersion,
} = require('../../src/main/VersionHistory');

describe('VersionHistory', () => {
  let tmpDir, io;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vh_'));
    io = { rootDir: path.join(tmpDir, 'versions'), fs, pathUtil: path, crypto };
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('saves and lists versions newest-first with metadata', () => {
    const v1 = saveVersion({ docPath: '/docs/a.md', content: 'one', label: 'before save', io });
    saveVersion({ docPath: '/docs/a.md', content: 'one two', label: 'before save', io });

    const versions = listVersions({ docPath: '/docs/a.md', io });
    expect(versions).toHaveLength(2);
    expect(versions[0].createdAt).toBeGreaterThanOrEqual(v1.createdAt);
    expect(versions[0].wordCount).toBe(2);
    expect(versions.every((v) => v.label === 'before save')).toBe(true);
  });

  it('round-trips version content', () => {
    const { id } = saveVersion({ docPath: '/docs/a.md', content: '# hello\n\nworld', io });
    expect(readVersion({ docPath: '/docs/a.md', id, io })).toBe('# hello\n\nworld');
  });

  it('isolates documents by path', () => {
    saveVersion({ docPath: '/docs/a.md', content: 'A', io });
    saveVersion({ docPath: '/docs/b.md', content: 'B', io });
    expect(listVersions({ docPath: '/docs/a.md', io })).toHaveLength(1);
    expect(listVersions({ docPath: '/docs/b.md', io })).toHaveLength(1);
    expect(listVersions({ docPath: '/docs/other.md', io })).toHaveLength(0);
  });

  it('prunes the oldest versions beyond maxKeep', () => {
    const docPath = '/docs/many.md';
    for (let i = 0; i < DEFAULT_MAX_KEEP + 5; i++) {
      saveVersion({ docPath, content: `v${i}`, label: `v${i}`, io });
    }
    const versions = listVersions({ docPath, io });
    expect(versions).toHaveLength(DEFAULT_MAX_KEEP);
    // Newest survive; the oldest five labels are gone
    expect(versions[0].label).toBe(`v${DEFAULT_MAX_KEEP + 4}`);
    expect(versions.some((v) => v.label === 'v0')).toBe(false);
  });

  it('deleteVersion removes the entry and its blob', () => {
    const docPath = '/docs/del.md';
    const { id } = saveVersion({ docPath, content: 'x', io });
    expect(deleteVersion({ docPath, id, io })).toBe(true);
    expect(listVersions({ docPath, io })).toHaveLength(0);
    expect(() => readVersion({ docPath, id, io })).toThrow();
    expect(deleteVersion({ docPath, id, io })).toBe(false);
  });

  it('rejects malformed version ids on read (path traversal guard)', () => {
    saveVersion({ docPath: '/docs/a.md', content: 'x', io });
    expect(() => readVersion({ docPath: '/docs/a.md', id: '../../etc/passwd', io })).toThrow(
      /Invalid version id/
    );
    expect(() => readVersion({ docPath: '/docs/a.md', id: 'UPPER!!', io })).toThrow();
  });

  it('isValidVersionId accepts generated ids and rejects hostile ones', () => {
    expect(isValidVersionId('m3x1e2a-abc123')).toBe(true);
    expect(isValidVersionId('../etc')).toBe(false);
    expect(isValidVersionId('')).toBe(false);
    expect(isValidVersionId(null)).toBe(false);
  });

  it('folderFor is deterministic and hex-safe', () => {
    expect(folderFor('/docs/a.md', path, crypto)).toBe(
      path.join(
        'by-path',
        crypto.createHash('sha1').update('/docs/a.md').digest('hex').slice(0, 16)
      )
    );
    expect(folderFor('/docs/WEIRDname!!.md', path, crypto)).toMatch(/^[\\/a-z0-9-]+$/i);
  });

  describe('pruneVersions', () => {
    it('keeps the newest versions, removes older blobs and updates meta.json', () => {
      const docPath = '/docs/prune.md';
      const saved = [];
      for (let i = 0; i < 5; i++) {
        saved.push(saveVersion({ docPath, content: `v${i}`, label: `v${i}`, io }));
      }

      const result = pruneVersions({ docPath, keep: 2, io });

      expect(result.removed).toBe(3);
      expect(result.kept).toBe(2);
      expect(result.versions).toHaveLength(2);
      expect(result.versions.map((v) => v.label)).toEqual(['v4', 'v3']);
      expect(listVersions({ docPath, io }).map((v) => v.id)).toEqual(
        result.versions.map((v) => v.id)
      );
      for (const old of saved.slice(0, 3)) {
        expect(() => readVersion({ docPath, id: old.id, io })).toThrow();
      }
      expect(readVersion({ docPath, id: saved[4].id, io })).toBe('v4');
    });

    it('keep=0 clears every version and its blobs', () => {
      const docPath = '/docs/clear.md';
      const { id } = saveVersion({ docPath, content: 'x', io });

      const result = pruneVersions({ docPath, keep: 0, io });

      expect(result).toEqual({ removed: 1, kept: 0, versions: [] });
      expect(listVersions({ docPath, io })).toEqual([]);
      expect(() => readVersion({ docPath, id, io })).toThrow();
    });

    it('negative keep is clamped to 0 and fractional keep floors', () => {
      const docPath = '/docs/clamp.md';
      saveVersion({ docPath, content: 'a', io });
      saveVersion({ docPath, content: 'b', io });
      saveVersion({ docPath, content: 'c', io });

      const floored = pruneVersions({ docPath, keep: 2.9, io });
      expect(floored.kept).toBe(2);
      expect(floored.removed).toBe(1);

      const cleared = pruneVersions({ docPath, keep: -5, io });
      expect(cleared).toEqual({ removed: 2, kept: 0, versions: [] });
    });

    it('is a no-op when keep is at or above the version count', () => {
      const docPath = '/docs/noop.md';
      saveVersion({ docPath, content: 'a', io });
      saveVersion({ docPath, content: 'b', io });

      const result = pruneVersions({ docPath, keep: 10, io });

      expect(result.removed).toBe(0);
      expect(result.kept).toBe(2);
      expect(result.versions).toHaveLength(2);
      expect(listVersions({ docPath, io })).toHaveLength(2);
    });

    it('returns an empty result for invalid or unknown documents', () => {
      saveVersion({ docPath: '/docs/a.md', content: 'x', io });
      expect(pruneVersions({ docPath: '/docs/none.md', io })).toEqual({
        removed: 0,
        kept: 0,
        versions: [],
      });
      expect(pruneVersions({ docPath: '', io })).toEqual({
        removed: 0,
        kept: 0,
        versions: [],
      });
      expect(pruneVersions({ docPath: null, io })).toEqual({
        removed: 0,
        kept: 0,
        versions: [],
      });
      expect(listVersions({ docPath: '/docs/a.md', io })).toHaveLength(1);
    });
  });

  describe('storageUsage', () => {
    it('reports count, totalBytes and per-version blob sizes', () => {
      const docPath = '/docs/usage.md';
      const first = saveVersion({ docPath, content: '12345', io });
      const second = saveVersion({ docPath, content: '1234567890', io });

      const usage = storageUsage({ docPath, io });

      expect(usage.count).toBe(2);
      expect(usage.totalBytes).toBe(15);
      expect(usage.versions).toEqual(
        expect.arrayContaining([
          { id: second.id, bytes: 10 },
          { id: first.id, bytes: 5 },
        ])
      );
    });

    it('counts a missing blob as 0 bytes', () => {
      const docPath = '/docs/missing.md';
      const { id } = saveVersion({ docPath, content: '123456', io });
      const dir = path.join(io.rootDir, folderFor(docPath, path, crypto));
      fs.unlinkSync(path.join(dir, `${id}.md`));

      const usage = storageUsage({ docPath, io });

      expect(usage).toEqual({ count: 1, totalBytes: 0, versions: [{ id, bytes: 0 }] });
    });

    it('returns zeros for a document with no history', () => {
      expect(storageUsage({ docPath: '/docs/none.md', io })).toEqual({
        count: 0,
        totalBytes: 0,
        versions: [],
      });
      expect(storageUsage({ docPath: '', io })).toEqual({ count: 0, totalBytes: 0, versions: [] });
    });
  });

  describe('exportVersion', () => {
    it('returns content, metadata and a sanitized filename', () => {
      const docPath = '/docs/My Report.md';
      const { id } = saveVersion({
        docPath,
        content: '# exported',
        label: '../before save!',
        io,
      });

      const exported = exportVersion({ docPath, id, io });

      expect(exported.id).toBe(id);
      expect(exported.content).toBe('# exported');
      expect(exported.label).toBe('../before save!');
      expect(exported.createdAt).toEqual(expect.any(Number));
      expect(exported.filename).toBe(`My-Report--before-save--${id}.md`);
      expect(exported.filename).not.toMatch(/[\\/]/);
    });

    it('throws for unknown, malformed or missing document versions', () => {
      const docPath = '/docs/exp.md';
      const { id } = saveVersion({ docPath, content: 'x', io });

      expect(() => exportVersion({ docPath, id: 'does-not-exist', io })).toThrow(
        /Version not found/
      );
      expect(() => exportVersion({ docPath, id: '../../etc/passwd', io })).toThrow(
        /Invalid version id/
      );
      expect(() => exportVersion({ docPath: '', id, io })).toThrow(/Invalid document path/);
    });
  });
});

/**
 * @jest-environment node
 *
 * TrashStore tests backed by a real temp directory: move (files/directories),
 * collision/sanitisation, manifest ordering and recovery, restore, purge,
 * empty-trash, EXDEV fallback and input validation.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
let tmpDir;

const {
  list,
  moveToTrash,
  restore,
  purge,
  purgeAll,
  emptyTrash,
  getTrashDir,
  readManifest,
} = require('../../src/main/TrashStore');

function createIo(overrides = {}) {
  return {
    fs,
    pathUtil: path,
    trashDir: path.join(tmpDir, 'trash'),
    ...overrides,
  };
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf-8');
}

/** A fake fs whose renameSync throws EXDEV for every non-manifest rename. */
function makeExdevFs() {
  const fakeFs = Object.create(fs);
  fakeFs.renameSync = (src, dest) => {
    if (src.includes('.tmp-')) return fs.renameSync(src, dest);
    const error = new Error('EXDEV: cross-device link not permitted');
    error.code = 'EXDEV';
    throw error;
  };
  return fakeFs;
}

describe('TrashStore', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trash_'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('getTrashDir', () => {
    it('joins userData with the trash folder', () => {
      expect(getTrashDir('/home/u/.config/app', path)).toBe(
        path.join('/home/u/.config/app', 'trash')
      );
    });

    it('rejects empty, non-string and null-byte userData paths', () => {
      expect(() => getTrashDir('', path)).toThrow(/non-empty string/);
      expect(() => getTrashDir(null, path)).toThrow(/non-empty string/);
      expect(() => getTrashDir('/tmp/a\0b', path)).toThrow(/null bytes/);
    });
  });

  describe('moveToTrash', () => {
    it('moves a file into the trash and records it in the manifest', () => {
      const source = path.join(tmpDir, 'note.md');
      writeFile(source, 'hello world');
      const io = createIo({ now: 1700000000000 });

      const entry = moveToTrash(source, io);

      expect(entry).toMatchObject({
        name: 'note.md',
        originalPath: path.resolve(source),
        storedName: `${entry.id}__note.md`,
        deletedAt: 1700000000000,
        isDirectory: false,
        size: 11,
      });
      expect(fs.existsSync(source)).toBe(false);
      const storedPath = path.join(io.trashDir, entry.storedName);
      expect(fs.readFileSync(storedPath, 'utf-8')).toBe('hello world');

      const manifest = JSON.parse(fs.readFileSync(path.join(io.trashDir, 'index.json'), 'utf-8'));
      expect(manifest.version).toBe(1);
      expect(manifest.entries).toEqual([entry]);
    });

    it('moves a directory recursively and totals its recursive size', () => {
      const source = path.join(tmpDir, 'project');
      writeFile(path.join(source, 'a.txt'), '12345');
      writeFile(path.join(source, 'nested', 'b.txt'), '1234567890');
      const io = createIo({ now: 1000 });

      const entry = moveToTrash(source, io);

      expect(entry.isDirectory).toBe(true);
      expect(entry.size).toBe(15);
      expect(fs.existsSync(source)).toBe(false);
      const storedPath = path.join(io.trashDir, entry.storedName);
      expect(fs.statSync(storedPath).isDirectory()).toBe(true);
      expect(fs.readFileSync(path.join(storedPath, 'nested', 'b.txt'), 'utf-8')).toBe('1234567890');
    });

    it('creates the trash directory (including parents) on demand', () => {
      const source = path.join(tmpDir, 'a.txt');
      writeFile(source, 'x');
      const io = createIo({ trashDir: path.join(tmpDir, 'deep', 'nested', 'trash') });

      const entry = moveToTrash(source, io);

      expect(fs.existsSync(io.trashDir)).toBe(true);
      expect(fs.existsSync(path.join(io.trashDir, entry.storedName))).toBe(true);
    });

    it('sanitises unsafe names so storedName has no path separators', () => {
      const source = path.join(tmpDir, 'my weird (name)!.md');
      writeFile(source, 'content');
      const io = createIo();

      const entry = moveToTrash(source, io);

      expect(entry.name).toBe('my weird (name)!.md');
      expect(entry.storedName).not.toMatch(/[/\\]/);
      expect(entry.storedName).toBe(`${entry.id}__my_weird_name_.md`);
      expect(fs.existsSync(path.join(io.trashDir, entry.storedName))).toBe(true);
    });

    it('honours an explicit io.id and rejects invalid or duplicate ids', () => {
      const first = path.join(tmpDir, 'one.txt');
      const second = path.join(tmpDir, 'two.txt');
      writeFile(first, '1');
      writeFile(second, '2');

      const entry = moveToTrash(first, createIo({ id: 'custom-1', now: 5 }));
      expect(entry.id).toBe('custom-1');

      expect(() => moveToTrash(second, createIo({ id: 'custom-1', now: 6 }))).toThrow(
        /already exists/
      );
      expect(() => moveToTrash(second, createIo({ id: '../escape' }))).toThrow(/Invalid trash id/);
      expect(() => moveToTrash(second, createIo({ id: 'a/b' }))).toThrow(/Invalid trash id/);
      // The rejected moves left the file in place
      expect(fs.existsSync(second)).toBe(true);
    });

    it('appends a suffix when the destination file name already exists', () => {
      const io = createIo({ id: 'fixed', now: 1 });
      fs.mkdirSync(io.trashDir, { recursive: true });
      fs.writeFileSync(path.join(io.trashDir, 'fixed__dup.txt'), 'orphan', 'utf-8');
      const source = path.join(tmpDir, 'dup.txt');
      writeFile(source, 'fresh');

      const entry = moveToTrash(source, io);

      expect(entry.storedName).toBe('fixed__dup.txt-2');
      expect(fs.readFileSync(path.join(io.trashDir, entry.storedName), 'utf-8')).toBe('fresh');
      expect(fs.readFileSync(path.join(io.trashDir, 'fixed__dup.txt'), 'utf-8')).toBe('orphan');
    });

    it('rejects empty, non-string, null-byte and missing sources', () => {
      const io = createIo();
      expect(() => moveToTrash('', io)).toThrow(/non-empty string/);
      expect(() => moveToTrash(null, io)).toThrow(/non-empty string/);
      expect(() => moveToTrash('   ', io)).toThrow(/non-empty string/);
      expect(() => moveToTrash(`/tmp/a\0b`, io)).toThrow(/null bytes/);
      expect(() => moveToTrash(path.join(tmpDir, 'missing.txt'), io)).toThrow(
        /Source does not exist/
      );
    });

    it('leaves no temp files behind when writing the manifest', () => {
      const source = path.join(tmpDir, 'clean.txt');
      writeFile(source, 'x');
      const io = createIo();
      moveToTrash(source, io);

      const leftovers = fs.readdirSync(io.trashDir).filter((name) => name.includes('.tmp-'));
      expect(leftovers).toEqual([]);
    });

    it('rolls back the payload when the manifest write fails', () => {
      const source = path.join(tmpDir, 'rollback.txt');
      writeFile(source, 'precious');
      const badFs = Object.create(fs);
      // Fail the manifest write, after the payload has already been moved.
      badFs.writeFileSync = (file, data, enc) => {
        if (String(file).includes('index.json.tmp-')) throw new Error('disk full');
        return fs.writeFileSync(file, data, enc);
      };

      const io = createIo({ fs: badFs });
      expect(() => moveToTrash(source, io)).toThrow(/Failed to update trash manifest/);
      expect(fs.readFileSync(source, 'utf-8')).toBe('precious');
      expect(fs.readdirSync(io.trashDir)).toEqual([]);
    });

    it('supports now as a function', () => {
      const source = path.join(tmpDir, 'fn.txt');
      writeFile(source, 'x');
      const entry = moveToTrash(source, createIo({ now: () => 4242 }));
      expect(entry.deletedAt).toBe(4242);
    });
  });

  describe('list and readManifest', () => {
    it('returns entries sorted by deletedAt desc, then id asc', () => {
      const io = createIo();
      for (const [name, id, now] of [
        ['a.txt', 'b-id', 100],
        ['b.txt', 'a-id', 100],
        ['c.txt', 'c-id', 300],
        ['d.txt', 'd-id', 200],
      ]) {
        const source = path.join(tmpDir, name);
        writeFile(source, name);
        moveToTrash(source, createIo({ ...io, id, now }));
      }

      const entries = list(io);
      expect(entries.map((entry) => entry.id)).toEqual(['c-id', 'd-id', 'a-id', 'b-id']);
    });

    it('reads a missing manifest as an empty array', () => {
      expect(readManifest(createIo())).toEqual([]);
    });

    it('recovers from a corrupt manifest and drops unsafe entries', () => {
      const io = createIo();
      fs.mkdirSync(io.trashDir, { recursive: true });
      const manifestPath = path.join(io.trashDir, 'index.json');

      fs.writeFileSync(manifestPath, '{not json', 'utf-8');
      expect(readManifest(io)).toEqual([]);

      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          version: 1,
          entries: [
            {
              id: 'ok-1',
              name: 'good.md',
              originalPath: '/x/good.md',
              storedName: 'ok-1__good.md',
              deletedAt: 5,
              isDirectory: false,
              size: 3,
            },
            {
              id: 'bad/id',
              name: 'bad',
              originalPath: '/x/bad',
              storedName: 'bad__bad',
              deletedAt: 5,
            },
            {
              id: 'escape',
              name: 'esc',
              originalPath: '/x/esc',
              storedName: '../outside',
              deletedAt: 5,
            },
            {
              id: 'ok-1',
              name: 'dup',
              originalPath: '/x/dup',
              storedName: 'ok-1__dup',
              deletedAt: 6,
            },
            null,
          ],
        }),
        'utf-8'
      );
      const entries = readManifest(io);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ id: 'ok-1', name: 'good.md', size: 3 });
    });

    it('recovers after a corrupt manifest by writing a fresh one on next move', () => {
      const io = createIo({ now: 9 });
      fs.mkdirSync(io.trashDir, { recursive: true });
      fs.writeFileSync(path.join(io.trashDir, 'index.json'), 'garbage', 'utf-8');
      const source = path.join(tmpDir, 'recover.txt');
      writeFile(source, 'ok');

      const entry = moveToTrash(source, io);

      expect(list(io)).toEqual([entry]);
    });
  });

  describe('restore', () => {
    it('restores a file to its original path and removes the entry', () => {
      const source = path.join(tmpDir, 'restore.md');
      writeFile(source, 'restore me');
      const io = createIo({ now: 10 });
      const entry = moveToTrash(source, io);

      const result = restore(entry.id, io);

      expect(result).toMatchObject({ id: entry.id, restoredTo: path.resolve(source) });
      expect(fs.readFileSync(source, 'utf-8')).toBe('restore me');
      expect(list(io)).toEqual([]);
      expect(fs.existsSync(path.join(io.trashDir, entry.storedName))).toBe(false);
    });

    it('restores a directory with its nested content', () => {
      const source = path.join(tmpDir, 'folder');
      writeFile(path.join(source, 'sub', 'file.txt'), 'nested');
      const io = createIo({ now: 11 });
      const entry = moveToTrash(source, io);
      expect(fs.existsSync(source)).toBe(false);

      restore(entry.id, io);

      expect(fs.readFileSync(path.join(source, 'sub', 'file.txt'), 'utf-8')).toBe('nested');
      expect(list(io)).toEqual([]);
    });

    it('recreates a missing parent directory before restoring', () => {
      const source = path.join(tmpDir, 'gone', 'deep', 'file.txt');
      writeFile(source, 'content');
      const io = createIo();
      const entry = moveToTrash(source, io);
      fs.rmSync(path.join(tmpDir, 'gone'), { recursive: true, force: true });

      restore(entry.id, io);

      expect(fs.readFileSync(source, 'utf-8')).toBe('content');
    });

    it('throws when the restore destination already exists', () => {
      const source = path.join(tmpDir, 'exists.md');
      writeFile(source, 'old');
      const io = createIo();
      const entry = moveToTrash(source, io);
      writeFile(source, 'new');

      expect(() => restore(entry.id, io)).toThrow(/destination already exists/i);
      expect(fs.readFileSync(source, 'utf-8')).toBe('new');
      expect(list(io)).toHaveLength(1);
    });

    it('throws for missing ids, invalid ids and missing payloads', () => {
      const io = createIo();
      expect(() => restore('nope-1', io)).toThrow(/not found/i);
      expect(() => restore('../etc', io)).toThrow(/Invalid trash id/);
      expect(() => restore('', io)).toThrow(/Invalid trash id/);
      expect(() => restore(null, io)).toThrow(/Invalid trash id/);

      const source = path.join(tmpDir, 'missing-payload.txt');
      writeFile(source, 'x');
      const entry = moveToTrash(source, io);
      fs.rmSync(path.join(io.trashDir, entry.storedName), { force: true });
      expect(() => restore(entry.id, io)).toThrow(/missing/i);
    });
  });

  describe('purge / purgeAll', () => {
    it('permanently deletes one entry and leaves the others', () => {
      const io = createIo();
      const firstSource = path.join(tmpDir, 'one.txt');
      const secondSource = path.join(tmpDir, 'two.txt');
      writeFile(firstSource, '1');
      writeFile(secondSource, '2');
      const first = moveToTrash(firstSource, createIo({ ...io, id: 'e1', now: 1 }));
      const second = moveToTrash(secondSource, createIo({ ...io, id: 'e2', now: 2 }));

      expect(purge(first.id, io)).toBe(true);
      expect(fs.existsSync(path.join(io.trashDir, first.storedName))).toBe(false);
      expect(list(io).map((entry) => entry.id)).toEqual(['e2']);
      expect(fs.existsSync(path.join(io.trashDir, second.storedName))).toBe(true);
    });

    it('returns false for unknown or invalid ids', () => {
      const io = createIo();
      expect(purge('unknown-1', io)).toBe(false);
      expect(purge('../escape', io)).toBe(false);
      expect(purge('', io)).toBe(false);
    });

    it('purgeAll/emptyTrash clears payloads and manifest and returns the count', () => {
      const io = createIo();
      for (const name of ['a.txt', 'b.txt']) {
        const source = path.join(tmpDir, name);
        writeFile(source, name);
        moveToTrash(source, io);
      }
      expect(list(io)).toHaveLength(2);

      expect(emptyTrash(io)).toBe(2);
      expect(purgeAll).toBe(emptyTrash);
      expect(list(io)).toEqual([]);
      expect(fs.readdirSync(io.trashDir)).toEqual(['index.json']);

      expect(purgeAll(io)).toBe(0);
    });
  });

  describe('EXDEV fallback', () => {
    it('copies then removes a file when rename fails with EXDEV', () => {
      const source = path.join(tmpDir, 'cross-device.txt');
      writeFile(source, 'across devices');
      const io = createIo({ fs: makeExdevFs(), now: 77 });

      const entry = moveToTrash(source, io);

      expect(fs.existsSync(source)).toBe(false);
      expect(fs.readFileSync(path.join(io.trashDir, entry.storedName), 'utf-8')).toBe(
        'across devices'
      );
      expect(list(io)).toHaveLength(1);

      const result = restore(entry.id, io);
      expect(result.restoredTo).toBe(path.resolve(source));
      expect(fs.readFileSync(source, 'utf-8')).toBe('across devices');
    });

    it('copies then removes a directory when rename fails with EXDEV', () => {
      const source = path.join(tmpDir, 'cross-dir');
      writeFile(path.join(source, 'inner', 'x.txt'), 'dir data');
      const io = createIo({ fs: makeExdevFs() });

      const entry = moveToTrash(source, io);

      expect(fs.existsSync(source)).toBe(false);
      expect(
        fs.readFileSync(path.join(io.trashDir, entry.storedName, 'inner', 'x.txt'), 'utf-8')
      ).toBe('dir data');

      restore(entry.id, io);
      expect(fs.readFileSync(path.join(source, 'inner', 'x.txt'), 'utf-8')).toBe('dir data');
    });
  });
});

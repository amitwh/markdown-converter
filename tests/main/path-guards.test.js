/**
 * @jest-environment node
 *
 * Path safety helpers used by main-process IPC guards: blocked sensitive
 * locations (with boundary + symlink awareness), userData containment, and
 * canonical path resolution for not-yet-existing files.
 */

const path = require('path');
const PathGuards = require('../../src/main/PathGuards');

describe('PathGuards.isBlockedPath', () => {
  test('blocks system and credential locations on unix', () => {
    const opts = { platform: 'linux', homeDir: '/home/alice' };
    expect(PathGuards.isBlockedPath('/etc/passwd', opts)).toBe(true);
    expect(PathGuards.isBlockedPath('/etc', opts)).toBe(true);
    expect(PathGuards.isBlockedPath('/root/.bashrc', opts)).toBe(true);
    expect(PathGuards.isBlockedPath('/proc/self/environ', opts)).toBe(true);
    expect(PathGuards.isBlockedPath('/home/alice/.ssh/id_rsa', opts)).toBe(true);
    expect(PathGuards.isBlockedPath('/home/alice/.aws/credentials', opts)).toBe(true);
    expect(PathGuards.isBlockedPath('/home/alice/.config/gcloud/creds.json', opts)).toBe(true);
  });

  test('uses path boundaries so similar prefixes are not blocked', () => {
    const opts = { platform: 'linux', homeDir: '/home/alice' };
    expect(PathGuards.isBlockedPath('/etc-backup/notes.md', opts)).toBe(false);
    expect(PathGuards.isBlockedPath('/rooted/docs.md', opts)).toBe(false);
    expect(PathGuards.isBlockedPath('/home/alice/.ssh-backup/notes.md', opts)).toBe(false);
    expect(PathGuards.isBlockedPath('/home/alice/notes/file.md', opts)).toBe(false);
    expect(PathGuards.isBlockedPath('/tmp/work/doc.md', opts)).toBe(false);
  });

  test('blocks Windows system directories case-insensitively', () => {
    const opts = { platform: 'win32', homeDir: 'C:\\Users\\Alice' };
    expect(PathGuards.isBlockedPath('C:\\Windows\\System32\\cmd.exe', opts)).toBe(true);
    expect(PathGuards.isBlockedPath('c:/windows/system32', opts)).toBe(true);
    expect(PathGuards.isBlockedPath('C:\\Program Files\\App\\app.exe', opts)).toBe(true);
    expect(PathGuards.isBlockedPath('C:\\WindowsBackup\\notes.md', opts)).toBe(false);
    expect(PathGuards.isBlockedPath('C:\\Users\\Alice\\Documents\\a.md', opts)).toBe(false);
  });

  test('rejects empty, null-byte, and invalid inputs', () => {
    expect(PathGuards.isBlockedPath('')).toBe(true);
    expect(PathGuards.isBlockedPath(null)).toBe(true);
    expect(PathGuards.isBlockedPath('/tmp/bad\0name')).toBe(true);
  });
});

describe('PathGuards.isWithinDir', () => {
  test('accepts descendants only', () => {
    expect(PathGuards.isWithinDir('/app/data', '/app/data/file.md')).toBe(true);
    expect(PathGuards.isWithinDir('/app/data', '/app/data/nested/file.md')).toBe(true);
    expect(PathGuards.isWithinDir('/app/data', '/app/data')).toBe(false);
    expect(PathGuards.isWithinDir('/app/data', '/app/data2/file.md')).toBe(false);
    expect(PathGuards.isWithinDir('/app/data', '/app/other/../data/file.md')).toBe(true);
    expect(PathGuards.isWithinDir('/app/data', '/app/data/../secret')).toBe(false);
  });

  test('rejects null bytes and non-strings', () => {
    expect(PathGuards.isWithinDir('/app', '/app/a\0b')).toBe(false);
    expect(PathGuards.isWithinDir('/app', null)).toBe(false);
    expect(PathGuards.isWithinDir(null, '/app/x')).toBe(false);
  });
});

describe('PathGuards.canonicalPath', () => {
  test('resolves symlinks on the longest existing ancestor for new files', () => {
    const fakeFs = {
      realpathSync: (p) => {
        if (p === '/link/real') return '/real/dir';
        const err = new Error('ENOENT');
        err.code = 'ENOENT';
        throw err;
      },
    };
    expect(PathGuards.canonicalPath('/link/real/new/file.md', fakeFs, path.posix)).toBe(
      '/real/dir/new/file.md'
    );
  });

  test('returns existing path realpath directly', () => {
    const fakeFs = { realpathSync: () => '/canonical/target.md' };
    expect(PathGuards.canonicalPath('/some/symlink.md', fakeFs, path.posix)).toBe(
      '/canonical/target.md'
    );
  });

  test('falls back to the lexical path when realpath fails unexpectedly', () => {
    const fakeFs = {
      realpathSync: () => {
        const err = new Error('EACCES');
        err.code = 'EACCES';
        throw err;
      },
    };
    expect(PathGuards.canonicalPath('/tmp/a.md', fakeFs, path.posix)).toBe('/tmp/a.md');
  });

  test('returns null for invalid input', () => {
    expect(PathGuards.canonicalPath('')).toBeNull();
    expect(PathGuards.canonicalPath(null)).toBeNull();
    expect(PathGuards.canonicalPath('/tmp/a\0b')).toBeNull();
  });

  test('canonicalises a real temporary tree', () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-'));
    try {
      const file = path.join(dir, 'new.md');
      const canonical = PathGuards.canonicalPath(file, fs);
      expect(canonical).toBe(path.join(fs.realpathSync(dir), 'new.md'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('PathGuards.ensureFileExtension', () => {
  test('appends the preferred extension when the user typed a bare filename', () => {
    expect(PathGuards.ensureFileExtension('/tmp/report', ['md'], 'md')).toBe('/tmp/report.md');
    expect(PathGuards.ensureFileExtension('/tmp/report', ['md', 'markdown'], 'md')).toBe(
      '/tmp/report.md'
    );
    expect(PathGuards.ensureFileExtension('C:\\Docs\\report', ['docx'], 'docx')).toBe(
      'C:\\Docs\\report.docx'
    );
  });

  test('keeps paths that already carry an allowed extension (case-insensitive)', () => {
    expect(PathGuards.ensureFileExtension('/tmp/report.md', ['md', 'markdown'], 'md')).toBe(
      '/tmp/report.md'
    );
    expect(PathGuards.ensureFileExtension('/tmp/report.MARKDOWN', ['md', 'markdown'], 'md')).toBe(
      '/tmp/report.MARKDOWN'
    );
  });

  test('does not clobber an explicit different extension or invalid input', () => {
    expect(PathGuards.ensureFileExtension('/tmp/report.txt', ['md'], 'md')).toBe('/tmp/report.txt');
    expect(PathGuards.ensureFileExtension('/tmp/.hidden', ['md'], 'md')).toBe('/tmp/.hidden.md');
    expect(PathGuards.ensureFileExtension('', ['md'], 'md')).toBe('');
    expect(PathGuards.ensureFileExtension(null, ['md'], 'md')).toBe(null);
    expect(PathGuards.ensureFileExtension('/tmp/report', [], '')).toBe('/tmp/report');
  });
});

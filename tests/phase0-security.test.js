/**
 * @jest-environment node
 *
 * Phase 0 security hardening tests: pure path/URL validation helpers and
 * module-level template name defense in depth.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const PathGuards = require('../src/main/PathGuards');
const DailyNotesTemplates = require('../src/main/DailyNotesTemplates');

describe('PathGuards.isValidImageExt', () => {
  test.each(['png', 'PNG', 'jpg', 'JPG', 'jpeg', 'JpEg', 'gif', 'webp'])(
    'accepts allowed extension %s',
    (ext) => {
      expect(PathGuards.isValidImageExt(ext)).toBe(true);
    }
  );

  test.each([
    '',
    '.png',
    'svg',
    'exe',
    'png/../../secret',
    '../png',
    'png\0.jpg',
    'p n g',
    null,
    undefined,
    42,
    {},
  ])('rejects invalid extension %p', (ext) => {
    expect(PathGuards.isValidImageExt(ext)).toBe(false);
  });

  test('normalizeImageExt lowercases valid extensions and returns null for invalid input', () => {
    expect(PathGuards.normalizeImageExt('PNG')).toBe('png');
    expect(PathGuards.normalizeImageExt(' JPG ')).toBe('jpg');
    expect(PathGuards.normalizeImageExt('../png')).toBeNull();
    expect(PathGuards.normalizeImageExt('svg')).toBeNull();
  });
});

describe('PathGuards.isValidTemplateName', () => {
  test.each(['Daily Note', 'daily.md', 'morning-pages.md', 'journal', 'My Template.md'])(
    'accepts safe template name %p',
    (name) => {
      expect(PathGuards.isValidTemplateName(name)).toBe(true);
    }
  );

  test.each([
    '../x',
    'a/b',
    'a\\b',
    '..\\x',
    'a..b',
    '..',
    '.',
    '/etc/passwd',
    'C:\\evil.md',
    'bad\0name.md',
    '',
    '   ',
    null,
    undefined,
    42,
  ])('rejects unsafe template name %p', (name) => {
    expect(PathGuards.isValidTemplateName(name)).toBe(false);
  });
});

describe('PathGuards.safeJoinWithin', () => {
  const base = path.resolve('/tmp/phase0-base');

  test('returns an absolute path inside the base directory', () => {
    expect(PathGuards.safeJoinWithin(base, 'file.md')).toBe(path.join(base, 'file.md'));
    expect(PathGuards.safeJoinWithin(base, 'nested/file.md')).toBe(
      path.join(base, 'nested', 'file.md')
    );
  });

  test('handles a base path with a trailing separator', () => {
    expect(PathGuards.safeJoinWithin(`${base}${path.sep}`, 'file.md')).toBe(
      path.join(base, 'file.md')
    );
  });

  test.each([
    '../escape.md',
    'a/../../escape.md',
    '/etc/passwd',
    '..\\escape.md',
    'file\0.md',
    '',
    '.',
    'C:\\evil.md',
  ])('rejects escaping or invalid name %p', (name) => {
    expect(PathGuards.safeJoinWithin(base, name)).toBeNull();
  });

  test('rejects missing arguments', () => {
    expect(PathGuards.safeJoinWithin(null, 'file.md')).toBeNull();
    expect(PathGuards.safeJoinWithin(base, null)).toBeNull();
  });
});

describe('PathGuards.isAllowedExternalUrl', () => {
  test.each([
    'http://example.com',
    'https://example.com/docs?x=1#top',
    'mailto:user@example.com',
  ])('allows %p', (url) => {
    expect(PathGuards.isAllowedExternalUrl(url)).toBe(true);
  });

  test.each([
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,<script>alert(1)</script>',
    'ftp://example.com/file',
    'vbscript:msgbox(1)',
    '//example.com',
    'not a url',
    '',
    null,
    undefined,
    42,
    {},
  ])('rejects %p', (url) => {
    expect(PathGuards.isAllowedExternalUrl(url)).toBe(false);
  });
});

describe('DailyNotesTemplates path validation (defense in depth)', () => {
  let tmpDir;
  let templatesDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase0_dnt_'));
    templatesDir = path.join(tmpDir, 'templates');
    fs.mkdirSync(templatesDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('saveTemplate still accepts a simple name with a space', () => {
    const entry = DailyNotesTemplates.saveTemplate({
      dir: templatesDir,
      name: 'Daily Note',
      content: '# Daily',
      fs,
      pathUtil: path,
    });
    expect(entry.name).toBe('Daily Note.md');
    expect(fs.existsSync(path.join(templatesDir, 'Daily Note.md'))).toBe(true);
  });

  test.each(['../escape.md', 'a/b.md', '..\\escape.md', 'bad\0.md'])(
    'saveTemplate rejects %p',
    (name) => {
      expect(() =>
        DailyNotesTemplates.saveTemplate({
          dir: templatesDir,
          name,
          content: 'x',
          fs,
          pathUtil: path,
        })
      ).toThrow(/Invalid template/);
      expect(fs.existsSync(path.join(tmpDir, 'escape.md'))).toBe(false);
    }
  );

  test('deleteTemplate refuses traversal and leaves outside files intact', () => {
    const outside = path.join(tmpDir, 'escape.md');
    fs.writeFileSync(outside, 'keep');

    expect(
      DailyNotesTemplates.deleteTemplate({
        dir: templatesDir,
        name: '../escape.md',
        fs,
        pathUtil: path,
      })
    ).toBe(false);
    expect(fs.existsSync(outside)).toBe(true);
  });
});

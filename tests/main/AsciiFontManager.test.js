/**
 * @jest-environment node
 *
 * Tests the custom FIGlet font manager against a real temp directory, plus
 * the AsciiArt / figlet-adapter integration using the real figlet package.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const FontManager = require('../../src/main/AsciiFontManager');
const AsciiArt = require('../../src/main/AsciiArt');
const FigletAdapter = require('../../src/main/AsciiArt.figlet-adapter');

/**
 * Build a minimal but valid FIGlet font: height 1, glyph 'A' renders "A",
 * every other glyph renders a space. figlet's parseFont requires all 102
 * character blocks (ASCII 32..126 + 7 extended).
 */
function minimalFiglet({ signature = 'flf2a', charLine = 'A@' } = {}) {
  const header = `${signature}$ 1 1 2 0 0`;
  const lines = [];
  for (let code = 32; code <= 126; code++) {
    lines.push(code === 65 ? charLine : ' @');
  }
  for (let i = 0; i < 7; i++) lines.push(' @');
  return `${header}\n${lines.join('\n')}\n`;
}

let rootDir;
let fontDir;

function writeSource(name, content, dir = rootDir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ascii-fonts-'));
  fontDir = path.join(rootDir, 'custom-fonts');
  FigletAdapter._resetCache();
});

afterEach(() => {
  FigletAdapter._resetCache();
  fs.rmSync(rootDir, { recursive: true, force: true });
});

describe('AsciiFontManager: listCustomFonts', () => {
  test('returns [] for missing dir or empty dir', () => {
    expect(FontManager.listCustomFonts({ dir: fontDir })).toEqual([]);
    expect(FontManager.listCustomFonts({ dir: rootDir })).toEqual([]);
    expect(FontManager.listCustomFonts()).toEqual([]);
  });

  test('lists only .flf/.tlf regular files with id, name, path and size', () => {
    const flf = writeSource('beta-font.flf', minimalFiglet(), fontDir);
    writeSource('alpha.tlf', minimalFiglet({ signature: 'tlf2a' }), fontDir);
    writeSource('ignored.txt', 'not a font', fontDir);
    writeSource('.hidden.flf', minimalFiglet(), fontDir);
    fs.mkdirSync(path.join(fontDir, 'folder.flf'));
    const listed = FontManager.listCustomFonts({ dir: fontDir });
    expect(listed.map((f) => f.id)).toEqual(['alpha', 'beta-font']);
    const beta = listed.find((f) => f.id === 'beta-font');
    expect(beta).toMatchObject({
      id: 'beta-font',
      name: 'Beta Font',
      path: flf,
      size: fs.statSync(flf).size,
    });
  });
});

describe('AsciiFontManager: importFont', () => {
  test('imports a valid .flf file into the directory', () => {
    const source = writeSource('mini-test.flf', minimalFiglet());
    const result = FontManager.importFont({ sourcePath: source, dir: fontDir });
    expect(result.success).toBe(true);
    expect(result.font).toMatchObject({
      id: 'mini-test',
      name: 'Mini Test',
    });
    expect(path.dirname(result.font.path)).toBe(path.resolve(fontDir));
    expect(result.font.size).toBe(fs.statSync(result.font.path).size);
    expect(fs.readFileSync(result.font.path, 'utf8')).toBe(fs.readFileSync(source, 'utf8'));
  });

  test('accepts .tlf files and honours an explicit name', () => {
    const source = writeSource('whatever.tlf', minimalFiglet({ signature: 'tlf2a' }));
    const result = FontManager.importFont({
      sourcePath: source,
      dir: fontDir,
      name: 'Fancy Font',
    });
    expect(result.success).toBe(true);
    expect(result.font.id).toBe('fancy-font');
    expect(result.font.path.endsWith('.tlf')).toBe(true);
    expect(result.font.name).toBe('Fancy Font');
  });

  test('rejects missing source, directories and wrong extensions', () => {
    const missing = FontManager.importFont({
      sourcePath: path.join(rootDir, 'nope.flf'),
      dir: fontDir,
    });
    expect(missing.success).toBe(false);
    expect(missing.error).toBe('MISSING_SOURCE');

    const dirSource = FontManager.importFont({ sourcePath: rootDir, dir: fontDir });
    expect(dirSource.success).toBe(false);
    expect(dirSource.error).toBe('NOT_A_FILE');

    const txt = writeSource('font.txt', minimalFiglet());
    const wrongExt = FontManager.importFont({ sourcePath: txt, dir: fontDir });
    expect(wrongExt.success).toBe(false);
    expect(wrongExt.error).toBe('INVALID_EXTENSION');
    expect(fs.existsSync(fontDir)).toBe(false);
  });

  test('rejects missing/invalid FIGlet header and empty files', () => {
    const bad = writeSource('bad.flf', 'this is not a FIGlet font\n');
    const badResult = FontManager.importFont({ sourcePath: bad, dir: fontDir });
    expect(badResult.success).toBe(false);
    expect(badResult.error).toBe('INVALID_FONT');
    expect(badResult.message).toMatch(/flf2a|tlf2a/i);

    const badHeader = writeSource('bad-header.flf', 'flf2a$ x y z 0 0\nbody\n');
    expect(FontManager.importFont({ sourcePath: badHeader, dir: fontDir }).error).toBe(
      'INVALID_FONT'
    );

    const empty = writeSource('empty.flf', '');
    const emptyResult = FontManager.importFont({ sourcePath: empty, dir: fontDir });
    expect(emptyResult.success).toBe(false);
    expect(emptyResult.error).toBe('EMPTY_FILE');
  });

  test('rejects files over the 2 MB size cap', () => {
    const big = path.join(rootDir, 'big.flf');
    fs.writeFileSync(big, Buffer.alloc(FontManager.MAX_FONT_SIZE + 1, 0x41));
    const result = FontManager.importFont({ sourcePath: big, dir: fontDir });
    expect(result.success).toBe(false);
    expect(result.error).toBe('FILE_TOO_LARGE');
  });

  test('sanitizes traversal and control characters in the font name', () => {
    const source = writeSource('mini.flf', minimalFiglet());
    const result = FontManager.importFont({
      sourcePath: source,
      dir: fontDir,
      name: '../../evil\u0000name',
    });
    expect(result.success).toBe(true);
    expect(result.font.id).toBe('evil-name');
    expect(result.font.path).toBe(path.join(path.resolve(fontDir), 'evil-name.flf'));
    expect(FontManager.isPathInside(fontDir, result.font.path)).toBe(true);
    expect(fs.existsSync(path.join(rootDir, 'evil-name.flf'))).toBe(false);
  });

  test('suffixes conflicting names unless overwrite is set', () => {
    const firstSource = writeSource('one.flf', minimalFiglet({ charLine: 'A@' }));
    const secondSource = writeSource('two.flf', minimalFiglet({ charLine: 'B@' }));
    const first = FontManager.importFont({
      sourcePath: firstSource,
      dir: fontDir,
      name: 'Dup',
    });
    const second = FontManager.importFont({
      sourcePath: secondSource,
      dir: fontDir,
      name: 'Dup',
    });
    expect(first.font.id).toBe('dup');
    expect(second.font.id).toBe('dup-2');
    expect(fs.readFileSync(first.font.path, 'utf8')).toBe(fs.readFileSync(firstSource, 'utf8'));
    expect(fs.readFileSync(second.font.path, 'utf8')).toBe(fs.readFileSync(secondSource, 'utf8'));

    const overwritten = FontManager.importFont({
      sourcePath: secondSource,
      dir: fontDir,
      name: 'Dup',
      overwrite: true,
    });
    expect(overwritten.success).toBe(true);
    expect(overwritten.font.id).toBe('dup');
    expect(fs.readFileSync(overwritten.font.path, 'utf8')).toBe(
      fs.readFileSync(secondSource, 'utf8')
    );
    expect(FontManager.listCustomFonts({ dir: fontDir }).map((f) => f.id)).toEqual([
      'dup',
      'dup-2',
    ]);
  });
});

describe('AsciiFontManager: getCustomFontContent and deleteCustomFont', () => {
  test('reads content by id and rejects traversal ids', () => {
    const source = writeSource('mini.flf', minimalFiglet());
    const imported = FontManager.importFont({ sourcePath: source, dir: fontDir });
    const result = FontManager.getCustomFontContent({ id: imported.font.id, dir: fontDir });
    expect(result.success).toBe(true);
    expect(result.content).toBe(fs.readFileSync(source, 'utf8'));
    expect(result.font.id).toBe('mini');

    expect(FontManager.getCustomFontContent({ id: '../mini', dir: fontDir }).error).toBe(
      'INVALID_PATH'
    );
    expect(FontManager.getCustomFontContent({ id: 'missing', dir: fontDir }).error).toBe(
      'NOT_FOUND'
    );
  });

  test('deletes by id or name and never unlinks paths outside the directory', () => {
    const source = writeSource('mini.flf', minimalFiglet());
    const imported = FontManager.importFont({ sourcePath: source, dir: fontDir });
    const outside = path.join(rootDir, 'outside.flf');
    fs.writeFileSync(outside, 'sentinel', 'utf8');

    const traversal = FontManager.deleteCustomFont({ id: '../outside', dir: fontDir });
    expect(traversal.success).toBe(false);
    expect(fs.existsSync(outside)).toBe(true);

    const deleted = FontManager.deleteCustomFont({ id: imported.font.id, dir: fontDir });
    expect(deleted.success).toBe(true);
    expect(fs.existsSync(imported.font.path)).toBe(false);
    expect(FontManager.listCustomFonts({ dir: fontDir })).toEqual([]);
    expect(FontManager.deleteCustomFont({ id: 'mini', dir: fontDir }).error).toBe('NOT_FOUND');

    const second = FontManager.importFont({
      sourcePath: source,
      dir: fontDir,
      name: 'By Name',
    });
    const byName = FontManager.deleteCustomFont({ name: 'By Name', dir: fontDir });
    expect(byName.success).toBe(true);
    expect(fs.existsSync(second.font.path)).toBe(false);
  });

  test('ignores symlinks so a link inside the directory cannot escape', () => {
    fs.mkdirSync(fontDir, { recursive: true });
    const outside = path.join(rootDir, 'secret.flf');
    fs.writeFileSync(outside, minimalFiglet(), 'utf8');
    let linked = true;
    try {
      fs.symlinkSync(outside, path.join(fontDir, 'link.flf'));
    } catch {
      linked = false;
    }
    if (!linked) return; // platform without symlink permission
    expect(FontManager.listCustomFonts({ dir: fontDir })).toEqual([]);
    expect(FontManager.getCustomFontContent({ id: 'link', dir: fontDir }).success).toBe(false);
    expect(FontManager.deleteCustomFont({ id: 'link', dir: fontDir }).success).toBe(false);
    expect(fs.existsSync(outside)).toBe(true);
  });

  test('importFont refuses to overwrite a symlink target', () => {
    fs.mkdirSync(fontDir, { recursive: true });
    const outside = path.join(rootDir, 'outside-target.flf');
    fs.writeFileSync(outside, 'original', 'utf8');
    try {
      fs.symlinkSync(outside, path.join(fontDir, 'evil.flf'));
    } catch {
      return; // platform without symlink permission
    }
    const source = writeSource('evil.flf', minimalFiglet());
    const result = FontManager.importFont({
      sourcePath: source,
      dir: fontDir,
      name: 'Evil',
      overwrite: true,
    });
    expect(result.success).toBe(false);
    expect(result.error).toBe('INVALID_PATH');
    expect(fs.readFileSync(outside, 'utf8')).toBe('original');
  });
});

describe('AsciiArt custom font integration (real figlet)', () => {
  test('listFonts, getFontMeta and generate resolve an imported custom font', () => {
    const source = writeSource('mini-test.flf', minimalFiglet());
    const imported = FontManager.importFont({ sourcePath: source, dir: fontDir });
    expect(imported.success).toBe(true);

    const list = AsciiArt.listFonts({ customFontsDir: fontDir });
    const custom = list.find((f) => f.id === 'figlet:mini-test');
    expect(custom).toMatchObject({
      id: 'figlet:mini-test',
      kind: 'figlet',
      custom: true,
    });
    expect(custom.label).toMatch(/custom/i);

    expect(AsciiArt.getFontMeta('figlet:mini-test', { customFontsDir: fontDir })).toEqual({
      kind: 'figlet',
      custom: true,
    });
    expect(AsciiArt.getFontMeta('figlet:mini-test')).toBeNull();
    expect(
      AsciiArt.generate({ text: 'A', font: 'figlet:mini-test', customFontsDir: fontDir })
    ).toBe('A');
  });

  test('invalid font files in the directory are skipped by the listing', () => {
    fs.mkdirSync(fontDir, { recursive: true });
    fs.writeFileSync(path.join(fontDir, 'broken.flf'), 'not a figlet font', 'utf8');
    const list = AsciiArt.listFonts({ customFontsDir: fontDir });
    expect(list.some((f) => f.id === 'figlet:broken')).toBe(false);
  });

  test('supports an injected inline custom font list without touching the filesystem', () => {
    const customFonts = [{ id: 'inline-font', name: 'Inline Font', content: minimalFiglet() }];
    const list = AsciiArt.listFonts({ customFonts });
    expect(list.find((f) => f.id === 'figlet:inline-font')).toMatchObject({
      id: 'figlet:inline-font',
      kind: 'figlet',
      custom: true,
    });
    expect(
      AsciiArt.generate({
        text: 'A',
        font: 'figlet:inline-font',
        customFonts,
      })
    ).toBe('A');
  });

  test('default listFonts and generate are unchanged when no custom source is given', () => {
    const list = AsciiArt.listFonts();
    expect(list.some((f) => f.custom === true)).toBe(false);
    expect(list.filter((f) => f.kind === 'template')).toHaveLength(19);
    expect(AsciiArt.generate({ text: 'A', font: 'standard' }).length).toBeGreaterThan(0);
  });

  test('figlet adapter registers custom fonts under a namespaced name', () => {
    const source = writeSource('mini-test.flf', minimalFiglet());
    FontManager.importFont({ sourcePath: source, dir: fontDir });
    const registered = FigletAdapter.registerCustomFonts({ dir: fontDir });
    expect(registered).toHaveLength(1);
    expect(registered[0].id).toBe('mini-test');
    expect(registered[0].figletName).toBe('custom:mini-test');
    expect(FigletAdapter.generateFiglet('A', 'mini-test', {}, { customFontsDir: fontDir })).toBe(
      'A'
    );
  });

  test('adapter cache notices changed inline font content with the same id and size', () => {
    const first = AsciiArt.generate({
      text: 'A',
      font: 'figlet:inline',
      customFonts: [{ id: 'inline', name: 'Inline', content: minimalFiglet({ charLine: 'A@' }) }],
    });
    expect(first).toBe('A');
    const second = AsciiArt.generate({
      text: 'A',
      font: 'figlet:inline',
      customFonts: [{ id: 'inline', name: 'Inline', content: minimalFiglet({ charLine: 'B@' }) }],
    });
    expect(second).toBe('B');
  });
});

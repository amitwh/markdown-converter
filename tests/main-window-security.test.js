/**
 * @jest-environment jsdom
 *
 * Regression tests for the hardened main window (v5 M1.1/M1.2):
 *   - BrowserWindow webPreferences use preload + contextIsolation + sandbox
 *   - strict CSP without unsafe-eval/inline scripts in index.html
 *   - preload exposes only a contextBridge API and whitelists every channel the
 *     renderer/modules use
 *   - renderer bridge shims (electron/fs/path) behave safely without Node globals
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function extractBracketArray(source, constName) {
  const start = source.indexOf(`const ${constName} = [`);
  if (start === -1) return [];
  const end = source.indexOf('];', start);
  const block = source.slice(start, end);
  return [...block.matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

describe('main-window security configuration (M1.1/M1.2)', () => {
  test('BrowserWindow loads preload with contextIsolation + sandbox and no nodeIntegration', () => {
    const main = read('src/main.js');
    const start = main.indexOf('function createWindow()');
    expect(start).toBeGreaterThan(-1);
    const windowBlock = main.slice(start, start + 1200);
    expect(windowBlock).toMatch(/preload:\s*path\.join\(__dirname,\s*['"]preload\.js['"]\)/);
    expect(windowBlock).toMatch(/nodeIntegration:\s*false/);
    expect(windowBlock).toMatch(/contextIsolation:\s*true/);
    expect(windowBlock).toMatch(/sandbox:\s*true/);
    expect(windowBlock).not.toMatch(/nodeIntegration:\s*true/);
    expect(windowBlock).not.toMatch(/contextIsolation:\s*false/);
  });

  test('index.html enforces strict CSP and loads only bundled external scripts', () => {
    const html = read('src/index.html');
    const cspMatch = html.match(/http-equiv="Content-Security-Policy"\s*\n?\s*content="([^"]+)"/);
    expect(cspMatch).not.toBeNull();
    const csp = cspMatch[1];
    expect(csp).toMatch(/script-src\s+'self'(;|$)/);
    expect(csp).not.toMatch(/unsafe-eval/);
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(csp).toMatch(/style-src\s+'self'\s+'unsafe-inline'/);
    expect(csp).toMatch(/worker-src\s+'self'\s+blob:/);
    expect(csp).not.toMatch(/plantuml\.com/i);
    // Every script tag has a src (no inline scripts) and the renderer is the bundle.
    const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scriptTags.length).toBeGreaterThan(0);
    for (const tag of scriptTags) {
      expect(tag[1]).toMatch(/\bsrc=/);
      expect(tag[2].trim()).toBe('');
    }
    expect(html).toContain('src="renderer/app.bundle.js"');
    expect(html).not.toMatch(/src="renderer\.js"/);
    expect(html).not.toMatch(/<script[^>]*>[\s\S]*?eval\(/i);
  });

  test('preload exposes contextBridge API with sandbox-safe bridge helpers', () => {
    const preload = read('src/preload.js');
    expect(preload).toContain("contextBridge.exposeInMainWorld('electronAPI'");
    expect(preload).not.toMatch(/exposeInMainWorld\(['"]ipcRenderer/);
    expect(preload).not.toMatch(/exposeInMainWorld\(['"]require/);
    expect(preload).toContain('sendSync:');
    expect(preload).toContain('clipboard:');
    expect(preload).toContain('readBytes:');
    expect(preload).toContain('existsSync:');
    expect(preload).toContain('readTextSync:');
    expect(preload).toContain('fontDataUriSync:');
    expect(preload).toMatch(/onChunk:\s*\(cb\)\s*=>\s*\{/);
  });

  test('every literal renderer IPC channel is present in preload whitelists', () => {
    const preload = read('src/preload.js');
    const allowedSend = new Set(extractBracketArray(preload, 'ALLOWED_SEND_CHANNELS'));
    const allowedRecv = new Set(extractBracketArray(preload, 'ALLOWED_RECEIVE_CHANNELS'));

    const files = ['src/renderer.js'];
    const addDir = (dir, recursive = false) => {
      for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (recursive) addDir(`${dir}/${entry.name}`, true);
        } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.bundle.js')) {
          files.push(`${dir}/${entry.name}`);
        }
      }
    };
    addDir('src/renderer');
    addDir('src/sidebar');
    addDir('src/editor');
    addDir('src/plugins', true);
    addDir('src/quick-switcher');
    addDir('src/analytics');
    addDir('src/repl');
    files.push('src/print-preview.js', 'src/zen-mode.js', 'src/command-palette.js');

    const usedSend = new Set();
    const usedRecv = new Set();
    for (const file of files) {
      const source = read(file);
      for (const match of source.matchAll(
        /(?:ipcRenderer|window\.electronAPI)\.(?:send|invoke|sendSync)\('([^']+)'/g
      )) {
        // Skip the shim modules themselves
        usedSend.add(match[1]);
      }
      for (const match of source.matchAll(/ipcRenderer\.(?:on|once)\('([^']+)'/g)) {
        usedRecv.add(match[1]);
      }
    }
    // Dynamic media-operation channels.
    for (const channel of [
      'process-image-operation',
      'batch-image-operation',
      'process-audio-operation',
      'batch-audio-operation',
      'process-video-operation',
      'batch-video-operation',
      'batch-pdf-operation',
    ]) {
      usedSend.add(channel);
    }

    const missingSend = [...usedSend].filter((channel) => !allowedSend.has(channel)).sort();
    const missingRecv = [...usedRecv].filter((channel) => !allowedRecv.has(channel)).sort();
    expect(missingSend).toEqual([]);
    expect(missingRecv).toEqual([]);
  });

  test('main process registers the validated sandbox bridge handlers', () => {
    const main = read('src/main.js');
    for (const token of [
      "ipcMain.on('file:exists-sync'",
      "ipcMain.on('file:read-text-sync'",
      "ipcMain.on('read-file-binary-sync'",
      "ipcMain.handle('read-file-binary'",
      "ipcMain.on('print:font-data-uri'",
      "ipcMain.on('clipboard:write'",
    ]) {
      expect(main).toContain(token);
    }
    expect(main).toMatch(/function safePathCheck\(/);
    expect(main).toMatch(/function safeReadBinaryFile\(/);
    // Bridge helpers must check the sender.
    expect(main).toMatch(/isMainWindowSender\(event\) \? safeFileExists/);
  });

  test('package scripts build the renderer bundle before start/release', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts['build:renderer']).toBe('node scripts/build-renderer.js');
    expect(pkg.scripts.start).toContain('build-renderer.js');
    const release = read('scripts/release-local.js');
    expect(release).toContain("['run', 'build:renderer']");
  });
});

describe('renderer bridge shims', () => {
  afterEach(() => {
    delete window.electronAPI;
    jest.resetModules();
  });

  test('electron shim routes send/invoke/listeners/clipboard/webUtils through electronAPI', () => {
    const calls = [];
    const listeners = new Map();
    window.electronAPI = {
      send: jest.fn((channel, data) => calls.push(['send', channel, data])),
      invoke: jest.fn(async (channel, data) => ({ channel, data })),
      sendSync: jest.fn((channel, data) => ({ sync: channel, data })),
      on: jest.fn((channel, cb) => {
        listeners.set(channel, cb);
        return () => listeners.delete(channel);
      }),
      removeAllListeners: jest.fn(),
      clipboard: { writeText: jest.fn() },
      getFilePath: jest.fn((file) => `/resolved/${file.name}`),
    };
    const shim = require('../src/renderer/shims/electron');
    const { ipcRenderer } = shim;

    ipcRenderer.send('file-save', { x: 1 });
    expect(calls).toEqual([['send', 'file-save', { x: 1 }]]);

    return expect(ipcRenderer.invoke('read-file', '/a.md')).resolves.toEqual({
      channel: 'read-file',
      data: '/a.md',
    });
  });

  test('electron shim delivers listener payloads and supports remove/once cleanup', () => {
    const listeners = new Map();
    window.electronAPI = {
      send: jest.fn(),
      invoke: jest.fn(),
      sendSync: jest.fn(),
      on: jest.fn((channel, cb) => {
        listeners.set(channel, cb);
        return () => listeners.delete(channel);
      }),
      removeAllListeners: jest.fn(),
      clipboard: { writeText: jest.fn() },
      getFilePath: jest.fn(),
    };
    jest.resetModules();
    const { ipcRenderer } = require('../src/renderer/shims/electron');
    const handler = jest.fn();
    ipcRenderer.on('theme-changed', handler);
    expect(listeners.has('theme-changed')).toBe(true);
    listeners.get('theme-changed')('dark');
    expect(handler).toHaveBeenCalledWith({}, 'dark');

    ipcRenderer.removeListener('theme-changed', handler);
    expect(listeners.has('theme-changed')).toBe(false);

    const onceHandler = jest.fn();
    ipcRenderer.once('shortcuts-changed', onceHandler);
    listeners.get('shortcuts-changed')('payload');
    expect(onceHandler).toHaveBeenCalledWith({}, 'payload');
    expect(listeners.has('shortcuts-changed')).toBe(false);
  });

  test('electron shim exposes clipboard and webUtils without Node', () => {
    window.electronAPI = {
      send: jest.fn(),
      invoke: jest.fn(),
      sendSync: jest.fn(),
      on: jest.fn(() => () => {}),
      removeAllListeners: jest.fn(),
      clipboard: { writeText: jest.fn() },
      getFilePath: jest.fn(() => '/tmp/picked.png'),
    };
    jest.resetModules();
    const { clipboard, webUtils } = require('../src/renderer/shims/electron');
    clipboard.writeText('copied');
    expect(window.electronAPI.clipboard.writeText).toHaveBeenCalledWith('copied');
    expect(webUtils.getPathForFile({ name: 'picked.png' })).toBe('/tmp/picked.png');
  });

  test('fs shim delegates bounded reads to the preload file bridge', () => {
    window.electronAPI = {
      file: {
        existsSync: jest.fn((p) => p === '/exists.md'),
        readTextSync: jest.fn((p) => `text:${p}`),
        readSync: jest.fn(() => new Uint8Array([1, 2, 3])),
      },
    };
    jest.resetModules();
    const fsShim = require('../src/renderer/shims/fs');
    expect(fsShim.existsSync('/exists.md')).toBe(true);
    expect(fsShim.existsSync('/missing.md')).toBe(false);
    expect(fsShim.readFileSync('/a.md', 'utf-8')).toBe('text:/a.md');
    expect(Array.from(fsShim.readFileSync('/a.bin'))).toEqual([1, 2, 3]);
    expect(() => fsShim.writeFileSync('/a.md', 'x')).toThrow(/sandboxed renderer/);
  });

  test('fs shim fails closed without bridge', () => {
    jest.resetModules();
    const fsShim = require('../src/renderer/shims/fs');
    expect(fsShim.existsSync('/a')).toBe(false);
    expect(() => fsShim.readFileSync('/a', 'utf-8')).toThrow();
  });

  test('path shim handles POSIX and Windows paths', () => {
    jest.resetModules();
    const p = require('../src/renderer/shims/path');
    expect(p.basename('/a/b/note.md')).toBe('note.md');
    expect(p.basename('/a/b/note.md', '.md')).toBe('note');
    expect(p.dirname('/a/b/note.md')).toBe('/a/b');
    expect(p.extname('/a/b/note.md')).toBe('.md');
    expect(p.join('/a/b', 'c.md')).toBe('/a/b/c.md');
    expect(p.resolve('/a/b', '../c')).toBe('/a/c');
    expect(p.relative('/a/b', '/a/c/d')).toBe('../c/d');
    expect(p.isAbsolute('/a')).toBe(true);
    expect(p.isAbsolute('a')).toBe(false);
    expect(p.posix.basename('C:\\x\\y.md')).toBe('y.md');
    expect(p.basename('C:\\Users\\Me\\note.md')).toBe('note.md');
    expect(p.dirname('C:\\Users\\Me\\note.md')).toBe('C:\\Users\\Me');
    expect(p.join('C:\\Users\\Me', 'note.md')).toBe('C:\\Users\\Me\\note.md');
    expect(p.win32.sep).toBe('\\');
    expect(p.win32.extname('C:\\a\\b.txt')).toBe('.txt');
  });
});

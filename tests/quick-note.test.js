/**
 * Quick Note window hardening tests.
 *
 * The Quick Note window is a data-URL BrowserWindow that now shares the main
 * preload bridge instead of Node integration. These tests assert the static
 * security configuration, verify the preload whitelist gates both channels,
 * and execute the inline page script in jsdom to keep its behavior intact.
 *
 * @jest-environment jsdom
 */

const fs = require('fs');
const path = require('path');

jest.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (key, api) => {
      window[key] = api;
    },
  },
  ipcRenderer: {
    send: jest.fn(),
    invoke: jest.fn(() => Promise.resolve({ path: '/tmp/quick-notes.md' })),
    sendSync: jest.fn(),
    on: jest.fn(),
    once: jest.fn(),
    removeListener: jest.fn(),
    removeAllListeners: jest.fn(),
  },
  webUtils: {
    getPathForFile: jest.fn((file) => file && file.path),
  },
}));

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

const main = read('src/main.js');
const preload = read('src/preload.js');

const quickNoteStart = main.indexOf('function openQuickNoteWindow()');
const quickNoteEnd = main.indexOf("ipcMain.handle('quick-note:save'", quickNoteStart);
const quickNoteBlock =
  quickNoteStart >= 0 && quickNoteEnd > quickNoteStart
    ? main.slice(quickNoteStart, quickNoteEnd)
    : '';
const htmlMatch = quickNoteBlock.match(/encodeURIComponent\(`([\s\S]*?)`\)/);
const quickNoteHtml = htmlMatch ? htmlMatch[1] : '';
const scriptMatch = quickNoteHtml.match(/<script>([\s\S]*?)<\/script>/);
const quickNoteScript = scriptMatch ? scriptMatch[1] : '';

describe('Quick Note window security configuration', () => {
  test('window uses hardened webPreferences and the shared preload bridge', () => {
    expect(quickNoteStart).toBeGreaterThan(-1);
    expect(quickNoteHtml).not.toBe('');
    expect(quickNoteBlock).toMatch(/preload:\s*path\.join\(__dirname,\s*['"]preload\.js['"]\)/);
    expect(quickNoteBlock).toMatch(/nodeIntegration:\s*false/);
    expect(quickNoteBlock).toMatch(/contextIsolation:\s*true/);
    expect(quickNoteBlock).toMatch(/sandbox:\s*true/);
    expect(quickNoteBlock).not.toMatch(/nodeIntegration:\s*true/);
    expect(quickNoteBlock).not.toMatch(/contextIsolation:\s*false/);
    // Window ergonomics and navigation hardening stay in place.
    expect(quickNoteBlock).toMatch(/alwaysOnTop:\s*true/);
    expect(quickNoteBlock).toMatch(/hardenWindowNavigation\(quickNoteWindow\)/);
  });

  test('inline markup does not use Node require and calls the preload bridge', () => {
    expect(quickNoteScript).not.toBe('');
    expect(quickNoteHtml).not.toMatch(/require\s*\(\s*['"]electron['"]\s*\)/);
    expect(quickNoteHtml).not.toMatch(/\bipcRenderer\b/);
    expect(quickNoteHtml).toMatch(
      /window\.electronAPI\.invoke\(\s*['"]quick-note:save['"]\s*,\s*text\s*\)/
    );
    expect(quickNoteHtml).toMatch(/window\.electronAPI\.send\(\s*['"]quick-note:hide['"]\s*\)/);
  });

  test('inline markup carries a restrictive CSP without eval', () => {
    const cspMatch = quickNoteHtml.match(
      /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/
    );
    expect(cspMatch).not.toBeNull();
    const csp = cspMatch[1];
    expect(csp).toMatch(/default-src\s+'none'/);
    expect(csp).toMatch(/style-src\s+'unsafe-inline'/);
    expect(csp).toMatch(/script-src\s+'unsafe-inline'/);
    expect(csp).not.toMatch(/unsafe-eval/);
    expect(csp).not.toMatch(/https?:/);
  });

  test('preload whitelists both Quick Note bridge channels', () => {
    const allowedSend = extractBracketArray(preload, 'ALLOWED_SEND_CHANNELS');
    expect(allowedSend).toContain('quick-note:save');
    expect(allowedSend).toContain('quick-note:hide');
  });

  test('Quick Note handlers do not restrict the sender to the main window', () => {
    const saveStart = main.indexOf("ipcMain.handle('quick-note:save'");
    const saveHandler = main.slice(saveStart, main.indexOf('\n});', saveStart));
    const hideStart = main.indexOf("ipcMain.on('quick-note:hide'");
    const hideHandler = main.slice(hideStart, main.indexOf('\n});', hideStart));
    expect(saveHandler).not.toMatch(/isMainWindowSender/);
    expect(hideHandler).not.toMatch(/isMainWindowSender/);
  });
});

describe('Quick Note preload bridge', () => {
  function loadPreload() {
    require('../src/preload.js');
    return require('electron').ipcRenderer;
  }

  test('invoke forwards whitelisted quick-note:save payloads', async () => {
    const ipcRenderer = loadPreload();
    ipcRenderer.invoke.mockResolvedValueOnce({ path: '/userData/notes/quick-notes.md' });
    await expect(window.electronAPI.invoke('quick-note:save', 'hello')).resolves.toEqual({
      path: '/userData/notes/quick-notes.md',
    });
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('quick-note:save', 'hello');
  });

  test('send forwards the whitelisted quick-note:hide channel', () => {
    const ipcRenderer = loadPreload();
    window.electronAPI.send('quick-note:hide');
    expect(ipcRenderer.send).toHaveBeenCalledWith('quick-note:hide', undefined);
  });

  test('invoke and send block channels outside the whitelist', async () => {
    const ipcRenderer = loadPreload();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(window.electronAPI.invoke('quick-note:evil', 'x')).resolves.toBeNull();
      window.electronAPI.send('quick-note:evil');
      expect(ipcRenderer.invoke).not.toHaveBeenCalledWith('quick-note:evil', 'x');
      expect(ipcRenderer.send).not.toHaveBeenCalledWith('quick-note:evil', undefined);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('Quick Note inline page behavior', () => {
  function loadQuickNote() {
    const invoke = jest.fn(() => Promise.resolve({ path: '/notes/quick-notes.md' }));
    const send = jest.fn();
    window.electronAPI = { invoke, send };
    document.body.innerHTML =
      '<textarea id="note"></textarea><footer><span id="status">Appends to notes/quick-notes.md</span><button id="save" type="button">Save note</button></footer>';
    const script = document.createElement('script');
    // Wrap in an IIFE so each test gets a fresh scope instead of re-declaring
    // the production script's top-level `const note`/`const status` on the
    // shared jsdom window global; behavior is identical to the single-run page.
    script.textContent = `(function () {\n${quickNoteScript}\n})();`;
    document.body.appendChild(script);
    return { invoke, send };
  }

  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('Save invokes quick-note:save, clears the note and reports success', async () => {
    const { invoke, send } = loadQuickNote();
    const note = document.getElementById('note');
    const status = document.getElementById('status');
    note.value = '  hello note  ';
    document.getElementById('save').click();

    expect(invoke).toHaveBeenCalledWith('quick-note:save', 'hello note');
    await Promise.resolve();
    await Promise.resolve();
    expect(note.value).toBe('');
    expect(status.textContent).toMatch(/^Saved /);
    expect(send).not.toHaveBeenCalled();
  });

  test('blank note does not invoke save', () => {
    const { invoke } = loadQuickNote();
    const note = document.getElementById('note');
    note.value = '   ';
    document.getElementById('save').click();
    expect(invoke).not.toHaveBeenCalled();
  });

  test('Ctrl+Enter saves and Escape hides the window', async () => {
    const { invoke, send } = loadQuickNote();
    const note = document.getElementById('note');
    note.value = 'keyboard note';
    note.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })
    );
    expect(invoke).toHaveBeenCalledWith('quick-note:save', 'keyboard note');
    await Promise.resolve();
    await Promise.resolve();
    expect(note.value).toBe('');

    note.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(send).toHaveBeenCalledWith('quick-note:hide');
  });

  test('failed save keeps the note text and reports the error', async () => {
    const { invoke } = loadQuickNote();
    const note = document.getElementById('note');
    const status = document.getElementById('status');
    invoke.mockRejectedValueOnce(new Error('disk full'));
    note.value = 'keep me';
    document.getElementById('save').click();
    await Promise.resolve();
    await Promise.resolve();
    expect(note.value).toBe('keep me');
    expect(status.textContent).toBe('Save failed: disk full');
  });
});

#!/usr/bin/env node
/**
 * Electron end-to-end smoke test (v5 M1.6).
 *
 * Launches the real app under Electron with remote debugging enabled, attaches
 * over the Chrome DevTools Protocol (no Playwright dependency), and verifies
 * the primary editor flow:
 *   1. app boots and the CodeMirror editor mounts
 *   2. programmatic content renders in the live preview
 *   3. preview sanitisation blocks script/event-handler injection
 *   4. Preferences modal opens with working tool buttons and closes
 *   5. Keyboard Shortcuts modal opens, lists commands and closes
 *   6. Tabs: new tab, pin, drag-order helper (reorderTab) and cleanup
 *
 * On Linux CI run it with `xvfb-run -a npm run test:e2e`.
 * Exit code 0 = all checks passed.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const net = require('net');

let DEBUG_PORT = Number(process.env.MC_E2E_PORT || 0);
const ROOT = path.resolve(__dirname, '..');
const TIMEOUT_MS = Number(process.env.MC_E2E_TIMEOUT || 65000);

const results = [];
const dialogAxeResults = [];
let child = null;
let ws = null;
let nextId = 1;
const pending = new Map();

function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  const badge = ok ? 'PASS' : 'FAIL';
  console.log(`[e2e] ${badge} ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, { timeoutMs = 15000, intervalMs = 200, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? ` (last error: ${lastError.message})` : ''}`
  );
}

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try {
        socket.close();
      } catch {
        // ignore
      }
      reject(new Error('CDP WebSocket connection timed out'));
    }, 10000);
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('CDP WebSocket connection failed'));
    });
    socket.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.method === 'Runtime.exceptionThrown') {
        const details = message.params && message.params.exceptionDetails;
        const text =
          (details && details.exception && details.exception.description) ||
          (details && details.text) ||
          'renderer exception';
        if (process.env.MC_E2E_VERBOSE) console.error(`[e2e][renderer-exception] ${text}`);
        return;
      }
      if (message.method === 'Runtime.consoleAPICalled' && process.env.MC_E2E_VERBOSE) {
        const parts = (message.params.args || []).map((arg) => arg.value ?? arg.description ?? '');
        const kind = message.params.type || 'log';
        if (kind === 'error' || kind === 'warning') {
          console.error(`[e2e][renderer-${kind}] ${parts.join(' ')}`);
        }
        return;
      }
      if (!message.id || !pending.has(message.id)) return;
      const { resolve: resolveCall, reject: rejectCall } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) {
        rejectCall(new Error(message.error.message || 'CDP error'));
      } else {
        resolveCall(message.result);
      }
    });
  });
}

function cdpSend(method, params = {}) {
  return new Promise((resolve, reject) => {
    if (!ws) {
      reject(new Error('CDP not connected'));
      return;
    }
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`CDP call timed out: ${method}`));
      }
    }, 15000);
  });
}

async function evaluate(expression) {
  const result = await cdpSend('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    const text =
      result.exceptionDetails.exception?.description ||
      result.exceptionDetails.text ||
      'evaluation error';
    throw new Error(text);
  }
  return result.result?.value;
}

async function auditOpenDialog(name) {
  try {
    const violations = await evaluate(`(async () => {
      if (!window.axe) return [];
      const results = await window.axe.run(document, { resultTypes: ['violations'] });
      return results.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.length,
        targets: v.nodes.slice(0, 2).map((n) => n.target && n.target.join(' ')),
      }));
    })()`);
    dialogAxeResults.push({ dialog: name, violations: violations || [] });
  } catch (error) {
    dialogAxeResults.push({
      dialog: name,
      violations: [{ id: 'axe-error', impact: 'serious', nodes: 1, targets: [error.message] }],
    });
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function setEditorText(text) {
  await evaluate(`(() => {
    const content = document.querySelector('.tab-content.active .cm-content') ||
      document.querySelector('.cm-content');
    if (!content) return false;
    content.focus();
    return true;
  })()`);
  // Select all (Ctrl+A) then replace via Backspace + insertText so CodeMirror
  // receives the edit through real input events.
  const key = (type, keyName, code, vk, modifiers = 0) =>
    cdpSend('Input.dispatchKeyEvent', {
      type,
      key: keyName,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      modifiers,
    });
  await key('keyDown', 'a', 'KeyA', 65, 2);
  await key('keyUp', 'a', 'KeyA', 65, 2);
  await key('keyDown', 'Backspace', 'Backspace', 8);
  await key('keyUp', 'Backspace', 'Backspace', 8);
  if (text) await cdpSend('Input.insertText', { text });
  return true;
}

async function pressKey(keyName, code, windowsVirtualKeyCode, modifiers = 0) {
  await cdpSend('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: keyName,
    code,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode: windowsVirtualKeyCode,
    modifiers,
  });
  await cdpSend('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: keyName,
    code,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode: windowsVirtualKeyCode,
    modifiers,
  });
}

async function launchElectron() {
  const electronPath = require('electron');
  const tmpConfig = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-e2e-'));
  const env = { ...process.env };
  if (process.platform === 'linux') {
    env.XDG_CONFIG_HOME = tmpConfig;
  }
  if (!DEBUG_PORT) DEBUG_PORT = await getFreePort();
  const args = [ROOT, `--remote-debugging-port=${DEBUG_PORT}`, '--no-sandbox'];
  const useXvfb = process.platform === 'linux' && !process.env.DISPLAY;
  // Detached process group so cleanup can terminate Electron + xvfb-run +
  // Xvfb together; otherwise orphaned Electron instances keep the debug port
  // alive and later runs attach to stale code.
  if (useXvfb) {
    child = spawn('xvfb-run', ['-a', electronPath, ...args], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
  } else {
    child = spawn(electronPath, args, {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
  }
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    if (stderr.length < 20000) stderr += String(chunk);
  });
  child.on('exit', (code) => {
    if (code && code !== 0 && process.env.MC_E2E_VERBOSE) {
      console.error(`[e2e] Electron exited with code ${code}\n${stderr}`);
    }
  });
  return { tmpConfig, getStderr: () => stderr };
}

async function findPageTarget() {
  return waitFor(
    async () => {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
      if (!response.ok) return null;
      const targets = await response.json();
      return (
        targets.find(
          (target) =>
            target.type === 'page' &&
            typeof target.url === 'string' &&
            target.url.includes('index.html') &&
            target.webSocketDebuggerUrl
        ) || null
      );
    },
    { timeoutMs: 25000, label: 'Electron main window CDP target' }
  );
}

function createBatchFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-e2e-batch-'));
  const inputDir = path.join(root, 'input');
  const outputDir = path.join(root, 'output');
  fs.mkdirSync(path.join(inputDir, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(inputDir, 'one.md'), '# One\n\nFirst batch document.\n', 'utf8');
  fs.writeFileSync(
    path.join(inputDir, 'nested', 'two.md'),
    '# Two\n\nSecond batch document.\n',
    'utf8'
  );
  return { root, inputDir, outputDir };
}

async function createTestPdf() {
  const { PDFDocument, StandardFonts, rgb } = require('@cantoo/pdf-lib');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-e2e-pdf-'));
  const pdfPath = path.join(dir, 'e2e-sample.pdf');
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 300]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Hello PDF Viewer', { x: 40, y: 240, size: 18, font, color: rgb(0.1, 0.1, 0.1) });
  fs.writeFileSync(pdfPath, await doc.save());
  return pdfPath;
}

async function runChecks(pdfPath, batchFixture) {
  await cdpSend('Runtime.enable');

  // 1. Boot + editor mount + sandbox security boundary
  let booted = false;
  try {
    booted = await waitFor(
      () =>
        evaluate(`(() => {
          return Boolean(
            document.readyState === 'complete' &&
            window.electronAPI &&
            typeof window.electronAPI.invoke === 'function' &&
            document.querySelector('.codemirror-container .cm-editor')
          );
        })()`),
      { timeoutMs: 20000, label: 'editor mount' }
    );
  } catch (error) {
    booted = false;
  }
  record('app boots and editor mounts', booted === true);
  if (!booted) throw new Error('Editor did not mount');

  const sandboxed = await evaluate(`(() => {
    const api = window.electronAPI;
    return (
      typeof window.require === 'undefined' &&
      typeof window.module === 'undefined' &&
      typeof window.process === 'undefined' &&
      api &&
      typeof api.invoke === 'function' &&
      typeof api.on === 'function' &&
      typeof api.send === 'function' &&
      typeof window.require !== 'function'
    );
  })()`);
  record('main window has no Node globals and exposes contextBridge API', sandboxed === true);

  const cspCheck = await evaluate(`(() => {
    const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
    const csp = meta ? meta.getAttribute('content') || '' : '';
    const scriptSrc = (csp.match(/script-src[^;]*/) || [''])[0];
    return {
      hasCsp: Boolean(csp),
      noUnsafeEval: !/unsafe-eval/i.test(csp),
      scriptSrcSelfOnly: !/unsafe-inline|unsafe-eval|\\*/.test(scriptSrc) &&
        /script-src\\s+'self'/.test(csp),
      noInlineScripts: document.querySelectorAll('script:not([src])').length === 0,
    };
  })()`);
  record(
    'strict CSP has no unsafe-eval/inline scripts',
    cspCheck &&
      cspCheck.hasCsp &&
      cspCheck.noUnsafeEval &&
      cspCheck.scriptSrcSelfOnly &&
      cspCheck.noInlineScripts,
    cspCheck ? JSON.stringify(cspCheck) : 'no CSP result'
  );

  // 1a2. Sidebar rail icons: Lucide SVGs, accessible names, per-function colours.
  let sidebarCheck = null;
  try {
    sidebarCheck = await evaluate(`(() => {
      const icons = Array.from(document.querySelectorAll('.sidebar-icons .sidebar-icon'));
      const svgIcons = icons.filter((btn) => btn.querySelector('svg.lucide'));
      const colours = new Set(icons.map((btn) => getComputedStyle(btn).color));
      const noPills = icons.every((btn) => {
        const style = getComputedStyle(btn);
        return style.backgroundColor === 'rgba(0, 0, 0, 0)' && parseFloat(style.borderTopWidth) === 0;
      });
      const labelled = icons.every((btn) => {
        const label = btn.getAttribute('aria-label') || btn.getAttribute('title') || '';
        return label.trim().length > 0;
      });
      return {
        count: icons.length,
        lucide: svgIcons.length,
        distinctColours: colours.size,
        noPills,
        labelled,
      };
    })()`);
  } catch (error) {
    sidebarCheck = { error: error.message };
  }
  record(
    'Sidebar icons are borderless/pill-free Lucide SVGs with per-function colours and labels',
    Boolean(
      sidebarCheck &&
      !sidebarCheck.error &&
      sidebarCheck.count >= 9 &&
      sidebarCheck.lucide === sidebarCheck.count &&
      sidebarCheck.distinctColours >= 5 &&
      sidebarCheck.noPills &&
      sidebarCheck.labelled
    ),
    JSON.stringify(sidebarCheck)
  );

  // 1a3. Sidebar panel resize handle: pointer drag, keyboard step, reset, collapse.
  let resizeCheck = null;
  try {
    resizeCheck = await evaluate(`(() => {
      const sidebar = document.getElementById('sidebar');
      const handle = document.getElementById('sidebar-resizer');
      const explorer = document.querySelector('.sidebar-icon[data-panel="explorer"]');
      if (!sidebar || !handle || !explorer) return { error: 'missing sidebar elements' };
      const readWidth = () =>
        parseInt(sidebar.style.getPropertyValue('--sidebar-panel-width'), 10) ||
        parseInt(getComputedStyle(sidebar).getPropertyValue('--sidebar-panel-width'), 10);
      explorer.click();
      const expanded = !sidebar.classList.contains('collapsed');
      const before = readWidth();
      handle.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, clientX: 300, button: 0 })
      );
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 420 }));
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 420 }));
      const afterDrag = readWidth();
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      const afterKey = readWidth();
      const ariaNow = Number(handle.getAttribute('aria-valuenow'));
      handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      const afterReset = readWidth();
      explorer.click();
      const collapsed = sidebar.classList.contains('collapsed');
      return { expanded, before, afterDrag, afterKey, ariaNow, afterReset, collapsed };
    })()`);
  } catch (error) {
    resizeCheck = { error: error.message };
  }
  record(
    'Sidebar panel resizes by drag/keyboard, resets on double-click and hides when collapsed',
    Boolean(
      resizeCheck &&
      !resizeCheck.error &&
      resizeCheck.expanded &&
      resizeCheck.afterDrag === resizeCheck.before + 120 &&
      resizeCheck.afterKey === resizeCheck.afterDrag - 16 &&
      resizeCheck.ariaNow === resizeCheck.afterKey &&
      resizeCheck.afterReset === 280 &&
      resizeCheck.collapsed
    ),
    JSON.stringify(resizeCheck)
  );

  // 1a4. Markdown toolbar icons: Lucide SVGs with per-function colours, no pills.
  let toolbarCheck = null;
  try {
    toolbarCheck = await evaluate(`(() => {
      const buttons = Array.from(document.querySelectorAll('.toolbar button'));
      const withIcons = buttons.filter((btn) => btn.querySelector('svg.lucide'));
      const colours = new Set(buttons.map((btn) => getComputedStyle(btn).color));
      const noPills = buttons.every((btn) => {
        const style = getComputedStyle(btn);
        return (
          style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
          (style.borderTopColor === 'rgba(0, 0, 0, 0)' || parseFloat(style.borderTopWidth) === 0)
        );
      });
      return {
        count: buttons.length,
        lucide: withIcons.length,
        distinctColours: colours.size,
        noPills,
      };
    })()`);
  } catch (error) {
    toolbarCheck = { error: error.message };
  }
  record(
    'Toolbar icons are borderless/pill-free Lucide SVGs with per-function colours',
    Boolean(
      toolbarCheck &&
      !toolbarCheck.error &&
      toolbarCheck.count >= 20 &&
      toolbarCheck.lucide === toolbarCheck.count &&
      toolbarCheck.distinctColours >= 10 &&
      toolbarCheck.noPills
    ),
    JSON.stringify(toolbarCheck)
  );

  // 1a5. Status bar information + ConcreteInfo footer + modern sidebar panels.
  let statusCheck = null;
  try {
    statusCheck = await evaluate(`(() => {
      const ids = [
        'status-text', 'status-file-path', 'word-count', 'char-count', 'reading-time',
        'grade-level', 'writing-goal', 'doc-status', 'tab-count', 'line-col', 'encoding',
        'language-mode', 'offline-ready',
      ];
      const missing = ids.filter((id) => !document.getElementById(id));
      const links = Array.from(document.querySelectorAll('.status-bar .status-link'));
      const linkIcons = links.filter((a) => a.querySelector('svg.lucide')).length;
      const linkHrefs = links.map((a) => a.getAttribute('href'));
      const copyright = document.querySelector('.status-bar .status-copyright')?.textContent || '';
      const tabCount = document.getElementById('tab-count')?.textContent || '';
      const offline = document.getElementById('offline-ready')?.textContent || '';
      return {
        missing,
        links: links.length,
        linkIcons,
        linkHrefs,
        copyright,
        tabCount,
        offline,
        docStatus: document.getElementById('doc-status')?.textContent || '',
      };
    })()`);
  } catch (error) {
    statusCheck = { error: error.message };
  }
  record(
    'Status bar carries save state, tab count, Offline badge and ConcreteInfo links',
    Boolean(
      statusCheck &&
      !statusCheck.error &&
      statusCheck.missing.length === 0 &&
      statusCheck.links === 3 &&
      statusCheck.linkIcons === 3 &&
      statusCheck.linkHrefs.some((h) => h && h.includes('concreteinfo.in')) &&
      statusCheck.linkHrefs.some((h) => h && h.includes('linkedin.com/company/concreteinfo')) &&
      statusCheck.linkHrefs.some((h) => h && h.includes('github.com/amitwh/pageweaver')) &&
      statusCheck.copyright.includes('ConcreteInfo') &&
      /Tabs: \d+/.test(statusCheck.tabCount) &&
      statusCheck.offline.includes('Offline-ready')
    ),
    JSON.stringify(statusCheck)
  );

  let panelsCheck = null;
  try {
    panelsCheck = await evaluate(`(async () => {
      const raf = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const searchBtn = document.querySelector('.sidebar-icon[data-panel="search"]');
      const notesBtn = document.querySelector('.sidebar-icon[data-panel="daily-notes"]');
      if (!searchBtn || !notesBtn) return { error: 'missing panel rail buttons' };
      searchBtn.click();
      await raf();
      const searchPanel = document.querySelector('.search-panel.side-panel');
      const search = {
        rendered: Boolean(searchPanel),
        modeBtns: searchPanel ? searchPanel.querySelectorAll('.search-mode-btn').length : 0,
        icons: searchPanel ? searchPanel.querySelectorAll('svg.lucide').length : 0,
        runBtn: Boolean(document.getElementById('search-run')),
      };
      searchBtn.click();
      await raf();
      notesBtn.click();
      await raf();
      const notesPanel = document.querySelector('.daily-notes-panel.side-panel');
      const notes = {
        rendered: Boolean(notesPanel),
        todayBtn: Boolean(document.getElementById('daily-notes-today')),
        icons: notesPanel ? notesPanel.querySelectorAll('svg.lucide').length : 0,
        list: Boolean(document.getElementById('daily-notes-list')),
      };
      notesBtn.click();
      await raf();
      return { search, notes, collapsed: document.getElementById('sidebar').classList.contains('collapsed') };
    })()`);
  } catch (error) {
    panelsCheck = { error: error.message };
  }
  record(
    'Search and Daily Notes panels use the modern CAMS2 card/toolbar UI',
    Boolean(
      panelsCheck &&
      !panelsCheck.error &&
      panelsCheck.search.rendered &&
      panelsCheck.search.modeBtns === 2 &&
      panelsCheck.search.icons >= 4 &&
      panelsCheck.search.runBtn &&
      panelsCheck.notes.rendered &&
      panelsCheck.notes.todayBtn &&
      panelsCheck.notes.icons >= 3 &&
      panelsCheck.notes.list &&
      panelsCheck.collapsed
    ),
    JSON.stringify(panelsCheck)
  );

  // 1b. Keyboard skip link reaches the editor (screen-reader/keyboard path).
  await evaluate(`(() => {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    return true;
  })()`);
  await pressKey('Tab', 'Tab', 9);
  const skipFocused = await evaluate(
    `Boolean(document.activeElement && document.activeElement.classList.contains('skip-link'))`
  );
  await pressKey('Enter', 'Enter', 13);
  let skipMovedFocus = false;
  try {
    skipMovedFocus = await waitFor(
      () =>
        evaluate(`(() => {
          const active = document.activeElement;
          return Boolean(active) && (active.id === 'editor-container' || active.classList.contains('cm-content'));
        })()`),
      { label: 'skip link focus target', timeoutMs: 2000 }
    );
  } catch {
    skipMovedFocus = false;
  }
  record(
    'Skip link is first focus stop and moves focus to the editor',
    skipFocused && skipMovedFocus,
    JSON.stringify({ skipFocused, skipMovedFocus })
  );

  // 2. Content -> live preview
  await setEditorText('# Smoke Test\n\nHello **world** and [link](https://example.com).');
  const previewOk = await waitFor(
    () =>
      evaluate(`(() => {
        const preview = document.querySelector('.tab-content.active .preview-content');
        if (!preview) return false;
        return /Smoke Test/.test(preview.textContent) &&
          Boolean(preview.querySelector('strong')) &&
          preview.querySelector('strong').textContent === 'world' &&
          Boolean(preview.querySelector('a[href="https://example.com"]'));
      })()`),
    { label: 'preview render' }
  );
  record('markdown preview renders heading/emphasis/link', previewOk === true);

  // 3. Sanitisation: script + event handler must be removed
  await evaluate(`(() => { window.__e2eXss = undefined; return true; })()`);
  await setEditorText(
    '# XSS\n\n<script>window.__e2eXss = "script"<\/script>\n\n<img src="x" onerror="window.__e2eXss = 1">'
  );
  const sanitized = await waitFor(
    () =>
      evaluate(`(() => {
        const preview = document.querySelector('.tab-content.active .preview-content');
        if (!preview || !/XSS/.test(preview.textContent)) return false;
        return preview.querySelectorAll('script').length === 0 &&
          preview.querySelectorAll('[onerror]').length === 0 &&
          window.__e2eXss === undefined;
      })()`),
    { label: 'preview sanitisation' }
  );
  record('preview strips <script> and onerror handlers', sanitized === true);

  // 3b. Mermaid diagram rendering still works in the live preview.
  await setEditorText('# Diagram\n\n~~~mermaid\ngraph TD\n  A[Start] --> B[Finish]\n~~~');
  let mermaidOk = false;
  try {
    mermaidOk = await waitFor(
      () =>
        evaluate(`(() => {
          const preview = document.querySelector('.tab-content.active .preview-content');
          if (!preview || !/Diagram/.test(preview.textContent)) return false;
          const svg = preview.querySelector('.mermaid svg, svg[id^="mermaid"]');
          return Boolean(svg && svg.textContent.trim().length > 0);
        })()`),
      { label: 'Mermaid diagram render', timeoutMs: 15000 }
    );
  } catch {
    mermaidOk = false;
  }
  record('Mermaid diagram renders in the live preview', mermaidOk === true);

  // 3c. KaTeX math rendering still works under strict CSP.
  await setEditorText('# Math\n\n$$E = mc^2$$');
  let katexOk = false;
  try {
    katexOk = await waitFor(
      () =>
        evaluate(`(() => {
          const preview = document.querySelector('.tab-content.active .preview-content');
          if (!preview || !/Math/.test(preview.textContent)) return false;
          const node = preview.querySelector('.katex');
          return Boolean(node && node.textContent.trim().length > 0);
        })()`),
      { label: 'KaTeX render', timeoutMs: 8000 }
    );
  } catch {
    katexOk = false;
  }
  record('KaTeX math renders in the live preview', katexOk === true);

  // 3d. Automated accessibility audit (axe-core, injected via CDP).
  let a11yOk = false;
  let a11yDetail = '';
  try {
    const axeSource = fs.readFileSync(
      path.join(ROOT, 'node_modules', 'axe-core', 'axe.min.js'),
      'utf8'
    );
    await cdpSend('Runtime.evaluate', { expression: axeSource, returnByValue: true });
    const report = await evaluate(`(async () => {
      const results = await window.axe.run(document, {
        resultTypes: ['violations'],
      });
      const summary = results.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.length,
        targets: v.nodes.slice(0, 3).map((n) => n.target && n.target.join(' ')),
      }));
      return {
        violations: summary,
        critical: summary.filter((v) => v.impact === 'critical').length,
        serious: summary.filter((v) => v.impact === 'serious').length,
        moderate: summary.filter((v) => v.impact === 'moderate').length,
        minor: summary.filter((v) => v.impact === 'minor').length,
      };
    })()`);
    a11yOk = report && report.critical === 0 && report.serious === 0;
    a11yDetail = JSON.stringify(report);
  } catch (error) {
    a11yOk = false;
    a11yDetail = error.message;
  }
  record(
    'axe-core accessibility audit has no critical/serious violations',
    a11yOk === true,
    a11yDetail
  );

  // 3z. Accessibility tree snapshot (screen-reader oriented landmark/name check).
  let axAudit = { main: false, editorNamed: false, unnamedButtons: -1, headings: 0 };
  try {
    await cdpSend('Accessibility.enable');
    const axTree = await cdpSend('Accessibility.getFullAXTree');
    const axNodes = (axTree && axTree.nodes) || [];
    const visible = axNodes.filter((node) => !node.ignored);
    axAudit = {
      main: visible.some((node) => node.role && node.role.value === 'main'),
      editorNamed: visible.some(
        (node) =>
          node.role &&
          node.role.value === 'textbox' &&
          /markdown editor/i.test((node.name && node.name.value) || '')
      ),
      unnamedButtons: visible.filter(
        (node) =>
          node.role &&
          node.role.value === 'button' &&
          !String((node.name && node.name.value) || '').trim()
      ).length,
      headings: visible.filter((node) => node.role && node.role.value === 'heading').length,
    };
  } catch {
    // leave defaults so the check fails with detail
  }
  record(
    'Accessibility tree exposes main landmark, named editor and no unnamed buttons',
    axAudit.main && axAudit.editorNamed && axAudit.unnamedButtons === 0 && axAudit.headings > 0,
    JSON.stringify(axAudit)
  );

  // 4. Preferences dialog + tools buttons
  await evaluate(`(() => { window.openPreferencesDialog(); return true; })()`);
  let prefsOpen = false;
  try {
    prefsOpen = await waitFor(
      () =>
        evaluate(`(() => {
          const dialog = document.getElementById('preferences-dialog');
          if (!dialog || !dialog.classList.contains('open')) return false;
          const save = document.getElementById('pref-save');
          const shortcutsBtn = document.getElementById('pref-open-shortcuts');
          const aiBtn = document.getElementById('pref-open-ai');
          return Boolean(
            save && !save.disabled &&
            shortcutsBtn && !shortcutsBtn.classList.contains('hidden') &&
            aiBtn && !aiBtn.classList.contains('hidden')
          );
        })()`),
      { label: 'Preferences dialog open + loaded' }
    );
  } catch (error) {
    const debug = await evaluate(`(() => {
      const dialog = document.getElementById('preferences-dialog');
      const save = document.getElementById('pref-save');
      const shortcutsBtn = document.getElementById('pref-open-shortcuts');
      const aiBtn = document.getElementById('pref-open-ai');
      const status = document.getElementById('preferences-status');
      return {
        exists: Boolean(dialog),
        open: Boolean(dialog && dialog.classList.contains('open')),
        saveDisabled: save ? save.disabled : null,
        shortcutsExists: Boolean(shortcutsBtn),
        shortcutsHidden: shortcutsBtn ? shortcutsBtn.classList.contains('hidden') : null,
        aiExists: Boolean(aiBtn),
        aiHidden: aiBtn ? aiBtn.classList.contains('hidden') : null,
        status: status ? status.textContent : null,
      };
    })()`);
    console.log('[e2e] Preferences debug:', JSON.stringify(debug));
    throw error;
  }
  record('Preferences modal opens with loaded controls + tool buttons', prefsOpen === true);
  await waitFor(
    () =>
      evaluate(`(() => {
        const el = document.getElementById('preferences-dialog');
        return Boolean(el && el.classList.contains('open') && getComputedStyle(el).opacity === '1');
      })()`),
    { label: 'preferences transition', timeoutMs: 2500 }
  ).catch(() => {});
  await auditOpenDialog('Preferences');
  await evaluate(`(() => {
    const cancel = document.getElementById('pref-cancel');
    if (cancel) cancel.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`!document.getElementById('preferences-dialog').classList.contains('open')`),
    {
      label: 'Preferences dialog close',
    }
  );
  record('Preferences modal closes via Cancel', true);

  // 4b. Locale switch translates existing/open DOM and restores English.
  await evaluate(`(() => { window.openPreferencesDialog(); return true; })()`);
  await waitFor(
    () =>
      evaluate(`(() => {
        const d = document.getElementById('preferences-dialog');
        const label = d && d.querySelector('label[for="pref-locale"]');
        return Boolean(d && d.classList.contains('open') && label && label.textContent.trim() === 'Interface language');
      })()`),
    { label: 'preferences ready for locale check', timeoutMs: 6000 }
  ).catch(() => {});
  await evaluate(`window.electronAPI.invoke('preferences:update', { locale: 'hi' })`);
  await evaluate(`(() => { document.getElementById('pref-save').click(); return true; })()`);
  let localeHiOk = false;
  try {
    localeHiOk = await waitFor(
      () =>
        evaluate(`(() => {
          const label = document.querySelector('#preferences-dialog label[for="pref-locale"]');
          const status = document.getElementById('preferences-status');
          return document.documentElement.lang === 'hi' && Boolean(label) &&
            label.textContent.trim() === 'इंटरफ़ेस भाषा' &&
            Boolean(status) && status.textContent.trim() === 'सहेजने के लिए कोई बदलाव नहीं।';
        })()`),
      { label: 'Hindi DOM translation', timeoutMs: 5000 }
    );
  } catch {
    localeHiOk = false;
  }
  await evaluate(`window.electronAPI.invoke('preferences:update', { locale: 'en' })`);
  let localeEnOk = false;
  try {
    localeEnOk = await waitFor(
      () =>
        evaluate(`(() => {
          const label = document.querySelector('#preferences-dialog label[for="pref-locale"]');
          const status = document.getElementById('preferences-status');
          return document.documentElement.lang === 'en' && Boolean(label) &&
            label.textContent.trim() === 'Interface language' &&
            (!status || status.textContent.trim() === 'No changes to save.');
        })()`),
      { label: 'English DOM translation restore', timeoutMs: 5000 }
    );
  } catch {
    localeEnOk = false;
  }
  record('Locale switch translates DOM to Hindi and restores English', localeHiOk && localeEnOk);
  await evaluate(`(() => {
    const cancel = document.getElementById('pref-cancel');
    if (cancel) cancel.click();
    return true;
  })()`);
  await waitFor(
    () =>
      evaluate(`(() => {
        const el = document.getElementById('preferences-dialog');
        return !el || el.classList.contains('hidden') || getComputedStyle(el).visibility === 'hidden';
      })()`),
    { label: 'Preferences locale check close', timeoutMs: 4000 }
  ).catch(() => {});

  // 4c. Modal keyboard trap, Escape close, and focus restoration (Publish dialog).
  await evaluate(`(() => {
    const opener = document.getElementById('new-tab-btn') || document.querySelector('.tab');
    if (opener) opener.focus();
    return true;
  })()`);
  await evaluate(`(() => { window.openPublishDialog(); return true; })()`);
  const publishKeyboardReady = await waitFor(
    () =>
      evaluate(`(() => {
        const d = document.getElementById('publish-dialog');
        const title = d && d.querySelector('[data-role="title"]');
        return Boolean(
          d && d.classList.contains('open') && getComputedStyle(d).opacity === '1' &&
          title && title.value.length > 0
        );
      })()`),
    { label: 'publish dialog keyboard ready', timeoutMs: 6000 }
  ).catch(() => false);
  if (publishKeyboardReady) {
    const focusedFirst = await evaluate(`(() => {
      const d = document.getElementById('publish-dialog');
      if (!d) return false;
      const focusables = Array.from(
        d.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter((el) => el.offsetParent !== null && !el.classList.contains('modal-backdrop'));
      if (focusables.length === 0) return false;
      focusables[0].focus();
      return document.activeElement === focusables[0];
    })()`);
    await pressKey('Tab', 'Tab', 9, 8); // Shift+Tab from first focusable wraps to last
    const wrappedToLast = await evaluate(`(() => {
      const d = document.getElementById('publish-dialog');
      if (!d) return false;
      const focusables = Array.from(
        d.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter((el) => el.offsetParent !== null && !el.classList.contains('modal-backdrop'));
      return focusables.length > 0 && document.activeElement === focusables[focusables.length - 1];
    })()`);
    await pressKey('Escape', 'Escape', 27);
    const closedByEscape = await waitFor(
      () =>
        evaluate(`(() => {
          const el = document.getElementById('publish-dialog');
          return !el || el.classList.contains('hidden') || getComputedStyle(el).visibility === 'hidden';
        })()`),
      { label: 'publish dialog Escape close', timeoutMs: 4000 }
    ).catch(() => false);
    const focusRestored = await evaluate(
      `Boolean(document.activeElement && document.activeElement.id === 'new-tab-btn')`
    );
    const modalKeyboardOk = Boolean(
      focusedFirst && wrappedToLast && closedByEscape && focusRestored
    );
    record(
      'Modal focus trap, Escape close and focus restoration work',
      modalKeyboardOk,
      JSON.stringify({ focusedFirst, wrappedToLast, closedByEscape, focusRestored })
    );
  } else {
    record(
      'Modal focus trap, Escape close and focus restoration work',
      false,
      'Publish dialog not ready'
    );
  }

  // 5. Keyboard Shortcuts dialog
  await evaluate(`(() => { window.openShortcutsDialog(); return true; })()`);
  const shortcutsOpen = await waitFor(
    () =>
      evaluate(`(() => {
        const dialog = document.getElementById('shortcuts-dialog');
        if (!dialog || !dialog.classList.contains('open')) return false;
        return dialog.querySelectorAll('.shortcuts-row').length >= 10;
      })()`),
    { label: 'Shortcuts dialog open + rows' }
  );
  record('Keyboard Shortcuts modal opens and lists commands', shortcutsOpen === true);
  await waitFor(
    () =>
      evaluate(`(() => {
        const el = document.getElementById('shortcuts-dialog');
        return Boolean(el && el.classList.contains('open') && getComputedStyle(el).opacity === '1');
      })()`),
    { label: 'shortcuts transition', timeoutMs: 2500 }
  ).catch(() => {});
  await auditOpenDialog('Keyboard Shortcuts');
  await evaluate(`(() => {
    const close = document.querySelector('#shortcuts-dialog .modal-close');
    if (close) close.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`!document.getElementById('shortcuts-dialog').classList.contains('open')`),
    { label: 'Shortcuts dialog close' }
  );
  record('Keyboard Shortcuts modal closes', true);

  // 6. Tabs: create, pin, drag-reorder via the real DOM
  const beforeTabs = await evaluate(`document.querySelectorAll('.tab-bar .tab').length`);
  await evaluate(`document.getElementById('new-tab-btn').click()`);
  const afterCreate = await evaluate(`document.querySelectorAll('.tab-bar .tab').length`);
  await waitFor(
    () => evaluate(`document.querySelectorAll('.tab-bar .tab').length === ${beforeTabs + 1}`),
    { label: 'new tab created', timeoutMs: 4000 }
  );

  // Pin the first tab via its context menu.
  await evaluate(`(() => {
    const tab = document.querySelector('.tab-bar .tab');
    const rect = tab.getBoundingClientRect();
    tab.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + 10,
      clientY: rect.top + 10,
    }));
    return true;
  })()`);
  const pinnedViaMenu = await evaluate(`(() => {
    const item = Array.from(document.querySelectorAll('.tab-context-menu-item'))
      .find((el) => /Pin tab/i.test(el.textContent || ''));
    if (!item) return false;
    item.click();
    return true;
  })()`);
  await waitFor(() => evaluate(`document.querySelectorAll('.tab-bar .tab--pinned').length === 1`), {
    label: 'tab pinned',
    timeoutMs: 4000,
  });

  // Drag the last tab onto the left half of the first tab.
  const dragState = await evaluate(`(() => {
    const tabs = Array.from(document.querySelectorAll('.tab-bar .tab'));
    if (tabs.length < 2) return { ok: false };
    const first = tabs[0];
    const last = tabs[tabs.length - 1];
    const lastId = last.dataset.tabId;
    const firstId = first.dataset.tabId;
    const dt = new DataTransfer();
    const rect = first.getBoundingClientRect();
    last.dispatchEvent(new DragEvent('dragstart', {
      bubbles: true, cancelable: true, dataTransfer: dt, clientX: rect.right,
    }));
    first.dispatchEvent(new DragEvent('dragover', {
      bubbles: true, cancelable: true, dataTransfer: dt, clientX: rect.left + 2, clientY: rect.top + 5,
    }));
    first.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, dataTransfer: dt, clientX: rect.left + 2, clientY: rect.top + 5,
    }));
    const order = Array.from(document.querySelectorAll('.tab-bar .tab')).map((el) => el.dataset.tabId);
    const tabEls = Array.from(document.querySelectorAll('.tab-bar .tab'));
    const accents = tabEls.map((el) => getComputedStyle(el).getPropertyValue('--tab-accent').trim());
    const backgrounds = tabEls.map((el) => getComputedStyle(el).backgroundColor);
    return {
      ok: true,
      movedId: lastId,
      oldFirstId: firstId,
      order,
      distinctAccents: new Set(accents).size,
      distinctBackgrounds: new Set(backgrounds).size,
    };
  })()`);
  const tabsOk =
    afterCreate === beforeTabs + 1 &&
    pinnedViaMenu === true &&
    dragState &&
    dragState.ok === true &&
    dragState.order.length === beforeTabs + 1 &&
    dragState.order[0] === dragState.movedId &&
    dragState.order.includes(dragState.oldFirstId) &&
    dragState.distinctAccents >= 2 &&
    dragState.distinctBackgrounds >= 2;
  record(
    'tabs create/pin/drag-reorder and faint per-tab accents update state and DOM',
    tabsOk === true,
    JSON.stringify({
      distinctAccents: dragState.distinctAccents,
      distinctBackgrounds: dragState.distinctBackgrounds,
    })
  );

  // Unpin the pinned tab so the DOM is tidy for later dialog checks.
  await evaluate(`(() => {
    const pinned = document.querySelector('.tab-bar .tab--pinned');
    if (!pinned) return true;
    const rect = pinned.getBoundingClientRect();
    pinned.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: rect.left + 10, clientY: rect.top + 10,
    }));
    const item = Array.from(document.querySelectorAll('.tab-context-menu-item'))
      .find((el) => /Unpin tab/i.test(el.textContent || ''));
    if (item) item.click();
    return true;
  })()`);

  // 6b. PDF viewer: open by path through validated bridge, render with worker,
  // extract selectable text and search.
  await evaluate(
    `(() => { window.electronAPI.send('open-file-path', ${JSON.stringify(pdfPath)}); return true; })()`
  );
  let pdfOk = false;
  try {
    pdfOk = await waitFor(
      () =>
        evaluate(`(() => {
          const active = document.querySelector('.tab-content.active');
          if (!active || !active.querySelector('.pdf-tab-container')) return false;
          const canvas = active.querySelector('.pdf-canvas-container canvas');
          const textSpans = active.querySelectorAll('.pdf-text-layer span');
          const text = Array.from(textSpans).map((s) => s.textContent).join(' ');
          return Boolean(
            canvas && canvas.width > 0 &&
            textSpans.length > 0 &&
            /Hello PDF Viewer/.test(text) &&
            active.querySelector('.pdf-annotate-btn') &&
            active.querySelector('.pdf-tools-select')
          );
        })()`),
      { label: 'PDF viewer render + text layer', timeoutMs: 20000 }
    );
  } catch {
    pdfOk = false;
  }
  record('PDF viewer renders, extracts text layer and exposes tools', pdfOk === true);

  let pdfFindOk = false;
  try {
    pdfFindOk = await evaluate(`(async () => {
      const active = document.querySelector('.tab-content.active');
      const input = active && active.querySelector('.pdf-find-input');
      const button = active && active.querySelector('[data-action="find"]');
      if (!input || !button) return false;
      input.value = 'Hello';
      button.click();
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const status = document.getElementById('status-text');
        if (status && /Found "Hello" on page 1/.test(status.textContent)) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return false;
    })()`);
  } catch {
    pdfFindOk = false;
  }
  record('PDF in-document search finds page and highlights', pdfFindOk === true);

  // Return to the first markdown tab for the remaining dialog checks.
  await evaluate(`(() => {
    const first = document.querySelector('.tab-bar .tab');
    if (first) first.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`Boolean(document.querySelector('.tab-content.active .cm-editor'))`),
    {
      label: 'markdown tab active',
      timeoutMs: 4000,
    }
  ).catch(() => {});

  // 7. New v5 dialogs open and close cleanly against the real IPC bridge.
  async function checkDialog({
    name,
    openExpr,
    id,
    readyExpr = `document.getElementById('${id}').classList.contains('open')`,
    closeRole = 'close',
  }) {
    const openResult = await evaluate(`(() => {
      try {
        ${openExpr};
        const dialog = document.getElementById('${id}');
        return { ok: true, exists: Boolean(dialog) };
      } catch (error) {
        return { ok: false, error: error && error.message ? error.message : String(error) };
      }
    })()`);
    let ok = false;
    let detail = '';
    if (!openResult || openResult.ok !== true) {
      detail = (openResult && openResult.error) || 'open threw';
    } else {
      try {
        ok = await waitFor(() => evaluate(`Boolean(${readyExpr})`), {
          label: `${name} dialog`,
          timeoutMs: 6000,
        });
      } catch {
        ok = false;
      }
      if (!ok) {
        try {
          const dbg = await evaluate(`(() => {
            const d = document.getElementById('${id}');
            return {
              exists: Boolean(d),
              className: d ? d.className : null,
              hidden: d ? d.classList.contains('hidden') : null,
              open: d ? d.classList.contains('open') : null,
              text: d ? (d.textContent || '').slice(0, 200) : null,
            };
          })()`);
          detail = `dialog did not reach ready state: ${JSON.stringify(dbg)}`;
        } catch {
          detail = 'dialog did not reach ready state';
        }
      }
    }
    record(`${name} dialog opens`, ok === true, detail);
    if (ok) {
      // Let the modal's 200ms open transition finish before auditing contrast.
      await waitFor(
        () =>
          evaluate(`(() => {
            const el = document.getElementById('${id}');
            return Boolean(el && el.classList.contains('open') && getComputedStyle(el).opacity === '1');
          })()`),
        { label: `${name} dialog transition`, timeoutMs: 2500 }
      ).catch(() => {});
      try {
        const dialogViolations = await evaluate(`(async () => {
          if (!window.axe) return [];
          const results = await window.axe.run(document, { resultTypes: ['violations'] });
          return results.violations.map((v) => ({
            id: v.id,
            impact: v.impact,
            nodes: v.nodes.length,
            targets: v.nodes.slice(0, 2).map((n) => n.target && n.target.join(' ')),
          }));
        })()`);
        dialogAxeResults.push({ dialog: name, violations: dialogViolations || [] });
      } catch (error) {
        dialogAxeResults.push({
          dialog: name,
          violations: [{ id: 'axe-error', impact: 'error', nodes: 1, targets: [error.message] }],
        });
      }
    }
    await evaluate(`(() => {
      const modal = document.getElementById('${id}');
      if (!modal) return true;
      const btn = modal.querySelector('[data-role="${closeRole}"]') ||
        modal.querySelector('.modal-close');
      if (btn) btn.click();
      return true;
    })()`);
    const closed = await waitFor(
      () =>
        evaluate(`(() => {
          const el = document.getElementById('${id}');
          return !el || el.classList.contains('hidden') || getComputedStyle(el).visibility === 'hidden';
        })()`),
      { label: `${name} dialog close`, timeoutMs: 5000 }
    ).catch(() => false);
    if (!closed) {
      record(`${name} dialog close`, false, 'modal did not finish closing/hide');
    }
  }

  await checkDialog({
    name: 'Publish',
    openExpr: 'window.openPublishDialog()',
    id: 'publish-dialog',
    readyExpr: `(() => {
      const d = document.getElementById('publish-dialog');
      return d && d.classList.contains('open') &&
        d.querySelector('[data-role="title"]') &&
        d.querySelector('[data-role="title"]').value.length > 0;
    })()`,
  });

  await checkDialog({
    name: 'PDF annotations',
    openExpr: 'window.openPdfAnnotationsDialog()',
    id: 'pdf-annotations-dialog',
    readyExpr: `(() => {
      const d = document.getElementById('pdf-annotations-dialog');
      return d && d.classList.contains('open') &&
        d.querySelectorAll('[data-role="action"] option').length >= 7;
    })()`,
    closeRole: 'close',
  });

  await checkDialog({
    name: 'Office preview',
    openExpr: 'window.openOfficePreviewDialog()',
    id: 'office-preview-dialog',
    readyExpr: `(() => {
      const d = document.getElementById('office-preview-dialog');
      return d && d.classList.contains('open') &&
        Boolean(d.querySelector('[data-role="file-path"]'));
    })()`,
  });

  await checkDialog({
    name: 'Local models',
    openExpr: 'window.openLocalModelsDialogStandalone()',
    id: 'local-models-dialog',
    readyExpr: `(() => {
      const d = document.getElementById('local-models-dialog');
      if (!d || !d.classList.contains('open')) return false;
      const availability = d.querySelector('[data-role="availability"]');
      return Boolean(availability) &&
        !/Checking/i.test(availability.textContent) &&
        availability.textContent.length > 0;
    })()`,
  });

  await checkDialog({
    name: 'Diagnostics',
    openExpr: 'window.openDiagnosticsDialog()',
    id: 'diagnostics-dialog',
    readyExpr: `(() => {
      const d = document.getElementById('diagnostics-dialog');
      if (!d || !d.classList.contains('open')) return false;
      const summary = d.querySelector('[data-role="summary"]');
      return Boolean(summary) && summary.textContent.trim().length > 0;
    })()`,
  });

  await checkDialog({
    name: 'Template Manager',
    openExpr: 'window.openTemplateManagerDialog()',
    id: 'template-manager-dialog',
    readyExpr: `(() => {
      const d = document.getElementById('template-manager-dialog');
      return Boolean(d) && d.classList.contains('open') &&
        d.querySelectorAll('.template-manager-card').length >= 10;
    })()`,
  });

  // 7b. Template Manager Snippets tab is reachable and renders the manager.
  await evaluate(`(() => { window.openTemplateManagerDialog(); return true; })()`);
  let snippetsTabOk = false;
  try {
    await waitFor(
      () =>
        evaluate(`(() => {
          const d = document.getElementById('template-manager-dialog');
          return Boolean(d) && d.classList.contains('open') &&
            d.querySelectorAll('.template-manager-card').length >= 10;
        })()`),
      { label: 'template manager ready for snippets tab', timeoutMs: 6000 }
    );
    snippetsTabOk = await evaluate(`(() => {
      const d = document.getElementById('template-manager-dialog');
      const tab = d && d.querySelector('[data-role="tab-snippets"]');
      if (!tab) return false;
      tab.click();
      const panel = d.querySelector('[data-role="panel-snippets"]');
      return Boolean(
        panel && !panel.classList.contains('hidden') &&
        d.querySelector('[data-role="snippet-list"]') &&
        d.querySelector('[data-role="snippet-new"]') &&
        d.querySelector('[data-role="snippet-import"]') &&
        d.querySelector('[data-role="snippet-export"]')
      );
    })()`);
  } catch {
    snippetsTabOk = false;
  }
  record('Template Manager opens Snippets tab with CRUD controls', snippetsTabOk === true);
  if (snippetsTabOk) {
    await waitFor(
      () =>
        evaluate(`(() => {
          const el = document.getElementById('template-manager-dialog');
          return Boolean(el && el.classList.contains('open') && getComputedStyle(el).opacity === '1');
        })()`),
      { label: 'template manager snippets transition', timeoutMs: 2500 }
    ).catch(() => {});
    try {
      const snippetViolations = await evaluate(`(async () => {
        if (!window.axe) return [];
        const results = await window.axe.run(document, { resultTypes: ['violations'] });
        return results.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          nodes: v.nodes.length,
          targets: v.nodes.slice(0, 2).map((n) => n.target && n.target.join(' ')),
        }));
      })()`);
      dialogAxeResults.push({
        dialog: 'Template Manager (Snippets)',
        violations: snippetViolations || [],
      });
    } catch (error) {
      dialogAxeResults.push({
        dialog: 'Template Manager (Snippets)',
        violations: [{ id: 'axe-error', impact: 'serious', nodes: 1, targets: [error.message] }],
      });
    }
  }
  await evaluate(`(() => {
    const d = document.getElementById('template-manager-dialog');
    const close = d && (d.querySelector('[data-role="close"]') || d.querySelector('.modal-close'));
    if (close) close.click();
    return true;
  })()`);
  await waitFor(
    () =>
      evaluate(`(() => {
        const el = document.getElementById('template-manager-dialog');
        return !el || el.classList.contains('hidden') || getComputedStyle(el).visibility === 'hidden';
      })()`),
    { label: 'template manager close', timeoutMs: 4000 }
  ).catch(() => {});

  await checkDialog({
    name: 'Batch Jobs',
    openExpr: 'window.openBatchJobsDialog()',
    id: 'batch-jobs-dialog',
    readyExpr: `(() => {
      const d = document.getElementById('batch-jobs-dialog');
      if (!d || !d.classList.contains('open')) return false;
      return Boolean(d.querySelector('[data-role="recipe"]') && d.querySelector('[data-role="jobs"]'));
    })()`,
  });

  // 7b-2. Real batch job create/start through the persistent manager + Pandoc runner.
  let batchJobOk = false;
  let batchJobDetail = '';
  try {
    const jobState = await evaluate(`(async () => {
      const created = await window.electronAPI.invoke('batch-jobs:create', {
        recipeId: 'e2e-batch',
        recipeName: 'E2E Batch',
        format: 'html',
        inputFolder: ${JSON.stringify(batchFixture.inputDir)},
        outputFolder: ${JSON.stringify(batchFixture.outputDir)},
        includeSubfolders: true,
        concurrency: 2,
      });
      if (!created || created.success !== true || !created.job) {
        return { ok: false, stage: 'create', detail: created };
      }
      const started = await window.electronAPI.invoke('batch-jobs:start', { id: created.job.id });
      if (!started || started.success !== true) {
        return { ok: false, stage: 'start', detail: started };
      }
      const deadline = Date.now() + 25000;
      let job = created.job;
      while (Date.now() < deadline) {
        const jobs = await window.electronAPI.invoke('batch-jobs:list');
        job = Array.isArray(jobs) ? jobs.find((entry) => entry.id === created.job.id) : null;
        if (job && ['completed', 'failed', 'partial', 'cancelled'].includes(job.status)) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return { ok: true, job };
    })()`);
    batchJobDetail = JSON.stringify(
      jobState && jobState.job
        ? {
            status: jobState.job.status,
            totalFiles: jobState.job.totalFiles,
            completedFiles: jobState.job.completedFiles,
            failedFiles: jobState.job.failedFiles,
          }
        : jobState && jobState.detail
    );
    const outOne = path.join(batchFixture.outputDir, 'one.html');
    const outTwo = path.join(batchFixture.outputDir, 'nested', 'two.html');
    batchJobOk =
      Boolean(jobState && jobState.ok && jobState.job && jobState.job.status === 'completed') &&
      fs.existsSync(outOne) &&
      fs.existsSync(outTwo);
  } catch (error) {
    batchJobDetail = error.message;
    batchJobOk = false;
  }
  record(
    'persistent batch job runs real conversions and writes outputs',
    batchJobOk === true,
    batchJobDetail
  );

  // 7b. v5 persistent hybrid RAG IPC: index a temp folder and retrieve passages.
  let ragE2eOk = false;
  let ragE2eDetail = '';
  try {
    const ragDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-e2e-rag-'));
    fs.writeFileSync(
      path.join(ragDir, 'guide.md'),
      [
        '---',
        'tags: [e2e]',
        '---',
        '',
        '# Curing',
        '',
        'Concrete curing needs moisture and time.',
      ].join('\n')
    );
    const ragReport = await evaluate(`(async () => {
      const dir = ${JSON.stringify(ragDir)};
      try {
        const queryResult = await window.electronAPI.invoke('rag:query', {
          query: 'concrete curing moisture',
          dir,
          topK: 3,
        });
        const askResult = await window.electronAPI.invoke('doc-qa:ask', {
          question: 'what does concrete curing need?',
          dir,
          topK: 3,
        });
        const top = queryResult && Array.isArray(queryResult.chunks) ? queryResult.chunks[0] : null;
        const asked = askResult && Array.isArray(askResult.chunks) ? askResult.chunks[0] : null;
        await window.electronAPI.invoke('rag:clear', { dir });
        return {
          ok: Boolean(
            top &&
              top.heading === 'Curing' &&
              /moisture/.test(top.text || '') &&
              queryResult.stats &&
              queryResult.stats.engine === 'hybrid' &&
              asked &&
              /moisture/.test(asked.text || '')
          ),
          engine: queryResult && queryResult.stats ? queryResult.stats.engine : null,
          files: queryResult && queryResult.stats ? queryResult.stats.files : null,
          chunks: queryResult && queryResult.chunks ? queryResult.chunks.length : 0,
        };
      } catch (error) {
        return { ok: false, error: error && error.message ? error.message : String(error) };
      }
    })()`);
    ragE2eOk = Boolean(ragReport && ragReport.ok);
    ragE2eDetail = ragReport ? JSON.stringify(ragReport) : '';
    fs.rmSync(ragDir, { recursive: true, force: true });
  } catch (error) {
    ragE2eOk = false;
    ragE2eDetail = error.message;
  }
  record('v5 persistent hybrid RAG IPC returns cited passages', ragE2eOk, ragE2eDetail);

  // 7b-2. Credential storage status + local-only remote-provider guard.
  const securityReport = await evaluate(`(async () => {
    try {
      const status = await window.electronAPI.invoke('security:storage-status');
      const before = await window.electronAPI.invoke('preferences:get');
      await window.electronAPI.invoke('preferences:update', { localOnlyMode: true });
      const blocked = await window.electronAPI.invoke('ai-assistant:list-models', {
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'e2e-placeholder',
        model: 'gpt-4o-mini',
      });
      await window.electronAPI.invoke('preferences:update', {
        localOnlyMode: Boolean(before && before.localOnlyMode),
      });
      return Boolean(
        status &&
          typeof status.available === 'boolean' &&
          typeof status.note === 'string' &&
          blocked &&
          blocked.ok === false &&
          blocked.code === 'local_only'
      );
    } catch {
      return false;
    }
  })()`);
  record(
    'security IPC reports key storage status and local-only mode blocks remote providers',
    securityReport === true
  );

  // 7b-3. v5 structured document review IPC (paragraph + table cell diff + report).
  let compareE2eOk = false;
  let compareE2eDetail = '';
  try {
    const cmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-e2e-compare-'));
    const oldPath = path.join(cmpDir, 'old.md');
    const newPath = path.join(cmpDir, 'new.md');
    fs.writeFileSync(
      oldPath,
      '# Report\n\nOld paragraph text.\n\n| Item | Qty |\n| --- | --- |\n| Cement | 10 |\n'
    );
    fs.writeFileSync(
      newPath,
      '# Report\n\nNew paragraph text.\n\n| Item | Qty |\n| --- | --- |\n| Cement | 12 |\n'
    );
    const report = await evaluate(`(async () => {
      try {
        const r = await window.electronAPI.invoke('compare-documents', {
          pathA: ${JSON.stringify(oldPath)},
          pathB: ${JSON.stringify(newPath)},
          includeReport: true,
        });
        return {
          ok: Boolean(
            r &&
              r.success === true &&
              r.summary &&
              r.summary.tables &&
              r.summary.tables.cellsChanged === 1 &&
              Array.isArray(r.paragraphs) &&
              r.paragraphs.some((entry) => entry.type === 'changed') &&
              typeof r.reportMarkdown === 'string' &&
              r.reportMarkdown.includes('# Document Review Report') &&
              r.reportMarkdown.includes('Table changes')
          ),
          error: r && r.error ? r.error : null,
        };
      } catch (error) {
        return { ok: false, error: error && error.message ? error.message : String(error) };
      }
    })()`);
    compareE2eOk = Boolean(report && report.ok);
    compareE2eDetail = report ? JSON.stringify(report) : '';
    fs.rmSync(cmpDir, { recursive: true, force: true });
  } catch (error) {
    compareE2eOk = false;
    compareE2eDetail = error.message;
  }
  record(
    'v5 structured document review IPC returns paragraph, table and report',
    compareE2eOk,
    compareE2eDetail
  );

  // 7b-4. v5 backup status + web capture guard IPC.
  const backupCaptureReport = await evaluate(`(async () => {
    try {
      const status = await window.electronAPI.invoke('backup:status');
      const rejectedCapture = await window.electronAPI.invoke('web-capture:url', {
        url: 'file:///etc/passwd',
      });
      return {
        ok: Boolean(
          status &&
            status.success === true &&
            typeof status.dataDir === 'string' &&
            status.counts &&
            typeof status.counts.settings === 'number' &&
            typeof status.portable === 'boolean' &&
            rejectedCapture &&
            rejectedCapture.success === false
        ),
        error: status && status.error ? status.error : null,
      };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : String(error) };
    }
  })()`);
  record(
    'v5 backup status IPC reports data directory and web capture rejects non-http URLs',
    Boolean(backupCaptureReport && backupCaptureReport.ok),
    backupCaptureReport ? JSON.stringify(backupCaptureReport) : ''
  );

  // 7b-5. v5 redaction verification IPC reports a visual cover as not verified.
  let verifyE2eOk = false;
  let verifyE2eDetail = '';
  try {
    const verifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-e2e-verify-'));
    const inputPath = path.join(verifyDir, 'secret.pdf');
    const outputPath = path.join(verifyDir, 'covered.pdf');
    const { PDFDocument, StandardFonts, rgb } = require('@cantoo/pdf-lib');
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const pdfPage = pdfDoc.addPage([600, 800]);
    pdfPage.drawText('SECRET ALPHA CODE', { x: 40, y: 680, size: 18, font, color: rgb(0, 0, 0) });
    pdfPage.drawText('Visible footer text', { x: 40, y: 60, size: 12, font, color: rgb(0, 0, 0) });
    fs.writeFileSync(inputPath, await pdfDoc.save());
    const verificationReport = await evaluate(`(async () => {
      try {
        const r = await window.electronAPI.invoke('pdf:annotations', {
          action: 'redact',
          inputPath: ${JSON.stringify(inputPath)},
          outputPath: ${JSON.stringify(outputPath)},
          page: 1,
          x: 30,
          y: 670,
          width: 200,
          height: 40,
          trueRemoval: false,
        });
        return {
          ok: Boolean(
            r &&
              r.success === true &&
              r.verified === false &&
              r.verification &&
              r.verification.verified === false &&
              r.verification.method === 'cover-only' &&
              Array.isArray(r.verification.checks) &&
              r.verification.checks.some(
                (check) => check.id === 'page-rasterized' && check.status === 'fail'
              )
          ),
          error: r && r.error ? r.error : null,
          method: r && r.verification ? r.verification.method : null,
        };
      } catch (error) {
        return { ok: false, error: error && error.message ? error.message : String(error) };
      }
    })()`);
    verifyE2eOk = Boolean(verificationReport && verificationReport.ok);
    verifyE2eDetail = verificationReport ? JSON.stringify(verificationReport) : '';
    fs.rmSync(verifyDir, { recursive: true, force: true });
  } catch (error) {
    verifyE2eOk = false;
    verifyE2eDetail = error.message;
  }
  record(
    'v5 redaction verification IPC reports cover-only as not verified',
    verifyE2eOk,
    verifyE2eDetail
  );

  // 7b-6. AI provider settings and Local GGUF model path stay in sync.
  const syncReport = await evaluate(`(async () => {
    try {
      const invoke = (channel, payload) => window.electronAPI.invoke(channel, payload);
      const beforeProvider = await invoke('plugin-settings:get', 'plugins.ai-assistant.provider');
      const beforeModel = await invoke('plugin-settings:get', 'plugins.ai-assistant.model');
      const beforeStatus = await invoke('local-llama:status');
      const beforeConfigModel = beforeStatus && beforeStatus.config ? beforeStatus.config.modelPath : '';
      await invoke('plugin-settings:set', { key: 'plugins.ai-assistant.provider', value: 'local-gguf' });
      await invoke('plugin-settings:set', { key: 'plugins.ai-assistant.model', value: 'C:\\e2e-sync-model.gguf' });
      const afterSetting = await invoke('local-llama:status');
      const settingToConfig =
        afterSetting && afterSetting.config && afterSetting.config.modelPath === 'C:\\e2e-sync-model.gguf';
      await invoke('local-llama:save-config', { modelPath: 'C:\\e2e-sync-model-2.gguf' });
      const syncedModel = await invoke('plugin-settings:get', 'plugins.ai-assistant.model');
      const configToSetting = syncedModel === 'C:\\e2e-sync-model-2.gguf';
      await invoke('local-llama:save-config', { modelPath: beforeConfigModel || '' });
      await invoke('plugin-settings:set', { key: 'plugins.ai-assistant.provider', value: beforeProvider ?? '' });
      await invoke('plugin-settings:set', { key: 'plugins.ai-assistant.model', value: beforeModel ?? '' });
      return Boolean(settingToConfig && configToSetting);
    } catch {
      return false;
    }
  })()`);
  record(
    'AI provider settings and Local GGUF model path stay in sync over IPC',
    syncReport === true
  );

  // 7c. AI streaming IPC validates requests through the bridge.
  const streamValidation = await evaluate(`(async () => {
    try {
      const empty = await window.electronAPI.invoke('ai-assistant:stream-start', {
        requestId: 'e2e-bad-request',
        request: { messages: [] },
      });
      const badAttachment = await window.electronAPI.invoke('ai-assistant:stream-start', {
        requestId: 'e2e-bad-attachment',
        request: {
          messages: [
            {
              role: 'user',
              content: 'describe',
              attachments: [
                { name: 'bad.svg', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
              ],
            },
          ],
        },
      });
      return Boolean(
        empty &&
          empty.ok === false &&
          empty.code === 'no_messages' &&
          badAttachment &&
          badAttachment.ok === false &&
          badAttachment.code === 'invalid_attachment'
      );
    } catch {
      return false;
    }
  })()`);
  record(
    'AI chat streaming IPC rejects empty requests and invalid attachments',
    streamValidation === true
  );

  // 8. AI Assistant settings modal exposes the built-in local GGUF provider.
  await evaluate(`(() => { window.openAISettingsModal(); return true; })()`);
  let aiSettingsOk = false;
  try {
    aiSettingsOk = await waitFor(
      () =>
        evaluate(`(() => {
          const overlay = document.querySelector('.ai-settings-overlay');
          if (!overlay) return false;
          const select = overlay.querySelector('[data-role="provider"]');
          const localButton = overlay.querySelector('[data-role="local-models"]');
          const budgetInput = overlay.querySelector('[data-role="context-budget"]');
          const usageLine = overlay.querySelector('[data-role="usage-summary"]');
          if (!select || !localButton || !budgetInput || !usageLine) return false;
          const values = Array.from(select.options).map((option) => option.value);
          return values.includes('local-gguf') && !select.disabled && budgetInput.value !== '';
        })()`),
      { label: 'AI settings modal', timeoutMs: 8000 }
    );
  } catch {
    aiSettingsOk = false;
  }
  record('AI settings modal offers built-in Local GGUF provider', aiSettingsOk === true);
  await new Promise((resolve) => setTimeout(resolve, 320));
  await auditOpenDialog('AI settings');
  await evaluate(`(() => {
    const overlay = document.querySelector('.ai-settings-overlay');
    const cancel = overlay && overlay.querySelector('[data-role="cancel"]');
    if (cancel) cancel.click();
    return true;
  })()`);
  await waitFor(() => evaluate(`!document.querySelector('.ai-settings-overlay')`), {
    label: 'AI settings modal close',
    timeoutMs: 5000,
  }).catch(() => {});

  // 8b. AI chat panel: colourful UI, Lucide icons and scoped axe audit.
  let chatPanelReport = null;
  try {
    chatPanelReport = await evaluate(`(async () => {
      const btn = document.querySelector('.sidebar-icon[data-panel="ai-assistant:chat"]');
      if (!btn) return { error: 'missing AI chat rail button' };
      btn.click();
      const raf = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await raf();
      await raf();
      const panel = document.querySelector('.ai-chat-panel');
      if (!panel) return { error: 'chat panel did not render' };
      const result = {
        hasHero: Boolean(panel.querySelector('.ai-chat-hero')),
        hasComposer: Boolean(panel.querySelector('.ai-chat-composer')),
        hasWelcome: Boolean(panel.querySelector('[data-role="welcome"]')),
        hasAttachImage: Boolean(panel.querySelector('[data-role="attach-image"]')),
        hasFolderPicker: Boolean(
          panel.querySelector('[data-role="attach-folder"]') &&
            !panel.querySelector('[data-role="attach-folder"]').hidden
        ),
        icons: panel.querySelectorAll('svg.lucide').length,
        critical: 0,
        serious: 0,
      };
      if (window.axe) {
        const audit = await window.axe.run(panel, { resultTypes: ['violations'] });
        result.critical = audit.violations.filter((v) => v.impact === 'critical').length;
        result.serious = audit.violations.filter((v) => v.impact === 'serious').length;
        result.violations = audit.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          nodes: v.nodes.length,
        }));
      }
      btn.click();
      await raf();
      return result;
    })()`);
  } catch (error) {
    chatPanelReport = { error: error.message };
  }
  record(
    'AI chat panel renders Lucide UI with no critical/serious axe violations',
    Boolean(
      chatPanelReport &&
      !chatPanelReport.error &&
      chatPanelReport.hasHero &&
      chatPanelReport.hasComposer &&
      chatPanelReport.hasAttachImage &&
      chatPanelReport.hasFolderPicker &&
      chatPanelReport.icons >= 8 &&
      chatPanelReport.critical === 0 &&
      chatPanelReport.serious === 0
    ),
    JSON.stringify(chatPanelReport)
  );

  const dialogAxeViolations = dialogAxeResults.flatMap((entry) =>
    (entry.violations || []).map((violation) => ({ dialog: entry.dialog, ...violation }))
  );
  record(
    'open dialogs have no critical/serious axe violations',
    dialogAxeViolations.filter((v) => v.impact === 'critical' || v.impact === 'serious').length ===
      0,
    dialogAxeViolations.length ? JSON.stringify(dialogAxeViolations) : '0 violations across dialogs'
  );
}

async function cleanup() {
  try {
    if (ws && ws.readyState === 1) {
      ws.close();
    }
  } catch {
    // ignore
  }
  if (child) {
    const pid = child.pid;
    const killGroup = (signal) => {
      try {
        process.kill(-pid, signal);
      } catch {
        try {
          child.kill(signal);
        } catch {
          // already gone
        }
      }
    };
    killGroup('SIGTERM');
    await sleep(700);
    killGroup('SIGKILL');
    child = null;
    await sleep(200);
  }
}

let launchRef = null;

async function main() {
  const timeout = setTimeout(() => {
    console.error('[e2e] Global timeout reached');
    cleanup().finally(() => process.exit(2));
  }, TIMEOUT_MS);
  try {
    const pdfPath = await createTestPdf();
    const batchFixture = createBatchFixture();
    const launch = await launchElectron();
    launchRef = launch;
    const target = await findPageTarget();
    ws = await connectCdp(target.webSocketDebuggerUrl);
    await runChecks(pdfPath, batchFixture);
    clearTimeout(timeout);
    const failed = results.filter((entry) => !entry.ok);
    console.log(`\n[e2e] ${results.length - failed.length}/${results.length} checks passed`);
    await cleanup();
    if (launch.getStderr() && failed.length > 0) {
      console.error('[e2e] Electron stderr tail:\n', launch.getStderr().slice(-2000));
    }
    process.exit(failed.length ? 1 : 0);
  } catch (error) {
    clearTimeout(timeout);
    console.error(`[e2e] Fatal: ${error.message}`);
    if (process.env.MC_E2E_VERBOSE && launchRef) {
      console.error('[e2e] Electron stderr tail:\n', launchRef.getStderr().slice(-3000));
    }
    await cleanup();
    process.exit(1);
  }
}

main();

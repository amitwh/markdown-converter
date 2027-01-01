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
const TIMEOUT_MS = Number(process.env.MC_E2E_TIMEOUT || 45000);

const results = [];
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

async function runChecks() {
  await cdpSend('Runtime.enable');

  // 1. Boot + editor mount (wait for async DOMContentLoaded setup)
  let booted = false;
  try {
    booted = await waitFor(
      () =>
        evaluate(`(() => {
          return Boolean(
            document.readyState === 'complete' &&
            typeof tabManager !== 'undefined' &&
            tabManager &&
            typeof marked !== 'undefined' &&
            typeof DOMPurify !== 'undefined' &&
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

  // 2. Content -> live preview
  await evaluate(`(() => {
    const tab = tabManager.tabs.get(tabManager.activeTabId);
    tabManager.setEditorContent(tab.id, '# Smoke Test\\n\\nHello **world** and [link](https://example.com).');
    tabManager.updatePreview(tab.id, true);
    return true;
  })()`);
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
  await evaluate(`(() => {
    window.__e2eXss = undefined;
    const tab = tabManager.tabs.get(tabManager.activeTabId);
    tabManager.setEditorContent(
      tab.id,
      '# XSS\\n\\n<script>window.__e2eXss = "script"<\\/script>\\n\\n<img src="x" onerror="window.__e2eXss = 1">'
    );
    tabManager.updatePreview(tab.id, true);
    return true;
  })()`);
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
  await evaluate(`(() => {
    const tab = tabManager.tabs.get(tabManager.activeTabId);
    tabManager.setEditorContent(
      tab.id,
      '# Diagram\\n\\n~~~mermaid\\ngraph TD\\n  A[Start] --> B[Finish]\\n~~~'
    );
    tabManager.updatePreview(tab.id, true);
    return true;
  })()`);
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
  await evaluate(`(() => {
    const cancel = document.getElementById('pref-cancel');
    if (cancel) cancel.click();
    return true;
  })()`);
  await waitFor(() => evaluate(`!document.getElementById('preferences-dialog').classList.contains('open')`), {
    label: 'Preferences dialog close',
  });
  record('Preferences modal closes via Cancel', true);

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

  // 6. Tabs: create, pin, reorder
  const tabState = await evaluate(`(() => {
    const beforeSize = tabManager.tabs.size;
    tabManager.createNewTab();
    const ids = Array.from(tabManager.tabs.keys());
    const first = ids[0];
    const last = ids[ids.length - 1];
    tabManager.togglePinTab(first);
    tabManager.reorderTab(last, first, false);
    const after = Array.from(tabManager.tabs.keys());
    const pinnedTab = tabManager.tabs.get(first);
    const order = document.querySelectorAll('.tab-bar .tab');
    return {
      beforeSize,
      afterSize: after.length,
      expectedFirst: String(last),
      actualFirst: String(after[0]),
      pinned: Boolean(pinnedTab && pinnedTab.pinned),
      pinnedDomCount: document.querySelectorAll('.tab--pinned').length,
      domFirst: order.length ? order[0].dataset.tabId : null,
    };
  })()`);
  const tabsOk =
    tabState.afterSize === tabState.beforeSize + 1 &&
    tabState.pinned === true &&
    tabState.pinnedDomCount === 1 &&
    tabState.actualFirst === tabState.expectedFirst &&
    tabState.domFirst === tabState.expectedFirst;
  record('tabs create/pin/reorder update state and DOM', tabsOk === true);

  // Clean up the pinned test tab so the session is left tidy.
  await evaluate(`(() => {
    const ids = Array.from(tabManager.tabs.keys());
    const first = tabManager.tabs.get(ids[0]);
    if (first && first.pinned) tabManager.togglePinTab(ids[0]);
    return true;
  })()`);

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
    await evaluate(`(() => {
      const modal = document.getElementById('${id}');
      if (!modal) return true;
      const btn = modal.querySelector('[data-role="${closeRole}"]') ||
        modal.querySelector('.modal-close');
      if (btn) btn.click();
      return true;
    })()`);
    await waitFor(
      () => evaluate(`!document.getElementById('${id}') || !document.getElementById('${id}').classList.contains('open')`),
      { label: `${name} dialog close`, timeoutMs: 5000 }
    ).catch(() => {});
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
          if (!select || !localButton) return false;
          const values = Array.from(select.options).map((option) => option.value);
          return values.includes('local-gguf') && !select.disabled;
        })()`),
      { label: 'AI settings modal', timeoutMs: 8000 }
    );
  } catch {
    aiSettingsOk = false;
  }
  record('AI settings modal offers built-in Local GGUF provider', aiSettingsOk === true);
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
    const launch = await launchElectron();
    launchRef = launch;
    const target = await findPageTarget();
    ws = await connectCdp(target.webSocketDebuggerUrl);
    await runChecks();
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

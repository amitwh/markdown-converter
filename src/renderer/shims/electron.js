/**
 * Browser-side `electron` shim for the bundled, sandboxed main-window renderer.
 *
 * The source modules still `require('electron')` for familiarity and Jest
 * compatibility, but the bundled renderer runs with `contextIsolation: true`,
 * `nodeIntegration: false` and `sandbox: true`. Everything is routed through
 * the channel-whitelisted `window.electronAPI` bridge exposed by preload.js —
 * no raw ipcRenderer, Node fs, or clipboard module reaches the renderer.
 */

function getApi() {
  return typeof window !== 'undefined' && window.electronAPI ? window.electronAPI : null;
}

const listeners = new Map(); // channel -> [{ original, off }]

function addListener(channel, listener, once) {
  if (typeof listener !== 'function') return;
  const api = getApi();
  if (!api || typeof api.on !== 'function') return;
  let off = null;
  const wrapped = (...args) => {
    if (once) removeListener(channel, listener);
    listener({}, ...args);
  };
  off = api.on(channel, wrapped);
  if (typeof off !== 'function') off = () => {};
  const list = listeners.get(channel) || [];
  list.push({ original: listener, off });
  listeners.set(channel, list);
}

function removeListener(channel, listener) {
  const list = listeners.get(channel);
  if (!list) return;
  const index = list.findIndex((entry) => entry.original === listener);
  if (index === -1) return;
  const [entry] = list.splice(index, 1);
  try {
    entry.off();
  } catch {
    // listener may already be detached
  }
  if (list.length === 0) listeners.delete(channel);
}

function removeAllListeners(channel) {
  const list = listeners.get(channel);
  if (list) {
    for (const entry of list) {
      try {
        entry.off();
      } catch {
        // ignore
      }
    }
    listeners.delete(channel);
  }
  const api = getApi();
  if (api && typeof api.removeAllListeners === 'function') {
    try {
      api.removeAllListeners(channel);
    } catch {
      // ignore
    }
  }
}

const ipcRenderer = {
  send(channel, data) {
    const api = getApi();
    if (api && typeof api.send === 'function') api.send(channel, data);
  },
  invoke(channel, data) {
    const api = getApi();
    if (!api || typeof api.invoke !== 'function') {
      return Promise.reject(new Error('IPC bridge is unavailable'));
    }
    return api.invoke(channel, data);
  },
  on(channel, listener) {
    addListener(channel, listener, false);
    return ipcRenderer;
  },
  once(channel, listener) {
    addListener(channel, listener, true);
    return ipcRenderer;
  },
  removeListener(channel, listener) {
    removeListener(channel, listener);
    return ipcRenderer;
  },
  removeAllListeners(channel) {
    removeAllListeners(channel);
    return ipcRenderer;
  },
  sendSync(channel, data) {
    const api = getApi();
    if (api && typeof api.sendSync === 'function') return api.sendSync(channel, data);
    return null;
  },
};

const webUtils = {
  getPathForFile(file) {
    const api = getApi();
    if (api && typeof api.getFilePath === 'function') return api.getFilePath(file);
    return file && file.path;
  },
};

const clipboard = {
  writeText(text) {
    const api = getApi();
    if (api && api.clipboard && typeof api.clipboard.writeText === 'function') {
      api.clipboard.writeText(String(text ?? ''));
    }
  },
};

module.exports = { ipcRenderer, webUtils, clipboard };

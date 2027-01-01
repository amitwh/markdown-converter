/**
 * Web Capture dialog — captures a web page URL (or imports a Netscape-format
 * browser bookmark export) into clean Markdown and inserts it into a new tab.
 *
 * Follows the CAMS2/ModalManager dialog pattern used by the other renderer
 * dialogs: a single modal appended to document.body on first use.
 *
 * @module web-capture-dialog
 */

let modalEl = null;
let modalManager = null;
let els = null;
let currentDeps = null;
let busy = false;
const state = {
  markdown: '',
  title: '',
};

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  return {
    invoke: typeof safe.invoke === 'function' ? safe.invoke : null,
    insertMarkdown: typeof safe.insertMarkdown === 'function' ? safe.insertMarkdown : null,
    notify: typeof safe.notify === 'function' ? safe.notify : null,
  };
}

function setStatus(message, type = '') {
  if (!els || !els.status) return;
  els.status.textContent = message || '';
  els.status.classList.toggle('web-capture-status--error', type === 'error');
  els.status.classList.toggle('web-capture-status--success', type === 'success');
  els.status.classList.toggle('hidden', !message);
}

function safeNotify(message, type) {
  if (!currentDeps || typeof currentDeps.notify !== 'function') return;
  try {
    currentDeps.notify(message, type);
  } catch {
    // best effort
  }
}

function setBusy(value) {
  busy = value;
  if (!els) return;
  els.url.disabled = value;
  els.run.disabled = value;
  els.importBookmarks.disabled = value;
  els.insert.disabled = value || !state.markdown;
}

function clearPreview() {
  state.markdown = '';
  state.title = '';
  if (!els) return;
  els.preview.textContent = '';
  els.meta.textContent = '';
  els.previewWrap.classList.add('hidden');
  els.insert.disabled = true;
}

function showPreview(markdown, metaText, title) {
  state.markdown = typeof markdown === 'string' ? markdown : '';
  state.title = typeof title === 'string' ? title : '';
  if (!els) return;
  els.meta.textContent = metaText;
  els.preview.textContent = state.markdown;
  els.previewWrap.classList.remove('hidden');
  els.insert.disabled = !state.markdown;
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'web-capture-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'web-capture-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large web-capture-dialog-content">
      <div class="modal-header">
        <h2 id="web-capture-title">Capture Web Page to Markdown</h2>
        <button type="button" class="modal-close" id="web-capture-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="export-section web-capture-section">
          <label for="web-capture-url">Page URL</label>
          <div class="web-capture-url-row">
            <input type="url" id="web-capture-url" placeholder="https://example.com/article" autocomplete="off" spellcheck="false" />
            <button type="button" class="btn btn-primary" id="web-capture-run">Capture</button>
          </div>
          <p class="web-capture-hint">Fetches the page, extracts the readable article and converts it to clean Markdown with a YAML front matter header (title, source, captured time, excerpt). Only http/https URLs are fetched.</p>
        </div>

        <div class="export-section web-capture-section">
          <button type="button" class="btn btn-secondary" id="web-capture-import">Import Browser Bookmarks…</button>
          <span class="web-capture-hint web-capture-hint--inline">Reads a Netscape-format bookmark export (HTML) and turns it into a grouped Markdown list.</span>
        </div>

        <div id="web-capture-status" class="web-capture-status hidden" role="status" aria-live="polite"></div>

        <div id="web-capture-preview-wrap" class="web-capture-preview-wrap hidden">
          <p id="web-capture-meta" class="web-capture-meta"></p>
          <pre id="web-capture-preview" class="web-capture-preview" tabindex="0"></pre>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="web-capture-cancel" data-close>Close</button>
        <button type="button" class="btn btn-primary" id="web-capture-insert" disabled>Insert into New Tab</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    url: modalEl.querySelector('#web-capture-url'),
    run: modalEl.querySelector('#web-capture-run'),
    importBookmarks: modalEl.querySelector('#web-capture-import'),
    status: modalEl.querySelector('#web-capture-status'),
    previewWrap: modalEl.querySelector('#web-capture-preview-wrap'),
    meta: modalEl.querySelector('#web-capture-meta'),
    preview: modalEl.querySelector('#web-capture-preview'),
    insert: modalEl.querySelector('#web-capture-insert'),
    cancel: modalEl.querySelector('#web-capture-cancel'),
    close: modalEl.querySelector('#web-capture-close'),
  };

  els.run.addEventListener('click', handleCapture);
  els.importBookmarks.addEventListener('click', handleImportBookmarks);
  els.insert.addEventListener('click', handleInsert);
  els.url.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleCapture();
    }
  });

  modalManager = new (getModalManager())(modalEl, { focusFirst: false });
  modalEl.addEventListener('modal:close', () => {
    busy = false;
    clearPreview();
    setStatus('');
    if (els) {
      els.url.value = '';
      els.url.disabled = false;
      els.run.disabled = false;
      els.importBookmarks.disabled = false;
    }
  });
}

function ensureDialog() {
  if (!modalEl || !modalEl.isConnected) {
    modalEl = null;
    els = null;
    modalManager = null;
    buildDialogDom();
  }
}

async function handleCapture() {
  if (busy || !els) return;
  const url = els.url.value.trim();
  if (!/^https?:\/\//i.test(url)) {
    setStatus('Enter a valid http:// or https:// URL.', 'error');
    return;
  }
  if (!currentDeps || typeof currentDeps.invoke !== 'function') {
    setStatus('Web capture is unavailable in this window.', 'error');
    return;
  }
  clearPreview();
  setStatus('Fetching page…');
  setBusy(true);
  try {
    const result = await currentDeps.invoke('web-capture:url', { url });
    if (!result || result.success !== true) {
      setStatus(
        result && typeof result.error === 'string' && result.error.trim()
          ? result.error.trim()
          : 'Capture failed.',
        'error'
      );
      return;
    }
    const bytes = (result.document || result.markdown || '').length;
    const metaParts = [
      result.title ? `Title: ${result.title}` : '',
      result.siteName ? `Site: ${result.siteName}` : '',
      result.capturedAt ? `Captured: ${result.capturedAt}` : '',
      `${bytes.toLocaleString('en-IN')} chars`,
    ].filter(Boolean);
    showPreview(
      result.document || result.markdown || '',
      metaParts.join(' · '),
      result.title || ''
    );
    setStatus('Page captured. Review the Markdown, then insert it into a new tab.', 'success');
  } catch (error) {
    setStatus(
      `Capture failed: ${error && error.message ? error.message : 'unknown error'}`,
      'error'
    );
  } finally {
    setBusy(false);
  }
}

async function handleImportBookmarks() {
  if (busy || !els) return;
  if (!currentDeps || typeof currentDeps.invoke !== 'function') {
    setStatus('Bookmark import is unavailable in this window.', 'error');
    return;
  }
  clearPreview();
  setBusy(true);
  try {
    const result = await currentDeps.invoke('web-capture:import-bookmarks');
    if (result && result.canceled === true) {
      setStatus('');
      return;
    }
    if (!result || result.success !== true) {
      setStatus(
        result && typeof result.error === 'string' && result.error.trim()
          ? result.error.trim()
          : 'Bookmark import failed.',
        'error'
      );
      return;
    }
    showPreview(
      result.markdown || '',
      `${result.count || 0} bookmark(s) from ${result.fileName || 'bookmark export'} · ${(result.markdown || '').length.toLocaleString('en-IN')} chars`,
      'Imported bookmarks'
    );
    setStatus('Bookmarks imported. Review the Markdown, then insert it into a new tab.', 'success');
  } catch (error) {
    setStatus(
      `Bookmark import failed: ${error && error.message ? error.message : 'unknown error'}`,
      'error'
    );
  } finally {
    setBusy(false);
  }
}

function handleInsert() {
  if (busy || !els || !state.markdown) return;
  if (!currentDeps || typeof currentDeps.insertMarkdown !== 'function') {
    setStatus('Inserting captured Markdown is unavailable in this window.', 'error');
    return;
  }
  try {
    currentDeps.insertMarkdown(state.markdown, state.title);
    safeNotify('Captured Markdown inserted into a new tab.', 'success');
    hideDialog();
  } catch (error) {
    setStatus(
      `Could not insert captured Markdown: ${error && error.message ? error.message : 'unknown error'}`,
      'error'
    );
  }
}

function hideDialog() {
  if (modalManager) modalManager.close();
}

/**
 * Open the Web Capture dialog.
 * @param {{ invoke?: Function, insertMarkdown?: Function, notify?: Function }} deps
 */
function showWebCaptureDialog(deps = {}) {
  currentDeps = normalizeDeps(deps);
  ensureDialog();
  clearPreview();
  setStatus('');
  busy = false;
  els.url.value = '';
  els.url.disabled = false;
  els.run.disabled = false;
  els.importBookmarks.disabled = false;
  els.insert.disabled = true;
  modalManager.open();
  if (typeof els.url.focus === 'function') els.url.focus();
}

function closeWebCaptureDialog() {
  if (modalManager) modalManager.close();
}

function isWebCaptureDialogOpen() {
  return Boolean(modalEl && modalEl.isConnected && modalEl.classList.contains('open'));
}

module.exports = {
  showWebCaptureDialog,
  closeWebCaptureDialog,
  isWebCaptureDialogOpen,
};

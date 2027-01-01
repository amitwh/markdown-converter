/**
 * AI Slop Checker Dialog
 *
 * Runs the pure `src/ai-slop/AiSlop.js` engine over the active Markdown
 * document and offers an optional AI rewrite through the configured AI
 * Assistant provider (the renderer passes `ai-assistant:invoke` adapters).
 *
 * Mirrors src/renderer/document-compare-dialog.js: a single modal built from
 * `.modal` / `.modal-content` / `.modal-header` / `.modal-body` /
 * `.modal-footer` markup appended to document.body on first use, driven by
 * ModalManager, and reused across opens with transient state reset on close.
 *
 * @module ai-slop-dialog
 */

const {
  analyzeText,
  formatReport,
  buildRewriteSystemPrompt,
  buildRewriteUserPrompt,
  offlineRewrite,
  stripWrappingCodeFence,
} = require('../ai-slop/AiSlop');

// Matches the ~200 KB cap applied before sending a document to an AI provider.
const AI_REWRITE_MAX_CHARS = 200 * 1024;
const CLEAN_MESSAGE = 'No AI slop patterns found — this reads like a practitioner wrote it.';
const UNAVAILABLE_HINT =
  'Offline analysis works without AI. AI rewrite needs a configured provider — set it up in AI Chat → Setup.';
const DEFAULT_AI_ERROR = 'AI rewrite failed.';

let modalEl = null;
let modalManager = null;
let els = null;
let currentDeps = null;
let currentAnalysis = analyzeText('');

const state = {
  open: false,
  busy: false,
  aiConfigured: false,
  previewText: null,
  rewriteToken: 0,
  statusToken: 0,
};

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function normalizeDeps(deps = {}) {
  const safe = deps && typeof deps === 'object' ? deps : {};
  return {
    getMarkdown: typeof safe.getMarkdown === 'function' ? safe.getMarkdown : () => '',
    onJump: typeof safe.onJump === 'function' ? safe.onJump : () => {},
    onReplaceDocument:
      typeof safe.onReplaceDocument === 'function' ? safe.onReplaceDocument : () => {},
    onInsertAtCursor:
      typeof safe.onInsertAtCursor === 'function' ? safe.onInsertAtCursor : () => {},
    aiStatus: typeof safe.aiStatus === 'function' ? safe.aiStatus : () => Promise.resolve(null),
    aiComplete:
      typeof safe.aiComplete === 'function'
        ? safe.aiComplete
        : () => Promise.resolve({ error: DEFAULT_AI_ERROR }),
    copyText: typeof safe.copyText === 'function' ? safe.copyText : () => Promise.resolve(),
  };
}

function readMarkdown() {
  if (!currentDeps) return '';
  let value = '';
  try {
    value = currentDeps.getMarkdown();
  } catch {
    value = '';
  }
  return typeof value === 'string' ? value : '';
}

function sanitizeErrorMessage(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 300) : fallback;
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'ai-slop-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'ai-slop-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large ai-slop-dialog-content">
      <div class="modal-header">
        <h3 id="ai-slop-title">AI Slop Checker</h3>
        <button class="modal-close" id="ai-slop-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="ai-slop-summary">
          <div class="ai-slop-summary-cards">
            <span class="ai-slop-score" id="ai-slop-score"></span>
            <span class="ai-slop-pill ai-slop-pill--warning" id="ai-slop-warnings"></span>
            <span class="ai-slop-pill ai-slop-pill--info" id="ai-slop-info"></span>
          </div>
          <p class="ai-slop-stats" id="ai-slop-stats"></p>
          <p class="ai-slop-provider-hint" id="ai-slop-provider-hint"></p>
        </div>
        <div class="ai-slop-status hidden" id="ai-slop-status" role="status"></div>
        <div class="ai-slop-findings" id="ai-slop-findings"></div>
        <div class="ai-slop-preview hidden" id="ai-slop-preview">
          <h4 class="ai-slop-preview-title">Rewrite preview</h4>
          <textarea
            id="ai-slop-preview-text"
            class="ai-slop-preview-text"
            readonly
            spellcheck="false"
            aria-label="Rewrite preview"
          ></textarea>
          <div class="ai-slop-preview-actions">
            <button type="button" id="ai-slop-replace" class="btn btn-primary">Replace document</button>
            <button type="button" id="ai-slop-insert" class="btn btn-secondary">Insert at cursor</button>
            <button type="button" id="ai-slop-discard" class="btn btn-secondary">Discard</button>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" id="ai-slop-close-footer" class="btn btn-secondary" data-close>Close</button>
        <button type="button" id="ai-slop-recheck" class="btn btn-secondary">Re-check</button>
        <button type="button" id="ai-slop-copy" class="btn btn-secondary">Copy report</button>
        <button type="button" id="ai-slop-offline-fix" class="btn btn-secondary" title="Apply safe rule-based cleanup — no AI required">Offline cleanup</button>
        <button type="button" id="ai-slop-rewrite" class="btn btn-primary">Rewrite with AI</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    score: modalEl.querySelector('#ai-slop-score'),
    warnings: modalEl.querySelector('#ai-slop-warnings'),
    info: modalEl.querySelector('#ai-slop-info'),
    stats: modalEl.querySelector('#ai-slop-stats'),
    providerHint: modalEl.querySelector('#ai-slop-provider-hint'),
    status: modalEl.querySelector('#ai-slop-status'),
    findings: modalEl.querySelector('#ai-slop-findings'),
    preview: modalEl.querySelector('#ai-slop-preview'),
    previewText: modalEl.querySelector('#ai-slop-preview-text'),
    replaceBtn: modalEl.querySelector('#ai-slop-replace'),
    insertBtn: modalEl.querySelector('#ai-slop-insert'),
    discardBtn: modalEl.querySelector('#ai-slop-discard'),
    recheckBtn: modalEl.querySelector('#ai-slop-recheck'),
    copyBtn: modalEl.querySelector('#ai-slop-copy'),
    offlineFixBtn: modalEl.querySelector('#ai-slop-offline-fix'),
    rewriteBtn: modalEl.querySelector('#ai-slop-rewrite'),
  };

  els.recheckBtn.addEventListener('click', handleRecheck);
  els.copyBtn.addEventListener('click', handleCopyReport);
  els.offlineFixBtn.addEventListener('click', handleOfflineFix);
  els.rewriteBtn.addEventListener('click', handleRewrite);
  els.replaceBtn.addEventListener('click', handleReplaceDocument);
  els.insertBtn.addEventListener('click', handleInsertAtCursor);
  els.discardBtn.addEventListener('click', handleDiscard);

  modalEl.addEventListener('modal:close', handleClose);
  const ModalManager = getModalManager();
  modalManager = new ModalManager(modalEl);
}

function ensureDialog() {
  if (!modalEl) buildDialogDom();
}

function showStatus(message, type = 'info') {
  if (!els || !els.status) return;
  els.status.textContent = message;
  els.status.classList.remove(
    'hidden',
    'ai-slop-status--info',
    'ai-slop-status--success',
    'ai-slop-status--error'
  );
  els.status.classList.add(`ai-slop-status--${type}`);
}

function clearStatus() {
  if (!els || !els.status) return;
  els.status.textContent = '';
  els.status.classList.remove(
    'ai-slop-status--info',
    'ai-slop-status--success',
    'ai-slop-status--error'
  );
  els.status.classList.add('hidden');
}

function showPreview(content) {
  state.previewText = content;
  els.previewText.value = content;
  els.preview.classList.remove('hidden');
}

function hidePreview() {
  state.previewText = null;
  if (els && els.previewText) els.previewText.value = '';
  if (els && els.preview) els.preview.classList.add('hidden');
}

function updateButtonStates() {
  if (!els) return;
  const busy = state.busy;
  els.recheckBtn.disabled = busy;
  els.copyBtn.disabled = busy;
  els.offlineFixBtn.disabled = busy;
  els.rewriteBtn.disabled = busy || !state.aiConfigured;
  els.replaceBtn.disabled = busy;
  els.insertBtn.disabled = busy;
  els.discardBtn.disabled = busy;
}

function renderFindings(findings) {
  els.findings.innerHTML = '';
  if (findings.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'ai-slop-empty';
    empty.textContent = CLEAN_MESSAGE;
    els.findings.appendChild(empty);
    return;
  }

  findings.forEach((finding) => {
    const row = document.createElement('div');
    row.className = `ai-slop-finding ai-slop-finding--${finding.severity}`;
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');

    const head = document.createElement('div');
    head.className = 'ai-slop-finding-head';

    const severity = document.createElement('span');
    severity.className = `ai-slop-pill ai-slop-pill--${finding.severity}`;
    severity.textContent = finding.severity;

    const rule = document.createElement('span');
    rule.className = 'ai-slop-rule';
    rule.textContent = finding.rule;

    const location = document.createElement('span');
    location.className = 'ai-slop-location';
    location.textContent = `${finding.line}:${finding.column}`;

    head.append(severity, rule, location);

    const match = document.createElement('code');
    match.className = 'ai-slop-match';
    match.textContent = finding.match || '';

    const message = document.createElement('p');
    message.className = 'ai-slop-message';
    message.textContent = finding.message;

    const suggestion = document.createElement('p');
    suggestion.className = 'ai-slop-suggestion';
    suggestion.textContent = finding.suggestion;

    row.append(head, match, message, suggestion);
    row.addEventListener('click', () => handleFindingActivate(finding));
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        handleFindingActivate(finding);
      }
    });
    els.findings.appendChild(row);
  });
}

function renderAnalysis() {
  currentAnalysis = analyzeText(readMarkdown());
  const { score, summary, stats, findings } = currentAnalysis;

  els.score.textContent = `Score ${score}/100`;
  els.warnings.textContent = `Warnings: ${summary.warning}`;
  els.info.textContent = `Info: ${summary.info}`;
  els.stats.textContent = `${stats.words} words · ${stats.emDashPer300Words} em-dashes per 300 words · ${stats.paragraphs} paragraphs`;
  renderFindings(findings);
}

function handleClose() {
  state.open = false;
  state.busy = false;
  state.aiConfigured = false;
  state.rewriteToken += 1;
  state.statusToken += 1;
  hidePreview();
  clearStatus();
}

function handleFindingActivate(finding) {
  let result;
  try {
    result = currentDeps.onJump(finding);
  } catch (err) {
    const message = err && typeof err === 'object' ? err.message : err;
    showStatus(sanitizeErrorMessage(message, 'Could not jump to finding.'), 'error');
    return;
  }

  const closeIfOpen = () => {
    if (state.open && modalManager) modalManager.close();
  };

  if (result && typeof result.then === 'function') {
    result.then(closeIfOpen, (err) => {
      if (!state.open) return;
      const message = err && typeof err === 'object' ? err.message : err;
      showStatus(sanitizeErrorMessage(message, 'Could not jump to finding.'), 'error');
    });
  } else {
    closeIfOpen();
  }
}

function handleRecheck() {
  if (state.busy) return;
  state.rewriteToken += 1;
  hidePreview();
  clearStatus();
  renderAnalysis();
  updateButtonStates();
}

async function handleCopyReport() {
  if (state.busy) return;
  const report = formatReport(currentAnalysis || analyzeText(''));
  try {
    await Promise.resolve(currentDeps.copyText(report));
  } catch (err) {
    if (!state.open) return;
    const message = err && typeof err === 'object' ? err.message : err;
    showStatus(sanitizeErrorMessage(message, 'Could not copy report.'), 'error');
    return;
  }
  if (state.open) showStatus('Report copied to clipboard.', 'success');
}

async function refreshAiStatus() {
  const token = ++state.statusToken;
  let status = null;
  try {
    status = await Promise.resolve(currentDeps.aiStatus());
  } catch {
    status = null;
  }
  if (!state.open || token !== state.statusToken) return;

  const configured = Boolean(status && status.configured === true);
  state.aiConfigured = configured;

  if (configured) {
    const provider =
      typeof status.provider === 'string' && status.provider ? status.provider : 'AI provider';
    const model = typeof status.model === 'string' && status.model ? status.model : '';
    els.providerHint.textContent = `AI rewrite: configured (${provider}${model ? ` · ${model}` : ''}) · offline analysis always runs`;
    els.providerHint.classList.remove('ai-slop-provider-hint--unavailable');
  } else {
    els.providerHint.textContent = UNAVAILABLE_HINT;
    els.providerHint.classList.add('ai-slop-provider-hint--unavailable');
  }
  updateButtonStates();
}

function handleOfflineFix() {
  if (state.busy) return;
  const markdown = readMarkdown();
  if (!markdown.trim()) {
    showStatus('Open a Markdown document with text first.', 'warning');
    return;
  }
  const result = offlineRewrite(markdown);
  if (!result.changed) {
    showStatus(
      'No high-confidence offline fixes found — review the findings manually (no AI used).',
      'info'
    );
    return;
  }
  showPreview(result.text);
  showStatus(
    `Offline cleanup ready: ${result.changes.length} safe replacement(s) — no AI used. Review before applying.`,
    'info'
  );
}

async function handleRewrite() {
  if (state.busy) return;
  if (!state.aiConfigured) {
    showStatus(UNAVAILABLE_HINT, 'error');
    return;
  }

  const markdown = readMarkdown();
  if (markdown.length > AI_REWRITE_MAX_CHARS) {
    showStatus('Document is too large for AI rewrite (over 200 KB).', 'error');
    return;
  }

  const token = ++state.rewriteToken;
  state.busy = true;
  updateButtonStates();
  showStatus('Rewriting with AI…', 'info');

  let response;
  try {
    response = await Promise.resolve(
      currentDeps.aiComplete({
        system: buildRewriteSystemPrompt(),
        messages: [{ role: 'user', content: buildRewriteUserPrompt(markdown) }],
      })
    );
  } catch (err) {
    if (!state.open || token !== state.rewriteToken) return;
    state.busy = false;
    updateButtonStates();
    const message = err && typeof err === 'object' ? err.message : err;
    showStatus(sanitizeErrorMessage(message, DEFAULT_AI_ERROR), 'error');
    return;
  }

  if (!state.open || token !== state.rewriteToken) return;
  state.busy = false;
  updateButtonStates();

  if (response && response.error) {
    showStatus(sanitizeErrorMessage(response.error, DEFAULT_AI_ERROR), 'error');
    return;
  }

  const rawContent = response && typeof response.content === 'string' ? response.content : '';
  const content = stripWrappingCodeFence(rawContent);
  if (!content.trim()) {
    showStatus(DEFAULT_AI_ERROR, 'error');
    return;
  }

  showPreview(content);
  showStatus('AI rewrite ready — review before applying.', 'info');
}

function handleReplaceDocument() {
  if (state.busy || state.previewText === null) return;
  const text = state.previewText;
  try {
    currentDeps.onReplaceDocument(text);
  } catch (err) {
    const message = err && typeof err === 'object' ? err.message : err;
    showStatus(sanitizeErrorMessage(message, 'Could not update document.'), 'error');
    return;
  }
  hidePreview();
  showStatus('Document updated (Ctrl+Z to undo).', 'success');
  renderAnalysis();
}

function handleInsertAtCursor() {
  if (state.busy || state.previewText === null) return;
  const text = state.previewText;
  try {
    currentDeps.onInsertAtCursor(text);
  } catch (err) {
    const message = err && typeof err === 'object' ? err.message : err;
    showStatus(sanitizeErrorMessage(message, 'Could not insert text.'), 'error');
    return;
  }
  hidePreview();
  showStatus('Inserted at cursor.', 'success');
}

function handleDiscard() {
  if (state.busy) return;
  hidePreview();
  clearStatus();
}

/**
 * Open the AI Slop Checker dialog.
 *
 * @param {object} [deps] editor adapters supplied by renderer.js
 * @param {() => string} [deps.getMarkdown] reads the live document
 * @param {(finding: object) => void} [deps.onJump] select a finding in the editor
 * @param {(text: string) => void} [deps.onReplaceDocument] replace the document
 * @param {(text: string) => void} [deps.onInsertAtCursor] insert text at the cursor
 * @param {(request: object) => Promise<object>} [deps.aiComplete] AI completion IPC
 * @param {() => Promise<object>} [deps.aiStatus] AI provider status IPC
 * @param {(text: string) => Promise<void>} [deps.copyText] clipboard writer
 */
function showAiSlopDialog(deps = {}) {
  currentDeps = normalizeDeps(deps);
  ensureDialog();

  state.open = true;
  state.busy = false;
  state.aiConfigured = false;
  state.rewriteToken += 1;
  state.statusToken += 1;

  hidePreview();
  clearStatus();
  els.providerHint.textContent = 'Checking AI rewrite availability (offline analysis ready)…';
  els.providerHint.classList.remove('ai-slop-provider-hint--unavailable');
  renderAnalysis();
  updateButtonStates();
  modalManager.open();
  refreshAiStatus();
}

module.exports = { showAiSlopDialog };

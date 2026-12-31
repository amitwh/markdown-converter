/**
 * Markdown Lint Dialog
 *
 * Runs the pure `src/markdown/lint.js` engine over the active Markdown
 * document, lists findings, and offers safe quick fixes. Mirrors
 * src/renderer/ai-slop-dialog.js: a single modal built from `.modal` /
 * `.modal-content` / `.modal-header` / `.modal-body` / `.modal-footer` markup
 * appended to document.body on first use, driven by ModalManager, and reused
 * across opens with transient state reset on close.
 *
 * @module lint-dialog
 */

const { lintMarkdown, applyLintFix, LINT_RULES } = require('../markdown/lint');

const CLEAN_MESSAGE = 'No Markdown issues found — this document looks clean.';
const EMPTY_SUMMARY = { errors: 0, warnings: 0, infos: 0, total: 0 };

let modalEl = null;
let modalManager = null;
let els = null;
let currentDeps = null;

const state = {
  open: false,
  busy: false,
  token: 0,
  markdown: '',
  issues: [],
  summary: EMPTY_SUMMARY,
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
    copyText: typeof safe.copyText === 'function' ? safe.copyText : () => Promise.resolve(),
    notify: typeof safe.notify === 'function' ? safe.notify : () => {},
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

function errorMessage(err) {
  return err && typeof err === 'object' ? err.message : err;
}

function sanitizeErrorMessage(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 300) : fallback;
}

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'lint-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'lint-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large lint-dialog-content">
      <div class="modal-header">
        <h3 id="lint-title">Markdown Lint</h3>
        <button type="button" class="modal-close" id="lint-dialog-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="lint-summary">
          <div class="lint-summary-cards">
            <span class="lint-pill lint-pill--error" id="lint-count-errors"></span>
            <span class="lint-pill lint-pill--warning" id="lint-count-warnings"></span>
            <span class="lint-pill lint-pill--info" id="lint-count-info"></span>
          </div>
          <p class="lint-stats" id="lint-stats"></p>
        </div>
        <div class="lint-status hidden" id="lint-status" role="status"></div>
        <div class="lint-findings" id="lint-findings"></div>
      </div>
      <div class="modal-footer">
        <button type="button" id="lint-close-footer" class="btn btn-secondary" data-close>Close</button>
        <button type="button" id="lint-recheck" class="btn btn-secondary">Re-check</button>
        <button type="button" id="lint-fix-all" class="btn btn-secondary">Fix all safe</button>
        <button type="button" id="lint-copy" class="btn btn-secondary">Copy report</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    errors: modalEl.querySelector('#lint-count-errors'),
    warnings: modalEl.querySelector('#lint-count-warnings'),
    info: modalEl.querySelector('#lint-count-info'),
    stats: modalEl.querySelector('#lint-stats'),
    status: modalEl.querySelector('#lint-status'),
    findings: modalEl.querySelector('#lint-findings'),
    recheckBtn: modalEl.querySelector('#lint-recheck'),
    fixAllBtn: modalEl.querySelector('#lint-fix-all'),
    copyBtn: modalEl.querySelector('#lint-copy'),
  };

  els.recheckBtn.addEventListener('click', handleRecheck);
  els.fixAllBtn.addEventListener('click', handleFixAll);
  els.copyBtn.addEventListener('click', handleCopyReport);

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
    'lint-status--info',
    'lint-status--success',
    'lint-status--error'
  );
  els.status.classList.add(`lint-status--${type}`);
  if (currentDeps && typeof currentDeps.notify === 'function') {
    try {
      currentDeps.notify(message, type);
    } catch {
      // Status notification is best-effort; the dialog stays usable.
    }
  }
}

function clearStatus() {
  if (!els || !els.status) return;
  els.status.textContent = '';
  els.status.classList.remove(
    'hidden',
    'lint-status--info',
    'lint-status--success',
    'lint-status--error'
  );
  els.status.classList.add('hidden');
}

function updateButtonStates() {
  if (!els) return;
  const hasFixes = state.issues.some((issue) => issue && issue.fix);
  els.fixAllBtn.disabled = state.busy || !hasFixes;
  els.recheckBtn.disabled = state.busy;
  els.copyBtn.disabled = state.busy;
  if (els.findings) {
    els.findings.querySelectorAll('.lint-fix-btn').forEach((button) => {
      button.disabled = state.busy;
    });
  }
}

function ruleTitle(ruleId) {
  const meta = LINT_RULES[ruleId];
  return meta && meta.title ? meta.title : ruleId;
}

function renderFindings(issues) {
  els.findings.textContent = '';
  if (issues.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'lint-empty';
    empty.textContent = CLEAN_MESSAGE;
    els.findings.appendChild(empty);
    updateButtonStates();
    return;
  }

  issues.forEach((issue) => {
    const row = document.createElement('div');
    row.className = `lint-finding lint-finding--${issue.severity}`;
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.dataset.rule = issue.rule;
    row.dataset.severity = issue.severity;

    const head = document.createElement('div');
    head.className = 'lint-finding-head';

    const severity = document.createElement('span');
    severity.className = `lint-pill lint-pill--${issue.severity}`;
    severity.textContent = issue.severity;

    const rule = document.createElement('span');
    rule.className = 'lint-rule';
    rule.textContent = ruleTitle(issue.rule);

    const location = document.createElement('span');
    location.className = 'lint-location';
    location.textContent = `${issue.line}:${issue.column}`;

    head.append(severity, rule, location);

    const message = document.createElement('p');
    message.className = 'lint-message';
    message.textContent = issue.message;

    row.append(head, message);

    if (issue.fix) {
      const fixBtn = document.createElement('button');
      fixBtn.type = 'button';
      fixBtn.className = 'btn btn-secondary lint-fix-btn';
      fixBtn.textContent = 'Fix';
      fixBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        handleFix(issue);
      });
      row.appendChild(fixBtn);
    }

    row.addEventListener('click', () => handleJump(issue));
    row.addEventListener('keydown', (event) => {
      if (event.target !== row) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        handleJump(issue);
      }
    });
    els.findings.appendChild(row);
  });
  updateButtonStates();
}

function renderSummary() {
  const { errors, warnings, infos } = state.summary;
  const total = state.issues.length;
  const ruleCount = new Set(state.issues.map((issue) => issue && issue.rule)).size;
  els.errors.textContent = `Errors: ${errors}`;
  els.warnings.textContent = `Warnings: ${warnings}`;
  els.info.textContent = `Info: ${infos}`;
  els.stats.textContent = `${total} ${total === 1 ? 'issue' : 'issues'} in ${ruleCount} ${
    ruleCount === 1 ? 'rule' : 'rules'
  }`;
}

function runLint(markdown) {
  const text = typeof markdown === 'string' ? markdown : '';
  const result = lintMarkdown(text);
  const issues = Array.isArray(result.issues) ? result.issues : [];
  state.markdown = text;
  state.issues = issues;
  state.summary = result.summary || EMPTY_SUMMARY;
  renderSummary();
  renderFindings(issues);
}

function buildReport() {
  const { errors, warnings, infos, total } = state.summary;
  const lines = [
    'Markdown Lint Report',
    `Errors: ${errors} · Warnings: ${warnings} · Info: ${infos} · Total: ${total}`,
  ];
  state.issues.forEach((issue) => {
    lines.push(
      `L${issue.line}:${issue.column} [${issue.severity}] ${issue.rule}: ${issue.message}`
    );
  });
  return lines.join('\n');
}

function resetState() {
  state.open = false;
  state.busy = false;
  state.markdown = '';
  state.issues = [];
  state.summary = EMPTY_SUMMARY;
}

function resetDom() {
  if (!els) return;
  clearStatus();
  els.findings.textContent = '';
  els.stats.textContent = '';
  els.errors.textContent = '';
  els.warnings.textContent = '';
  els.info.textContent = '';
  if (els.fixAllBtn) els.fixAllBtn.disabled = true;
}

function handleClose() {
  resetState();
  state.token += 1;
  resetDom();
  if (modalEl) modalEl.classList.add('hidden');
}

function handleJump(issue) {
  if (!state.open) return;
  const token = state.token;
  let result;
  try {
    result = currentDeps.onJump(issue);
  } catch (err) {
    showStatus(sanitizeErrorMessage(errorMessage(err), 'Could not jump to issue.'), 'error');
    return;
  }

  const closeIfOpen = () => {
    if (state.open && token === state.token && modalManager) modalManager.close();
  };

  if (result && typeof result.then === 'function') {
    result.then(closeIfOpen, (err) => {
      if (!state.open || token !== state.token) return;
      showStatus(sanitizeErrorMessage(errorMessage(err), 'Could not jump to issue.'), 'error');
    });
  } else {
    closeIfOpen();
  }
}

function handleFix(issue) {
  if (!state.open || state.busy || !issue || !issue.fix) return;
  const token = ++state.token;
  const newText = applyLintFix(state.markdown, issue);

  let result;
  try {
    result = currentDeps.onReplaceDocument(newText);
  } catch (err) {
    showStatus(sanitizeErrorMessage(errorMessage(err), 'Could not apply fix.'), 'error');
    return;
  }

  const finish = () => {
    if (!state.open || token !== state.token) return;
    state.busy = false;
    runLint(newText);
    showStatus('Applied fix.', 'success');
  };
  const fail = (err) => {
    if (!state.open || token !== state.token) return;
    state.busy = false;
    updateButtonStates();
    showStatus(sanitizeErrorMessage(errorMessage(err), 'Could not apply fix.'), 'error');
  };

  if (result && typeof result.then === 'function') {
    state.busy = true;
    updateButtonStates();
    result.then(finish, fail);
  } else {
    finish();
  }
}

function handleFixAll() {
  if (!state.open || state.busy) return;
  const fixable = state.issues.filter((issue) => issue && issue.fix);
  if (fixable.length === 0) return;

  const token = ++state.token;
  const ordered = fixable.slice().sort((a, b) => b.fix.start - a.fix.start);
  let newText = state.markdown;
  for (const issue of ordered) {
    newText = applyLintFix(newText, issue);
  }

  let result;
  try {
    result = currentDeps.onReplaceDocument(newText);
  } catch (err) {
    showStatus(sanitizeErrorMessage(errorMessage(err), 'Could not apply fixes.'), 'error');
    return;
  }

  const finish = () => {
    if (!state.open || token !== state.token) return;
    state.busy = false;
    runLint(newText);
    showStatus(`Applied ${ordered.length} ${ordered.length === 1 ? 'fix' : 'fixes'}.`, 'success');
  };
  const fail = (err) => {
    if (!state.open || token !== state.token) return;
    state.busy = false;
    updateButtonStates();
    showStatus(sanitizeErrorMessage(errorMessage(err), 'Could not apply fixes.'), 'error');
  };

  if (result && typeof result.then === 'function') {
    state.busy = true;
    updateButtonStates();
    result.then(finish, fail);
  } else {
    finish();
  }
}

function handleRecheck() {
  if (!state.open || state.busy) return;
  state.token += 1;
  clearStatus();
  runLint(readMarkdown());
}

function handleCopyReport() {
  if (!state.open) return;
  const token = state.token;
  const report = buildReport();
  let result;
  try {
    result = currentDeps.copyText(report);
  } catch (err) {
    showStatus(sanitizeErrorMessage(errorMessage(err), 'Could not copy report.'), 'error');
    return;
  }

  const succeed = () => {
    if (!state.open || token !== state.token) return;
    showStatus('Report copied to clipboard.', 'success');
  };
  const fail = (err) => {
    if (!state.open || token !== state.token) return;
    showStatus(sanitizeErrorMessage(errorMessage(err), 'Could not copy report.'), 'error');
  };

  if (result && typeof result.then === 'function') {
    result.then(succeed, fail);
  } else {
    succeed();
  }
}

/**
 * Open the Markdown Lint dialog.
 *
 * @param {object} [deps] editor adapters supplied by renderer.js
 * @param {() => string} [deps.getMarkdown] reads the live document
 * @param {(issue: object) => void|Promise<void>} [deps.onJump] jump to an issue location
 * @param {(text: string) => void|Promise<void>} [deps.onReplaceDocument] replace the document
 * @param {(text: string) => Promise<void>} [deps.copyText] clipboard writer
 * @param {(message: string, type: string) => void} [deps.notify] optional status callback
 */
function showLintDialog(deps = {}) {
  currentDeps = normalizeDeps(deps);
  ensureDialog();

  state.open = true;
  state.busy = false;
  state.token += 1;
  clearStatus();
  runLint(readMarkdown());
  modalManager.open();
}

/**
 * Close the lint dialog if it is open.
 */
function closeLintDialog() {
  if (!state.open) return;
  if (modalManager) modalManager.close();
  else handleClose();
}

/**
 * Whether the lint dialog is currently open.
 * @returns {boolean}
 */
function isLintDialogOpen() {
  return state.open;
}

module.exports = { showLintDialog, closeLintDialog, isLintDialogOpen };

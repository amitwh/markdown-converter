/**
 * Document Compare Dialog
 *
 * Two-pane line diff opened from Tools > Document Compare (main.js sends
 * `show-document-compare`; renderer.js registers the listener).
 *
 * Construction mirrors src/renderer/media-operations-dialog.js: a modal built from
 * `.modal` / `.modal-content` / `.modal-header` / `.modal-body` / `.modal-footer`
 * markup appended to document.body on first use, driven by ModalManager, with a
 * status line reusing the `info-message` / `warning-message` classes. File
 * selection reuses the app's existing convention: a plain `<input type="file">`
 * whose chosen File is resolved to a path via `window.electronAPI.getFilePath`
 * (webUtils.getPathForFile — `File.path` was removed in Electron 32) —
 * no new IPC channel for picking files. File *contents* are read through the
 * existing `read-file` invoke channel (the same one the renderer's electronAPI
 * adapters use), not through a new privileged renderer-side file path.
 *
 * Two modes:
 *  - Local: File A (prefilled with the current tab's file, changeable) vs File B,
 *    diffed locally by the pure LCS function in src/utils/line-diff.js.
 *  - Git HEAD: the current file against its last commit, via the existing
 *    `git-diff` invoke channel with `againstHead: true` (GitOperations.diff).
 *    Git's own raw diff text is rendered verbatim, one row per line, colored by
 *    leading character — it is already a diff and is never re-diffed through
 *    line-diff. When the current file is not inside a git repository (or no file
 *    is open), the option is disabled with a hint instead of erroring.
 *
 * @module document-compare-dialog
 */

const { ipcRenderer } = require('electron');
const { getFilePath } = require('../utils/file-path');
const { computeLineDiff } = require('../utils/line-diff');

const COMPARE_ACCEPT =
  '.md,.markdown,.txt,.text,.log,.json,.xml,.yml,.yaml,.csv,.docx,.odt,.pptx,.xlsx,.pdf';
const REVIEW_EXTENSIONS = /\.(docx|odt|pptx|xlsx|pdf)$/i;

const GIT_DIFF_ROW_CLASS = [
  { prefix: '@@', className: 'diff-hunk' },
  { prefix: '+++', className: 'diff-context' },
  { prefix: '---', className: 'diff-context' },
  { prefix: '+', className: 'diff-added' },
  { prefix: '-', className: 'diff-removed' },
];

let modalEl = null;
let modalManager = null;
let els = null;
let currentFilePath = null;
let reviewState = null;

function buildDialogDom() {
  modalEl = document.createElement('div');
  modalEl.id = 'document-compare-dialog';
  modalEl.className = 'modal hidden';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'document-compare-title');
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-content large">
      <div class="modal-header">
        <h3 id="document-compare-title">Document Compare</h3>
        <button class="modal-close" id="document-compare-close" aria-label="Close"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <div class="export-section">
          <label for="compare-mode-select">Mode:</label>
          <select id="compare-mode-select">
            <option value="local">Compare Two Files (line diff)</option>
            <option value="review">Structured Document Review (Markdown, DOCX, PDF)</option>
            <option value="git">Compare Current File with Git HEAD</option>
          </select>
          <small id="compare-git-hint" class="hidden"></small>
        </div>
        <div id="compare-local-section">
          <div class="export-section">
            <label for="compare-file-a-input">File A (original):</label>
            <div class="folder-input-group">
              <input type="text" id="compare-file-a-input" readonly>
              <button type="button" id="compare-file-a-browse">Choose File A</button>
            </div>
          </div>
          <div class="export-section">
            <label for="compare-file-b-input">File B (revised):</label>
            <div class="folder-input-group">
              <input type="text" id="compare-file-b-input" readonly>
              <button type="button" id="compare-file-b-browse">Choose File B</button>
            </div>
          </div>
        </div>
        <div id="compare-git-section" class="hidden">
          <div class="export-section">
            <label>Current file:</label>
            <code id="compare-git-file"></code>
          </div>
        </div>
        <div id="compare-status-message" class="info-message hidden" aria-live="polite"></div>
        <div id="compare-result" class="diff-view hidden"></div>
      </div>
      <div class="modal-footer">
        <button id="compare-export-report" class="btn btn-secondary hidden" type="button">Export Review Report…</button>
        <button id="compare-export-merged" class="btn btn-secondary hidden" type="button">Save Reviewed Copy…</button>
        <button id="document-compare-cancel" class="btn btn-secondary" data-close>Close</button>
        <button id="document-compare-run" class="btn btn-primary">Compare</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  els = {
    modeSelect: modalEl.querySelector('#compare-mode-select'),
    gitHint: modalEl.querySelector('#compare-git-hint'),
    localSection: modalEl.querySelector('#compare-local-section'),
    fileAInput: modalEl.querySelector('#compare-file-a-input'),
    fileABrowse: modalEl.querySelector('#compare-file-a-browse'),
    fileBInput: modalEl.querySelector('#compare-file-b-input'),
    fileBBrowse: modalEl.querySelector('#compare-file-b-browse'),
    gitSection: modalEl.querySelector('#compare-git-section'),
    gitFile: modalEl.querySelector('#compare-git-file'),
    status: modalEl.querySelector('#compare-status-message'),
    result: modalEl.querySelector('#compare-result'),
    runBtn: modalEl.querySelector('#document-compare-run'),
    cancelBtn: modalEl.querySelector('#document-compare-cancel'),
    exportReport: modalEl.querySelector('#compare-export-report'),
    exportMerged: modalEl.querySelector('#compare-export-merged'),
  };

  els.modeSelect.addEventListener('change', updateModeSections);
  els.fileABrowse.addEventListener('click', () => chooseFile(els.fileAInput));
  els.fileBBrowse.addEventListener('click', () => chooseFile(els.fileBInput));
  els.runBtn.addEventListener('click', handleCompare);
  els.cancelBtn.addEventListener('click', hideDialog);
  els.exportReport.addEventListener('click', () => exportReview('report'));
  els.exportMerged.addEventListener('click', () => exportReview('merged'));

  modalManager = new window.ModalManager(modalEl);
  modalEl.addEventListener('modal:close', () => {
    clearStatus();
    clearResult();
  });
}

function ensureDialog() {
  if (!modalEl) {
    buildDialogDom();
  }
}

// Same renderer-side picker the Media Operations and PDF Editor dialogs use.
function chooseFile(input) {
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = COMPARE_ACCEPT;
  fileInput.onchange = (e) => {
    const file = e.target.files[0];
    if (file) {
      const filePath = getFilePath(file);
      input.value = filePath;
      clearResult();
      if (REVIEW_EXTENSIONS.test(filePath || '') && els.modeSelect.value === 'local') {
        els.modeSelect.value = 'review';
        updateModeSections();
      }
    }
  };
  fileInput.click();
}

function clearStatus() {
  if (!els.status) return;
  els.status.textContent = '';
  els.status.classList.remove('info-message', 'warning-message', 'success-message');
  els.status.classList.add('hidden');
}

function showStatus(message, type = 'info') {
  if (!els.status) return;
  els.status.textContent = message;
  els.status.classList.remove('hidden', 'info-message', 'warning-message', 'success-message');
  els.status.classList.add(`${type}-message`);
}

function clearResult() {
  reviewState = null;
  if (els && els.exportReport) els.exportReport.classList.add('hidden');
  if (els && els.exportMerged) els.exportMerged.classList.add('hidden');
  if (!els.result) return;
  els.result.innerHTML = '';
  els.result.classList.add('hidden');
}

function updateModeSections() {
  const isGit = els.modeSelect.value === 'git';
  els.localSection.classList.toggle('hidden', isGit);
  els.gitSection.classList.toggle('hidden', !isGit);
  clearStatus();
  clearResult();
}

function appendDiffRow(className, text, marker) {
  const row = document.createElement('div');
  row.className = `diff-row ${className}`;
  const markerSpan = document.createElement('span');
  markerSpan.className = 'diff-marker';
  markerSpan.textContent = marker;
  const textSpan = document.createElement('span');
  textSpan.className = 'diff-text';
  // Non-breaking space keeps empty lines one row tall under pre-wrap.
  textSpan.textContent = text === '' ? ' ' : text;
  row.appendChild(markerSpan);
  row.appendChild(textSpan);
  els.result.appendChild(row);
}

// Mode 1: local two-file diff through the pure LCS line-diff function.
function renderLocalDiff(entries) {
  clearResult();
  entries.forEach((entry) => {
    const marker = entry.type === 'added' ? '+' : entry.type === 'removed' ? '-' : '';
    const rowClass = entry.type === 'unchanged' ? 'diff-context' : `diff-${entry.type}`;
    appendDiffRow(rowClass, entry.text, marker);
  });
  els.result.classList.remove('hidden');
}

// Mode 2: git's own diff text, rendered verbatim (one row per line), colored by
// leading character. This is presentation only — the text is never re-diffed.
function renderGitDiff(rawDiff) {
  clearResult();
  rawDiff.split('\n').forEach((line) => {
    const match = GIT_DIFF_ROW_CLASS.find(({ prefix }) => line.startsWith(prefix));
    const className = match ? match.className : 'diff-context';
    appendDiffRow(className, line, '');
  });
  els.result.classList.remove('hidden');
}

async function compareLocalFiles() {
  const pathA = els.fileAInput.value.trim();
  const pathB = els.fileBInput.value.trim();
  if (!pathA || !pathB) {
    showStatus('Choose both files to compare.', 'warning');
    return;
  }

  clearStatus();
  clearResult();
  let contentA;
  let contentB;
  try {
    contentA = await ipcRenderer.invoke('read-file', pathA);
    contentB = await ipcRenderer.invoke('read-file', pathB);
  } catch (err) {
    showStatus(`Error reading file: ${err.message}`, 'warning');
    return;
  }

  const entries = computeLineDiff(contentA, contentB);
  const added = entries.filter((entry) => entry.type === 'added').length;
  const removed = entries.filter((entry) => entry.type === 'removed').length;
  if (added === 0 && removed === 0) {
    showStatus('Files are identical.', 'info');
    return;
  }
  renderLocalDiff(entries);
  showStatus(`${added} line(s) added, ${removed} line(s) removed.`, 'success');
}

async function compareWithGitHead() {
  if (!currentFilePath) {
    showStatus('No file is open — save the current document first.', 'warning');
    return;
  }

  clearStatus();
  clearResult();
  let rawDiff;
  try {
    rawDiff = await ipcRenderer.invoke('git-diff', { file: currentFilePath, againstHead: true });
  } catch (err) {
    showStatus(`Error: ${err.message}`, 'warning');
    return;
  }
  if (rawDiff && typeof rawDiff === 'object' && rawDiff.error) {
    showStatus(`Git diff unavailable: ${rawDiff.error}`, 'warning');
    return;
  }
  if (!rawDiff || rawDiff.trim() === '') {
    showStatus('No differences against HEAD.', 'info');
    return;
  }
  renderGitDiff(rawDiff);
}

async function handleCompare() {
  if (els.modeSelect.value === 'git') {
    await compareWithGitHead();
  } else if (els.modeSelect.value === 'review') {
    await compareForReview();
  } else {
    await compareLocalFiles();
  }
}

function baseName(filePath) {
  const name =
    String(filePath || '')
      .split(/[\\/]/)
      .pop() || 'document';
  return name.replace(/\.[^.]+$/, '') || 'document';
}

function appendElement(parent, tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = text;
  parent.appendChild(el);
  return el;
}

function decisionLabel(decision) {
  if (decision === 'accept') return 'Accepted';
  if (decision === 'reject') return 'Rejected';
  return 'Pending';
}

function updateChangeDecision(card, decision) {
  const id = card.dataset.changeId;
  if (!reviewState || !id) return;
  if (reviewState.decisions[id] === decision) {
    delete reviewState.decisions[id];
  } else {
    reviewState.decisions[id] = decision;
  }
  const current = reviewState.decisions[id];
  card.dataset.decision = current || '';
  card.classList.toggle('is-accepted', current === 'accept');
  card.classList.toggle('is-rejected', current === 'reject');
  const status = card.querySelector('.review-change-status');
  if (status) status.textContent = decisionLabel(current);
  for (const button of card.querySelectorAll('.review-decision')) {
    const buttonDecision = button.dataset.decision;
    const active = buttonDecision === current;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

function buildChangeCard(change) {
  const card = document.createElement('div');
  card.className = `review-change review-change--${change.type}`;
  if (change.id) card.dataset.changeId = change.id;

  const head = document.createElement('div');
  head.className = 'review-change-head';
  const typeLabel =
    change.type === 'changed'
      ? 'Changed'
      : change.type === 'added'
        ? 'Added'
        : change.type === 'removed'
          ? 'Removed'
          : 'Moved';
  appendElement(head, 'span', 'review-change-id', change.id || '');
  appendElement(
    head,
    'span',
    'review-change-type',
    `${typeLabel}${change.kind || change.oldLevel ? ` · ${change.kind || 'heading'}` : ''}`
  );
  const lineInfo = [];
  if (Number.isFinite(change.oldLine)) lineInfo.push(`A line ${change.oldLine}`);
  if (Number.isFinite(change.newLine)) lineInfo.push(`B line ${change.newLine}`);
  if (Number.isFinite(change.fromLine)) lineInfo.push(`from line ${change.fromLine}`);
  if (Number.isFinite(change.toLine)) lineInfo.push(`to line ${change.toLine}`);
  if (lineInfo.length) appendElement(head, 'span', 'review-change-lines', lineInfo.join(' → '));
  appendElement(head, 'span', 'review-change-status', decisionLabel(undefined));
  card.appendChild(head);

  if (change.type === 'changed' || change.type === 'removed') {
    if (
      Number.isFinite(change.oldLevel) &&
      Number.isFinite(change.newLevel) &&
      change.type === 'changed'
    ) {
      appendElement(
        card,
        'p',
        'review-change-note',
        `Heading level ${change.oldLevel} → ${change.newLevel}`
      );
    }
    appendElement(card, 'p', 'review-change-label', 'Original');
    appendElement(card, 'pre', 'review-change-text review-change-old', change.oldText || '');
  }
  if (change.type === 'changed' || change.type === 'added') {
    appendElement(card, 'p', 'review-change-label', 'Revised');
    appendElement(card, 'pre', 'review-change-text review-change-new', change.newText || '');
  }
  if (change.type === 'moved') {
    appendElement(card, 'pre', 'review-change-text review-change-moved', change.text || '');
  }

  if (change.kind === 'table' && change.type === 'changed') {
    appendElement(
      card,
      'p',
      'review-change-note',
      `Rows added: ${change.rowsAdded || 0} · rows removed: ${change.rowsRemoved || 0} · rows changed: ${change.rowsChanged || 0} · cells changed: ${(change.cellChanges || []).length}`
    );
    const cells = Array.isArray(change.cellChanges) ? change.cellChanges : [];
    if (cells.length) {
      const table = document.createElement('table');
      table.className = 'review-cell-table';
      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');
      for (const label of ['Row', 'Column', 'Original', 'Revised']) {
        appendElement(headRow, 'th', '', label);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);
      const tbody = document.createElement('tbody');
      for (const cell of cells) {
        const row = document.createElement('tr');
        appendElement(row, 'td', '', String(cell.row));
        appendElement(row, 'td', '', String(cell.column));
        appendElement(row, 'td', 'review-cell-old', String(cell.oldCell ?? ''));
        appendElement(row, 'td', 'review-cell-new', String(cell.newCell ?? ''));
        tbody.appendChild(row);
      }
      table.appendChild(tbody);
      card.appendChild(table);
    }
  }

  const actions = document.createElement('div');
  actions.className = 'review-change-actions';
  for (const [decision, label] of [
    ['accept', 'Accept'],
    ['reject', 'Reject'],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-secondary review-decision';
    button.dataset.decision = decision;
    button.textContent = label;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => updateChangeDecision(card, decision));
    actions.appendChild(button);
  }
  card.appendChild(actions);
  return card;
}

function buildReviewGroup(title, changes) {
  if (!Array.isArray(changes) || changes.length === 0) return null;
  const group = document.createElement('section');
  group.className = 'review-group';
  appendElement(group, 'h4', 'review-group-title', `${title} (${changes.length})`);
  for (const change of changes) group.appendChild(buildChangeCard(change));
  return group;
}

function renderReview(result) {
  clearResult();
  reviewState = {
    pathA: els.fileAInput.value.trim(),
    pathB: els.fileBInput.value.trim(),
    decisions: {},
    result,
  };

  const summary = document.createElement('section');
  summary.className = 'review-summary';
  appendElement(summary, 'h4', 'review-group-title', 'Review summary');
  const files = result.files || { a: {}, b: {} };
  const fileList = document.createElement('p');
  fileList.className = 'review-files';
  fileList.textContent = `A: ${files.a.name || 'document'} (${files.a.kind || 'file'}, ${files.a.words ?? 0} words${
    files.a.pages ? `, ${files.a.pages} pages` : ''
  }) · B: ${files.b.name || 'document'} (${files.b.kind || 'file'}, ${files.b.words ?? 0} words${
    files.b.pages ? `, ${files.b.pages} pages` : ''
  })`;
  summary.appendChild(fileList);

  const counts = result.summary || {};
  const headings = counts.headings || {};
  const paragraphs = counts.paragraphs || {};
  const tables = counts.tables || {};
  const statList = document.createElement('ul');
  statList.className = 'review-stats';
  const statLines = [
    `Headings: +${headings.added || 0} / -${headings.removed || 0} / ~${headings.changed || 0}`,
    `Paragraphs & blocks: +${paragraphs.added || 0} / -${paragraphs.removed || 0} / ~${paragraphs.changed || 0} / moved ${paragraphs.moved || 0}`,
    `Tables: +${tables.added || 0} / -${tables.removed || 0} / ~${tables.changed || 0} / cells changed ${tables.cellsChanged || 0}`,
    `Moved sections: ${counts.movedSections || 0}`,
  ];
  for (const line of statLines) appendElement(statList, 'li', '', line);
  summary.appendChild(statList);

  if (Array.isArray(result.metadataChanges) && result.metadataChanges.length) {
    const metaList = document.createElement('ul');
    metaList.className = 'review-metadata';
    for (const change of result.metadataChanges) {
      appendElement(metaList, 'li', '', `${change.label}: ${change.oldValue} → ${change.newValue}`);
    }
    summary.appendChild(metaList);
  }
  if (Array.isArray(result.sectionsMoved) && result.sectionsMoved.length) {
    const movedList = document.createElement('ul');
    movedList.className = 'review-moved-sections';
    for (const section of result.sectionsMoved) {
      appendElement(
        movedList,
        'li',
        '',
        `Section “${section.heading}” moved from position ${section.oldPosition} to ${section.newPosition}`
      );
    }
    summary.appendChild(movedList);
  }
  if (result.approximate) {
    appendElement(
      summary,
      'p',
      'review-note',
      'Large documents: changed regions were aligned with an approximate matching strategy.'
    );
  }
  if (result.truncated) {
    appendElement(
      summary,
      'p',
      'review-note review-note--warn',
      'One document exceeds the comparison block limit; only the first 4,000 blocks were compared.'
    );
  }
  if (result.identical) {
    appendElement(
      summary,
      'p',
      'review-identical',
      'No differences were found between the two documents.'
    );
  }
  els.result.appendChild(summary);

  const movedNonHeading = Array.isArray(result.moved) ? result.moved : [];
  const groups = [
    buildReviewGroup('Heading changes', result.headings || []),
    buildReviewGroup('Moved blocks', movedNonHeading),
    buildReviewGroup('Paragraph changes', result.paragraphs || []),
    buildReviewGroup('Table changes', result.tables || []),
  ].filter(Boolean);
  for (const group of groups) els.result.appendChild(group);

  els.result.classList.remove('hidden');
  els.exportReport.classList.remove('hidden');
  els.exportMerged.classList.remove('hidden');
}

async function compareForReview() {
  const pathA = els.fileAInput.value.trim();
  const pathB = els.fileBInput.value.trim();
  if (!pathA || !pathB) {
    showStatus('Choose both files to compare.', 'warning');
    return;
  }
  clearStatus();
  clearResult();
  let result;
  try {
    result = await ipcRenderer.invoke('compare-documents', { pathA, pathB });
  } catch (err) {
    showStatus(`Comparison failed: ${err.message}`, 'warning');
    return;
  }
  if (!result || result.success !== true) {
    showStatus(
      result && typeof result.error === 'string' && result.error.trim()
        ? result.error.trim()
        : 'Comparison failed.',
      'warning'
    );
    return;
  }
  renderReview(result);
  if (result.identical) {
    showStatus('No differences were found between the two documents.', 'info');
  } else {
    const total =
      result.summary && Number.isFinite(result.summary.totalChanges)
        ? result.summary.totalChanges
        : 0;
    showStatus(
      `${total} change(s) found. Mark Accept or Reject on each change, then export the review report.`,
      'success'
    );
  }
}

async function exportReview(kind) {
  if (!reviewState) return;
  if (!currentDepsInvokeAvailable()) {
    showStatus('Exporting review results is unavailable in this window.', 'warning');
    return;
  }
  try {
    const result = await ipcRenderer.invoke('compare-documents', {
      pathA: reviewState.pathA,
      pathB: reviewState.pathB,
      decisions: reviewState.decisions,
      includeReport: kind === 'report',
    });
    if (!result || result.success !== true) {
      showStatus(
        result && typeof result.error === 'string' && result.error.trim()
          ? result.error.trim()
          : 'Could not build the review export.',
        'warning'
      );
      return;
    }
    const content = kind === 'report' ? result.reportMarkdown : result.mergedMarkdown;
    if (typeof content !== 'string' || !content.trim()) {
      showStatus('Nothing to export from this review.', 'warning');
      return;
    }
    const base = baseName(reviewState.pathB || reviewState.pathA);
    const saved = await ipcRenderer.invoke('save-text-file', {
      content,
      defaultName: kind === 'report' ? `${base}-review-report.md` : `${base}-reviewed.md`,
      title: kind === 'report' ? 'Save Document Review Report' : 'Save Reviewed Copy',
      filters: [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'Text', extensions: ['txt'] },
      ],
    });
    if (saved && saved.canceled === true) return;
    showStatus(kind === 'report' ? 'Review report saved.' : 'Reviewed copy saved.', 'success');
  } catch (err) {
    showStatus(`Export failed: ${err.message}`, 'warning');
  }
}

function currentDepsInvokeAvailable() {
  return Boolean(typeof ipcRenderer.invoke === 'function');
}

// The Git HEAD option must degrade gracefully (disabled + hint), never error:
// no file open, or the file's directory is not a git repository.
async function refreshGitModeAvailability() {
  const gitOption = els.modeSelect.querySelector('option[value="git"]');
  if (!gitOption) return;

  const disableGitOption = (hint) => {
    gitOption.disabled = true;
    els.gitHint.textContent = hint;
    els.gitHint.classList.remove('hidden');
    if (els.modeSelect.value === 'git') {
      els.modeSelect.value = 'local';
      updateModeSections();
    }
  };

  if (!currentFilePath) {
    disableGitOption('Open (or save) a file to compare it with its git history.');
    return;
  }
  try {
    const status = await ipcRenderer.invoke('git-status');
    if (status && typeof status === 'object' && status.error) {
      disableGitOption('Current file is not inside a git repository.');
      return;
    }
  } catch (err) {
    disableGitOption(`Git check failed: ${err.message}`);
    return;
  }
  gitOption.disabled = false;
  els.gitHint.textContent = '';
  els.gitHint.classList.add('hidden');
}

function hideDialog() {
  if (modalManager) modalManager.close();
  clearStatus();
  clearResult();
}

/**
 * Open the Document Compare dialog.
 * @param {object} [context] - Current editor context from renderer.js.
 * @param {string|null} [context.filePath] - Active tab's file path, used to
 *   prefill File A and to resolve the Git HEAD mode.
 */
function showDocumentCompareDialog({ filePath = null } = {}) {
  ensureDialog();
  currentFilePath = filePath;
  reviewState = null;

  els.fileAInput.value = filePath || '';
  els.fileBInput.value = '';
  els.gitFile.textContent = filePath || '(unsaved document)';
  els.modeSelect.value = REVIEW_EXTENSIONS.test(filePath || '') ? 'review' : 'local';
  updateModeSections();
  refreshGitModeAvailability();
  modalManager.open();
}

module.exports = { showDocumentCompareDialog };

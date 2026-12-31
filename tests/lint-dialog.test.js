/**
 * @jest-environment jsdom
 *
 * Tests for the Markdown Lint dialog. Exercises the real dialog DOM in jsdom
 * with the editor adapters passed as fakes, following the ModalManager-backed
 * pattern used by ai-slop-dialog.test.js.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager for the dialog
window.Lucide = { createIcons: jest.fn() };

const { lintMarkdown, applyLintFix, LINT_RULES } = require('../src/markdown/lint');
const {
  showLintDialog,
  closeLintDialog,
  isLintDialogOpen,
} = require('../src/renderer/lint-dialog');

const DOC_MULTI = `# Title \n\n${'a'.repeat(130)}\n\n\`\`\`js\nconst x = 1;\n`;
const DOC_FIXABLE = '# Title \n\nBody';
const DOC_CLEAN = '# Title\n\nBody\n';
const DOC_NO_FIX = '```js\nconst x = 1;\n';
const CLEAN_MESSAGE = 'No Markdown issues found — this document looks clean.';

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

function baseDeps(overrides = {}) {
  return {
    getMarkdown: jest.fn(() => DOC_MULTI),
    onJump: jest.fn(),
    onReplaceDocument: jest.fn(),
    copyText: jest.fn(() => Promise.resolve()),
    notify: jest.fn(),
    ...overrides,
  };
}

function dialogEl() {
  return document.getElementById('lint-dialog');
}

function isOpen() {
  return Boolean(dialogEl() && dialogEl().classList.contains('open'));
}

function findingRows() {
  return Array.from(document.querySelectorAll('#lint-findings .lint-finding'));
}

function fixButtons() {
  return Array.from(document.querySelectorAll('#lint-findings .lint-fix-btn'));
}

function statusEl() {
  return document.getElementById('lint-status');
}

function statusText() {
  return statusEl().textContent;
}

function statusHidden() {
  return statusEl().classList.contains('hidden');
}

function clickButton(id) {
  document.getElementById(id).click();
}

describe('Markdown Lint dialog', () => {
  afterEach(() => {
    closeLintDialog();
  });

  it('opens and renders title, close icon, summary pills, stats and finding rows', () => {
    const deps = baseDeps();
    showLintDialog(deps);

    expect(isOpen()).toBe(true);
    expect(isLintDialogOpen()).toBe(true);
    expect(dialogEl().classList.contains('hidden')).toBe(false);
    expect(document.querySelectorAll('#lint-dialog')).toHaveLength(1);
    expect(dialogEl().querySelector('.modal-content.large')).not.toBeNull();
    expect(document.getElementById('lint-title').textContent).toBe('Markdown Lint');
    expect(document.querySelector('#lint-dialog .modal-close i[data-lucide="x"]')).not.toBeNull();

    const result = lintMarkdown(DOC_MULTI);
    expect(document.getElementById('lint-count-errors').textContent).toBe('Errors: 1');
    expect(document.getElementById('lint-count-warnings').textContent).toBe('Warnings: 1');
    expect(document.getElementById('lint-count-info').textContent).toBe('Info: 1');
    expect(document.getElementById('lint-stats').textContent).toBe('3 issues in 3 rules');

    const rows = findingRows();
    expect(rows).toHaveLength(result.issues.length);
    expect(rows[0].querySelector('.lint-pill--warning').textContent).toBe('warning');
    expect(rows[0].querySelector('.lint-rule').textContent).toBe(
      LINT_RULES[result.issues[0].rule].title
    );
    expect(rows[0].querySelector('.lint-location').textContent).toBe(
      `${result.issues[0].line}:${result.issues[0].column}`
    );
    expect(rows[0].querySelector('.lint-message').textContent).toBe(result.issues[0].message);
    expect(rows[0].getAttribute('role')).toBe('button');
    expect(rows[0].getAttribute('tabindex')).toBe('0');

    expect(rows[2].querySelector('.lint-pill--error').textContent).toBe('error');
    expect(document.getElementById('lint-fix-all').disabled).toBe(false);
    expect(rows[0].querySelector('.lint-fix-btn')).not.toBeNull();
    expect(rows[1].querySelector('.lint-fix-btn')).toBeNull();
    expect(statusHidden()).toBe(true);
  });

  it('calls onJump with the issue and closes when a row is clicked', () => {
    const deps = baseDeps();
    showLintDialog(deps);
    const expected = lintMarkdown(DOC_MULTI).issues[0];

    findingRows()[0].click();

    expect(deps.onJump).toHaveBeenCalledTimes(1);
    expect(deps.onJump).toHaveBeenCalledWith(expected);
    expect(isLintDialogOpen()).toBe(false);
    expect(isOpen()).toBe(false);
    expect(dialogEl().classList.contains('hidden')).toBe(true);
    expect(deps.onReplaceDocument).not.toHaveBeenCalled();
  });

  it('activates issues with Enter and Space on a focused row', () => {
    const deps = baseDeps();
    const result = lintMarkdown(DOC_MULTI);
    showLintDialog(deps);

    findingRows()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(deps.onJump).toHaveBeenCalledWith(result.issues[1]);
    expect(isOpen()).toBe(false);

    showLintDialog(deps);
    findingRows()[2].dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(deps.onJump).toHaveBeenLastCalledWith(result.issues[2]);
    expect(isOpen()).toBe(false);
  });

  it('applies a single fix, re-lints, and does not jump when Fix is clicked', () => {
    let doc = DOC_FIXABLE;
    const onReplaceDocument = jest.fn((text) => {
      doc = text;
    });
    const deps = baseDeps({
      getMarkdown: jest.fn(() => doc),
      onReplaceDocument,
    });
    showLintDialog(deps);
    expect(findingRows()).toHaveLength(2);

    const fixBtn = findingRows()[0].querySelector('.lint-fix-btn');
    fixBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(deps.onJump).not.toHaveBeenCalled();

    fixBtn.click();

    const expectedText = applyLintFix(DOC_FIXABLE, lintMarkdown(DOC_FIXABLE).issues[0]);
    expect(onReplaceDocument).toHaveBeenCalledTimes(1);
    expect(onReplaceDocument).toHaveBeenCalledWith(expectedText);
    expect(deps.onJump).not.toHaveBeenCalled();
    expect(isLintDialogOpen()).toBe(true);
    expect(findingRows()).toHaveLength(1);
    expect(findingRows()[0].dataset.rule).toBe('MD012-no-trailing-newline');
    expect(statusText()).toBe('Applied fix.');
    expect(statusHidden()).toBe(false);
  });

  it('applies a single fix when onReplaceDocument resolves asynchronously', async () => {
    const onReplaceDocument = jest.fn(() => Promise.resolve());
    const deps = baseDeps({
      getMarkdown: jest.fn(() => DOC_FIXABLE),
      onReplaceDocument,
    });
    showLintDialog(deps);

    findingRows()[0].querySelector('.lint-fix-btn').click();
    expect(onReplaceDocument).toHaveBeenCalledTimes(1);
    expect(findingRows()[0].querySelector('.lint-fix-btn').disabled).toBe(true);

    await flush();

    expect(isLintDialogOpen()).toBe(true);
    expect(findingRows()).toHaveLength(1);
    expect(findingRows()[0].dataset.rule).toBe('MD012-no-trailing-newline');
    expect(statusText()).toBe('Applied fix.');
    expect(document.getElementById('lint-fix-all').disabled).toBe(false);
  });

  it('Fix all applies every fix in descending offset order and re-lints', () => {
    let doc = DOC_FIXABLE;
    const onReplaceDocument = jest.fn((text) => {
      doc = text;
    });
    const deps = baseDeps({
      getMarkdown: jest.fn(() => doc),
      onReplaceDocument,
    });
    showLintDialog(deps);
    expect(findingRows()).toHaveLength(2);

    clickButton('lint-fix-all');

    expect(onReplaceDocument).toHaveBeenCalledTimes(1);
    expect(onReplaceDocument).toHaveBeenCalledWith('# Title\n\nBody\n');
    expect(deps.onJump).not.toHaveBeenCalled();
    expect(findingRows()).toHaveLength(0);
    expect(document.getElementById('lint-findings').textContent).toBe(CLEAN_MESSAGE);
    expect(document.getElementById('lint-stats').textContent).toBe('0 issues in 0 rules');
    expect(document.getElementById('lint-fix-all').disabled).toBe(true);
    expect(statusText()).toBe('Applied 2 fixes.');
    expect(isLintDialogOpen()).toBe(true);
  });

  it('disables Fix all and renders no Fix buttons when no issue is fixable', () => {
    const deps = baseDeps({ getMarkdown: jest.fn(() => DOC_NO_FIX) });
    showLintDialog(deps);

    expect(findingRows()).toHaveLength(1);
    expect(findingRows()[0].dataset.rule).toBe('MD003-unclosed-code-fence');
    expect(fixButtons()).toHaveLength(0);
    expect(document.getElementById('lint-fix-all').disabled).toBe(true);
    expect(document.getElementById('lint-stats').textContent).toBe('1 issue in 1 rule');
  });

  it('re-reads the document and refreshes findings on Re-check', () => {
    let doc = DOC_FIXABLE;
    const deps = baseDeps({ getMarkdown: jest.fn(() => doc) });
    showLintDialog(deps);
    expect(findingRows()).toHaveLength(2);

    doc = DOC_CLEAN;
    const readsBefore = deps.getMarkdown.mock.calls.length;
    clickButton('lint-recheck');

    expect(deps.getMarkdown).toHaveBeenCalledTimes(readsBefore + 1);
    expect(findingRows()).toHaveLength(0);
    expect(document.getElementById('lint-findings').textContent).toBe(CLEAN_MESSAGE);
    expect(document.getElementById('lint-stats').textContent).toBe('0 issues in 0 rules');
    expect(document.getElementById('lint-fix-all').disabled).toBe(true);
    expect(statusHidden()).toBe(true);
  });

  it('copies the formatted report and shows a success status', async () => {
    const deps = baseDeps();
    showLintDialog(deps);

    clickButton('lint-copy');
    await flush();

    expect(deps.copyText).toHaveBeenCalledTimes(1);
    const report = deps.copyText.mock.calls[0][0];
    const result = lintMarkdown(DOC_MULTI);
    const lines = report.split('\n');
    expect(lines[0]).toBe('Markdown Lint Report');
    expect(lines[1]).toBe('Errors: 1 · Warnings: 1 · Info: 1 · Total: 3');
    expect(lines).toHaveLength(2 + result.issues.length);
    result.issues.forEach((issue, index) => {
      expect(lines[index + 2]).toBe(
        `L${issue.line}:${issue.column} [${issue.severity}] ${issue.rule}: ${issue.message}`
      );
    });
    expect(statusText()).toBe('Report copied to clipboard.');
    expect(statusHidden()).toBe(false);
  });

  it('keeps the dialog usable when copying the report fails', async () => {
    const deps = baseDeps({
      copyText: jest.fn(() => Promise.reject(new Error('clipboard denied'))),
    });
    showLintDialog(deps);

    clickButton('lint-copy');
    await flush();

    expect(statusText()).toBe('clipboard denied');
    expect(statusHidden()).toBe(false);
    expect(isLintDialogOpen()).toBe(true);
  });

  it('shows the clean empty state when there are no issues', () => {
    const deps = baseDeps({ getMarkdown: jest.fn(() => DOC_CLEAN) });
    showLintDialog(deps);

    expect(findingRows()).toHaveLength(0);
    expect(fixButtons()).toHaveLength(0);
    expect(document.getElementById('lint-findings').textContent).toBe(CLEAN_MESSAGE);
    expect(document.getElementById('lint-stats').textContent).toBe('0 issues in 0 rules');
    expect(document.getElementById('lint-count-errors').textContent).toBe('Errors: 0');
    expect(document.getElementById('lint-count-warnings').textContent).toBe('Warnings: 0');
    expect(document.getElementById('lint-count-info').textContent).toBe('Info: 0');
    expect(document.getElementById('lint-fix-all').disabled).toBe(true);
  });

  it('shows a sanitized error and stays open when an async jump rejects', async () => {
    const deps = baseDeps({
      onJump: jest.fn(() => Promise.reject(new Error('jump\n  failed'))),
    });
    showLintDialog(deps);

    findingRows()[0].click();
    await flush();

    expect(deps.onJump).toHaveBeenCalledTimes(1);
    expect(isLintDialogOpen()).toBe(true);
    expect(isOpen()).toBe(true);
    expect(statusHidden()).toBe(false);
    expect(statusText()).toBe('jump failed');
  });

  it('closes once an asynchronous jump resolves', async () => {
    let resolveJump;
    const deps = baseDeps({
      onJump: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveJump = resolve;
          })
      ),
    });
    showLintDialog(deps);

    findingRows()[0].click();
    expect(isOpen()).toBe(true);
    expect(isLintDialogOpen()).toBe(true);

    resolveJump();
    await flush();

    expect(isLintDialogOpen()).toBe(false);
    expect(isOpen()).toBe(false);
    expect(dialogEl().classList.contains('hidden')).toBe(true);
  });

  it('ignores a late jump rejection after the dialog closes', async () => {
    let rejectJump;
    const deps = baseDeps({
      onJump: jest.fn(
        () =>
          new Promise((_, reject) => {
            rejectJump = reject;
          })
      ),
    });
    showLintDialog(deps);

    findingRows()[0].click();
    closeLintDialog();
    rejectJump(new Error('late failure'));
    await flush();

    expect(isLintDialogOpen()).toBe(false);
    expect(statusHidden()).toBe(true);
    expect(statusText()).toBe('');
  });

  it('shows a sanitized error when replacing the document throws synchronously', () => {
    const deps = baseDeps({
      getMarkdown: jest.fn(() => DOC_FIXABLE),
      onReplaceDocument: jest.fn(() => {
        throw new Error('replace\r\n  failed');
      }),
    });
    showLintDialog(deps);

    findingRows()[0].querySelector('.lint-fix-btn').click();

    expect(statusText()).toBe('replace failed');
    expect(statusHidden()).toBe(false);
    expect(isLintDialogOpen()).toBe(true);
    expect(findingRows()).toHaveLength(2);
  });

  it('shows an error and truncates it to 300 chars when replacing rejects', async () => {
    const longMessage = `replace failed ${'x'.repeat(500)}`;
    const deps = baseDeps({
      getMarkdown: jest.fn(() => DOC_FIXABLE),
      onReplaceDocument: jest.fn(() => Promise.reject(new Error(longMessage))),
    });
    showLintDialog(deps);

    findingRows()[0].querySelector('.lint-fix-btn').click();
    await flush();

    expect(isLintDialogOpen()).toBe(true);
    expect(statusHidden()).toBe(false);
    expect(statusText()).toHaveLength(300);
    expect(statusText().startsWith('replace failed xxx')).toBe(true);
    expect(findingRows()).toHaveLength(2);
    expect(document.getElementById('lint-fix-all').disabled).toBe(false);
    expect(findingRows()[0].querySelector('.lint-fix-btn').disabled).toBe(false);
  });

  it('ignores a fix result that resolves after the dialog closes', async () => {
    let resolveReplace;
    const onReplaceDocument = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveReplace = resolve;
        })
    );
    const deps = baseDeps({
      getMarkdown: jest.fn(() => DOC_FIXABLE),
      onReplaceDocument,
    });
    showLintDialog(deps);

    findingRows()[0].querySelector('.lint-fix-btn').click();
    expect(onReplaceDocument).toHaveBeenCalledTimes(1);
    expect(document.getElementById('lint-fix-all').disabled).toBe(true);
    expect(document.getElementById('lint-copy').disabled).toBe(true);

    closeLintDialog();
    expect(isLintDialogOpen()).toBe(false);

    resolveReplace();
    await flush();

    expect(isLintDialogOpen()).toBe(false);
    expect(isOpen()).toBe(false);
    expect(statusHidden()).toBe(true);
    expect(statusText()).toBe('');

    const nextDeps = baseDeps({ getMarkdown: jest.fn(() => DOC_CLEAN) });
    showLintDialog(nextDeps);
    expect(findingRows()).toHaveLength(0);
    expect(document.getElementById('lint-findings').textContent).toBe(CLEAN_MESSAGE);
  });

  it('closes and resets state on Escape, then reopens cleanly in the same modal', async () => {
    const deps = baseDeps({ getMarkdown: jest.fn(() => DOC_FIXABLE) });
    showLintDialog(deps);
    clickButton('lint-copy');
    await flush();
    expect(statusText()).toBe('Report copied to clipboard.');
    expect(findingRows()).toHaveLength(2);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(isLintDialogOpen()).toBe(false);
    expect(isOpen()).toBe(false);
    expect(dialogEl().classList.contains('hidden')).toBe(true);
    expect(findingRows()).toHaveLength(0);
    expect(statusHidden()).toBe(true);

    const nextDeps = baseDeps({ getMarkdown: jest.fn(() => DOC_CLEAN) });
    showLintDialog(nextDeps);

    expect(isLintDialogOpen()).toBe(true);
    expect(isOpen()).toBe(true);
    expect(document.querySelectorAll('#lint-dialog')).toHaveLength(1);
    expect(findingRows()).toHaveLength(0);
    expect(document.getElementById('lint-findings').textContent).toBe(CLEAN_MESSAGE);
    expect(document.getElementById('lint-stats').textContent).toBe('0 issues in 0 rules');
    expect(statusHidden()).toBe(true);
    expect(statusText()).toBe('');
    expect(nextDeps.getMarkdown).toHaveBeenCalledTimes(1);
  });

  it('forwards status messages to the optional notify adapter', async () => {
    const deps = baseDeps();
    showLintDialog(deps);

    clickButton('lint-copy');
    await flush();

    expect(deps.notify).toHaveBeenCalledWith('Report copied to clipboard.', 'success');
  });

  it('normalizes missing deps safely', async () => {
    showLintDialog();

    expect(isLintDialogOpen()).toBe(true);
    expect(findingRows()).toHaveLength(0);
    expect(document.getElementById('lint-findings').textContent).toBe(CLEAN_MESSAGE);

    clickButton('lint-recheck');
    clickButton('lint-copy');
    await flush();

    expect(isLintDialogOpen()).toBe(true);
    expect(statusText()).toBe('Report copied to clipboard.');
  });
});

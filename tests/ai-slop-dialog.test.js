/**
 * @jest-environment jsdom
 *
 * Tests for the AI Slop Checker dialog. Exercises the real dialog DOM in jsdom
 * with the editor/provider adapters passed as fakes, following the
 * ModalManager-backed pattern used by document-compare-dialog.test.js.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager for the dialog
window.Lucide = { createIcons: jest.fn() };

const {
  analyzeText,
  formatReport,
  buildRewriteSystemPrompt,
  buildRewriteUserPrompt,
} = require('../src/ai-slop/AiSlop');
const { showAiSlopDialog } = require('../src/renderer/ai-slop-dialog');

const SLOPPY = 'We delve into the numbers and unlock a seamless, cutting-edge workflow.';
const CLEAN = 'The crew poured the slab at 06:30 and checked the slump twice before noon.';
const CLEAN_MESSAGE = 'No AI slop patterns found — this reads like a practitioner wrote it.';
const UNAVAILABLE_HINT =
  'Offline analysis works without AI. AI rewrite needs a configured provider — set it up in AI Chat → Setup.';

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

function baseDeps(overrides = {}) {
  return {
    getMarkdown: jest.fn(() => SLOPPY),
    onJump: jest.fn(),
    onReplaceDocument: jest.fn(),
    onInsertAtCursor: jest.fn(),
    aiStatus: jest.fn(() => Promise.resolve({ configured: false })),
    aiComplete: jest.fn(() => Promise.resolve({ content: CLEAN })),
    copyText: jest.fn(() => Promise.resolve()),
    ...overrides,
  };
}

function configuredDeps(overrides = {}) {
  return baseDeps({
    aiStatus: jest.fn(() =>
      Promise.resolve({ configured: true, provider: 'OpenAI', model: 'gpt-4o' })
    ),
    ...overrides,
  });
}

function dialogEl() {
  return document.getElementById('ai-slop-dialog');
}

function isOpen() {
  return Boolean(dialogEl() && dialogEl().classList.contains('open'));
}

function findingRows() {
  return Array.from(document.querySelectorAll('#ai-slop-findings .ai-slop-finding'));
}

function statusEl() {
  return document.getElementById('ai-slop-status');
}

function statusText() {
  return statusEl().textContent;
}

function statusHidden() {
  return statusEl().classList.contains('hidden');
}

function previewHidden() {
  return document.getElementById('ai-slop-preview').classList.contains('hidden');
}

function clickButton(id) {
  document.getElementById(id).click();
}

describe('AI Slop Checker dialog', () => {
  afterEach(() => {
    const closeBtn = document.querySelector('#ai-slop-dialog .modal-close');
    if (closeBtn) closeBtn.click();
  });

  it('renders title, score, summary, finding rows, and provider status for sloppy prose', async () => {
    const deps = configuredDeps();
    showAiSlopDialog(deps);
    await flush();

    expect(isOpen()).toBe(true);
    expect(document.getElementById('ai-slop-title').textContent).toBe('AI Slop Checker');
    expect(
      document.querySelector('#ai-slop-dialog .modal-close i[data-lucide="x"]')
    ).not.toBeNull();

    const analysis = analyzeText(SLOPPY);
    expect(document.getElementById('ai-slop-score').textContent).toBe(
      `Score ${analysis.score}/100`
    );
    expect(document.getElementById('ai-slop-warnings').textContent).toBe(
      `Warnings: ${analysis.summary.warning}`
    );
    expect(document.getElementById('ai-slop-info').textContent).toBe(
      `Info: ${analysis.summary.info}`
    );

    const stats = document.getElementById('ai-slop-stats').textContent;
    expect(stats).toContain(`${analysis.stats.words} words`);
    expect(stats).toContain(`${analysis.stats.emDashPer300Words} em-dashes per 300 words`);
    expect(stats).toContain(`${analysis.stats.paragraphs} paragraphs`);

    const rows = findingRows();
    expect(rows).toHaveLength(analysis.findings.length);
    const first = analysis.findings[0];
    expect(rows[0].textContent).toContain(first.rule);
    expect(rows[0].textContent).toContain(`${first.line}:${first.column}`);
    expect(rows[0].textContent).toContain(first.match);
    expect(rows[0].textContent).toContain(first.message);
    expect(rows[0].textContent).toContain(first.suggestion);
    expect(rows[0].querySelector('.ai-slop-pill').textContent).toBe(first.severity);
    expect(rows[0].querySelector('code').textContent).toBe(first.match);
    expect(rows[0].getAttribute('role')).toBe('button');
    expect(rows[0].getAttribute('tabindex')).toBe('0');

    expect(document.getElementById('ai-slop-provider-hint').textContent).toBe(
      'AI rewrite: configured (OpenAI · gpt-4o) · offline analysis always runs'
    );
    expect(document.getElementById('ai-slop-rewrite').disabled).toBe(false);
  });

  it('calls onJump with the finding and closes when a finding is clicked', async () => {
    const deps = baseDeps();
    showAiSlopDialog(deps);
    await flush();

    const expected = analyzeText(SLOPPY).findings[0];
    findingRows()[0].click();
    await flush();

    expect(deps.onJump).toHaveBeenCalledTimes(1);
    expect(deps.onJump).toHaveBeenCalledWith(expected);
    expect(isOpen()).toBe(false);
    expect(statusHidden()).toBe(true);
  });

  it('activates a finding with Enter and Space keyboards', async () => {
    const deps = baseDeps();
    showAiSlopDialog(deps);
    await flush();

    const findings = analyzeText(SLOPPY).findings;
    findingRows()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(deps.onJump).toHaveBeenCalledWith(findings[1]);
    expect(isOpen()).toBe(false);

    showAiSlopDialog(deps);
    await flush();
    findingRows()[2].dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(deps.onJump).toHaveBeenCalledWith(findings[2]);
    expect(isOpen()).toBe(false);
  });

  it('shows the clean empty state and a perfect score for clean prose', async () => {
    const deps = baseDeps({ getMarkdown: jest.fn(() => CLEAN) });
    showAiSlopDialog(deps);
    await flush();

    expect(document.getElementById('ai-slop-score').textContent).toBe('Score 100/100');
    expect(document.getElementById('ai-slop-warnings').textContent).toBe('Warnings: 0');
    expect(document.getElementById('ai-slop-info').textContent).toBe('Info: 0');
    expect(findingRows()).toHaveLength(0);
    expect(document.querySelector('#ai-slop-findings .ai-slop-empty')).not.toBeNull();
    expect(document.getElementById('ai-slop-findings').textContent).toBe(CLEAN_MESSAGE);
  });

  it('re-reads the document on Re-check and hides the preview and status', async () => {
    let doc = SLOPPY;
    const deps = configuredDeps({ getMarkdown: jest.fn(() => doc) });
    showAiSlopDialog(deps);
    await flush();
    expect(findingRows().length).toBeGreaterThan(0);

    clickButton('ai-slop-rewrite');
    await flush();
    expect(previewHidden()).toBe(false);
    expect(statusText()).toBe('AI rewrite ready — review before applying.');

    doc = CLEAN;
    const readsBeforeRecheck = deps.getMarkdown.mock.calls.length;
    clickButton('ai-slop-recheck');

    expect(deps.getMarkdown).toHaveBeenCalledTimes(readsBeforeRecheck + 1);
    expect(document.getElementById('ai-slop-score').textContent).toBe('Score 100/100');
    expect(findingRows()).toHaveLength(0);
    expect(document.getElementById('ai-slop-findings').textContent).toBe(CLEAN_MESSAGE);
    expect(previewHidden()).toBe(true);
    expect(statusHidden()).toBe(true);
  });

  it('copies the formatted report and shows a success status', async () => {
    const deps = baseDeps();
    showAiSlopDialog(deps);
    await flush();

    clickButton('ai-slop-copy');
    await flush();

    expect(deps.copyText).toHaveBeenCalledTimes(1);
    const report = deps.copyText.mock.calls[0][0];
    expect(report).toBe(formatReport(analyzeText(SLOPPY)));
    expect(report).toContain('1:4');
    expect(report).toContain('vocabulary-delve');
    expect(statusText()).toBe('Report copied to clipboard.');
    expect(statusHidden()).toBe(false);
  });

  it('keeps the dialog usable when copying the report fails', async () => {
    const deps = baseDeps({
      copyText: jest.fn(() => Promise.reject(new Error('clipboard denied'))),
    });
    showAiSlopDialog(deps);
    await flush();

    clickButton('ai-slop-copy');
    await flush();

    expect(statusText()).toBe('clipboard denied');
    expect(statusHidden()).toBe(false);
    expect(isOpen()).toBe(true);
  });

  it('disables Rewrite with AI and shows a hint when the provider is unconfigured', async () => {
    const deps = baseDeps({ aiStatus: jest.fn(() => Promise.resolve({ configured: false })) });
    showAiSlopDialog(deps);
    await flush();

    expect(document.getElementById('ai-slop-rewrite').disabled).toBe(true);
    expect(document.getElementById('ai-slop-provider-hint').textContent).toBe(UNAVAILABLE_HINT);
  });

  it('treats a rejected AI status check as unconfigured', async () => {
    const deps = baseDeps({ aiStatus: jest.fn(() => Promise.reject(new Error('ipc failed'))) });
    showAiSlopDialog(deps);
    await flush();

    expect(document.getElementById('ai-slop-rewrite').disabled).toBe(true);
    expect(document.getElementById('ai-slop-provider-hint').textContent).toBe(UNAVAILABLE_HINT);
  });

  it('sends the rewrite prompts, previews the result, and replaces the document', async () => {
    let doc = SLOPPY;
    const onReplaceDocument = jest.fn((text) => {
      doc = text;
    });
    const deps = configuredDeps({
      getMarkdown: jest.fn(() => doc),
      onReplaceDocument,
      aiComplete: jest.fn(() => Promise.resolve({ content: CLEAN })),
    });
    showAiSlopDialog(deps);
    await flush();
    expect(document.getElementById('ai-slop-rewrite').disabled).toBe(false);

    clickButton('ai-slop-rewrite');
    expect(statusText()).toBe('Rewriting with AI…');
    expect(document.getElementById('ai-slop-recheck').disabled).toBe(true);
    expect(document.getElementById('ai-slop-copy').disabled).toBe(true);

    await flush();

    expect(deps.aiComplete).toHaveBeenCalledTimes(1);
    const request = deps.aiComplete.mock.calls[0][0];
    expect(request.system).toBe(buildRewriteSystemPrompt());
    expect(request.system).toContain('delve');
    expect(request.system).toContain('tapestry');
    expect(request.messages).toEqual([{ role: 'user', content: buildRewriteUserPrompt(SLOPPY) }]);
    expect(request.messages[0].content).toContain(SLOPPY);

    expect(previewHidden()).toBe(false);
    expect(document.getElementById('ai-slop-preview-text').value).toBe(CLEAN);
    expect(statusText()).toBe('AI rewrite ready — review before applying.');
    expect(document.getElementById('ai-slop-recheck').disabled).toBe(false);

    clickButton('ai-slop-replace');

    expect(onReplaceDocument).toHaveBeenCalledWith(CLEAN);
    expect(previewHidden()).toBe(true);
    expect(statusText()).toBe('Document updated (Ctrl+Z to undo).');
    expect(isOpen()).toBe(true);
    expect(document.getElementById('ai-slop-score').textContent).toBe('Score 100/100');
    expect(findingRows()).toHaveLength(0);
  });

  it('inserts the AI rewrite at the cursor and hides the preview', async () => {
    const deps = configuredDeps({
      aiComplete: jest.fn(() => Promise.resolve({ content: CLEAN })),
    });
    showAiSlopDialog(deps);
    await flush();

    clickButton('ai-slop-rewrite');
    await flush();
    clickButton('ai-slop-insert');

    expect(deps.onInsertAtCursor).toHaveBeenCalledWith(CLEAN);
    expect(previewHidden()).toBe(true);
    expect(statusText()).toBe('Inserted at cursor.');
  });

  it('discards the AI rewrite preview and clears the status', async () => {
    const deps = configuredDeps({
      aiComplete: jest.fn(() => Promise.resolve({ content: CLEAN })),
    });
    showAiSlopDialog(deps);
    await flush();

    clickButton('ai-slop-rewrite');
    await flush();
    expect(previewHidden()).toBe(false);

    clickButton('ai-slop-discard');

    expect(previewHidden()).toBe(true);
    expect(document.getElementById('ai-slop-preview-text').value).toBe('');
    expect(statusHidden()).toBe(true);
    expect(document.getElementById('ai-slop-score').textContent).toBe(
      `Score ${analyzeText(SLOPPY).score}/100`
    );
  });

  it('shows a sanitized provider error and stays usable', async () => {
    const deps = configuredDeps({
      aiComplete: jest.fn(() => Promise.resolve({ error: 'Provider\n  rejected the request' })),
    });
    showAiSlopDialog(deps);
    await flush();

    clickButton('ai-slop-rewrite');
    await flush();

    expect(statusText()).toBe('Provider rejected the request');
    expect(statusHidden()).toBe(false);
    expect(previewHidden()).toBe(true);
    expect(isOpen()).toBe(true);
    expect(document.getElementById('ai-slop-rewrite').disabled).toBe(false);
  });

  it('shows the thrown error message when the AI completion rejects', async () => {
    const deps = configuredDeps({
      aiComplete: jest.fn(() => Promise.reject(new Error('Network offline'))),
    });
    showAiSlopDialog(deps);
    await flush();

    clickButton('ai-slop-rewrite');
    await flush();

    expect(statusText()).toBe('Network offline');
    expect(statusHidden()).toBe(false);
    expect(previewHidden()).toBe(true);
    expect(isOpen()).toBe(true);
    expect(document.getElementById('ai-slop-rewrite').disabled).toBe(false);
  });

  it('refuses documents over 200 KB without calling the provider', async () => {
    const big = 'a'.repeat(200 * 1024 + 1);
    const deps = configuredDeps({ getMarkdown: jest.fn(() => big) });
    showAiSlopDialog(deps);
    await flush();

    clickButton('ai-slop-rewrite');
    await flush();

    expect(deps.aiComplete).not.toHaveBeenCalled();
    expect(statusText()).toBe('Document is too large for AI rewrite (over 200 KB).');
    expect(isOpen()).toBe(true);
  });

  it('resets state on Escape and reopening starts clean', async () => {
    const deps = configuredDeps({
      aiComplete: jest.fn(() => Promise.resolve({ content: CLEAN })),
    });
    showAiSlopDialog(deps);
    await flush();

    clickButton('ai-slop-rewrite');
    await flush();
    expect(previewHidden()).toBe(false);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(isOpen()).toBe(false);
    expect(previewHidden()).toBe(true);
    expect(statusHidden()).toBe(true);

    const nextDeps = baseDeps({ getMarkdown: jest.fn(() => CLEAN) });
    showAiSlopDialog(nextDeps);
    await flush();

    expect(isOpen()).toBe(true);
    expect(previewHidden()).toBe(true);
    expect(statusHidden()).toBe(true);
    expect(document.getElementById('ai-slop-score').textContent).toBe('Score 100/100');
    expect(nextDeps.aiStatus).toHaveBeenCalledTimes(1);
  });

  it('ignores a rewrite result that resolves after the dialog closes', async () => {
    let resolveRewrite;
    const aiComplete = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveRewrite = resolve;
        })
    );
    const deps = configuredDeps({ aiComplete });
    showAiSlopDialog(deps);
    await flush();

    clickButton('ai-slop-rewrite');
    expect(statusText()).toBe('Rewriting with AI…');

    document.querySelector('#ai-slop-dialog .modal-close').click();
    expect(isOpen()).toBe(false);

    resolveRewrite({ content: CLEAN });
    await flush();

    const nextDeps = configuredDeps({ getMarkdown: jest.fn(() => SLOPPY) });
    showAiSlopDialog(nextDeps);
    await flush();

    expect(isOpen()).toBe(true);
    expect(previewHidden()).toBe(true);
    expect(statusHidden()).toBe(true);
    expect(document.getElementById('ai-slop-preview-text').value).toBe('');
  });

  it('offers offline cleanup without any configured AI provider', async () => {
    const deps = baseDeps({ getMarkdown: jest.fn(() => SLOPPY) });
    showAiSlopDialog(deps);
    await flush();

    expect(document.getElementById('ai-slop-rewrite').disabled).toBe(true);
    const offlineBtn = document.getElementById('ai-slop-offline-fix');
    expect(offlineBtn).not.toBeNull();
    expect(offlineBtn.disabled).toBe(false);

    offlineBtn.click();
    await flush();

    expect(previewHidden()).toBe(false);
    const previewText = document.getElementById('ai-slop-preview-text').value;
    expect(previewText).not.toBe(SLOPPY);
    expect(statusText()).toMatch(/no AI used/i);
    expect(document.getElementById('ai-slop-replace').disabled).toBe(false);
  });

  it('reports when no high-confidence offline fixes are available', async () => {
    const cleanDeps = baseDeps({ getMarkdown: jest.fn(() => CLEAN) });
    showAiSlopDialog(cleanDeps);
    await flush();
    document.getElementById('ai-slop-offline-fix').click();
    await flush();
    expect(previewHidden()).toBe(true);
    expect(statusText()).toMatch(/No high-confidence offline fixes/i);
  });

  it('replaces offline preview into the document when user confirms', async () => {
    let doc = SLOPPY;
    const deps = baseDeps({
      getMarkdown: jest.fn(() => doc),
      onReplaceDocument: jest.fn((text) => {
        doc = text;
      }),
    });
    showAiSlopDialog(deps);
    await flush();
    document.getElementById('ai-slop-offline-fix').click();
    await flush();
    document.getElementById('ai-slop-replace').click();
    await flush();
    expect(deps.onReplaceDocument).toHaveBeenCalledTimes(1);
    expect(doc).not.toBe(SLOPPY);
    expect(doc.toLowerCase()).not.toContain('leverage');
  });

  it('strips an outer markdown code fence from AI rewrite output', async () => {
    const deps = configuredDeps({
      aiComplete: jest.fn(() =>
        Promise.resolve({ content: '```markdown\n# Clean\n\nPlain text.\n```' })
      ),
    });
    showAiSlopDialog(deps);
    await flush();
    clickButton('ai-slop-rewrite');
    await flush();
    expect(document.getElementById('ai-slop-preview-text').value).toBe('# Clean\n\nPlain text.');
  });
});

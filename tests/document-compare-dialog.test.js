/**
 * Tests for the Document Compare dialog (local two-file diff and git-HEAD diff).
 * Exercises the real dialog DOM in jsdom with the electron IPC surface mocked,
 * following the jest.mock('electron') pattern in monospace-font-config.test.js.
 */

jest.mock('electron', () => ({
  ipcRenderer: {
    invoke: jest.fn(),
    send: jest.fn(),
    on: jest.fn(),
    once: jest.fn(),
    removeAllListeners: jest.fn(),
  },
}));

require('../src/utils/ModalManager'); // sets window.ModalManager for the dialog
const { ipcRenderer } = require('electron');
const { showDocumentCompareDialog } = require('../src/renderer/document-compare-dialog');

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

function openDialog(filePath = null) {
  showDocumentCompareDialog({ filePath });
}

function clickCompare() {
  document.getElementById('document-compare-run').click();
}

function resultRows() {
  return Array.from(document.querySelectorAll('#compare-result .diff-row'));
}

function statusText() {
  return document.getElementById('compare-status-message').textContent;
}

describe('Document Compare dialog', () => {
  beforeEach(() => {
    ipcRenderer.invoke.mockReset();
    openDialog('/notes/report.md');
  });

  describe('local two-file mode', () => {
    it('renders added, removed, and unchanged rows from the line diff', async () => {
      ipcRenderer.invoke.mockImplementation((channel, filePath) => {
        if (channel !== 'read-file') return {};
        if (filePath === '/notes/old.md') return '# Title\nold line\nshared tail';
        if (filePath === '/notes/new.md') return '# Title\nnew line\nshared tail';
        throw new Error(`unexpected path ${filePath}`);
      });
      document.getElementById('compare-file-a-input').value = '/notes/old.md';
      document.getElementById('compare-file-b-input').value = '/notes/new.md';

      clickCompare();
      await flush();

      const rows = resultRows();
      expect(rows).toHaveLength(4);
      expect(rows[0].className).toBe('diff-row diff-context');
      expect(rows[1].className).toBe('diff-row diff-removed');
      expect(rows[1].textContent).toContain('old line');
      expect(rows[2].className).toBe('diff-row diff-added');
      expect(rows[2].textContent).toContain('new line');
      expect(rows[3].className).toBe('diff-row diff-context');
      expect(statusText()).toBe('1 line(s) added, 1 line(s) removed.');
    });

    it('reports identical files without rendering a diff view', async () => {
      ipcRenderer.invoke.mockImplementation(() => 'same\ncontent');
      document.getElementById('compare-file-a-input').value = '/a.md';
      document.getElementById('compare-file-b-input').value = '/b.md';

      clickCompare();
      await flush();

      expect(statusText()).toBe('Files are identical.');
      expect(document.getElementById('compare-result').classList.contains('hidden')).toBe(true);
    });

    it('warns when one of the two files has not been chosen', async () => {
      document.getElementById('compare-file-a-input').value = '/a.md';
      document.getElementById('compare-file-b-input').value = '';

      clickCompare();
      await flush();

      expect(statusText()).toBe('Choose both files to compare.');
      expect(ipcRenderer.invoke).not.toHaveBeenCalledWith('read-file', expect.anything());
    });

    it('shows a warning when a file cannot be read', async () => {
      ipcRenderer.invoke.mockRejectedValue(new Error('Invalid file path'));
      document.getElementById('compare-file-a-input').value = '/a.md';
      document.getElementById('compare-file-b-input').value = '/b.md';

      clickCompare();
      await flush();

      expect(statusText()).toContain('Error reading file');
    });

    it('clears status and result when closed through the modal close button', async () => {
      ipcRenderer.invoke.mockImplementation(() => 'same\ncontent');
      document.getElementById('compare-file-a-input').value = '/a.md';
      document.getElementById('compare-file-b-input').value = '/b.md';
      clickCompare();
      await flush();
      expect(statusText()).toBe('Files are identical.');

      document.querySelector('#document-compare-dialog .modal-close').click();

      expect(statusText()).toBe('');
      expect(document.getElementById('compare-status-message').classList.contains('hidden')).toBe(
        true
      );
      expect(document.getElementById('compare-result').classList.contains('hidden')).toBe(true);
    });
  });

  describe('structured document review mode', () => {
    function selectReviewMode() {
      const modeSelect = document.getElementById('compare-mode-select');
      modeSelect.value = 'review';
      modeSelect.dispatchEvent(new Event('change'));
    }

    const reviewResult = {
      success: true,
      identical: false,
      files: {
        a: { name: 'old.docx', kind: 'docx', words: 100 },
        b: { name: 'new.pdf', kind: 'pdf', words: 120, pages: 3 },
      },
      summary: {
        headings: { added: 0, removed: 0, changed: 1 },
        paragraphs: { added: 1, removed: 0, changed: 1, moved: 0 },
        tables: { added: 0, removed: 0, changed: 1, cellsChanged: 1 },
        movedSections: 1,
        totalChanges: 4,
      },
      metadataChanges: [{ label: 'Page count', oldValue: '2', newValue: '3' }],
      headings: [
        { id: 'chg-1', type: 'changed', kind: 'heading', oldText: 'Old Heading', newText: 'New Heading', oldLevel: 2, newLevel: 2, oldLine: 5, newLine: 5 },
      ],
      moved: [],
      paragraphs: [
        { id: 'chg-2', type: 'added', kind: 'paragraph', newText: 'Added paragraph.', newLine: 9 },
      ],
      tables: [
        {
          id: 'chg-3',
          type: 'changed',
          kind: 'table',
          oldText: 'old table',
          newText: 'new table',
          oldLine: 12,
          newLine: 12,
          rowsAdded: 0,
          rowsRemoved: 0,
          rowsChanged: 1,
          cellChanges: [{ row: 2, column: 2, oldCell: '10', newCell: '12' }],
        },
      ],
      sectionsMoved: [{ heading: 'Scope', oldPosition: 2, newPosition: 3, fromLine: 4, toLine: 20 }],
    };

    it('auto-selects review mode when the current file is a DOCX/PDF', () => {
      showDocumentCompareDialog({ filePath: '/reports/review.docx' });
      expect(document.getElementById('compare-mode-select').value).toBe('review');
      showDocumentCompareDialog({ filePath: '/reports/review.md' });
      expect(document.getElementById('compare-mode-select').value).toBe('local');
    });

    it('renders summary, change cards and table cell changes', async () => {
      ipcRenderer.invoke.mockImplementation((channel) => {
        if (channel === 'git-status') return { current: 'master', files: [] };
        if (channel === 'compare-documents') return Promise.resolve(reviewResult);
        return {};
      });
      document.getElementById('compare-file-a-input').value = '/docs/old.docx';
      document.getElementById('compare-file-b-input').value = '/docs/new.pdf';
      selectReviewMode();
      clickCompare();
      await flush();

      expect(ipcRenderer.invoke).toHaveBeenCalledWith('compare-documents', {
        pathA: '/docs/old.docx',
        pathB: '/docs/new.pdf',
      });
      const resultEl = document.getElementById('compare-result');
      expect(resultEl.classList.contains('hidden')).toBe(false);
      expect(resultEl.querySelector('.review-summary').textContent).toContain('Page count: 2 → 3');
      expect(resultEl.querySelector('.review-summary').textContent).toContain('Scope');
      expect(resultEl.querySelectorAll('.review-change')).toHaveLength(3);
      expect(resultEl.textContent).toContain('Old Heading');
      expect(resultEl.textContent).toContain('Added paragraph.');
      expect(resultEl.querySelector('.review-cell-table').textContent).toContain('12');
      expect(statusText()).toMatch(/4 change\(s\) found/);
      expect(document.getElementById('compare-export-report').classList.contains('hidden')).toBe(false);
      expect(document.getElementById('compare-export-merged').classList.contains('hidden')).toBe(false);
    });

    it('toggles accept/reject decisions and exports a report with them', async () => {
      ipcRenderer.invoke.mockImplementation((channel, payload) => {
        if (channel === 'git-status') return { current: 'master', files: [] };
        if (channel === 'compare-documents') {
          if (payload && payload.includeReport) {
            return Promise.resolve({ ...reviewResult, reportMarkdown: '# Document Review Report\nWith decisions' });
          }
          return Promise.resolve(reviewResult);
        }
        if (channel === 'save-text-file') {
          return Promise.resolve({ canceled: false, path: '/docs/new-review-report.md' });
        }
        return {};
      });
      document.getElementById('compare-file-a-input').value = '/docs/old.docx';
      document.getElementById('compare-file-b-input').value = '/docs/new.pdf';
      selectReviewMode();
      clickCompare();
      await flush();

      const firstCard = document.querySelector('#compare-result .review-change');
      expect(firstCard.querySelector('.review-change-status').textContent).toBe('Pending');
      firstCard.querySelector('.review-decision[data-decision="accept"]').click();
      expect(firstCard.querySelector('.review-change-status').textContent).toBe('Accepted');
      expect(firstCard.classList.contains('is-accepted')).toBe(true);

      const secondCard = document.querySelectorAll('#compare-result .review-change')[1];
      secondCard.querySelector('.review-decision[data-decision="reject"]').click();
      expect(secondCard.querySelector('.review-change-status').textContent).toBe('Rejected');

      // Clicking the active decision again clears it.
      secondCard.querySelector('.review-decision[data-decision="reject"]').click();
      expect(secondCard.querySelector('.review-change-status').textContent).toBe('Pending');

      secondCard.querySelector('.review-decision[data-decision="reject"]').click();
      document.getElementById('compare-export-report').click();
      await flush();

      const compareCalls = ipcRenderer.invoke.mock.calls.filter(([channel]) => channel === 'compare-documents');
      expect(compareCalls[compareCalls.length - 1][1]).toEqual({
        pathA: '/docs/old.docx',
        pathB: '/docs/new.pdf',
        decisions: { 'chg-1': 'accept', 'chg-2': 'reject' },
        includeReport: true,
      });
      const saveCall = ipcRenderer.invoke.mock.calls.find(([channel]) => channel === 'save-text-file');
      expect(saveCall[1]).toMatchObject({
        content: '# Document Review Report\nWith decisions',
        defaultName: 'new-review-report.md',
      });
      expect(statusText()).toBe('Review report saved.');
    });

    it('saves a reviewed merged copy built from decisions', async () => {
      ipcRenderer.invoke.mockImplementation((channel, payload) => {
        if (channel === 'git-status') return { current: 'master', files: [] };
        if (channel === 'compare-documents') {
          if (payload && payload.decisions) {
            return Promise.resolve({ ...reviewResult, mergedMarkdown: 'Merged reviewed document\n' });
          }
          return Promise.resolve(reviewResult);
        }
        if (channel === 'save-text-file') return Promise.resolve({ canceled: false, path: '/docs/new-reviewed.md' });
        return {};
      });
      document.getElementById('compare-file-a-input').value = '/docs/old.docx';
      document.getElementById('compare-file-b-input').value = '/docs/new.pdf';
      selectReviewMode();
      clickCompare();
      await flush();

      document.querySelector('#compare-result .review-decision[data-decision="accept"]').click();
      document.getElementById('compare-export-merged').click();
      await flush();

      const saveCall = ipcRenderer.invoke.mock.calls.find(([channel]) => channel === 'save-text-file');
      expect(saveCall[1]).toMatchObject({
        content: 'Merged reviewed document\n',
        defaultName: 'new-reviewed.md',
      });
      expect(statusText()).toBe('Reviewed copy saved.');
    });

    it('shows comparison errors returned by the main process', async () => {
      ipcRenderer.invoke.mockImplementation((channel) => {
        if (channel === 'git-status') return { current: 'master', files: [] };
        if (channel === 'compare-documents') {
          return Promise.resolve({ success: false, error: 'Unsupported format for review compare: .exe' });
        }
        return {};
      });
      document.getElementById('compare-file-a-input').value = '/docs/a.exe';
      document.getElementById('compare-file-b-input').value = '/docs/b.pdf';
      selectReviewMode();
      clickCompare();
      await flush();
      expect(statusText()).toBe('Unsupported format for review compare: .exe');
      expect(document.getElementById('compare-result').classList.contains('hidden')).toBe(true);
    });
  });

  describe('git HEAD mode', () => {
    function selectGitMode() {
      const modeSelect = document.getElementById('compare-mode-select');
      modeSelect.value = 'git';
      modeSelect.dispatchEvent(new Event('change'));
    }

    it('renders git raw diff text verbatim, colored by leading character', async () => {
      ipcRenderer.invoke.mockImplementation((channel) => {
        if (channel === 'git-status') return { current: 'master', files: [] };
        if (channel === 'git-diff') {
          return 'diff --git a/report.md b/report.md\n@@ -1,2 +1,2 @@\n context\n-old line\n+new line';
        }
        return {};
      });
      await flush(); // git-status availability check
      selectGitMode();
      clickCompare();
      await flush();

      const rows = resultRows();
      expect(rows).toHaveLength(5);
      expect(rows[0].className).toBe('diff-row diff-context');
      expect(rows[1].className).toBe('diff-row diff-hunk');
      expect(rows[2].className).toBe('diff-row diff-context');
      expect(rows[3].className).toBe('diff-row diff-removed');
      expect(rows[3].textContent).toBe('-old line');
      expect(rows[4].className).toBe('diff-row diff-added');
      expect(rows[4].textContent).toBe('+new line');
      expect(ipcRenderer.invoke).toHaveBeenCalledWith('git-diff', {
        file: '/notes/report.md',
        againstHead: true,
      });
    });

    it('reports no differences when git returns an empty diff', async () => {
      ipcRenderer.invoke.mockImplementation((channel) => {
        if (channel === 'git-status') return { current: 'master', files: [] };
        if (channel === 'git-diff') return '';
        return {};
      });
      await flush();
      selectGitMode();
      clickCompare();
      await flush();

      expect(statusText()).toBe('No differences against HEAD.');
      expect(document.getElementById('compare-result').classList.contains('hidden')).toBe(true);
    });

    it('degrades to a disabled option with a hint outside a git repository', async () => {
      ipcRenderer.invoke.mockImplementation((channel) => {
        if (channel === 'git-status') return { error: 'Not a git repository' };
        return {};
      });
      openDialog('/plain/file.md');
      await flush();

      const gitOption = document.querySelector('#compare-mode-select option[value="git"]');
      expect(gitOption.disabled).toBe(true);
      const hint = document.getElementById('compare-git-hint');
      expect(hint.classList.contains('hidden')).toBe(false);
      expect(hint.textContent).toBe('Current file is not inside a git repository.');
      expect(ipcRenderer.invoke).not.toHaveBeenCalledWith('git-diff', expect.anything());
    });

    it('degrades to a disabled option with a hint when no file is open', async () => {
      openDialog(null);

      const gitOption = document.querySelector('#compare-mode-select option[value="git"]');
      expect(gitOption.disabled).toBe(true);
      const hint = document.getElementById('compare-git-hint');
      expect(hint.textContent).toContain('Open (or save) a file');
      expect(ipcRenderer.invoke).not.toHaveBeenCalledWith('git-diff', expect.anything());
    });
  });
});

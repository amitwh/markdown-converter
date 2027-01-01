/**
 * @jest-environment jsdom
 *
 * Tests for the v5 Office Preview dialog (CAMS2 modal built on ModalManager).
 * Follows the DOM/ModalManager harness pattern from publish-dialog.test.js.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager
window.Lucide = { createIcons: jest.fn() };

const fs = require('fs');
const path = require('path');

const {
  showOfficePreviewDialog,
  closeOfficePreviewDialog,
  isOfficePreviewDialogOpen,
} = require('../src/renderer/office-preview-dialog');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const DOCX_PATH = '/docs/Release Notes.docx';

const DOCX_RESULT = Object.freeze({
  success: true,
  type: 'docx',
  title: 'Release Notes',
  sections: [
    { kind: 'heading', level: 1, text: 'Release Notes' },
    { kind: 'paragraph', text: 'Body text' },
  ],
  text: 'Release Notes\nBody text',
  markdown: '# Release Notes\n\nBody text\n',
  html: '<h1>Release Notes</h1><p>Body text</p>',
  warnings: [],
});

const RICH_SECTIONS = Object.freeze([
  { kind: 'heading', level: 1, text: 'Chapter One' },
  { kind: 'paragraph', text: 'Intro paragraph' },
  { kind: 'list-item', text: 'First bullet', ordered: false, level: 0 },
  { kind: 'list-item', text: 'Nested bullet', ordered: false, level: 2 },
  { kind: 'list-item', text: 'Ordered one', ordered: true, level: 0 },
  {
    kind: 'table',
    rows: [
      ['Name', 'Qty'],
      ['Widget', null],
    ],
  },
  {
    kind: 'slide',
    number: 2,
    title: 'Agenda',
    paragraphs: ['Point A', 'Point B'],
    notes: 'Speaker notes',
  },
  { kind: 'sheet', name: 'Summary', rows: [['Col', 42]], truncated: true },
  { kind: 'mystery', text: 'Fallback text' },
]);

function makeDeps(overrides = {}) {
  return {
    invoke: jest.fn(async (channel) => {
      if (channel === 'office:preview') return DOCX_RESULT;
      if (channel === 'office:pick-file') return { canceled: false, path: DOCX_PATH };
      if (channel === 'save-text-file') return { canceled: false, path: '/tmp/export.md' };
      throw new Error(`Unexpected channel: ${channel}`);
    }),
    notify: jest.fn(),
    copyText: jest.fn().mockResolvedValue(undefined),
    insertMarkdown: jest.fn(),
    ...overrides,
  };
}

function modalEl() {
  return document.getElementById('office-preview-dialog');
}

function q(role) {
  const modal = modalEl();
  return modal ? modal.querySelector(`[data-role="${role}"]`) : null;
}

function statusEl() {
  return q('status');
}

function statusText() {
  return statusEl() ? statusEl().textContent : '';
}

function summaryEl() {
  return q('summary');
}

function contentEl() {
  return q('content');
}

function isStatusHidden() {
  return !statusEl() || statusEl().classList.contains('hidden');
}

function isSummaryHidden() {
  return !summaryEl() || summaryEl().classList.contains('hidden');
}

function setValue(role, value) {
  const el = q(role);
  el.value = value;
  return el;
}

function click(role) {
  q(role).click();
}

async function open(deps, { wait = true } = {}) {
  const promise = showOfficePreviewDialog(deps);
  if (wait) {
    await flush();
    await flush();
  }
  return { modal: modalEl(), promise, deps };
}

async function previewPath(deps, filePath = DOCX_PATH) {
  const { promise } = await open(deps);
  setValue('file-path', filePath);
  click('preview');
  await flush();
  await flush();
  return { promise };
}

afterEach(() => {
  closeOfficePreviewDialog();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('Office Preview dialog: shell and initial path', () => {
  test('opens with the CAMS2 modal shell and accessible labels', async () => {
    const deps = makeDeps({ insertMarkdown: undefined });
    const { modal, promise } = await open(deps);

    expect(modal).not.toBeNull();
    expect(isOfficePreviewDialogOpen()).toBe(true);
    expect(modal.classList.contains('modal')).toBe(true);
    expect(modal.classList.contains('open')).toBe(true);
    expect(modal.classList.contains('hidden')).toBe(false);
    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.getAttribute('aria-modal')).toBe('true');

    const heading = modal.querySelector('.modal-header h3');
    expect(heading.textContent).toBe('Office Preview');
    expect(heading.id).toBe('office-preview-dialog-title');
    expect(modal.getAttribute('aria-labelledby')).toBe('office-preview-dialog-title');
    expect(modal.querySelector('.modal-close i[data-lucide="x"]')).not.toBeNull();
    expect(modal.querySelector('.modal-backdrop[data-close]')).not.toBeNull();
    expect(modal.querySelector('.modal-content.large')).not.toBeNull();

    expect(modal.querySelector('label[for="office-preview-path"]')).not.toBeNull();
    expect(q('file-path').id).toBe('office-preview-path');
    expect(q('file-path').getAttribute('aria-describedby')).toBe('office-preview-hint');
    expect(modal.querySelector('#office-preview-hint')).not.toBeNull();

    expect(q('browse').textContent).toMatch(/Browse/);
    expect(q('preview').textContent).toBe('Preview');

    const content = contentEl();
    expect(content.getAttribute('tabindex')).toBe('0');
    expect(content.getAttribute('aria-label')).toBe('Office document preview');
    expect(content.childNodes.length).toBe(0);

    expect(q('insert').textContent).toBe('Insert Markdown');
    expect(q('copy').textContent).toBe('Copy Markdown');
    expect(q('export-md').textContent).toBe('Export Markdown…');
    expect(q('export-html').textContent).toBe('Export HTML…');
    expect(q('insert').classList.contains('hidden')).toBe(true);
    expect(q('copy').disabled).toBe(true);
    expect(q('export-md').disabled).toBe(true);
    expect(q('export-html').disabled).toBe(true);

    expect(statusEl().getAttribute('aria-live')).toBe('polite');
    expect(isStatusHidden()).toBe(true);
    expect(isSummaryHidden()).toBe(true);
    expect(q('file-path').value).toBe('');

    expect(q('close').hasAttribute('data-close')).toBe(true);
    expect(q('close').textContent).toBe('Close');

    expect(deps.invoke).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(q('browse'));

    click('close');
    await expect(promise).resolves.toBe(false);
    expect(isOfficePreviewDialogOpen()).toBe(false);
  });

  test('auto-previews an office file returned by a synchronous getInitialPath', async () => {
    const deps = makeDeps({ getInitialPath: jest.fn(() => DOCX_PATH) });
    const promise = showOfficePreviewDialog(deps);
    await flush();
    await flush();

    expect(deps.invoke).toHaveBeenCalledTimes(1);
    expect(deps.invoke).toHaveBeenCalledWith('office:preview', { inputPath: DOCX_PATH });
    expect(q('file-path').value).toBe(DOCX_PATH);
    expect(statusEl().classList.contains('office-preview-status--success')).toBe(true);
    expect(statusText()).toContain('DOCX · Release Notes');
    expect(summaryEl().textContent).toBe('DOCX · Release Notes · 2 sections · 0 warnings');
    expect(isSummaryHidden()).toBe(false);
    expect(contentEl().querySelector('h2').textContent).toBe('Release Notes');
    expect(contentEl().querySelector('p').textContent).toBe('Body text');
    expect(document.activeElement).toBe(contentEl());

    click('close');
    await expect(promise).resolves.toBe(true);
  });

  test('leaves the input empty and focuses Browse when the initial path is not an office file', async () => {
    const deps = makeDeps({ getInitialPath: jest.fn(() => '/docs/notes.md') });
    const { promise } = await open(deps);

    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('file-path').value).toBe('');
    expect(isStatusHidden()).toBe(true);
    expect(document.activeElement).toBe(q('browse'));

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('handles an async getInitialPath that resolves to an office file', async () => {
    let resolvePath;
    const deps = makeDeps({
      getInitialPath: jest.fn(
        () =>
          new Promise((resolve) => {
            resolvePath = resolve;
          })
      ),
    });
    const promise = showOfficePreviewDialog(deps);
    expect(q('file-path').disabled).toBe(true);
    expect(q('browse').disabled).toBe(true);
    expect(q('preview').disabled).toBe(true);
    expect(statusText()).toContain('Checking current file…');

    resolvePath('/docs/Deck.pptx');
    await flush();
    await flush();

    expect(deps.invoke).toHaveBeenCalledWith('office:preview', { inputPath: '/docs/Deck.pptx' });
    expect(q('file-path').value).toBe('/docs/Deck.pptx');
    expect(statusEl().classList.contains('office-preview-status--success')).toBe(true);
    expect(q('file-path').disabled).toBe(false);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('handles an async getInitialPath that resolves to a non-office file', async () => {
    const deps = makeDeps({ getInitialPath: jest.fn(async () => '/docs/notes.md') });
    const { promise } = await open(deps);

    expect(deps.invoke).not.toHaveBeenCalled();
    expect(q('file-path').value).toBe('');
    expect(q('file-path').disabled).toBe(false);
    expect(isStatusHidden()).toBe(true);
    expect(document.activeElement).toBe(q('browse'));

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('shows an error when getInitialPath rejects or throws', async () => {
    const rejectingDeps = makeDeps({
      getInitialPath: jest.fn(async () => {
        throw new Error('No active file');
      }),
    });
    const first = showOfficePreviewDialog(rejectingDeps);
    await flush();
    await flush();
    expect(statusEl().classList.contains('office-preview-status--error')).toBe(true);
    expect(statusText()).toContain('No active file');
    expect(q('file-path').disabled).toBe(false);
    expect(document.activeElement).toBe(q('browse'));
    closeOfficePreviewDialog();
    await expect(first).resolves.toBe(false);

    const throwingDeps = makeDeps({
      getInitialPath: jest.fn(() => {
        throw new Error('Lookup exploded');
      }),
    });
    const second = showOfficePreviewDialog(throwingDeps);
    await flush();
    expect(statusText()).toContain('Lookup exploded');
    closeOfficePreviewDialog();
    await expect(second).resolves.toBe(false);
  });
});

describe('Office Preview dialog: file picking and validation', () => {
  test('Browse calls office:pick-file, disables controls while pending and updates the path', async () => {
    let resolvePick;
    const deps = makeDeps({
      invoke: jest.fn(
        (channel) =>
          new Promise((resolve) => {
            if (channel === 'office:pick-file') resolvePick = resolve;
          })
      ),
    });
    const { promise } = await open(deps);

    setValue('file-path', DOCX_PATH);
    click('browse');
    expect(deps.invoke).toHaveBeenCalledWith('office:pick-file');
    expect(q('file-path').disabled).toBe(true);
    expect(q('browse').disabled).toBe(true);
    expect(q('preview').disabled).toBe(true);

    resolvePick({ canceled: false, path: '/docs/Quarterly Report.pptx' });
    await flush();
    await flush();

    expect(q('file-path').value).toBe('/docs/Quarterly Report.pptx');
    expect(q('file-path').disabled).toBe(false);
    expect(q('browse').disabled).toBe(false);
    expect(q('preview').disabled).toBe(false);
    expect(document.activeElement).toBe(q('preview'));
    // Picking a file only fills the input; Preview still needs to be clicked.
    expect(deps.invoke).toHaveBeenCalledTimes(1);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('canceling Browse leaves the current path and status untouched', async () => {
    const deps = makeDeps({ invoke: jest.fn().mockResolvedValue({ canceled: true }) });
    const { promise } = await open(deps);
    setValue('file-path', DOCX_PATH);

    click('browse');
    await flush();

    expect(q('file-path').value).toBe(DOCX_PATH);
    expect(isStatusHidden()).toBe(true);
    expect(document.activeElement).toBe(q('browse'));

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('Browse errors are shown and re-enable controls', async () => {
    const deps = makeDeps({
      invoke: jest.fn().mockRejectedValue(new Error('Dialog failed')),
    });
    const { promise } = await open(deps);

    click('browse');
    await flush();
    await flush();

    expect(statusEl().classList.contains('office-preview-status--error')).toBe(true);
    expect(statusText()).toContain('Dialog failed');
    expect(q('browse').disabled).toBe(false);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('browse selection invalidates a previous preview result', async () => {
    const deps = makeDeps({
      invoke: jest.fn(async (channel) => {
        if (channel === 'office:preview') return DOCX_RESULT;
        return { canceled: false, path: '/docs/Other.pptx' };
      }),
    });
    const { promise } = await previewPath(deps);
    expect(contentEl().childNodes.length).toBeGreaterThan(0);
    expect(q('copy').disabled).toBe(false);

    click('browse');
    await flush();
    await flush();

    expect(q('file-path').value).toBe('/docs/Other.pptx');
    expect(contentEl().childNodes.length).toBe(0);
    expect(isSummaryHidden()).toBe(true);
    expect(isStatusHidden()).toBe(true);
    expect(q('copy').disabled).toBe(true);
    expect(q('export-md').disabled).toBe(true);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('rejects an empty or whitespace-only path without invoking IPC', async () => {
    const deps = makeDeps();
    const { promise } = await open(deps);

    click('preview');
    expect(deps.invoke).not.toHaveBeenCalled();
    expect(statusEl().classList.contains('office-preview-status--error')).toBe(true);
    expect(statusText()).toMatch(/choose an office file/i);
    expect(document.activeElement).toBe(q('file-path'));

    setValue('file-path', '   ');
    click('preview');
    expect(deps.invoke).not.toHaveBeenCalled();

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('trims the input path, shows a loading state and disables controls while pending', async () => {
    let resolvePreview;
    const deps = makeDeps({
      invoke: jest.fn(
        () =>
          new Promise((resolve) => {
            resolvePreview = resolve;
          })
      ),
    });
    const { promise } = await open(deps);
    setValue('file-path', `  ${DOCX_PATH}  `);

    click('preview');

    expect(deps.invoke).toHaveBeenCalledWith('office:preview', { inputPath: DOCX_PATH });
    expect(statusEl().classList.contains('office-preview-status--info')).toBe(true);
    expect(statusText()).toBe('Reading document…');
    expect(q('file-path').disabled).toBe(true);
    expect(q('browse').disabled).toBe(true);
    expect(q('preview').disabled).toBe(true);
    expect(q('copy').disabled).toBe(true);
    expect(q('export-md').disabled).toBe(true);
    expect(q('export-html').disabled).toBe(true);

    resolvePreview(DOCX_RESULT);
    await flush();
    await flush();

    expect(statusEl().classList.contains('office-preview-status--success')).toBe(true);
    expect(q('preview').disabled).toBe(false);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('pressing Enter in the path input triggers a preview', async () => {
    const deps = makeDeps();
    const { promise } = await open(deps);
    setValue('file-path', DOCX_PATH);
    q('file-path').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );
    await flush();
    await flush();

    expect(deps.invoke).toHaveBeenCalledWith('office:preview', { inputPath: DOCX_PATH });
    expect(statusText()).toContain('DOCX · Release Notes');

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('editing the path after a preview invalidates the stale result', async () => {
    const deps = makeDeps();
    const { promise } = await previewPath(deps);
    expect(contentEl().childNodes.length).toBeGreaterThan(0);

    setValue('file-path', '/docs/Other.docx');
    q('file-path').dispatchEvent(new Event('input', { bubbles: true }));

    expect(contentEl().childNodes.length).toBe(0);
    expect(isSummaryHidden()).toBe(true);
    expect(q('copy').disabled).toBe(true);

    // The preview stays invalidated until Preview is clicked again.
    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });
});

describe('Office Preview dialog: rendering', () => {
  test('renders every section kind safely with grouped lists, tables, slides and sheets', async () => {
    const deps = makeDeps({
      invoke: jest.fn().mockResolvedValue({
        success: true,
        type: 'pptx',
        title: 'Quarterly Deck',
        sections: RICH_SECTIONS,
        text: 'fallback text',
        markdown: '# Quarterly Deck\n',
        html: '<h1>Quarterly Deck</h1>',
        warnings: [],
      }),
    });
    const { promise } = await previewPath(deps, '/docs/Deck.pptx');
    const content = contentEl();

    expect(statusText()).toBe('PPTX · Quarterly Deck');
    expect(summaryEl().textContent).toBe('PPTX · Quarterly Deck · 9 sections · 0 warnings');

    const headings = content.querySelectorAll('h2');
    expect(headings.length).toBe(1);
    expect(headings[0].textContent).toBe('Chapter One');

    const paragraphs = Array.from(content.querySelectorAll('p.office-preview-paragraph')).map(
      (el) => el.textContent
    );
    expect(paragraphs).toEqual(['Intro paragraph', 'Fallback text']);

    const lists = content.querySelectorAll('.office-preview-list');
    expect(lists.length).toBe(2);
    expect(lists[0].tagName).toBe('UL');
    expect(Array.from(lists[0].querySelectorAll('li')).map((li) => li.textContent)).toEqual([
      'First bullet',
      'Nested bullet',
    ]);
    expect(lists[0].querySelectorAll('li')[1].dataset.level).toBe('2');
    expect(lists[1].tagName).toBe('OL');
    expect(lists[1].querySelector('li').textContent).toBe('Ordered one');

    const tables = content.querySelectorAll('table.office-preview-table');
    expect(tables.length).toBe(2);
    const docxTableRows = tables[0].querySelectorAll('tr');
    expect(docxTableRows.length).toBe(2);
    expect(Array.from(docxTableRows[0].querySelectorAll('td')).map((td) => td.textContent)).toEqual(
      ['Name', 'Qty']
    );
    expect(Array.from(docxTableRows[1].querySelectorAll('td')).map((td) => td.textContent)).toEqual(
      ['Widget', '']
    );

    const slide = content.querySelector('section.office-preview-slide');
    expect(slide).not.toBeNull();
    expect(slide.querySelector('.office-preview-slide-title').textContent).toBe('Slide 2 — Agenda');
    const slidePoints = Array.from(slide.querySelectorAll('.office-preview-slide-points li')).map(
      (li) => li.textContent
    );
    expect(slidePoints).toEqual(['Point A', 'Point B']);
    expect(slide.querySelector('.office-preview-slide-notes').textContent).toBe(
      'Notes: Speaker notes'
    );

    const sheet = content.querySelector('section.office-preview-sheet');
    expect(sheet).not.toBeNull();
    expect(sheet.querySelector('.office-preview-sheet-title').textContent).toBe('Sheet: Summary');
    expect(sheet.querySelectorAll('tr').length).toBe(1);
    expect(sheet.querySelector('td').textContent).toBe('Col');
    expect(sheet.querySelector('td:nth-child(2)').textContent).toBe('42');
    expect(sheet.querySelector('.office-preview-note').textContent).toBe(
      'Showing the first 1 row (truncated).'
    );

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('maps heading levels onto h2/h3/h4 without emitting h1 or h5', async () => {
    const deps = makeDeps({
      invoke: jest.fn().mockResolvedValue({
        ...DOCX_RESULT,
        sections: [
          { kind: 'heading', level: 1, text: 'One' },
          { kind: 'heading', level: 2, text: 'Two' },
          { kind: 'heading', level: 3, text: 'Three' },
          { kind: 'heading', level: 4, text: 'Four' },
          { kind: 'heading', level: 9, text: 'Nine' },
          { kind: 'heading', text: 'Default' },
          { kind: 'heading', level: 0, text: 'Zero' },
        ],
      }),
    });
    const { promise } = await previewPath(deps);
    const content = contentEl();

    expect(content.querySelector('h1')).toBeNull();
    expect(content.querySelector('h5')).toBeNull();
    expect(
      Array.from(content.querySelectorAll('.office-preview-heading')).map((el) => [
        el.tagName,
        el.textContent,
      ])
    ).toEqual([
      ['H2', 'One'],
      ['H3', 'Two'],
      ['H4', 'Three'],
      ['H4', 'Four'],
      ['H4', 'Nine'],
      ['H2', 'Default'],
      ['H2', 'Zero'],
    ]);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('renders untrusted document strings as text, never as markup', async () => {
    const evil = '<img src=x onerror="window.__officeXss=1">';
    const evilBlock = '</p><script>window.__officeXss=2</script>';
    const deps = makeDeps({
      invoke: jest.fn().mockResolvedValue({
        success: true,
        type: 'docx',
        title: evil,
        sections: [
          { kind: 'heading', level: 1, text: evil },
          { kind: 'paragraph', text: evilBlock },
          { kind: 'list-item', text: evil, ordered: false, level: 0 },
          { kind: 'table', rows: [[evil, evilBlock]] },
          { kind: 'slide', number: 1, title: evil, paragraphs: [evilBlock], notes: evil },
          { kind: 'sheet', name: evil, rows: [[evilBlock]] },
          { kind: 'unknown', text: evil },
        ],
        text: evil,
        markdown: evil,
        html: evil,
        warnings: [evil],
      }),
    });
    const { promise } = await previewPath(deps);
    const modal = modalEl();

    expect(modal.querySelectorAll('img, script')).toHaveLength(0);
    expect(window.__officeXss).toBeUndefined();
    expect(contentEl().textContent).toContain(evil);
    expect(contentEl().textContent).toContain(evilBlock);
    expect(statusText()).toContain(evil);
    expect(statusEl().querySelector('.office-preview-warnings li').textContent).toBe(evil);
    expect(summaryEl().textContent).toContain(evil);
    expect(contentEl().querySelector('a')).toBeNull();

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('shows the warning count in the summary and lists warnings in the status banner', async () => {
    const deps = makeDeps({
      invoke: jest.fn().mockResolvedValue({
        ...DOCX_RESULT,
        warnings: ['Slide 3 is empty', 'Chart image skipped'],
      }),
    });
    const { promise } = await previewPath(deps);

    expect(summaryEl().textContent).toBe('DOCX · Release Notes · 2 sections · 2 warnings');
    expect(statusEl().querySelector('.office-preview-status-meta').textContent).toBe(
      'Warnings (2):'
    );
    expect(
      Array.from(statusEl().querySelectorAll('.office-preview-warnings li')).map(
        (li) => li.textContent
      )
    ).toEqual(['Slide 3 is empty', 'Chart image skipped']);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('uses singular labels for one section and one warning', async () => {
    const deps = makeDeps({
      invoke: jest.fn().mockResolvedValue({
        ...DOCX_RESULT,
        sections: [{ kind: 'paragraph', text: 'Only one' }],
        warnings: ['Single warning'],
      }),
    });
    const { promise } = await previewPath(deps);

    expect(summaryEl().textContent).toBe('DOCX · Release Notes · 1 section · 1 warning');

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('shows an empty state when the document has no sections and no text', async () => {
    const deps = makeDeps({
      invoke: jest.fn().mockResolvedValue({
        ...DOCX_RESULT,
        sections: [],
        text: '',
      }),
    });
    const { promise } = await previewPath(deps);
    const empty = contentEl().querySelector('.office-preview-empty');

    expect(empty).not.toBeNull();
    expect(empty.textContent).toBe('No textual content found.');
    expect(statusText()).toContain('DOCX · Release Notes');
    expect(summaryEl().textContent).toContain('0 sections');

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('falls back to a pre block when only plain text is available', async () => {
    const deps = makeDeps({
      invoke: jest.fn().mockResolvedValue({
        ...DOCX_RESULT,
        sections: [],
        text: 'Plain body\nsecond line',
      }),
    });
    const { promise } = await previewPath(deps);
    const pre = contentEl().querySelector('pre.office-preview-text');

    expect(pre).not.toBeNull();
    expect(pre.textContent).toBe('Plain body\nsecond line');
    expect(contentEl().querySelector('.office-preview-empty')).toBeNull();

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('falls back to a pre block when sections render no visible content', async () => {
    const deps = makeDeps({
      invoke: jest.fn().mockResolvedValue({
        ...DOCX_RESULT,
        sections: [
          { kind: 'paragraph', text: '   ' },
          { kind: 'unknown' },
          { kind: 'table', rows: [] },
          { kind: 'table', rows: [null, 'not-a-row'] },
        ],
        text: 'Recovered text',
      }),
    });
    const { promise } = await previewPath(deps);

    const pre = contentEl().querySelector('pre.office-preview-text');
    expect(pre).not.toBeNull();
    expect(pre.textContent).toBe('Recovered text');

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('a sheet with no rows still renders its heading and an empty sheet has no table', async () => {
    const deps = makeDeps({
      invoke: jest.fn().mockResolvedValue({
        ...DOCX_RESULT,
        sections: [{ kind: 'sheet', name: 'Empty', rows: [] }],
      }),
    });
    const { promise } = await previewPath(deps);
    const sheet = contentEl().querySelector('section.office-preview-sheet');

    expect(sheet).not.toBeNull();
    expect(sheet.querySelector('.office-preview-sheet-title').textContent).toBe('Sheet: Empty');
    expect(sheet.querySelector('table')).toBeNull();
    expect(sheet.querySelector('.office-preview-note')).toBeNull();

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });
});

describe('Office Preview dialog: failures', () => {
  test('shows a failure result error and disables actions', async () => {
    const deps = makeDeps({
      invoke: jest.fn().mockResolvedValue({
        success: false,
        error: 'Invalid DOCX file: word/document.xml not found',
        warnings: ['Could not read core properties'],
      }),
    });
    const { promise } = await previewPath(deps);

    expect(statusEl().classList.contains('office-preview-status--error')).toBe(true);
    expect(statusText()).toContain('Invalid DOCX file: word/document.xml not found');
    expect(statusEl().querySelector('.office-preview-warnings li').textContent).toBe(
      'Could not read core properties'
    );
    expect(statusEl().getAttribute('role')).toBe('alert');
    expect(contentEl().childNodes.length).toBe(0);
    expect(isSummaryHidden()).toBe(true);
    expect(q('copy').disabled).toBe(true);
    expect(q('export-md').disabled).toBe(true);
    expect(q('export-html').disabled).toBe(true);
    expect(q('file-path').disabled).toBe(false);
    expect(document.activeElement).toBe(q('file-path'));

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('shows a sanitized error when office:preview rejects', async () => {
    const deps = makeDeps({
      invoke: jest.fn().mockRejectedValue(new Error('  IPC   exploded \n badly  ')),
    });
    const { promise } = await previewPath(deps);

    expect(statusEl().classList.contains('office-preview-status--error')).toBe(true);
    expect(statusText()).toBe('IPC exploded badly');

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('falls back to a default error for an unreadable rejection and caps long messages', async () => {
    const stringDeps = makeDeps({
      invoke: jest.fn().mockRejectedValue('plain string rejection'),
    });
    const { promise: stringPromise } = await previewPath(stringDeps);
    expect(statusText()).toBe('plain string rejection');
    closeOfficePreviewDialog();
    await expect(stringPromise).resolves.toBe(false);

    const objectDeps = makeDeps({
      invoke: jest.fn().mockRejectedValue({ code: 'E_PREVIEW' }),
    });
    const { promise: first } = await previewPath(objectDeps);
    expect(statusText()).toBe('Could not preview this Office document.');
    closeOfficePreviewDialog();
    await expect(first).resolves.toBe(false);

    const longMessage = 'x'.repeat(500);
    const longDeps = makeDeps({
      invoke: jest.fn().mockResolvedValue({ success: false, error: longMessage }),
    });
    const { promise: second } = await previewPath(longDeps);
    expect(statusText().length).toBe(300);
    expect(statusText()).toBe('x'.repeat(300));
    closeOfficePreviewDialog();
    await expect(second).resolves.toBe(false);
  });

  test('a failure after an earlier successful preview keeps resolve true for the session', async () => {
    let call = 0;
    const deps = makeDeps({
      invoke: jest.fn(async () => {
        call += 1;
        if (call === 1) return DOCX_RESULT;
        return { success: false, error: 'Second file is broken' };
      }),
    });
    const { promise } = await open(deps);
    setValue('file-path', DOCX_PATH);
    click('preview');
    await flush();
    await flush();
    expect(statusEl().classList.contains('office-preview-status--success')).toBe(true);

    setValue('file-path', '/docs/Broken.docx');
    click('preview');
    await flush();
    await flush();
    expect(statusEl().classList.contains('office-preview-status--error')).toBe(true);
    expect(statusText()).toContain('Second file is broken');
    expect(contentEl().childNodes.length).toBe(0);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('falls back gracefully when no invoke adapter is supplied', async () => {
    const promise = showOfficePreviewDialog({});
    await flush();
    expect(document.activeElement).toBe(q('browse'));

    setValue('file-path', DOCX_PATH);
    click('preview');
    await flush();
    await flush();
    expect(statusEl().classList.contains('office-preview-status--error')).toBe(true);
    expect(statusText()).toMatch(/not available in this environment/i);

    click('browse');
    await flush();
    await flush();
    expect(statusText()).toMatch(/not available in this environment/i);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Office Preview dialog: Markdown actions', () => {
  test('Insert Markdown is unavailable without a callback and enabled only after a preview', async () => {
    const noInsertDeps = makeDeps({ insertMarkdown: undefined });
    const { promise: first } = await previewPath(noInsertDeps);
    expect(q('insert').classList.contains('hidden')).toBe(true);
    expect(q('insert').disabled).toBe(true);
    closeOfficePreviewDialog();
    await expect(first).resolves.toBe(true);

    const deps = makeDeps();
    const { promise } = await open(deps);
    expect(q('insert').classList.contains('hidden')).toBe(false);
    expect(q('insert').disabled).toBe(true);
    setValue('file-path', DOCX_PATH);
    click('preview');
    await flush();
    await flush();
    expect(q('insert').disabled).toBe(false);
    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('Insert Markdown calls the host callback, notifies, closes and resolves true', async () => {
    const deps = makeDeps();
    const { promise } = await previewPath(deps);

    click('insert');
    await flush();
    await flush();

    expect(deps.insertMarkdown).toHaveBeenCalledTimes(1);
    expect(deps.insertMarkdown).toHaveBeenCalledWith(DOCX_RESULT.markdown);
    expect(deps.notify).toHaveBeenCalledWith('Markdown inserted.', 'success');
    expect(isOfficePreviewDialogOpen()).toBe(false);
    await expect(promise).resolves.toBe(true);
  });

  test('Insert Markdown awaits an async callback and disables controls while pending', async () => {
    let resolveInsert;
    const deps = makeDeps({
      insertMarkdown: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveInsert = resolve;
          })
      ),
    });
    const { promise } = await previewPath(deps);

    click('insert');
    expect(q('insert').disabled).toBe(true);
    expect(q('file-path').disabled).toBe(true);
    expect(isOfficePreviewDialogOpen()).toBe(true);

    resolveInsert(undefined);
    await flush();
    await flush();

    expect(isOfficePreviewDialogOpen()).toBe(false);
    await expect(promise).resolves.toBe(true);
  });

  test('Insert Markdown errors keep the dialog open and show the error', async () => {
    const deps = makeDeps({
      insertMarkdown: jest.fn().mockRejectedValue(new Error('Editor is read-only')),
    });
    const { promise } = await previewPath(deps);

    click('insert');
    await flush();
    await flush();

    expect(isOfficePreviewDialogOpen()).toBe(true);
    expect(statusEl().classList.contains('office-preview-status--error')).toBe(true);
    expect(statusText()).toContain('Editor is read-only');
    expect(deps.notify).toHaveBeenCalledWith('Editor is read-only', 'error');
    expect(q('insert').disabled).toBe(false);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('Insert Markdown treats a false return as a handled failure', async () => {
    const deps = makeDeps({ insertMarkdown: jest.fn().mockResolvedValue(false) });
    const { promise } = await previewPath(deps);

    click('insert');
    await flush();
    await flush();

    expect(isOfficePreviewDialogOpen()).toBe(true);
    expect(statusEl().classList.contains('office-preview-status--error')).toBe(true);
    expect(statusText()).toBe('Could not insert Markdown into the editor.');

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('Copy Markdown calls copyText with the Markdown and reports success', async () => {
    const deps = makeDeps();
    const { promise } = await previewPath(deps);

    click('copy');
    await flush();
    await flush();

    expect(deps.copyText).toHaveBeenCalledWith(DOCX_RESULT.markdown);
    expect(statusEl().classList.contains('office-preview-status--success')).toBe(true);
    expect(statusText()).toBe('Markdown copied.');
    expect(deps.notify).toHaveBeenCalledWith('Markdown copied.', 'success');
    expect(isOfficePreviewDialogOpen()).toBe(true);
    expect(q('copy').disabled).toBe(false);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('Copy Markdown errors are shown without closing the dialog', async () => {
    const deps = makeDeps({
      copyText: jest.fn().mockRejectedValue(new Error('Clipboard denied')),
    });
    const { promise } = await previewPath(deps);

    click('copy');
    await flush();
    await flush();

    expect(statusEl().classList.contains('office-preview-status--error')).toBe(true);
    expect(statusText()).toContain('Clipboard denied');
    expect(isOfficePreviewDialogOpen()).toBe(true);
    expect(q('copy').disabled).toBe(false);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('Copy Markdown is disabled when no copyText adapter is provided', async () => {
    const deps = makeDeps({ copyText: undefined });
    const { promise } = await previewPath(deps);

    expect(q('copy').disabled).toBe(true);
    expect(q('export-md').disabled).toBe(false);
    expect(q('export-html').disabled).toBe(false);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });
});

describe('Office Preview dialog: exports', () => {
  test('Export Markdown sends the Markdown payload with filters and derived defaultName', async () => {
    const deps = makeDeps({
      invoke: jest.fn(async (channel) => {
        if (channel === 'office:preview') return DOCX_RESULT;
        return { canceled: false, path: '/tmp/Release Notes.md' };
      }),
    });
    const { promise } = await previewPath(deps);

    click('export-md');
    await flush();
    await flush();

    expect(deps.invoke).toHaveBeenCalledWith('save-text-file', {
      content: DOCX_RESULT.markdown,
      defaultName: 'Release Notes.md',
      title: 'Export Office Preview as Markdown',
      filters: [
        { name: 'Markdown', extensions: ['md', 'markdown'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    expect(statusEl().classList.contains('office-preview-status--success')).toBe(true);
    expect(statusText()).toBe('Exported to /tmp/Release Notes.md');
    expect(deps.notify).toHaveBeenCalledWith('Exported to /tmp/Release Notes.md', 'success');
    expect(isOfficePreviewDialogOpen()).toBe(true);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('Export HTML sends the HTML payload with html filters and derived defaultName', async () => {
    const deps = makeDeps({
      invoke: jest.fn(async (channel) => {
        if (channel === 'office:preview') return DOCX_RESULT;
        return { canceled: false, path: '/tmp/Release Notes.html' };
      }),
    });
    const { promise } = await previewPath(deps, 'C:\\docs\\Release Notes.docx');

    click('export-html');
    await flush();
    await flush();

    expect(deps.invoke).toHaveBeenCalledWith('save-text-file', {
      content: DOCX_RESULT.html,
      defaultName: 'Release Notes.html',
      title: 'Export Office Preview as HTML',
      filters: [
        { name: 'HTML', extensions: ['html', 'htm'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    expect(statusText()).toBe('Exported to /tmp/Release Notes.html');

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('sanitizes derived export filenames from odd source basenames', async () => {
    const deps = makeDeps({
      invoke: jest.fn(async (channel) => {
        if (channel === 'office:preview') return { ...DOCX_RESULT, title: '' };
        return { canceled: false, path: '/tmp/out.md' };
      }),
    });
    const { promise } = await previewPath(deps, '/docs/Q3: Report*.odt');

    click('export-md');
    await flush();
    await flush();

    const payload = deps.invoke.mock.calls.find((call) => call[0] === 'save-text-file')[1];
    expect(payload.defaultName).toBe('Q3- Report-.md');

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('uses a fallback title and default filename when no title or basename is available', async () => {
    const deps = makeDeps({
      invoke: jest.fn(async (channel) => {
        if (channel === 'office:preview') return { ...DOCX_RESULT, title: '' };
        return { canceled: false };
      }),
    });
    const { promise } = await previewPath(deps, '/');

    expect(statusText()).toBe('DOCX · Untitled');
    expect(summaryEl().textContent).toBe('DOCX · Untitled · 2 sections · 0 warnings');

    click('export-md');
    await flush();
    await flush();
    const payload = deps.invoke.mock.calls.find((call) => call[0] === 'save-text-file')[1];
    expect(payload.defaultName).toBe('document.md');
    expect(statusText()).toBe('Exported file.');
    expect(deps.notify).toHaveBeenCalledWith('Exported file.', 'success');

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('handles a canceled save without notifying success or closing', async () => {
    const deps = makeDeps({
      invoke: jest.fn(async (channel) => {
        if (channel === 'office:preview') return DOCX_RESULT;
        return { canceled: true };
      }),
    });
    const { promise } = await previewPath(deps);

    click('export-md');
    await flush();
    await flush();

    expect(statusEl().classList.contains('office-preview-status--info')).toBe(true);
    expect(statusText()).toBe('Export canceled.');
    expect(deps.notify).not.toHaveBeenCalled();
    expect(isOfficePreviewDialogOpen()).toBe(true);
    expect(q('export-md').disabled).toBe(false);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('shows save failures and thrown errors', async () => {
    const failing = makeDeps({
      invoke: jest.fn(async (channel) => {
        if (channel === 'office:preview') return DOCX_RESULT;
        return { success: false, error: 'Disk is full' };
      }),
    });
    const { promise: first } = await previewPath(failing);
    click('export-html');
    await flush();
    await flush();
    expect(statusEl().classList.contains('office-preview-status--error')).toBe(true);
    expect(statusText()).toBe('Disk is full');
    expect(failing.notify).toHaveBeenCalledWith('Disk is full', 'error');
    expect(isOfficePreviewDialogOpen()).toBe(true);
    closeOfficePreviewDialog();
    await expect(first).resolves.toBe(true);

    const throwing = makeDeps({
      invoke: jest.fn(async (channel) => {
        if (channel === 'office:preview') return DOCX_RESULT;
        throw new Error('  Write\n failed  ');
      }),
    });
    const { promise: second } = await previewPath(throwing);
    click('export-md');
    await flush();
    await flush();
    expect(statusEl().classList.contains('office-preview-status--error')).toBe(true);
    expect(statusText()).toBe('Write failed');
    expect(throwing.notify).toHaveBeenCalledWith('Write failed', 'error');
    closeOfficePreviewDialog();
    await expect(second).resolves.toBe(true);
  });

  test('disables controls and shows export progress while a save is pending', async () => {
    let resolveSave;
    const deps = makeDeps({
      invoke: jest.fn((channel) => {
        if (channel === 'office:preview') return Promise.resolve(DOCX_RESULT);
        return new Promise((resolve) => {
          resolveSave = resolve;
        });
      }),
    });
    const { promise } = await previewPath(deps);

    click('export-html');
    expect(statusEl().classList.contains('office-preview-status--info')).toBe(true);
    expect(statusText()).toBe('Exporting HTML…');
    expect(q('file-path').disabled).toBe(true);
    expect(q('browse').disabled).toBe(true);
    expect(q('preview').disabled).toBe(true);
    expect(q('insert').disabled).toBe(true);
    expect(q('copy').disabled).toBe(true);
    expect(q('export-md').disabled).toBe(true);
    expect(q('export-html').disabled).toBe(true);

    resolveSave({ canceled: false, path: '/tmp/out.html' });
    await flush();
    await flush();
    expect(q('file-path').disabled).toBe(false);
    expect(q('export-html').disabled).toBe(false);

    closeOfficePreviewDialog();
    await expect(promise).resolves.toBe(true);
  });
});

describe('Office Preview dialog: lifecycle, races and recovery', () => {
  test('close button, backdrop, header close and Escape resolve false before any preview', async () => {
    const deps = makeDeps();
    const first = await open(deps);
    click('close');
    await expect(first.promise).resolves.toBe(false);
    expect(isOfficePreviewDialogOpen()).toBe(false);

    const second = await open(deps);
    second.modal.querySelector('.modal-close').click();
    await expect(second.promise).resolves.toBe(false);

    const third = await open(deps);
    third.modal.querySelector('.modal-backdrop').click();
    await expect(third.promise).resolves.toBe(false);

    const fourth = await open(deps);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await expect(fourth.promise).resolves.toBe(false);
    expect(isOfficePreviewDialogOpen()).toBe(false);
  });

  test('closing after a successful preview resolves true even without an action', async () => {
    const deps = makeDeps();
    const { promise } = await previewPath(deps);
    click('close');
    await expect(promise).resolves.toBe(true);
  });

  test('closing while a preview is pending ignores the late response', async () => {
    let resolvePreview;
    const firstDeps = makeDeps({
      invoke: jest.fn(
        () =>
          new Promise((resolve) => {
            resolvePreview = resolve;
          })
      ),
    });
    const firstPromise = showOfficePreviewDialog(firstDeps);
    await flush();
    setValue('file-path', DOCX_PATH);
    click('preview');
    expect(q('preview').disabled).toBe(true);

    closeOfficePreviewDialog();
    await expect(firstPromise).resolves.toBe(false);
    expect(isOfficePreviewDialogOpen()).toBe(false);

    resolvePreview(DOCX_RESULT);
    await flush();
    await flush();

    expect(isOfficePreviewDialogOpen()).toBe(false);
    expect(statusText()).not.toContain('Release Notes');

    const secondDeps = makeDeps({ getInitialPath: jest.fn(() => '/docs/Fresh.pptx') });
    const secondPromise = showOfficePreviewDialog(secondDeps);
    await flush();
    await flush();
    expect(q('file-path').value).toBe('/docs/Fresh.pptx');
    expect(statusText()).toContain('DOCX · Release Notes');
    expect(isOfficePreviewDialogOpen()).toBe(true);

    closeOfficePreviewDialog();
    await expect(secondPromise).resolves.toBe(true);
  });

  test('closing while a preview is pending and reopening ignores the stale completion', async () => {
    let resolvePreview;
    const firstDeps = makeDeps({
      invoke: jest.fn(
        () =>
          new Promise((resolve) => {
            resolvePreview = resolve;
          })
      ),
    });
    const firstPromise = showOfficePreviewDialog(firstDeps);
    await flush();
    setValue('file-path', DOCX_PATH);
    click('preview');
    await flush();

    closeOfficePreviewDialog();
    await expect(firstPromise).resolves.toBe(false);

    let resolveSecond;
    const secondDeps = makeDeps({
      getInitialPath: jest.fn(() => '/docs/Second.docx'),
      invoke: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          })
      ),
    });
    const secondPromise = showOfficePreviewDialog(secondDeps);
    await flush();
    expect(secondDeps.invoke).toHaveBeenCalledWith('office:preview', {
      inputPath: '/docs/Second.docx',
    });

    resolvePreview({
      success: true,
      type: 'xlsx',
      title: 'Stale',
      sections: [{ kind: 'paragraph', text: 'Stale content' }],
      text: 'Stale',
      markdown: 'Stale',
      html: 'Stale',
      warnings: [],
    });
    await flush();
    await flush();

    expect(isOfficePreviewDialogOpen()).toBe(true);
    expect(contentEl().textContent).not.toContain('Stale');
    expect(statusText()).not.toContain('Stale');
    expect(statusText()).not.toContain('XLSX');
    expect(statusText()).toBe('Reading document…');
    expect(q('copy').disabled).toBe(true);

    resolveSecond(DOCX_RESULT);
    await flush();
    await flush();
    expect(statusText()).toContain('DOCX · Release Notes');
    expect(contentEl().textContent).toContain('Release Notes');

    closeOfficePreviewDialog();
    await expect(secondPromise).resolves.toBe(true);
  });

  test('closing while a picker or export is pending ignores late results', async () => {
    let resolvePick;
    const pickDeps = makeDeps({
      invoke: jest.fn(
        () =>
          new Promise((resolve) => {
            resolvePick = resolve;
          })
      ),
    });
    const pickPromise = showOfficePreviewDialog(pickDeps);
    await flush();
    click('browse');
    closeOfficePreviewDialog();
    await expect(pickPromise).resolves.toBe(false);

    resolvePick({ canceled: false, path: '/docs/Late.pptx' });
    await flush();
    await flush();
    expect(isOfficePreviewDialogOpen()).toBe(false);

    let resolveSave;
    const exportDeps = makeDeps({
      invoke: jest.fn((channel) => {
        if (channel === 'office:preview') return Promise.resolve(DOCX_RESULT);
        return new Promise((resolve) => {
          resolveSave = resolve;
        });
      }),
    });
    const { promise: exportPromise } = await previewPath(exportDeps);
    click('export-md');
    closeOfficePreviewDialog();
    await expect(exportPromise).resolves.toBe(true);

    resolveSave({ canceled: false, path: '/tmp/late.md' });
    await flush();
    await flush();
    expect(isOfficePreviewDialogOpen()).toBe(false);
    expect(exportDeps.notify).not.toHaveBeenCalledWith('Exported to /tmp/late.md', 'success');
  });

  test('late response after closing and reopening does not touch the new session', async () => {
    let resolveSave;
    const firstDeps = makeDeps({
      invoke: jest.fn((channel) => {
        if (channel === 'office:preview') return Promise.resolve(DOCX_RESULT);
        return new Promise((resolve) => {
          resolveSave = resolve;
        });
      }),
    });
    const { promise: firstPromise } = await previewPath(firstDeps);
    click('export-md');
    await flush();
    expect(firstDeps.invoke).toHaveBeenCalledTimes(2);

    closeOfficePreviewDialog();
    await expect(firstPromise).resolves.toBe(true);

    const secondDeps = makeDeps({ getInitialPath: jest.fn(() => '/docs/Second.docx') });
    const secondPromise = showOfficePreviewDialog(secondDeps);
    await flush();
    await flush();
    expect(statusText()).toContain('DOCX · Release Notes');

    resolveSave({ canceled: false, path: '/tmp/late.md' });
    await flush();
    await flush();

    expect(statusText()).toBe('DOCX · Release Notes');
    expect(secondDeps.notify).not.toHaveBeenCalledWith('Exported to /tmp/late.md', 'success');

    closeOfficePreviewDialog();
    await expect(secondPromise).resolves.toBe(true);
  });

  test('rebuilds the dialog when its DOM was detached', async () => {
    const firstDeps = makeDeps();
    const firstPromise = showOfficePreviewDialog(firstDeps);
    await flush();
    const firstModal = modalEl();
    expect(firstModal).not.toBeNull();
    firstModal.remove();
    expect(document.getElementById('office-preview-dialog')).toBeNull();

    const secondDeps = makeDeps({ getInitialPath: jest.fn(() => '/docs/Second.docx') });
    const secondPromise = showOfficePreviewDialog(secondDeps);
    await flush();
    await flush();

    const secondModal = modalEl();
    expect(secondModal).not.toBeNull();
    expect(secondModal).not.toBe(firstModal);
    expect(secondModal.isConnected).toBe(true);
    expect(isOfficePreviewDialogOpen()).toBe(true);
    expect(q('file-path').value).toBe('/docs/Second.docx');
    expect(statusText()).toContain('DOCX · Release Notes');
    expect(q('content').querySelector('h2').textContent).toBe('Release Notes');
    await expect(firstPromise).resolves.toBe(false);

    closeOfficePreviewDialog();
    await expect(secondPromise).resolves.toBe(true);
  });

  test('reopening while open resolves the previous promise and resets state', async () => {
    const firstDeps = makeDeps({ getInitialPath: jest.fn(() => DOCX_PATH) });
    const firstPromise = showOfficePreviewDialog(firstDeps);
    await flush();
    await flush();
    expect(statusText()).toContain('DOCX · Release Notes');

    const secondDeps = makeDeps({ getInitialPath: jest.fn(() => '/docs/Fresh.pptx') });
    const secondPromise = showOfficePreviewDialog(secondDeps);
    await flush();
    await flush();

    await expect(firstPromise).resolves.toBe(true);
    expect(isOfficePreviewDialogOpen()).toBe(true);
    expect(q('file-path').value).toBe('/docs/Fresh.pptx');
    expect(statusText()).toContain('DOCX · Release Notes');
    expect(secondDeps.invoke).toHaveBeenCalledWith('office:preview', {
      inputPath: '/docs/Fresh.pptx',
    });

    closeOfficePreviewDialog();
    await expect(secondPromise).resolves.toBe(true);
  });

  test('closeOfficePreviewDialog is a no-op when the dialog is closed', async () => {
    expect(isOfficePreviewDialogOpen()).toBe(false);
    closeOfficePreviewDialog();
    expect(isOfficePreviewDialogOpen()).toBe(false);
  });

  test('ships scoped CSS in lint-dialog.css', () => {
    const css = fs.readFileSync(path.join(__dirname, '../src/styles/lint-dialog.css'), 'utf8');
    expect(css).toContain('#office-preview-dialog .office-preview-content');
    expect(css).toContain('#office-preview-dialog .office-preview-table');
    expect(css).toContain('#office-preview-dialog .office-preview-slide');
    expect(css).toContain('#office-preview-dialog .office-preview-status--error');
  });

  test('has no forbidden implementation markers and never logs or persists data', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../src/renderer/office-preview-dialog.js'),
      'utf8'
    );
    expect(source).not.toMatch(/\b(TODO|FIXME|XXX|HACK)\b/);
    expect(source.toLowerCase()).not.toContain('not implemented');
    expect(source.toLowerCase()).not.toContain('coming soon');
    expect(source.toLowerCase()).not.toContain('for now');
    expect(source.toLowerCase()).not.toContain('in a real app');
    expect(source.toLowerCase()).not.toContain('mock data');
    expect(source.toLowerCase()).not.toContain('hardcoded for demo');
    expect(source).not.toMatch(/\bstub\b/i);
    expect(source).not.toMatch(/localStorage|sessionStorage/);
    expect(source).not.toMatch(/console\.(log|debug|info|warn|error)/);
    // Only the static shell is assigned through innerHTML.
    const innerHtmlAssignments = source.match(/\.innerHTML\s*=/g) || [];
    expect(innerHtmlAssignments).toHaveLength(1);
    expect(source).toMatch(/modalEl\.innerHTML\s*=\s*`/);
  });
});

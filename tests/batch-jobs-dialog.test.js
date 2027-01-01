/**
 * @jest-environment jsdom
 *
 * Tests for the CAMS2 Batch Jobs dialog (v5 M4.7). Exercises the real modal
 * DOM in jsdom with an injected IPC bridge, following the ModalManager-backed
 * harness used by publish-dialog.test.js / template-manager-dialog.test.js.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager
window.Lucide = { createIcons: jest.fn() };

const fs = require('fs');
const path = require('path');

const {
  showBatchJobsDialog,
  closeBatchJobsDialog,
  isBatchJobsDialogOpen,
} = require('../src/renderer/batch-jobs-dialog');

const ORIGINAL_ELECTRON_API = window.electronAPI;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function settle(turns = 8) {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

async function waitForLoad() {
  await settle();
  await flush();
  await settle();
}

async function openDialog(deps) {
  const promise = showBatchJobsDialog(deps);
  await waitForLoad();
  return { promise };
}

async function openDialogFake(deps) {
  const promise = showBatchJobsDialog(deps);
  await settle();
  return { promise };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeJob(overrides = {}) {
  return {
    id: 'job-1',
    recipeId: '',
    recipeName: 'Weekly Docs',
    operation: 'pdf',
    options: {},
    outputDir: '/out',
    status: 'completed',
    createdAt: Date.UTC(2026, 0, 15, 10, 45),
    updatedAt: Date.UTC(2026, 0, 15, 10, 50),
    startedAt: Date.UTC(2026, 0, 15, 10, 46),
    finishedAt: Date.UTC(2026, 0, 15, 10, 50),
    totalFiles: 2,
    completedFiles: 2,
    failedFiles: 0,
    cancelledFiles: 0,
    files: [
      { id: 'f1', inputPath: '/in/a.md', outputPath: '/out/a.pdf', status: 'done', attempts: 1 },
      { id: 'f2', inputPath: '/in/b.md', outputPath: '/out/b.pdf', status: 'done', attempts: 1 },
    ],
    concurrency: 2,
    ...overrides,
  };
}

function makeRecipe(overrides = {}) {
  return {
    id: 'batch-pdf1',
    name: 'PDF Report',
    format: 'pdf',
    inputFolder: '/in',
    outputFolder: '/out',
    includeSubfolders: false,
    options: { toc: true, metadata: { title: 'Report' } },
    ...overrides,
  };
}

function makeInvoke(options = {}) {
  return jest.fn((channel, payload) => {
    switch (channel) {
      case 'batch-jobs:list':
        return typeof options.list === 'function' ? options.list(payload) : options.jobs || [];
      case 'get-batch-recipes':
        return typeof options.recipes === 'function'
          ? options.recipes(payload)
          : options.recipes || [];
      case 'batch-jobs:create':
        if (typeof options.create === 'function') return options.create(payload);
        return {
          success: true,
          job: makeJob({ id: 'job-created', status: 'queued', recipeName: 'Created Job' }),
        };
      case 'batch-jobs:start':
        if (typeof options.start === 'function') return options.start(payload);
        return { success: true, job: makeJob({ id: payload.id, status: 'running' }) };
      case 'batch-jobs:cancel':
        if (typeof options.cancel === 'function') return options.cancel(payload);
        return { success: true, job: makeJob({ id: payload.id, status: 'cancelled' }) };
      case 'batch-jobs:retry':
        if (typeof options.retry === 'function') return options.retry(payload);
        return { success: true, job: makeJob({ id: payload.id, status: 'running' }) };
      case 'batch-jobs:remove':
        if (typeof options.remove === 'function') return options.remove(payload);
        return { success: true };
      case 'batch-jobs:clear':
        if (typeof options.clear === 'function') return options.clear(payload);
        return { success: true, removed: 2 };
      case 'batch-jobs:pick-folder':
        if (typeof options.pickFolder === 'function') return options.pickFolder(payload);
        return { canceled: false, path: '/picked' };
      default:
        return Promise.reject(new Error(`Unexpected channel: ${channel}`));
    }
  });
}

function makeDeps(invokeOptions = {}, overrides = {}) {
  return {
    invoke: makeInvoke(invokeOptions),
    notify: jest.fn(),
    ...overrides,
  };
}

function modalEl() {
  return document.getElementById('batch-jobs-dialog');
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

function jobsEl() {
  return q('jobs');
}

function cardById(id) {
  const modal = modalEl();
  return modal ? modal.querySelector(`.batch-jobs-card[data-job-id="${id}"]`) : null;
}

function actionButton(jobId, action) {
  const card = cardById(jobId);
  return card ? card.querySelector(`[data-action="${action}"]`) : null;
}

function actionNames(jobId) {
  const card = cardById(jobId);
  if (!card) return [];
  return Array.from(card.querySelectorAll('[data-action]')).map((button) => button.dataset.action);
}

function setValue(role, value) {
  q(role).value = value;
}

function selectRecipe(id) {
  const select = q('recipe');
  select.value = id;
  select.dispatchEvent(new Event('change'));
}

function fillFolders(input = '/in/docs', output = '/out/docs') {
  setValue('input-folder', input);
  setValue('output-folder', output);
}

function invokeCalls(deps, channel) {
  return deps.invoke.mock.calls.filter(([called]) => called === channel);
}

function statusTimestamps(jobId) {
  const card = cardById(jobId);
  if (!card) return [];
  return Array.from(card.querySelectorAll('.batch-jobs-timestamp')).map((el) => el.textContent);
}

afterEach(() => {
  closeBatchJobsDialog();
  jest.useRealTimers();
  window.electronAPI = ORIGINAL_ELECTRON_API;
  delete window.__xss;
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('Batch Jobs dialog shell', () => {
  test('opens the accessible modal, loads jobs and recipes, and focuses the first control', async () => {
    const deps = makeDeps({ jobs: [makeJob()], recipes: [] });
    const { promise } = await openDialog(deps);

    expect(isBatchJobsDialogOpen()).toBe(true);
    expect(modalEl()).not.toBeNull();
    expect(modalEl().getAttribute('role')).toBe('dialog');
    expect(modalEl().getAttribute('aria-modal')).toBe('true');
    expect(modalEl().getAttribute('aria-labelledby')).toBe('batch-jobs-title');
    expect(modalEl().querySelector('#batch-jobs-title').textContent).toBe('Batch Jobs');
    expect(modalEl().querySelector('.modal-close i[data-lucide="x"]')).not.toBeNull();
    expect(modalEl().querySelector('.modal-backdrop[data-close]')).not.toBeNull();
    expect(modalEl().querySelector('.batch-jobs-dialog-content')).not.toBeNull();
    expect(statusEl().getAttribute('aria-live')).toBe('polite');
    expect(statusEl().classList.contains('hidden')).toBe(true);
    expect(document.activeElement).toBe(q('recipe'));
    expect(modalEl().getAttribute('aria-busy')).toBe('false');

    expect(deps.invoke).toHaveBeenCalledWith('batch-jobs:list');
    expect(deps.invoke).toHaveBeenCalledWith('get-batch-recipes');
    expect(jobsEl().querySelectorAll('.batch-jobs-card')).toHaveLength(1);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
    expect(isBatchJobsDialogOpen()).toBe(false);
  });

  test('shows the empty state and disables clear when there are no jobs', async () => {
    const deps = makeDeps({ jobs: [] });
    const { promise } = await openDialog(deps);

    expect(jobsEl().textContent).toBe('No batch jobs yet.');
    expect(jobsEl().querySelector('.batch-jobs-empty')).not.toBeNull();
    expect(q('summary').textContent).toBe('0 jobs');
    expect(q('clear-finished').disabled).toBe(true);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('uses the window.electronAPI.invoke fallback when no invoke dep is passed', async () => {
    const fallbackInvoke = jest.fn().mockResolvedValue([]);
    window.electronAPI = { invoke: fallbackInvoke };
    const promise = showBatchJobsDialog({});
    await waitForLoad();

    expect(fallbackInvoke).toHaveBeenCalledWith('batch-jobs:list');
    expect(fallbackInvoke).toHaveBeenCalledWith('get-batch-recipes');
    expect(jobsEl().textContent).toBe('No batch jobs yet.');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('uses the injected getBatchRecipes adapter instead of invoking the channel', async () => {
    const getBatchRecipes = jest.fn().mockResolvedValue([makeRecipe()]);
    const deps = makeDeps({ jobs: [] }, { getBatchRecipes });
    const { promise } = await openDialog(deps);

    expect(getBatchRecipes).toHaveBeenCalledTimes(1);
    expect(invokeCalls(deps, 'get-batch-recipes')).toHaveLength(0);
    expect(Array.from(q('recipe').options).map((option) => option.value)).toContain('batch-pdf1');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Batch Jobs list rendering', () => {
  test('renders summary, statuses, progress, timestamps and operation badges', async () => {
    const running = makeJob({
      id: 'job-run',
      recipeName: 'Running Docs',
      operation: 'docx',
      status: 'running',
      totalFiles: 4,
      completedFiles: 1,
      failedFiles: 0,
      cancelledFiles: 0,
      finishedAt: null,
      files: [
        { id: 'r1', inputPath: '/in/a.md', status: 'done', attempts: 1 },
        { id: 'r2', inputPath: '/in/b.md', status: 'running', attempts: 1 },
        { id: 'r3', inputPath: '/in/c.md', status: 'pending', attempts: 0 },
      ],
    });
    const failed = makeJob({
      id: 'job-fail',
      recipeName: 'Failed Docs',
      operation: 'html',
      status: 'failed',
      totalFiles: 4,
      completedFiles: 1,
      failedFiles: 2,
      cancelledFiles: 0,
      files: [
        { id: 'x1', inputPath: '/in/a.md', status: 'done', attempts: 1 },
        {
          id: 'x2',
          inputPath: '/in/b.md',
          status: 'failed',
          attempts: 2,
          error: 'pandoc exited 1',
        },
        { id: 'x3', inputPath: '/in/c.md', status: 'failed', attempts: 1, error: 'bad input' },
      ],
    });
    const completed = makeJob({ id: 'job-done', recipeName: 'Done Docs', operation: 'epub' });
    const deps = makeDeps({ jobs: [running, failed, completed] });
    const { promise } = await openDialog(deps);

    expect(q('summary').textContent).toBe('3 jobs · 1 running · 1 failed · 1 completed');
    expect(q('clear-finished').disabled).toBe(false);

    const runCard = cardById('job-run');
    expect(runCard.querySelector('.batch-jobs-card-title').textContent).toBe('Running Docs');
    expect(runCard.querySelector('.batch-jobs-badge--operation').textContent).toBe('docx');
    expect(runCard.querySelector('.batch-jobs-badge--running').textContent).toBe('Running');
    const runProgress = runCard.querySelector('.batch-jobs-progress');
    expect(runProgress.getAttribute('aria-valuenow')).toBe('25');
    expect(runProgress.getAttribute('aria-valuemin')).toBe('0');
    expect(runProgress.getAttribute('aria-valuemax')).toBe('100');
    expect(runCard.querySelector('.batch-jobs-progress-fill').style.width).toBe('25%');
    expect(runCard.querySelector('.batch-jobs-progress-text').textContent).toBe('1 / 4 files');
    expect(statusTimestamps('job-run')).toEqual([
      'Created: 15/01/2026 16:15 IST',
      'Started: 15/01/2026 16:16 IST',
    ]);

    const failCard = cardById('job-fail');
    expect(failCard.querySelector('.batch-jobs-badge--failed').textContent).toBe('Failed');
    expect(failCard.querySelector('.batch-jobs-progress').getAttribute('aria-valuenow')).toBe('75');
    expect(failCard.querySelector('.batch-jobs-progress-text').textContent).toBe('3 / 4 files');
    expect(statusTimestamps('job-fail')).toEqual([
      'Created: 15/01/2026 16:15 IST',
      'Started: 15/01/2026 16:16 IST',
      'Finished: 15/01/2026 16:20 IST',
    ]);

    const doneCard = cardById('job-done');
    expect(doneCard.querySelector('.batch-jobs-badge--completed').textContent).toBe('Completed');
    expect(doneCard.querySelector('.batch-jobs-progress').getAttribute('aria-valuenow')).toBe(
      '100'
    );
    expect(doneCard.querySelector('.batch-jobs-progress-text').textContent).toBe('2 / 2 files');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('shows the correct actions for each job status', async () => {
    const jobs = [
      makeJob({ id: 'job-queued', status: 'queued', startedAt: null, finishedAt: null }),
      makeJob({ id: 'job-running', status: 'running', finishedAt: null }),
      makeJob({ id: 'job-failed', status: 'failed', failedFiles: 1, completedFiles: 1 }),
      makeJob({ id: 'job-partial', status: 'partial', failedFiles: 1, completedFiles: 1 }),
      makeJob({ id: 'job-cancelled', status: 'cancelled', cancelledFiles: 2, completedFiles: 0 }),
      makeJob({ id: 'job-completed', status: 'completed' }),
    ];
    const deps = makeDeps({ jobs });
    const { promise } = await openDialog(deps);

    expect(actionNames('job-queued')).toEqual(['start', 'cancel', 'remove']);
    expect(actionNames('job-running')).toEqual(['cancel']);
    expect(actionNames('job-failed')).toEqual(['retry', 'remove']);
    expect(actionNames('job-partial')).toEqual(['retry', 'remove']);
    expect(actionNames('job-cancelled')).toEqual(['retry', 'remove']);
    expect(actionNames('job-completed')).toEqual(['remove']);
    expect(actionButton('job-failed', 'retry').textContent).toBe('Retry failed');
    expect(actionButton('job-completed', 'remove').textContent).toBe('Remove');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('renders untrusted job names, operations and file errors as text only', async () => {
    const xss = '<img src=x onerror="window.__xss=1">';
    const job = makeJob({
      id: 'job-xss',
      recipeName: xss,
      operation: xss,
      status: 'failed',
      failedFiles: 1,
      completedFiles: 0,
      files: [
        {
          id: 'f1',
          inputPath: `/in/${xss}.md`,
          status: 'failed',
          error: `<script>window.__xss=2</script> ${xss}`,
          attempts: 1,
        },
      ],
    });
    const deps = makeDeps({ jobs: [job] });
    const { promise } = await openDialog(deps);

    const card = cardById('job-xss');
    expect(card.querySelector('.batch-jobs-card-title').textContent).toBe(xss);
    expect(card.querySelector('.batch-jobs-badge--operation').textContent).toBe(xss);
    expect(card.querySelector('.batch-jobs-file-error').textContent).toContain(xss);
    expect(card.querySelectorAll('img, script')).toHaveLength(0);
    expect(window.__xss).toBeUndefined();

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('renders expandable per-file details with basenames, statuses, errors and a display cap', async () => {
    const files = Array.from({ length: 205 }, (_, index) => ({
      id: `f${index}`,
      inputPath:
        index === 0
          ? 'C:\\Docs\\nested\\first.md'
          : `/in/folder/file-${String(index).padStart(3, '0')}.md`,
      status: index === 1 ? 'failed' : index === 2 ? 'running' : 'done',
      attempts: 1,
      ...(index === 1 ? { error: `E${'x'.repeat(400)}` } : {}),
    }));
    const job = makeJob({
      id: 'job-files',
      status: 'partial',
      totalFiles: 205,
      completedFiles: 203,
      failedFiles: 1,
      files,
    });
    const deps = makeDeps({ jobs: [job] });
    const { promise } = await openDialog(deps);

    const card = cardById('job-files');
    const details = card.querySelector('details.batch-jobs-files');
    expect(details).not.toBeNull();
    expect(details.querySelector('summary').textContent).toBe('Files (205)');
    expect(details.open).toBe(false);

    const items = details.querySelectorAll('.batch-jobs-file');
    expect(items).toHaveLength(200);
    expect(items[0].querySelector('.batch-jobs-file-name').textContent).toBe('first.md');
    expect(items[0].querySelector('.batch-jobs-file-name').title).toBe(
      'C:\\Docs\\nested\\first.md'
    );
    expect(items[1].querySelector('.batch-jobs-file-badge').textContent).toBe('Failed');
    expect(items[2].querySelector('.batch-jobs-file-badge').textContent).toBe('Running');
    expect(items[1].querySelector('.batch-jobs-file-error').textContent.length).toBeLessThanOrEqual(
      300
    );
    expect(items[1].querySelector('.batch-jobs-file-error').textContent.startsWith('E')).toBe(true);
    expect(details.querySelector('.batch-jobs-files-more').textContent).toBe('… and 5 more files');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('preserves open file details across a refresh', async () => {
    let listCalls = 0;
    const deps = makeDeps({
      list: () => {
        listCalls += 1;
        return [makeJob({ id: 'job-keep', status: 'running', finishedAt: null })];
      },
    });
    const { promise } = await openDialog(deps);

    const details = cardById('job-keep').querySelector('details');
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    q('refresh').click();
    await settle();
    await flush();
    expect(listCalls).toBeGreaterThanOrEqual(2);
    expect(cardById('job-keep').querySelector('details').open).toBe(true);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Recipe prefill and folder browsing', () => {
  test('prefills format, folders, subfolders and job name from the selected recipe', async () => {
    const recipes = [
      makeRecipe(),
      makeRecipe({
        id: 'batch-html',
        name: 'HTML Quick',
        format: 'html',
        inputFolder: '',
        outputFolder: '',
        includeSubfolders: true,
        options: {},
      }),
      makeRecipe({ id: 'batch-custom', name: 'Custom Format', format: 'custom-fmt' }),
    ];
    const deps = makeDeps({ jobs: [], recipes });
    const { promise } = await openDialog(deps);

    const options = Array.from(q('recipe').options).map((option) => [
      option.value,
      option.textContent,
    ]);
    expect(options[0]).toEqual(['', 'Custom job']);
    expect(options[1]).toEqual(['batch-pdf1', 'PDF Report']);
    expect(options[2]).toEqual(['batch-html', 'HTML Quick']);

    selectRecipe('batch-pdf1');
    expect(q('format').value).toBe('pdf');
    expect(q('input-folder').value).toBe('/in');
    expect(q('output-folder').value).toBe('/out');
    expect(q('include-subfolders').checked).toBe(false);
    expect(q('job-name').value).toBe('PDF Report');

    selectRecipe('batch-html');
    expect(q('format').value).toBe('html');
    expect(q('input-folder').value).toBe('');
    expect(q('output-folder').value).toBe('');
    expect(q('include-subfolders').checked).toBe(true);
    expect(q('job-name').value).toBe('HTML Quick');

    q('job-name').value = 'My Custom Name';
    selectRecipe('batch-custom');
    expect(q('format').value).toBe('custom-fmt');
    expect(Array.from(q('format').options).map((option) => option.value)).toContain('custom-fmt');
    expect(q('job-name').value).toBe('My Custom Name');

    q('input-folder').value = '/typed/in';
    selectRecipe('');
    expect(q('job-name').value).toBe('My Custom Name');
    expect(q('format').value).toBe('custom-fmt');
    expect(q('input-folder').value).toBe('/typed/in');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('browses for input and output folders and keeps controls disabled while picking', async () => {
    const pick = deferred();
    const pickFolder = jest.fn(() => pick.promise);
    const deps = makeDeps({ jobs: [], recipes: [] }, {});
    deps.invoke = makeInvoke({ jobs: [], pickFolder });
    const { promise } = await openDialog(deps);

    q('browse-input').click();
    await settle();
    expect(pickFolder).toHaveBeenCalledWith({ title: 'Select input folder' });
    expect(q('create-job').disabled).toBe(true);
    expect(q('browse-input').disabled).toBe(true);
    expect(q('recipe').disabled).toBe(true);
    expect(modalEl().getAttribute('aria-busy')).toBe('true');

    pick.resolve({ canceled: false, path: '/picked/input' });
    await settle();
    expect(q('input-folder').value).toBe('/picked/input');
    expect(q('create-job').disabled).toBe(false);
    expect(q('browse-input').disabled).toBe(false);
    expect(modalEl().getAttribute('aria-busy')).toBe('false');

    pickFolder.mockResolvedValueOnce({ canceled: false, path: '/picked/output' });
    q('browse-output').click();
    await settle();
    expect(pickFolder).toHaveBeenLastCalledWith({ title: 'Select output folder' });
    expect(q('output-folder').value).toBe('/picked/output');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('ignores a canceled folder pick and reports picker failures safely', async () => {
    let pickResponse = Promise.resolve({ canceled: true });
    const pickFolder = jest.fn(() => pickResponse);
    const deps = makeDeps({ jobs: [], pickFolder });
    const { promise } = await openDialog(deps);

    q('input-folder').value = '/keep/me';
    q('browse-input').click();
    await settle();
    expect(q('input-folder').value).toBe('/keep/me');
    expect(statusEl().classList.contains('hidden')).toBe(true);

    pickResponse = Promise.reject(new Error('picker <b>crashed</b>'));
    q('browse-output').click();
    await settle();
    expect(statusText()).toContain('picker <b>crashed</b>');
    expect(statusEl().classList.contains('batch-jobs-status--error')).toBe(true);
    expect(statusEl().querySelector('b')).toBeNull();
    expect(q('browse-output').disabled).toBe(false);
    expect(q('create-job').disabled).toBe(false);
    expect(isBatchJobsDialogOpen()).toBe(true);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Create & Start', () => {
  test('validates folders and concurrency before invoking create', async () => {
    const deps = makeDeps({ jobs: [] });
    const { promise } = await openDialog(deps);

    q('create-job').click();
    await settle();
    expect(statusText()).toBe('Input folder is required.');
    expect(statusEl().classList.contains('batch-jobs-status--error')).toBe(true);
    expect(invokeCalls(deps, 'batch-jobs:create')).toHaveLength(0);

    setValue('input-folder', ' /in ');
    q('create-job').click();
    await settle();
    expect(statusText()).toBe('Output folder is required.');
    expect(invokeCalls(deps, 'batch-jobs:create')).toHaveLength(0);

    fillFolders();
    for (const bad of ['0', '5', '2.5', '']) {
      setValue('concurrency', bad);
      q('create-job').click();
      await settle();
      expect(statusText()).toMatch(/Concurrency must be a whole number between 1 and 4\./);
      expect(invokeCalls(deps, 'batch-jobs:create')).toHaveLength(0);
      expect(isBatchJobsDialogOpen()).toBe(true);
    }

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('creates then starts a custom job, disables controls while busy and refreshes', async () => {
    const createPending = deferred();
    let jobsNow = [];
    const createdJob = makeJob({ id: 'job-42', status: 'queued', recipeName: 'Batch Job' });
    const deps = makeDeps({
      list: () => jobsNow,
      create: () => createPending.promise,
      start: (payload) => {
        jobsNow = [makeJob({ id: payload.id, status: 'running', recipeName: 'Batch Job' })];
        return { success: true, job: jobsNow[0] };
      },
    });
    const { promise } = await openDialog(deps);

    setValue('format', 'docx');
    fillFolders(' /in/docs ', '/out/docs');
    q('include-subfolders').checked = false;
    setValue('concurrency', '3');
    q('create-job').click();
    await settle();

    expect(deps.invoke).toHaveBeenCalledWith('batch-jobs:create', {
      recipeName: 'Batch Job',
      format: 'docx',
      options: {},
      inputFolder: '/in/docs',
      outputFolder: '/out/docs',
      includeSubfolders: false,
      concurrency: 3,
    });
    expect(q('create-job').disabled).toBe(true);
    expect(q('input-folder').disabled).toBe(true);
    expect(modalEl().getAttribute('aria-busy')).toBe('true');
    expect(invokeCalls(deps, 'batch-jobs:start')).toHaveLength(0);

    createPending.resolve({ success: true, job: createdJob });
    await settle();
    await flush();

    expect(deps.invoke).toHaveBeenCalledWith('batch-jobs:start', { id: 'job-42' });
    expect(statusText()).toBe('Job started.');
    expect(statusEl().classList.contains('batch-jobs-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Job started.', 'success');
    expect(q('create-job').disabled).toBe(false);
    expect(q('input-folder').disabled).toBe(false);
    expect(modalEl().getAttribute('aria-busy')).toBe('false');
    expect(cardById('job-42')).not.toBeNull();
    expect(q('summary').textContent).toBe('1 job · 1 running');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('sends recipe defaults and recipeId when a recipe is selected', async () => {
    const deps = makeDeps({
      jobs: [],
      recipes: [makeRecipe()],
      create: () => ({
        success: true,
        job: makeJob({ id: 'job-recipe', status: 'queued' }),
      }),
    });
    const { promise } = await openDialog(deps);

    selectRecipe('batch-pdf1');
    q('create-job').click();
    await settle();

    expect(deps.invoke).toHaveBeenCalledWith('batch-jobs:create', {
      recipeId: 'batch-pdf1',
      recipeName: 'PDF Report',
      format: 'pdf',
      options: { toc: true, metadata: { title: 'Report' } },
      inputFolder: '/in',
      outputFolder: '/out',
      includeSubfolders: false,
      concurrency: 2,
    });
    expect(deps.invoke).toHaveBeenCalledWith('batch-jobs:start', { id: 'job-recipe' });
    expect(statusText()).toBe('Job started.');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('shows sanitized create failures and stays open without starting', async () => {
    const deps = makeDeps({
      jobs: [],
      create: () => ({ success: false, error: 'No markdown <b>files</b> found in folder' }),
    });
    const { promise } = await openDialog(deps);
    fillFolders();
    q('create-job').click();
    await settle();

    expect(statusText()).toBe('No markdown <b>files</b> found in folder');
    expect(statusEl().classList.contains('batch-jobs-status--error')).toBe(true);
    expect(statusEl().querySelector('b')).toBeNull();
    expect(invokeCalls(deps, 'batch-jobs:start')).toHaveLength(0);
    expect(q('create-job').disabled).toBe(false);
    expect(modalEl().getAttribute('aria-busy')).toBe('false');
    expect(isBatchJobsDialogOpen()).toBe(true);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('sanitizes create rejections and re-enables the form', async () => {
    const deps = makeDeps({
      jobs: [],
      create: () => Promise.reject(new Error('main <i>crashed</i>')),
    });
    const { promise } = await openDialog(deps);
    fillFolders();
    q('create-job').click();
    await settle();
    await flush();

    expect(statusText()).toBe('main <i>crashed</i>');
    expect(statusEl().querySelector('i')).toBeNull();
    expect(q('create-job').disabled).toBe(false);
    expect(isBatchJobsDialogOpen()).toBe(true);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('reports start failures after a successful create and still counts the job change', async () => {
    const deps = makeDeps({
      jobs: [],
      create: () => ({ success: true, job: makeJob({ id: 'job-9', status: 'queued' }) }),
      start: () => ({ success: false, error: 'Runner <b>busy</b>' }),
    });
    const { promise } = await openDialog(deps);
    fillFolders();
    q('create-job').click();
    await settle();
    await flush();

    expect(deps.invoke).toHaveBeenCalledWith('batch-jobs:start', { id: 'job-9' });
    expect(statusText()).toBe('Job created, but could not start: Runner <b>busy</b>');
    expect(statusEl().classList.contains('batch-jobs-status--error')).toBe(true);
    expect(statusEl().querySelector('b')).toBeNull();
    expect(invokeCalls(deps, 'batch-jobs:list').length).toBeGreaterThanOrEqual(2);
    expect(q('create-job').disabled).toBe(false);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('reports start rejections sanitized', async () => {
    const deps = makeDeps({
      jobs: [],
      create: () => ({ success: true, job: makeJob({ id: 'job-10', status: 'queued' }) }),
      start: () => Promise.reject(new Error('disk <i>full</i>')),
    });
    const { promise } = await openDialog(deps);
    fillFolders();
    q('create-job').click();
    await settle();
    await flush();

    expect(statusText()).toBe('Job created, but could not start: disk <i>full</i>');
    expect(statusEl().querySelector('i')).toBeNull();
    expect(q('create-job').disabled).toBe(false);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(true);
  });
});

describe('Job actions', () => {
  test('cancels a running job and reports a requested cancellation', async () => {
    const running = makeJob({ id: 'job-run', status: 'running', finishedAt: null });
    const deps = makeDeps({
      jobs: [running],
      cancel: () => ({ success: true, job: running }),
    });
    const { promise } = await openDialog(deps);

    actionButton('job-run', 'cancel').click();
    await settle();
    await flush();

    expect(deps.invoke).toHaveBeenCalledWith('batch-jobs:cancel', { id: 'job-run' });
    expect(statusText()).toBe('Cancellation requested.');
    expect(statusEl().classList.contains('batch-jobs-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Cancellation requested.', 'success');
    expect(invokeCalls(deps, 'batch-jobs:list').length).toBeGreaterThanOrEqual(2);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('cancels a queued job and shows the terminal status message', async () => {
    const queued = makeJob({ id: 'job-q', status: 'queued', startedAt: null, finishedAt: null });
    const deps = makeDeps({
      jobs: [queued],
      cancel: () => ({ success: true, job: makeJob({ id: 'job-q', status: 'cancelled' }) }),
    });
    const { promise } = await openDialog(deps);

    actionButton('job-q', 'cancel').click();
    await settle();
    await flush();
    expect(statusText()).toBe('Job cancelled.');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('shows cancel failures sanitized and keeps the dialog open', async () => {
    const running = makeJob({ id: 'job-run', status: 'running', finishedAt: null });
    const deps = makeDeps({
      jobs: [running],
      cancel: () => Promise.reject(new Error('Cannot <b>cancel</b>')),
    });
    const { promise } = await openDialog(deps);

    actionButton('job-run', 'cancel').click();
    await settle();
    await flush();

    expect(statusText()).toBe('Cannot <b>cancel</b>');
    expect(statusEl().querySelector('b')).toBeNull();
    expect(statusEl().classList.contains('batch-jobs-status--error')).toBe(true);
    expect(isBatchJobsDialogOpen()).toBe(true);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('retries failed files via batch-jobs:retry and refreshes', async () => {
    const partial = makeJob({ id: 'job-part', status: 'partial', failedFiles: 1 });
    const deps = makeDeps({
      jobs: [partial],
      retry: () => ({ success: true, job: makeJob({ id: 'job-part', status: 'running' }) }),
    });
    const { promise } = await openDialog(deps);

    actionButton('job-part', 'retry').click();
    await settle();
    await flush();

    expect(deps.invoke).toHaveBeenCalledWith('batch-jobs:retry', { id: 'job-part' });
    expect(statusText()).toBe('Job retried.');
    expect(statusEl().classList.contains('batch-jobs-status--success')).toBe(true);
    expect(invokeCalls(deps, 'batch-jobs:list').length).toBeGreaterThanOrEqual(2);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('reports retry failures from result errors', async () => {
    const failed = makeJob({ id: 'job-fail', status: 'failed', failedFiles: 1 });
    const deps = makeDeps({
      jobs: [failed],
      retry: () => ({ success: false, error: 'No <i>retryable</i> files' }),
    });
    const { promise } = await openDialog(deps);

    actionButton('job-fail', 'retry').click();
    await settle();
    await flush();

    expect(statusText()).toBe('No <i>retryable</i> files');
    expect(statusEl().querySelector('i')).toBeNull();
    expect(statusEl().classList.contains('batch-jobs-status--error')).toBe(true);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('runs a queued job from the Start action', async () => {
    const queued = makeJob({ id: 'job-q', status: 'queued', startedAt: null, finishedAt: null });
    const deps = makeDeps({
      jobs: [queued],
      start: () => ({ success: true, job: makeJob({ id: 'job-q', status: 'running' }) }),
    });
    const { promise } = await openDialog(deps);

    actionButton('job-q', 'start').click();
    await settle();
    await flush();

    expect(deps.invoke).toHaveBeenCalledWith('batch-jobs:start', { id: 'job-q' });
    expect(statusText()).toBe('Job started.');
    expect(deps.notify).toHaveBeenCalledWith('Job started.', 'success');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(true);
  });

  test('disables all controls while an action is in flight', async () => {
    const pending = deferred();
    const running = makeJob({ id: 'job-run', status: 'running', finishedAt: null });
    const deps = makeDeps({ jobs: [running], cancel: () => pending.promise });
    const { promise } = await openDialog(deps);

    actionButton('job-run', 'cancel').click();
    await settle();
    expect(q('create-job').disabled).toBe(true);
    expect(q('refresh').disabled).toBe(true);
    expect(q('recipe').disabled).toBe(true);
    expect(actionButton('job-run', 'cancel').disabled).toBe(true);
    expect(modalEl().getAttribute('aria-busy')).toBe('true');

    pending.resolve({ success: true, job: makeJob({ id: 'job-run', status: 'cancelled' }) });
    await settle();
    await flush();
    expect(q('create-job').disabled).toBe(false);
    expect(q('refresh').disabled).toBe(false);
    expect(modalEl().getAttribute('aria-busy')).toBe('false');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(true);
  });
});

describe('Remove confirmation and Clear finished', () => {
  test('requires two clicks with a 3s reset, then removes and refreshes', async () => {
    jest.useFakeTimers();
    let jobsNow = [makeJob({ id: 'job-done', status: 'completed' })];
    const deps = makeDeps({
      list: () => jobsNow,
      remove: () => {
        jobsNow = [];
        return { success: true };
      },
    });
    const { promise } = await openDialogFake(deps);

    expect(actionButton('job-done', 'remove').textContent).toBe('Remove');
    actionButton('job-done', 'remove').click();
    await settle();
    expect(invokeCalls(deps, 'batch-jobs:remove')).toHaveLength(0);
    expect(actionButton('job-done', 'remove').textContent).toBe('Confirm remove?');
    expect(actionButton('job-done', 'remove').classList.contains('btn-danger')).toBe(true);

    jest.advanceTimersByTime(2999);
    await settle();
    expect(actionButton('job-done', 'remove').textContent).toBe('Confirm remove?');
    jest.advanceTimersByTime(2);
    await settle();
    expect(actionButton('job-done', 'remove').textContent).toBe('Remove');
    expect(invokeCalls(deps, 'batch-jobs:remove')).toHaveLength(0);

    actionButton('job-done', 'remove').click();
    await settle();
    expect(actionButton('job-done', 'remove').textContent).toBe('Confirm remove?');
    actionButton('job-done', 'remove').click();
    await settle();

    expect(deps.invoke).toHaveBeenCalledWith('batch-jobs:remove', { id: 'job-done' });
    expect(statusText()).toBe('Job removed.');
    expect(statusEl().classList.contains('batch-jobs-status--success')).toBe(true);
    expect(jobsEl().textContent).toBe('No batch jobs yet.');
    expect(q('summary').textContent).toBe('0 jobs');

    closeBatchJobsDialog();
    jest.clearAllTimers();
    jest.useRealTimers();
    await expect(promise).resolves.toBe(true);
  });

  test('reports remove failures, resets the confirm state and keeps the dialog open', async () => {
    const deps = makeDeps({
      jobs: [makeJob({ id: 'job-done', status: 'completed' })],
      remove: () => ({ success: false, error: 'Locked <b>job</b>' }),
    });
    const { promise } = await openDialog(deps);

    actionButton('job-done', 'remove').click();
    await settle();
    actionButton('job-done', 'remove').click();
    await settle();
    await flush();

    expect(deps.invoke).toHaveBeenCalledWith('batch-jobs:remove', { id: 'job-done' });
    expect(statusText()).toBe('Locked <b>job</b>');
    expect(statusEl().querySelector('b')).toBeNull();
    expect(statusEl().classList.contains('batch-jobs-status--error')).toBe(true);
    expect(actionButton('job-done', 'remove').textContent).toBe('Remove');
    expect(isBatchJobsDialogOpen()).toBe(true);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('clear finished is disabled when only active jobs exist', async () => {
    const running = makeJob({ id: 'job-run', status: 'running', finishedAt: null });
    const deps = makeDeps({ jobs: [running] });
    const { promise } = await openDialog(deps);

    expect(q('clear-finished').disabled).toBe(true);
    q('clear-finished').click();
    await settle();
    expect(invokeCalls(deps, 'batch-jobs:clear')).toHaveLength(0);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('clear finished confirms inline with a timeout and clears after the second click', async () => {
    jest.useFakeTimers();
    let jobsNow = [
      makeJob({ id: 'job-a', status: 'completed' }),
      makeJob({ id: 'job-b', status: 'failed', failedFiles: 1 }),
      makeJob({ id: 'job-c', status: 'running', finishedAt: null }),
    ];
    const deps = makeDeps({
      list: () => jobsNow,
      clear: () => {
        jobsNow = [makeJob({ id: 'job-c', status: 'running', finishedAt: null })];
        return { success: true, removed: 2 };
      },
    });
    const { promise } = await openDialogFake(deps);

    expect(q('clear-finished').disabled).toBe(false);
    q('clear-finished').click();
    await settle();
    expect(q('clear-finished').textContent).toBe('Confirm clear?');
    expect(invokeCalls(deps, 'batch-jobs:clear')).toHaveLength(0);

    jest.advanceTimersByTime(3000);
    await settle();
    expect(q('clear-finished').textContent).toBe('Clear finished');

    q('clear-finished').click();
    await settle();
    expect(q('clear-finished').textContent).toBe('Confirm clear?');
    q('clear-finished').click();
    await settle();

    expect(deps.invoke).toHaveBeenCalledWith('batch-jobs:clear');
    expect(statusText()).toBe('Cleared 2 finished jobs.');
    expect(statusEl().classList.contains('batch-jobs-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Cleared 2 finished jobs.', 'success');
    expect(q('summary').textContent).toBe('1 job · 1 running');
    expect(q('clear-finished').disabled).toBe(true);

    closeBatchJobsDialog();
    jest.clearAllTimers();
    jest.useRealTimers();
    await expect(promise).resolves.toBe(true);
  });

  test('uses singular wording, handles removed 0 and reports clear failures', async () => {
    let jobsNow = [makeJob({ id: 'job-done', status: 'completed' })];
    let clearResult = { success: true, removed: 1 };
    const deps = makeDeps({
      list: () => jobsNow,
      clear: () => {
        if (clearResult.success === true && clearResult.removed > 0) jobsNow = [];
        return clearResult;
      },
    });
    const first = await openDialog(deps);
    q('clear-finished').click();
    await settle();
    q('clear-finished').click();
    await settle();
    await flush();
    expect(statusText()).toBe('Cleared 1 finished job.');
    closeBatchJobsDialog();
    await expect(first.promise).resolves.toBe(true);

    jobsNow = [makeJob({ id: 'job-done', status: 'completed' })];
    clearResult = { success: true, removed: 0 };
    const second = await openDialog(deps);
    q('clear-finished').click();
    await settle();
    q('clear-finished').click();
    await settle();
    await flush();
    expect(statusText()).toBe('No finished jobs to clear.');
    expect(cardById('job-done')).not.toBeNull();
    closeBatchJobsDialog();
    await expect(second.promise).resolves.toBe(false);

    jobsNow = [makeJob({ id: 'job-done', status: 'completed' })];
    clearResult = { success: false, error: 'Busy <i>now</i>' };
    const third = await openDialog(deps);
    q('clear-finished').click();
    await settle();
    q('clear-finished').click();
    await settle();
    await flush();
    expect(statusText()).toBe('Busy <i>now</i>');
    expect(statusEl().querySelector('i')).toBeNull();
    expect(statusEl().classList.contains('batch-jobs-status--error')).toBe(true);
    expect(isBatchJobsDialogOpen()).toBe(true);
    closeBatchJobsDialog();
    await expect(third.promise).resolves.toBe(false);
  });
});

describe('Refresh, polling and load failures', () => {
  test('Refresh re-fetches the job list', async () => {
    let jobsNow = [makeJob({ id: 'job-1', status: 'running', finishedAt: null })];
    const deps = makeDeps({ list: () => jobsNow });
    const { promise } = await openDialog(deps);

    jobsNow = [
      makeJob({ id: 'job-1', status: 'completed' }),
      makeJob({ id: 'job-2', status: 'queued', startedAt: null, finishedAt: null }),
    ];
    q('refresh').click();
    await settle();
    await flush();

    expect(invokeCalls(deps, 'batch-jobs:list').length).toBeGreaterThanOrEqual(2);
    expect(jobsEl().querySelectorAll('.batch-jobs-card')).toHaveLength(2);
    expect(q('summary').textContent).toBe('2 jobs · 1 queued · 1 completed');
    expect(statusEl().classList.contains('hidden')).toBe(true);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('manual refresh failures are sanitized and keep the existing list', async () => {
    let listCalls = 0;
    const deps = makeDeps({
      list: () => {
        listCalls += 1;
        if (listCalls === 1) return [makeJob({ id: 'job-1' })];
        return Promise.reject(new Error('IPC <b>down</b>'));
      },
    });
    const { promise } = await openDialog(deps);

    q('refresh').click();
    await settle();
    await flush();
    expect(statusText()).toBe('IPC <b>down</b>');
    expect(statusEl().querySelector('b')).toBeNull();
    expect(statusEl().classList.contains('batch-jobs-status--error')).toBe(true);
    expect(cardById('job-1')).not.toBeNull();
    expect(isBatchJobsDialogOpen()).toBe(true);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('treats a non-array list response as a load failure on manual refresh', async () => {
    let listCalls = 0;
    const deps = makeDeps({
      list: () => {
        listCalls += 1;
        return listCalls === 1 ? [] : { nope: true };
      },
    });
    const { promise } = await openDialog(deps);
    q('refresh').click();
    await settle();
    await flush();
    expect(statusText()).toBe('Could not load batch jobs.');
    expect(statusEl().classList.contains('batch-jobs-status--error')).toBe(true);
    expect(jobsEl().textContent).toBe('No batch jobs yet.');

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('initial list failure shows a sanitized error and keeps the dialog usable', async () => {
    const deps = makeDeps({
      list: () => Promise.reject(new Error('list <b>failed</b>')),
    });
    const { promise } = await openDialog(deps);

    expect(statusText()).toBe('list <b>failed</b>');
    expect(statusEl().querySelector('b')).toBeNull();
    expect(statusEl().classList.contains('batch-jobs-status--error')).toBe(true);
    expect(jobsEl().textContent).toBe('No batch jobs yet.');
    expect(isBatchJobsDialogOpen()).toBe(true);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('recipe load failure is sanitized and does not block jobs', async () => {
    const deps = makeDeps({
      jobs: [makeJob({ id: 'job-1' })],
      recipes: () => Promise.reject(new Error('recipes <i>bad</i>')),
    });
    const { promise } = await openDialog(deps);

    expect(statusText()).toBe('recipes <i>bad</i>');
    expect(statusEl().querySelector('i')).toBeNull();
    expect(cardById('job-1')).not.toBeNull();
    expect(Array.from(q('recipe').options).map((option) => option.value)).toEqual(['']);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);
  });

  test('polls every 800ms, avoids overlapping refreshes and stops on close', async () => {
    jest.useFakeTimers();
    let listCalls = 0;
    let nextList = () => Promise.resolve([makeJob({ id: 'job-live', status: 'running' })]);
    const deps = {
      invoke: jest.fn((channel) => {
        if (channel === 'batch-jobs:list') {
          listCalls += 1;
          return nextList();
        }
        if (channel === 'get-batch-recipes') return Promise.resolve([]);
        return Promise.resolve({ success: true });
      }),
      notify: jest.fn(),
    };
    const { promise } = await openDialogFake(deps);
    expect(listCalls).toBe(1);

    jest.advanceTimersByTime(799);
    await settle();
    expect(listCalls).toBe(1);
    jest.advanceTimersByTime(1);
    await settle();
    expect(listCalls).toBe(2);

    const slow = deferred();
    nextList = () => slow.promise;
    jest.advanceTimersByTime(800);
    await settle();
    expect(listCalls).toBe(3);
    jest.advanceTimersByTime(800);
    await settle();
    expect(listCalls).toBe(3);

    slow.resolve([makeJob({ id: 'job-live', status: 'running' })]);
    await settle();
    jest.advanceTimersByTime(800);
    await settle();
    expect(listCalls).toBe(4);

    closeBatchJobsDialog();
    jest.advanceTimersByTime(2400);
    await settle();
    expect(listCalls).toBe(4);
    jest.clearAllTimers();
    jest.useRealTimers();
    await expect(promise).resolves.toBe(false);
  });

  test('polling failures are silent and preserve the rendered list', async () => {
    jest.useFakeTimers();
    let listCalls = 0;
    const deps = {
      invoke: jest.fn((channel) => {
        if (channel === 'batch-jobs:list') {
          listCalls += 1;
          if (listCalls === 1) return Promise.resolve([makeJob({ id: 'job-1' })]);
          return Promise.reject(new Error('poll <b>fail</b>'));
        }
        if (channel === 'get-batch-recipes') return Promise.resolve([]);
        return Promise.resolve({ success: true });
      }),
      notify: jest.fn(),
    };
    const { promise } = await openDialogFake(deps);
    expect(listCalls).toBe(1);

    jest.advanceTimersByTime(800);
    await settle();
    expect(listCalls).toBe(2);
    expect(statusEl().classList.contains('hidden')).toBe(true);
    expect(cardById('job-1')).not.toBeNull();

    closeBatchJobsDialog();
    jest.clearAllTimers();
    jest.useRealTimers();
    await expect(promise).resolves.toBe(false);
  });

  test('skips polling ticks while a create action is busy', async () => {
    jest.useFakeTimers();
    const createPending = deferred();
    let listCalls = 0;
    const deps = {
      invoke: jest.fn((channel) => {
        if (channel === 'batch-jobs:list') {
          listCalls += 1;
          return Promise.resolve([]);
        }
        if (channel === 'get-batch-recipes') return Promise.resolve([]);
        if (channel === 'batch-jobs:create') return createPending.promise;
        return Promise.resolve({ success: true });
      }),
      notify: jest.fn(),
    };
    const { promise } = await openDialogFake(deps);
    expect(listCalls).toBe(1);
    fillFolders();
    q('create-job').click();
    await settle();
    expect(q('create-job').disabled).toBe(true);

    jest.advanceTimersByTime(2400);
    await settle();
    expect(listCalls).toBe(1);

    createPending.resolve({ success: false, error: 'nope' });
    await settle();
    closeBatchJobsDialog();
    jest.clearAllTimers();
    jest.useRealTimers();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Close behaviour and races', () => {
  test('close button, footer close and backdrop resolve false', async () => {
    const first = await openDialog(makeDeps({ jobs: [makeJob()] }));
    modalEl().querySelector('.modal-close').click();
    await expect(first.promise).resolves.toBe(false);
    expect(isBatchJobsDialogOpen()).toBe(false);

    const second = await openDialog(makeDeps({ jobs: [makeJob()] }));
    modalEl().querySelector('.modal-footer [data-close]').click();
    await expect(second.promise).resolves.toBe(false);

    const third = await openDialog(makeDeps({ jobs: [makeJob()] }));
    modalEl().querySelector('.modal-backdrop').click();
    await expect(third.promise).resolves.toBe(false);
  });

  test('Escape closes the dialog and resolves false', async () => {
    const { promise } = await openDialog(makeDeps({ jobs: [makeJob()] }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await expect(promise).resolves.toBe(false);
    expect(isBatchJobsDialogOpen()).toBe(false);
  });

  test('resolves true after a change, then resets form state and resolves false on reopen', async () => {
    let jobsNow = [makeJob({ id: 'job-done', status: 'completed' })];
    const deps = makeDeps({
      list: () => jobsNow,
      remove: () => {
        jobsNow = [];
        return { success: true };
      },
    });
    const first = await openDialog(deps);
    fillFolders('/first/in', '/first/out');
    q('include-subfolders').checked = false;
    setValue('concurrency', '4');
    actionButton('job-done', 'remove').click();
    await settle();
    actionButton('job-done', 'remove').click();
    await settle();
    await flush();
    closeBatchJobsDialog();
    await expect(first.promise).resolves.toBe(true);

    const second = await openDialog(deps);
    expect(q('input-folder').value).toBe('');
    expect(q('output-folder').value).toBe('');
    expect(q('format').value).toBe('html');
    expect(q('job-name').value).toBe('');
    expect(q('concurrency').value).toBe('2');
    expect(q('include-subfolders').checked).toBe(true);
    expect(jobsEl().textContent).toBe('No batch jobs yet.');
    closeBatchJobsDialog();
    await expect(second.promise).resolves.toBe(false);
  });

  test('rebuilds the modal when the DOM was detached', async () => {
    const deps = makeDeps({ jobs: [makeJob({ id: 'job-1' })] });
    const first = await openDialog(deps);
    document.body.innerHTML = '';
    expect(document.getElementById('batch-jobs-dialog')).toBeNull();

    const second = await openDialog(deps);
    expect(document.querySelectorAll('#batch-jobs-dialog')).toHaveLength(1);
    expect(cardById('job-1')).not.toBeNull();
    await expect(first.promise).resolves.toBe(false);

    closeBatchJobsDialog();
    await expect(second.promise).resolves.toBe(false);
  });

  test('closing while create is pending discards the late create response', async () => {
    const createPending = deferred();
    const deps = makeDeps({ jobs: [], create: () => createPending.promise });
    const { promise } = await openDialog(deps);
    fillFolders();
    q('create-job').click();
    await settle();
    expect(q('create-job').disabled).toBe(true);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);

    createPending.resolve({ success: true, job: makeJob({ id: 'job-late' }) });
    await settle();
    await flush();
    expect(invokeCalls(deps, 'batch-jobs:start')).toHaveLength(0);
    expect(isBatchJobsDialogOpen()).toBe(false);
    expect(statusText()).toBe('');
  });

  test('closing while a refresh is pending discards the late list response', async () => {
    const listPending = deferred();
    let listCalls = 0;
    const deps = makeDeps({
      list: () => {
        listCalls += 1;
        return listCalls === 1 ? [makeJob({ id: 'job-1' })] : listPending.promise;
      },
    });
    const { promise } = await openDialog(deps);
    expect(cardById('job-1')).not.toBeNull();

    q('refresh').click();
    await settle();
    expect(listCalls).toBe(2);

    closeBatchJobsDialog();
    await expect(promise).resolves.toBe(false);

    listPending.resolve([makeJob({ id: 'job-2' })]);
    await settle();
    await flush();
    expect(isBatchJobsDialogOpen()).toBe(false);
    expect(document.querySelector('[data-job-id="job-2"]')).toBeNull();
  });

  test('opening again while already open resolves the previous session and starts fresh', async () => {
    const deps = makeDeps({ jobs: [makeJob({ id: 'job-1' })] });
    const first = await openDialog(deps);
    const second = await openDialog(deps);
    await expect(first.promise).resolves.toBe(false);
    expect(isBatchJobsDialogOpen()).toBe(true);
    expect(document.querySelectorAll('#batch-jobs-dialog')).toHaveLength(1);

    closeBatchJobsDialog();
    await expect(second.promise).resolves.toBe(false);
  });
});

describe('Source hygiene', () => {
  test('has no forbidden implementation markers in the dialog source', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../src/renderer/batch-jobs-dialog.js'),
      'utf8'
    );
    const withoutAttributePlaceholders = source.replace(/\bplaceholder="[^"]*"/gi, '');
    expect(source).not.toMatch(/\b(TODO|FIXME|XXX|HACK)\b/);
    expect(source.toLowerCase()).not.toContain('not implemented');
    expect(source.toLowerCase()).not.toContain('coming soon');
    expect(source.toLowerCase()).not.toContain('for now');
    expect(source.toLowerCase()).not.toContain('in a real app');
    expect(source.toLowerCase()).not.toContain('mock data');
    expect(source.toLowerCase()).not.toContain('hardcoded for demo');
    expect(withoutAttributePlaceholders.toLowerCase()).not.toContain('placeholder');
    expect(source).not.toMatch(/\bstub\b/i);
    expect(source).not.toMatch(/localStorage|sessionStorage/);
    expect(source).not.toMatch(/console\.(log|debug|info|warn|error)/);
  });

  test('has no forbidden implementation markers in the view helper source', () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/utils/batch-job-view.js'), 'utf8');
    expect(source).not.toMatch(/\b(TODO|FIXME|XXX|HACK)\b/);
    expect(source.toLowerCase()).not.toContain('not implemented');
    expect(source.toLowerCase()).not.toContain('coming soon');
    expect(source.toLowerCase()).not.toContain('for now');
    expect(source.toLowerCase()).not.toContain('in a real app');
    expect(source.toLowerCase()).not.toContain('mock data');
    expect(source.toLowerCase()).not.toContain('hardcoded for demo');
    expect(source.toLowerCase()).not.toContain('placeholder');
    expect(source).not.toMatch(/\bstub\b/i);
    expect(source).not.toMatch(/localStorage|sessionStorage/);
    expect(source).not.toMatch(/console\.(log|debug|info|warn|error)/);
  });
});

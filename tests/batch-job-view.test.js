/**
 * @jest-environment node
 *
 * Unit tests for the pure Batch Jobs view helpers (progress math, IST
 * timestamps, summary text, normalization, validation and payload building).
 */

const {
  DEFAULT_FORMAT,
  MAX_DISPLAY_FILES,
  formatIstTimestamp,
  jobProgress,
  formatJobSummary,
  canStartJob,
  canCancelJob,
  canRetryJob,
  canRemoveJob,
  isFinishedStatus,
  jobStatusLabel,
  fileStatusLabel,
  fileBasename,
  truncateMessage,
  normalizeJob,
  normalizeJobs,
  normalizeRecipe,
  normalizeRecipes,
  validateNewJob,
} = require('../src/utils/batch-job-view');

describe('formatIstTimestamp', () => {
  test('formats epoch milliseconds as DD/MM/YYYY HH:mm IST', () => {
    expect(formatIstTimestamp(Date.UTC(2026, 0, 15, 10, 45))).toBe('15/01/2026 16:15 IST');
  });

  test('rolls over past midnight in IST', () => {
    expect(formatIstTimestamp(Date.UTC(2026, 0, 15, 18, 30))).toBe('16/01/2026 00:00 IST');
  });

  test('accepts ISO strings and Date instances', () => {
    expect(formatIstTimestamp('2026-01-15T10:45:00.000Z')).toBe('15/01/2026 16:15 IST');
    expect(formatIstTimestamp(new Date(Date.UTC(2026, 0, 15, 10, 45)))).toBe(
      '15/01/2026 16:15 IST'
    );
  });

  test('returns an empty string for missing or invalid values', () => {
    expect(formatIstTimestamp(null)).toBe('');
    expect(formatIstTimestamp(undefined)).toBe('');
    expect(formatIstTimestamp('')).toBe('');
    expect(formatIstTimestamp('not-a-date')).toBe('');
    expect(formatIstTimestamp(NaN)).toBe('');
  });
});

describe('jobProgress', () => {
  test('counts completed, failed and cancelled as processed', () => {
    const progress = jobProgress({
      totalFiles: 4,
      completedFiles: 1,
      failedFiles: 1,
      cancelledFiles: 1,
    });
    expect(progress).toEqual({
      total: 4,
      completed: 1,
      failed: 1,
      cancelled: 1,
      processed: 3,
      percent: 75,
    });
  });

  test('returns zero percent for a job with no files', () => {
    expect(jobProgress({ totalFiles: 0 })).toMatchObject({ total: 0, processed: 0, percent: 0 });
    expect(jobProgress(null)).toMatchObject({ total: 0, processed: 0, percent: 0 });
  });

  test('clamps percentage to 0..100 when counts are inconsistent', () => {
    const progress = jobProgress({
      totalFiles: 2,
      completedFiles: 3,
      failedFiles: 2,
      cancelledFiles: 1,
    });
    expect(progress.percent).toBe(100);
  });
});

describe('formatJobSummary', () => {
  test('summarizes jobs by active and terminal statuses', () => {
    expect(
      formatJobSummary([{ status: 'running' }, { status: 'failed' }, { status: 'completed' }])
    ).toBe('3 jobs · 1 running · 1 failed · 1 completed');
  });

  test('handles empty, singular and other statuses', () => {
    expect(formatJobSummary([])).toBe('0 jobs');
    expect(formatJobSummary(null)).toBe('0 jobs');
    expect(formatJobSummary([{ status: 'running' }])).toBe('1 job · 1 running');
    expect(
      formatJobSummary([{ status: 'queued' }, { status: 'cancelled' }, { status: 'partial' }])
    ).toBe('3 jobs · 1 queued · 1 partial · 1 cancelled');
  });
});

describe('status predicates and labels', () => {
  test('gates actions by job status', () => {
    expect(canStartJob('queued')).toBe(true);
    expect(canStartJob('running')).toBe(false);
    expect(canStartJob('completed')).toBe(false);

    expect(canCancelJob('queued')).toBe(true);
    expect(canCancelJob('running')).toBe(true);
    expect(canCancelJob('failed')).toBe(false);

    expect(canRetryJob('failed')).toBe(true);
    expect(canRetryJob('partial')).toBe(true);
    expect(canRetryJob('cancelled')).toBe(true);
    expect(canRetryJob('completed')).toBe(false);
    expect(canRetryJob('running')).toBe(false);

    expect(canRemoveJob('running')).toBe(false);
    expect(canRemoveJob('queued')).toBe(true);
    expect(canRemoveJob('completed')).toBe(true);
  });

  test('identifies finished statuses', () => {
    expect(isFinishedStatus('completed')).toBe(true);
    expect(isFinishedStatus('failed')).toBe(true);
    expect(isFinishedStatus('cancelled')).toBe(true);
    expect(isFinishedStatus('partial')).toBe(true);
    expect(isFinishedStatus('queued')).toBe(false);
    expect(isFinishedStatus('running')).toBe(false);
  });

  test('labels statuses with safe fallbacks', () => {
    expect(jobStatusLabel('partial')).toBe('Partial');
    expect(jobStatusLabel('unknown')).toBe('Failed');
    expect(fileStatusLabel('done')).toBe('Done');
    expect(fileStatusLabel('unknown')).toBe('Pending');
  });
});

describe('fileBasename', () => {
  test('extracts basenames from POSIX and Windows paths', () => {
    expect(fileBasename('/home/user/docs/report.md')).toBe('report.md');
    expect(fileBasename('C:\\Users\\me\\notes\\draft.md')).toBe('draft.md');
    expect(fileBasename('/a/b/c/')).toBe('c');
    expect(fileBasename('plain.md')).toBe('plain.md');
    expect(fileBasename('')).toBe('');
    expect(fileBasename(null)).toBe('');
  });
});

describe('truncateMessage', () => {
  test('collapses whitespace and caps long messages with an ellipsis', () => {
    const long = `${'a'.repeat(400)}`;
    const result = truncateMessage(`line one\n  line two ${long}`, 300);
    expect(result.startsWith('line one line two aaa')).toBe(true);
    expect(result.length).toBeLessThanOrEqual(300);
    expect(result.endsWith('…')).toBe(true);
  });

  test('returns short messages unchanged and handles objects/empty input', () => {
    expect(truncateMessage('disk full')).toBe('disk full');
    expect(truncateMessage({ message: 'bad file' })).toBe('bad file');
    expect(truncateMessage('   ')).toBe('');
    expect(truncateMessage(null)).toBe('');
  });
});

describe('normalizeJob / normalizeJobs', () => {
  test('normalizes a job and its files defensively', () => {
    const job = normalizeJob({
      id: 'job-1',
      recipeName: '  Weekly  ',
      operation: 'pdf',
      status: 'running',
      createdAt: 1000,
      updatedAt: 1200,
      startedAt: 1100,
      finishedAt: null,
      concurrency: 3,
      totalFiles: 2,
      completedFiles: 1,
      failedFiles: 0,
      cancelledFiles: 0,
      files: [
        { id: 'f1', inputPath: '/in/a.md', status: 'done', attempts: 1 },
        { inputPath: '/in/b.md', status: 'bogus', error: 'Oops', attempts: -4 },
        { inputPath: '', status: 'done' },
        'not-an-object',
      ],
    });
    expect(job).toMatchObject({
      id: 'job-1',
      recipeName: 'Weekly',
      operation: 'pdf',
      status: 'running',
      createdAt: 1000,
      startedAt: 1100,
      finishedAt: null,
      totalFiles: 2,
      completedFiles: 1,
      concurrency: 3,
    });
    expect(job.files).toHaveLength(2);
    expect(job.files[0]).toMatchObject({ id: 'f1', inputPath: '/in/a.md', status: 'done' });
    expect(job.files[1]).toMatchObject({
      inputPath: '/in/b.md',
      status: 'pending',
      error: 'Oops',
      attempts: 0,
    });
    expect(job.files[1].id).toBe('batch-job-file-1');
  });

  test('derives counts from files when counters are missing', () => {
    const job = normalizeJob({
      id: 'job-2',
      status: 'partial',
      files: [
        { inputPath: '/in/a.md', status: 'done' },
        { inputPath: '/in/b.md', status: 'failed' },
        { inputPath: '/in/c.md', status: 'cancelled' },
      ],
    });
    expect(job.totalFiles).toBe(3);
    expect(job.completedFiles).toBe(1);
    expect(job.failedFiles).toBe(1);
    expect(job.cancelledFiles).toBe(1);
  });

  test('rejects unusable jobs and skips them in lists', () => {
    expect(normalizeJob(null)).toBeNull();
    expect(normalizeJob({ id: '' })).toBeNull();
    expect(normalizeJob({ id: 'job-3', status: 'weird' }).status).toBe('failed');
    expect(normalizeJobs(null)).toEqual([]);
    expect(normalizeJobs([{ id: 'ok' }, { nope: true }, null])).toHaveLength(1);
  });
});

describe('normalizeRecipe / normalizeRecipes', () => {
  test('normalizes recipes and defaults missing fields', () => {
    const recipe = normalizeRecipe({
      id: 'batch-1',
      name: 'PDF',
      format: 'pdf',
      inputFolder: ' /in ',
      includeSubfolders: false,
      options: { toc: true },
    });
    expect(recipe).toEqual({
      id: 'batch-1',
      name: 'PDF',
      format: 'pdf',
      inputFolder: '/in',
      includeSubfolders: false,
      options: { toc: true },
    });

    const minimal = normalizeRecipe({ id: 'batch-2' });
    expect(minimal).toMatchObject({
      id: 'batch-2',
      name: 'batch-2',
      format: DEFAULT_FORMAT,
      includeSubfolders: true,
      options: {},
    });
    expect(minimal.inputFolder).toBeUndefined();
  });

  test('drops invalid recipes', () => {
    expect(normalizeRecipe(null)).toBeNull();
    expect(normalizeRecipe({ name: 'no id' })).toBeNull();
    expect(normalizeRecipes([{ id: 'batch-x' }, { name: 'bad' }])).toHaveLength(1);
    expect(normalizeRecipes('nope')).toEqual([]);
  });
});

describe('validateNewJob', () => {
  const base = {
    recipe: null,
    jobName: '  ',
    format: 'pdf',
    inputFolder: ' /in/docs ',
    outputFolder: ' /out/docs ',
    includeSubfolders: false,
    concurrency: '3',
  };

  test('builds a custom payload with trimmed folders and default name', () => {
    const result = validateNewJob(base);
    expect(result).toEqual({
      ok: true,
      payload: {
        recipeName: 'Batch Job',
        format: 'pdf',
        options: {},
        inputFolder: '/in/docs',
        outputFolder: '/out/docs',
        includeSubfolders: false,
        concurrency: 3,
      },
    });
  });

  test('includes recipe id, name fallback and cloned options when a recipe is selected', () => {
    const recipe = {
      id: 'batch-pdf1',
      name: 'PDF Report',
      format: 'pdf',
      includeSubfolders: false,
      options: { toc: true, nested: { depth: 2 } },
    };
    const result = validateNewJob({ ...base, recipe, jobName: '   ', includeSubfolders: true });
    expect(result.ok).toBe(true);
    expect(result.payload).toMatchObject({
      recipeId: 'batch-pdf1',
      recipeName: 'PDF Report',
      format: 'pdf',
      options: { toc: true, nested: { depth: 2 } },
      includeSubfolders: true,
      concurrency: 3,
    });
    expect(result.payload.options).not.toBe(recipe.options);
  });

  test('prefers a typed job name over the recipe name', () => {
    const recipe = { id: 'batch-pdf1', name: 'PDF Report', options: {} };
    const result = validateNewJob({ ...base, recipe, jobName: '  Month End  ' });
    expect(result.ok).toBe(true);
    expect(result.payload.recipeName).toBe('Month End');
  });

  test('rejects empty folders and format', () => {
    expect(validateNewJob({ ...base, inputFolder: '  ' })).toEqual({
      ok: false,
      error: 'Input folder is required.',
    });
    expect(validateNewJob({ ...base, outputFolder: '' })).toEqual({
      ok: false,
      error: 'Output folder is required.',
    });
    expect(validateNewJob({ ...base, format: '' })).toEqual({
      ok: false,
      error: 'Output format is required.',
    });
  });

  test('requires an integer concurrency between 1 and 4', () => {
    for (const concurrency of ['0', '5', '2.5', '', 'abc', -1, 4.1, null]) {
      const result = validateNewJob({ ...base, concurrency });
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/Concurrency must be a whole number between 1 and 4\./);
    }
    for (const concurrency of ['1', '4', 2, '02']) {
      expect(validateNewJob({ ...base, concurrency }).ok).toBe(true);
    }
  });

  test('exposes the display cap constant', () => {
    expect(MAX_DISPLAY_FILES).toBe(200);
  });
});

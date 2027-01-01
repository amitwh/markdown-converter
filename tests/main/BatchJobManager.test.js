/**
 * @jest-environment node
 *
 * Tests for the persistent batch job manager (v5 M4.7). Uses a fake settings
 * store, a deterministic clock, deferred-promise runners and no real timers
 * beyond the 0 ms microtask flushes in waitUntil/flush.
 */

const {
  createBatchJobManager,
  createMemoryStore,
  DEFAULT_STORAGE_KEY,
  MAX_FILES,
} = require('../../src/main/BatchJobManager');

function createStore(initial = {}) {
  const data = { ...initial };
  return {
    get: (key, defaultValue) => (data[key] === undefined ? defaultValue : data[key]),
    set: (key, value) => {
      data[key] = value;
    },
    data,
  };
}

function createClock(start = 1000) {
  let value = start;
  return {
    now: () => {
      value += 1;
      return value;
    },
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitUntil(predicate, label = 'condition', attempts = 100) {
  for (let i = 0; i < attempts; i += 1) {
    if (predicate()) return;
    await flush();
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function successRunner(calls) {
  return async (job, file, context) => {
    if (calls) calls.push({ job, file, context });
    return { success: true };
  };
}

describe('createBatchJobManager', () => {
  describe('configuration', () => {
    test('rejects invalid manager options', () => {
      expect(() => createBatchJobManager(null)).toThrow(/options must be an object/);
      expect(() => createBatchJobManager([])).toThrow(/options must be an object/);
      expect(() => createBatchJobManager({ store: {} })).toThrow(/store must provide/);
      expect(() => createBatchJobManager({ runner: 'nope' })).toThrow(/runner must be a function/);
      expect(() => createBatchJobManager({ now: 42 })).toThrow(/now must be a function/);
      expect(() => createBatchJobManager({ idGenerator: 'x' })).toThrow(
        /idGenerator must be a function/
      );
      expect(() => createBatchJobManager({ storageKey: '   ' })).toThrow(
        /storageKey must be a non-empty string/
      );
    });

    test('works with no options using an in-memory default store', async () => {
      const manager = createBatchJobManager();
      expect(await manager.listJobs()).toEqual([]);
      const job = await manager.createJob({ files: ['/a.md'] });
      expect((await manager.getJob(job.id)).id).toBe(job.id);
    });

    test('accepts a Map as the store and persists across manager instances', async () => {
      const map = new Map();
      const first = createBatchJobManager({ store: map, runner: successRunner() });
      const job = await first.createJob({ files: ['/a.md'] });
      expect(map.has(DEFAULT_STORAGE_KEY)).toBe(true);

      const second = createBatchJobManager({ store: map });
      expect(await second.getJob(job.id)).toEqual(job);
    });

    test('uses a custom storageKey when provided', async () => {
      const store = createStore();
      const manager = createBatchJobManager({ store, storageKey: 'customJobs' });
      await manager.createJob({ files: ['/a.md'] });
      expect(Array.isArray(store.data.customJobs)).toBe(true);
      expect(store.data.customJobs).toHaveLength(1);
      expect(store.data.batchJobs).toBeUndefined();
    });

    test('createMemoryStore implements the get/set fallback contract', () => {
      const store = createMemoryStore({ existing: 1 });
      expect(store.get('existing', 9)).toBe(1);
      expect(store.get('missing', 9)).toBe(9);
      store.set('missing', 5);
      expect(store.get('missing', 9)).toBe(5);
    });
  });

  describe('createJob, listJobs, getJob and persistence', () => {
    test('creates a queued job with normalized fields, file entries and counters', async () => {
      const store = createStore();
      const manager = createBatchJobManager({ store, now: createClock().now });
      const job = await manager.createJob({
        recipeId: ' batch-1 ',
        recipeName: '  Weekly PDFs  ',
        operation: ' convert ',
        outputDir: '  /out  ',
        options: { format: 'pdf', toc: true },
        files: [
          '/docs/a.md',
          { inputPath: ' /docs/b.md ', outputPath: ' /custom/b.pdf ' },
          { inputPath: '/docs/c.md', options: { format: 'html' } },
        ],
      });

      expect(job.id).toMatch(/^job-/);
      expect(job).toMatchObject({
        recipeId: 'batch-1',
        recipeName: 'Weekly PDFs',
        operation: 'convert',
        outputDir: '/out',
        options: { format: 'pdf', toc: true },
        status: 'queued',
        startedAt: null,
        finishedAt: null,
        totalFiles: 3,
        completedFiles: 0,
        failedFiles: 0,
        cancelledFiles: 0,
        concurrency: 2,
      });
      expect(typeof job.createdAt).toBe('number');
      expect(job.updatedAt).toBe(job.createdAt);
      expect(job.files).toEqual([
        {
          id: `${job.id}-file-0`,
          inputPath: '/docs/a.md',
          status: 'pending',
          attempts: 0,
          options: { format: 'pdf', toc: true },
        },
        {
          id: `${job.id}-file-1`,
          inputPath: '/docs/b.md',
          outputPath: '/custom/b.pdf',
          status: 'pending',
          attempts: 0,
          options: { format: 'pdf', toc: true },
        },
        {
          id: `${job.id}-file-2`,
          inputPath: '/docs/c.md',
          status: 'pending',
          attempts: 0,
          options: { format: 'html', toc: true },
        },
      ]);
      expect(store.data.batchJobs).toEqual([job]);
    });

    test('keeps duplicate input paths with distinct file ids', async () => {
      const manager = createBatchJobManager({ runner: successRunner() });
      const job = await manager.createJob({ files: ['/same.md', '/same.md'] });
      expect(job.totalFiles).toBe(2);
      expect(job.files.map((file) => file.inputPath)).toEqual(['/same.md', '/same.md']);
      expect(job.files[0].id).not.toBe(job.files[1].id);
    });

    test('clamps concurrency to 1..8 with a default of 2', async () => {
      const manager = createBatchJobManager();
      const low = await manager.createJob({ files: ['/a.md'], concurrency: 0 });
      const high = await manager.createJob({ files: ['/a.md'], concurrency: 99 });
      const bad = await manager.createJob({ files: ['/a.md'], concurrency: 'fast' });
      const fractional = await manager.createJob({ files: ['/a.md'], concurrency: 2.9 });
      expect(low.concurrency).toBe(1);
      expect(high.concurrency).toBe(8);
      expect(bad.concurrency).toBe(2);
      expect(fractional.concurrency).toBe(2);
    });

    test('deep-clones options and per-file overrides so later mutation has no effect', async () => {
      const manager = createBatchJobManager();
      const options = { format: 'pdf', nested: { toc: true } };
      const perFileOverrides = { '/a.md': { nested: { depth: 3 } } };
      const job = await manager.createJob({
        files: ['/a.md'],
        options,
        perFileOverrides,
      });
      options.nested.toc = false;
      perFileOverrides['/a.md'].nested.depth = 99;

      expect(job.options).toEqual({ format: 'pdf', nested: { toc: true } });
      expect(job.files[0].options).toEqual({ format: 'pdf', nested: { depth: 3 } });
    });

    test('lists jobs newest first and returns clones', async () => {
      const manager = createBatchJobManager({ now: createClock(100).now });
      const first = await manager.createJob({ files: ['/1.md'] });
      const second = await manager.createJob({ files: ['/2.md'] });
      const third = await manager.createJob({ files: ['/3.md'] });

      const jobs = await manager.listJobs();
      expect(jobs.map((job) => job.id)).toEqual([third.id, second.id, first.id]);

      jobs[0].status = 'failed';
      jobs[0].files[0].status = 'failed';
      const fetched = await manager.getJob(third.id);
      expect(fetched.status).toBe('queued');
      expect(fetched.files[0].status).toBe('pending');
    });

    test('orders jobs created in the same millisecond by creation order', async () => {
      const manager = createBatchJobManager({ now: () => 5000 });
      const first = await manager.createJob({ files: ['/1.md'] });
      const second = await manager.createJob({ files: ['/2.md'] });
      const third = await manager.createJob({ files: ['/3.md'] });
      expect((await manager.listJobs()).map((job) => job.id)).toEqual([
        third.id,
        second.id,
        first.id,
      ]);
    });

    test('returns null for an unknown job id', async () => {
      const manager = createBatchJobManager();
      expect(await manager.getJob('job-missing')).toBeNull();
      expect(await manager.getJob(null)).toBeNull();
    });

    test('keeps generated ids unique when the id generator repeats', async () => {
      const manager = createBatchJobManager({ idGenerator: () => 'job-fixed' });
      const first = await manager.createJob({ files: ['/1.md'] });
      const second = await manager.createJob({ files: ['/2.md'] });
      expect(first.id).toBe('job-fixed');
      expect(second.id).toBe('job-fixed-2');
    });

    test('rejects an id generator that returns a non-string or empty id', async () => {
      const manager = createBatchJobManager({ idGenerator: () => '   ' });
      await expect(manager.createJob({ files: ['/a.md'] })).rejects.toThrow(
        /idGenerator must return a non-empty string/
      );
    });

    test('reloads persisted jobs from the same store', async () => {
      const store = createStore();
      const clock = createClock(100);
      const first = createBatchJobManager({ store, now: clock.now, runner: successRunner() });
      const job = await first.createJob({
        recipeName: 'Preset',
        operation: 'convert',
        outputDir: '/out',
        options: { format: 'pdf' },
        files: [{ inputPath: '/a.md', options: { format: 'docx' } }],
        perFileOverrides: { '/a.md': { quality: 10 } },
      });

      const reloaded = createBatchJobManager({ store, now: clock.now });
      const loaded = await reloaded.getJob(job.id);
      expect(loaded).toEqual(job);
      expect(loaded.files[0].options).toEqual({ format: 'docx', quality: 10 });
    });

    test('a reloaded queued job can still be started and completed', async () => {
      const store = createStore();
      const writer = createBatchJobManager({ store });
      const job = await writer.createJob({ files: ['/a.md', '/b.md'], operation: 'convert' });

      const worker = createBatchJobManager({ store, runner: successRunner() });
      await worker.startJob(job.id);
      const final = await worker.waitForJob(job.id);
      expect(final.status).toBe('completed');
      expect(final.completedFiles).toBe(2);

      const observer = createBatchJobManager({ store });
      expect((await observer.getJob(job.id)).status).toBe('completed');
    });

    test('a reloaded failed job can be retried and completed', async () => {
      let shouldFail = true;
      const store = createStore();
      const first = createBatchJobManager({
        store,
        runner: async () => {
          if (shouldFail) throw new Error('broken');
          return { success: true };
        },
      });
      const job = await first.createJob({ files: ['/a.md'] });
      await first.startJob(job.id);
      const failed = await first.waitForJob(job.id);
      expect(failed.status).toBe('failed');
      expect(failed.files[0].error).toBe('broken');

      shouldFail = false;
      const second = createBatchJobManager({
        store,
        runner: async () => ({ success: true }),
      });
      const retried = await second.retryFailed(job.id);
      expect(retried.status).toBe('queued');
      expect(retried.files[0].status).toBe('pending');
      expect(retried.files[0].attempts).toBe(1);
      await second.startJob(job.id);
      const final = await second.waitForJob(job.id);
      expect(final.status).toBe('completed');
      expect(final.files[0].attempts).toBe(2);
    });
  });

  describe('createJob validation', () => {
    test('rejects non-object input', async () => {
      const manager = createBatchJobManager();
      await expect(manager.createJob(null)).rejects.toThrow(/Job input must be an object/);
      await expect(manager.createJob('nope')).rejects.toThrow(/Job input must be an object/);
      await expect(manager.createJob([])).rejects.toThrow(/Job input must be an object/);
    });

    test('requires a non-empty files array and rejects beyond the file cap', async () => {
      const manager = createBatchJobManager();
      await expect(manager.createJob({})).rejects.toThrow(/at least one file/);
      await expect(manager.createJob({ files: [] })).rejects.toThrow(/at least one file/);
      await expect(manager.createJob({ files: 'not-an-array' })).rejects.toThrow(
        /at least one file/
      );
      await expect(
        manager.createJob({ files: new Array(MAX_FILES + 1).fill('/a.md') })
      ).rejects.toThrow(new RegExp(`more than ${MAX_FILES} files`));
    });

    test('rejects invalid file entries with clear errors and persists nothing', async () => {
      const store = createStore();
      const manager = createBatchJobManager({ store });
      await expect(manager.createJob({ files: [null] })).rejects.toThrow(
        /Invalid file entry at index 0/
      );
      await expect(manager.createJob({ files: [42] })).rejects.toThrow(
        /Invalid file entry at index 0/
      );
      await expect(manager.createJob({ files: [''] })).rejects.toThrow(
        /Invalid file entry at index 0: path must be a non-empty string/
      );
      await expect(manager.createJob({ files: ['   '] })).rejects.toThrow(
        /Invalid file entry at index 0/
      );
      await expect(manager.createJob({ files: [{}] })).rejects.toThrow(
        /inputPath must be a non-empty string/
      );
      await expect(manager.createJob({ files: [{ inputPath: 5 }] })).rejects.toThrow(
        /inputPath must be a non-empty string/
      );
      await expect(manager.createJob({ files: ['/ok.md', { inputPath: '  ' }] })).rejects.toThrow(
        /index 1/
      );
      await expect(
        manager.createJob({ files: [{ inputPath: '/a.md', outputPath: 7 }] })
      ).rejects.toThrow(/outputPath must be a string/);
      await expect(
        manager.createJob({ files: [{ inputPath: '/a.md', options: 'bad' }] })
      ).rejects.toThrow(/options must be an object/);
      await expect(manager.createJob({ files: ['/a.md'], options: 'bad' })).rejects.toThrow(
        /Job options must be an object/
      );
      expect(await manager.listJobs()).toEqual([]);
      expect(store.data.batchJobs).toBeUndefined();
    });

    test('validates perFileOverrides', async () => {
      const manager = createBatchJobManager();
      await expect(
        manager.createJob({ files: ['/a.md'], perFileOverrides: 'bad' })
      ).rejects.toThrow(/perFileOverrides must be an object/);
      await expect(
        manager.createJob({ files: ['/a.md'], perFileOverrides: { '/a.md': 'bad' } })
      ).rejects.toThrow(/Invalid per-file override for "\/a\.md"/);
      expect(await manager.listJobs()).toEqual([]);
    });
  });

  describe('startJob and runner execution', () => {
    test('runs all files to completion and reports progress through the runner contract', async () => {
      const store = createStore();
      const clock = createClock(1000);
      const calls = [];
      const manager = createBatchJobManager({
        store,
        now: clock.now,
        runner: async (job, file, context) => {
          calls.push({ job, file, context });
          if (file.inputPath === '/docs/a.md') {
            return { success: true, outputPath: '/out/a.pdf' };
          }
          return { success: true };
        },
      });

      const job = await manager.createJob({
        operation: 'convert',
        outputDir: '/out',
        options: { format: 'pdf' },
        files: [
          '/docs/a.md',
          { inputPath: '/docs/b.md', outputPath: '/custom/b.pdf' },
          '/docs/c.md',
        ],
        concurrency: 1,
      });

      const running = await manager.startJob(job.id);
      expect(running.status).toBe('running');
      expect(running.startedAt).not.toBeNull();
      expect(running.finishedAt).toBeNull();

      const final = await manager.waitForJob(job.id);
      expect(final.status).toBe('completed');
      expect(final).toMatchObject({
        recipeId: '',
        recipeName: '',
        operation: 'convert',
        outputDir: '/out',
        totalFiles: 3,
        completedFiles: 3,
        failedFiles: 0,
        cancelledFiles: 0,
      });
      expect(typeof final.startedAt).toBe('number');
      expect(typeof final.finishedAt).toBe('number');
      expect(final.finishedAt).toBeGreaterThanOrEqual(final.startedAt);

      expect(final.files.map((file) => file.status)).toEqual(['done', 'done', 'done']);
      expect(final.files.map((file) => file.attempts)).toEqual([1, 1, 1]);
      expect(final.files[0].outputPath).toBe('/out/a.pdf');
      expect(final.files[1].outputPath).toBe('/custom/b.pdf');
      expect(final.files[2]).not.toHaveProperty('outputPath');
      for (const file of final.files) {
        expect(file).not.toHaveProperty('error');
        expect(typeof file.startedAt).toBe('number');
        expect(typeof file.finishedAt).toBe('number');
      }

      expect(calls).toHaveLength(3);
      for (const call of calls) {
        expect(call.job.status).toBe('running');
        expect(call.job.id).toBe(job.id);
        expect(call.job.options).toEqual({ format: 'pdf' });
        expect(call.job.files).toHaveLength(3);
        expect(call.file.status).toBe('running');
        expect(call.file.attempts).toBe(1);
        expect(call.file.options).toEqual({ format: 'pdf' });
        expect(call.context.signal.aborted).toBe(false);
        expect(call.context.signal.cancelled).toBe(false);
        expect(typeof call.context.update).toBe('function');
      }

      // Store snapshot reflects the completed run.
      expect(store.data.batchJobs).toHaveLength(1);
      expect(store.data.batchJobs[0].status).toBe('completed');
    });

    test('merges per-file entry options and perFileOverrides into the file passed to the runner', async () => {
      const calls = [];
      const manager = createBatchJobManager({
        now: createClock().now,
        runner: async (job, file, context) => {
          calls.push({ job, file, context });
          return { success: true };
        },
      });
      const job = await manager.createJob({
        options: { format: 'pdf', quality: 90, shared: true },
        files: [
          '/a.md',
          {
            inputPath: '/b.md',
            outputPath: '/out/b.pdf',
            options: { format: 'html', quality: 10 },
          },
          '/c.md',
        ],
        perFileOverrides: { '/a.md': { format: 'docx', extra: 'a' } },
      });
      await manager.startJob(job.id);
      await manager.waitForJob(job.id);

      const byPath = new Map(calls.map((call) => [call.file.inputPath, call.file]));
      expect(byPath.get('/a.md').options).toEqual({
        format: 'docx',
        quality: 90,
        shared: true,
        extra: 'a',
      });
      expect(byPath.get('/b.md').options).toEqual({
        format: 'html',
        quality: 10,
        shared: true,
      });
      expect(byPath.get('/b.md').outputPath).toBe('/out/b.pdf');
      expect(byPath.get('/c.md').options).toEqual({
        format: 'pdf',
        quality: 90,
        shared: true,
      });
      expect(byPath.get('/c.md')).not.toHaveProperty('outputPath');
      expect(calls[0].job.options).toEqual({ format: 'pdf', quality: 90, shared: true });
    });

    test('waitForJob resolves for already finished jobs and returns isolated snapshots', async () => {
      const manager = createBatchJobManager({ runner: successRunner() });
      const job = await manager.createJob({ files: ['/a.md'] });
      await manager.startJob(job.id);
      const final = await manager.waitForJob(job.id);

      const again = await manager.waitForJob(job.id);
      expect(again).toEqual(final);
      again.status = 'failed';
      again.files[0].status = 'failed';
      const current = await manager.getJob(job.id);
      expect(current.status).toBe('completed');
      expect(current.files[0].status).toBe('done');
    });

    test('waitForJob on a queued job resolves once it is started and finished', async () => {
      const manager = createBatchJobManager({ runner: successRunner() });
      const job = await manager.createJob({ files: ['/a.md'] });
      const wait = manager.waitForJob(job.id);
      await manager.startJob(job.id);
      const final = await wait;
      expect(final.status).toBe('completed');
    });

    test('update() merges progress metadata, protects lifecycle fields and ignores late updates', async () => {
      const store = createStore();
      let capturedUpdate;
      let gate;
      const manager = createBatchJobManager({
        store,
        now: createClock().now,
        runner: async (job, file, context) => {
          capturedUpdate = context.update;
          context.update({
            progress: 40,
            message: 'working',
            status: 'running',
            attempts: 99,
            inputPath: '/hacked.md',
            id: 'hacked',
            startedAt: 1,
            finishedAt: 2,
            outputPath: '/out/progress.md',
            ignored: undefined,
          });
          gate = createDeferred();
          return gate.promise;
        },
      });
      const job = await manager.createJob({ files: ['/a.md'] });
      await manager.startJob(job.id);
      await waitUntil(() => typeof capturedUpdate === 'function', 'runner update callback');

      const mid = await manager.getJob(job.id);
      const midFile = mid.files[0];
      expect(midFile.progress).toBe(40);
      expect(midFile.message).toBe('working');
      expect(midFile.status).toBe('running');
      expect(midFile.attempts).toBe(1);
      expect(midFile.id).toBe(job.files[0].id);
      expect(midFile.inputPath).toBe('/a.md');
      expect(midFile.startedAt).not.toBe(1);
      expect(midFile).not.toHaveProperty('finishedAt');
      expect(midFile.outputPath).toBe('/out/progress.md');
      expect(midFile).not.toHaveProperty('ignored');
      expect(store.data.batchJobs[0].files[0].progress).toBe(40);

      gate.resolve({ success: true, outputPath: '/final/a.md' });
      const final = await manager.waitForJob(job.id);
      expect(final.files[0].status).toBe('done');
      expect(final.files[0].outputPath).toBe('/final/a.md');
      expect(final.files[0].progress).toBe(40);

      // Late updates after the file settled are ignored.
      capturedUpdate({ progress: 99, message: 'too late' });
      const after = await manager.getJob(job.id);
      expect(after.files[0].progress).toBe(40);
      expect(after.files[0].message).toBe('working');
    });

    test('records per-file failures and supports a partial mix of done and failed files', async () => {
      const manager = createBatchJobManager({
        runner: async (job, file) => {
          if (file.inputPath === '/throw.md') throw new Error('explode');
          if (file.inputPath === '/return.md') return { success: false, error: 'boom' };
          if (file.inputPath === '/empty.md') return { success: false };
          return { success: true };
        },
      });
      const job = await manager.createJob({
        files: ['/ok.md', '/throw.md', '/return.md', '/empty.md'],
        concurrency: 1,
      });
      await manager.startJob(job.id);
      const final = await manager.waitForJob(job.id);

      expect(final.status).toBe('partial');
      expect(final.totalFiles).toBe(4);
      expect(final.completedFiles).toBe(1);
      expect(final.failedFiles).toBe(3);
      expect(final.cancelledFiles).toBe(0);
      expect(final.files.map((file) => file.status)).toEqual([
        'done',
        'failed',
        'failed',
        'failed',
      ]);
      expect(final.files[1].error).toBe('explode');
      expect(final.files[2].error).toBe('boom');
      expect(final.files[3].error).toBe('Conversion failed');
      expect(final.files.every((file) => file.attempts === 1)).toBe(true);
    });

    test('reports failed when every file fails and failed on a thrown non-Error value', async () => {
      const manager = createBatchJobManager({
        runner: async (job, file) => {
          if (file.inputPath === '/string.md') throw 'plain failure';
          throw new Error('');
        },
      });
      const job = await manager.createJob({ files: ['/string.md', '/empty.md'] });
      await manager.startJob(job.id);
      const final = await manager.waitForJob(job.id);

      expect(final.status).toBe('failed');
      expect(final.completedFiles).toBe(0);
      expect(final.failedFiles).toBe(2);
      expect(final.files[0].error).toBe('plain failure');
      expect(final.files[1].error).toBe('Conversion failed');
    });

    test('fails files with a clear error when no runner is configured', async () => {
      const manager = createBatchJobManager();
      const job = await manager.createJob({ files: ['/a.md'] });
      await manager.startJob(job.id);
      const final = await manager.waitForJob(job.id);
      expect(final.status).toBe('failed');
      expect(final.files[0].error).toBe('No batch job runner configured');
    });

    test('rejects startJob for missing, running and finished jobs', async () => {
      let gate;
      const manager = createBatchJobManager({
        runner: async () => {
          gate = createDeferred();
          return gate.promise;
        },
      });
      await expect(manager.startJob('job-missing')).rejects.toThrow(/Job not found/);

      const job = await manager.createJob({ files: ['/a.md'] });
      await manager.startJob(job.id);
      await waitUntil(() => Boolean(gate), 'runner started');
      await expect(manager.startJob(job.id)).rejects.toThrow(/already running/);

      gate.resolve({ success: true });
      await manager.waitForJob(job.id);
      await expect(manager.startJob(job.id)).rejects.toThrow(/not queued/);
    });

    test('waitForJob rejects for an unknown job', async () => {
      const manager = createBatchJobManager();
      await expect(manager.waitForJob('job-missing')).rejects.toThrow(/Job not found/);
    });

    test('truncates errors to maxFileLog characters (default 500)', async () => {
      const defaultManager = createBatchJobManager({
        runner: async () => {
          throw new Error('x'.repeat(2000));
        },
      });
      const job = await defaultManager.createJob({ files: ['/a.md'] });
      await defaultManager.startJob(job.id);
      const final = await defaultManager.waitForJob(job.id);
      expect(final.files[0].error).toHaveLength(500);
      expect(final.files[0].error).toBe('x'.repeat(500));

      const store = createStore();
      const shortManager = createBatchJobManager({
        store,
        maxFileLog: 20,
        runner: async (job, file) => {
          if (file.inputPath === '/result.md') return { success: false, error: 'y'.repeat(200) };
          return { success: false, error: 'z'.repeat(200) };
        },
      });
      const shortJob = await shortManager.createJob({ files: ['/throw.md', '/result.md'] });
      await shortManager.startJob(shortJob.id);
      const shortFinal = await shortManager.waitForJob(shortJob.id);
      expect(shortFinal.files[0].error).toHaveLength(20);
      expect(shortFinal.files[1].error).toHaveLength(20);
      expect(store.data.batchJobs[0].files[0].error).toBe('z'.repeat(20));

      const reloaded = createBatchJobManager({ store });
      expect((await reloaded.getJob(shortJob.id)).files[0].error).toHaveLength(20);
    });
  });

  describe('retryFailed', () => {
    test('resets failed files to pending, preserves done files and allows a clean rerun', async () => {
      const calls = [];
      let mode = 'fail';
      const manager = createBatchJobManager({
        now: createClock().now,
        runner: async (job, file) => {
          calls.push(file.inputPath);
          if (mode === 'fail' && file.inputPath !== '/ok.md') {
            throw new Error(`failed ${file.inputPath}`);
          }
          return { success: true };
        },
      });
      const job = await manager.createJob({
        files: ['/ok.md', '/fail1.md', '/fail2.md'],
        concurrency: 1,
      });
      await manager.startJob(job.id);
      const first = await manager.waitForJob(job.id);
      expect(first.status).toBe('partial');
      expect(first.completedFiles).toBe(1);
      expect(first.failedFiles).toBe(2);

      mode = 'succeed';
      const retried = await manager.retryFailed(job.id);
      expect(retried.status).toBe('queued');
      expect(retried.startedAt).toBeNull();
      expect(retried.finishedAt).toBeNull();
      expect(retried.completedFiles).toBe(1);
      expect(retried.failedFiles).toBe(0);
      expect(retried.cancelledFiles).toBe(0);
      expect(retried.files[0].status).toBe('done');
      expect(retried.files[0].attempts).toBe(1);
      for (const file of retried.files.slice(1)) {
        expect(file.status).toBe('pending');
        expect(file.attempts).toBe(1);
        expect(file).not.toHaveProperty('error');
        expect(file).not.toHaveProperty('startedAt');
        expect(file).not.toHaveProperty('finishedAt');
      }

      await manager.startJob(job.id);
      const second = await manager.waitForJob(job.id);
      expect(second.status).toBe('completed');
      expect(second.completedFiles).toBe(3);
      expect(second.failedFiles).toBe(0);
      expect(second.files.map((file) => file.attempts)).toEqual([1, 2, 2]);
      expect(calls).toEqual(['/ok.md', '/fail1.md', '/fail2.md', '/fail1.md', '/fail2.md']);
    });

    test('retries cancelled files while keeping completed ones', async () => {
      let mode = 'initial';
      let gate;
      const calls = [];
      const manager = createBatchJobManager({
        runner: async (job, file) => {
          calls.push(file.inputPath);
          if (mode === 'initial') {
            if (file.inputPath === '/a.md') return { success: true };
            gate = createDeferred();
            return gate.promise;
          }
          return { success: true };
        },
      });
      const job = await manager.createJob({ files: ['/a.md', '/b.md'], concurrency: 1 });
      await manager.startJob(job.id);
      await waitUntil(() => Boolean(gate), 'second file started');
      await manager.cancelJob(job.id);
      gate.reject(new Error('stopped'));
      const cancelled = await manager.waitForJob(job.id);
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.completedFiles).toBe(1);
      expect(cancelled.cancelledFiles).toBe(1);

      mode = 'retry';
      const retried = await manager.retryFailed(job.id);
      expect(retried.status).toBe('queued');
      expect(retried.files[0].status).toBe('done');
      expect(retried.files[1].status).toBe('pending');
      expect(retried.files[1]).not.toHaveProperty('error');
      expect(retried.completedFiles).toBe(1);
      expect(retried.cancelledFiles).toBe(0);

      await manager.startJob(job.id);
      const final = await manager.waitForJob(job.id);
      expect(final.status).toBe('completed');
      expect(final.completedFiles).toBe(2);
      expect(calls).toEqual(['/a.md', '/b.md', '/b.md']);
    });

    test('rejects retrying a running job', async () => {
      let gate;
      const manager = createBatchJobManager({
        runner: async () => {
          gate = createDeferred();
          return gate.promise;
        },
      });
      const job = await manager.createJob({ files: ['/a.md', '/b.md'], concurrency: 1 });
      await manager.startJob(job.id);
      await waitUntil(() => Boolean(gate), 'runner started');
      await expect(manager.retryFailed(job.id)).rejects.toThrow(/running/);
      await manager.cancelJob(job.id);
      gate.resolve({ success: true });
      const final = await manager.waitForJob(job.id);
      expect(final.status).toBe('cancelled');
    });

    test('rejects retry when there are no failed or cancelled files, or the job is missing', async () => {
      const manager = createBatchJobManager({ runner: successRunner() });
      await expect(manager.retryFailed('job-missing')).rejects.toThrow(/Job not found/);
      const queued = await manager.createJob({ files: ['/a.md'] });
      await expect(manager.retryFailed(queued.id)).rejects.toThrow(/no failed or cancelled files/);
      await manager.startJob(queued.id);
      await manager.waitForJob(queued.id);
      await expect(manager.retryFailed(queued.id)).rejects.toThrow(/no failed or cancelled files/);
    });
  });

  describe('cancelJob', () => {
    test('cancels a queued job immediately and resolves waiters', async () => {
      const calls = [];
      const store = createStore();
      const manager = createBatchJobManager({ store, runner: successRunner(calls) });
      const job = await manager.createJob({ files: ['/a.md', '/b.md'] });
      const wait = manager.waitForJob(job.id);

      const cancelled = await manager.cancelJob(job.id);
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.files.map((file) => file.status)).toEqual(['cancelled', 'cancelled']);
      expect(cancelled.cancelledFiles).toBe(2);
      expect(cancelled.completedFiles).toBe(0);
      expect(typeof cancelled.finishedAt).toBe('number');

      const final = await wait;
      expect(final.status).toBe('cancelled');
      expect(calls).toHaveLength(0);
      expect(store.data.batchJobs[0].status).toBe('cancelled');
      await expect(manager.startJob(job.id)).rejects.toThrow(/not queued/);

      const again = await manager.cancelJob(job.id);
      expect(again).toEqual(cancelled);
    });

    test('cancels a running job: pending files become cancelled, signal aborts, current file finishes', async () => {
      const calls = [];
      const gates = [];
      const manager = createBatchJobManager({
        runner: async (job, file, context) => {
          calls.push({ file: file.inputPath, signal: context.signal });
          const gate = createDeferred();
          gates.push(gate);
          return gate.promise;
        },
      });
      const job = await manager.createJob({
        files: ['/a.md', '/b.md', '/c.md', '/d.md'],
        concurrency: 1,
      });
      await manager.startJob(job.id);
      await waitUntil(() => calls.length === 1, 'first runner started');
      expect(calls[0].signal.aborted).toBe(false);

      const wait = manager.waitForJob(job.id);
      const snapshot = await manager.cancelJob(job.id);
      expect(snapshot.status).toBe('running');
      expect(snapshot.files.map((file) => file.status)).toEqual([
        'running',
        'cancelled',
        'cancelled',
        'cancelled',
      ]);
      expect(snapshot.cancelledFiles).toBe(3);
      expect(calls[0].signal.aborted).toBe(true);
      expect(calls[0].signal.cancelled).toBe(true);
      expect(typeof calls[0].signal.reason).toBe('object');
      expect(() => calls[0].signal.throwIfAborted()).toThrow(/cancelled/);

      gates[0].resolve({ success: true });
      const final = await wait;
      expect(final.status).toBe('cancelled');
      expect(final.completedFiles).toBe(1);
      expect(final.cancelledFiles).toBe(3);
      expect(final.failedFiles).toBe(0);
      expect(final.files.map((file) => file.status)).toEqual([
        'done',
        'cancelled',
        'cancelled',
        'cancelled',
      ]);
      expect(calls).toHaveLength(1);
    });

    test('treats an in-flight failure after cancellation as cancelled, not failed', async () => {
      let gate;
      const manager = createBatchJobManager({
        runner: async () => {
          gate = createDeferred();
          return gate.promise;
        },
      });
      const job = await manager.createJob({ files: ['/a.md', '/b.md'], concurrency: 1 });
      await manager.startJob(job.id);
      await waitUntil(() => Boolean(gate), 'runner started');

      await manager.cancelJob(job.id);
      gate.reject(new Error('interrupted'));
      const final = await manager.waitForJob(job.id);
      expect(final.status).toBe('cancelled');
      expect(final.failedFiles).toBe(0);
      expect(final.cancelledFiles).toBe(2);
      expect(final.files[0].status).toBe('cancelled');
      expect(final.files[0]).not.toHaveProperty('error');
    });

    test('cancels multiple in-flight files and marks remaining pending files cancelled', async () => {
      const gates = [];
      const calls = [];
      const manager = createBatchJobManager({
        runner: async (job, file) => {
          calls.push(file.inputPath);
          const gate = createDeferred();
          gates.push(gate);
          return gate.promise;
        },
      });
      const job = await manager.createJob({
        files: ['/1.md', '/2.md', '/3.md', '/4.md'],
        concurrency: 2,
      });
      await manager.startJob(job.id);
      await waitUntil(() => calls.length === 2, 'two runners started');
      const wait = manager.waitForJob(job.id);

      const snapshot = await manager.cancelJob(job.id);
      expect(snapshot.status).toBe('running');
      expect(snapshot.cancelledFiles).toBe(2);
      expect(snapshot.files.map((file) => file.status)).toEqual([
        'running',
        'running',
        'cancelled',
        'cancelled',
      ]);

      gates[0].resolve({ success: true });
      gates[1].resolve({ success: true });
      const final = await wait;
      expect(final.status).toBe('cancelled');
      expect(final.completedFiles).toBe(2);
      expect(final.cancelledFiles).toBe(2);
      expect(final.files.map((file) => file.status)).toEqual([
        'done',
        'done',
        'cancelled',
        'cancelled',
      ]);
      expect(calls).toHaveLength(2);
    });

    test('reports completed when every file finishes despite a cancel request', async () => {
      let gate;
      const manager = createBatchJobManager({
        runner: async () => {
          gate = createDeferred();
          return gate.promise;
        },
      });
      const job = await manager.createJob({ files: ['/a.md'] });
      await manager.startJob(job.id);
      await waitUntil(() => Boolean(gate), 'runner started');

      const wait = manager.waitForJob(job.id);
      await manager.cancelJob(job.id);
      gate.resolve({ success: true });
      const final = await wait;
      expect(final.status).toBe('completed');
      expect(final.completedFiles).toBe(1);
      expect(final.cancelledFiles).toBe(0);
    });

    test('cancelling a finished job is a no-op', async () => {
      const manager = createBatchJobManager({ runner: successRunner() });
      const job = await manager.createJob({ files: ['/a.md'] });
      await manager.startJob(job.id);
      const final = await manager.waitForJob(job.id);
      const before = await manager.getJob(job.id);

      const after = await manager.cancelJob(job.id);
      expect(after).toEqual(before);
      expect(after.status).toBe('completed');
      expect(final.status).toBe('completed');
    });

    test('rejects cancelling a missing job', async () => {
      const manager = createBatchJobManager();
      await expect(manager.cancelJob('job-missing')).rejects.toThrow(/Job not found/);
    });
  });

  describe('concurrency', () => {
    test('never runs more than the configured number of concurrent files', async () => {
      const gates = [];
      const started = [];
      let active = 0;
      let maxActive = 0;
      const manager = createBatchJobManager({
        runner: async (job, file) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          started.push(file.inputPath);
          const gate = createDeferred();
          gates.push(gate);
          await gate.promise;
          active -= 1;
          return { success: true };
        },
      });
      const job = await manager.createJob({
        files: ['/1.md', '/2.md', '/3.md', '/4.md', '/5.md', '/6.md'],
        concurrency: 2,
      });
      await manager.startJob(job.id);
      await waitUntil(() => gates.length === 2, 'two concurrent runners');
      expect(active).toBe(2);
      expect(maxActive).toBe(2);

      for (let i = 0; i < 6; i += 1) {
        await waitUntil(() => gates.length > i, `gate ${i}`);
        gates[i].resolve();
        await flush();
        expect(maxActive).toBeLessThanOrEqual(2);
      }

      const final = await manager.waitForJob(job.id);
      expect(final.status).toBe('completed');
      expect(started).toHaveLength(6);
      expect(maxActive).toBe(2);
      expect(active).toBe(0);
    });

    test('runs files sequentially when concurrency is 1', async () => {
      const gates = [];
      const started = [];
      const manager = createBatchJobManager({
        runner: async (job, file) => {
          started.push(file.inputPath);
          const gate = createDeferred();
          gates.push(gate);
          return gate.promise;
        },
      });
      const job = await manager.createJob({
        files: ['/1.md', '/2.md', '/3.md'],
        concurrency: 1,
      });
      await manager.startJob(job.id);

      for (let i = 0; i < 3; i += 1) {
        await waitUntil(() => gates.length === i + 1, `runner ${i + 1}`);
        expect(started).toHaveLength(i + 1);
        gates[i].resolve({ success: true });
      }
      const final = await manager.waitForJob(job.id);
      expect(final.status).toBe('completed');
      expect(started).toEqual(['/1.md', '/2.md', '/3.md']);
    });
  });

  describe('removeJob and clearFinished', () => {
    test('removes a queued job, persists the removal and rejects its waiters', async () => {
      const store = createStore();
      const manager = createBatchJobManager({ store, runner: successRunner() });
      const queued = await manager.createJob({ files: ['/a.md'] });
      const wait = manager.waitForJob(queued.id);

      expect(await manager.removeJob('job-missing')).toBe(false);
      expect(await manager.removeJob(queued.id)).toBe(true);
      await expect(wait).rejects.toThrow(/removed/);
      expect(await manager.getJob(queued.id)).toBeNull();
      expect(store.data.batchJobs).toEqual([]);
      expect(await manager.removeJob(queued.id)).toBe(false);
    });

    test('refuses to remove a running job but removes it after completion', async () => {
      let gate;
      const manager = createBatchJobManager({
        runner: async () => {
          gate = createDeferred();
          return gate.promise;
        },
      });
      const job = await manager.createJob({ files: ['/a.md'] });
      await manager.startJob(job.id);
      await waitUntil(() => Boolean(gate), 'runner started');

      expect(await manager.removeJob(job.id)).toBe(false);
      expect(await manager.getJob(job.id)).not.toBeNull();

      gate.resolve({ success: true });
      await manager.waitForJob(job.id);
      expect(await manager.removeJob(job.id)).toBe(true);
      expect(await manager.getJob(job.id)).toBeNull();
    });

    test('clearFinished keeps queued and running jobs and removes other finished jobs', async () => {
      const gates = [];
      const store = createStore();
      const manager = createBatchJobManager({
        store,
        runner: async (job, file) => {
          if (file.inputPath === '/hold.md') {
            const gate = createDeferred();
            gates.push(gate);
            return gate.promise;
          }
          if (file.inputPath === '/fail.md') throw new Error('nope');
          return { success: true };
        },
      });

      const running = await manager.createJob({ files: ['/hold.md'] });
      await manager.startJob(running.id);
      await waitUntil(() => gates.length === 1, 'hold runner');
      const queued = await manager.createJob({ files: ['/q.md'] });
      const cancelled = await manager.createJob({ files: ['/c.md'] });
      await manager.cancelJob(cancelled.id);
      const completed = await manager.createJob({ files: ['/ok.md'] });
      await manager.startJob(completed.id);
      await manager.waitForJob(completed.id);
      const failed = await manager.createJob({ files: ['/fail.md'] });
      await manager.startJob(failed.id);
      await manager.waitForJob(failed.id);

      expect(await manager.listJobs()).toHaveLength(5);
      const removed = await manager.clearFinished();
      expect(removed).toBe(3);
      const remaining = await manager.listJobs();
      expect(remaining.map((job) => job.id).sort()).toEqual([queued.id, running.id].sort());
      expect(store.data.batchJobs.map((job) => job.id).sort()).toEqual(
        [queued.id, running.id].sort()
      );

      gates[0].resolve({ success: true });
      await manager.waitForJob(running.id);
      expect(await manager.clearFinished()).toBe(1);
      expect((await manager.listJobs()).map((job) => job.id)).toEqual([queued.id]);
      expect(await manager.clearFinished()).toBe(0);
    });
  });

  describe('subscribe', () => {
    test('emits created, updated and finished events and supports unsubscribe', async () => {
      const manager = createBatchJobManager({ runner: successRunner() });
      const events = [];
      const unsubscribe = manager.subscribe((event) => events.push(event));

      const job = await manager.createJob({ files: ['/a.md'] });
      await manager.startJob(job.id);
      await manager.waitForJob(job.id);

      expect(events.map((event) => event.type)).toEqual(
        expect.arrayContaining(['created', 'updated', 'finished'])
      );
      expect(events[0]).toEqual(
        expect.objectContaining({ type: 'created', job: expect.objectContaining({ id: job.id }) })
      );
      const finished = events.find((event) => event.type === 'finished');
      expect(finished.job.status).toBe('completed');
      expect(finished.job.completedFiles).toBe(1);

      expect(typeof unsubscribe).toBe('function');
      unsubscribe();
      const count = events.length;
      await manager.createJob({ files: ['/b.md'] });
      expect(events).toHaveLength(count);
    });

    test('emits removed and cleared events with identifiers', async () => {
      const manager = createBatchJobManager({ runner: successRunner() });
      const events = [];
      manager.subscribe((event) => events.push(event));

      const removedJob = await manager.createJob({ files: ['/a.md'] });
      await manager.removeJob(removedJob.id);
      expect(events[events.length - 1]).toEqual({
        type: 'removed',
        job: null,
        jobId: removedJob.id,
      });

      const clearedJob = await manager.createJob({ files: ['/b.md'] });
      await manager.cancelJob(clearedJob.id);
      await manager.clearFinished();
      expect(events[events.length - 1]).toEqual({
        type: 'cleared',
        job: null,
        removedIds: [clearedJob.id],
      });
    });

    test('isolates listener errors and event mutations', async () => {
      const manager = createBatchJobManager({ runner: successRunner() });
      const seen = [];
      manager.subscribe(() => {
        throw new Error('listener exploded');
      });
      manager.subscribe((event) => {
        event.job.status = 'failed';
        seen.push(event.type);
      });
      manager.subscribe(() => {});

      const job = await manager.createJob({ files: ['/a.md'] });
      await manager.startJob(job.id);
      const final = await manager.waitForJob(job.id);
      expect(final.status).toBe('completed');
      expect(seen).toContain('created');
      expect(seen).toContain('finished');
    });

    test('rejects non-function listeners', () => {
      const manager = createBatchJobManager();
      expect(() => manager.subscribe('nope')).toThrow(/Listener must be a function/);
    });
  });

  describe('persistence resilience, corrupt data and pruning', () => {
    test('handles corrupt or missing stored data gracefully', async () => {
      expect(await createBatchJobManager({ store: createStore() }).listJobs()).toEqual([]);
      expect(
        await createBatchJobManager({ store: createStore({ batchJobs: 'garbage' }) }).listJobs()
      ).toEqual([]);
      expect(
        await createBatchJobManager({ store: createStore({ batchJobs: { a: 1 } }) }).listJobs()
      ).toEqual([]);
      expect(
        await createBatchJobManager({ store: createStore({ batchJobs: null }) }).listJobs()
      ).toEqual([]);
    });

    test('drops malformed jobs and files, dedupes ids and recomputes counters on load', async () => {
      const store = createStore({
        batchJobs: [
          null,
          42,
          'garbage',
          { id: 'job-no-files', files: 'nope' },
          { id: '', files: [{ inputPath: '/a.md' }] },
          {
            id: 'job-valid',
            recipeId: 'batch-1',
            recipeName: 'My recipe',
            operation: 'convert',
            options: { toc: true },
            outputDir: '/out',
            status: 'completed',
            createdAt: 100,
            updatedAt: 200,
            startedAt: 110,
            finishedAt: 190,
            concurrency: 99,
            files: [
              { inputPath: '/a.md', status: 'done', attempts: 1, finishedAt: 150 },
              'not-an-object',
              { inputPath: '', status: 'done' },
              { inputPath: '/b.md', status: 'failed', attempts: 2, error: 'boom' },
            ],
          },
          {
            id: 'job-valid',
            files: [{ inputPath: '/dup.md', status: 'pending' }],
          },
          {
            id: 'job-empty-files',
            files: [{ inputPath: '' }],
          },
          {
            id: 'job-bad-fields',
            files: [{ inputPath: '/c.md' }],
            status: 'weird',
            createdAt: 'not-a-number',
          },
        ],
      });
      const manager = createBatchJobManager({ store, now: () => 5000 });
      const jobs = await manager.listJobs();
      expect(jobs.map((job) => job.id).sort()).toEqual(['job-bad-fields', 'job-valid']);

      const valid = await manager.getJob('job-valid');
      expect(valid).toMatchObject({
        id: 'job-valid',
        recipeId: 'batch-1',
        recipeName: 'My recipe',
        operation: 'convert',
        options: { toc: true },
        outputDir: '/out',
        status: 'completed',
        createdAt: 100,
        updatedAt: 200,
        startedAt: 110,
        finishedAt: 190,
        totalFiles: 2,
        completedFiles: 1,
        failedFiles: 1,
        cancelledFiles: 0,
        concurrency: 8,
      });
      expect(valid.files).toHaveLength(2);
      expect(valid.files[0]).toMatchObject({
        id: 'job-valid-file-0',
        inputPath: '/a.md',
        status: 'done',
        attempts: 1,
        finishedAt: 150,
        options: { toc: true },
      });
      expect(valid.files[1]).toMatchObject({
        id: 'job-valid-file-3',
        inputPath: '/b.md',
        status: 'failed',
        attempts: 2,
        error: 'boom',
      });

      const badFields = await manager.getJob('job-bad-fields');
      expect(badFields).toMatchObject({
        id: 'job-bad-fields',
        status: 'failed',
        createdAt: 5000,
        updatedAt: 5000,
        startedAt: null,
        finishedAt: null,
        totalFiles: 1,
        completedFiles: 0,
        failedFiles: 0,
        cancelledFiles: 0,
        concurrency: 2,
      });
      expect(badFields.files[0]).toMatchObject({
        id: 'job-bad-fields-file-0',
        inputPath: '/c.md',
        status: 'pending',
        attempts: 0,
        options: {},
      });
    });

    test('keeps working and exposes lastPersistError when the store fails', async () => {
      const data = {};
      let shouldFail = true;
      const store = {
        get: (key, fallback) => (data[key] === undefined ? fallback : data[key]),
        set: (key, value) => {
          if (shouldFail) throw new Error('disk full');
          data[key] = value;
        },
      };
      const manager = createBatchJobManager({
        store,
        runner: async () => ({ success: true }),
      });
      expect(manager.lastPersistError).toBeNull();

      const job = await manager.createJob({ files: ['/a.md'] });
      expect(manager.lastPersistError).toBeInstanceOf(Error);
      expect(manager.lastPersistError.message).toBe('disk full');
      expect(await manager.getJob(job.id)).not.toBeNull();

      await manager.startJob(job.id);
      const final = await manager.waitForJob(job.id);
      expect(final.status).toBe('completed');
      expect(manager.lastPersistError.message).toBe('disk full');

      shouldFail = false;
      const other = await manager.createJob({ files: ['/b.md'] });
      expect(manager.lastPersistError).toBeNull();
      expect(data.batchJobs.map((entry) => entry.id).sort()).toEqual([job.id, other.id].sort());
    });

    test('treats a store read failure as an empty store and surfaces the error', async () => {
      const store = {
        get: () => {
          throw new Error('read failed');
        },
        set: () => {},
      };
      const manager = createBatchJobManager({ store });
      expect(await manager.listJobs()).toEqual([]);
      expect(manager.lastPersistError).toBeInstanceOf(Error);
      expect(manager.lastPersistError.message).toBe('read failed');
    });

    test('prunes finished jobs beyond maxJobs while keeping active jobs', async () => {
      const clock = createClock(1000);
      const store = createStore();
      let holdGate;
      const manager = createBatchJobManager({
        store,
        now: clock.now,
        maxJobs: 2,
        runner: async (job, file) => {
          if (file.inputPath === '/hold.md') {
            holdGate = createDeferred();
            return holdGate.promise;
          }
          return { success: true };
        },
      });

      const running = await manager.createJob({ files: ['/hold.md'] });
      await manager.startJob(running.id);
      await waitUntil(() => Boolean(holdGate), 'hold runner');

      const finishedIds = [];
      for (let i = 0; i < 3; i += 1) {
        const job = await manager.createJob({ files: [`/f${i}.md`] });
        await manager.startJob(job.id);
        await manager.waitForJob(job.id);
        finishedIds.push(job.id);
      }

      let jobs = await manager.listJobs();
      expect(jobs).toHaveLength(3);
      expect(jobs.map((job) => job.id)).toEqual(
        expect.arrayContaining([running.id, finishedIds[1], finishedIds[2]])
      );
      expect(jobs.find((job) => job.id === finishedIds[0])).toBeUndefined();

      const queued = await manager.createJob({ files: ['/q.md'] });
      jobs = await manager.listJobs();
      expect(jobs).toHaveLength(4);
      expect(jobs.some((job) => job.id === queued.id)).toBe(true);
      expect(store.data.batchJobs).toHaveLength(4);

      holdGate.resolve({ success: true });
      await manager.waitForJob(running.id);
      jobs = await manager.listJobs();
      expect(jobs).toHaveLength(3);
      expect(jobs.map((job) => job.id)).toEqual(
        expect.arrayContaining([queued.id, running.id, finishedIds[2]])
      );
      expect(jobs.find((job) => job.id === finishedIds[1])).toBeUndefined();
      expect(store.data.batchJobs).toHaveLength(3);
    });

    test('persists job state transitions (cancel and completion) to the store', async () => {
      const store = createStore();
      let gate;
      const manager = createBatchJobManager({
        store,
        runner: async () => {
          gate = createDeferred();
          return gate.promise;
        },
      });
      const job = await manager.createJob({ files: ['/a.md', '/b.md'], concurrency: 1 });
      await manager.startJob(job.id);
      await waitUntil(() => Boolean(gate), 'runner started');
      await manager.cancelJob(job.id);
      let stored = store.data.batchJobs[0];
      expect(stored.status).toBe('running');
      expect(stored.files.map((file) => file.status)).toEqual(['running', 'cancelled']);

      gate.resolve({ success: true });
      await manager.waitForJob(job.id);
      stored = store.data.batchJobs[0];
      expect(stored.status).toBe('cancelled');
      expect(stored.files.map((file) => file.status)).toEqual(['done', 'cancelled']);
      expect(stored.completedFiles).toBe(1);
      expect(stored.cancelledFiles).toBe(1);
    });
  });
});

const fs = require('fs');
const os = require('os');
const path = require('path');
const { simpleGit } = require('simple-git');
const GitOperations = require('../../src/main/GitOperations');

// macOS/Windows CI runners run git init + commits noticeably slower than Linux;
// the default 5 s Jest hook timeout is too tight for the per-test repo setup.
jest.setTimeout(60000);

describe('GitOperations', () => {
  let tmpDir, filePath;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitops_'));
    const git = simpleGit(tmpDir);
    await git.init();
    await git.addConfig('user.name', 'Test User');
    await git.addConfig('user.email', 'test@example.com');
    filePath = path.join(tmpDir, 'file.txt');
    fs.writeFileSync(filePath, 'line1\n');
    await git.add(['file.txt']);
    await git.commit('initial commit');
  });

  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  describe('diff', () => {
    test('returns full working-tree diff when no file given', async () => {
      fs.writeFileSync(filePath, 'line1\nline2\n');
      const result = await GitOperations.diff(tmpDir);
      expect(typeof result).toBe('string');
      expect(result).toContain('file.txt');
      expect(result).toContain('+line2');
    });

    test('returns diff scoped to a single file', async () => {
      fs.writeFileSync(filePath, 'line1\nline2\n');
      const result = await GitOperations.diff(tmpDir, 'file.txt');
      expect(typeof result).toBe('string');
      expect(result).toContain('+line2');
    });

    test('returns error object for non-git directory', async () => {
      const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notgit_'));
      const result = await GitOperations.diff(nonGitDir);
      expect(result).toHaveProperty('error');
      fs.rmSync(nonGitDir, { recursive: true, force: true });
    });

    test('includes staged changes when againstHead is true', async () => {
      fs.writeFileSync(filePath, 'line1\nline2\n');
      await simpleGit(tmpDir).add('file.txt');

      const unstaged = await GitOperations.diff(tmpDir, 'file.txt');
      expect(unstaged).toBe('');

      const againstHead = await GitOperations.diff(tmpDir, 'file.txt', true);
      expect(againstHead).toContain('+line2');
    });

    test('returns error object for non-git directory when againstHead is true', async () => {
      const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notgit_'));
      const result = await GitOperations.diff(nonGitDir, null, true);
      expect(result).toHaveProperty('error');
      fs.rmSync(nonGitDir, { recursive: true, force: true });
    });
  });

  describe('hunk staging / discarding', () => {
    const { parseUnifiedDiff, buildHunkPatch } = require('../../src/utils/git-diff-parser');

    function makeTwoHunkChange() {
      const long = Array.from({ length: 8 }, (_, i) => `context-${i + 1}`).join('\n');
      const initial = ['alpha 1', long, 'omega 1'].join('\n') + '\n';
      const updated = ['alpha 2', long, 'omega 2'].join('\n') + '\n';
      fs.writeFileSync(filePath, initial);
      return { initial, updated };
    }

    test('stageHunk stages only the selected hunk', async () => {
      const { updated } = makeTwoHunkChange();
      await simpleGit(tmpDir).add('file.txt');
      await simpleGit(tmpDir).commit('base');
      fs.writeFileSync(filePath, updated);

      const diffText = await GitOperations.diff(tmpDir, 'file.txt');
      const files = parseUnifiedDiff(diffText);
      expect(files[0].hunks).toHaveLength(2);
      const patch = buildHunkPatch(files[0], files[0].hunks[0]);

      const result = await GitOperations.stageHunk(tmpDir, patch);
      expect(result).not.toHaveProperty('error');
      const staged = await simpleGit(tmpDir).diff(['--cached']);
      expect(staged).toContain('alpha 2');
      expect(staged).not.toContain('omega 2');
      // Working tree still has both edits.
      const worktree = await GitOperations.diff(tmpDir, 'file.txt');
      expect(worktree).toContain('omega 2');
    });

    test('discardHunk reverses only the selected unstaged hunk', async () => {
      const { updated } = makeTwoHunkChange();
      await simpleGit(tmpDir).add('file.txt');
      await simpleGit(tmpDir).commit('base');
      fs.writeFileSync(filePath, updated);

      const diffText = await GitOperations.diff(tmpDir, 'file.txt');
      const files = parseUnifiedDiff(diffText);
      const patch = buildHunkPatch(files[0], files[0].hunks[1]);
      const result = await GitOperations.discardHunk(tmpDir, patch);
      expect(result).not.toHaveProperty('error');
      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toContain('alpha 2');
      expect(content).toContain('omega 1');
    });

    test('returns error for empty or invalid patches and non-git dirs', async () => {
      expect(await GitOperations.stageHunk(tmpDir, '')).toHaveProperty('error');
      expect(await GitOperations.stageHunk(tmpDir, 'not a patch')).toHaveProperty('error');
      const nonGit = fs.mkdtempSync(path.join(os.tmpdir(), 'notgit_'));
      expect(await GitOperations.stageHunk(nonGit, 'diff --git a/x b/x\n')).toHaveProperty('error');
      fs.rmSync(nonGit, { recursive: true, force: true });
    });
  });

  describe('branches', () => {
    test('returns local branch summary with current branch set', async () => {
      const result = await GitOperations.branches(tmpDir);
      expect(result).toHaveProperty('all');
      expect(result).toHaveProperty('current');
      expect(result).toHaveProperty('branches');
      expect(result.all).toContain(result.current);
    });

    test('returns error object for non-git directory', async () => {
      const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notgit_'));
      const result = await GitOperations.branches(nonGitDir);
      expect(result).toHaveProperty('error');
      fs.rmSync(nonGitDir, { recursive: true, force: true });
    });
  });

  describe('checkoutBranch', () => {
    test('creates and switches to a new branch when isNew is true', async () => {
      const result = await GitOperations.checkoutBranch(tmpDir, 'feature-x', true);
      expect(result).not.toHaveProperty('error');
      const branchInfo = await GitOperations.branches(tmpDir);
      expect(branchInfo.current).toBe('feature-x');
    });

    test('switches to an existing branch when isNew is false', async () => {
      const initialBranches = await GitOperations.branches(tmpDir);
      const original = initialBranches.current;
      await GitOperations.checkoutBranch(tmpDir, 'feature-y', true);
      const result = await GitOperations.checkoutBranch(tmpDir, original, false);
      expect(result).not.toHaveProperty('error');
      const branchInfo = await GitOperations.branches(tmpDir);
      expect(branchInfo.current).toBe(original);
    });

    test('returns error object when checking out a nonexistent branch', async () => {
      const result = await GitOperations.checkoutBranch(tmpDir, 'does-not-exist', false);
      expect(result).toHaveProperty('error');
    });
  });

  describe('push', () => {
    test('returns error object when no remote is configured', async () => {
      const result = await GitOperations.push(tmpDir);
      expect(result).toHaveProperty('error');
    });
  });

  describe('pull', () => {
    test('returns error object when no remote is configured', async () => {
      const result = await GitOperations.pull(tmpDir);
      expect(result).toHaveProperty('error');
    });
  });

  describe('runGit', () => {
    test('runs git in the given directory and returns stdout', async () => {
      const result = await GitOperations.runGit(tmpDir, ['rev-parse', '--is-inside-work-tree']);
      expect(result.ok).toBe(true);
      expect(result.stdout.trim()).toBe('true');
      expect(result.stderr).toBe('');
      expect(result.error).toBeNull();
    });

    test('returns stderr error for failing git commands', async () => {
      const result = await GitOperations.runGit(tmpDir, ['rev-parse', '--verify', 'nope']);
      expect(result.ok).toBe(false);
      expect(result.error).toEqual(expect.any(String));
      expect(result.stderr.length).toBeGreaterThan(0);
    });

    test('rejects invalid directories and argument lists without spawning git', async () => {
      expect(await GitOperations.runGit('', ['status'])).toMatchObject({
        ok: false,
        error: 'Invalid directory',
      });
      expect(await GitOperations.runGit(null, ['status'])).toMatchObject({
        ok: false,
        error: 'Invalid directory',
      });
      expect(await GitOperations.runGit(tmpDir, 'status')).toMatchObject({
        ok: false,
        error: 'Invalid arguments',
      });
      expect(await GitOperations.runGit(tmpDir, ['status', 42])).toMatchObject({
        ok: false,
        error: 'Invalid arguments',
      });
    });
  });

  describe('merge-conflict helpers', () => {
    async function createMergeConflict() {
      const git = simpleGit(tmpDir);
      const baseBranch = (await git.revparse(['--abbrev-ref', 'HEAD'])).trim();
      await git.checkoutLocalBranch('feature');
      fs.writeFileSync(filePath, 'feature version\n');
      await git.add(['file.txt']);
      await git.commit('feature change');
      await git.checkout(baseBranch);
      fs.writeFileSync(filePath, 'master version\n');
      await git.add(['file.txt']);
      await git.commit('master change');
      const merge = await GitOperations.runGit(tmpDir, ['merge', 'feature']);
      expect(merge.ok).toBe(false);
      return baseBranch;
    }

    test('listConflicts returns an empty list for a clean repository', async () => {
      expect(await GitOperations.listConflicts(tmpDir)).toEqual({ files: [] });
    });

    test('listConflicts reports unmerged files during a merge conflict', async () => {
      await createMergeConflict();
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).toContain('<<<<<<<');
      expect(content).toContain('=======');
      expect(content).toContain('>>>>>>>');

      const result = await GitOperations.listConflicts(tmpDir);
      expect(result).toEqual({ files: ['file.txt'] });
    });

    test('listConflicts reports an error for a non-git directory', async () => {
      const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notgit_'));
      const result = await GitOperations.listConflicts(nonGitDir);
      expect(result.files).toEqual([]);
      expect(result.error).toEqual(expect.any(String));
      fs.rmSync(nonGitDir, { recursive: true, force: true });
    });

    test('resolveConflict with ours keeps our content, stages it and clears the conflict', async () => {
      await createMergeConflict();
      const unmergedBefore = await GitOperations.runGit(tmpDir, ['ls-files', '-u']);
      expect(unmergedBefore.stdout.trim().length).toBeGreaterThan(0);

      const result = await GitOperations.resolveConflict(tmpDir, 'file.txt', 'ours');
      expect(result).not.toHaveProperty('error');
      expect(fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n')).toBe('master version\n');
      expect((await GitOperations.listConflicts(tmpDir)).files).toEqual([]);
      const unmergedAfter = await GitOperations.runGit(tmpDir, ['ls-files', '-u']);
      expect(unmergedAfter.stdout).toBe('');
    });

    test('resolveConflict with theirs keeps their content and stages it', async () => {
      await createMergeConflict();
      const result = await GitOperations.resolveConflict(tmpDir, 'file.txt', 'theirs');
      expect(result).not.toHaveProperty('error');
      expect(fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n')).toBe('feature version\n');
      expect((await GitOperations.listConflicts(tmpDir)).files).toEqual([]);
      const staged = await simpleGit(tmpDir).diff(['--cached', '--name-only']);
      expect(staged).toContain('file.txt');
    });

    test('resolveConflict rejects invalid strategies', async () => {
      expect(await GitOperations.resolveConflict(tmpDir, 'file.txt', 'both')).toEqual({
        error: 'Invalid strategy',
      });
      expect(await GitOperations.resolveConflict(tmpDir, 'file.txt', 'markers')).toEqual({
        error: 'Invalid strategy',
      });
    });

    test('resolveConflict rejects unsafe or invalid file paths', async () => {
      const badPaths = [
        '',
        '../evil.txt',
        '/etc/passwd',
        'a/../../b',
        '..\\evil.txt',
        'C:\\Windows\\file.txt',
        'a\0b.txt',
        null,
        42,
      ];
      for (const badPath of badPaths) {
        expect(await GitOperations.resolveConflict(tmpDir, badPath, 'ours')).toEqual({
          error: 'Invalid file path',
        });
      }
    });

    test('resolveConflict reports an error for non-git directories and missing files', async () => {
      const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notgit_'));
      expect(await GitOperations.resolveConflict(nonGitDir, 'file.txt', 'ours')).toMatchObject({
        error: expect.any(String),
      });
      fs.rmSync(nonGitDir, { recursive: true, force: true });

      expect(await GitOperations.resolveConflict(tmpDir, 'missing.txt', 'ours')).toMatchObject({
        error: expect.any(String),
      });
    });
  });

  describe('logGraph', () => {
    test('returns graph text and parsed entries for the current history', async () => {
      const result = await GitOperations.logGraph(tmpDir);
      expect(result.error).toBeUndefined();
      expect(result.text).toContain('\x1f');
      expect(result.entries).toHaveLength(1);
      expect(result.entries[0]).toMatchObject({
        graph: '*',
        author: 'Test User',
        subject: 'initial commit',
      });
      expect(result.entries[0].hash).toMatch(/^[0-9a-f]{7,40}$/);
      expect(result.entries[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(
        result.entries[0].decorations.some(
          (decoration) => decoration === 'HEAD' || decoration.startsWith('HEAD -> ')
        )
      ).toBe(true);
    });

    test('includes commits from all branches and honours maxCount', async () => {
      const git = simpleGit(tmpDir);
      const baseBranch = (await git.revparse(['--abbrev-ref', 'HEAD'])).trim();
      fs.writeFileSync(filePath, 'second\n');
      await git.add(['file.txt']);
      await git.commit('second commit');
      await git.checkoutLocalBranch('feature');
      fs.writeFileSync(filePath, 'feature\n');
      await git.add(['file.txt']);
      await git.commit('feature commit');
      await git.checkout(baseBranch);
      fs.writeFileSync(filePath, 'base extra\n');
      await git.add(['file.txt']);
      await git.commit('base extra commit');

      const all = await GitOperations.logGraph(tmpDir, 20);
      expect(all.error).toBeUndefined();
      expect(all.entries).toHaveLength(4);
      const subjects = all.entries.map((entry) => entry.subject);
      expect(subjects).toContain('initial commit');
      expect(subjects).toContain('second commit');
      expect(subjects).toContain('feature commit');
      expect(subjects).toContain('base extra commit');
      // Graph continuation lines are present but not turned into entries.
      expect(all.text.split('\n').length).toBeGreaterThan(all.entries.length);

      const limited = await GitOperations.logGraph(tmpDir, 2);
      expect(limited.error).toBeUndefined();
      expect(limited.entries).toHaveLength(2);
    });

    test('validates maxCount', async () => {
      const invalidCounts = [0, -1, 201, 1.5, '10', null];
      for (const maxCount of invalidCounts) {
        const result = await GitOperations.logGraph(tmpDir, maxCount);
        expect(result).toEqual({ entries: [], text: '', error: 'Invalid maxCount' });
      }
    });

    test('returns an error shape for non-git and empty repositories', async () => {
      const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notgit_'));
      const result = await GitOperations.logGraph(nonGitDir);
      expect(result.entries).toEqual([]);
      expect(result.text).toBe('');
      expect(result.error).toEqual(expect.any(String));
      fs.rmSync(nonGitDir, { recursive: true, force: true });

      const emptyRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'emptygit_'));
      await simpleGit(emptyRepo).init();
      const emptyResult = await GitOperations.logGraph(emptyRepo);
      expect(emptyResult.entries).toEqual([]);
      expect(emptyResult.text).toBe('');
      fs.rmSync(emptyRepo, { recursive: true, force: true });
    });
  });
});

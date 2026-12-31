const fs = require('fs');
const os = require('os');
const path = require('path');
const { simpleGit } = require('simple-git');
const GitOperations = require('../../src/main/GitOperations');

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
});

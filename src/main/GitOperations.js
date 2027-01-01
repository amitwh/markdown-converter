const { simpleGit } = require('simple-git');
const { execFile } = require('child_process');
const { parseGitGraphLog } = require('../utils/git-graph');

/** Apply a unified-diff patch via `git apply -` using stdin (no shell). */
function applyGitPatch(dir, patch, { cached = false, reverse = false } = {}) {
  return new Promise((resolve) => {
    if (typeof patch !== 'string' || patch.trim().length === 0) {
      resolve({ error: 'Empty patch' });
      return;
    }
    if (patch.length > 2 * 1024 * 1024) {
      resolve({ error: 'Patch is too large' });
      return;
    }
    const args = ['apply', '--whitespace=nowarn'];
    if (cached) args.push('--cached');
    if (reverse) args.push('--reverse');
    args.push('-');
    const child = execFile(
      'git',
      args,
      { cwd: dir, maxBuffer: 4 * 1024 * 1024, timeout: 30000 },
      (err, _stdout, stderr) => {
        if (err) {
          const message = (stderr || err.message || 'git apply failed').trim();
          resolve({ error: message.slice(0, 500) });
          return;
        }
        resolve({ ok: true });
      }
    );
    if (child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(patch, 'utf-8');
    }
  });
}

/**
 * Run `git` with an argv array (never a shell) inside `dir`.
 *
 * @param {string} dir repository directory
 * @param {string[]} args git arguments
 * @param {number} [timeoutMs]
 * @param {number} [maxBuffer]
 * @returns {Promise<{ok:boolean, stdout:string, stderr:string, error:string|null}>}
 */
function runGit(dir, args, timeoutMs = 10000, maxBuffer = 2 * 1024 * 1024) {
  return new Promise((resolve) => {
    if (typeof dir !== 'string' || dir.trim().length === 0) {
      resolve({ ok: false, stdout: '', stderr: '', error: 'Invalid directory' });
      return;
    }
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
      resolve({ ok: false, stdout: '', stderr: '', error: 'Invalid arguments' });
      return;
    }
    execFile('git', args, { cwd: dir, timeout: timeoutMs, maxBuffer }, (err, stdout, stderr) => {
      const out = typeof stdout === 'string' ? stdout : '';
      const errOut = typeof stderr === 'string' ? stderr : '';
      if (err) {
        const message = (errOut.trim() || err.message || 'git command failed').slice(0, 500);
        resolve({ ok: false, stdout: out, stderr: errOut, error: message });
        return;
      }
      resolve({ ok: true, stdout: out, stderr: errOut, error: null });
    });
  });
}

function isSafeRelativePath(file) {
  if (typeof file !== 'string' || file.length === 0) return false;
  if (file.includes('\0')) return false;
  if (file.startsWith('/') || file.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(file)) return false;
  return !file.split(/[\\/]/).some((segment) => segment === '..');
}

function getGitInstance(dir) {
  return simpleGit(dir);
}

async function getStatus(dir) {
  try {
    const git = getGitInstance(dir);
    return await git.status();
  } catch {
    return { error: 'Not a git repository' };
  }
}

async function stage(dir, files) {
  try {
    const git = getGitInstance(dir);
    await git.add(files);
    return await git.status();
  } catch (err) {
    return { error: err.message };
  }
}

async function commit(dir, message) {
  try {
    const git = getGitInstance(dir);
    return await git.commit(message);
  } catch (err) {
    return { error: err.message };
  }
}

async function log(dir, maxCount = 20) {
  try {
    const git = getGitInstance(dir);
    return await git.log({ maxCount });
  } catch (err) {
    return { error: err.message };
  }
}

// againstHead=true compares the working tree (staged + unstaged) against the last
// commit instead of against the index — used by the Document Compare dialog's
// "Git HEAD" mode. Default behavior (worktree vs index) is unchanged.
async function diff(dir, file, againstHead = false) {
  try {
    const git = getGitInstance(dir);
    if (againstHead) {
      return file ? await git.diff(['HEAD', '--', file]) : await git.diff('HEAD');
    }
    return file ? await git.diff([file]) : await git.diff();
  } catch (err) {
    return { error: err.message };
  }
}

async function branches(dir) {
  try {
    const git = getGitInstance(dir);
    return await git.branchLocal();
  } catch (err) {
    return { error: err.message };
  }
}

async function checkoutBranch(dir, name, isNew) {
  try {
    const git = getGitInstance(dir);
    return isNew ? await git.checkoutLocalBranch(name) : await git.checkout(name);
  } catch (err) {
    return { error: err.message };
  }
}

async function push(dir) {
  try {
    const git = getGitInstance(dir);
    return await git.push();
  } catch (err) {
    return { error: err.message };
  }
}

async function pull(dir) {
  try {
    const git = getGitInstance(dir);
    return await git.pull();
  } catch (err) {
    return { error: err.message };
  }
}

async function stageHunk(dir, patch) {
  try {
    const result = await applyGitPatch(dir, patch, { cached: true });
    if (result.error) return result;
    return await getStatus(dir);
  } catch (err) {
    return { error: err.message };
  }
}

async function discardHunk(dir, patch) {
  try {
    const result = await applyGitPatch(dir, patch, { reverse: true });
    if (result.error) return result;
    return await getStatus(dir);
  } catch (err) {
    return { error: err.message };
  }
}

/** List paths with unresolved merge conflicts (`git diff --name-only --diff-filter=U`). */
async function listConflicts(dir) {
  const result = await runGit(dir, ['diff', '--name-only', '--diff-filter=U']);
  if (!result.ok) return { files: [], error: result.error };
  const files = result.stdout.split(/\r?\n/).filter((line) => line.length > 0);
  return { files };
}

/**
 * Resolve one conflicted file by taking `ours` or `theirs`, then stage it.
 * `file` must be a safe repo-relative path (no absolute path, `..` segment or NUL).
 */
async function resolveConflict(dir, file, strategy) {
  if (strategy !== 'ours' && strategy !== 'theirs') {
    return { error: 'Invalid strategy' };
  }
  if (!isSafeRelativePath(file)) {
    return { error: 'Invalid file path' };
  }
  const checkout = await runGit(dir, ['checkout', `--${strategy}`, '--', file]);
  if (!checkout.ok) return { error: checkout.error };
  const add = await runGit(dir, ['add', '--', file]);
  if (!add.ok) return { error: add.error };
  return await getStatus(dir);
}

/**
 * Return `git log --graph --decorate --all` output plus parsed commit entries.
 * `--all` includes commits reachable from every ref, not only the current branch.
 */
async function logGraph(dir, maxCount = 20) {
  if (!Number.isInteger(maxCount) || maxCount < 1 || maxCount > 200) {
    return { entries: [], text: '', error: 'Invalid maxCount' };
  }
  const result = await runGit(dir, [
    'log',
    '--graph',
    '--decorate',
    '--date=short',
    '--pretty=format:%h%x1f%ad%x1f%an%x1f%d%x1f%s',
    '-n',
    String(maxCount),
    '--all',
  ]);
  if (!result.ok) return { entries: [], text: '', error: result.error };
  const text = result.stdout;
  return { text, entries: parseGitGraphLog(text) };
}

module.exports = {
  runGit,
  listConflicts,
  resolveConflict,
  logGraph,
  getStatus,
  stage,
  commit,
  log,
  diff,
  branches,
  checkoutBranch,
  push,
  pull,
  stageHunk,
  discardHunk,
  applyGitPatch,
};

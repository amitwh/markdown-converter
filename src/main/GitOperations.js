const { simpleGit } = require('simple-git');
const { execFile } = require('child_process');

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

module.exports = {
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

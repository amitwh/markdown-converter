// Escape repo-derived strings (branch/file names, commit messages, git stderr) before
// interpolating them into innerHTML. Quotes are included so attribute contexts
// (data-file, data-branch) cannot be broken out of.
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderGitPanel(
  container,
  {
    gitStatus,
    gitDiff,
    gitStage,
    gitStageHunk,
    gitDiscardHunk,
    gitCommit,
    gitLog,
    gitBranches,
    gitCheckout,
    gitPush,
    gitPull,
    gitConflicts,
    gitResolveConflict,
    gitLogGraph,
  }
) {
  container.innerHTML = `
        <div class="git-panel">
            <div class="git-section">
                <h4 class="git-section-title">Branches</h4>
                <div class="git-branches" id="git-branches">
                    <p class="git-loading">Loading...</p>
                </div>
                <div class="git-branch-new">
                    <input type="text" class="git-branch-input" id="git-branch-input" placeholder="New branch name..." />
                    <button class="git-branch-create-btn" id="git-branch-create-btn">Create</button>
                </div>
                <div class="git-remote-actions">
                    <button class="git-push-btn" id="git-push-btn">Push</button>
                    <button class="git-pull-btn" id="git-pull-btn">Pull</button>
                </div>
                <p class="git-remote-status" id="git-remote-status"></p>
            </div>
            <div class="git-section">
                <h4 class="git-section-title">Changes</h4>
                <div class="git-conflicts hidden" id="git-conflicts"></div>
                <div class="git-changes" id="git-changes">
                    <p class="git-loading">Loading...</p>
                </div>
                <pre class="git-diff-view" id="git-diff-view" style="display:none;"></pre>
            </div>
            <div class="git-section">
                <h4 class="git-section-title">Commit</h4>
                <textarea class="git-commit-input" id="git-commit-msg" placeholder="Commit message..." rows="3"></textarea>
                <button class="git-commit-btn" id="git-commit-btn">Commit</button>
            </div>
            <div class="git-section">
                <h4 class="git-section-title">Recent Commits</h4>
                <div class="git-log" id="git-log"></div>
            </div>
        </div>
    `;

  loadGitStatus();
  loadGitBranches();

  async function loadGitStatus() {
    const status = await gitStatus();
    const changesEl = document.getElementById('git-changes');
    if (!status || !changesEl) return;

    if (status.error) {
      changesEl.innerHTML = `<p class="git-info">${escapeHtml(status.error)}</p>`;
      const conflictsEl = document.getElementById('git-conflicts');
      if (conflictsEl) conflictsEl.classList.add('hidden');
      return;
    }

    const files = [
      ...status.modified.map((f) => ({ file: f, status: 'M', color: '#f59e0b' })),
      ...status.not_added.map((f) => ({ file: f, status: '?', color: '#6b7280' })),
      ...status.created.map((f) => ({ file: f, status: 'A', color: '#10b981' })),
      ...status.deleted.map((f) => ({ file: f, status: 'D', color: '#ef4444' })),
      ...status.staged.map((f) => ({ file: f, status: 'S', color: '#3b82f6' })),
    ];

    if (files.length === 0) {
      changesEl.innerHTML = '<p class="git-info">No changes</p>';
    } else {
      changesEl.innerHTML = files
        .map(
          (f) => `
                <div class="git-file" data-file="${escapeHtml(f.file)}">
                    <span class="git-file-status" style="color:${f.color}">${f.status}</span>
                    <span class="git-file-name">${escapeHtml(f.file)}</span>
                    <button class="git-diff-btn" data-file="${escapeHtml(f.file)}" title="View diff">diff</button>
                    <button class="git-stage-btn" data-file="${escapeHtml(f.file)}" title="Stage file">+</button>
                </div>
            `
        )
        .join('');

      changesEl.querySelectorAll('.git-stage-btn').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          await gitStage([btn.dataset.file]);
          loadGitStatus();
        });
      });

      changesEl.querySelectorAll('.git-diff-btn').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          await showDiff(btn.dataset.file);
        });
      });
    }

    await loadGitConflicts();
    await loadGitLog();
  }

  async function loadGitConflicts() {
    const conflictsEl = document.getElementById('git-conflicts');
    if (!conflictsEl || typeof gitConflicts !== 'function') return;
    const result = await gitConflicts();
    const files = result && Array.isArray(result.files) ? result.files : [];
    if (files.length === 0) {
      conflictsEl.classList.add('hidden');
      conflictsEl.innerHTML = '';
      return;
    }
    conflictsEl.classList.remove('hidden');
    conflictsEl.innerHTML =
      `<div class="git-conflicts-title">Merge conflicts (${files.length})</div>` +
      files
        .map(
          (file) => `
          <div class="git-conflict-row">
            <span class="git-conflict-file">${escapeHtml(file)}</span>
            <span class="git-conflict-actions">
              <button type="button" class="git-conflict-btn" data-file="${escapeHtml(file)}" data-strategy="ours" title="Keep my version and stage it">Use mine</button>
              <button type="button" class="git-conflict-btn" data-file="${escapeHtml(file)}" data-strategy="theirs" title="Take the incoming version and stage it">Use theirs</button>
            </span>
          </div>`
        )
        .join('');
    conflictsEl.querySelectorAll('.git-conflict-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (typeof gitResolveConflict !== 'function') return;
        const strategy = btn.dataset.strategy === 'theirs' ? 'theirs' : 'ours';
        const { showConfirmDialog } = require('../renderer/prompt-dialog');
        const ok = await showConfirmDialog({
          title: strategy === 'ours' ? 'Resolve conflict with your version?' : 'Resolve conflict with incoming version?',
          message: `This replaces "${btn.dataset.file}" in the working tree and stages the result.`,
          confirmLabel: strategy === 'ours' ? 'Use mine' : 'Use theirs',
        });
        if (!ok) return;
        const res = await gitResolveConflict(btn.dataset.file, strategy);
        const statusEl = document.getElementById('git-remote-status');
        if (res && res.error && statusEl) {
          statusEl.textContent = `Resolve failed: ${res.error}`;
        } else if (statusEl) {
          statusEl.textContent = `Resolved ${btn.dataset.file} using ${strategy === 'ours' ? 'your version' : 'theirs'}.`;
        }
        loadGitStatus();
      });
    });
  }

  async function loadGitLog() {
    const logEl = document.getElementById('git-log');
    if (!logEl) return;
    if (typeof gitLogGraph === 'function') {
      const graph = await gitLogGraph(20);
      if (graph && !graph.error && typeof graph.text === 'string' && graph.text.trim()) {
        logEl.innerHTML = '';
        const pre = document.createElement('pre');
        pre.className = 'git-log-graph';
        pre.textContent = graph.text;
        logEl.appendChild(pre);
        return;
      }
    }
    const log = await gitLog();
    if (!log || !logEl) return;
    logEl.innerHTML =
      (log.all || [])
        .slice(0, 10)
        .map(
          (entry) => `
                <div class="git-log-entry">
                    <div class="git-log-msg">${escapeHtml(entry.message)}</div>
                    <div class="git-log-meta">${entry.date?.substring(0, 10) || ''} &middot; ${escapeHtml(entry.author_name || '')}</div>
                </div>
            `
        )
        .join('') || '<p class="git-info">No commits</p>';
  }

  async function showDiff(file) {
    const diffView = document.getElementById('git-diff-view');
    if (!diffView || !gitDiff) return;
    const result = await gitDiff(file);
    diffView.style.display = 'block';
    if (!result || !result.length) {
      diffView.textContent = 'No changes';
      return;
    }
    if (result && result.error) {
      diffView.textContent = result.error;
      return;
    }
    const { parseUnifiedDiff, buildHunkPatch, hunkStats } = require('../utils/git-diff-parser');
    const parsedFiles = parseUnifiedDiff(result).filter((entry) => entry.hunks.length > 0);
    if (parsedFiles.length === 0) {
      diffView.textContent = result;
      return;
    }
    diffView.textContent = '';
    parsedFiles.forEach((fileEntry) => {
      const fileBlock = document.createElement('div');
      fileBlock.className = 'git-diff-file';
      const title = document.createElement('div');
      title.className = 'git-diff-file-title';
      title.textContent = fileEntry.path || file;
      fileBlock.appendChild(title);
      fileEntry.hunks.forEach((hunk) => {
        const hunkEl = document.createElement('div');
        hunkEl.className = 'git-hunk';
        const header = document.createElement('div');
        header.className = 'git-hunk-header';
        const stats = hunkStats(hunk);
        const label = document.createElement('span');
        label.textContent = `${hunk.header}  (+${stats.additions} -${stats.deletions})`;
        header.appendChild(label);
        const actions = document.createElement('div');
        actions.className = 'git-hunk-actions';
        if (typeof gitStageHunk === 'function') {
          const stageBtn = document.createElement('button');
          stageBtn.type = 'button';
          stageBtn.className = 'git-hunk-btn';
          stageBtn.textContent = 'Stage hunk';
          stageBtn.addEventListener('click', async () => {
            const res = await gitStageHunk(buildHunkPatch(fileEntry, hunk));
            if (res && res.error) {
              const statusEl = document.getElementById('git-remote-status');
              if (statusEl) statusEl.textContent = `Stage hunk failed: ${res.error}`;
            }
            await loadGitStatus();
            await showDiff(file);
          });
          actions.appendChild(stageBtn);
        }
        if (typeof gitDiscardHunk === 'function') {
          const discardBtn = document.createElement('button');
          discardBtn.type = 'button';
          discardBtn.className = 'git-hunk-btn git-hunk-btn-danger';
          discardBtn.textContent = 'Discard hunk';
          discardBtn.addEventListener('click', async () => {
            const { showConfirmDialog } = require('../renderer/prompt-dialog');
            const ok = await showConfirmDialog({
              title: 'Discard this hunk?',
              message: 'This permanently removes the changes in this hunk from the working tree.',
              confirmLabel: 'Discard hunk',
              danger: true,
            });
            if (!ok) return;
            const res = await gitDiscardHunk(buildHunkPatch(fileEntry, hunk));
            if (res && res.error) {
              const statusEl = document.getElementById('git-remote-status');
              if (statusEl) statusEl.textContent = `Discard hunk failed: ${res.error}`;
            }
            await loadGitStatus();
            await showDiff(file);
          });
          actions.appendChild(discardBtn);
        }
        header.appendChild(actions);
        const lines = document.createElement('pre');
        lines.className = 'git-hunk-lines';
        lines.textContent = hunk.lines.join('\n');
        hunkEl.append(header, lines);
        fileBlock.appendChild(hunkEl);
      });
      diffView.appendChild(fileBlock);
    });
  }

  async function loadGitBranches() {
    const branchesEl = document.getElementById('git-branches');
    if (!gitBranches || !branchesEl) return;

    const result = await gitBranches();
    if (!result) return;

    if (result.error) {
      branchesEl.innerHTML = `<p class="git-info">${escapeHtml(result.error)}</p>`;
      return;
    }

    const names = result.all || [];
    const current = result.current;

    if (names.length === 0) {
      branchesEl.innerHTML = '<p class="git-info">No branches</p>';
      return;
    }

    branchesEl.innerHTML = names
      .map(
        (name) => `
                <div class="git-branch-item${name === current ? ' git-branch-current' : ''}" data-branch="${escapeHtml(name)}">
                    <span class="git-branch-name">${name === current ? '&#9679; ' : ''}${escapeHtml(name)}</span>
                    ${name === current ? '' : `<button class="git-checkout-btn" data-branch="${escapeHtml(name)}" title="Checkout branch">checkout</button>`}
                </div>
            `
      )
      .join('');

    branchesEl.querySelectorAll('.git-checkout-btn').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const result = await gitCheckout(btn.dataset.branch, false);
        if (result && result.error) {
          const statusEl = document.getElementById('git-remote-status');
          if (statusEl) statusEl.textContent = `Checkout failed: ${result.error}`;
        }
        loadGitBranches();
        loadGitStatus();
      });
    });
  }

  document.getElementById('git-commit-btn')?.addEventListener('click', async () => {
    const msg = document.getElementById('git-commit-msg')?.value?.trim();
    if (!msg) return;
    await gitCommit(msg);
    document.getElementById('git-commit-msg').value = '';
    loadGitStatus();
  });

  document.getElementById('git-branch-create-btn')?.addEventListener('click', async () => {
    const input = document.getElementById('git-branch-input');
    const name = input?.value?.trim();
    if (!name || !gitCheckout) return;
    const result = await gitCheckout(name, true);
    const statusEl = document.getElementById('git-remote-status');
    if (result && result.error) {
      if (statusEl) statusEl.textContent = `Create branch failed: ${result.error}`;
    } else {
      input.value = '';
      if (statusEl) statusEl.textContent = '';
    }
    loadGitBranches();
    loadGitStatus();
  });

  document.getElementById('git-push-btn')?.addEventListener('click', async () => {
    const statusEl = document.getElementById('git-remote-status');
    if (!gitPush) return;
    const result = await gitPush();
    if (statusEl) {
      statusEl.textContent =
        result && result.error ? `Push failed: ${result.error}` : 'Push complete';
    }
  });

  document.getElementById('git-pull-btn')?.addEventListener('click', async () => {
    const statusEl = document.getElementById('git-remote-status');
    if (!gitPull) return;
    const result = await gitPull();
    if (statusEl) {
      statusEl.textContent =
        result && result.error ? `Pull failed: ${result.error}` : 'Pull complete';
    }
    loadGitStatus();
    loadGitBranches();
  });
}

module.exports = { renderGitPanel };

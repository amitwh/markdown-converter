/**
 * Sidebar panel: workspace content search + doc-aware Q&A.
 *
 * Two modes, one input box:
 *   - Search mode (default): enter a query, get ranked file hits. The query
 *     grammar is parsed on the main process (WorkspaceSearch); the renderer
 *     just displays what comes back.
 *   - Ask mode: prefix with "?" (or click the Ask toggle) to switch to
 *     chunk-level Q&A. Grammar noise (what/how/why/...) is stripped before
 *     ranking, and the response surfaces individual passages instead of
 *     whole-file hits.
 *
 * Click a result to open the file (and optionally jump to the chunk offset
 * for Q&A hits). The dir defaults to the same folder the Explorer is
 * looking at; the user can override.
 *
 * @param {HTMLElement} container Mount point inside the sidebar panel
 * @param {object} deps
 * @param {(args:{query,dir,limit}) => Promise<Array>} deps.search
 * @param {(args:{question,dir,topK}) => Promise<{question,chunks}>} deps.ask
 * @param {(args:{question,dir,topK}) => Promise<{answer,citations,chunks,error}>} [deps.answer]
 * @param {() => string|null} deps.getCurrentDir
 * @param {(filePath:string, offset?:number) => void} deps.onOpenFile
 */

function renderSearchPanel(container, { search, ask, answer, getCurrentDir, onOpenFile }) {
  let mode = 'search'; // 'search' | 'ask'
  let lastResults = [];

  container.innerHTML = `
    <div class="search-panel side-panel">
      <div class="side-panel-toolbar">
        <div class="side-panel-tabs search-mode-toggle" role="tablist" aria-label="Search mode">
          <button type="button" class="side-panel-tab search-mode-btn active" data-mode="search" role="tab" aria-selected="true">
            <i data-lucide="search" aria-hidden="true"></i><span>Search</span>
          </button>
          <button type="button" class="side-panel-tab search-mode-btn" data-mode="ask" role="tab" aria-selected="false">
            <i data-lucide="sparkles" aria-hidden="true"></i><span>Ask</span>
          </button>
        </div>
      </div>
      <div class="side-panel-field search-input-row">
        <i data-lucide="search" class="side-panel-field-icon" aria-hidden="true"></i>
        <input type="text" class="side-panel-input search-input" id="search-input"
          aria-label="Search query"
          placeholder="Search notes — try: rust #lang @project-x &quot;exact phrase&quot;"
          autocomplete="off">
        <button type="button" class="side-panel-icon-btn side-panel-accent-btn search-run-btn" id="search-run"
          title="Run (Enter)" aria-label="Run search">
          <i data-lucide="arrow-right" aria-hidden="true"></i>
        </button>
      </div>
      <div class="side-panel-field search-dir-row">
        <i data-lucide="folder-open" class="side-panel-field-icon" aria-hidden="true"></i>
        <input type="text" class="side-panel-input search-dir" id="search-dir"
          aria-label="Search folder"
          placeholder="Folder (defaults to current)"
          value="" readonly>
        <button type="button" class="side-panel-icon-btn search-clear-btn" id="search-clear"
          title="Clear results" aria-label="Clear results">
          <i data-lucide="eraser" aria-hidden="true"></i>
        </button>
      </div>
      <div class="search-answer-row hidden" id="search-answer-row" hidden>
        <button type="button" class="side-panel-primary-btn search-answer-btn" id="search-answer"
          title="Answer using the configured AI provider and cited workspace passages">
          <i data-lucide="sparkles" aria-hidden="true"></i><span>Answer with AI</span>
        </button>
      </div>
      <div class="side-panel-status search-status" id="search-status" role="status" aria-live="polite"></div>
      <div class="search-answer-slot" id="search-answer-slot"></div>
      <div class="side-panel-list search-results" id="search-results"></div>
    </div>
  `;

  const inputEl = container.querySelector('#search-input');
  const runBtn = container.querySelector('#search-run');
  const dirEl = container.querySelector('#search-dir');
  const clearBtn = container.querySelector('#search-clear');
  const statusEl = container.querySelector('#search-status');
  const answerRow = container.querySelector('#search-answer-row');
  const answerBtn = container.querySelector('#search-answer');
  const answerSlot = container.querySelector('#search-answer-slot');
  const resultsEl = container.querySelector('#search-results');
  const modeBtns = container.querySelectorAll('.search-mode-btn');

  // Seed the dir from the explorer when the panel first opens
  const initialDir = getCurrentDir && getCurrentDir();
  if (initialDir) dirEl.value = initialDir;
  else dirEl.placeholder = 'Folder (none — open one in Explorer first)';

  function setMode(next) {
    mode = next;
    modeBtns.forEach((b) => {
      const selected = b.dataset.mode === next;
      b.classList.toggle('active', selected);
      b.setAttribute('aria-selected', selected ? 'true' : 'false');
    });
    inputEl.placeholder =
      next === 'search'
        ? 'Search notes — try: rust #lang @project-x "exact phrase"'
        : 'Ask a question — try: what did I write about rust async';
    const showAnswer = next === 'ask' && typeof answer === 'function';
    if (answerRow) {
      answerRow.hidden = !showAnswer;
      answerRow.classList.toggle('hidden', !showAnswer);
    }
    if (next !== 'ask') clearAnswer();
  }

  function clearAnswer() {
    if (!answerSlot) return;
    answerSlot.innerHTML = '';
  }

  function renderAnswerCard(result) {
    if (!answerSlot) return;
    const citations = Array.isArray(result.citations) ? result.citations : [];
    const citationHtml = citations.length
      ? `<div class="side-panel-chips search-answer-citations">${citations
          .map((c) => `<span class="search-citation">${escapeHtml(c)}</span>`)
          .join('')}</div>`
      : '';
    answerSlot.innerHTML = `
      <div class="side-panel-card search-answer-card">
        <div class="side-panel-card-row">
          <span class="side-panel-card-icon" aria-hidden="true"><i data-lucide="sparkles"></i></span>
          <div class="side-panel-card-body">
            <div class="search-result-name">AI answer</div>
            <div class="search-result-path">Grounded in indexed workspace passages</div>
          </div>
        </div>
        <div class="search-answer-text">${escapeHtml(result.answer || '')}</div>
        ${citationHtml}
      </div>
    `;
  }

  async function runAnswer() {
    if (typeof answer !== 'function') return;
    const q = inputEl.value.trim();
    if (!q) {
      setStatus('Enter a question to answer.', 'info');
      return;
    }
    const dir = dirEl.value.trim() || (getCurrentDir && getCurrentDir()) || '';
    if (!dir) {
      setStatus('No folder selected — open one in the Explorer first.', 'error');
      return;
    }
    clearAnswer();
    setStatus('Answering with AI…', 'working');
    runBtn.disabled = true;
    if (answerBtn) answerBtn.disabled = true;
    try {
      const r = await answer({ question: q, dir, topK: 6 });
      if (!r || r.error) {
        setStatus(`Answer failed: ${(r && r.error) || 'unknown error'}`, 'error');
        if (r && Array.isArray(r.chunks) && r.chunks.length) {
          lastResults = r.chunks;
          renderResults(lastResults);
        }
        return;
      }
      if (r.empty || !r.answer) {
        lastResults = [];
        renderResults([]);
        setStatus('No relevant passages found to answer that question.', 'info');
        return;
      }
      lastResults = Array.isArray(r.chunks) ? r.chunks : [];
      renderAnswerCard(r);
      renderResults(lastResults);
      const citationCount = Array.isArray(r.citations) ? r.citations.length : 0;
      setStatus(
        `Answered with ${citationCount} source citation${citationCount === 1 ? '' : 's'} — ${lastResults.length} passage${lastResults.length === 1 ? '' : 's'}`
      );
    } catch (err) {
      setStatus(`Error: ${err && err.message ? err.message : 'unknown'}`, 'error');
    } finally {
      runBtn.disabled = false;
      if (answerBtn) answerBtn.disabled = false;
    }
  }

  modeBtns.forEach((b) => {
    b.addEventListener('click', () => {
      setMode(b.dataset.mode);
      inputEl.focus();
    });
  });

  function setStatus(text, kind = 'info') {
    if (!statusEl) return;
    statusEl.textContent = text || '';
    statusEl.dataset.kind = kind;
  }

  function basename(p) {
    if (typeof p !== 'string') return '';
    return p.split(/[/\\]/).pop() || p;
  }

  function escapeHtml(s) {
    return String(s).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  }

  function renderResults(items) {
    if (!resultsEl) return;
    if (!items || items.length === 0) {
      resultsEl.innerHTML =
        '<div class="side-panel-empty search-empty"><i data-lucide="search" aria-hidden="true"></i><span>No matches.</span></div>';
      return;
    }
    resultsEl.innerHTML = items
      .map((r, i) => {
        const tagList = (r.matchedTags || []).map((t) => `#${t}`).join(' ');
        const linkList = (r.matchedLinks || []).map((l) => `[[${l}]]`).join(' ');
        const tagsHtml = tagList
          ? `<div class="search-result-tags side-panel-chips">${escapeHtml(tagList)}</div>`
          : '';
        const linksHtml = linkList
          ? `<div class="search-result-links side-panel-chips">${escapeHtml(linkList)}</div>`
          : '';
        const meta = [
          r.score !== undefined ? `score ${Number(r.score).toFixed(1)}` : '',
          r.offset ? `+${r.offset}` : '',
          r.matchedTerms && r.matchedTerms.length ? r.matchedTerms.join(', ') : '',
        ]
          .filter(Boolean)
          .join(' · ');
        return `
          <div class="side-panel-card search-result" data-idx="${i}" role="button" tabindex="0">
            <div class="side-panel-card-row">
              <span class="side-panel-card-icon" aria-hidden="true"><i data-lucide="file-text"></i></span>
              <div class="side-panel-card-body">
                <div class="search-result-name">${escapeHtml(basename(r.filePath))}</div>
                <div class="search-result-path">${escapeHtml(r.filePath)}</div>
              </div>
            </div>
            <div class="search-result-snippet">${escapeHtml(r.snippet || '')}</div>
            ${tagsHtml}${linksHtml}
            <div class="search-result-meta">${escapeHtml(meta)}</div>
          </div>
        `;
      })
      .join('');

    resultsEl.querySelectorAll('.search-result').forEach((el) => {
      el.addEventListener('click', () => {
        const r = lastResults[Number(el.dataset.idx)];
        if (r && onOpenFile) onOpenFile(r.filePath, r.offset || 0);
      });
      el.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          const r = lastResults[Number(el.dataset.idx)];
          if (r && onOpenFile) onOpenFile(r.filePath, r.offset || 0);
        }
      });
    });
  }

  async function runQuery() {
    const q = inputEl.value.trim();
    if (!q) {
      setStatus('Enter a query to search.', 'info');
      lastResults = [];
      renderResults([]);
      return;
    }
    const dir = dirEl.value.trim() || (getCurrentDir && getCurrentDir()) || '';
    if (!dir) {
      setStatus('No folder selected — open one in the Explorer first.', 'error');
      return;
    }
    clearAnswer();
    setStatus('Searching…', 'working');
    runBtn.disabled = true;
    try {
      if (mode === 'ask') {
        const r = await ask({ question: q, dir, topK: 5 });
        lastResults = (r && r.chunks) || [];
        const stats = r && r.stats;
        const engineLabel = stats && stats.engine ? ` · ${stats.engine}` : '';
        const indexLabel =
          stats && Number.isFinite(stats.files)
            ? ` · ${stats.files} file${stats.files === 1 ? '' : 's'} indexed`
            : '';
        if (r && r.error) {
          setStatus(`Error: ${r.error}`, 'error');
        } else {
          setStatus(
            `Asked: "${q}" — ${lastResults.length} passage${lastResults.length === 1 ? '' : 's'}${engineLabel}${indexLabel}`
          );
        }
      } else {
        const r = await search({ query: q, dir, limit: 50 });
        lastResults = Array.isArray(r) ? r : [];
        setStatus(`Searched — ${lastResults.length} match${lastResults.length === 1 ? '' : 'es'}`);
      }
      renderResults(lastResults);
    } catch (err) {
      setStatus(`Error: ${err && err.message ? err.message : 'unknown'}`, 'error');
      lastResults = [];
      renderResults([]);
    } finally {
      runBtn.disabled = false;
    }
  }

  runBtn.addEventListener('click', runQuery);
  if (answerBtn) answerBtn.addEventListener('click', runAnswer);
  inputEl.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      runQuery();
    } else if (ev.key === 'Escape') {
      inputEl.value = '';
      lastResults = [];
      clearAnswer();
      renderResults([]);
      setStatus('');
    }
  });
  clearBtn.addEventListener('click', () => {
    inputEl.value = '';
    lastResults = [];
    clearAnswer();
    renderResults([]);
    setStatus('');
    inputEl.focus();
  });

  // Expose a small API so the host (renderer) can prefill the dir when the
  // Explorer navigates to a new folder.
  return {
    setDir(d) {
      if (typeof d === 'string') dirEl.value = d;
    },
    focus() {
      inputEl.focus();
    },
    clear() {
      inputEl.value = '';
      lastResults = [];
      clearAnswer();
      renderResults([]);
      setStatus('');
    },
  };
}

module.exports = { renderSearchPanel };

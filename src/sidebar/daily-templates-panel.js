const { showFormDialog } = require('../renderer/prompt-dialog');

/**
 * Sidebar panel: daily-note template gallery.
 *
 * Lists every .md in <userData>/notes/templates/, lets the user pick one
 * before opening today's daily note, and exposes create/edit/delete.
 *
 * Pure DOM module — same pattern as the other sidebar panels.
 *
 * @param {HTMLElement} container
 * @param {object} deps
 * @param {() => Promise<Array<{name:string,label:string,content:string}>>} deps.listTemplates
 * @param {({name:string, content:string}) => Promise<{name:string,label:string,content:string}>} deps.saveTemplate
 * @param {({name:string}) => Promise<boolean>} deps.deleteTemplate
 * @param {({templateName:string}) => Promise<{path:string,content:string,created:boolean}>} deps.applyTemplate
 * @param {(filePath:string) => void} deps.onOpenFile
 */
function renderDailyTemplatesPanel(container, deps) {
  const { listTemplates, saveTemplate, deleteTemplate, applyTemplate, onOpenFile } = deps;
  let entries = [];

  container.innerHTML = `
    <div class="daily-templates-panel side-panel">
      <div class="side-panel-toolbar">
        <button type="button" class="side-panel-primary-btn daily-templates-new-btn" id="daily-templates-new">
          <i data-lucide="plus" aria-hidden="true"></i><span>New Template</span>
        </button>
        <button type="button" class="side-panel-icon-btn daily-templates-refresh-btn" id="daily-templates-refresh"
          title="Reload" aria-label="Reload templates">
          <i data-lucide="refresh-cw" aria-hidden="true"></i>
        </button>
      </div>
      <div class="side-panel-status daily-templates-status" id="daily-templates-status" role="status" aria-live="polite"></div>
      <div class="side-panel-list daily-templates-list" id="daily-templates-list"></div>
    </div>
  `;

  const newBtn = container.querySelector('#daily-templates-new');
  const refreshBtn = container.querySelector('#daily-templates-refresh');
  const statusEl = container.querySelector('#daily-templates-status');
  const listEl = container.querySelector('#daily-templates-list');

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text || '';
  }

  function renderList() {
    if (!listEl) return;
    if (!entries || entries.length === 0) {
      listEl.innerHTML =
        '<div class="side-panel-empty daily-templates-empty"><i data-lucide="layout-template" aria-hidden="true"></i><p>No templates yet. Press <b>+ New Template</b> to create one.</p></div>';
      return;
    }
    listEl.innerHTML = entries
      .map(
        (t, i) =>
          `<div class="side-panel-card daily-templates-item" data-idx="${i}">
        <div class="side-panel-card-row">
          <span class="side-panel-card-icon" aria-hidden="true"><i data-lucide="layout-template"></i></span>
          <div class="side-panel-card-body">
            <div class="daily-templates-label"></div>
          </div>
          <div class="daily-templates-actions">
            <button type="button" class="side-panel-mini-btn daily-templates-apply-btn" data-action="apply" data-idx="${i}"
              title="Use this template for today's note">
              <i data-lucide="check" aria-hidden="true"></i><span>Use</span>
            </button>
            <button type="button" class="side-panel-icon-btn side-panel-danger-btn daily-templates-delete-btn"
              data-action="delete" data-idx="${i}" title="Delete template" aria-label="Delete template">
              <i data-lucide="trash-2" aria-hidden="true"></i>
            </button>
          </div>
        </div>
      </div>`
      )
      .join('');
    listEl.querySelectorAll('.daily-templates-item').forEach((el) => {
      const idx = Number(el.dataset.idx);
      const t = entries[idx];
      el.querySelector('.daily-templates-label').textContent = t.label;
    });
    listEl.querySelectorAll('[data-action="apply"]').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const idx = Number(btn.dataset.idx);
        const t = entries[idx];
        await useTemplate(t);
      });
    });
    listEl.querySelectorAll('[data-action="delete"]').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const idx = Number(btn.dataset.idx);
        const t = entries[idx];
        await removeTemplate(t);
      });
    });
  }

  async function useTemplate(t) {
    if (typeof applyTemplate !== 'function') {
      setStatus('Template application is unavailable.');
      return;
    }
    setStatus(`Using "${t.label}" for today's note…`);
    try {
      const result = await applyTemplate({ templateName: t.name });
      if (result && result.path && onOpenFile) onOpenFile(result.path);
      setStatus(result && result.created ? 'Created today.' : 'Today already exists.');
    } catch (err) {
      setStatus(`Error: ${err && err.message ? err.message : 'unknown'}`);
    }
  }

  async function removeTemplate(t) {
    // Don't allow deleting the only template — would break the daily-notes
    // default. The user can add more first.
    if (entries.length <= 1) {
      setStatus('Keep at least one template (the default daily.md).');
      return;
    }
    if (typeof deleteTemplate !== 'function') return;
    try {
      await deleteTemplate({ name: t.name });
      setStatus(`Deleted "${t.label}".`);
      await refresh({ keepStatus: true });
    } catch (err) {
      setStatus(`Error: ${err && err.message ? err.message : 'unknown'}`);
    }
  }

  newBtn.addEventListener('click', async () => {
    if (typeof saveTemplate !== 'function') return;
    const answer = await showFormDialog({
      title: 'New Daily Template',
      confirmLabel: 'Save',
      fields: [
        {
          name: 'name',
          label: 'Template file name (.md added if missing):',
          type: 'text',
          value: 'morning-pages.md',
        },
        {
          name: 'content',
          label: 'Template body (use {date} and {weekday} as placeholders):',
          type: 'textarea',
          value: '# {date} ({weekday})\n\n## Notes\n\n',
          rows: 8,
        },
      ],
    });
    if (!answer) return;
    const name = typeof answer.name === 'string' ? answer.name.trim() : '';
    if (!name) return;
    const content = answer.content;
    setStatus('Saving…');
    try {
      await saveTemplate({ name, content });
      setStatus(`Saved "${name}".`);
      await refresh({ keepStatus: true });
    } catch (err) {
      setStatus(`Error: ${err && err.message ? err.message : 'unknown'}`);
    }
  });

  refreshBtn.addEventListener('click', () => refresh());

  async function refresh({ keepStatus = false } = {}) {
    if (typeof listTemplates !== 'function') {
      setStatus('Template list is unavailable.');
      return;
    }
    if (!keepStatus) setStatus('Loading…');
    try {
      const list = await listTemplates();
      entries = Array.isArray(list) ? list : [];
      renderList();
      if (!keepStatus)
        setStatus(
          entries.length === 0 ? '' : `${entries.length} template${entries.length === 1 ? '' : 's'}`
        );
    } catch (err) {
      setStatus(`Error: ${err && err.message ? err.message : 'unknown'}`);
      entries = [];
      renderList();
    }
  }

  refresh();
  return { refresh };
}

module.exports = { renderDailyTemplatesPanel };

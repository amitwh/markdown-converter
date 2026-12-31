/**
 * Tags sidebar panel — workspace tag index with filtering and per-tag file
 * expansion. Uses the pure `utils/tags` indexer so the panel stays a thin
 * rendering layer over `buildTagIndex`.
 *
 * All user-controlled text (tags, file paths, labels) enters the DOM through
 * `textContent`, so paths with markup characters are displayed verbatim.
 *
 * @module TagsPanel
 */

const { buildTagIndex, normalizeTag } = require('../utils/tags');

const EMPTY_MESSAGE = 'Open a folder to collect tags across your workspace.';

/** Compare two strings for deterministic sorting. */
function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Normalize a filesystem path the same way `utils/tags` indexes it. */
function normalizePath(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const slashed = trimmed.replace(/\\/g, '/');
  const driveMatch = /^[A-Za-z]:\//.exec(slashed);
  const drive = driveMatch ? driveMatch[0] : '';
  const rest = drive ? slashed.slice(drive.length) : slashed;
  const isAbsolute = !drive && rest.startsWith('/');
  const stack = [];
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop();
      else if (!isAbsolute && !drive) stack.push('..');
      continue;
    }
    stack.push(part);
  }
  return (drive || (isAbsolute ? '/' : '')) + stack.join('/');
}

/** Display basename for a normalized path. */
function basename(filePath) {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? filePath : filePath.slice(idx + 1);
}

/**
 * Render the tags panel into `container`.
 *
 * @param {HTMLElement} container Sidebar panel content element
 * @param {object} [deps]
 * @param {() => Promise<Array<{path: string, text: string}>>} [deps.listWorkspaceFiles]
 * @param {(path: string) => void} [deps.onOpenFile]
 * @param {() => string|null} [deps.getActiveFilePath]
 * @param {(tag: string) => void} [deps.onInsertTag] Receives the normalized tag (no `#`)
 * @returns {Promise<void>}
 */
async function renderTagsPanel(container, deps) {
  if (!container || typeof container.appendChild !== 'function') return;
  const safeDeps = deps && typeof deps === 'object' ? deps : {};
  const { listWorkspaceFiles, onOpenFile, getActiveFilePath, onInsertTag } = safeDeps;

  container.replaceChildren();
  container._refreshTagsPanel = () => renderTagsPanel(container, safeDeps);

  const panel = document.createElement('div');
  panel.className = 'ws-panel tags-panel';

  const heading = document.createElement('h3');
  heading.className = 'ws-heading';
  heading.textContent = 'Tags';
  panel.appendChild(heading);
  container.appendChild(panel);

  const appendMuted = (text, extraClass) => {
    const note = document.createElement('p');
    note.className = extraClass ? `ws-muted ${extraClass}` : 'ws-muted';
    note.textContent = text;
    panel.appendChild(note);
    return note;
  };

  if (typeof listWorkspaceFiles !== 'function') {
    appendMuted(EMPTY_MESSAGE, 'tags-empty');
    return;
  }

  let files;
  try {
    const listed = await listWorkspaceFiles();
    files = Array.isArray(listed) ? listed : [];
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    appendMuted(`Could not load tags: ${message}`, 'tags-error');
    return;
  }

  if (files.length === 0) {
    appendMuted(EMPTY_MESSAGE, 'tags-empty');
    return;
  }

  const index = buildTagIndex(files);
  const entries = Object.keys(index.tags)
    .map((tag) => ({
      tag,
      count: index.counts[tag] || 0,
      files: index.tags[tag] || [],
    }))
    .sort((a, b) => b.count - a.count || compareStrings(a.tag, b.tag));

  if (entries.length === 0) {
    appendMuted('No tags found in your workspace.', 'tags-empty');
    return;
  }

  let activePath = '';
  try {
    const active = typeof getActiveFilePath === 'function' ? getActiveFilePath() : null;
    activePath = typeof active === 'string' ? normalizePath(active) : '';
  } catch {
    activePath = '';
  }
  const activeTags =
    activePath && Object.prototype.hasOwnProperty.call(index.files, activePath)
      ? index.files[activePath]
      : null;

  if (activeTags) {
    renderCurrentDocumentSection(panel, activeTags);
  }

  const filterWrap = document.createElement('div');
  filterWrap.className = 'tags-filter';
  const filterInput = document.createElement('input');
  filterInput.type = 'text';
  filterInput.className = 'tags-filter-input';
  filterInput.placeholder = 'Filter tags…';
  filterInput.setAttribute('aria-label', 'Filter tags');
  filterInput.autocomplete = 'off';
  filterWrap.appendChild(filterInput);
  panel.appendChild(filterWrap);

  const listEl = document.createElement('div');
  listEl.className = 'tags-list';
  panel.appendChild(listEl);

  const expandedTags = new Set();
  let filterText = '';

  function renderTagList() {
    listEl.replaceChildren();
    const needle = normalizeTag(filterText);
    const visible = entries.filter((entry) => !needle || entry.tag.includes(needle));

    if (visible.length === 0) {
      const none = document.createElement('p');
      none.className = 'ws-muted tags-no-matches';
      none.textContent = `No tags match "${filterText.trim()}".`;
      listEl.appendChild(none);
      return;
    }

    for (const entry of visible) {
      listEl.appendChild(buildTagItem(entry));
    }
  }

  function buildTagItem(entry) {
    const expanded = expandedTags.has(entry.tag);
    const item = document.createElement('div');
    item.className = 'tags-item';
    item.dataset.tag = entry.tag;
    if (activeTags && activeTags.includes(entry.tag)) {
      item.classList.add('tags-item-current');
    }

    const header = document.createElement('div');
    header.className = 'tags-item-header';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'tags-tag-toggle';
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.title = expanded ? `Hide files tagged #${entry.tag}` : `Show files tagged #${entry.tag}`;

    const tagLabel = document.createElement('span');
    tagLabel.className = 'tags-tag-name';
    tagLabel.textContent = `#${entry.tag}`;
    const count = document.createElement('span');
    count.className = 'tags-count';
    count.textContent = String(entry.count);
    toggle.append(tagLabel, count);

    toggle.addEventListener('click', () => {
      if (expandedTags.has(entry.tag)) expandedTags.delete(entry.tag);
      else expandedTags.add(entry.tag);
      renderTagList();
    });
    header.appendChild(toggle);

    if (typeof onInsertTag === 'function') {
      const insertBtn = document.createElement('button');
      insertBtn.type = 'button';
      insertBtn.className = 'ws-btn ws-btn-sm tags-insert-btn';
      insertBtn.textContent = 'Insert tag';
      insertBtn.title = `Insert #${entry.tag}`;
      insertBtn.addEventListener('click', () => onInsertTag(entry.tag));
      header.appendChild(insertBtn);
    }
    item.appendChild(header);

    const fileList = document.createElement('div');
    fileList.className = 'tags-file-list';
    fileList.hidden = !expanded;
    for (const filePath of entry.files) {
      const fileBtn = document.createElement('button');
      fileBtn.type = 'button';
      fileBtn.className = 'tags-file-item';
      fileBtn.dataset.path = filePath;
      fileBtn.title = filePath;
      if (filePath === activePath) fileBtn.classList.add('tags-file-active');

      const name = document.createElement('span');
      name.className = 'tags-file-name';
      name.textContent = basename(filePath);
      const fullPath = document.createElement('span');
      fullPath.className = 'tags-file-path';
      fullPath.textContent = filePath;
      fileBtn.append(name, fullPath);

      fileBtn.addEventListener('click', () => {
        if (typeof onOpenFile === 'function') onOpenFile(filePath);
      });
      fileList.appendChild(fileBtn);
    }
    item.appendChild(fileList);
    return item;
  }

  filterInput.addEventListener('input', () => {
    filterText = filterInput.value;
    renderTagList();
  });

  renderTagList();
}

function renderCurrentDocumentSection(panel, activeTags) {
  const section = document.createElement('div');
  section.className = 'ws-section tags-current';

  const title = document.createElement('div');
  title.className = 'ws-muted tags-current-title';
  title.textContent = 'Current document';
  section.appendChild(title);

  const list = document.createElement('div');
  list.className = 'tags-current-list';
  if (activeTags.length === 0) {
    const none = document.createElement('p');
    none.className = 'ws-muted tags-current-empty';
    none.textContent = 'No tags in this document.';
    list.appendChild(none);
  } else {
    for (const tag of activeTags) {
      const chip = document.createElement('span');
      chip.className = 'tags-current-tag';
      chip.textContent = `#${tag}`;
      list.appendChild(chip);
    }
  }
  section.appendChild(list);
  panel.appendChild(section);
}

module.exports = { renderTagsPanel };

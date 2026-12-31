/**
 * Document Insights sidebar panel — metadata summary for the active Markdown
 * document plus document/workspace link checks. Uses the pure `utils/link-checker`
 * module so this file stays a thin rendering layer.
 *
 * All user-derived text enters the DOM through `textContent`.
 *
 * @module InsightsPanel
 */

const { checkLinks, checkWorkspaceLinks, summarizeDocument } = require('../utils/link-checker');

const MAX_WORKSPACE_BROKEN = 20;

/** Create an element with a class and optional text content. */
function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Append a muted note paragraph. */
function appendNote(parent, text, extraClass) {
  const note = createEl('p', extraClass ? `ws-muted ${extraClass}` : 'ws-muted', text);
  parent.appendChild(note);
  return note;
}

/** Create a titled section inside the panel. */
function appendSection(panel, className, title) {
  const section = createEl('div', `ws-section ${className}`);
  section.appendChild(createEl('div', 'ws-muted insights-section-title', title));
  panel.appendChild(section);
  return section;
}

/** Plain pluralisation for status lines. */
function plural(count, singular, pluralForm) {
  return `${count} ${count === 1 ? singular : pluralForm || `${singular}s`}`;
}

/** Safely read the active Markdown text. */
function readActiveMarkdown(deps) {
  if (typeof deps.getActiveMarkdown !== 'function') return '';
  try {
    const value = deps.getActiveMarkdown();
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

/** Safely read the active document path. */
function readActivePath(deps) {
  if (typeof deps.getActiveFilePath !== 'function') return null;
  try {
    const value = deps.getActiveFilePath();
    return typeof value === 'string' && value ? value : null;
  } catch {
    return null;
  }
}

/** Build a clickable broken-link row (always a real button). */
function buildBrokenItem({ source, line, column, url, reason, scope }, deps, activePath) {
  const button = createEl('button', 'insights-broken-item');
  button.type = 'button';
  button.dataset.scope = scope;
  button.dataset.line = String(line);
  button.dataset.url = url;
  if (source) button.dataset.source = source;

  const location = source ? `${source}:${line}` : `Line ${line}`;
  const suffix = column ? ` (col ${column})` : '';
  button.textContent = `${location}${suffix} — ${url} — ${reason}`;

  if (scope === 'workspace') {
    button.title = 'Open the linking file';
    button.addEventListener('click', () => {
      if (typeof deps.onOpenFile === 'function') deps.onOpenFile(source);
      else if (typeof deps.onJump === 'function') deps.onJump(line);
    });
  } else {
    button.title = 'Jump to link';
    button.addEventListener('click', () => {
      if (typeof deps.onJump === 'function') deps.onJump(line);
      else if (typeof deps.onOpenFile === 'function' && activePath) deps.onOpenFile(activePath);
    });
  }
  return button;
}

/** Render the metadata and document-link sections. */
function renderDocumentSections(panel, markdown, activePath, deps) {
  if (markdown.trim() === '') {
    appendNote(panel, 'Open a document to inspect its metadata and links.', 'insights-empty');
    return;
  }

  const summary = summarizeDocument(markdown);
  const metadataSection = appendSection(panel, 'insights-metadata', 'Metadata');
  const grid = createEl('div', 'insights-meta-grid');
  const rows = [
    ['words', 'Words', summary.words],
    ['chars', 'Characters', summary.chars],
    ['lines', 'Lines', summary.lines],
    ['headings', 'Headings', summary.headings],
    ['paragraphs', 'Paragraphs', summary.paragraphs],
    ['codeBlocks', 'Code blocks', summary.codeBlocks],
    ['links', 'Links', summary.links],
    ['images', 'Images', summary.images],
    ['tables', 'Tables', summary.tables],
    ['tasks', 'Tasks', summary.tasks],
    ['readingTime', 'Reading time', `${summary.readingTimeMinutes} min`],
    [
      'frontmatterKeys',
      'Frontmatter keys',
      summary.frontmatterKeys.length > 0 ? summary.frontmatterKeys.join(', ') : 'None',
    ],
  ];
  for (const [key, label, value] of rows) {
    const row = createEl('div', 'insights-meta-row');
    row.dataset.meta = key;
    row.appendChild(createEl('span', 'insights-meta-label', label));
    row.appendChild(createEl('span', 'insights-meta-value', String(value)));
    grid.appendChild(row);
  }
  metadataSection.appendChild(grid);

  const report = checkLinks(markdown, activePath ? { docPath: activePath } : {});
  const linksSection = appendSection(panel, 'insights-links', 'Links');
  const { counts } = report;
  const countsLine = createEl(
    'div',
    'insights-link-counts',
    `Total: ${counts.total} · External: ${counts.external} · Relative: ${counts.relative} · ` +
      `Anchors: ${counts.anchors} · Mailto: ${counts.mailto} · Data: ${counts.data} · ` +
      `Broken: ${counts.broken}`
  );
  linksSection.appendChild(countsLine);

  if (report.broken.length === 0) {
    appendNote(linksSection, 'No broken links found.', 'insights-no-broken');
    return;
  }

  const list = createEl('div', 'insights-broken-list insights-document-broken-list');
  for (const link of report.broken) {
    list.appendChild(
      buildBrokenItem(
        {
          source: null,
          line: link.line,
          column: link.column,
          url: link.url,
          reason: link.reason || 'Broken link',
          scope: 'document',
        },
        deps,
        activePath
      )
    );
  }
  linksSection.appendChild(list);
}

/** Render the workspace link-scan section. */
async function renderWorkspaceSection(panel, deps) {
  const section = appendSection(panel, 'insights-workspace', 'Workspace links');
  if (typeof deps.listWorkspaceFiles !== 'function') {
    appendNote(section, 'Open a folder to scan workspace links.', 'insights-workspace-empty');
    return;
  }

  const status = appendNote(section, 'Scanning workspace links…', 'insights-workspace-status');

  let files;
  try {
    const listed = await deps.listWorkspaceFiles();
    files = Array.isArray(listed) ? listed : [];
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    status.className = 'ws-muted insights-error';
    status.textContent = `Could not scan workspace: ${message}`;
    return;
  }

  if (files.length === 0) {
    status.className = 'ws-muted insights-workspace-empty';
    status.textContent = 'No workspace files to scan.';
    return;
  }

  const result = checkWorkspaceLinks(files);
  status.className = 'ws-muted insights-workspace-summary';
  status.textContent =
    `Workspace: ${plural(result.totalLinks, 'link')}, ` +
    `${result.totalBroken} broken across ${plural(files.length, 'file')}.`;

  if (result.broken.length === 0) {
    appendNote(section, 'No broken workspace links found.', 'insights-no-broken');
    return;
  }

  const list = createEl('div', 'insights-broken-list insights-workspace-broken-list');
  const shown = result.broken.slice(0, MAX_WORKSPACE_BROKEN);
  for (const entry of shown) {
    list.appendChild(
      buildBrokenItem(
        {
          source: entry.source,
          line: entry.line,
          column: entry.column,
          url: entry.url,
          reason: entry.reason || 'Broken link',
          scope: 'workspace',
        },
        deps,
        null
      )
    );
  }
  section.appendChild(list);

  if (result.broken.length > shown.length) {
    appendNote(
      section,
      `Showing first ${shown.length} of ${result.broken.length} broken links.`,
      'insights-more'
    );
  }
}

/**
 * Render the Document Insights panel into `container`.
 *
 * @param {HTMLElement} container Sidebar panel content element
 * @param {object} [deps]
 * @param {() => string} [deps.getActiveMarkdown]
 * @param {() => string|null} [deps.getActiveFilePath]
 * @param {() => Promise<Array<{path:string, text:string}>>} [deps.listWorkspaceFiles]
 * @param {(path: string) => void} [deps.onOpenFile]
 * @param {(line: number) => void} [deps.onJump]
 * @returns {Promise<void>}
 */
async function renderInsightsPanel(container, deps) {
  if (!container || typeof container.appendChild !== 'function') return;
  const safeDeps = deps && typeof deps === 'object' ? deps : {};

  container.replaceChildren();
  container._refreshInsightsPanel = () => renderInsightsPanel(container, safeDeps);

  const panel = createEl('div', 'ws-panel insights-panel');
  panel.appendChild(createEl('h3', 'ws-heading', 'Document Insights'));
  container.appendChild(panel);

  const markdown = readActiveMarkdown(safeDeps);
  const activePath = readActivePath(safeDeps);
  renderDocumentSections(panel, markdown, activePath, safeDeps);
  await renderWorkspaceSection(panel, safeDeps);
}

module.exports = { renderInsightsPanel };

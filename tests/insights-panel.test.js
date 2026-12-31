/**
 * @jest-environment jsdom
 */

const { renderInsightsPanel } = require('../src/sidebar/insights-panel');

function createContainer() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  return container;
}

function metaValue(container, key) {
  return container.querySelector(`.insights-meta-row[data-meta="${key}"] .insights-meta-value`)
    .textContent;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('renderInsightsPanel — document insights', () => {
  test('renders the panel heading and an empty state for an empty document', async () => {
    const container = createContainer();
    await renderInsightsPanel(container, {
      getActiveMarkdown: () => '   \n',
      getActiveFilePath: () => null,
    });
    expect(container.querySelector('.insights-panel')).not.toBeNull();
    expect(container.querySelector('.ws-heading').textContent).toBe('Document Insights');
    expect(container.querySelector('.insights-empty').textContent).toBe(
      'Open a document to inspect its metadata and links.'
    );
    expect(container.querySelector('.insights-metadata')).toBeNull();
    expect(container.querySelector('.insights-links')).toBeNull();
  });

  test('handles missing or invalid dependencies safely', async () => {
    const container = createContainer();
    await expect(renderInsightsPanel(container, undefined)).resolves.toBeUndefined();
    expect(container.querySelector('.insights-empty')).not.toBeNull();
    expect(container.querySelector('.insights-workspace-empty').textContent).toBe(
      'Open a folder to scan workspace links.'
    );
    expect(typeof container._refreshInsightsPanel).toBe('function');
    await expect(renderInsightsPanel(null, {})).resolves.toBeUndefined();
  });

  test('treats throwing dependency getters as empty values', async () => {
    const container = createContainer();
    await renderInsightsPanel(container, {
      getActiveMarkdown: () => {
        throw new Error('tab closed');
      },
      getActiveFilePath: () => {
        throw new Error('no path');
      },
    });
    expect(container.querySelector('.insights-empty')).not.toBeNull();
  });

  test('renders metadata rows for the active document', async () => {
    const container = createContainer();
    await renderInsightsPanel(container, {
      getActiveMarkdown: () => '# Title\n\nHello world today.\n',
      getActiveFilePath: () => '/docs/note.md',
    });
    expect(metaValue(container, 'words')).toBe('4');
    expect(metaValue(container, 'lines')).toBe('4');
    expect(metaValue(container, 'headings')).toBe('1');
    expect(metaValue(container, 'paragraphs')).toBe('1');
    expect(metaValue(container, 'readingTime')).toBe('1 min');
    expect(metaValue(container, 'frontmatterKeys')).toBe('None');
    expect(metaValue(container, 'chars')).toBe('28');
  });

  test('renders frontmatter keys in the metadata grid', async () => {
    const container = createContainer();
    await renderInsightsPanel(container, {
      getActiveMarkdown: () => '---\ntitle: Note\ntags:\n  - a\n---\n# Heading\n\nBody.\n',
    });
    expect(metaValue(container, 'frontmatterKeys')).toBe('title, tags');
    expect(metaValue(container, 'headings')).toBe('1');
  });

  test('renders link counts and a clean state when no links are broken', async () => {
    const container = createContainer();
    await renderInsightsPanel(container, {
      getActiveMarkdown: () =>
        '# Title\n\n[web](https://example.com) [local](other.md) [top](#title)\n',
      getActiveFilePath: () => '/docs/note.md',
    });
    const counts = container.querySelector('.insights-link-counts').textContent;
    expect(counts).toContain('Total: 3');
    expect(counts).toContain('External: 1');
    expect(counts).toContain('Relative: 1');
    expect(counts).toContain('Anchors: 1');
    expect(counts).toContain('Broken: 0');
    expect(container.querySelector('.insights-no-broken').textContent).toBe(
      'No broken links found.'
    );
    expect(container.querySelector('.insights-document-broken-list')).toBeNull();
  });

  test('lists broken document links and jumps to the line on click', async () => {
    const onJump = jest.fn();
    const container = createContainer();
    await renderInsightsPanel(container, {
      getActiveMarkdown: () => '# Title\n\nSee [missing](#missing-heading).\n',
      getActiveFilePath: () => '/docs/note.md',
      onJump,
    });
    const items = container.querySelectorAll(
      '.insights-document-broken-list .insights-broken-item'
    );
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain('#missing-heading');
    expect(items[0].textContent).toContain('Missing heading');
    expect(items[0].textContent).toContain('Line 3');
    items[0].click();
    expect(onJump).toHaveBeenCalledWith(3);
  });

  test('falls back to opening the active file when onJump is absent', async () => {
    const onOpenFile = jest.fn();
    const container = createContainer();
    await renderInsightsPanel(container, {
      getActiveMarkdown: () => '# Title\n\n[missing](#nope)\n',
      getActiveFilePath: () => '/docs/note.md',
      onOpenFile,
    });
    container.querySelector('.insights-broken-item').click();
    expect(onOpenFile).toHaveBeenCalledWith('/docs/note.md');
  });
});

describe('renderInsightsPanel — workspace scan', () => {
  const workspaceFiles = [
    { path: '/ws/a.md', text: '# A\n[x](missing.md)\n' },
    { path: '/ws/b.md', text: '# B\n[y](#nope)\n' },
  ];

  test('shows a prompt when no workspace provider is supplied', async () => {
    const container = createContainer();
    await renderInsightsPanel(container, { getActiveMarkdown: () => '# Hi\n' });
    expect(container.querySelector('.insights-workspace-empty').textContent).toBe(
      'Open a folder to scan workspace links.'
    );
  });

  test('shows an empty message when the provider returns no files', async () => {
    const container = createContainer();
    await renderInsightsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue([]),
    });
    expect(container.querySelector('.insights-workspace-empty').textContent).toBe(
      'No workspace files to scan.'
    );
  });

  test('treats a non-array provider result as empty', async () => {
    const container = createContainer();
    await renderInsightsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(null),
    });
    expect(container.querySelector('.insights-workspace-empty')).not.toBeNull();
  });

  test('shows an error note when the workspace provider rejects', async () => {
    const container = createContainer();
    await renderInsightsPanel(container, {
      listWorkspaceFiles: jest.fn().mockRejectedValue(new Error('boom')),
    });
    const error = container.querySelector('.insights-error');
    expect(error.textContent).toBe('Could not scan workspace: boom');
  });

  test('scans workspace files, shows totals and lists broken links', async () => {
    const container = createContainer();
    await renderInsightsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(workspaceFiles),
    });
    const summary = container.querySelector('.insights-workspace-summary').textContent;
    expect(summary).toBe('Workspace: 2 links, 2 broken across 2 files.');
    const items = container.querySelectorAll(
      '.insights-workspace-broken-list .insights-broken-item'
    );
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('/ws/a.md:2');
    expect(items[0].textContent).toContain('missing.md');
    expect(items[0].textContent).toContain('File not found');
    expect(items[1].textContent).toContain('/ws/b.md:2');
    expect(items[1].textContent).toContain('#nope');
    expect(items[1].textContent).toContain('Missing heading');
  });

  test('clicking a workspace broken link opens its source file', async () => {
    const onOpenFile = jest.fn();
    const container = createContainer();
    await renderInsightsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(workspaceFiles),
      onOpenFile,
    });
    container.querySelectorAll('.insights-broken-item')[1].click();
    expect(onOpenFile).toHaveBeenCalledWith('/ws/b.md');
  });

  test('falls back to onJump when opening files is unavailable', async () => {
    const onJump = jest.fn();
    const container = createContainer();
    await renderInsightsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(workspaceFiles),
      onJump,
    });
    container.querySelector('.insights-broken-item').click();
    expect(onJump).toHaveBeenCalledWith(2);
  });

  test('reports a clean workspace when no links are broken', async () => {
    const container = createContainer();
    await renderInsightsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue([
        { path: '/ws/a.md', text: '# A\n[b](b.md)\n' },
        { path: '/ws/b.md', text: '# B\n' },
      ]),
    });
    expect(container.querySelector('.insights-workspace-summary').textContent).toBe(
      'Workspace: 1 link, 0 broken across 2 files.'
    );
    expect(container.querySelector('.insights-workspace .insights-no-broken').textContent).toBe(
      'No broken workspace links found.'
    );
  });

  test('caps the workspace broken list at 20 entries and shows a remainder note', async () => {
    const files = Array.from({ length: 25 }, (_, i) => ({
      path: `/ws/f${String(i).padStart(2, '0')}.md`,
      text: `[bad](missing${i}.md)\n`,
    }));
    const container = createContainer();
    await renderInsightsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(files),
    });
    expect(
      container.querySelectorAll('.insights-workspace-broken-list .insights-broken-item')
    ).toHaveLength(20);
    expect(container.querySelector('.insights-more').textContent).toBe(
      'Showing first 20 of 25 broken links.'
    );
  });

  test('renders user-derived paths and URLs as literal text', async () => {
    const container = createContainer();
    await renderInsightsPanel(container, {
      getActiveMarkdown: () => '# Title\n\n[bad](#<script>alert(1)</script>)\n',
      getActiveFilePath: () => '/docs/<img src=x>.md',
      listWorkspaceFiles: jest
        .fn()
        .mockResolvedValue([
          { path: '/ws/<img src=x onerror=alert(1)>.md', text: '[bad](nope.md)\n' },
        ]),
    });
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(
      container.querySelector('.insights-document-broken-list .insights-broken-item').textContent
    ).toContain('<script>alert(1)</script>');
    expect(
      container.querySelector('.insights-workspace-broken-list .insights-broken-item').textContent
    ).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('renderInsightsPanel — refresh', () => {
  test('exposes a refresh hook that re-renders updated markdown and workspace data', async () => {
    const container = createContainer();
    const getActiveMarkdown = jest
      .fn()
      .mockReturnValueOnce('# One\n\nAlpha.\n')
      .mockReturnValue('# Two\n\nBeta gamma.\n');
    const listWorkspaceFiles = jest
      .fn()
      .mockResolvedValueOnce([{ path: '/ws/a.md', text: '[bad](missing.md)' }])
      .mockResolvedValueOnce([{ path: '/ws/b.md', text: '[bad](#nope)' }]);
    await renderInsightsPanel(container, { getActiveMarkdown, listWorkspaceFiles });

    expect(metaValue(container, 'words')).toBe('2');
    expect(container.querySelector('.insights-broken-item').textContent).toContain('/ws/a.md');

    expect(typeof container._refreshInsightsPanel).toBe('function');
    await container._refreshInsightsPanel();

    expect(metaValue(container, 'words')).toBe('3');
    expect(container.querySelector('.insights-broken-item').textContent).toContain('/ws/b.md');
    expect(getActiveMarkdown).toHaveBeenCalledTimes(2);
    expect(listWorkspaceFiles).toHaveBeenCalledTimes(2);
  });
});

/**
 * @jest-environment jsdom
 */

const { renderTagsPanel } = require('../src/sidebar/tags-panel');

function createContainer() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  return container;
}

const sampleFiles = [
  { path: '/notes/a.md', text: '#zeta #beta' },
  { path: '/notes/b.md', text: '#zeta #alpha' },
];

afterEach(() => {
  document.body.innerHTML = '';
});

describe('renderTagsPanel — empty states', () => {
  test('shows the empty state when no file provider is supplied', async () => {
    const container = createContainer();
    await renderTagsPanel(container, {});
    expect(container.querySelector('.tags-empty').textContent).toBe(
      'Open a folder to collect tags across your workspace.'
    );
    expect(container.querySelector('.tags-list')).toBeNull();
  });

  test('shows the empty state when the provider returns no files', async () => {
    const container = createContainer();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue([]),
      onOpenFile: jest.fn(),
    });
    expect(container.querySelector('.tags-empty').textContent).toBe(
      'Open a folder to collect tags across your workspace.'
    );
  });

  test('treats a non-array provider result as empty', async () => {
    const container = createContainer();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(null),
    });
    expect(container.querySelector('.tags-empty').textContent).toBe(
      'Open a folder to collect tags across your workspace.'
    );
  });

  test('shows a message when files exist but contain no tags', async () => {
    const container = createContainer();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue([{ path: '/notes/plain.md', text: 'hello' }]),
    });
    expect(container.querySelector('.tags-empty').textContent).toBe(
      'No tags found in your workspace.'
    );
  });

  test('shows an error note when the provider rejects', async () => {
    const container = createContainer();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockRejectedValue(new Error('boom')),
    });
    expect(container.querySelector('.tags-error').textContent).toBe('Could not load tags: boom');
    expect(typeof container._refreshTagsPanel).toBe('function');
  });
});

describe('renderTagsPanel — tag list', () => {
  test('renders #tag labels and counts sorted by count desc then name', async () => {
    const container = createContainer();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
    });

    const items = [...container.querySelectorAll('.tags-item')];
    expect(items.map((el) => el.dataset.tag)).toEqual(['zeta', 'alpha', 'beta']);
    expect(items[0].querySelector('.tags-tag-name').textContent).toBe('#zeta');
    expect(items[0].querySelector('.tags-count').textContent).toBe('2');
    expect(items[1].querySelector('.tags-count').textContent).toBe('1');
  });

  test('expands a tag to show file basenames and full paths, then collapses it', async () => {
    const container = createContainer();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
    });

    const toggle = container.querySelector('.tags-item[data-tag="zeta"] .tags-tag-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.tags-item[data-tag="zeta"] .tags-file-list').hidden).toBe(
      true
    );

    toggle.click();

    const expandedToggle = container.querySelector('.tags-item[data-tag="zeta"] .tags-tag-toggle');
    expect(expandedToggle.getAttribute('aria-expanded')).toBe('true');
    const fileList = container.querySelector('.tags-item[data-tag="zeta"] .tags-file-list');
    expect(fileList.hidden).toBe(false);

    const files = [...fileList.querySelectorAll('.tags-file-item')];
    expect(files).toHaveLength(2);
    expect(files[0].querySelector('.tags-file-name').textContent).toBe('a.md');
    expect(files[0].querySelector('.tags-file-path').textContent).toBe('/notes/a.md');
    expect(files[0].title).toBe('/notes/a.md');

    expandedToggle.click();
    expect(container.querySelector('.tags-item[data-tag="zeta"] .tags-file-list').hidden).toBe(
      true
    );
  });

  test('clicking a file calls onOpenFile with its path', async () => {
    const container = createContainer();
    const onOpenFile = jest.fn();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
      onOpenFile,
    });

    container.querySelector('.tags-item[data-tag="zeta"] .tags-tag-toggle').click();
    container
      .querySelector('.tags-file-item[data-path="/notes/b.md"]')
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(onOpenFile).toHaveBeenCalledTimes(1);
    expect(onOpenFile).toHaveBeenCalledWith('/notes/b.md');
  });

  test('filter input narrows the visible tags and reports no matches', async () => {
    const container = createContainer();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
    });

    const input = container.querySelector('.tags-filter-input');
    input.value = 'ze';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    expect([...container.querySelectorAll('.tags-item')].map((el) => el.dataset.tag)).toEqual([
      'zeta',
    ]);

    input.value = '#ALP';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect([...container.querySelectorAll('.tags-item')].map((el) => el.dataset.tag)).toEqual([
      'alpha',
    ]);

    input.value = 'missing';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(container.querySelectorAll('.tags-item')).toHaveLength(0);
    expect(container.querySelector('.tags-no-matches').textContent).toContain('missing');
  });

  test('inserts a tag through onInsertTag when provided', async () => {
    const container = createContainer();
    const onInsertTag = jest.fn();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
      onInsertTag,
    });

    const buttons = container.querySelectorAll('.tags-insert-btn');
    expect(buttons.length).toBe(3);
    buttons[0].click();
    expect(onInsertTag).toHaveBeenCalledWith('zeta');
  });

  test('omits insert buttons when onInsertTag is not provided', async () => {
    const container = createContainer();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
    });
    expect(container.querySelectorAll('.tags-insert-btn')).toHaveLength(0);
  });
});

describe('renderTagsPanel — current document', () => {
  test('highlights the current document tags and matching tag rows', async () => {
    const container = createContainer();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
      getActiveFilePath: () => '/notes/a.md',
      onOpenFile: jest.fn(),
    });

    const current = container.querySelector('.tags-current');
    expect(current).not.toBeNull();
    const chips = [...current.querySelectorAll('.tags-current-tag')].map((el) => el.textContent);
    expect(chips).toEqual(['#beta', '#zeta']);

    expect(
      container.querySelector('.tags-item[data-tag="zeta"]').classList.contains('tags-item-current')
    ).toBe(true);
    expect(
      container
        .querySelector('.tags-item[data-tag="alpha"]')
        .classList.contains('tags-item-current')
    ).toBe(false);

    container.querySelector('.tags-item[data-tag="zeta"] .tags-tag-toggle').click();
    expect(
      container
        .querySelector('.tags-file-item[data-path="/notes/a.md"]')
        .classList.contains('tags-file-active')
    ).toBe(true);
  });

  test('shows a note when the current document has no tags', async () => {
    const container = createContainer();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue([
        { path: '/notes/a.md', text: '#zeta' },
        { path: '/notes/plain.md', text: 'no tags here' },
      ]),
      getActiveFilePath: () => '/notes/plain.md',
    });

    expect(container.querySelector('.tags-current-empty').textContent).toBe(
      'No tags in this document.'
    );
  });

  test('does not render the current document section when the file is not indexed', async () => {
    const container = createContainer();
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue(sampleFiles),
      getActiveFilePath: () => '/notes/not-listed.md',
    });
    expect(container.querySelector('.tags-current')).toBeNull();
  });
});

describe('renderTagsPanel — safety and refresh', () => {
  test('renders markup in file paths as text, never as HTML', async () => {
    const container = createContainer();
    const evilPath = '/notes/<img src=x onerror="alert(1)">.md';
    await renderTagsPanel(container, {
      listWorkspaceFiles: jest.fn().mockResolvedValue([{ path: evilPath, text: '#safe' }]),
      onOpenFile: jest.fn(),
    });

    container.querySelector('.tags-tag-toggle').click();

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.tags-file-name').textContent).toBe(
      '<img src=x onerror="alert(1)">.md'
    );
    expect(container.querySelector('.tags-file-path').textContent).toBe(evilPath);
    expect(container.querySelector('.tags-file-item').title).toBe(evilPath);
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">.md');
  });

  test('refresh re-reads files and re-renders the panel', async () => {
    const container = createContainer();
    const listWorkspaceFiles = jest
      .fn()
      .mockResolvedValueOnce([{ path: '/notes/a.md', text: '#first' }])
      .mockResolvedValueOnce([{ path: '/notes/b.md', text: '#second #third' }]);

    await renderTagsPanel(container, { listWorkspaceFiles });
    expect(container.querySelector('.tags-item[data-tag="first"]')).not.toBeNull();
    expect(typeof container._refreshTagsPanel).toBe('function');

    await container._refreshTagsPanel();

    expect(listWorkspaceFiles).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.tags-item[data-tag="first"]')).toBeNull();
    expect([...container.querySelectorAll('.tags-item')].map((el) => el.dataset.tag)).toEqual([
      'second',
      'third',
    ]);
  });
});

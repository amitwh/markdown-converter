/**
 * @jest-environment jsdom
 *
 * Tests the standalone ASCII Art Generator window's renderer controller
 * (src/renderer/ascii-controller.js). Loads the real HTML and the real
 * controller script into jsdom, mocks window.electronAPI.generators.ascii,
 * and asserts that:
 *   - The fonts.css <link> uses a src/-relative path (no `..` escape).
 *   - Mode-tab clicks switch the visible mode section.
 *   - Template-button clicks update the preview with the orchestrator's
 *     template:<id> output.
 *   - The pure box renderer wraps text with the requested border style.
 */
const fs = require('fs');
const path = require('path');

const HTML_PATH = path.join(__dirname, '..', 'src', 'ascii-generator.html');
const CONTROLLER_PATH = path.join(__dirname, '..', 'src', 'renderer', 'ascii-controller.js');
const HISTORY_PATH = path.join(__dirname, '..', 'src', 'renderer', 'ascii-history.js');

/**
 * Build the ascii-generator DOM in the jsdom document and execute the
 * controller script in the same realm (window + document globals).
 *
 * The HTML file is parsed by the jsdom document and the controller
 * source is run via `vm.runInThisContext` so its IIFE captures the real
 * `window` and `document` without string interpolation.
 */
function mount(options = {}) {
  const { history = null, apiOverrides = {} } = options;
  // Parse the HTML body content into the jsdom document. We use the
  // existing testRealm — the controller only inspects IDs that exist in
  // the standalone window's HTML, so a minimal copy is fine.
  const html = fs.readFileSync(HTML_PATH, 'utf-8');
  // Strip <head>/<body> wrappers — jsdom already provides those.
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  document.body.innerHTML = bodyMatch ? bodyMatch[1] : html;

  // Preferences and history persist to localStorage; clear them so each
  // test starts from the default mode, then optionally seed history.
  try {
    window.localStorage.clear();
    if (history) {
      window.localStorage.setItem('ascii-clipboard-history-v1', JSON.stringify(history));
    }
  } catch {
    /* jsdom without storage */
  }

  // Mock the electronAPI bridge before the controller reads it.
  const generateMock = jest.fn(async ({ text, font }) => {
    if (typeof font === 'string' && font.startsWith('template:')) {
      return `<<${font.slice('template:'.length)}>>`;
    }
    return `<<font=${font}::text=${text}>>`;
  });
  const apiMock = {
    listFonts: jest.fn(async () => [
      { id: 'standard', label: 'Standard', kind: 'hand-coded' },
      { id: 'big', label: 'Big', kind: 'hand-coded' },
      { id: 'template:arrow-right', label: 'Template · Arrow Right', kind: 'template' },
    ]),
    generate: generateMock,
    lastFont: jest.fn(async () => null),
    copy: jest.fn(async () => undefined),
    save: jest.fn(async () => ({ canceled: true })),
    ...apiOverrides,
  };
  const sendMock = jest.fn();
  const closeMock = jest.fn();
  window.electronAPI = {
    generators: { ascii: apiMock },
    send: sendMock,
  };
  window.close = closeMock;

  // Execute the history helper and controller sources in the test realm.
  // The IIFEs reference `window` and `document` directly, so we wrap them in
  // an outer function that passes the jsdom globals as parameters. Using
  // Function() here is safe: the only interpolated values are the file
  // contents (read from paths we control in the repo), not user input.
  const historySrc = fs.readFileSync(HISTORY_PATH, 'utf-8');
  // eslint-disable-next-line no-new-func
  new Function('window', 'document', historySrc)(window, document);
  const src = fs.readFileSync(CONTROLLER_PATH, 'utf-8');
  // eslint-disable-next-line no-new-func
  new Function('window', 'document', src)(window, document);

  return { apiMock, generateMock, sendMock, closeMock };
}

const realSetTimeout = setTimeout;

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.clearAllMocks();
});

describe('ascii-generator.html — fonts.css link', () => {
  test('does not escape src/ (no "../" in href)', () => {
    const html = fs.readFileSync(HTML_PATH, 'utf-8');
    const linkRe = /<link[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/i;
    const match = html.match(linkRe);
    expect(match).not.toBeNull();
    const href = match[1];
    expect(href.startsWith('../')).toBe(false);
    // The standalone window's document base is src/, so fonts.css must be
    // src/-relative (not ../fonts.css).
    expect(href).toBe('fonts.css');
  });
});

describe('ascii-controller: pure box renderer', () => {
  test('wraps text with a single-line border by default', () => {
    mount();
    const { renderBox } = window.ASCIIBoxRenderer;
    const out = renderBox('Hi', 'single', 0);
    expect(out).toBe('┌────┐\n│ Hi │\n└────┘');
  });

  test('honours padding and ascii (+|-) style', () => {
    mount();
    const { renderBox } = window.ASCIIBoxRenderer;
    const out = renderBox('Hi', 'ascii', 1);
    // 1 space pad + 'Hi' + 1 space pad = width 4 inside, +2 borders = 6 wide.
    expect(out).toBe('+------+\n|  Hi  |\n+------+');
  });
});

describe('ascii-controller: mode-tab switching', () => {
  test('clicking the Box tab reveals box-mode and hides the others', async () => {
    mount();
    await window.ASCIIController.bootstrap();
    const boxTab = document.querySelector('.mode-tab[data-mode="box"]');
    boxTab.click();

    expect(boxTab.classList.contains('active')).toBe(true);
    expect(document.getElementById('box-mode').classList.contains('active')).toBe(true);
    expect(document.getElementById('text-mode').classList.contains('active')).toBe(false);
    expect(document.getElementById('templates-mode').classList.contains('active')).toBe(false);
  });

  test('clicking the Templates tab reveals templates-mode', async () => {
    mount();
    await window.ASCIIController.bootstrap();
    const tplTab = document.querySelector('.mode-tab[data-mode="templates"]');
    tplTab.click();

    expect(tplTab.classList.contains('active')).toBe(true);
    expect(document.getElementById('templates-mode').classList.contains('active')).toBe(true);
  });
});

describe('ascii-controller: template buttons', () => {
  test('clicking a template button renders its content into the preview', async () => {
    const { generateMock } = mount();
    await window.ASCIIController.bootstrap();
    const btn = document.querySelector('.template-btn[data-template="arrow-right"]');
    btn.click();
    // Wait for the async generate() call to resolve.
    await Promise.resolve();
    await Promise.resolve();

    expect(generateMock).toHaveBeenCalledWith(
      expect.objectContaining({ font: 'template:arrow-right' })
    );
    expect(document.getElementById('preview').textContent).toBe('<<arrow-right>>');
    expect(btn.classList.contains('active')).toBe(true);
  });
});

describe('ascii-controller: box renderer alignment and width', () => {
  test('centres content inside a forced minimum width', () => {
    mount();
    const { renderBox } = window.ASCIIBoxRenderer;
    const out = renderBox('Hi', 'single', 0, 'center', 6);
    expect(out).toBe('┌────────┐\n│   Hi   │\n└────────┘');
  });

  test('right-aligns content inside a forced minimum width', () => {
    mount();
    const { renderBox } = window.ASCIIBoxRenderer;
    const out = renderBox('Hi', 'ascii', 0, 'right', 4);
    expect(out).toBe('+------+\n|   Hi |\n+------+');
  });

  test('shadow style draws an offset shadow row', () => {
    mount();
    const { renderBox } = window.ASCIIBoxRenderer;
    const out = renderBox('Hi', 'shadow', 0);
    const lines = out.split('\n');
    expect(lines[0]).toBe('┌────┐░');
    expect(lines[1]).toBe('│ Hi │░');
    expect(lines[3]).toBe(' ░░░░░░');
  });
});

describe('ascii-controller: text options reach the generator', () => {
  test('Refresh sends wrap width, spacing, alignment and smushing', async () => {
    const { generateMock } = mount();
    await window.ASCIIController.bootstrap();
    document.getElementById('text-input').value = 'HI';
    document.getElementById('opt-width').value = '60';
    document.getElementById('opt-spacing').value = '2';
    document.getElementById('opt-justify').value = 'center';
    document.getElementById('opt-layout').value = 'fitted';
    document.getElementById('btn-generate').click();
    await Promise.resolve();
    await Promise.resolve();

    expect(generateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'HI',
        options: expect.objectContaining({
          width: 60,
          spacing: 2,
          justify: 'center',
          horizontalLayout: 'fitted',
        }),
      })
    );
  });

  test('selecting a font from the picker re-renders with that font', async () => {
    const { generateMock } = mount();
    await window.ASCIIController.bootstrap();
    const picker = document.getElementById('font-picker');
    picker.value = 'big';
    picker.dispatchEvent(new window.Event('change'));
    await Promise.resolve();
    await Promise.resolve();

    expect(generateMock).toHaveBeenCalledWith(expect.objectContaining({ font: 'big' }));
  });

  test('font search narrows the picker options', async () => {
    mount();
    await window.ASCIIController.bootstrap();
    const search = document.getElementById('font-search');
    search.value = 'big';
    search.dispatchEvent(new window.Event('input'));
    await new Promise((r) => realSetTimeout(r, 150));
    const options = Array.from(document.getElementById('font-picker').options).map((o) => o.value);
    expect(options).toContain('big');
    expect(options).not.toContain('standard');
  });
});

const flush = () => new Promise((resolve) => realSetTimeout(resolve, 0));

describe('ascii-controller: template categories', () => {
  test('all 19 templates carry a category, including the original 16 buttons', async () => {
    mount();
    await window.ASCIIController.bootstrap();
    const buttons = Array.from(document.querySelectorAll('.template-btn[data-template]'));
    expect(buttons).toHaveLength(19);
    expect(new Set(buttons.map((b) => b.dataset.category))).toEqual(
      new Set(['arrows', 'shapes', 'frames', 'tables'])
    );
    for (const name of [
      'arrow-right',
      'arrow-down',
      'decision',
      'process',
      'flowchart',
      'sequence',
      'network',
      'hierarchy',
      'header',
      'note',
      'warning',
      'info',
      'divider',
      'separator',
      'banner',
      'checklist',
    ]) {
      expect(document.querySelector(`.template-btn[data-template="${name}"]`)).not.toBeNull();
    }
  });

  test('category chips filter visible template thumbnails and groups', async () => {
    mount();
    await window.ASCIIController.bootstrap();
    const arrowBtn = document.querySelector('.template-btn[data-template="arrow-right"]');
    const decisionBtn = document.querySelector('.template-btn[data-template="decision"]');
    const shapesGroup = document.querySelector('.template-category[data-category-group="shapes"]');

    document.querySelector('.template-filter[data-category="arrows"]').click();
    expect(
      document
        .querySelector('.template-filter[data-category="arrows"]')
        .classList.contains('active')
    ).toBe(true);
    expect(arrowBtn.classList.contains('template-hidden')).toBe(false);
    expect(decisionBtn.classList.contains('template-hidden')).toBe(true);
    expect(shapesGroup.classList.contains('template-hidden')).toBe(true);

    document.querySelector('.template-filter[data-category="tables"]').click();
    expect(
      document
        .querySelector('.template-btn[data-template="progress-bar"]')
        .classList.contains('template-hidden')
    ).toBe(false);
    expect(arrowBtn.classList.contains('template-hidden')).toBe(true);

    document.querySelector('.template-filter[data-category="all"]').click();
    expect(arrowBtn.classList.contains('template-hidden')).toBe(false);
    expect(decisionBtn.classList.contains('template-hidden')).toBe(false);
    expect(shapesGroup.classList.contains('template-hidden')).toBe(false);
  });

  test('a template in the filtered category still renders on click', async () => {
    const { generateMock } = mount();
    await window.ASCIIController.bootstrap();
    document.querySelector('.template-filter[data-category="arrows"]').click();
    const btn = document.querySelector('.template-btn[data-template="arrow-right"]');
    btn.click();
    await flush();
    expect(generateMock).toHaveBeenCalledWith(
      expect.objectContaining({ font: 'template:arrow-right' })
    );
    expect(document.getElementById('preview').textContent).toBe('<<arrow-right>>');
  });
});

describe('ascii-controller: output history', () => {
  test('Copy records the preview in localStorage and renders a history row', async () => {
    const { apiMock } = mount();
    await window.ASCIIController.bootstrap();
    document.querySelector('.template-btn[data-template="arrow-right"]').click();
    await flush();
    document.getElementById('btn-copy').click();
    await flush();

    expect(apiMock.copy).toHaveBeenCalledWith('<<arrow-right>>');
    const stored = JSON.parse(window.localStorage.getItem('ascii-clipboard-history-v1'));
    expect(stored).toHaveLength(1);
    expect(stored[0].text).toBe('<<arrow-right>>');
    const rows = document.querySelectorAll('#history-list .history-item');
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector('.history-preview').textContent).toContain('<<arrow-right>>');
    expect(document.getElementById('history-count').textContent).toBe('1 item');
  });

  test('Insert sends the wrapped output and records it once for consecutive duplicates', async () => {
    const { sendMock, closeMock } = mount();
    await window.ASCIIController.bootstrap();
    document.querySelector('.template-btn[data-template="note"]').click();
    await flush();
    document.getElementById('btn-insert').click();
    document.getElementById('btn-copy').click();
    await flush();

    expect(sendMock).toHaveBeenCalledWith('insert-generated-content', '```\n<<note>>\n```\n');
    expect(closeMock).toHaveBeenCalled();
    const stored = JSON.parse(window.localStorage.getItem('ascii-clipboard-history-v1'));
    expect(stored).toHaveLength(1);
    expect(stored[0].text).toBe('<<note>>');
  });

  test('newest outputs come first and different outputs accumulate', async () => {
    mount();
    await window.ASCIIController.bootstrap();
    document.querySelector('.template-btn[data-template="header"]').click();
    await flush();
    document.getElementById('btn-copy').click();
    await flush();
    document.querySelector('.template-btn[data-template="banner"]').click();
    await flush();
    document.getElementById('btn-copy').click();
    await flush();

    const stored = JSON.parse(window.localStorage.getItem('ascii-clipboard-history-v1'));
    expect(stored.map((i) => i.text)).toEqual(['<<banner>>', '<<header>>']);
    const previews = Array.from(document.querySelectorAll('#history-list .history-preview')).map(
      (el) => el.textContent
    );
    expect(previews).toEqual(['<<banner>>', '<<header>>']);
  });

  test('seeded history renders and supports per-item Copy, Insert and Delete', async () => {
    const { apiMock, sendMock, closeMock } = mount({
      history: [
        { id: 'h1', text: 'FIRST', createdAt: 1 },
        { id: 'h2', text: 'SECOND', createdAt: 2 },
      ],
    });
    await window.ASCIIController.bootstrap();
    let rows = document.querySelectorAll('#history-list .history-item');
    expect(rows).toHaveLength(2);

    rows[0].querySelector('[data-history-action="copy"]').click();
    await flush();
    expect(apiMock.copy).toHaveBeenCalledWith('FIRST');

    rows[1].querySelector('[data-history-action="insert"]').click();
    expect(sendMock).toHaveBeenCalledWith('insert-generated-content', '```\nSECOND\n```\n');
    expect(closeMock).toHaveBeenCalled();

    rows[0].querySelector('[data-history-action="delete"]').click();
    rows = document.querySelectorAll('#history-list .history-item');
    expect(rows).toHaveLength(1);
    const stored = JSON.parse(window.localStorage.getItem('ascii-clipboard-history-v1'));
    expect(stored.map((i) => i.id)).toEqual(['h2']);
  });

  test('Clear empties the history list and persists the empty list', async () => {
    mount({
      history: [{ id: 'h1', text: 'FIRST', createdAt: 1 }],
    });
    await window.ASCIIController.bootstrap();
    document.getElementById('btn-clear-history').click();
    expect(document.querySelectorAll('#history-list .history-item')).toHaveLength(0);
    expect(document.querySelector('#history-list .history-empty')).not.toBeNull();
    expect(JSON.parse(window.localStorage.getItem('ascii-clipboard-history-v1'))).toEqual([]);
  });

  test('history list shows the empty state when nothing is stored', async () => {
    mount();
    await window.ASCIIController.bootstrap();
    expect(document.querySelector('#history-list .history-empty')).not.toBeNull();
    expect(document.getElementById('history-count').textContent).toBe('0 items');
  });
});

describe('ascii-controller: custom font import', () => {
  test('Import button calls api.importFont and reloads the custom font list', async () => {
    const listFonts = jest
      .fn()
      .mockResolvedValueOnce([
        { id: 'standard', label: 'Standard', kind: 'hand-coded' },
        { id: 'big', label: 'Big', kind: 'hand-coded' },
      ])
      .mockResolvedValue([
        { id: 'standard', label: 'Standard', kind: 'hand-coded' },
        { id: 'big', label: 'Big', kind: 'hand-coded' },
        {
          id: 'figlet:my-font',
          label: 'FIGlet · My Font (custom)',
          kind: 'figlet',
          custom: true,
        },
      ]);
    const importFont = jest.fn(async () => ({
      success: true,
      font: { id: 'my-font', name: 'My Font' },
    }));
    mount({ apiOverrides: { listFonts, importFont } });
    await window.ASCIIController.bootstrap();
    expect(listFonts).toHaveBeenCalledTimes(1);

    document.getElementById('btn-import-font').click();
    await new Promise((resolve) => realSetTimeout(resolve, 10));

    expect(importFont).toHaveBeenCalledTimes(1);
    expect(listFonts).toHaveBeenCalledTimes(2);
    const options = Array.from(document.getElementById('font-picker').options).map((o) => o.value);
    expect(options).toContain('figlet:my-font');
    // Imported font gets selected so the preview renders with it.
    expect(document.getElementById('font-picker').value).toBe('figlet:my-font');
  });

  test('Import button shows a hint when the bridge has no importFont method', async () => {
    mount();
    await window.ASCIIController.bootstrap();
    document.getElementById('btn-import-font').click();
    await flush();
    expect(document.getElementById('footer-status').textContent).toMatch(/not available/i);
  });

  test('Import failure surfaces the bridge error message', async () => {
    const importFont = jest.fn(async () => ({
      success: false,
      error: 'INVALID_FONT',
      message: 'Missing FIGlet signature line',
    }));
    mount({ apiOverrides: { importFont } });
    await window.ASCIIController.bootstrap();
    document.getElementById('btn-import-font').click();
    await flush();
    expect(document.getElementById('ascii-warning').textContent).toContain(
      'Missing FIGlet signature line'
    );
  });
});

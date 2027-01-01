/** @jest-environment jsdom */

/**
 * Sidebar panel resizer helper: clamping, persistence, pointer drag,
 * keyboard resize and double-click reset.
 */

const {
  DEFAULT_PANEL_WIDTH,
  MIN_PANEL_WIDTH,
  MAX_PANEL_WIDTH,
  KEYBOARD_STEP,
  STORAGE_KEY,
  clampWidth,
  maxWidthForViewport,
  initSidebarResizer,
} = require('../src/sidebar/sidebar-resizer');

function setup({ viewportWidth = 1400, stored } = {}) {
  document.body.innerHTML = `
    <div class="sidebar" id="sidebar">
      <div class="sidebar-panel"></div>
      <div id="sidebar-resizer" role="separator" tabindex="0"></div>
    </div>
  `;
  localStorage.clear();
  if (stored !== undefined) localStorage.setItem(STORAGE_KEY, String(stored));
  let viewport = viewportWidth;
  const sidebar = document.getElementById('sidebar');
  const handle = document.getElementById('sidebar-resizer');
  const api = initSidebarResizer({
    sidebar,
    handle,
    getViewportWidth: () => viewport,
  });
  return {
    sidebar,
    handle,
    api,
    setViewport: (value) => {
      viewport = value;
    },
  };
}

afterEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('clampWidth / maxWidthForViewport', () => {
  test('clamps widths into the allowed range', () => {
    expect(clampWidth(280)).toBe(280);
    expect(clampWidth(50)).toBe(MIN_PANEL_WIDTH);
    expect(clampWidth(9999)).toBe(MAX_PANEL_WIDTH);
    expect(clampWidth('360')).toBe(360);
    expect(clampWidth('nonsense')).toBe(DEFAULT_PANEL_WIDTH);
  });

  test('reserves editor space for narrow viewports', () => {
    expect(maxWidthForViewport(1400)).toBe(MAX_PANEL_WIDTH);
    expect(maxWidthForViewport(800)).toBe(440);
    expect(maxWidthForViewport(400)).toBe(MIN_PANEL_WIDTH);
    expect(maxWidthForViewport(0)).toBe(MAX_PANEL_WIDTH);
  });
});

describe('initSidebarResizer', () => {
  test('initialises to the default width and ARIA values', () => {
    const { sidebar, handle, api } = setup();
    expect(api.getWidth()).toBe(DEFAULT_PANEL_WIDTH);
    expect(sidebar.style.getPropertyValue('--sidebar-panel-width')).toBe('280px');
    expect(handle.getAttribute('aria-valuenow')).toBe('280');
    expect(handle.getAttribute('aria-valuemin')).toBe('200');
    expect(handle.getAttribute('aria-valuemax')).toBe('720');
  });

  test('restores a persisted width and clamps it for the viewport', () => {
    const { sidebar } = setup({ stored: 420 });
    expect(sidebar.style.getPropertyValue('--sidebar-panel-width')).toBe('420px');

    const second = setup({ stored: 900, viewportWidth: 800 });
    expect(second.sidebar.style.getPropertyValue('--sidebar-panel-width')).toBe('440px');
  });

  test('drags wider/narrower and persists the final width', () => {
    const { sidebar, handle, api } = setup();
    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100, button: 0 }));
    expect(document.body.classList.contains('sidebar-resizing')).toBe(true);

    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 160 }));
    expect(api.getWidth()).toBe(340);
    expect(sidebar.style.getPropertyValue('--sidebar-panel-width')).toBe('340px');

    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 70 }));
    expect(api.getWidth()).toBe(250);

    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 70 }));
    expect(document.body.classList.contains('sidebar-resizing')).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBe('250');
    expect(handle.getAttribute('aria-valuenow')).toBe('250');
  });

  test('clamps the drag to the min and max bounds', () => {
    const { handle, api } = setup();
    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 300, button: 0 }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: -500 }));
    expect(api.getWidth()).toBe(MIN_PANEL_WIDTH);
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5000 }));
    expect(api.getWidth()).toBe(MAX_PANEL_WIDTH);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });

  test('ignores non-primary mouse buttons', () => {
    const { handle, api } = setup();
    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100, button: 2 }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 180 }));
    expect(api.getWidth()).toBe(DEFAULT_PANEL_WIDTH);
    expect(document.body.classList.contains('sidebar-resizing')).toBe(false);
  });

  test('supports keyboard resizing with Arrow keys, Home and End', () => {
    const { handle, api } = setup();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(api.getWidth()).toBe(DEFAULT_PANEL_WIDTH + KEYBOARD_STEP);
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(api.getWidth()).toBe(DEFAULT_PANEL_WIDTH);
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(api.getWidth()).toBe(MIN_PANEL_WIDTH);
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(api.getWidth()).toBe(MAX_PANEL_WIDTH);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(String(MAX_PANEL_WIDTH));
  });

  test('double-click resets to the default width', () => {
    const { handle, api } = setup({ stored: 500 });
    expect(api.getWidth()).toBe(500);
    handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(api.getWidth()).toBe(DEFAULT_PANEL_WIDTH);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(String(DEFAULT_PANEL_WIDTH));
  });

  test('window resize clamps the width to the available viewport space', () => {
    const { sidebar, setViewport } = setup({ stored: 600 });
    setViewport(700);
    window.dispatchEvent(new Event('resize'));
    expect(sidebar.style.getPropertyValue('--sidebar-panel-width')).toBe('340px');
  });

  test('destroy removes listeners and returns null for missing elements', () => {
    const { handle, api } = setup();
    api.destroy();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(api.getWidth()).toBe(DEFAULT_PANEL_WIDTH);
    expect(initSidebarResizer({ sidebar: null, handle })).toBeNull();
  });
});

/**
 * Draggable sidebar panel resizer.
 *
 * Lets the user widen or narrow the sidebar panel (the AI chat benefits most)
 * by dragging its right edge, using Left/Right/Home/End keys when the handle
 * has focus, or double-clicking to reset to the default width. The chosen
 * width is clamped to sensible bounds, persisted in localStorage, and kept
 * inside the viewport so the editor always retains usable space.
 *
 * Kept framework-free and injectable for unit tests.
 *
 * @module SidebarResizer
 */

const DEFAULT_PANEL_WIDTH = 280;
const MIN_PANEL_WIDTH = 200;
const MAX_PANEL_WIDTH = 720;
const KEYBOARD_STEP = 16;
const MIN_EDITOR_WIDTH = 360;
const STORAGE_KEY = 'mc-sidebar-panel-width';

/** Clamp a requested panel width into [minWidth, maxWidth]. */
function clampWidth(value, { minWidth = MIN_PANEL_WIDTH, maxWidth = MAX_PANEL_WIDTH } = {}) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return Math.min(maxWidth, Math.max(minWidth, DEFAULT_PANEL_WIDTH));
  }
  const lower = Math.min(minWidth, maxWidth);
  const upper = Math.max(minWidth, maxWidth);
  return Math.round(Math.min(upper, Math.max(lower, numeric)));
}

/** Largest panel width that still leaves room for the editor at this viewport. */
function maxWidthForViewport(viewportWidth, maxWidth = MAX_PANEL_WIDTH) {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return maxWidth;
  return Math.min(maxWidth, Math.max(MIN_PANEL_WIDTH, Math.round(viewportWidth - MIN_EDITOR_WIDTH)));
}

function getSafeStorage() {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  return null;
}

/**
 * Wire a resize handle to a sidebar element.
 *
 * @param {object} options
 * @param {HTMLElement} options.sidebar Element whose `--sidebar-panel-width` custom property is updated
 * @param {HTMLElement} options.handle Focusable separator element receiving pointer/keyboard events
 * @param {string} [options.storageKey]
 * @param {number} [options.minWidth]
 * @param {number} [options.maxWidth]
 * @param {Function} [options.getViewportWidth]
 * @returns {{getWidth: Function, applyWidth: Function, destroy: Function}|null}
 */
function initSidebarResizer({
  sidebar,
  handle,
  storageKey = STORAGE_KEY,
  minWidth = MIN_PANEL_WIDTH,
  maxWidth = MAX_PANEL_WIDTH,
  getViewportWidth,
} = {}) {
  if (!sidebar || !handle) return null;

  const viewportWidth =
    typeof getViewportWidth === 'function'
      ? getViewportWidth
      : () =>
          typeof window !== 'undefined' && Number.isFinite(window.innerWidth)
            ? window.innerWidth
            : 1200;
  const storage = getSafeStorage();
  let currentWidth = DEFAULT_PANEL_WIDTH;
  let dragging = false;
  let startX = 0;
  let startWidth = DEFAULT_PANEL_WIDTH;

  function effectiveMax() {
    const viewportMax = maxWidthForViewport(viewportWidth(), maxWidth);
    return Math.max(minWidth, Math.min(maxWidth, viewportMax));
  }

  function applyWidth(value, { persist = false } = {}) {
    const max = effectiveMax();
    currentWidth = clampWidth(value, { minWidth, maxWidth: max });
    sidebar.style.setProperty('--sidebar-panel-width', `${currentWidth}px`);
    handle.setAttribute('aria-valuenow', String(currentWidth));
    handle.setAttribute('aria-valuemin', String(minWidth));
    handle.setAttribute('aria-valuemax', String(max));
    if (persist && storage) {
      try {
        storage.setItem(storageKey, String(currentWidth));
      } catch {
        // Persisting the width is best-effort.
      }
    }
    return currentWidth;
  }

  let stored = NaN;
  if (storage) {
    try {
      stored = Number(storage.getItem(storageKey));
    } catch {
      stored = NaN;
    }
  }
  applyWidth(Number.isFinite(stored) && stored > 0 ? stored : DEFAULT_PANEL_WIDTH);

  function onMouseMove(event) {
    if (!dragging) return;
    applyWidth(startWidth + (event.clientX - startX));
  }

  function onMouseUp() {
    if (!dragging) return;
    dragging = false;
    document.removeEventListener('mousemove', onMouseMove);
    document.removeEventListener('mouseup', onMouseUp);
    document.body.classList.remove('sidebar-resizing');
    applyWidth(currentWidth, { persist: true });
  }

  function onMouseDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    startX = event.clientX;
    startWidth = currentWidth;
    document.body.classList.add('sidebar-resizing');
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  function onKeyDown(event) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      applyWidth(currentWidth - KEYBOARD_STEP, { persist: true });
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      applyWidth(currentWidth + KEYBOARD_STEP, { persist: true });
    } else if (event.key === 'Home') {
      event.preventDefault();
      applyWidth(minWidth, { persist: true });
    } else if (event.key === 'End') {
      event.preventDefault();
      applyWidth(effectiveMax(), { persist: true });
    }
  }

  function onDoubleClick() {
    applyWidth(DEFAULT_PANEL_WIDTH, { persist: true });
  }

  function onWindowResize() {
    applyWidth(currentWidth);
  }

  handle.addEventListener('mousedown', onMouseDown);
  handle.addEventListener('keydown', onKeyDown);
  handle.addEventListener('dblclick', onDoubleClick);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onWindowResize);
  }

  return {
    getWidth: () => currentWidth,
    applyWidth,
    destroy() {
      handle.removeEventListener('mousedown', onMouseDown);
      handle.removeEventListener('keydown', onKeyDown);
      handle.removeEventListener('dblclick', onDoubleClick);
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', onWindowResize);
      }
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.classList.remove('sidebar-resizing');
    },
  };
}

module.exports = {
  DEFAULT_PANEL_WIDTH,
  MIN_PANEL_WIDTH,
  MAX_PANEL_WIDTH,
  KEYBOARD_STEP,
  STORAGE_KEY,
  clampWidth,
  maxWidthForViewport,
  initSidebarResizer,
};

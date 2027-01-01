/**
 * In-window page chooser for multi-page Visio (.vsdx) imports.
 *
 * The standalone flowchart editor is sandboxed, so it cannot use
 * `window.prompt`. This module owns the accessible modal chooser DOM behavior:
 * focus lands on the page select, Enter confirms, Escape/overlay/Cancel close
 * it, and every close path resets the chooser so it stays hidden until needed.
 *
 * Pure DOM (no Electron, no Node fs), so it is testable under jsdom.
 */

/**
 * Fill the page `<select>` with one option per page. Option values are the
 * page indices so the selected index maps directly to `fromVsdx({ pageIndex })`.
 *
 * @param {HTMLSelectElement} select
 * @param {Array<{index: number, name?: string}>} pages
 */
export function buildPageChooserOptions(select, pages) {
  const doc = select.ownerDocument || document;
  select.replaceChildren();
  for (const page of pages) {
    const option = doc.createElement('option');
    option.value = String(page.index);
    option.textContent = page.name || `Page ${page.index + 1}`;
    select.appendChild(option);
  }
  select.selectedIndex = pages.length > 0 ? 0 : -1;
}

/**
 * Open the page chooser and resolve with the chosen page index.
 *
 * @param {Array<{index: number, name?: string}>} pages
 * @param {{
 *   overlay: HTMLElement,
 *   modal: HTMLElement,
 *   form: HTMLFormElement,
 *   select: HTMLSelectElement,
 *   cancelButton?: HTMLButtonElement
 * }} elements
 * @returns {{promise: Promise<number|null>, cancel: () => void}}
 */
export function openVsdxPageChooser(pages, elements) {
  const { overlay, modal, form, select, cancelButton } = elements || {};
  if (!overlay || !modal || !form || !select) {
    return { promise: Promise.resolve(null), cancel: () => {} };
  }

  const doc = select.ownerDocument || document;
  const previouslyFocused = doc.activeElement;
  buildPageChooserOptions(select, pages);
  modal.hidden = false;
  overlay.hidden = false;
  if (typeof select.focus === 'function') select.focus();

  let settle = () => {};

  const promise = new Promise((resolve) => {
    let settled = false;
    let onSubmit = () => {};
    let onModalKeyDown = () => {};
    let onCancel = () => {};

    const finish = (value) => {
      if (settled) return;
      settled = true;
      form.removeEventListener('submit', onSubmit);
      modal.removeEventListener('keydown', onModalKeyDown);
      if (cancelButton) cancelButton.removeEventListener('click', onCancel);
      overlay.removeEventListener('click', onCancel);
      modal.hidden = true;
      overlay.hidden = true;
      select.replaceChildren();
      select.selectedIndex = -1;
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
      }
      resolve(value);
    };

    onSubmit = (event) => {
      if (event) event.preventDefault();
      const value = Number(select.value);
      finish(Number.isInteger(value) ? value : null);
    };
    onCancel = () => finish(null);
    onModalKeyDown = (event) => {
      if (event.key !== 'Enter') return;
      const tag = event.target && event.target.tagName;
      if (tag === 'BUTTON') return;
      event.preventDefault();
      onSubmit(event);
    };

    settle = finish;
    form.addEventListener('submit', onSubmit);
    modal.addEventListener('keydown', onModalKeyDown);
    if (cancelButton) cancelButton.addEventListener('click', onCancel);
    overlay.addEventListener('click', onCancel);
  });

  return { promise, cancel: () => settle(null) };
}

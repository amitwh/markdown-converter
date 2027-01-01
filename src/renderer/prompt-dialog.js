/**
 * Promise-based CAMS2 modal dialogs replacing window.prompt() (unsupported in
 * Electron renderers). Built on the standard `.modal` shell + ModalManager so
 * they match the rest of the app's dialogs.
 *
 * Values are resolved as raw strings from the form controls (no coercion or
 * trimming); callers trim/validate as needed.
 *
 * @module prompt-dialog
 */

let dialogCounter = 0;

function getModalManager() {
  if (typeof window !== 'undefined' && window.ModalManager) return window.ModalManager;
  return require('../utils/ModalManager').ModalManager;
}

function createFieldElement(field, modalId) {
  const section = document.createElement('div');
  section.className = 'export-section';

  const inputId = `${modalId}-field-${field.name}`;
  const label = document.createElement('label');
  label.setAttribute('for', inputId);
  label.textContent = field.label || field.name;
  section.appendChild(label);

  const type = field.type || 'text';
  let control;
  if (type === 'textarea') {
    control = document.createElement('textarea');
    control.rows = field.rows || 6;
    control.value = field.value !== undefined && field.value !== null ? String(field.value) : '';
  } else {
    control = document.createElement('input');
    control.type = type === 'number' ? 'number' : type === 'password' ? 'password' : 'text';
    control.value = field.value !== undefined && field.value !== null ? String(field.value) : '';
  }
  control.id = inputId;
  control.name = field.name;
  if (field.placeholder) control.placeholder = field.placeholder;
  section.appendChild(control);

  return { section, control };
}

/**
 * Show a CAMS2 form dialog with one or more fields.
 *
 * @param {object} options
 * @param {string} options.title
 * @param {Array<{name:string,label:string,type?:'text'|'password'|'textarea'|'number',value?:string,placeholder?:string,rows?:number}>} options.fields
 * @param {string} [options.confirmLabel='Save']
 * @param {string} [options.cancelLabel='Cancel']
 * @returns {Promise<object|null>} `{ [name]: string }` on submit, `null` on cancel/Escape/backdrop/X
 */
function showFormDialog({
  title,
  fields = [],
  confirmLabel = 'Save',
  cancelLabel = 'Cancel',
} = {}) {
  return new Promise((resolve) => {
    const ModalManager = getModalManager();
    const modalId = `prompt-dialog-${++dialogCounter}`;
    const titleId = `${modalId}-title`;

    const modalEl = document.createElement('div');
    modalEl.className = 'modal hidden';
    modalEl.setAttribute('role', 'dialog');
    modalEl.setAttribute('aria-modal', 'true');
    modalEl.setAttribute('aria-labelledby', titleId);

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.setAttribute('data-close', '');
    modalEl.appendChild(backdrop);

    const content = document.createElement('div');
    content.className = 'modal-content small';

    const header = document.createElement('div');
    header.className = 'modal-header';
    const heading = document.createElement('h3');
    heading.id = titleId;
    heading.textContent = title || '';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'modal-close';
    closeBtn.setAttribute('aria-label', 'Close');
    const closeIcon = document.createElement('i');
    closeIcon.setAttribute('data-lucide', 'x');
    closeBtn.appendChild(closeIcon);
    header.append(heading, closeBtn);

    const body = document.createElement('div');
    body.className = 'modal-body';
    const controls = [];
    fields.forEach((field) => {
      const { section, control } = createFieldElement(field, modalId);
      controls.push({ name: field.name, control });
      body.appendChild(section);
    });

    const footer = document.createElement('div');
    footer.className = 'modal-footer';
    const cancelButton = document.createElement('button');
    cancelButton.type = 'button';
    cancelButton.className = 'btn btn-secondary';
    cancelButton.setAttribute('data-close', '');
    cancelButton.textContent = cancelLabel;
    const confirmButton = document.createElement('button');
    confirmButton.type = 'button';
    confirmButton.className = 'btn btn-primary';
    confirmButton.textContent = confirmLabel;
    footer.append(cancelButton, confirmButton);

    content.append(header, body, footer);
    modalEl.appendChild(content);
    document.body.appendChild(modalEl);

    let settled = false;
    let modalManager = null;

    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const collectValues = () => {
      const values = {};
      controls.forEach(({ name, control }) => {
        values[name] = control.value;
      });
      return values;
    };

    const submit = () => {
      if (settled) return;
      const values = collectValues();
      settle(values);
      if (modalManager) modalManager.close();
    };

    const handleKeydown = (e) => {
      if (e.key !== 'Enter') return;
      const target = e.target;
      const tag = target && target.tagName;
      if (tag === 'TEXTAREA') {
        // Plain Enter inserts a newline; Ctrl/Cmd+Enter submits.
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          submit();
        }
        return;
      }
      if (tag === 'INPUT' || tag === 'SELECT') {
        e.preventDefault();
        submit();
      }
    };

    modalEl.addEventListener('modal:close', () => {
      settle(null);
      if (modalManager) modalManager.destroy();
      modalEl.remove();
    });
    content.addEventListener('keydown', handleKeydown);
    confirmButton.addEventListener('click', submit);

    modalManager = new ModalManager(modalEl, { focusFirst: false });
    modalManager.open();
    const firstControl = controls[0] && controls[0].control;
    if (firstControl && typeof firstControl.focus === 'function') {
      firstControl.focus();
    }
  });
}

/**
 * Single-field text prompt wrapper around showFormDialog.
 *
 * @param {object} options
 * @param {string} options.title
 * @param {string} options.label
 * @param {string} [options.defaultValue='']
 * @param {string} [options.placeholder='']
 * @param {string} [options.confirmLabel='Save']
 * @returns {Promise<string|null>} raw input value, or null on cancel
 */
function showPromptDialog({
  title,
  label,
  defaultValue = '',
  placeholder = '',
  confirmLabel = 'Save',
} = {}) {
  return showFormDialog({
    title,
    confirmLabel,
    fields: [
      {
        name: 'value',
        label,
        type: 'text',
        value: defaultValue,
        placeholder,
      },
    ],
  }).then((result) => (result === null ? null : result.value));
}

/**
 * Show a CAMS2 confirmation dialog (replaces unsupported/blocking native
 * window.confirm prompt flows).
 *
 * @param {object} options
 * @param {string} options.title
 * @param {string} [options.message='']
 * @param {string} [options.confirmLabel='Continue']
 * @param {string} [options.cancelLabel='Cancel']
 * @param {boolean} [options.danger=false]
 * @returns {Promise<boolean>} true on confirm, false on cancel/Escape/backdrop/X
 */
function showConfirmDialog({
  title = 'Confirm',
  message = '',
  confirmLabel = 'Continue',
  cancelLabel = 'Cancel',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    const ModalManager = getModalManager();
    const modalId = `confirm-dialog-${++dialogCounter}`;
    const titleId = `${modalId}-title`;

    const modalEl = document.createElement('div');
    modalEl.className = 'modal hidden';
    modalEl.setAttribute('role', 'dialog');
    modalEl.setAttribute('aria-modal', 'true');
    modalEl.setAttribute('aria-labelledby', titleId);

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.setAttribute('data-close', '');
    modalEl.appendChild(backdrop);

    const content = document.createElement('div');
    content.className = 'modal-content small';

    const header = document.createElement('div');
    header.className = 'modal-header';
    const heading = document.createElement('h3');
    heading.id = titleId;
    heading.textContent = title;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'modal-close';
    closeBtn.setAttribute('aria-label', 'Close');
    const closeIcon = document.createElement('i');
    closeIcon.setAttribute('data-lucide', 'x');
    closeBtn.appendChild(closeIcon);
    header.append(heading, closeBtn);

    const body = document.createElement('div');
    body.className = 'modal-body';
    const text = document.createElement('p');
    text.className = 'confirm-dialog-message';
    text.textContent = message;
    body.appendChild(text);

    const footer = document.createElement('div');
    footer.className = 'modal-footer';
    const cancelButton = document.createElement('button');
    cancelButton.type = 'button';
    cancelButton.className = 'btn btn-secondary';
    cancelButton.setAttribute('data-close', '');
    cancelButton.textContent = cancelLabel;
    const confirmButton = document.createElement('button');
    confirmButton.type = 'button';
    confirmButton.className = danger ? 'btn btn-primary btn-danger' : 'btn btn-primary';
    confirmButton.textContent = confirmLabel;
    footer.append(cancelButton, confirmButton);

    content.append(header, body, footer);
    modalEl.appendChild(content);
    document.body.appendChild(modalEl);

    let settled = false;
    let modalManager = null;

    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
      if (modalManager) modalManager.close();
    };

    modalEl.addEventListener('modal:close', () => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
      if (modalManager) modalManager.destroy();
      modalEl.remove();
    });
    confirmButton.addEventListener('click', () => settle(true));

    modalManager = new ModalManager(modalEl, { focusFirst: false });
    modalManager.open();
    if (typeof confirmButton.focus === 'function') confirmButton.focus();
  });
}

module.exports = { showFormDialog, showPromptDialog, showConfirmDialog };

/**
 * @jest-environment jsdom
 */

const { showAnalyticsModal } = require('../src/analytics/analytics-panel');

function createTabManager(content = 'Hello world. This is a short test.') {
  return { getEditorContent: () => content };
}

function pressEscape() {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('showAnalyticsModal', () => {
  test('renders dialog semantics and the Lucide close icon', () => {
    showAnalyticsModal(createTabManager());
    const overlay = document.getElementById('analytics-modal');
    expect(overlay.getAttribute('role')).toBe('dialog');
    expect(overlay.getAttribute('aria-modal')).toBe('true');
    expect(overlay.getAttribute('aria-labelledby')).toBe('analytics-title');
    expect(document.getElementById('analytics-title').textContent).toBe('Writing Analytics');
    expect(overlay.querySelector('.analytics-close i[data-lucide="x"]')).not.toBeNull();
  });

  test('Escape closes the modal and removes its keydown listener', () => {
    showAnalyticsModal(createTabManager());
    expect(document.getElementById('analytics-modal')).not.toBeNull();
    const removeSpy = jest.spyOn(document, 'removeEventListener');

    pressEscape();

    expect(document.getElementById('analytics-modal')).toBeNull();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    removeSpy.mockRestore();
  });

  test('close button removes the keydown listener', () => {
    showAnalyticsModal(createTabManager());
    const removeSpy = jest.spyOn(document, 'removeEventListener');

    document.querySelector('.analytics-close').click();

    expect(document.getElementById('analytics-modal')).toBeNull();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    removeSpy.mockRestore();
  });

  test('backdrop click closes and removes the keydown listener', () => {
    showAnalyticsModal(createTabManager());
    const overlay = document.getElementById('analytics-modal');
    const removeSpy = jest.spyOn(document, 'removeEventListener');

    overlay.click();

    expect(document.getElementById('analytics-modal')).toBeNull();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    removeSpy.mockRestore();
  });
});

/**
 * @jest-environment jsdom
 */

const { renderHistoryPanel } = require('../src/sidebar/history-panel');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function createDeps(historyOverrides = {}) {
  return {
    getCurrentFilePath: () => '/notes/doc.md',
    getCurrentContent: () => 'new line',
    replaceContent: jest.fn(),
    history: {
      list: jest.fn().mockResolvedValue([
        {
          id: 'v1',
          createdAt: Date.now() - 1000,
          label: 'version',
          wordCount: 2,
        },
      ]),
      read: jest.fn().mockResolvedValue('old line'),
      save: jest.fn().mockResolvedValue(true),
      delete: jest.fn().mockResolvedValue(true),
      ...historyOverrides,
    },
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('history panel diff modal', () => {
  async function openDiffModal() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderHistoryPanel(container, createDeps());
    container.querySelector('[data-action="diff"]').click();
    await flush();
    return container;
  }

  test('opens the diff dialog and closes it with Escape, removing the listener', async () => {
    await openDiffModal();
    expect(document.querySelector('.history-diff-dialog')).not.toBeNull();
    const removeSpy = jest.spyOn(document, 'removeEventListener');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(document.querySelector('.history-diff-dialog')).toBeNull();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    removeSpy.mockRestore();
  });

  test('close button and backdrop also remove the keydown listener', async () => {
    await openDiffModal();
    let removeSpy = jest.spyOn(document, 'removeEventListener');

    document.querySelector('.history-diff-dialog button').click();
    expect(document.querySelector('.history-diff-dialog')).toBeNull();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    removeSpy.mockRestore();

    await openDiffModal();
    const overlay = document.querySelector('.ai-settings-overlay');
    removeSpy = jest.spyOn(document, 'removeEventListener');
    overlay.click();
    expect(document.querySelector('.history-diff-dialog')).toBeNull();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    removeSpy.mockRestore();
  });
});

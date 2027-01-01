/**
 * @jest-environment node
 *
 * PDF password helper tests — retry/prompt flow for encrypted PDFs with an
 * injected loading-task factory and prompt callback.
 */
const PdfPassword = require('../src/renderer/pdf-password');

function passwordError(message = 'No password given', code = 1) {
  const error = new Error(message);
  error.name = 'PasswordException';
  error.code = code;
  return error;
}

function factoryFromBehaviours(behaviours) {
  let call = 0;
  return jest.fn((options) => {
    const behaviour = behaviours[Math.min(call++, behaviours.length - 1)];
    if (behaviour === 'success') {
      return { promise: Promise.resolve({ numPages: 2, password: options.password }) };
    }
    return { promise: Promise.reject(behaviour), destroy: jest.fn().mockResolvedValue(undefined) };
  });
}

describe('pdf-password helpers', () => {
  test('recognises PDF.js PasswordException and password messages', () => {
    expect(PdfPassword.isPdfPasswordError(passwordError())).toBe(true);
    expect(PdfPassword.isPdfPasswordError(new Error('No password given'))).toBe(true);
    expect(PdfPassword.isPdfPasswordError(new Error('Incorrect Password'))).toBe(true);
    expect(PdfPassword.isPdfPasswordError(new Error('Invalid PDF structure'))).toBe(false);
    expect(PdfPassword.isPdfPasswordError(null)).toBe(false);
  });

  test('distinguishes incorrect-password errors', () => {
    expect(PdfPassword.isIncorrectPasswordError(passwordError('Incorrect Password', 2))).toBe(true);
    expect(PdfPassword.isIncorrectPasswordError(passwordError('No password given', 1))).toBe(false);
  });

  test('loads an unencrypted PDF without prompting', async () => {
    const loadTaskFactory = factoryFromBehaviours(['success']);
    const askPassword = jest.fn();
    const result = await PdfPassword.openPdfDocumentWithPassword({
      loadTaskFactory,
      filePath: '/docs/plain.pdf',
      readBytes: async () => new Uint8Array([1, 2, 3]),
      askPassword,
    });
    expect(result.document).toEqual({ numPages: 2, password: undefined });
    expect(result.password).toBeNull();
    expect(result.attempts).toBe(0);
    expect(askPassword).not.toHaveBeenCalled();
    expect(loadTaskFactory).toHaveBeenCalledWith({ data: new Uint8Array([1, 2, 3]) });
  });

  test('prompts for a password and retries with it', async () => {
    const loadTaskFactory = factoryFromBehaviours([passwordError(), 'success']);
    const askPassword = jest.fn().mockResolvedValue('s3cret');
    const result = await PdfPassword.openPdfDocumentWithPassword({
      loadTaskFactory,
      filePath: '/docs/locked.pdf',
      readBytes: async () => [1, 2],
      askPassword,
    });
    expect(result.document).toEqual({ numPages: 2, password: 's3cret' });
    expect(result.password).toBe('s3cret');
    expect(result.attempts).toBe(1);
    expect(askPassword).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 1, incorrect: false })
    );
    expect(loadTaskFactory.mock.calls[1][0]).toEqual({
      data: new Uint8Array([1, 2]),
      password: 's3cret',
    });
  });

  test('flags the retry after an incorrect password', async () => {
    const loadTaskFactory = factoryFromBehaviours([
      passwordError(),
      passwordError('Incorrect Password', 2),
      'success',
    ]);
    const askPassword = jest.fn().mockResolvedValueOnce('wrong').mockResolvedValueOnce('right');
    const result = await PdfPassword.openPdfDocumentWithPassword({
      loadTaskFactory,
      filePath: '/docs/locked.pdf',
      readBytes: async () => new Uint8Array(),
      askPassword,
    });
    expect(askPassword.mock.calls[0][0]).toMatchObject({ attempt: 1, incorrect: false });
    expect(askPassword.mock.calls[1][0]).toMatchObject({ attempt: 2, incorrect: true });
    expect(result.password).toBe('right');
    expect(result.document.password).toBe('right');
  });

  test('stops cleanly when the user cancels password entry', async () => {
    const loadTaskFactory = factoryFromBehaviours([passwordError()]);
    const askPassword = jest.fn().mockResolvedValue(null);
    await expect(
      PdfPassword.openPdfDocumentWithPassword({
        loadTaskFactory,
        filePath: '/docs/locked.pdf',
        readBytes: async () => new Uint8Array(),
        askPassword,
      })
    ).rejects.toMatchObject({ code: 'PDF_PASSWORD_CANCELLED' });
  });

  test('fails after the maximum number of attempts', async () => {
    const loadTaskFactory = factoryFromBehaviours([passwordError()]);
    const askPassword = jest.fn().mockResolvedValue('still-wrong');
    await expect(
      PdfPassword.openPdfDocumentWithPassword({
        loadTaskFactory,
        filePath: '/docs/locked.pdf',
        readBytes: async () => new Uint8Array(),
        askPassword,
        maxAttempts: 2,
      })
    ).rejects.toThrow(/Too many incorrect password attempts/);
    expect(askPassword).toHaveBeenCalledTimes(2);
  });

  test('rethrows non-password errors without prompting', async () => {
    const loadTaskFactory = factoryFromBehaviours([new Error('Invalid PDF structure')]);
    const askPassword = jest.fn();
    await expect(
      PdfPassword.openPdfDocumentWithPassword({
        loadTaskFactory,
        filePath: '/docs/broken.pdf',
        readBytes: async () => new Uint8Array(),
        askPassword,
      })
    ).rejects.toThrow(/Invalid PDF structure/);
    expect(askPassword).not.toHaveBeenCalled();
  });

  test('validates required dependencies', async () => {
    await expect(PdfPassword.openPdfDocumentWithPassword({})).rejects.toThrow(
      /loadTaskFactory is required/
    );
  });
});

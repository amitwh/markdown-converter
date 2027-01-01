/**
 * Password-protected PDF loading helper.
 *
 * PDF.js rejects `getDocument({ data })` with a `PasswordException` when a PDF
 * is encrypted. This module retries the loading task with a password supplied
 * by the caller's prompt callback, distinguishing "password required" from
 * "incorrect password" and stopping cleanly when the user cancels or exceeds
 * the attempt limit. Pure renderer module (no Electron imports) so tests can
 * inject the loading-task factory and prompt callback.
 *
 * @module pdf-password
 */

const MAX_PASSWORD_ATTEMPTS = 5;

function isPdfPasswordError(error) {
  if (!error) return false;
  if (error.name === 'PasswordException') return true;
  const message = String(error.message || '');
  return /no password given|incorrect password|password required|password is incorrect/i.test(
    message
  );
}

function isIncorrectPasswordError(error) {
  if (!error) return false;
  if (error.code === 2) return true;
  return /incorrect password|password is incorrect/i.test(String(error.message || ''));
}

function cancelledPasswordError(message) {
  const error = new Error(message || 'Password entry was cancelled.');
  error.code = 'PDF_PASSWORD_CANCELLED';
  return error;
}

/**
 * Load a PDF, prompting for a password when PDF.js reports one is required.
 *
 * @param {{
 *   loadTaskFactory: (options: { data: Uint8Array, password?: string }) => { promise: Promise<any>, destroy?: Function },
 *   filePath: string,
 *   readBytes: (filePath: string) => Promise<Uint8Array|ArrayBuffer|number[]>,
 *   askPassword: (context: { attempt: number, incorrect: boolean, error: Error }) => Promise<string|null>|string|null,
 *   maxAttempts?: number
 * }} options
 * @returns {Promise<{ document: any, password: string|null, attempts: number }>}
 */
async function openPdfDocumentWithPassword(options = {}) {
  const {
    loadTaskFactory,
    filePath,
    readBytes,
    askPassword,
    maxAttempts = MAX_PASSWORD_ATTEMPTS,
  } = options;
  if (typeof loadTaskFactory !== 'function') throw new Error('loadTaskFactory is required');
  if (typeof readBytes !== 'function') throw new Error('readBytes is required');
  if (typeof askPassword !== 'function') throw new Error('askPassword is required');

  const raw = await readBytes(filePath);
  const data = raw instanceof Uint8Array ? raw : new Uint8Array(raw || []);
  let password;
  let attempts = 0;

  for (;;) {
    const taskOptions = { data };
    if (password !== undefined && password !== null) taskOptions.password = password;
    let task;
    try {
      task = loadTaskFactory(taskOptions);
      const document = await task.promise;
      return { document, password: password !== undefined ? password : null, attempts };
    } catch (error) {
      try {
        if (task && typeof task.destroy === 'function') await task.destroy();
      } catch {
        // cleanup is best effort
      }
      if (!isPdfPasswordError(error)) throw error;
      attempts++;
      if (attempts > maxAttempts) {
        throw cancelledPasswordError('Too many incorrect password attempts.');
      }
      const incorrect = attempts > 1 || isIncorrectPasswordError(error);
      const answer = await askPassword({ attempt: attempts, incorrect, error });
      if (answer === null || answer === undefined) {
        throw cancelledPasswordError('Password entry was cancelled.');
      }
      password = String(answer);
    }
  }
}

module.exports = {
  MAX_PASSWORD_ATTEMPTS,
  isPdfPasswordError,
  isIncorrectPasswordError,
  openPdfDocumentWithPassword,
};

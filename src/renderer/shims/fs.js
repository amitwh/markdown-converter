/**
 * Minimal synchronous `fs` shim for the sandboxed main-window renderer.
 *
 * Only the two bounded operations still used by renderer code are provided;
 * both delegate to validated main-process IPC handlers via preload. Existing
 * source-level `fs` imports remain testable under Jest, where Node's real
 * `fs` is used instead of this bundle alias.
 */

function getFileBridge() {
  const api = typeof window !== 'undefined' && window.electronAPI ? window.electronAPI : null;
  return api && api.file ? api.file : null;
}

function existsSync(filePath) {
  const file = getFileBridge();
  if (!file || typeof file.existsSync !== 'function') return false;
  try {
    return file.existsSync(filePath) === true;
  } catch {
    return false;
  }
}

function readFileSync(filePath, encoding) {
  const file = getFileBridge();
  if (!file) throw new Error('File bridge is unavailable');
  if (typeof encoding === 'string') {
    if (typeof file.readTextSync !== 'function') throw new Error('File bridge is unavailable');
    return file.readTextSync(filePath);
  }
  if (typeof file.readSync !== 'function') throw new Error('File bridge is unavailable');
  return file.readSync(filePath);
}

function writeFileSync() {
  throw new Error('Direct filesystem writes are not available in the sandboxed renderer');
}

module.exports = { existsSync, readFileSync, writeFileSync };

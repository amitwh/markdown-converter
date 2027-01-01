'use strict';

/**
 * Atomic file writes — temp file + rename in the same directory so a crash
 * or interrupted write cannot leave a half-written settings/JSON file.
 *
 * @module AtomicFile
 */

const fs = require('fs');
const pathUtil = require('path');

function tempPathFor(filePath) {
  return `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
}

/**
 * Write text atomically. Creates parent directories when missing.
 * @param {string} filePath
 * @param {string} content
 * @param {object} [fsImpl]
 * @returns {boolean}
 */
function writeTextAtomic(filePath, content, fsImpl = fs) {
  if (typeof filePath !== 'string' || !filePath) return false;
  const tmp = tempPathFor(filePath);
  try {
    const dir = pathUtil.dirname(filePath);
    if (dir && typeof fsImpl.mkdirSync === 'function') {
      fsImpl.mkdirSync(dir, { recursive: true });
    }
    fsImpl.writeFileSync(tmp, content, 'utf-8');
    fsImpl.renameSync(tmp, filePath);
    return true;
  } catch {
    try {
      if (typeof fsImpl.unlinkSync === 'function') fsImpl.unlinkSync(tmp);
    } catch {
      // best effort cleanup
    }
    return false;
  }
}

/**
 * Serialize a value as formatted JSON and write atomically.
 * @param {string} filePath
 * @param {*} value
 * @param {object} [fsImpl]
 * @returns {boolean}
 */
function writeJsonAtomic(filePath, value, fsImpl = fs) {
  return writeTextAtomic(filePath, JSON.stringify(value, null, 2), fsImpl);
}

module.exports = { writeTextAtomic, writeJsonAtomic, tempPathFor };

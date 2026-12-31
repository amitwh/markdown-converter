/**
 * Rename-refactor helpers (v5 M5.3).
 *
 * When a Markdown note is renamed, wiki-links pointing at the old note name
 * should follow it. Pure CommonJS, Electron/DOM-free.
 *
 * Targets match by note stem (basename without extension), by full basename,
 * or by relative path with forward slashes — case-insensitive. Links inside
 * fenced code blocks or inline code spans are left untouched.
 *
 * @module rename-refactor
 */

const path = require('path');

function normalizeSlashes(p) {
  return String(p || '').replace(/\\/g, '/');
}

function basenameOf(p) {
  return normalizeSlashes(p).split('/').pop() || '';
}

function stemOf(p) {
  const base = basenameOf(p);
  const ext = path.extname(base);
  return ext ? base.slice(0, -ext.length) : base;
}

function dirnameOf(p) {
  const norm = normalizeSlashes(p);
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(0, idx) : '';
}

/** Build the set of target spellings that identify the old note. */
function targetNamesFor(filePath) {
  const names = new Set();
  const stem = stemOf(filePath);
  const base = basenameOf(filePath);
  if (stem) names.add(stem.toLowerCase());
  if (base) names.add(base.toLowerCase());
  if (filePath) names.add(normalizeSlashes(filePath).toLowerCase());
  return names;
}

/** Mask fenced code blocks and inline code spans without changing offsets. */
function maskCode(text) {
  const chars = String(text).split('');
  const lines = String(text).split(/\r?\n/);
  let offset = 0;
  let fence = null;
  for (const line of lines) {
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) {
        fence = marker;
      } else if (marker === fence) {
        fence = null;
      }
      for (let i = 0; i < line.length; i += 1) chars[offset + i] = ' ';
    } else if (fence) {
      for (let i = 0; i < line.length; i += 1) chars[offset + i] = ' ';
    } else {
      // Mask inline code spans on non-fenced lines.
      const re = /(`+)([^`]*?)\1/g;
      let m;
      while ((m = re.exec(line)) !== null) {
        for (let i = m.index; i < m.index + m[0].length; i += 1) {
          chars[offset + i] = ' ';
        }
      }
    }
    offset += line.length + 1;
  }
  return chars.join('');
}

/** Escape text for literal use inside a RegExp. */
function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Rewrite wiki links in `text` that point at the old note.
 * `[[old]]`, `[[old#heading]]`, `[[old|alias]]`, `[[old#h|alias]]` are all
 * supported and the heading/alias parts are preserved.
 *
 * @param {string} text
 * @param {string} oldPath
 * @param {string} newPath
 * @returns {{ text: string, replacements: number }}
 */
function renameWikiLinksInText(text, oldPath, newPath) {
  if (typeof text !== 'string' || text.length === 0) {
    return { text: typeof text === 'string' ? text : '', replacements: 0 };
  }
  const newStem = stemOf(newPath);
  const newBase = basenameOf(newPath);
  const oldTargets = targetNamesFor(oldPath);
  const masked = maskCode(text);
  // Match [[target(#heading)?(|alias)?]] on unmasked content only.
  const linkRe = /\[\[([^\]\n]+?)\]\]/g;
  let out = '';
  let last = 0;
  let replacements = 0;
  let match;
  while ((match = linkRe.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    // If the link overlaps masked code, leave it alone.
    if (masked.slice(start, end).trim().length === 0) continue;
    const inner = match[1];
    // Split target from optional alias and heading.
    const pipeIdx = inner.indexOf('|');
    const targetPart = pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner;
    const aliasPart = pipeIdx >= 0 ? inner.slice(pipeIdx) : '';
    const hashIdx = targetPart.indexOf('#');
    const targetRaw = hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart;
    const headingPart = hashIdx >= 0 ? targetPart.slice(hashIdx) : '';
    const targetNorm = normalizeSlashes(targetRaw.trim());
    if (!targetNorm) continue;
    const targetLower = targetNorm.toLowerCase();
    let matches =
      oldTargets.has(targetLower) || oldTargets.has(targetLower.replace(/\.(md|markdown)$/i, ''));
    if (!matches && targetLower.includes('/')) {
      const oldNorm = normalizeSlashes(oldPath).toLowerCase();
      matches =
        oldNorm === targetLower ||
        oldNorm === `${targetLower}.md` ||
        oldNorm === `${targetLower}.markdown` ||
        oldNorm.endsWith(`/${targetLower}`) ||
        oldNorm.endsWith(`/${targetLower}.md`) ||
        oldNorm.endsWith(`/${targetLower}.markdown`);
    }
    if (!matches) continue;

    // Prefer the same suffix style the author used: if the link omitted a
    // path and extension, emit the new stem; if it used a relative path,
    // keep the same trailing path depth; otherwise prefer the new base.
    let replacementTarget;
    if (targetNorm.includes('/')) {
      if (targetNorm.startsWith('/')) {
        replacementTarget = normalizeSlashes(newPath);
      } else {
        const depth = targetNorm.split('/').filter(Boolean).length;
        const newSegs = normalizeSlashes(newPath)
          .split('/')
          .filter(Boolean);
        let suffixSegs = newSegs.slice(-Math.max(1, depth));
        if (!/\.(md|markdown)$/i.test(targetRaw.trim()) && suffixSegs.length > 0) {
          suffixSegs = [
            ...suffixSegs.slice(0, -1),
            stemOf(suffixSegs[suffixSegs.length - 1]),
          ];
        }
        replacementTarget = suffixSegs.join('/') || newStem;
      }
    } else if (/\.(md|markdown)$/i.test(targetRaw.trim())) {
      replacementTarget = newBase;
    } else {
      replacementTarget = newStem;
    }
    const replaced = `[[${replacementTarget}${headingPart}${aliasPart}]]`;
    if (replaced !== match[0]) {
      out += text.slice(last, start) + replaced;
      last = end;
      replacements += 1;
    }
  }
  if (replacements === 0) return { text, replacements: 0 };
  out += text.slice(last);
  return { text: out, replacements };
}

/**
 * Compute the refactor plan for renaming a note across a workspace.
 *
 * @param {Array<{path: string, text: string}>} files
 * @param {{oldPath: string, newPath: string}} options
 * @returns {{ updates: Array<{path: string, text: string, replacements: number}>, totalReplacements: number }}
 */
function computeRenamePlan(files, { oldPath, newPath } = {}) {
  if (!oldPath || !newPath) {
    throw new Error('computeRenamePlan: oldPath and newPath are required');
  }
  if (oldPath === newPath) {
    return { updates: [], totalReplacements: 0 };
  }
  const updates = [];
  let totalReplacements = 0;
  for (const file of Array.isArray(files) ? files : []) {
    if (!file || typeof file.path !== 'string' || typeof file.text !== 'string') continue;
    const result = renameWikiLinksInText(file.text, oldPath, newPath);
    if (result.replacements > 0) {
      updates.push({
        path: normalizeSlashes(file.path),
        text: result.text,
        replacements: result.replacements,
      });
      totalReplacements += result.replacements;
    }
  }
  updates.sort((a, b) => a.path.localeCompare(b.path));
  return { updates, totalReplacements };
}

/** Return a new files array with planned updates applied (no mutation). */
function applyRenamePlan(files, plan) {
  const byPath = new Map(
    ((plan && plan.updates) || []).map((update) => [normalizeSlashes(update.path), update.text])
  );
  return (Array.isArray(files) ? files : []).map((file) => {
    if (!file || typeof file.path !== 'string') return file;
    const updated = byPath.get(normalizeSlashes(file.path));
    return updated === undefined ? file : { ...file, text: updated };
  });
}

/**
 * Validate a user-entered new note name (single file name, no path
 * separators / traversal).
 * @param {string} name
 * @returns {{ valid: boolean, error?: string, fileName?: string }}
 */
function validateNewNoteName(name) {
  if (typeof name !== 'string') return { valid: false, error: 'Enter a file name.' };
  const trimmed = name.trim();
  if (!trimmed) return { valid: false, error: 'Enter a file name.' };
  if (trimmed.length > 200) return { valid: false, error: 'File name is too long.' };
  if (trimmed.includes('\0')) return { valid: false, error: 'Invalid file name.' };
  if (/[\\/]/.test(trimmed)) return { valid: false, error: 'Enter a name only, not a path.' };
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('..')) {
    return { valid: false, error: 'Invalid file name.' };
  }
  const fileName = /\.(md|markdown)$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
  return { valid: true, fileName };
}

module.exports = {
  stemOf,
  basenameOf,
  dirnameOf,
  normalizeSlashes,
  renameWikiLinksInText,
  computeRenamePlan,
  applyRenamePlan,
  validateNewNoteName,
  _escapeRegExp: escapeRegExp,
};

/**
 * Pure path shim for the bundled browser renderer.
 *
 * Mirrors the subset of Node's `path` API used by renderer modules while
 * supporting both POSIX and Windows-style paths. File-system access itself is
 * never performed here — path maths is pure string processing.
 */

function isWindowsPath(...parts) {
  for (const part of parts) {
    if (typeof part !== 'string') continue;
    if (/^[A-Za-z]:/.test(part)) return true;
    if (part.includes('\\') && !part.includes('/')) return true;
  }
  return false;
}

function sepFor(win) {
  return win ? '\\' : '/';
}

function normalizeWin(p) {
  let s = String(p ?? '').replace(/\//g, '\\');
  const driveMatch = /^([A-Za-z]:)/.exec(s);
  const drive = driveMatch ? driveMatch[1] : '';
  if (drive) s = s.slice(drive.length);
  const unc = s.startsWith('\\\\');
  const parts = s.split('\\');
  const resolved = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (resolved.length && resolved[resolved.length - 1] !== '..') resolved.pop();
      else if (!drive && !unc) resolved.push('..');
      continue;
    }
    resolved.push(part);
  }
  let out = resolved.join('\\');
  if (unc) out = `\\\\${out}`;
  else if (drive) out = `${drive}${out ? `\\${out}` : ''}`;
  else if (s.startsWith('\\')) out = `\\${out}`;
  return out || '.';
}

function normalizePosix(p) {
  const s = String(p ?? '');
  const absolute = s.startsWith('/');
  const trailing = s.length > 1 && s.endsWith('/');
  const resolved = [];
  for (const part of s.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (resolved.length && resolved[resolved.length - 1] !== '..') resolved.pop();
      else if (!absolute) resolved.push('..');
      continue;
    }
    resolved.push(part);
  }
  let out = resolved.join('/');
  if (absolute) out = `/${out}`;
  if (trailing && out && out !== '/') out += '/';
  return out || (absolute ? '/' : '.');
}

function normalize(p) {
  const win = isWindowsPath(p);
  return win ? normalizeWin(p) : normalizePosix(String(p ?? '').replace(/\\/g, '/'));
}

function basename(p, ext) {
  const win = isWindowsPath(p);
  const s = String(p ?? '');
  const sepPattern = win ? /[\\/]/ : /\//;
  const trimmed = s.replace(/[\\/]+$/, '') || s;
  const base = trimmed.split(sepPattern).pop() || '';
  if (typeof ext === 'string' && ext && base.endsWith(ext) && base !== ext) {
    return base.slice(0, -ext.length);
  }
  return base;
}

function dirname(p) {
  const win = isWindowsPath(p);
  const s = String(p ?? '').replace(/[\\/]+$/, '');
  if (!s) return win ? '.' : '.';
  const sepPattern = win ? /[\\/]/ : /\//;
  const parts = s.split(sepPattern);
  if (parts.length <= 1) {
    if (/^[A-Za-z]:$/.test(parts[0] || '')) return `${parts[0]}\\`;
    return s.startsWith('/') ? '/' : '.';
  }
  parts.pop();
  const joined = parts.join(sepFor(win));
  return joined || (s.startsWith('/') ? '/' : '.');
}

function extname(p) {
  const base = basename(p);
  const idx = base.lastIndexOf('.');
  if (idx <= 0) return '';
  return base.slice(idx);
}

function join(...parts) {
  const win = isWindowsPath(...parts);
  const sep = sepFor(win);
  const filtered = parts.filter((part) => typeof part === 'string' && part.length > 0);
  if (!filtered.length) return '.';
  const joined = filtered
    .map((part, index) => {
      let s = String(part);
      if (index > 0) s = s.replace(/^[\\/]+/, '');
      if (index < filtered.length - 1) s = s.replace(/[\\/]+$/, '');
      return s;
    })
    .join(sep);
  return normalize(joined);
}

function resolve(...parts) {
  const win = isWindowsPath(...parts);
  let resolved = '';
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const part = String(parts[i] ?? '');
    if (!part) continue;
    resolved = resolved ? `${part}${sepFor(win)}${resolved}` : part;
    if (isAbsolute(part)) break;
  }
  if (!resolved) resolved = '.';
  return normalize(resolved);
}

function isAbsolute(p) {
  const s = String(p ?? '');
  return s.startsWith('/') || s.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(s);
}

function relative(from, to) {
  const win = isWindowsPath(from, to);
  const sep = sepFor(win);
  const a = resolve(from).split(/[\\/]/).filter(Boolean);
  const b = resolve(to).split(/[\\/]/).filter(Boolean);
  let common = 0;
  while (common < a.length && common < b.length && a[common] === b[common]) common += 1;
  const up = a.slice(common).map(() => '..');
  const down = b.slice(common);
  return [...up, ...down].join(sep);
}

const posix = {
  sep: '/',
  delimiter: ':',
  basename: (p, ext) => basename(String(p ?? '').replace(/\\/g, '/'), ext),
  dirname: (p) => dirname(String(p ?? '').replace(/\\/g, '/')),
  extname: (p) => extname(String(p ?? '').replace(/\\/g, '/')),
  join: (...parts) => join(...parts.map((p) => String(p ?? '').replace(/\\/g, '/'))),
  resolve: (...parts) => resolve(...parts.map((p) => String(p ?? '').replace(/\\/g, '/'))),
  normalize: (p) => normalizePosix(String(p ?? '').replace(/\\/g, '/')),
  isAbsolute: (p) => String(p ?? '').startsWith('/'),
  relative: (from, to) =>
    relative(String(from ?? '').replace(/\\/g, '/'), String(to ?? '').replace(/\\/g, '/')),
};

module.exports = {
  sep: '/',
  delimiter: ':',
  basename,
  dirname,
  extname,
  join,
  resolve,
  normalize,
  isAbsolute,
  relative,
  posix,
  win32: {
    sep: '\\',
    delimiter: ';',
    basename: (p, ext) => basename(String(p ?? '').replace(/\//g, '\\'), ext),
    dirname: (p) => dirname(String(p ?? '').replace(/\//g, '\\')),
    extname: (p) => extname(String(p ?? '').replace(/\//g, '\\')),
    join: (...parts) => join(...parts.map((p) => String(p ?? '').replace(/\//g, '\\'))),
    resolve: (...parts) => resolve(...parts.map((p) => String(p ?? '').replace(/\//g, '\\'))),
    normalize: (p) => normalizeWin(String(p ?? '').replace(/\//g, '\\')),
    isAbsolute: (p) => /^[\\/]|^[A-Za-z]:[\\/]/.test(String(p ?? '')),
    relative: (from, to) =>
      relative(String(from ?? '').replace(/\//g, '\\'), String(to ?? '').replace(/\//g, '\\')),
  },
};

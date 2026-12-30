'use strict';

const FRONT_BLOCK_SCAN_LINES = 50;
const EM_DASH = '—';

function toDate(date) {
  if (date === null || date === undefined) return new Date();
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) throw new RangeError('Invalid date');
  return value;
}

function formatIstDate(date = new Date()) {
  const value = toDate(date);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(value);
  const part = (type) => (parts.find((entry) => entry.type === type) || {}).value || '';
  return `${part('day')}/${part('month')}/${part('year')}`;
}

function parseFenceOpening(line) {
  const match = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const indent = match[1];
  const marker = match[2];
  const rest = match[3];
  if (marker[0] === '`' && rest.includes('`')) return null;
  return { indent, marker, rest, char: marker[0], length: marker.length };
}

function isFenceClosing(line, fence) {
  const match = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(match && match[1][0] === fence.char && match[1].length >= fence.length);
}

function hasCiFrontBlock(markdown) {
  if (typeof markdown !== 'string') return false;
  const lines = markdown.split(/\r\n|\n|\r/).slice(0, FRONT_BLOCK_SCAN_LINES);
  let fence = null;
  for (const line of lines) {
    if (fence) {
      if (isFenceClosing(line, fence)) fence = null;
      continue;
    }
    const opening = parseFenceOpening(line);
    if (opening) {
      fence = { char: opening.char, length: opening.length };
      continue;
    }
    if (/^[ \t]*(?:\|[ \t]*)?\*\*[ \t]*Doc[ \t]+type[ \t]*\*\*/i.test(line)) return true;
  }
  return false;
}

function cleanCell(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[\r\n]+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function cleanLine(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

function buildFrontBlock(options = {}) {
  const opts = options || {};
  const {
    docType = 'Converted Document',
    status = 'Draft',
    version = 'v1.0',
    date = new Date(),
    owner = 'ConcreteInfo',
    appliesTo = '',
    purpose = '',
  } = opts;

  const dateText = `${formatIstDate(date)} (IST)`;
  const rows = [
    ['Doc type', cleanCell(docType) || 'Converted Document'],
    ['Status', cleanCell(status) || 'Draft'],
    ['Version', cleanCell(version) || 'v1.0'],
    ['Date', dateText],
    ['Owner', cleanCell(owner) || 'ConcreteInfo'],
    ['Applies to', cleanCell(appliesTo) || EM_DASH],
  ];
  const purposeText = cleanLine(purpose) || `Converted to Markdown on ${dateText}.`;

  const lines = ['| | |', '|---|---|'];
  for (const [label, value] of rows) {
    lines.push(`| **${label}** | ${value} |`);
  }
  lines.push('', `> ${purposeText}`);
  return lines.join('\n');
}

function normalizeCodeFences(markdown) {
  if (typeof markdown !== 'string' || markdown.length === 0) return markdown;
  const parts = markdown.split(/(\r\n|\n|\r)/);
  let fence = null;
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i];
    if (fence) {
      if (isFenceClosing(line, fence)) fence = null;
      continue;
    }
    const opening = parseFenceOpening(line);
    if (!opening) continue;
    if (opening.rest.trim() === '') {
      parts[i] = `${opening.indent}${opening.marker}text`;
    }
    fence = { char: opening.char, length: opening.length };
  }
  return parts.join('');
}

function findFirstH1Index(lines) {
  let fence = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (fence) {
      if (isFenceClosing(line, fence)) fence = null;
      continue;
    }
    const opening = parseFenceOpening(line);
    if (opening) {
      fence = { char: opening.char, length: opening.length };
      continue;
    }
    if (/^#[ \t]+/.test(line)) return i;
  }
  return -1;
}

function sanitizeTitle(title) {
  const cleaned = String(title === null || title === undefined ? '' : title)
    .replace(/[\r\n]+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
  return cleaned || 'Untitled Document';
}

function applyMarkdownBrand(markdown, options = {}) {
  if (typeof markdown !== 'string') return markdown;
  if (hasCiFrontBlock(markdown)) return normalizeCodeFences(markdown);

  const opts = options || {};
  const useCrlf = /\r\n/.test(markdown);
  const normalized = markdown.replace(/\r\n?/g, '\n');
  const date = opts.date === undefined || opts.date === null ? new Date() : opts.date;
  const dateText = `${formatIstDate(date)} (IST)`;
  const frontBlock = buildFrontBlock({
    docType: opts.docType || 'Converted Document',
    status: opts.status || 'Draft',
    version: opts.version || 'v1.0',
    date,
    owner: opts.owner || 'ConcreteInfo',
    appliesTo: opts.appliesTo || opts.sourceName || '',
    purpose: opts.purpose || `Converted to Markdown on ${dateText}.`,
  });
  const frontLines = frontBlock.split('\n');

  const lines = normalized.split('\n');
  const h1Index = findFirstH1Index(lines);
  let result;
  if (h1Index !== -1) {
    const prefix = lines.slice(0, h1Index + 1);
    const restLines = lines.slice(h1Index + 1);
    while (restLines.length > 0 && restLines[0].trim() === '') restLines.shift();
    const output = [...prefix, '', ...frontLines];
    if (restLines.length > 0) output.push('', ...restLines);
    result = output.join('\n');
  } else {
    const body = normalized.replace(/^(?:[ \t]*\n)+/, '');
    const title = sanitizeTitle(opts.title);
    const output = [`# ${title}`, '', ...frontLines];
    if (body !== '') output.push('', body);
    result = output.join('\n');
  }

  result = normalizeCodeFences(result);
  if (useCrlf) result = result.replace(/\n/g, '\r\n');
  return result;
}

module.exports = {
  formatIstDate,
  hasCiFrontBlock,
  buildFrontBlock,
  normalizeCodeFences,
  applyMarkdownBrand,
};

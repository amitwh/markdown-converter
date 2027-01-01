/**
 * Web Capture — turns a live web page (or a browser bookmark export) into
 * clean Markdown.
 *
 * Pure module (no Electron imports). The main process injects `fetch` via
 * `captureUrl(url, { fetchImpl })`, which keeps unit tests offline and lets
 * the production path inherit Node/Electron's fetch with strict size and
 * timeout caps.
 *
 * Pipeline:
 *   fetch HTML → pick the main content root (readability heuristic) → convert
 *   the content DOM to Markdown (headings, paragraphs, lists, links, images,
 *   code, tables, blockquotes) → attach YAML front matter (title, source,
 *   captured timestamp in IST) → return a Markdown document.
 *
 * Also parses Netscape-format browser bookmark exports into grouped Markdown
 * lists. Only http/https links are kept; `javascript:`/`data:`/`place:` URLs
 * are dropped.
 *
 * @module WebCapture
 */

const IST_OFFSET_MINUTES = 330;

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noscript']);

const IMPLICIT_CLOSE_GROUPS = [
  ['p'],
  ['li'],
  ['dt', 'dd'],
  ['tr'],
  ['td', 'th'],
  ['option'],
  ['thead', 'tbody', 'tfoot'],
];

const SKIP_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'xmp',
  'svg',
  'canvas',
  'iframe',
  'object',
  'embed',
  'form',
  'button',
  'input',
  'select',
  'textarea',
  'option',
  'nav',
  'aside',
  'footer',
  'menu',
  'dialog',
  'head',
  'link',
  'meta',
  'title',
]);

const NOISE_CLASS_RE =
  /(^|[\s_-])(sidebar|navbar|navigation|nav-menu|menu-item|breadcrumb|breadcrumbs|cookie|advert|advertisement|social-share|share-buttons|related-posts|comments|comment-list|newsletter|subscribe-box)([\s_-]|$)/i;

const CONTENT_CLASS_RE =
  /(^|[\s_-])(article|post-content|entry-content|article-content|story-content|main-content|markdown-body|prose|content-body|page-content)([\s_-]|$)/i;

const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'center',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'ul',
]);

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  times: '×',
  divide: '÷',
  deg: '°',
  euro: '€',
  pound: '£',
  yen: '¥',
  laquo: '«',
  raquo: '»',
  larr: '←',
  rarr: '→',
  uarr: '↑',
  darr: '↓',
  harr: '↔',
};

/** Decode the common HTML named + numeric entities we encounter in prose. */
function decodeHtmlEntities(text) {
  if (typeof text !== 'string' || text.indexOf('&') === -1)
    return typeof text === 'string' ? text : '';
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const hex = entity[1] === 'x' || entity[1] === 'X';
      const code = parseInt(hex ? entity.slice(2) : entity.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      // Control characters from numeric entities are not useful in Markdown.
      if (code === 0) return '';
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[entity.toLowerCase()] ?? NAMED_ENTITIES[entity];
    return named === undefined ? match : named;
  });
}

function parseAttributes(source) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(source))) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    if (!(name in attrs)) attrs[name] = decodeHtmlEntities(value);
  }
  return attrs;
}

function findTagEnd(html, start) {
  let quote = '';
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function shouldImplicitlyClose(topTag, newTag) {
  for (const group of IMPLICIT_CLOSE_GROUPS) {
    if (group.includes(newTag) && group.includes(topTag)) return true;
  }
  // A block-level start tag closes an open paragraph even without </p>.
  if (topTag === 'p' && BLOCK_TAGS.has(newTag)) return true;
  return false;
}

/**
 * Minimal forgiving HTML parser: builds a tree of `{ tag, attrs, children }`
 * elements and raw text strings. Handles comments/doctype, quoted `>` inside
 * attributes, raw-text elements (script/style/title), void tags, and the
 * common implicit-closing rules (p, li, dt/dd, tr/td/th, option).
 */
function parseHtml(html) {
  const source = typeof html === 'string' ? html : '';
  const root = { type: 'element', tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const current = () => stack[stack.length - 1];
  const appendText = (text) => {
    if (!text) return;
    const decoded = decodeHtmlEntities(text);
    if (decoded) current().children.push(decoded);
  };

  let i = 0;
  while (i < source.length) {
    const lt = source.indexOf('<', i);
    if (lt === -1) {
      appendText(source.slice(i));
      break;
    }
    if (lt > i) appendText(source.slice(i, lt));

    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      i = end === -1 ? source.length : end + 3;
      continue;
    }
    if (source[lt + 1] === '!' || source[lt + 1] === '?') {
      const end = source.indexOf('>', lt + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    if (source[lt + 1] === '/') {
      const end = source.indexOf('>', lt + 2);
      if (end === -1) {
        appendText(source.slice(lt));
        break;
      }
      const name = source
        .slice(lt + 2, end)
        .trim()
        .split(/\s+/)[0]
        .toLowerCase();
      for (let k = stack.length - 1; k >= 1; k--) {
        if (stack[k].tag === name) {
          stack.length = k;
          break;
        }
      }
      i = end + 1;
      continue;
    }

    const gt = findTagEnd(source, lt + 1);
    if (gt === -1) {
      appendText(source.slice(lt));
      break;
    }
    const raw = source.slice(lt + 1, gt);
    const nameMatch = /^([a-zA-Z][\w:-]*)/.exec(raw);
    if (!nameMatch) {
      i = gt + 1;
      continue;
    }
    const name = nameMatch[1].toLowerCase();
    const selfClosing = /\/\s*$/.test(raw);
    const attrs = parseAttributes(raw.slice(nameMatch[0].length).replace(/\/\s*$/, ''));
    i = gt + 1;

    if (RAW_TEXT_TAGS.has(name) && !VOID_TAGS.has(name) && !selfClosing) {
      const closeRe = new RegExp(`</${name}\\s*>`, 'i');
      const rest = source.slice(i);
      const closeMatch = closeRe.exec(rest);
      const content = closeMatch ? rest.slice(0, closeMatch.index) : rest;
      const el = { type: 'element', tag: name, attrs, children: [] };
      const text = name === 'title' || name === 'textarea' ? decodeHtmlEntities(content) : content;
      if (text) el.children.push(text);
      current().children.push(el);
      i = closeMatch ? i + closeMatch.index + closeMatch[0].length : source.length;
      continue;
    }

    while (stack.length > 1 && shouldImplicitlyClose(stack[stack.length - 1].tag, name)) {
      stack.pop();
    }
    const el = { type: 'element', tag: name, attrs, children: [] };
    current().children.push(el);
    if (!selfClosing && !VOID_TAGS.has(name)) stack.push(el);
  }
  return root;
}

function walk(node, visitor) {
  if (!node || typeof node !== 'object') return;
  visitor(node);
  for (const child of node.children || []) {
    if (typeof child === 'object') walk(child, visitor);
  }
}

function findFirst(node, tag) {
  let found = null;
  const visit = (el) => {
    if (found) return;
    if (el.type === 'element' && el.tag === tag) {
      found = el;
      return;
    }
    for (const child of el.children || []) {
      if (typeof child === 'object') visit(child);
    }
  };
  visit(node);
  return found;
}

function findAll(node, tag, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.type === 'element' && node.tag === tag) out.push(node);
  for (const child of node.children || []) {
    if (typeof child === 'object') findAll(child, tag, out);
  }
  return out;
}

function rawTextContent(node) {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'element' && (node.tag === 'script' || node.tag === 'style')) return '';
  let out = '';
  for (const child of node.children || []) out += rawTextContent(child);
  return out;
}

function collapseInline(text) {
  return String(text || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ');
}

function tidyInline(text) {
  return collapseInline(text).trim();
}

function tidyParagraph(text) {
  const lines = String(text || '')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim());
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isNoiseNode(node, ctx) {
  if (!node || node.type !== 'element') return false;
  const tag = node.tag;
  if (SKIP_TAGS.has(tag)) return true;
  if (tag === 'header' && !ctx.inArticle) return true;
  if (node.attrs['aria-hidden'] === 'true') return true;
  if (node.attrs.hidden !== undefined) return true;
  const style = node.attrs.style || '';
  if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return true;
  const cls = `${node.attrs.class || ''} ${node.attrs.id || ''}`;
  return NOISE_CLASS_RE.test(cls);
}

function visibleTextLength(node, inArticle) {
  if (typeof node === 'string') return collapseInline(node).trim().length;
  if (!node || typeof node !== 'object') return 0;
  const tag = node.tag;
  if (tag === 'header' && !inArticle) return 0;
  const nextArticle = inArticle || tag === 'article' || tag === 'main';
  if (isNoiseNode(node, { inArticle })) return 0;
  let total = 0;
  for (const child of node.children || []) total += visibleTextLength(child, nextArticle);
  return total;
}

function findContentRoot(root) {
  const body = findFirst(root, 'body') || root;
  const bodyLength = visibleTextLength(body, false);
  const candidates = [];
  const visit = (node, inArticle) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'element') {
      const tag = node.tag;
      if (isNoiseNode(node, { inArticle })) return;
      const cls = `${node.attrs.class || ''} ${node.attrs.id || ''}`;
      const isCandidate =
        tag === 'article' || tag === 'main' || tag === 'body' || CONTENT_CLASS_RE.test(cls);
      if (isCandidate && tag !== 'body') {
        const length = visibleTextLength(node, inArticle);
        if (length > 0) candidates.push({ node, length });
      }
      const nextArticle = inArticle || tag === 'article' || tag === 'main';
      for (const child of node.children || []) {
        if (typeof child === 'object') visit(child, nextArticle);
      }
    }
  };
  visit(root, false);
  const minLength = Math.max(120, Math.floor(bodyLength * 0.2));
  let best = null;
  for (const candidate of candidates) {
    if (candidate.length < minLength) continue;
    if (!best || candidate.length > best.length) best = candidate;
  }
  return best ? best.node : body;
}

function resolveHref(raw, baseUrl) {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value) return '';
  if (/^javascript:/i.test(value) || /^data:/i.test(value) || /^vbscript:/i.test(value)) return '';
  if (value.startsWith('#')) return value;
  if (/^mailto:/i.test(value)) return value;
  try {
    const resolved = baseUrl ? new URL(value, baseUrl) : new URL(value);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') return resolved.href;
    if (resolved.protocol === 'mailto:') return resolved.href;
    return '';
  } catch {
    return '';
  }
}

function escapeLinkLabel(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function escapeTableCell(text) {
  return String(text || '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function wrapInline(inner, marker) {
  const text = String(inner || '');
  if (!text.trim()) return text;
  const leading = /^\s*/.exec(text)[0];
  const trailing = /\s*$/.exec(text)[0];
  return `${leading}${marker}${text.trim()}${marker}${trailing}`;
}

function inlineCode(text) {
  const content = String(text || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\u00a0/g, ' ');
  if (!content.trim()) return '';
  let maxRun = 0;
  const runs = content.match(/`+/g) || [];
  for (const run of runs) maxRun = Math.max(maxRun, run.length);
  const fence = '`'.repeat(maxRun + 1);
  const needsPad = /^`|`$|^\s|\s$/.test(content);
  return needsPad ? `${fence} ${content} ${fence}` : `${fence}${content}${fence}`;
}

function codeBlockFromPre(node) {
  const codeChild = findFirst(node, 'code');
  const text = rawTextContent(codeChild || node).replace(/\r\n/g, '\n');
  const trimmed = text.replace(/^\n+/, '').replace(/\n+$/, '');
  if (!trimmed) return '';
  const cls = `${(codeChild && codeChild.attrs.class) || ''} ${node.attrs.class || ''}`;
  const langMatch = /(?:language|lang)-([a-zA-Z0-9_+-]+)/.exec(cls);
  const lang = langMatch ? langMatch[1].toLowerCase() : '';
  let maxRun = 0;
  const runs = trimmed.match(/`+/g) || [];
  for (const run of runs) maxRun = Math.max(maxRun, run.length);
  const fence = '`'.repeat(Math.max(3, maxRun + 1));
  return `${fence}${lang}\n${trimmed}\n${fence}`;
}

function listItemText(item, ctx) {
  const parts = [];
  for (const child of item.children || []) {
    if (typeof child === 'string') {
      parts.push(collapseInline(child));
    } else if (child.tag === 'ul' || child.tag === 'ol') {
      // Handled separately as nested lists.
    } else if (BLOCK_TAGS.has(child.tag)) {
      const blocks = renderBlocks(child, ctx);
      if (blocks.length) parts.push(blocks.join(' '));
    } else {
      parts.push(renderInline(child, ctx));
    }
  }
  return tidyInline(parts.join(' '));
}

function renderList(listNode, ctx, depth = 0) {
  const ordered = listNode.tag === 'ol';
  let index = parseInt(listNode.attrs.start || '1', 10);
  if (!Number.isFinite(index) || index < 1) index = 1;
  const lines = [];
  const items = (listNode.children || []).filter(
    (child) => typeof child === 'object' && child.tag === 'li'
  );
  for (const item of items) {
    const marker = ordered ? `${index++}. ` : '- ';
    const text = listItemText(item, ctx);
    const nestedLists = (item.children || []).filter(
      (child) => typeof child === 'object' && (child.tag === 'ul' || child.tag === 'ol')
    );
    if (text) {
      lines.push(`${marker}${text}`);
    } else if (nestedLists.length === 0) {
      continue;
    }
    const indent = ' '.repeat(marker.length);
    for (const nested of nestedLists) {
      const nestedMd = renderList(nested, ctx, depth + 1);
      if (!nestedMd) continue;
      for (const line of nestedMd.split('\n')) lines.push(`${indent}${line}`);
    }
  }
  return lines.join('\n');
}

function tableRows(tableNode, ctx) {
  const rows = [];
  const visit = (node) => {
    for (const child of node.children || []) {
      if (typeof child !== 'object') continue;
      if (child.tag === 'tr') {
        const cells = (child.children || []).filter(
          (cell) =>
            typeof cell === 'object' &&
            (cell.tag === 'td' || cell.tag === 'th') &&
            !isNoiseNode(cell, ctx)
        );
        rows.push(
          cells.map((cell) => escapeTableCell(tidyInline(renderInlineChildren(cell, ctx))))
        );
      } else if (child.tag !== 'table' && child.tag !== 'caption') {
        visit(child);
      }
    }
  };
  visit(tableNode);
  return rows;
}

function renderTable(tableNode, ctx) {
  const rows = tableRows(tableNode, ctx);
  if (!rows.length) return '';
  const columnCount = Math.max(...rows.map((row) => row.length));
  if (columnCount === 0) return '';
  const pad = (row) => {
    const copy = row.slice();
    while (copy.length < columnCount) copy.push('');
    return copy;
  };
  const header = pad(rows[0]);
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.slice(1).map((row) => `| ${pad(row).join(' | ')} |`),
  ];
  return lines.join('\n');
}

function renderInlineChildren(node, ctx) {
  let out = '';
  for (const child of node.children || []) {
    out += typeof child === 'string' ? collapseInline(child) : renderInline(child, ctx);
  }
  return out;
}

function renderInline(node, ctx) {
  if (typeof node === 'string') return collapseInline(node);
  if (!node || node.type !== 'element') return '';
  if (isNoiseNode(node, ctx)) return '';
  const tag = node.tag;
  switch (tag) {
    case 'br':
      return '\n';
    case 'strong':
    case 'b':
      return wrapInline(renderInlineChildren(node, ctx), '**');
    case 'em':
    case 'i':
      return wrapInline(renderInlineChildren(node, ctx), '*');
    case 'del':
    case 's':
    case 'strike':
      return wrapInline(renderInlineChildren(node, ctx), '~~');
    case 'code':
      return inlineCode(rawTextContent(node));
    case 'img': {
      const alt = tidyInline(node.attrs.alt || '');
      const src = resolveHref(node.attrs.src || node.attrs['data-src'] || '', ctx.baseUrl);
      if (!src) return alt;
      return `![${escapeLinkLabel(alt)}](${src})`;
    }
    case 'a': {
      const inner = tidyInline(renderInlineChildren(node, ctx));
      const href = resolveHref(node.attrs.href || '', ctx.baseUrl);
      if (!href) return inner;
      const label = inner || href;
      return `[${escapeLinkLabel(label)}](${href})`;
    }
    case 'sup':
    case 'sub':
    case 'span':
    case 'small':
    case 'mark':
    case 'abbr':
    case 'cite':
    case 'q':
    case 'time':
    case 'u':
    case 'font':
    case 'label':
      return renderInlineChildren(node, ctx);
    default:
      return renderInlineChildren(node, ctx);
  }
}

function renderBlocks(node, ctx) {
  const blocks = [];
  let inlineBuffer = '';
  const flush = () => {
    const text = tidyParagraph(inlineBuffer);
    inlineBuffer = '';
    if (text) blocks.push(text);
  };

  for (const child of node.children || []) {
    if (typeof child === 'string') {
      inlineBuffer += collapseInline(child);
      continue;
    }
    if (isNoiseNode(child, ctx)) continue;
    if (child.tag === 'br') {
      inlineBuffer += '\n';
      continue;
    }
    if (BLOCK_TAGS.has(child.tag)) {
      flush();
      blocks.push(...renderBlockElement(child, ctx));
    } else {
      inlineBuffer += renderInline(child, ctx);
    }
  }
  flush();
  return blocks.filter((block) => block && block.trim());
}

function renderBlockElement(node, ctx) {
  const tag = node.tag;
  const childCtx = { ...ctx, inArticle: ctx.inArticle || tag === 'article' || tag === 'main' };
  if (
    tag === 'h1' ||
    tag === 'h2' ||
    tag === 'h3' ||
    tag === 'h4' ||
    tag === 'h5' ||
    tag === 'h6'
  ) {
    const level = Number(tag[1]);
    const text = tidyInline(renderInlineChildren(node, childCtx));
    return text ? [`${'#'.repeat(level)} ${text}`] : [];
  }
  if (tag === 'p') {
    const text = tidyParagraph(renderInlineChildren(node, childCtx));
    return text ? [text] : [];
  }
  if (tag === 'hr') return ['---'];
  if (tag === 'pre') {
    const code = codeBlockFromPre(node);
    return code ? [code] : [];
  }
  if (tag === 'blockquote') {
    const inner = renderBlocks(node, childCtx).join('\n\n');
    if (!inner.trim()) return [];
    return [
      inner
        .split('\n')
        .map((line) => (line.trim() ? `> ${line}` : '>'))
        .join('\n'),
    ];
  }
  if (tag === 'ul' || tag === 'ol') {
    const list = renderList(node, childCtx);
    return list ? [list] : [];
  }
  if (tag === 'table') {
    const table = renderTable(node, childCtx);
    return table ? [table] : [];
  }
  if (tag === 'figure') {
    return renderBlocks(node, childCtx);
  }
  if (tag === 'figcaption') {
    const text = tidyParagraph(renderInlineChildren(node, childCtx));
    return text ? [`*${text}*`] : [];
  }
  if (tag === 'dl') {
    const out = [];
    for (const child of node.children || []) {
      if (typeof child !== 'object') continue;
      if (child.tag === 'dt') {
        const term = tidyInline(renderInlineChildren(child, childCtx));
        if (term) out.push(`**${term}**`);
      } else if (child.tag === 'dd') {
        const desc = renderBlocks(child, childCtx).join('\n\n');
        if (desc) out.push(desc);
      }
    }
    return out;
  }
  if (tag === 'summary') {
    const text = tidyInline(renderInlineChildren(node, childCtx));
    return text ? [`**${text}**`] : [];
  }
  if (tag === 'header' && !ctx.inArticle) return [];
  return renderBlocks(node, childCtx);
}

function findMetaContent(root, keys) {
  const wanted = new Set(keys.map((key) => key.toLowerCase()));
  let value = '';
  walk(root, (node) => {
    if (value || node.type !== 'element' || node.tag !== 'meta') return;
    const key = String(node.attrs.property || node.attrs.name || '').toLowerCase();
    if (wanted.has(key) && node.attrs.content) value = tidyInline(node.attrs.content);
  });
  return value;
}

function markdownExcerpt(markdown, limit = 240) {
  const plain = String(markdown || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= limit) return plain;
  const cut = plain.slice(0, limit);
  const lastSpace = cut.lastIndexOf(' ');
  return `${cut.slice(0, lastSpace > limit * 0.6 ? lastSpace : limit).trim()}…`;
}

/**
 * Extract the readable article from an HTML string.
 *
 * @param {string} html
 * @param {{ baseUrl?: string }} [options]
 * @returns {{ title: string, siteName: string, excerpt: string, markdown: string }}
 */
function extractPage(html, options = {}) {
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl : '';
  const root = parseHtml(html);
  const titleNode = findFirst(root, 'title');
  const contentRoot = findContentRoot(root);
  const ctx = {
    baseUrl,
    inArticle: contentRoot.tag === 'article' || contentRoot.tag === 'main',
  };
  const firstHeading = findFirst(contentRoot, 'h1');
  const title =
    tidyInline(titleNode ? rawTextContent(titleNode) : '') ||
    tidyInline(firstHeading ? renderInlineChildren(firstHeading, ctx) : '');
  const siteName =
    findMetaContent(root, ['og:site_name', 'application-name']) ||
    (() => {
      try {
        return baseUrl ? new URL(baseUrl).hostname.replace(/^www\./i, '') : '';
      } catch {
        return '';
      }
    })();
  const description = findMetaContent(root, ['description', 'og:description']);
  const markdown = renderBlocks(contentRoot, ctx)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return {
    title,
    siteName,
    excerpt: description || markdownExcerpt(markdown),
    markdown,
  };
}

/** Convert HTML to clean Markdown (convenience wrapper around extractPage). */
function htmlToMarkdown(html, options = {}) {
  const page = extractPage(html, options);
  const heading = page.title ? `# ${tidyInline(page.title).replace(/^#+\s*/, '')}\n\n` : '';
  const body = page.markdown;
  if (!heading) return body;
  const firstLine = body.split('\n')[0] || '';
  if (
    /^#\s+/.test(firstLine) &&
    firstLine.replace(/^#\s+/, '').trim().toLowerCase() === page.title.toLowerCase()
  ) {
    return body;
  }
  return `${heading}${body}`.trim();
}

function yamlQuoted(value) {
  return JSON.stringify(String(value ?? ''));
}

function istIso(date = new Date()) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MINUTES * 60 * 1000);
  return shifted.toISOString().replace(/\.\d{3}Z$/, '+05:30');
}

/**
 * Build the full capture document: YAML front matter + optional H1 + body.
 *
 * @param {{ title?: string, url?: string, source?: string, siteName?: string,
 *           excerpt?: string, capturedAt?: string }} meta
 * @param {string} bodyMarkdown
 */
function buildCaptureMarkdown(meta, bodyMarkdown) {
  const data = meta && typeof meta === 'object' ? meta : {};
  const lines = ['---'];
  if (data.title) lines.push(`title: ${yamlQuoted(data.title)}`);
  const source = data.source || data.url || '';
  if (source) lines.push(`source: ${yamlQuoted(source)}`);
  if (data.siteName) lines.push(`site: ${yamlQuoted(data.siteName)}`);
  if (data.capturedAt) lines.push(`captured: ${yamlQuoted(data.capturedAt)}`);
  if (data.excerpt) lines.push(`excerpt: ${yamlQuoted(data.excerpt)}`);
  lines.push('---');
  const body = String(bodyMarkdown || '').trim();
  const title = tidyInline(data.title || '');
  let heading = '';
  if (title) {
    const firstLine = body.split('\n')[0] || '';
    const bodyHasTitle =
      /^#\s+/.test(firstLine) &&
      firstLine.replace(/^#\s+/, '').trim().toLowerCase() === title.toLowerCase();
    if (!bodyHasTitle) heading = `# ${title.replace(/^#+\s*/, '')}\n\n`;
  }
  return `${lines.join('\n')}\n\n${heading}${body}\n`.replace(/\n{3,}/g, '\n\n');
}

function getHeader(res, name) {
  const headers = res && res.headers;
  if (!headers) return '';
  if (typeof headers.get === 'function')
    return headers.get(name) || headers.get(name.toLowerCase()) || '';
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return String(headers[key] ?? '');
  }
  return '';
}

function decodeHtmlBytes(bytes, contentType) {
  const buffer = Buffer.from(bytes);
  let charset = '';
  const fromHeader = /charset\s*=\s*["']?\s*([\w-]+)/i.exec(contentType || '');
  if (fromHeader) charset = fromHeader[1].toLowerCase();
  if (!charset) {
    const head = buffer.slice(0, 4096).toString('latin1');
    const meta = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head);
    if (meta) charset = meta[1].toLowerCase();
  }
  if (charset === 'iso-8859-1' || charset === 'latin1') charset = 'windows-1252';
  try {
    return new TextDecoder(charset || 'utf-8').decode(buffer);
  } catch {
    return buffer.toString('utf8');
  }
}

async function readResponseBytes(res, maxBytes) {
  const body = res && res.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors
        }
        throw new Error(
          `Page is larger than the ${Math.round(maxBytes / 1024 / 1024)} MB capture limit`
        );
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  if (res && typeof res.arrayBuffer === 'function') {
    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.length > maxBytes) {
      throw new Error(
        `Page is larger than the ${Math.round(maxBytes / 1024 / 1024)} MB capture limit`
      );
    }
    return buffer;
  }
  if (res && typeof res.text === 'function') {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(
        `Page is larger than the ${Math.round(maxBytes / 1024 / 1024)} MB capture limit`
      );
    }
    return Buffer.from(text, 'utf8');
  }
  throw new Error('The server returned no readable body');
}

function isHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Fetch a web page and convert it to clean Markdown.
 *
 * @param {string} url
 * @param {{ fetchImpl?: Function, timeoutMs?: number, maxBytes?: number,
 *           now?: Date, userAgent?: string }} [options]
 * @returns {Promise<{ success: true, url: string, title: string, siteName: string,
 *   excerpt: string, capturedAt: string, markdown: string, document: string }
 *   | { success: false, error: string }>}
 */
async function captureUrl(url, options = {}) {
  const rawUrl = typeof url === 'string' ? url.trim() : '';
  if (!isHttpUrl(rawUrl)) {
    return { success: false, error: 'Enter a valid http:// or https:// URL.' };
  }
  if (rawUrl.length > 4096) return { success: false, error: 'URL is too long to capture.' };
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { success: false, error: 'Network access is unavailable in this environment.' };
  }
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15000;
  const maxBytes =
    Number.isFinite(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : 5 * 1024 * 1024;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  let timedOut = false;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      if (controller) controller.abort();
      reject(new Error('timeout'));
    }, timeoutMs);
  });

  try {
    const request = Promise.resolve().then(() =>
      fetchImpl(rawUrl, {
        redirect: 'follow',
        signal: controller ? controller.signal : undefined,
        headers: {
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
          'User-Agent':
            options.userAgent ||
            'Mozilla/5.0 (compatible; PageWeaver WebCapture/5.0; +https://pageweaver.local)',
        },
      })
    );
    const res = await Promise.race([request, timeoutPromise]);
    clearTimeout(timer);
    timer = null;
    if (!res) return { success: false, error: 'No response from the server.' };
    if (res.ok === false) {
      const status = res.status ? `HTTP ${res.status}` : 'request failed';
      return { success: false, error: `Could not fetch the page (${status}).` };
    }
    const contentType = getHeader(res, 'content-type');
    if (contentType && !/text\/html|application\/xhtml\+xml/i.test(contentType)) {
      const short = contentType.split(';')[0].trim() || 'unknown';
      return { success: false, error: `Not an HTML page (content type: ${short}).` };
    }
    const bytes = await readResponseBytes(res, maxBytes);
    const html = decodeHtmlBytes(bytes, contentType);
    const finalUrl = typeof res.url === 'string' && res.url ? res.url : rawUrl;
    const page = extractPage(html, { baseUrl: finalUrl });
    const capturedAt = istIso(options.now instanceof Date ? options.now : new Date());
    const meta = {
      title: page.title || finalUrl,
      source: finalUrl,
      siteName: page.siteName,
      capturedAt,
      excerpt: page.excerpt,
    };
    const document = buildCaptureMarkdown(meta, page.markdown);
    if (!page.markdown.trim()) {
      return {
        success: false,
        error:
          'No readable article content was found on this page (it may require JavaScript to render).',
      };
    }
    return {
      success: true,
      url: finalUrl,
      title: meta.title,
      siteName: meta.siteName,
      excerpt: meta.excerpt,
      capturedAt,
      markdown: page.markdown,
      document,
    };
  } catch (error) {
    if (timedOut)
      return { success: false, error: `Request timed out after ${Math.round(timeoutMs / 1000)}s.` };
    const message = error && error.message ? error.message : 'Capture failed';
    return { success: false, error: message };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function collectLinks(node, stopAtDl, out) {
  for (const child of node.children || []) {
    if (typeof child !== 'object') continue;
    if (stopAtDl && child.tag === 'dl') continue;
    if (child.tag === 'a') {
      out.push(child);
    } else {
      collectLinks(child, stopAtDl, out);
    }
  }
  return out;
}

function collectDescendantDls(node, out) {
  for (const child of node.children || []) {
    if (typeof child !== 'object') continue;
    if (child.tag === 'dl') out.push(child);
    else collectDescendantDls(child, out);
  }
  return out;
}

/**
 * Parse a Netscape-format bookmark export (`<DT><A HREF="…">Title</A>` plus
 * `<H3>Folder</H3><DL>…</DL>` nesting) into a flat list with folder paths.
 * Only http/https links are kept and duplicate URLs are dropped.
 *
 * @returns {Array<{ title: string, url: string, folder: string, folderPath: string[] }>}
 */
function parseBookmarksHtml(html) {
  const root = parseHtml(html);
  const links = [];
  const seen = new Set();
  const MAX_LINKS = 5000;

  const addLink = (anchor, folderPath) => {
    if (links.length >= MAX_LINKS) return;
    const href = String(anchor.attrs.href || '').trim();
    if (!isHttpUrl(href)) return;
    let normalizedUrl = href;
    try {
      normalizedUrl = new URL(href).href;
    } catch {
      return;
    }
    if (seen.has(normalizedUrl)) return;
    seen.add(normalizedUrl);
    const title =
      tidyInline(rawTextContent(anchor)) || tidyInline(anchor.attrs.href || '') || normalizedUrl;
    links.push({
      title,
      url: normalizedUrl,
      folder: folderPath.join(' / '),
      folderPath: folderPath.slice(),
    });
  };

  const findOwnHeading = (node) => {
    for (const child of node.children || []) {
      if (typeof child !== 'object') continue;
      if (child.tag === 'h3') return child;
      if (child.tag === 'dl') continue;
      const nested = findOwnHeading(child);
      if (nested) return nested;
    }
    return null;
  };

  const visitDl = (dlNode, folderPath) => {
    let pendingFolder = '';
    for (const child of dlNode.children || []) {
      if (typeof child !== 'object') continue;
      if (child.tag === 'dl') {
        visitDl(child, pendingFolder ? [...folderPath, pendingFolder] : folderPath);
        pendingFolder = '';
        continue;
      }
      if (child.tag === 'h3') {
        pendingFolder = tidyInline(rawTextContent(child)).slice(0, 300);
        continue;
      }
      if (child.tag === 'a') {
        addLink(child, pendingFolder ? [...folderPath, pendingFolder] : folderPath);
        continue;
      }
      const heading = findOwnHeading(child);
      const folderName = heading ? tidyInline(rawTextContent(heading)).slice(0, 300) : '';
      const folderWithCurrent = folderName ? [...folderPath, folderName] : folderPath;
      const anchors = collectLinks(child, true, []);
      for (const anchor of anchors) addLink(anchor, folderWithCurrent);
      const nested = collectDescendantDls(child, []);
      for (const nestedDl of nested) visitDl(nestedDl, folderWithCurrent);
    }
  };

  const topDls = findAll(root, 'dl');
  if (topDls.length === 0) {
    const anchors = findAll(root, 'a');
    for (const anchor of anchors) addLink(anchor, []);
  } else {
    // Only start from outermost DL containers (nested ones are visited by recursion).
    const nestedSet = new Set();
    for (const dl of topDls) {
      for (const nested of collectDescendantDls(dl, [])) nestedSet.add(nested);
    }
    const roots = topDls.filter((dl) => !nestedSet.has(dl));
    for (const dl of roots) visitDl(dl, []);
  }
  return links;
}

function escapeMarkdownLinkTitle(title) {
  return String(title || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

/** Group parsed bookmarks by folder into a Markdown document. */
function bookmarksToMarkdown(html) {
  const links = Array.isArray(html) ? html : parseBookmarksHtml(html);
  if (!links.length) return '';
  const groups = new Map();
  for (const link of links) {
    const key = link.folder || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(link);
  }
  const sections = [
    '---',
    'source: "browser-bookmarks"',
    `bookmarks: ${links.length}`,
    '---',
    '',
    '# Imported bookmarks',
    '',
  ];
  for (const [folder, items] of groups) {
    sections.push(folder ? `## ${folder}` : '## Bookmarks', '');
    for (const item of items) {
      sections.push(`- [${escapeMarkdownLinkTitle(item.title)}](${item.url})`);
    }
    sections.push('');
  }
  return `${sections.join('\n').trim()}\n`;
}

module.exports = {
  captureUrl,
  extractPage,
  htmlToMarkdown,
  buildCaptureMarkdown,
  parseBookmarksHtml,
  bookmarksToMarkdown,
  parseHtml,
  decodeHtmlEntities,
  isHttpUrl,
  istIso,
};

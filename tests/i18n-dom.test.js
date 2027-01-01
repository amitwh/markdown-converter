/**
 * @jest-environment jsdom
 *
 * Renderer DOM translator: exact-match Hindi UI localisation, protected user
 * content, locale switching and dynamic DOM/attribute observation.
 */

const fs = require('fs');
const path = require('path');

const { installDomTranslator, SKIP_SELECTOR, ATTRIBUTES } = require('../src/renderer/i18n-dom');

const PHRASES_PATH = path.join(__dirname, '..', 'src', 'i18n', 'phrases-hi.json');
const INDEX_PATH = path.join(__dirname, '..', 'src', 'index.html');
const phrasesRaw = fs.readFileSync(PHRASES_PATH, 'utf8');
const phrases = JSON.parse(phrasesRaw);
const indexHtml = fs.readFileSync(INDEX_PATH, 'utf8');

const USER_CONTENT_SELECTORS = [
  'pre',
  'code',
  'kbd',
  'samp',
  'textarea',
  'script',
  'style',
  '.cm-editor',
  '.preview-content',
  '.mermaid',
  '.katex',
  '.pdf-canvas-container',
  '.repl-output',
  '.git-diff-view',
  '.git-log-graph',
  '.search-results',
  '.snippet-preview',
  '.template-manager-card',
  '[data-no-i18n]',
  'svg',
];

let activeApi = null;

function loadIndexBody() {
  const match = indexHtml.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  document.body.innerHTML = match ? match[1] : '';
}

function install(options) {
  if (activeApi) activeApi.disconnect();
  activeApi = installDomTranslator(options);
  return activeApi;
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  if (activeApi) {
    activeApi.disconnect();
    activeApi = null;
  }
  document.body.innerHTML = '';
});

describe('phrases-hi.json', () => {
  test('is a valid, flat JSON object with non-empty trimmed entries', () => {
    expect(phrases && typeof phrases === 'object' && !Array.isArray(phrases)).toBe(true);
    const keys = Object.keys(phrases);
    expect(keys.length).toBeGreaterThanOrEqual(150);
    for (const key of keys) {
      const value = phrases[key];
      expect(typeof value).toBe('string');
      expect(key.trim()).toBe(key);
      expect(key.length).toBeGreaterThan(0);
      expect(value.trim()).toBe(value);
      expect(value.length).toBeGreaterThan(0);
      expect(value).not.toBe(key);
      expect(/[\u0900-\u097F]/.test(value)).toBe(true);
    }
  });

  test('has no duplicate keys in the raw JSON', () => {
    const rawKeys = [...phrasesRaw.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)].map((match) =>
      JSON.parse(`"${match[1]}"`)
    );
    expect(rawKeys.length).toBe(Object.keys(phrases).length);
    expect(new Set(rawKeys).size).toBe(rawKeys.length);
  });

  test('contains no forbidden placeholder markers', () => {
    const marker =
      /\b(TODO|FIXME|XXX|HACK|not implemented|placeholder|stub|for now|in a real app|mock data|hardcoded for demo|coming soon)\b/i;
    for (const [key, value] of Object.entries(phrases)) {
      expect(key).not.toMatch(marker);
      expect(value).not.toMatch(marker);
    }
  });

  test('covers high-value static and dialog UI phrases', () => {
    const required = [
      'Skip to editor',
      'Untitled',
      'Close tab',
      'Document tabs',
      'Bold (Ctrl+B)',
      'Find & Replace',
      'Find & Replace (Ctrl+F)',
      'Export Options',
      'Print Preview',
      'Insert Image',
      'Table Editor',
      'Universal File Converter',
      'Batch File Conversion',
      'PDF Editor',
      'Header & Footer Settings',
      'Word Template Settings',
      'Allow Printing',
      'Batch Jobs',
      'Templates & Snippets',
      'Preferences',
      'Keyboard Shortcuts',
      'Publish',
      'Diagnostics & Error Reports',
      'Local Models (GGUF)',
      'Office Preview',
      'PDF Annotations, Signature & Redaction',
      'Plugin Manager',
      'Prompt Library',
      'Markdown Lint',
      'AI Slop Checker',
      'Front Matter',
      'AI Assistant Settings',
      'Save',
      'Cancel',
      'Close',
    ];
    for (const key of required) {
      expect(phrases).toHaveProperty(key);
      expect(phrases[key]).not.toBe(key);
    }
  });

  test('keeps pure technical tokens and brand names untranslated', () => {
    for (const token of [
      'PDF',
      'DOCX',
      'XLSX',
      'PPTX',
      'HTML',
      'JSON',
      'CSV',
      'YAML',
      'XML',
      'TOML',
      'EPUB',
      'PNG',
      'JPEG',
      'WebP',
      'Markdown',
      'MarkdownConverter',
    ]) {
      expect(Object.prototype.hasOwnProperty.call(phrases, token)).toBe(false);
    }
  });
});

describe('static index.html translation', () => {
  test('translates visible labels, headings and accessible attributes', () => {
    loadIndexBody();
    install({ locale: 'hi' });

    expect(document.querySelector('.skip-link').textContent).toBe(phrases['Skip to editor']);
    expect(document.querySelector('.tab-title').textContent).toBe(phrases.Untitled);
    expect(document.querySelector('#find-dialog-title').textContent).toBe(
      phrases['Find & Replace']
    );
    expect(document.querySelector('#export-dialog-title').textContent).toBe(
      phrases['Export Options']
    );
    expect(document.querySelector('#print-preview-title').textContent).toBe(
      phrases['Print Preview']
    );
    expect(document.querySelector('#universal-converter-title').textContent).toBe(
      phrases['Universal File Converter']
    );
    expect(document.querySelector('#batch-dialog-title').textContent).toBe(
      phrases['Batch File Conversion']
    );
    expect(document.querySelector('#pdf-editor-title').textContent).toBe(phrases['PDF Editor']);
    expect(document.querySelector('#header-footer-title').textContent).toBe(
      phrases['Header & Footer Settings']
    );
    expect(document.querySelector('#word-template-title').textContent).toBe(
      phrases['Word Template Settings']
    );
    expect(document.querySelector('#table-editor-resize').textContent.trim()).toBe(
      phrases['Update grid']
    );

    const bold = document.querySelector('#btn-bold');
    expect(bold.getAttribute('title')).toBe(phrases['Bold (Ctrl+B)']);
    expect(bold.getAttribute('aria-label')).toBe(phrases['Bold']);

    const findInput = document.querySelector('#find-input');
    expect(findInput.getAttribute('placeholder')).toBe(phrases['Find…']);
    expect(findInput.getAttribute('aria-label')).toBe(phrases['Find']);

    expect(document.querySelector('#tab-bar').getAttribute('aria-label')).toBe(
      phrases['Document tabs']
    );
    expect(document.querySelector('#new-tab-btn').getAttribute('aria-label')).toBe(
      phrases['Create new tab']
    );

    // Multi-line source text matches after whitespace normalisation.
    const allowPrinting = document.querySelector('#encrypt-allow-printing').closest('label');
    expect(allowPrinting.textContent.trim()).toBe(phrases['Allow Printing']);
  });

  test('preserves exact originals across repeated locale switches', () => {
    loadIndexBody();

    const nodes = [
      document.querySelector('.skip-link'),
      document.querySelector('.tab-title'),
      document.querySelector('#find-dialog-title'),
      document.querySelector('#export-dialog-title'),
      document.querySelector('#universal-converter-title'),
      document.querySelector('#table-editor-resize'),
      document.querySelector('#encrypt-allow-printing').closest('label'),
    ];
    const originals = nodes.map((node) => node.textContent);
    const bold = document.querySelector('#btn-bold');
    const findInput = document.querySelector('#find-input');
    const originalBoldTitle = bold.getAttribute('title');
    const originalBoldAria = bold.getAttribute('aria-label');
    const originalPlaceholder = findInput.getAttribute('placeholder');
    const originalAria = findInput.getAttribute('aria-label');

    const api = install({ locale: 'hi' });
    expect(nodes[2].textContent).toBe(phrases['Find & Replace']);

    // Repeated hi calls stay stable.
    api.setLocale('hi');
    expect(nodes[2].textContent).toBe(phrases['Find & Replace']);

    api.setLocale('en');
    nodes.forEach((node, index) => expect(node.textContent).toBe(originals[index]));
    expect(bold.getAttribute('title')).toBe(originalBoldTitle);
    expect(bold.getAttribute('aria-label')).toBe(originalBoldAria);
    expect(findInput.getAttribute('placeholder')).toBe(originalPlaceholder);
    expect(findInput.getAttribute('aria-label')).toBe(originalAria);

    api.setLocale('hi');
    expect(nodes[2].textContent).toBe(phrases['Find & Replace']);
    expect(bold.getAttribute('title')).toBe(phrases['Bold (Ctrl+B)']);
    expect(findInput.getAttribute('placeholder')).toBe(phrases['Find…']);

    api.setLocale('en');
    nodes.forEach((node, index) => expect(node.textContent).toBe(originals[index]));
    expect(bold.getAttribute('title')).toBe(originalBoldTitle);
  });

  test('leaves preview, editor, code and textarea user content untouched', () => {
    document.body.innerHTML = `
      <button id="ui" title="Close">Close</button>
      <div class="preview-content">
        <h1>Find &amp; Replace</h1>
        <p title="Close">Export Options</p>
        <code>Untitled</code>
      </div>
      <pre><code>Find &amp; Replace</code></pre>
      <div class="cm-editor"><div class="cm-content">Close</div></div>
      <textarea>Export Options</textarea>
      <div class="snippet-preview">Close</div>
      <div class="template-manager-card"><span>Close</span></div>
      <div class="search-results">Close</div>
      <div class="git-diff-view">Close</div>
      <div class="git-log-graph">Close</div>
      <div class="repl-output">Close</div>
      <div class="pdf-canvas-container">Close</div>
      <div class="mermaid">Close</div>
      <div class="katex">Close</div>
      <span data-no-i18n>Close</span>
      <kbd>Close</kbd>
      <samp>Close</samp>
      <svg><text>Close</text></svg>
    `;

    install({ locale: 'hi' });

    expect(document.querySelector('#ui').textContent).toBe(phrases.Close);
    expect(document.querySelector('#ui').getAttribute('title')).toBe(phrases.Close);
    expect(document.querySelector('.preview-content h1').textContent).toBe('Find & Replace');
    expect(document.querySelector('.preview-content p').textContent).toBe('Export Options');
    expect(document.querySelector('.preview-content p').getAttribute('title')).toBe('Close');
    expect(document.querySelector('.preview-content code').textContent).toBe('Untitled');
    expect(document.querySelector('pre code').textContent).toBe('Find & Replace');
    expect(document.querySelector('.cm-content').textContent).toBe('Close');
    expect(document.querySelector('textarea').value).toBe('Export Options');
    expect(document.querySelector('.cm-editor').getAttribute('title')).toBe(null);
    for (const selector of [
      '.snippet-preview',
      '.template-manager-card span',
      '.search-results',
      '.git-diff-view',
      '.git-log-graph',
      '.repl-output',
      '.pdf-canvas-container',
      '.mermaid',
      '.katex',
      '[data-no-i18n]',
      'kbd',
      'samp',
      'svg',
    ]) {
      expect(document.querySelector(selector).textContent).toBe('Close');
    }
  });

  test('exposes and honours every protected skip selector', () => {
    expect(SKIP_SELECTOR).toContain('[data-no-i18n]');
    expect(ATTRIBUTES).toEqual(['title', 'placeholder', 'aria-label', 'alt']);

    for (const selector of USER_CONTENT_SELECTORS) {
      const host = document.createElement('div');
      if (selector === 'svg') {
        host.innerHTML = '<svg title="Close"><text>Close</text></svg>';
      } else if (selector.startsWith('.')) {
        host.innerHTML = `<div class="${selector.slice(1)}" title="Close">Close</div>`;
      } else if (selector.startsWith('[')) {
        host.innerHTML = '<span data-no-i18n title="Close">Close</span>';
      } else {
        host.innerHTML = `<${selector} title="Close">Close</${selector}>`;
      }
      document.body.appendChild(host);
    }
    const control = document.createElement('button');
    control.id = 'control';
    control.textContent = 'Close';
    control.setAttribute('title', 'Close');
    document.body.appendChild(control);

    install({ locale: 'hi' });

    expect(control.textContent).toBe(phrases.Close);
    expect(control.getAttribute('title')).toBe(phrases.Close);
    for (const selector of USER_CONTENT_SELECTORS) {
      const target = document.querySelector(selector);
      expect(target.textContent).toBe('Close');
      if (selector !== 'svg' && selector !== 'textarea' && selector !== 'script') {
        expect(target.getAttribute('title')).toBe('Close');
      }
    }
  });
});

describe('whitespace, unknown content and custom phrase maps', () => {
  test('preserves surrounding whitespace and ignores unknown strings', () => {
    document.body.innerHTML = `
      <span id="padded">  Find &amp; Replace  </span>
      <span id="multiline">Allow
        Printing</span>
      <span id="unknown">Some wholly unknown UI text</span>
      <span id="empty">   </span>
    `;
    const padded = document.querySelector('#padded');
    const multiline = document.querySelector('#multiline');
    const paddedOriginal = padded.textContent;
    const multilineOriginal = multiline.textContent;

    const api = install({ locale: 'hi' });

    expect(padded.textContent).toBe(`  ${phrases['Find & Replace']}  `);
    expect(multiline.textContent).toBe(phrases['Allow Printing']);
    expect(document.querySelector('#unknown').textContent).toBe('Some wholly unknown UI text');
    expect(document.querySelector('#empty').textContent).toBe('   ');

    api.setLocale('en');
    expect(padded.textContent).toBe(paddedOriginal);
    expect(multiline.textContent).toBe(multilineOriginal);
  });

  test('supports a provided phrase map, including an empty one', () => {
    document.body.innerHTML =
      '<button id="b" title="Close">Close</button><span id="x">Find &amp; Replace</span>';

    install({ locale: 'hi', phrases: { Close: 'बंद करें' } });
    expect(document.querySelector('#b').textContent).toBe('बंद करें');
    expect(document.querySelector('#b').getAttribute('title')).toBe('बंद करें');
    expect(document.querySelector('#x').textContent).toBe('Find & Replace');

    install({ locale: 'hi', phrases: {} });
    expect(document.querySelector('#b').textContent).toBe('Close');
  });
});

describe('dynamic DOM observation', () => {
  test('translates inserted nodes and attribute changes, then restores latest originals', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const api = install({ locale: 'hi' });

    const host = document.createElement('div');
    host.innerHTML =
      '<button id="dyn" title="Close" aria-label="Save" placeholder="Find…">Export Options</button>';
    document.body.appendChild(host);
    await flush();

    const dyn = document.querySelector('#dyn');
    expect(dyn.textContent).toBe(phrases['Export Options']);
    expect(dyn.getAttribute('title')).toBe(phrases.Close);
    expect(dyn.getAttribute('aria-label')).toBe(phrases.Save);
    expect(dyn.getAttribute('placeholder')).toBe(phrases['Find…']);

    // Attribute updated externally while Hindi is active.
    dyn.setAttribute('title', 'Print Preview');
    await flush();
    expect(dyn.getAttribute('title')).toBe(phrases['Print Preview']);

    // Unknown replacement attribute stays as written.
    dyn.setAttribute('title', 'Custom unknown label');
    await flush();
    expect(dyn.getAttribute('title')).toBe('Custom unknown label');

    // Text content replaced externally while Hindi is active.
    dyn.textContent = 'Insert Image';
    await flush();
    expect(dyn.textContent).toBe(phrases['Insert Image']);

    api.setLocale('en');
    expect(dyn.textContent).toBe('Insert Image');
    expect(dyn.getAttribute('title')).toBe('Custom unknown label');
    expect(dyn.getAttribute('aria-label')).toBe('Save');
    expect(dyn.getAttribute('placeholder')).toBe('Find…');

    api.setLocale('hi');
    expect(dyn.textContent).toBe(phrases['Insert Image']);
    expect(dyn.getAttribute('aria-label')).toBe(phrases.Save);
  });

  test('does not translate dynamic nodes inside protected containers', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    install({ locale: 'hi' });

    const preview = document.createElement('div');
    preview.className = 'preview-content';
    preview.innerHTML = '<p title="Close">Find &amp; Replace</p>';
    document.body.appendChild(preview);
    await flush();

    expect(preview.querySelector('p').textContent).toBe('Find & Replace');
    expect(preview.querySelector('p').getAttribute('title')).toBe('Close');
  });

  test('disconnect stops observer translations', async () => {
    document.body.innerHTML = '<span id="existing">Close</span>';
    const api = install({ locale: 'hi' });
    expect(document.querySelector('#existing').textContent).toBe(phrases.Close);

    api.disconnect();
    const late = document.createElement('button');
    late.id = 'late';
    late.setAttribute('title', 'Close');
    late.textContent = 'Export Options';
    document.body.appendChild(late);
    await flush();

    expect(late.textContent).toBe('Export Options');
    expect(late.getAttribute('title')).toBe('Close');
    // Existing translated content is left in place.
    expect(document.querySelector('#existing').textContent).toBe(phrases.Close);
  });
});

describe('install lifecycle', () => {
  test('starts translating when the document body appears after install', () => {
    const body = document.body;
    body.remove();
    const api = install({ locale: 'hi' });

    const freshBody = document.createElement('body');
    freshBody.innerHTML = '<span id="later">Close</span>';
    document.documentElement.appendChild(freshBody);
    document.dispatchEvent(new Event('DOMContentLoaded'));

    expect(document.querySelector('#later').textContent).toBe(phrases.Close);
    api.disconnect();
    freshBody.remove();
    document.documentElement.appendChild(body);
  });
});

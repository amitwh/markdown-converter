/**
 * @jest-environment jsdom
 *
 * Dynamic Hindi coverage: parameterised phrase patterns, toast/status updates,
 * protected user content, attribute patterns and catalogue schema checks.
 */

const fs = require('fs');
const path = require('path');

const { installDomTranslator } = require('../src/renderer/i18n-dom');

const PHRASES_PATH = path.join(__dirname, '..', 'src', 'i18n', 'phrases-hi.json');
const PATTERNS_PATH = path.join(__dirname, '..', 'src', 'i18n', 'phrases-hi-patterns.json');
const phrasesRaw = fs.readFileSync(PHRASES_PATH, 'utf8');
const patternsRaw = fs.readFileSync(PATTERNS_PATH, 'utf8');
const phrases = JSON.parse(phrasesRaw);
const patterns = JSON.parse(patternsRaw);

const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

function placeholdersOf(template) {
  return [...template.matchAll(PLACEHOLDER)].map((match) => match[1]);
}

let activeApi = null;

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

describe('phrases-hi-patterns.json schema', () => {
  test('is a flat English→Hindi map with non-empty Devanagari translations', () => {
    expect(patterns && typeof patterns === 'object' && !Array.isArray(patterns)).toBe(true);
    const keys = Object.keys(patterns);
    expect(keys.length).toBeGreaterThanOrEqual(100);
    expect(keys.length).toBeLessThanOrEqual(1000);
    for (const key of keys) {
      const value = patterns[key];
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
    const rawKeys = [...patternsRaw.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)].map((match) =>
      JSON.parse(`"${match[1]}"`)
    );
    expect(rawKeys.length).toBe(Object.keys(patterns).length);
    expect(new Set(rawKeys).size).toBe(rawKeys.length);
  });

  test('every pattern is a bounded template with matching placeholders', () => {
    for (const [pattern, translation] of Object.entries(patterns)) {
      expect(pattern.length).toBeLessThanOrEqual(500);
      expect(pattern.replace(/\s+/g, ' ')).toBe(pattern);
      const keys = placeholdersOf(pattern);
      const values = placeholdersOf(translation);
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.length).toBeLessThanOrEqual(10);
      expect(new Set(keys).size).toBe(keys.length);
      expect(new Set(values).size).toBe(values.length);
      expect(new Set(values)).toEqual(new Set(keys));
      expect(keys.every((name) => values.includes(name))).toBe(true);
      const literal = pattern.replace(PLACEHOLDER, '');
      expect(literal.trim().length).toBeGreaterThan(0);
    }
  });

  test('contains no forbidden placeholder markers', () => {
    const marker =
      /\b(TODO|FIXME|XXX|HACK|not implemented|placeholder|stub|for now|in a real app|mock data|hardcoded for demo|coming soon)\b/i;
    for (const [key, value] of Object.entries(patterns)) {
      expect(key).not.toMatch(marker);
      expect(value).not.toMatch(marker);
    }
  });

  test('covers high-value dynamic notifications, statuses and errors', () => {
    const requiredPatterns = [
      'Restored {count} tab(s)',
      'Error loading PDF: {message}',
      'Could not save settings: {message}',
      'Could not save settings: {message} ({code})',
      'Model load failed: {message} ({code})',
      'Writing goal set to {count} words.',
      'Used {blocks} context block(s) from {documents} document(s)',
      'Recipe "{name}" saved.',
      'Imported {imported} preset(s) ({failed} failed).',
    ];
    for (const key of requiredPatterns) {
      expect(Object.prototype.hasOwnProperty.call(patterns, key)).toBe(true);
    }
    const requiredPhrases = [
      'No comments yet.',
      'Inline Comments',
      'Search chats…',
      'Batch job actions are not available in this environment.',
      'Diagnostics enabled.',
      'No batch jobs yet.',
      'Template deleted.',
      'Open a saved Markdown document first.',
      'Could not load templates.',
      'Queued',
      'Link Graph',
    ];
    for (const key of requiredPhrases) {
      expect(Object.prototype.hasOwnProperty.call(phrases, key)).toBe(true);
      expect(phrases[key]).not.toBe(key);
    }
  });
});

describe('dynamic text mutations and toasts', () => {
  test('translates dynamic status updates and restores the latest English value', async () => {
    document.body.innerHTML = '<span id="status"></span>';
    const status = document.querySelector('#status');
    const api = install({ locale: 'hi' });

    status.textContent = phrases['Template deleted.'];
    await flush();
    expect(status.textContent).toBe(phrases['Template deleted.']);

    status.textContent = 'Restored 3 tab(s)';
    await flush();
    expect(status.textContent).toBe(patterns['Restored {count} tab(s)'].replace('{count}', '3'));

    status.textContent = 'Restored 12 tab(s)';
    await flush();
    expect(status.textContent).toBe(patterns['Restored {count} tab(s)'].replace('{count}', '12'));

    // Further observer ticks must not re-translate or oscillate.
    await flush();
    await flush();
    expect(status.textContent).toBe(patterns['Restored {count} tab(s)'].replace('{count}', '12'));

    api.setLocale('en');
    expect(status.textContent).toBe('Restored 12 tab(s)');

    api.setLocale('hi');
    expect(status.textContent).toBe(patterns['Restored {count} tab(s)'].replace('{count}', '12'));
  });

  test('translates newly inserted notifyUser-style toasts whose text is set before append', async () => {
    document.body.innerHTML = '<div id="app-toast-container"></div>';
    const container = document.querySelector('#app-toast-container');
    install({ locale: 'hi' });

    const exact = document.createElement('div');
    exact.textContent = 'Template deleted.';
    container.appendChild(exact);

    const templated = document.createElement('div');
    templated.setAttribute('role', 'status');
    templated.textContent = 'Restored 4 tab(s)';
    container.appendChild(templated);

    await flush();
    expect(exact.textContent).toBe(phrases['Template deleted.']);
    expect(templated.textContent).toBe(patterns['Restored {count} tab(s)'].replace('{count}', '4'));
    expect(templated.getAttribute('role')).toBe('status');
  });

  test('handles exact-match precedence over patterns and specificity ordering', async () => {
    document.body.innerHTML = '<span id="a"></span><span id="b"></span><span id="c"></span>';
    install({
      locale: 'hi',
      phrases: { 'Saved 3 to disk': 'सटीक अनुवाद' },
      patterns: [
        { pattern: 'Saved {what}', translation: 'सहेजा {what}' },
        { pattern: 'Saved {what} to {where}', translation: '{what} को {where} में सहेजा' },
      ],
    });

    document.querySelector('#a').textContent = 'Saved 3 to disk';
    document.querySelector('#b').textContent = 'Saved 5 to disk';
    document.querySelector('#c').textContent = 'Saved 7';
    await flush();

    expect(document.querySelector('#a').textContent).toBe('सटीक अनुवाद');
    expect(document.querySelector('#b').textContent).toBe('5 को disk में सहेजा');
    expect(document.querySelector('#c').textContent).toBe('सहेजा 7');
  });
});

describe('pattern placeholder handling', () => {
  test('preserves numbers, paths, spaces and replacement metacharacters verbatim', async () => {
    document.body.innerHTML =
      '<span id="pdf"></span><span id="retry"></span><span id="padded"></span>';
    install({
      locale: 'hi',
      phrases: {},
      patterns: {
        'Error loading PDF: {message}': 'PDF लोड करने में त्रुटि: {message}',
        'Error: {detail} (retry)': 'त्रुटि: {detail} (पुनः प्रयास)',
      },
    });

    const value = '/tmp/$HOME/my file [draft].pdf';
    document.querySelector('#pdf').textContent = `Error loading PDF: ${value}`;
    document.querySelector('#retry').textContent = 'Error: a.b [x] (retry)';
    document.querySelector('#padded').textContent = '  Error loading PDF: C:\\Docs\\a.pdf  ';
    await flush();

    expect(document.querySelector('#pdf').textContent).toBe(`PDF लोड करने में त्रुटि: ${value}`);
    expect(document.querySelector('#retry').textContent).toBe('त्रुटि: a.b [x] (पुनः प्रयास)');
    expect(document.querySelector('#padded').textContent).toBe(
      '  PDF लोड करने में त्रुटि: C:\\Docs\\a.pdf  '
    );
  });

  test('selects the longest literal pattern for concatenated error suffixes', async () => {
    document.body.innerHTML = '<span id="code"></span><span id="plain"></span>';
    install({ locale: 'hi' });

    document.querySelector('#code').textContent = 'Model load failed: bad weights (ENOENT)';
    document.querySelector('#plain').textContent = 'Model load failed: bad weights';
    await flush();

    expect(document.querySelector('#code').textContent).toBe(
      patterns['Model load failed: {message} ({code})']
        .replace('{message}', 'bad weights')
        .replace('{code}', 'ENOENT')
    );
    expect(document.querySelector('#plain').textContent).toBe(
      patterns['Model load failed: {message}'].replace('{message}', 'bad weights')
    );
  });

  test('ignores malformed patterns and bounds catalogue processing', async () => {
    document.body.innerHTML =
      '<span id="ok"></span><span id="noph"></span><span id="mismatch"></span>' +
      '<span id="adjacent"></span><span id="long"></span><span id="overflow"></span>';

    const many = [];
    for (let i = 0; i < 1005; i++) {
      many.push({ pattern: `Bulk ${i}: {value}`, translation: `बल्क ${i}: {value}` });
    }
    many.push({ pattern: 'Overflow: {value}', translation: 'ओवरफ़्लो: {value}' });

    install({
      locale: 'hi',
      phrases: {},
      patterns: [
        { pattern: 'Valid {value}', translation: 'वैध {value}' },
        { pattern: 'No placeholder phrase', translation: 'बिना प्लेसहोल्डर' },
        { pattern: 'Mismatch {value}', translation: 'असंगत' },
        { pattern: 'Adjacent {a}{b}', translation: 'सटा {a} {b}' },
        { pattern: `${'x'.repeat(501)}: {value}`, translation: 'लंबा {value}' },
        ...many,
        { pattern: 'Overflow boundary: {value}', translation: 'सीमा: {value}' },
      ],
    });

    for (const [index, selector] of [
      [0, '#ok'],
      [1, '#noph'],
      [2, '#mismatch'],
      [3, '#adjacent'],
      [4, '#long'],
      [5, '#overflow'],
    ]) {
      const values = [
        'Valid 1',
        'No placeholder phrase',
        'Mismatch 2',
        'Adjacent a b',
        `${'x'.repeat(501)}: 3`,
        'Overflow boundary: 4',
      ];
      document.querySelector(selector).textContent = values[index];
    }
    await flush();

    expect(document.querySelector('#ok').textContent).toBe('वैध 1');
    expect(document.querySelector('#noph').textContent).toBe('No placeholder phrase');
    expect(document.querySelector('#mismatch').textContent).toBe('Mismatch 2');
    expect(document.querySelector('#adjacent').textContent).toBe('Adjacent a b');
    expect(document.querySelector('#long').textContent).toBe(`${'x'.repeat(501)}: 3`);
    // Entry beyond the 1,000-pattern cap is ignored.
    expect(document.querySelector('#overflow').textContent).toBe('Overflow boundary: 4');
  });

  test('attribute values support patterns and restore latest originals', async () => {
    document.body.innerHTML = '<button id="btn"></button>';
    const btn = document.querySelector('#btn');
    const api = install({
      locale: 'hi',
      phrases: {},
      patterns: {
        'Delete preset {name}': 'प्रीसेट {name} हटाएँ',
        'Default: {value}': 'डिफ़ॉल्ट: {value}',
      },
    });

    btn.setAttribute('title', 'Delete preset Daily');
    btn.setAttribute('placeholder', 'Default: llama3.1');
    await flush();
    expect(btn.getAttribute('title')).toBe('प्रीसेट Daily हटाएँ');
    expect(btn.getAttribute('placeholder')).toBe('डिफ़ॉल्ट: llama3.1');

    btn.setAttribute('title', 'Delete preset Weekly');
    await flush();
    expect(btn.getAttribute('title')).toBe('प्रीसेट Weekly हटाएँ');

    api.setLocale('en');
    expect(btn.getAttribute('title')).toBe('Delete preset Weekly');
    expect(btn.getAttribute('placeholder')).toBe('Default: llama3.1');

    api.setLocale('hi');
    expect(btn.getAttribute('title')).toBe('प्रीसेट Weekly हटाएँ');
  });

  test('does not translate unknown strings or values beyond the input cap', async () => {
    document.body.innerHTML = '<span id="unknown"></span><span id="huge"></span>';
    install({ locale: 'hi' });
    document.querySelector('#unknown').textContent = 'Some wholly unknown UI text: 42';
    const huge = `Error loading PDF: ${'a'.repeat(2100)}`;
    document.querySelector('#huge').textContent = huge;
    await flush();
    expect(document.querySelector('#unknown').textContent).toBe('Some wholly unknown UI text: 42');
    expect(document.querySelector('#huge').textContent).toBe(huge);
  });
});

describe('protected user content with patterns', () => {
  test('leaves dynamically inserted exact and pattern text in protected containers untouched', async () => {
    document.body.innerHTML = '<div id="host"></div>';
    install({ locale: 'hi' });

    const host = document.querySelector('#host');
    const markup = `
      <div class="preview-content"><p>Restored 2 tab(s)</p><p title="Delete preset Daily">Close</p></div>
      <div class="cm-editor"><span>Error loading PDF: /tmp/x.pdf</span></div>
      <div data-no-i18n><span>Template deleted.</span></div>
      <pre>Restored 2 tab(s)</pre>
      <code>Error loading PDF: /tmp/x.pdf</code>
    `;
    host.innerHTML = markup;
    await flush();

    expect(host.querySelector('.preview-content p').textContent).toBe('Restored 2 tab(s)');
    expect(host.querySelector('.preview-content p:last-child').getAttribute('title')).toBe(
      'Delete preset Daily'
    );
    expect(host.querySelector('.cm-editor span').textContent).toBe('Error loading PDF: /tmp/x.pdf');
    expect(host.querySelector('[data-no-i18n] span').textContent).toBe('Template deleted.');
    expect(host.querySelector('pre').textContent).toBe('Restored 2 tab(s)');
    expect(host.querySelector('code').textContent).toBe('Error loading PDF: /tmp/x.pdf');
  });

  test('ignores dynamic updates inside protected containers', async () => {
    document.body.innerHTML = '<div class="preview-content"><p id="inside"></p></div>';
    install({ locale: 'hi' });

    const inside = document.querySelector('#inside');
    inside.textContent = 'Restored 5 tab(s)';
    await flush();
    expect(inside.textContent).toBe('Restored 5 tab(s)');
  });

  test('a synchronous translateTree call leaves protected content intact', () => {
    document.body.innerHTML = `
      <button id="outside">Template deleted.</button>
      <div class="preview-content"><p>Restored 7 tab(s)</p></div>
    `;
    const api = install({ locale: 'hi' });
    api.translateTree(document.body);
    expect(document.querySelector('#outside').textContent).toBe(phrases['Template deleted.']);
    expect(document.querySelector('.preview-content p').textContent).toBe('Restored 7 tab(s)');
  });
});

describe('real catalogue dynamic message coverage', () => {
  const cases = [
    {
      text: 'Renamed to "notes.md" — updated 2 link(s).',
      key: 'Renamed to "{name}" — updated {links} link(s).',
      values: { name: 'notes.md', links: '2' },
    },
    {
      text: 'The app closed with 3 tabs, 1 with unsaved changes. Restore them now?',
      key: 'The app closed with {count} tabs, {unsaved} with unsaved changes. Restore them now?',
      values: { count: '3', unsaved: '1' },
    },
    {
      text: 'Rename to "notes.md" and update 2 wiki-link(s) in 3 file(s)?',
      key: 'Rename to "{name}" and update {links} wiki-link(s) in {files} file(s)?',
      values: { name: 'notes.md', links: '2', files: '3' },
    },
    {
      text: 'Move "notes.md" to Trash? You can restore it later from the Trash panel.',
      key: 'Move "{name}" to Trash? You can restore it later from the Trash panel.',
      values: { name: 'notes.md' },
    },
    {
      text: 'Batch complete: 4/5 file(s) processed (1 failed).',
      key: 'Batch complete: {done}/{total} file(s) processed ({failed} failed).',
      values: { done: '4', total: '5', failed: '1' },
    },
    {
      text: 'Used 2 context block(s) from 3 document(s) (truncated)',
      key: 'Used {blocks} context block(s) from {documents} document(s) (truncated)',
      values: { blocks: '2', documents: '3' },
    },
    {
      text: '3 jobs · 1 running · 1 failed',
      key: '{jobs} jobs · {running} running · {failed} failed',
      values: { jobs: '3', running: '1', failed: '1' },
    },
    {
      text: 'manual · 5m ago',
      key: 'manual · {count}m ago',
      values: { count: '5' },
    },
    {
      text: 'note.md : line 5',
      key: '{file} : line {line}',
      values: { file: 'note.md', line: '5' },
    },
    {
      text: 'L5 · me · 1/1/2027, 10:00:00 am · text changed',
      key: 'L{line} · {author} · {date} · text changed',
      values: { line: '5', author: 'me', date: '1/1/2027, 10:00:00 am' },
    },
    {
      text: 'Searched — 2 matches',
      key: 'Searched — {count} matches',
      values: { count: '2' },
    },
    {
      text: '3 / 10 events stored · Oldest: 1 Jan · Newest: 2 Jan',
      key: '{stored} / {limit} events stored · Oldest: {oldest} · Newest: {newest}',
      values: { stored: '3', limit: '10', oldest: '1 Jan', newest: '2 Jan' },
    },
  ];

  test('translates concatenated runtime messages and restores exact English', async () => {
    document.body.innerHTML = cases.map((_, i) => `<span id="case-${i}"></span>`).join('');
    const api = install({ locale: 'hi' });

    cases.forEach((entry, i) => {
      document.querySelector(`#case-${i}`).textContent = entry.text;
    });
    await flush();

    cases.forEach((entry, i) => {
      let expected = patterns[entry.key];
      for (const [name, value] of Object.entries(entry.values)) {
        expected = expected.replace(`{${name}}`, value);
      }
      expect(document.querySelector(`#case-${i}`).textContent).toBe(expected);
      expect(/[\u0900-\u097F]/.test(document.querySelector(`#case-${i}`).textContent)).toBe(true);
    });

    api.setLocale('en');
    cases.forEach((entry, i) => {
      expect(document.querySelector(`#case-${i}`).textContent).toBe(entry.text);
    });
  });

  test('translates long inline-AI confirmation messages with provider details preserved', async () => {
    document.body.innerHTML = '<p id="confirm"></p>';
    const api = install({ locale: 'hi' });
    const text =
      'Rewrite 120 characters using OpenAI (gpt-4o)? This sends your selected text to the AI provider. ' +
      'API charges may apply according to your provider plan. You will not be prompted again this session.';
    const p = document.querySelector('#confirm');
    p.textContent = text;
    await flush();
    expect(p.textContent).toBe(
      patterns[
        'Rewrite {count} characters using {provider}? This sends your selected text to the AI provider. API charges may apply according to your provider plan. You will not be prompted again this session.'
      ]
        .replace('{count}', '120')
        .replace('{provider}', 'OpenAI (gpt-4o)')
    );
    api.setLocale('en');
    expect(p.textContent).toBe(text);
  });
});

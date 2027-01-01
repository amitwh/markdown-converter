const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const pkg = require('../packages/core/package.json');
const core = require('../packages/core');

const NAMESPACE_FUNCTIONS = {
  aiSlop: [
    'analyzeText',
    'offlineRewrite',
    'formatReport',
    'getSlopRegex',
    'stripWrappingCodeFence',
  ],
  lint: ['lintMarkdown', 'applyLintFix', 'lintSummary'],
  frontmatter: [
    'parseFrontmatter',
    'serializeFrontmatter',
    'updateFrontmatter',
    'validateFrontmatter',
    'hasFrontmatter',
  ],
  shortcutMap: [
    'parseShortcut',
    'formatShortcut',
    'normalizeShortcut',
    'shortcutsEqual',
    'resolveShortcuts',
    'findConflicts',
    'setShortcut',
    'resetShortcut',
    'matchesShortcut',
  ],
  linkGraph: ['buildLinkGraph', 'resolveWikiTarget', 'extractWikiLinks'],
  tags: [
    'normalizeTag',
    'isValidTag',
    'extractInlineTags',
    'extractFrontmatterTags',
    'extractTags',
    'buildTagIndex',
  ],
  writingStats: [
    'stripMarkdown',
    'splitSentences',
    'countSyllablesInWord',
    'countSyllables',
    'countWords',
    'computeStats',
  ],
  gitConflict: [
    'hasConflictMarkers',
    'parseConflictMarkers',
    'resolveConflictMarkers',
    'summarizeConflicts',
  ],
  gitGraph: [
    'parseGitGraphLog',
    'parseDecorations',
    'branchNameFromDecoration',
    'buildGraphSummary',
  ],
  linkChecker: [
    'checkLinks',
    'checkWorkspaceLinks',
    'summarizeDocument',
    'extractLinks',
    'classifyLink',
  ],
  csv: [
    'csvToMarkdownTable',
    'parseCsvLine',
    'detectDelimiter',
    'parseRows',
    'escapeCell',
    'csvToTable',
    'looksLikeCsv',
  ],
  backlinks: ['collectMarkdownFiles', 'extractOutgoingLinks', 'findBacklinks'],
  gitDiffParser: ['parseUnifiedDiff', 'parseHunkHeader', 'buildHunkPatch', 'hunkStats'],
  lineDiff: ['computeLineDiff'],
  wikiLinks: ['renderWikiLinksInHtml', 'resolveTargetPath', 'docNameFor'],
  richBlocks: [
    'findTaskListLines',
    'getTaskToggleEdit',
    'toggleTaskListItem',
    'buildMarkdownTable',
    'buildCallout',
  ],
  richExtensions: [
    'isValidColorName',
    'isValidHexColor',
    'normalizeColorSpec',
    'isValidImageWidth',
    'normalizeSafeImageSrc',
    'renderImageToken',
  ],
  pandocArgs: [
    'appendCommonOptions',
    'appendPdfEngineOptions',
    'appendFooterVariable',
    'buildPandocArgs',
    'buildSimpleTargetArgs',
  ],
  dataExport: ['toYamlDocument', 'toTomlDocument', 'yamlString', 'tomlString'],
  markdownBrand: [
    'formatIstDate',
    'hasCiFrontBlock',
    'buildFrontBlock',
    'normalizeCodeFences',
    'applyMarkdownBrand',
  ],
  exportPresets: ['loadPresets', 'savePreset', 'deletePreset'],
  batchRecipes: ['loadRecipes', 'saveRecipe', 'deleteRecipe'],
  themeRegistry: [
    'register',
    'unregister',
    'list',
    'get',
    'categories',
    'lightThemes',
    'darkThemes',
    'clear',
  ],
  workspaceSearch: [
    'parseQuery',
    'snippetAround',
    'countOccurrences',
    'hasTag',
    'hasWikilink',
    'scoreDocument',
    'search',
  ],
};

const PRIMARY_FLAT_EXPORTS = {
  analyzeText: ['aiSlop', 'analyzeText'],
  analyzeAiSlop: ['aiSlop', 'analyzeText'],
  offlineRewrite: ['aiSlop', 'offlineRewrite'],
  lintMarkdown: ['lint', 'lintMarkdown'],
  applyLintFix: ['lint', 'applyLintFix'],
  parseFrontmatter: ['frontmatter', 'parseFrontmatter'],
  serializeFrontmatter: ['frontmatter', 'serializeFrontmatter'],
  updateFrontmatter: ['frontmatter', 'updateFrontmatter'],
  normalizeShortcut: ['shortcutMap', 'normalizeShortcut'],
  parseShortcut: ['shortcutMap', 'parseShortcut'],
  shortcutsEqual: ['shortcutMap', 'shortcutsEqual'],
  buildLinkGraph: ['linkGraph', 'buildLinkGraph'],
  extractWikiLinks: ['linkGraph', 'extractWikiLinks'],
  extractTags: ['tags', 'extractTags'],
  normalizeTag: ['tags', 'normalizeTag'],
  computeStats: ['writingStats', 'computeStats'],
  parseConflictMarkers: ['gitConflict', 'parseConflictMarkers'],
  resolveConflictMarkers: ['gitConflict', 'resolveConflictMarkers'],
  parseGitGraphLog: ['gitGraph', 'parseGitGraphLog'],
  branchNameFromDecoration: ['gitGraph', 'branchNameFromDecoration'],
  checkLinks: ['linkChecker', 'checkLinks'],
  checkWorkspaceLinks: ['linkChecker', 'checkWorkspaceLinks'],
  summarizeDocument: ['linkChecker', 'summarizeDocument'],
  csvToMarkdownTable: ['csv', 'csvToMarkdownTable'],
  csvToTable: ['csv', 'csvToTable'],
  looksLikeCsv: ['csv', 'looksLikeCsv'],
  computeLineDiff: ['lineDiff', 'computeLineDiff'],
  parseUnifiedDiff: ['gitDiffParser', 'parseUnifiedDiff'],
  buildPandocArgs: ['pandocArgs', 'buildPandocArgs'],
  toYamlDocument: ['dataExport', 'toYamlDocument'],
  formatIstDate: ['markdownBrand', 'formatIstDate'],
  searchWorkspace: ['workspaceSearch', 'search'],
};

function makeStore() {
  const data = {};
  return {
    data,
    get(key, fallback) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : fallback;
    },
    set(key, value) {
      data[key] = value;
    },
  };
}

describe('@markdown-converter/core package', () => {
  test('package.json metadata is complete', () => {
    expect(pkg.name).toBe('@markdown-converter/core');
    expect(pkg.version).toBe('1.0.0');
    expect(pkg.private).toBe(true);
    expect(pkg.main).toBe('index.js');
    expect(pkg.types).toBe('index.d.ts');
    expect(pkg.license).toBe('MIT');
    expect(pkg.files).toEqual(expect.arrayContaining(['index.js', 'index.d.ts']));
    expect(fs.existsSync(path.join(__dirname, '..', 'packages', 'core', pkg.main))).toBe(true);
    expect(fs.existsSync(path.join(__dirname, '..', 'packages', 'core', pkg.types))).toBe(true);
  });

  test('exposes every namespace with its functions', () => {
    for (const [namespace, functions] of Object.entries(NAMESPACE_FUNCTIONS)) {
      expect(core[namespace]).toBeDefined();
      expect(typeof core[namespace]).toBe('object');
      for (const fn of functions) {
        expect(typeof core[namespace][fn]).toBe('function');
      }
    }
  });

  test('flat exports point at the same functions as their namespaces', () => {
    for (const [flatName, [namespace, member]] of Object.entries(PRIMARY_FLAT_EXPORTS)) {
      expect(core[flatName]).toBe(core[namespace][member]);
    }
  });

  test('loads in a clean Node process without fs or Electron', () => {
    const script = `
      const Module = require('module');
      const blocked = new Set([
        'fs', 'electron', 'electron-updater', 'child_process', 'os', 'crypto', 'http', 'https', 'net',
      ]);
      const originalLoad = Module._load;
      Module._load = function (request) {
        const bare = request.replace(/^node:/, '');
        if (blocked.has(bare)) throw new Error('Blocked module loaded: ' + request);
        return originalLoad.apply(this, arguments);
      };
      const loaded = require('./packages/core');
      if (typeof loaded.lintMarkdown !== 'function') throw new Error('core exports missing');
      console.log('LOADED');
    `;
    const output = execFileSync(process.execPath, ['-e', script], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
    });
    expect(output.trim()).toBe('LOADED');
  });

  describe('smoke tests', () => {
    test('aiSlop analyzes text, rewrites offline and formats a report', () => {
      const analysis = core.aiSlop.analyzeText('This seamless solution will unlock value.');
      expect(analysis.summary.total).toBeGreaterThan(0);
      expect(analysis.findings.some((finding) => finding.rule === 'vocabulary-seamless')).toBe(
        true
      );
      expect(analysis.score).toBeLessThan(100);

      const rewrite = core.aiSlop.offlineRewrite('We utilize a robust platform.');
      expect(rewrite.changed).toBe(true);
      expect(rewrite.text).toContain('use');
      expect(rewrite.text).toContain('strong');

      expect(core.aiSlop.formatReport(analysis)).toContain('AI Slop Report');
      expect(core.aiSlop.getSlopRegex().test('let us delve into this')).toBe(true);
      expect(core.aiSlop.stripWrappingCodeFence('```md\n# Hi\n```')).toBe('# Hi');
    });

    test('lint finds issues and applies fixes', () => {
      const clean = core.lintMarkdown('# Title\n\nHello world\n');
      expect(clean.issues).toEqual([]);
      expect(clean.summary.total).toBe(0);

      const dirty = core.lintMarkdown('#Title\n\ntext  \n');
      expect(dirty.issues.length).toBeGreaterThan(0);
      const trailing = dirty.issues.find((issue) => issue.rule === 'MD004-trailing-whitespace');
      expect(trailing).toBeDefined();
      expect(trailing.fix).toBeDefined();
      expect(
        core.lintMarkdown(core.applyLintFix('#Title\n\ntext  \n', trailing)).issues
      ).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ rule: 'MD004-trailing-whitespace' })])
      );
      expect(core.lintSummary(dirty.issues).total).toBe(dirty.issues.length);
    });

    test('frontmatter parses, serializes, updates and validates', () => {
      const parsed = core.parseFrontmatter('---\ntitle: Hello\ntags: [a, b]\n---\nBody\n');
      expect(parsed.hasFrontmatter).toBe(true);
      expect(parsed.frontmatter).toEqual({ title: 'Hello', tags: ['a', 'b'] });
      expect(parsed.body).toBe('Body\n');
      expect(core.hasFrontmatter('---\ntitle: x\n---\n')).toBe(true);
      expect(core.hasFrontmatter('# Heading\n')).toBe(false);

      const block = core.serializeFrontmatter({ title: 'Hi', published: true });
      expect(block).toBe('---\ntitle: Hi\npublished: true\n---\n');
      expect(core.updateFrontmatter('---\ntitle: Hi\n---\n\nBody\n', { title: 'Bye' })).toContain(
        'title: Bye'
      );
      expect(core.validateFrontmatter({ title: 'Hi', tags: ['a'], count: 2 }).valid).toBe(true);
      expect(core.validateFrontmatter({ bad: { nested: true } }).valid).toBe(false);
    });

    test('shortcutMap normalizes, parses, resolves, updates and matches shortcuts', () => {
      expect(core.normalizeShortcut('ctrl+shift+p')).toBe('Ctrl+Shift+P');
      expect(core.normalizeShortcut('not-a-real-shortcut++')).toBeNull();
      const parsed = core.parseShortcut('Ctrl+Shift+P');
      expect(parsed).toEqual({ ctrl: true, alt: false, shift: true, meta: false, key: 'P' });
      expect(core.shortcutsEqual('ctrl+shift+p', 'Ctrl+Shift+P')).toBe(true);

      const resolved = core.resolveShortcuts({ save: 'Ctrl+Alt+S' });
      expect(resolved.save.shortcut).toBe('Ctrl+Alt+S');
      expect(resolved.save.customised).toBe(true);

      const set = core.setShortcut({}, 'save', 'Ctrl+Alt+S');
      expect(set.error).toBeNull();
      expect(set.overrides.save).toBe('Ctrl+Alt+S');
      expect(core.resetShortcut(set.overrides, 'save')).toEqual({});
      expect(
        core.matchesShortcut(
          { key: 'p', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false },
          'Ctrl+Shift+P'
        )
      ).toBe(true);
      expect(core.findConflicts(resolved).length).toBe(0);
    });

    test('linkGraph builds nodes, edges, backlinks and unresolved links', () => {
      const graph = core.buildLinkGraph([
        { path: 'a.md', text: 'See [[b]] and [[missing]]' },
        { path: 'b.md', text: 'Back to [[a]]' },
      ]);
      expect(graph.nodes.map((node) => node.id)).toEqual(['a.md', 'b.md']);
      expect(graph.edges).toEqual([
        { source: 'a.md', target: 'b.md', count: 1 },
        { source: 'b.md', target: 'a.md', count: 1 },
      ]);
      expect(graph.unresolved).toEqual([{ source: 'a.md', target: 'missing' }]);
      expect(graph.backlinks['b.md']).toEqual(['a.md']);
      expect(core.resolveWikiTarget('b', ['a.md', 'b.md'], 'a.md')).toBe('b.md');
      expect(core.extractWikiLinks('See [[Note#Part|Alias]]')).toEqual([
        { target: 'Note', alias: 'Alias', heading: 'Part' },
      ]);
    });

    test('tags extracts, normalizes and indexes inline and frontmatter tags', () => {
      expect(core.normalizeTag('#Foo')).toBe('foo');
      expect(core.isValidTag('project/alpha')).toBe(true);
      expect(core.isValidTag('123')).toBe(false);
      expect(core.extractInlineTags('Text #baz and #qux')).toEqual(['baz', 'qux']);
      expect(core.extractFrontmatterTags('---\ntags: [foo, bar]\n---\nBody\n')).toEqual([
        'bar',
        'foo',
      ]);
      expect(core.extractTags('---\ntags: [foo]\n---\n#bar')).toEqual(['bar', 'foo']);
      const index = core.buildTagIndex([
        { path: 'a.md', text: '#foo' },
        { path: 'b.md', text: '---\ntags: [foo, bar]\n---\n' },
      ]);
      expect(index.counts.foo).toBe(2);
      expect(index.files['b.md']).toEqual(['bar', 'foo']);
    });

    test('writingStats computes words, sentences, syllables and reading time', () => {
      const stats = core.computeStats('# Hello world\n\nThis is a sample sentence.');
      expect(stats.wordCount).toBe(7);
      expect(stats.sentenceCount).toBe(1);
      expect(stats.syllableCount).toBeGreaterThan(0);
      expect(stats.readingTimeMinutes).toBeGreaterThan(0);
      expect(typeof stats.fleschKincaidGrade).toBe('number');
      expect(core.stripMarkdown('**Bold** and `code`')).not.toContain('**');
      expect(core.splitSentences('One. Two! Three?')).toHaveLength(3);
      expect(core.countWords('one two three')).toBe(3);
      expect(core.countSyllablesInWord('banana')).toBe(3);
    });

    test('gitConflict parses, resolves and summarizes conflict markers', () => {
      const content = '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n';
      expect(core.hasConflictMarkers(content)).toBe(true);
      const parsed = core.parseConflictMarkers(content);
      expect(parsed.eol).toBe('\n');
      expect(parsed.conflicts).toHaveLength(1);
      expect(parsed.conflicts[0].ours).toBe('ours');
      expect(parsed.conflicts[0].theirs).toBe('theirs');
      expect(parsed.malformed).toEqual([]);
      expect(core.resolveConflictMarkers(content, 'ours')).toBe('ours\n');
      expect(core.resolveConflictMarkers(content, 'both')).toBe('ours\ntheirs\n');
      expect(core.summarizeConflicts(content)).toEqual({
        count: 1,
        oursLines: 1,
        theirsLines: 1,
        baseLines: 0,
        malformedCount: 0,
      });
    });

    test('gitGraph parses graph log entries and decorations', () => {
      const sep = '\x1f';
      const log = `* abc1234${sep}2026-01-01${sep}Alice${sep}(HEAD -> main, tag: v1, origin/main)${sep}Initial commit\n`;
      const entries = core.parseGitGraphLog(log);
      expect(entries).toEqual([
        {
          graph: '*',
          hash: 'abc1234',
          date: '2026-01-01',
          author: 'Alice',
          decorations: ['HEAD -> main', 'tag: v1', 'origin/main'],
          subject: 'Initial commit',
        },
      ]);
      expect(core.parseDecorations(' (HEAD -> master, origin/master)')).toEqual([
        'HEAD -> master',
        'origin/master',
      ]);
      expect(core.branchNameFromDecoration('HEAD -> main')).toEqual({ type: 'head', name: 'main' });
      expect(core.branchNameFromDecoration('origin/main')).toEqual({
        type: 'remote',
        name: 'origin/main',
      });
      expect(core.buildGraphSummary(entries)).toEqual({
        count: 1,
        head: { hash: 'abc1234', branch: 'main' },
        authors: ['Alice'],
      });
    });

    test('linkChecker classifies links, checks workspaces and summarizes documents', () => {
      const links = core.extractLinks('See [docs](other.md) and [x](https://example.com).');
      expect(links).toHaveLength(2);
      expect(core.classifyLink('https://example.com').type).toBe('external');

      const checked = core.checkLinks('See [docs](other.md).');
      expect(checked.counts.total).toBe(1);
      expect(checked.counts.relative).toBe(1);
      expect(checked.counts.broken).toBe(0);

      const workspace = core.checkWorkspaceLinks([
        { path: 'a.md', text: '[B](b.md)' },
        { path: 'b.md', text: '# B' },
      ]);
      expect(workspace.totalLinks).toBe(1);
      expect(workspace.totalBroken).toBe(0);
      expect(workspace.files['a.md']).toBeDefined();

      const summary = core.summarizeDocument('# Title\n\nHello [world](https://example.com).\n');
      expect(summary.headings).toBe(1);
      expect(summary.links).toBe(1);
      expect(summary.words).toBeGreaterThan(0);
    });

    test('csv converts CSV and TSV into markdown tables', () => {
      expect(core.csvToMarkdownTable('a,b\n1,2')).toBe('| a | b |\n|---|---|\n| 1 | 2 |');
      expect(core.parseCsvLine('"a,b",c')).toEqual(['a,b', 'c']);
      expect(core.detectDelimiter('a\tb\n1\t2')).toBe('\t');
      expect(core.csvToTable('a\tb\n1\t2')).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |');
      expect(core.looksLikeCsv('a,b\n1,2')).toBe(true);
      expect(core.looksLikeCsv('just a sentence')).toBe(false);
      expect(core.escapeCell('a|b')).toBe('a\\|b');
      expect(core.parseRows('a,b\n1,2', ',')).toEqual([
        ['a', 'b'],
        ['1', '2'],
      ]);
    });

    test('backlinks scans injected directories and files', async () => {
      expect(core.backlinks.extractOutgoingLinks('[[Note|Alias]] and [[Other#h]]')).toEqual([
        'Note',
        'Other',
      ]);
      const files = await core.backlinks.collectMarkdownFiles('/root', async (dir) => ({
        entries:
          dir === '/root'
            ? [
                { name: 'a.md', isDirectory: false, path: '/root/a.md' },
                { name: 'sub', isDirectory: true, path: '/root/sub' },
              ]
            : [{ name: 'b.md', isDirectory: false, path: '/root/sub/b.md' }],
      }));
      expect(files).toEqual(['/root/a.md', '/root/sub/b.md']);
      const matches = await core.backlinks.findBacklinks({
        docName: 'Note',
        files: ['/root/a.md'],
        readFile: async () => 'Linked from [[Note]]',
      });
      expect(matches).toHaveLength(1);
      expect(matches[0].path).toBe('/root/a.md');
      expect(matches[0].line).toBe(1);
    });

    test('gitDiffParser parses diffs and builds hunk patches', () => {
      const diff = [
        'diff --git a/f.txt b/f.txt',
        '--- a/f.txt',
        '+++ b/f.txt',
        '@@ -1 +1 @@',
        '-old',
        '+new',
        '',
      ].join('\n');
      const files = core.parseUnifiedDiff(diff);
      expect(files).toHaveLength(1);
      expect(files[0].path).toBe('f.txt');
      expect(files[0].hunks).toHaveLength(1);
      expect(files[0].hunks[0].oldStart).toBe(1);
      expect(core.parseHunkHeader('@@ -2,3 +4,5 @@ section')).toEqual({
        oldStart: 2,
        oldLines: 3,
        newStart: 4,
        newLines: 5,
        section: 'section',
      });
      expect(core.hunkStats(files[0].hunks[0])).toEqual({ additions: 1, deletions: 1 });
      expect(core.buildHunkPatch(files[0], files[0].hunks[0])).toContain('@@ -1 +1 @@');
    });

    test('lineDiff computes an edit script', () => {
      expect(core.computeLineDiff('a\nb', 'a\nc')).toEqual([
        { type: 'unchanged', text: 'a' },
        { type: 'removed', text: 'b' },
        { type: 'added', text: 'c' },
      ]);
    });

    test('wikiLinks renders anchors and resolves targets with an injected path util', () => {
      expect(core.renderWikiLinksInHtml('<p>See [[Note|Alias]]</p>')).toBe(
        '<p>See <a href="#" class="wiki-link" data-wiki-target="Note">Alias</a></p>'
      );
      const pathUtil = {
        join: (...parts) => parts.join('/'),
        basename: (value) => value.split('/').pop(),
      };
      expect(core.resolveTargetPath('Note', '/vault', pathUtil)).toBe('/vault/Note.md');
      expect(core.resolveTargetPath('../outside', '/vault', pathUtil)).toBeNull();
      expect(core.docNameFor('/docs/My Note.md', pathUtil)).toBe('My Note');
    });

    test('richBlocks handles task lists, tables and callouts', () => {
      expect(core.findTaskListLines('- [ ] a\n- [x] b')).toEqual([
        { line: 0, checked: false, checkboxOffset: 2 },
        { line: 1, checked: true, checkboxOffset: 2 },
      ]);
      expect(core.getTaskToggleEdit('- [ ] a', 0)).toEqual({ from: 3, to: 4, insert: 'x' });
      expect(core.toggleTaskListItem('- [ ] a', 0)).toBe('- [x] a');
      expect(
        core.buildMarkdownTable(
          [
            ['a', 'b'],
            ['1', '2'],
          ],
          { alignment: 'center' }
        )
      ).toBe('| a | b |\n| :---: | :---: |\n| 1 | 2 |');
      expect(core.buildCallout('note', 'hello')).toBe(':::note\nhello\n:::');
    });

    test('richExtensions validates colours, image sources and renders image tokens', () => {
      expect(core.isValidColorName('red')).toBe(true);
      expect(core.isValidColorName('chartreuse')).toBe(false);
      expect(core.isValidHexColor('#e5461f')).toBe(true);
      expect(core.normalizeColorSpec('.red')).toEqual({ name: 'red' });
      expect(core.isValidImageWidth(100)).toBe(true);
      expect(core.isValidImageWidth(4)).toBe(false);
      expect(core.normalizeSafeImageSrc('javascript:alert(1)')).toBeNull();
      expect(core.normalizeSafeImageSrc('/img/a.png')).toBe('/img/a.png');
      const html = core.renderImageToken({ src: 'pic.png', alt: 'A', caption: 'Cap' });
      expect(html).toContain('<figure');
      expect(html).toContain('src="pic.png"');
      expect(html).toContain('<figcaption>Cap</figcaption>');
    });

    test('pandocArgs builds argv arrays without shell strings', () => {
      const args = core.buildPandocArgs({
        inputFile: 'in.md',
        outputFile: 'out.docx',
        format: 'docx',
        options: { toc: true, metadata: { title: 'Hi' } },
      });
      expect(args).toEqual(['in.md', '-o', 'out.docx', '-M', 'title=Hi', '--toc', '-t', 'docx']);
      expect(core.buildSimpleTargetArgs('in.md', 'out.rst', 'rst')).toEqual([
        'in.md',
        '-t',
        'rst',
        '-o',
        'out.rst',
      ]);
      expect(core.buildSimpleTargetArgs('in.md', 'out.unknown', 'unknown')).toBeNull();
      const pdfArgs = [];
      core.appendPdfEngineOptions(pdfArgs, { pdfEngine: 'xelatex' });
      expect(pdfArgs).toEqual(['--pdf-engine=xelatex']);
    });

    test('dataExport serializes valid YAML and TOML documents', () => {
      const yaml = core.toYamlDocument({ title: 'notes', content: '# Hi\nBody' });
      expect(yaml).toContain('title: "notes"');
      expect(yaml).toContain('content: |');
      expect(yaml).toContain('  # Hi');
      const toml = core.toTomlDocument({ title: 'notes', content: '# Hi' });
      expect(toml).toContain('title = "notes"');
      expect(toml).toContain('content = """');
      expect(core.yamlString('a:b')).toContain('"a:b"');
      expect(core.tomlString('notes')).toBe('"notes"');
    });

    test('markdownBrand formats IST dates and applies the branded front block', () => {
      expect(core.formatIstDate(new Date('2026-01-01T00:00:00Z'))).toBe('01/01/2026');
      const block = core.buildFrontBlock({ date: new Date('2026-01-01T00:00:00Z') });
      expect(block).toContain('**Doc type**');
      expect(block).toContain('01/01/2026 (IST)');
      const branded = core.applyMarkdownBrand('# Title\n\nBody', {
        date: new Date('2026-01-01T00:00:00Z'),
      });
      expect(branded).toContain('**Doc type**');
      expect(core.hasCiFrontBlock(branded)).toBe(true);
      expect(core.normalizeCodeFences('```\ncode\n```')).toBe('```text\ncode\n```');
    });

    test('exportPresets upserts, loads and deletes presets from an injected store', () => {
      const store = makeStore();
      expect(core.loadPresets(store)).toEqual([]);
      const saved = core.savePreset(store, {
        id: 'p1',
        name: 'PDF A4',
        format: 'pdf',
        options: { pageSize: 'A4' },
      });
      expect(saved).toHaveLength(1);
      expect(saved[0].name).toBe('PDF A4');
      expect(core.loadPresets(store)).toHaveLength(1);
      expect(core.deletePreset(store, 'p1')).toEqual([]);
      expect(core.loadPresets(store)).toEqual([]);
    });

    test('batchRecipes saves, loads and deletes recipes from an injected store', () => {
      const store = makeStore();
      expect(core.loadRecipes(store)).toEqual([]);
      const saved = core.saveRecipe(store, { name: 'Docs to HTML', format: 'html' });
      expect(saved).toHaveLength(1);
      expect(saved[0].name).toBe('Docs to HTML');
      expect(saved[0].id).toMatch(/^batch-/);
      expect(core.loadRecipes(store)[0].id).toBe(saved[0].id);
      expect(core.deleteRecipe(store, saved[0].id)).toEqual([]);
    });

    test('themeRegistry registers, queries and clears themes', () => {
      core.themeRegistry.clear();
      try {
        core.themeRegistry.register({
          id: 'smoke-theme',
          label: 'Smoke Theme',
          category: 'light',
          isDark: false,
        });
        expect(core.themeRegistry.get('smoke-theme')).toEqual({
          id: 'smoke-theme',
          label: 'Smoke Theme',
          category: 'light',
          isDark: false,
        });
        expect(core.themeRegistry.list()).toHaveLength(1);
        expect(core.themeRegistry.categories()).toEqual(['light']);
        expect(core.themeRegistry.lightThemes()).toHaveLength(1);
        expect(core.themeRegistry.darkThemes()).toHaveLength(0);
        expect(core.themeRegistry.unregister('smoke-theme')).toBe(true);
      } finally {
        core.themeRegistry.clear();
      }
    });

    test('workspaceSearch parses queries and ranks matching files', () => {
      const parsed = core.parseQuery('hello "exact phrase" #tag @link');
      expect(parsed).toEqual({
        terms: ['hello'],
        phrases: ['exact phrase'],
        tags: ['tag'],
        links: ['link'],
      });
      expect(core.countOccurrences('Hello hello world', 'hello')).toBe(2);
      expect(core.hasTag('Text #tag here', 'tag')).toBe(true);
      expect(core.hasWikilink('See [[Note]]', 'Note')).toBe(true);
      expect(core.snippetAround('Hello world', 'world')).toContain('world');
      const results = core.searchWorkspace({
        query: 'hello',
        files: [{ path: 'a.md', content: 'Hello world' }],
      });
      expect(results).toHaveLength(1);
      expect(results[0].filePath).toBe('a.md');
      expect(results[0].matchedTerms).toEqual(['hello']);
      expect(
        core.scoreDocument({
          content: 'Hello world',
          parsed: core.parseQuery('hello'),
        }).score
      ).toBeGreaterThan(0);
    });
  });
});

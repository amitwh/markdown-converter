/**
 * @jest-environment node
 *
 * PdfTextTools tests with injected runners and fs mocks — no poppler or
 * tesseract needed. Covers availability probing, pdftotext argv/output,
 * Markdown post-processing, OCR ordering/cleanup/validation, and failures.
 */
const path = require('path');
const {
  availableTools,
  extractText,
  toMarkdown,
  ocrPdf,
  isPdfFile,
  buildMarkdownFromText,
} = require('../../src/main/PdfTextTools');

const DEFAULT_RUNNER_OPTS = { timeoutMs: 60000, maxBuffer: 50 * 1024 * 1024 };

/**
 * Build a promise-style runner stub. Calls are recorded in `runner.calls`.
 * The handler receives `(command, args, opts, callIndex)` and returns
 * `{ error?, stdout?, stderr? }`.
 */
function makeRunner(handler) {
  const calls = [];
  const runner = async (command, args, opts) => {
    calls.push({ command, args, opts });
    return handler(command, args, opts, calls.length - 1);
  };
  runner.calls = calls;
  return runner;
}

/** Build an injectable fs stub. */
function makeFs({ exists = true, files = [], writeError = null, tempDir = null } = {}) {
  return {
    existsSync: jest.fn(() => exists),
    writeFileSync: jest.fn(() => {
      if (writeError) throw writeError;
    }),
    readdirSync: jest.fn(() => files),
    rmSync: jest.fn(),
    mkdtempSync: jest.fn(() => tempDir || '/tmp/pdf-text-tools-abc'),
  };
}

const ALL_AVAILABLE = { pdftotext: true, pdftoppm: true, tesseract: true, ocrmypdf: true };

describe('isPdfFile', () => {
  it('accepts .pdf extensions case-insensitively', () => {
    expect(isPdfFile('/docs/report.pdf')).toBe(true);
    expect(isPdfFile('C:\\docs\\REPORT.PDF')).toBe(true);
    expect(isPdfFile('file.PdF')).toBe(true);
  });

  it('rejects non-PDF extensions and invalid values', () => {
    expect(isPdfFile('notes.txt')).toBe(false);
    expect(isPdfFile('report.pdf.txt')).toBe(false);
    expect(isPdfFile('')).toBe(false);
    expect(isPdfFile('   ')).toBe(false);
    expect(isPdfFile(null)).toBe(false);
    expect(isPdfFile(undefined)).toBe(false);
    expect(isPdfFile(42)).toBe(false);
  });
});

describe('buildMarkdownFromText', () => {
  it('normalizes CRLF line endings and trims trailing spaces', () => {
    const result = buildMarkdownFromText('Hello  \r\nworld\t\r\n');
    expect(result).toBe('Hello\nworld\n');
  });

  it('collapses runs of more than two newlines to a single blank line', () => {
    const result = buildMarkdownFromText('A\n\n\n\nB\n\n\nC');
    expect(result).toBe('A\n\nB\n\nC\n');
  });

  it('returns an empty string for empty, whitespace-only, or non-string input', () => {
    expect(buildMarkdownFromText('')).toBe('');
    expect(buildMarkdownFromText('   \n\t\f ')).toBe('');
    expect(buildMarkdownFromText(null)).toBe('');
    expect(buildMarkdownFromText(undefined)).toBe('');
    expect(buildMarkdownFromText(123)).toBe('');
  });

  it('adds page headings when multiple form-feed separated pages exist', () => {
    const result = buildMarkdownFromText('First page\n\fSecond page\n\f');
    expect(result).toBe('## Page 1\n\nFirst page\n\n## Page 2\n\nSecond page\n');
  });

  it('omits page headings for single-page text', () => {
    expect(buildMarkdownFromText('Just one page\n')).toBe('Just one page\n');
    expect(buildMarkdownFromText('Just one page\n', { pageHeadings: true })).toBe(
      'Just one page\n'
    );
  });

  it('joins pages without headings when pageHeadings is false', () => {
    const result = buildMarkdownFromText('First\fSecond\f', { pageHeadings: false });
    expect(result).toBe('First\n\nSecond\n');
  });

  it('dehyphenates line wraps before lowercase but not before capitals', () => {
    const result = buildMarkdownFromText('intro-\nduction here\nwell-\nKnown');
    expect(result).toBe('introduction here\nwell-\nKnown\n');
  });

  it('keeps hyphenated line wraps when dehyphenate is false', () => {
    const result = buildMarkdownFromText('intro-\nduction', { dehyphenate: false });
    expect(result).toBe('intro-\nduction\n');
  });

  it('skips empty pages while keeping original page numbers', () => {
    const result = buildMarkdownFromText('A\f\fC\f');
    expect(result).toBe('## Page 1\n\nA\n\n## Page 3\n\nC\n');
  });
});

describe('availableTools', () => {
  it('probes each tool with which on POSIX platforms', async () => {
    const runner = makeRunner((command, args) => {
      if (command !== 'which') return { error: new Error(`unexpected ${command}`) };
      if (args[0] === 'ocrmypdf') return { error: new Error('not found') };
      return { stdout: `/usr/bin/${args[0]}\n` };
    });
    const tools = await availableTools({ runner, platform: 'linux' });
    expect(tools).toEqual({
      pdftotext: true,
      pdftoppm: true,
      tesseract: true,
      ocrmypdf: false,
    });
    expect(runner.calls.map((c) => c.command)).toEqual(['which', 'which', 'which', 'which']);
    expect(runner.calls.map((c) => c.args)).toEqual([
      ['pdftotext'],
      ['pdftoppm'],
      ['tesseract'],
      ['ocrmypdf'],
    ]);
  });

  it('uses where on win32', async () => {
    const runner = makeRunner(() => ({ stdout: 'C:\\tools\\x.exe\n' }));
    const tools = await availableTools({ runner, platform: 'win32' });
    expect(tools).toEqual(ALL_AVAILABLE);
    expect(runner.calls.every((c) => c.command === 'where')).toBe(true);
  });

  it('reports all tools missing when probing fails', async () => {
    const runner = makeRunner(() => ({
      error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }),
    }));
    const tools = await availableTools({ runner, platform: 'linux' });
    expect(tools).toEqual({
      pdftotext: false,
      pdftoppm: false,
      tesseract: false,
      ocrmypdf: false,
    });
    expect(runner.calls).toHaveLength(4);
  });
});

describe('extractText', () => {
  it('invokes pdftotext with layout/UTF-8 argv and returns stdout', async () => {
    const fs = makeFs();
    const runner = makeRunner(() => ({ stdout: 'Hello PDF\n' }));
    const result = await extractText({
      inputPath: '/docs/a.pdf',
      options: { runner, fs },
    });
    expect(result).toEqual({ success: true, text: 'Hello PDF\n' });
    expect(runner.calls).toEqual([
      {
        command: 'pdftotext',
        args: ['-layout', '-enc', 'UTF-8', '/docs/a.pdf', '-'],
        opts: DEFAULT_RUNNER_OPTS,
      },
    ]);
    expect(fs.existsSync).toHaveBeenCalledWith('/docs/a.pdf');
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('forwards custom timeoutMs and maxBuffer to the runner', async () => {
    const runner = makeRunner(() => ({ stdout: 'ok' }));
    await extractText({
      inputPath: '/docs/a.pdf',
      options: { runner, fs: makeFs(), timeoutMs: 1234, maxBuffer: 5678 },
    });
    expect(runner.calls[0].opts).toEqual({ timeoutMs: 1234, maxBuffer: 5678 });
  });

  it('rejects an empty or missing inputPath before invoking the runner', async () => {
    const runner = makeRunner(() => ({ stdout: '' }));
    for (const inputPath of ['', '   ', undefined, 42]) {
      const result = await extractText({ inputPath, options: { runner, fs: makeFs() } });
      expect(result).toMatchObject({ success: false, code: 'invalid_input' });
    }
    expect(runner.calls).toHaveLength(0);
  });

  it('returns input_not_found when the PDF does not exist', async () => {
    const runner = makeRunner(() => ({ stdout: '' }));
    const result = await extractText({
      inputPath: '/docs/missing.pdf',
      options: { runner, fs: makeFs({ exists: false }) },
    });
    expect(result).toEqual({
      success: false,
      code: 'input_not_found',
      error: 'Input PDF not found',
    });
    expect(runner.calls).toHaveLength(0);
  });

  it('rejects an invalid outputPath before invoking the runner', async () => {
    const runner = makeRunner(() => ({ stdout: '' }));
    const result = await extractText({
      inputPath: '/docs/a.pdf',
      outputPath: '   ',
      options: { runner, fs: makeFs() },
    });
    expect(result).toMatchObject({ success: false, code: 'invalid_output' });
    expect(runner.calls).toHaveLength(0);
  });

  it('writes stdout to outputPath when requested', async () => {
    const fs = makeFs();
    const runner = makeRunner(() => ({ stdout: 'Extracted text' }));
    const result = await extractText({
      inputPath: '/docs/a.pdf',
      outputPath: '/docs/a.txt',
      options: { runner, fs },
    });
    expect(result).toEqual({
      success: true,
      text: 'Extracted text',
      outputPath: '/docs/a.txt',
    });
    expect(fs.writeFileSync).toHaveBeenCalledWith('/docs/a.txt', 'Extracted text', 'utf8');
  });

  it('surfaces write failures as write_failed', async () => {
    const fs = makeFs({ writeError: new Error('EACCES') });
    const runner = makeRunner(() => ({ stdout: 'text' }));
    const result = await extractText({
      inputPath: '/docs/a.pdf',
      outputPath: '/docs/a.txt',
      options: { runner, fs },
    });
    expect(result).toMatchObject({ success: false, code: 'write_failed' });
    expect(result.error).toContain('EACCES');
  });

  it('returns tool_missing when pdftotext spawn fails with ENOENT', async () => {
    const runner = makeRunner(() => ({
      error: Object.assign(new Error('spawn pdftotext ENOENT'), { code: 'ENOENT' }),
    }));
    const result = await extractText({
      inputPath: '/docs/a.pdf',
      options: { runner, fs: makeFs() },
    });
    expect(result.success).toBe(false);
    expect(result.code).toBe('tool_missing');
    expect(result.error).toContain('pdftotext is not installed');
  });

  it('returns tool_missing when stderr reports the command was not found', async () => {
    const runner = makeRunner(() => ({
      error: new Error('exit 127'),
      stderr: 'pdftotext: command not found\n',
    }));
    const result = await extractText({
      inputPath: '/docs/a.pdf',
      options: { runner, fs: makeFs() },
    });
    expect(result).toMatchObject({ success: false, code: 'tool_missing' });
  });

  it('returns extract_failed with stderr for other pdftotext failures', async () => {
    const runner = makeRunner(() => ({
      error: new Error('exit 1'),
      stderr: 'Syntax Error: PDF header not found',
    }));
    const result = await extractText({
      inputPath: '/docs/bad.pdf',
      options: { runner, fs: makeFs() },
    });
    expect(result).toEqual({
      success: false,
      code: 'extract_failed',
      error: 'Syntax Error: PDF header not found',
    });
  });

  it('supports an injectable execFile-style callback implementation', async () => {
    const calls = [];
    const execFileImpl = (command, args, opts, callback) => {
      calls.push({ command, args, opts });
      callback(null, 'via execFile', '');
    };
    const result = await extractText({
      inputPath: '/docs/a.pdf',
      options: { execFileImpl, fs: makeFs() },
    });
    expect(result).toEqual({ success: true, text: 'via execFile' });
    expect(calls[0].command).toBe('pdftotext');
    expect(calls[0].opts).toMatchObject({
      encoding: 'utf8',
      timeout: 60000,
      maxBuffer: 50 * 1024 * 1024,
    });
  });
});

describe('toMarkdown', () => {
  it('converts multi-page pdftotext output into Markdown with page headings', async () => {
    const runner = makeRunner(() => ({
      stdout: '# Heading  \n\nHello   world  \n\fPage two con-\ntent\n\f',
    }));
    const result = await toMarkdown({
      inputPath: '/docs/a.pdf',
      options: { runner, fs: makeFs() },
    });
    expect(result).toEqual({
      success: true,
      markdown: '## Page 1\n\n# Heading\n\nHello   world\n\n## Page 2\n\nPage two content\n',
    });
  });

  it('writes Markdown to outputPath and returns it', async () => {
    const fs = makeFs();
    const runner = makeRunner(() => ({ stdout: 'Single page\n' }));
    const result = await toMarkdown({
      inputPath: '/docs/a.pdf',
      outputPath: '/docs/a.md',
      options: { runner, fs },
    });
    expect(result).toEqual({
      success: true,
      markdown: 'Single page\n',
      outputPath: '/docs/a.md',
    });
    expect(fs.writeFileSync).toHaveBeenCalledWith('/docs/a.md', 'Single page\n', 'utf8');
  });

  it('respects pageHeadings: false through toMarkdown', async () => {
    const runner = makeRunner(() => ({ stdout: 'One\n\fTwo\n\f' }));
    const result = await toMarkdown({
      inputPath: '/docs/a.pdf',
      options: { runner, fs: makeFs(), pageHeadings: false },
    });
    expect(result).toEqual({ success: true, markdown: 'One\n\nTwo\n' });
  });

  it('propagates extractText failures', async () => {
    const runner = makeRunner(() => ({
      error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }),
    }));
    const result = await toMarkdown({
      inputPath: '/docs/a.pdf',
      options: { runner, fs: makeFs() },
    });
    expect(result.success).toBe(false);
    expect(result.code).toBe('tool_missing');
    expect(result.error).toContain('pdftotext is not installed');
  });

  it('rejects invalid outputPath before extracting', async () => {
    const runner = makeRunner(() => ({ stdout: 'x' }));
    const result = await toMarkdown({
      inputPath: '/docs/a.pdf',
      outputPath: '',
      options: { runner, fs: makeFs() },
    });
    expect(result).toMatchObject({ success: false, code: 'invalid_output' });
    expect(runner.calls).toHaveLength(0);
  });
});

describe('ocrPdf', () => {
  const INPUT = '/docs/scan.pdf';
  const TEMP_DIR = '/tmp/ocr-test';

  /** Runner for a successful OCR pass; `files` drive the mocked dir listing. */
  function makeOcrRunner(pageOutputs = {}) {
    return makeRunner((command, args) => {
      if (command === 'pdftoppm') return { stdout: '' };
      if (command === 'tesseract') {
        const name = path.basename(args[0]);
        return { stdout: pageOutputs[name] ?? `Text ${name}\n` };
      }
      return { error: new Error(`unexpected command ${command}`) };
    });
  }

  it('fails with tool_missing when availableTools probe finds missing tools', async () => {
    const runner = makeRunner((command, args) => {
      if (command === 'which' && args[0] === 'pdftoppm') return { stdout: '/usr/bin/pdftoppm' };
      return { error: new Error('not found') };
    });
    const fs = makeFs();
    const result = await ocrPdf({
      inputPath: INPUT,
      options: { runner, fs, platform: 'linux' },
    });
    expect(result.success).toBe(false);
    expect(result.code).toBe('tool_missing');
    expect(result.error).toContain('OCR requires pdftoppm and tesseract');
    expect(result.error).toContain('tesseract');
    expect(fs.mkdtempSync).not.toHaveBeenCalled();
    expect(runner.calls.some((c) => c.command === 'pdftoppm')).toBe(false);
  });

  it('fails with tool_missing when options.available omits pdftoppm', async () => {
    const runner = makeOcrRunner();
    const fs = makeFs();
    const result = await ocrPdf({
      inputPath: INPUT,
      options: { runner, fs, available: { pdftoppm: false, tesseract: true } },
    });
    expect(result).toMatchObject({ success: false, code: 'tool_missing' });
    expect(result.error).toContain('pdftoppm');
    expect(runner.calls).toHaveLength(0);
  });

  it('renders, OCRs pages in numeric order, builds Markdown and cleans up', async () => {
    const fs = makeFs({
      files: ['page-10.png', 'page-2.png', 'page-1.png', 'notes.txt'],
    });
    const runner = makeOcrRunner({
      'page-1.png': 'First page\n',
      'page-2.png': 'Second page\n',
      'page-10.png': 'Tenth page\n',
    });
    const result = await ocrPdf({
      inputPath: INPUT,
      options: {
        runner,
        fs,
        tempDir: TEMP_DIR,
        available: { pdftoppm: true, tesseract: true },
      },
    });

    expect(result).toEqual({
      success: true,
      text: 'First page\n\fSecond page\n\fTenth page\n',
      markdown: '## Page 1\n\nFirst page\n\n## Page 2\n\nSecond page\n\n## Page 3\n\nTenth page\n',
      pages: 3,
    });

    expect(runner.calls[0]).toEqual({
      command: 'pdftoppm',
      args: ['-r', '200', '-png', INPUT, path.join(TEMP_DIR, 'page')],
      opts: DEFAULT_RUNNER_OPTS,
    });
    expect(runner.calls.slice(1).map((c) => c.command)).toEqual([
      'tesseract',
      'tesseract',
      'tesseract',
    ]);
    expect(runner.calls.slice(1).map((c) => c.args)).toEqual([
      [path.join(TEMP_DIR, 'page-1.png'), 'stdout', '-l', 'eng'],
      [path.join(TEMP_DIR, 'page-2.png'), 'stdout', '-l', 'eng'],
      [path.join(TEMP_DIR, 'page-10.png'), 'stdout', '-l', 'eng'],
    ]);
    expect(fs.rmSync).toHaveBeenCalledWith(TEMP_DIR, { recursive: true, force: true });
  });

  it('passes a valid combined language code to tesseract', async () => {
    const fs = makeFs({ files: ['page-1.png'] });
    const runner = makeOcrRunner();
    const result = await ocrPdf({
      inputPath: INPUT,
      language: 'eng+hin',
      options: {
        runner,
        fs,
        tempDir: TEMP_DIR,
        available: { pdftoppm: true, tesseract: true },
      },
    });
    expect(result.success).toBe(true);
    expect(runner.calls[1].args).toEqual([
      path.join(TEMP_DIR, 'page-1.png'),
      'stdout',
      '-l',
      'eng+hin',
    ]);
  });

  it('rejects unsafe language codes before probing or running tools', async () => {
    const runner = makeOcrRunner();
    const fs = makeFs();
    for (const language of ['eng; rm -rf /', '-l', 'eng hin', '', 42]) {
      const result = await ocrPdf({
        inputPath: INPUT,
        language,
        options: { runner, fs, available: ALL_AVAILABLE },
      });
      expect(result).toMatchObject({ success: false, code: 'invalid_language' });
    }
    expect(runner.calls).toHaveLength(0);
    expect(fs.existsSync).not.toHaveBeenCalled();
  });

  it('creates a temp directory via mkdtemp when tempDir is not provided', async () => {
    const createdDir = '/fake/tmp/pdf-text-tools-abc';
    const fs = makeFs({ files: ['page-1.png'], tempDir: createdDir });
    const runner = makeOcrRunner();
    const result = await ocrPdf({
      inputPath: INPUT,
      options: {
        runner,
        fs,
        os: { tmpdir: () => '/fake/tmp' },
        available: { pdftoppm: true, tesseract: true },
      },
    });
    expect(result).toMatchObject({ success: true, pages: 1 });
    expect(fs.mkdtempSync).toHaveBeenCalledWith(path.join('/fake/tmp', 'pdf-text-tools-'));
    expect(runner.calls[0].args[4]).toBe(path.join(createdDir, 'page'));
    expect(fs.rmSync).toHaveBeenCalledWith(createdDir, { recursive: true, force: true });
  });

  it('enforces maxPages and still cleans up temp files', async () => {
    const fs = makeFs({ files: ['page-1.png', 'page-2.png', 'page-3.png'] });
    const runner = makeOcrRunner();
    const result = await ocrPdf({
      inputPath: INPUT,
      options: {
        runner,
        fs,
        tempDir: TEMP_DIR,
        maxPages: 2,
        available: { pdftoppm: true, tesseract: true },
      },
    });
    expect(result.success).toBe(false);
    expect(result.code).toBe('too_many_pages');
    expect(result.error).toContain('3 pages');
    expect(result.error).toContain('limit of 2');
    expect(runner.calls).toHaveLength(1);
    expect(fs.rmSync).toHaveBeenCalledWith(TEMP_DIR, { recursive: true, force: true });
  });

  it('fails cleanly when pdftoppm produces no images', async () => {
    const fs = makeFs({ files: ['other.png', 'page.txt'] });
    const runner = makeOcrRunner();
    const result = await ocrPdf({
      inputPath: INPUT,
      options: {
        runner,
        fs,
        tempDir: TEMP_DIR,
        available: { pdftoppm: true, tesseract: true },
      },
    });
    expect(result).toMatchObject({ success: false, code: 'ocr_failed' });
    expect(result.error).toContain('no page images');
    expect(fs.rmSync).toHaveBeenCalledWith(TEMP_DIR, { recursive: true, force: true });
  });

  it('reports pdftoppm failures and cleans up', async () => {
    const fs = makeFs();
    const runner = makeRunner(() => ({
      error: new Error('exit 1'),
      stderr: 'Syntax Error: may not be a PDF file',
    }));
    const result = await ocrPdf({
      inputPath: INPUT,
      options: {
        runner,
        fs,
        tempDir: TEMP_DIR,
        available: { pdftoppm: true, tesseract: true },
      },
    });
    expect(result.success).toBe(false);
    expect(result.code).toBe('ocr_failed');
    expect(result.error).toContain('pdftoppm failed');
    expect(result.error).toContain('may not be a PDF file');
    expect(fs.rmSync).toHaveBeenCalledWith(TEMP_DIR, { recursive: true, force: true });
  });

  it('reports the failing page when tesseract fails', async () => {
    const fs = makeFs({ files: ['page-1.png', 'page-2.png'] });
    const runner = makeRunner((command, args) => {
      if (command === 'pdftoppm') return { stdout: '' };
      if (args[0].endsWith('page-1.png')) return { stdout: 'ok\n' };
      return { error: new Error('exit 1'), stderr: 'Unsupported image' };
    });
    const result = await ocrPdf({
      inputPath: INPUT,
      options: {
        runner,
        fs,
        tempDir: TEMP_DIR,
        available: { pdftoppm: true, tesseract: true },
      },
    });
    expect(result.success).toBe(false);
    expect(result.code).toBe('ocr_failed');
    expect(result.error).toContain('page 2');
    expect(result.error).toContain('Unsupported image');
    expect(fs.rmSync).toHaveBeenCalledWith(TEMP_DIR, { recursive: true, force: true });
  });

  it('writes Markdown for .md output paths and raw text for other extensions', async () => {
    const fs = makeFs({ files: ['page-1.png'] });
    const runner = makeOcrRunner({ 'page-1.png': 'Recognised text\n' });

    const mdResult = await ocrPdf({
      inputPath: INPUT,
      outputPath: '/docs/scan.md',
      options: {
        runner,
        fs,
        tempDir: TEMP_DIR,
        available: { pdftoppm: true, tesseract: true },
      },
    });
    expect(mdResult.outputPath).toBe('/docs/scan.md');
    expect(fs.writeFileSync).toHaveBeenLastCalledWith('/docs/scan.md', 'Recognised text\n', 'utf8');

    const txtResult = await ocrPdf({
      inputPath: INPUT,
      outputPath: '/docs/scan.txt',
      options: {
        runner,
        fs,
        tempDir: TEMP_DIR,
        available: { pdftoppm: true, tesseract: true },
      },
    });
    expect(txtResult.outputPath).toBe('/docs/scan.txt');
    expect(fs.writeFileSync).toHaveBeenLastCalledWith(
      '/docs/scan.txt',
      'Recognised text\n',
      'utf8'
    );
  });

  it('writes the Markdown content for multi-page .markdown output', async () => {
    const fs = makeFs({ files: ['page-1.png', 'page-2.png'] });
    const runner = makeOcrRunner({
      'page-1.png': 'One\n',
      'page-2.png': 'Two\n',
    });
    const result = await ocrPdf({
      inputPath: INPUT,
      outputPath: '/docs/scan.markdown',
      options: {
        runner,
        fs,
        tempDir: TEMP_DIR,
        available: { pdftoppm: true, tesseract: true },
      },
    });
    expect(result.markdown).toBe('## Page 1\n\nOne\n\n## Page 2\n\nTwo\n');
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      '/docs/scan.markdown',
      '## Page 1\n\nOne\n\n## Page 2\n\nTwo\n',
      'utf8'
    );
  });

  it('keeps the temp directory when keepTemp is true', async () => {
    const fs = makeFs({ files: ['page-1.png'] });
    const runner = makeOcrRunner();
    const result = await ocrPdf({
      inputPath: INPUT,
      options: {
        runner,
        fs,
        tempDir: TEMP_DIR,
        keepTemp: true,
        available: { pdftoppm: true, tesseract: true },
      },
    });
    expect(result.success).toBe(true);
    expect(fs.rmSync).not.toHaveBeenCalled();
  });

  it('returns input_not_found when the PDF does not exist', async () => {
    const runner = makeOcrRunner();
    const fs = makeFs({ exists: false });
    const result = await ocrPdf({
      inputPath: INPUT,
      options: { runner, fs, available: ALL_AVAILABLE },
    });
    expect(result).toEqual({
      success: false,
      code: 'input_not_found',
      error: 'Input PDF not found',
    });
    expect(runner.calls).toHaveLength(0);
  });

  it('rejects invalid maxPages values', async () => {
    const runner = makeOcrRunner();
    const fs = makeFs();
    for (const maxPages of [0, -1, 1.5, '10']) {
      const result = await ocrPdf({
        inputPath: INPUT,
        options: { runner, fs, maxPages, available: ALL_AVAILABLE },
      });
      expect(result).toMatchObject({ success: false, code: 'invalid_options' });
    }
    expect(runner.calls).toHaveLength(0);
  });
});

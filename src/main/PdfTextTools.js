/**
 * PDF text tools — pure main-process helpers wrapping `pdftotext` (PDF → text)
 * and the optional `pdftoppm` + `tesseract` pipeline for scanned PDFs.
 *
 * Every external command runs through an argv array (never a shell) and all
 * filesystem/process access is injectable so tests can run without the real
 * tools. Tools are discovered from PATH with `which` (`where` on Windows).
 *
 * @module PdfTextTools
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const DEFAULT_TIMEOUT_MS = 60000;
const MAX_OUTPUT_BUFFER = 50 * 1024 * 1024;
const TOOL_NAMES = ['pdftotext', 'pdftoppm', 'tesseract', 'ocrmypdf'];
const DEFAULT_MAX_PAGES = 200;
const DEFAULT_OCR_DPI = 200;
const OCR_LANGUAGE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_+.-]*$/;

/**
 * Wrap an execFile-style callback function in the module's promise runner
 * contract: `run(command, args, { timeoutMs, maxBuffer }) ->
 * Promise<{ error, stdout, stderr }>`. Never rejects; spawn failures arrive as
 * `error` (for example ENOENT when the command is missing).
 */
function wrapExecFile(execFileFn) {
  return (command, args, options = {}) =>
    new Promise((resolve) => {
      execFileFn(
        command,
        args,
        {
          encoding: 'utf8',
          timeout: options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs,
          maxBuffer: options.maxBuffer === undefined ? MAX_OUTPUT_BUFFER : options.maxBuffer,
        },
        (error, stdout, stderr) => {
          resolve({
            error: error || null,
            stdout: stdout === undefined || stdout === null ? '' : String(stdout),
            stderr: stderr === undefined || stderr === null ? '' : String(stderr),
          });
        }
      );
    });
}

const defaultRunner = wrapExecFile(execFile);

/** Resolve the runner from `options.runner` (promise contract) or
 * `options.execFileImpl` (execFile callback contract), falling back to
 * `child_process.execFile`. */
function resolveRunner(options = {}) {
  if (typeof options.runner === 'function') return options.runner;
  if (typeof options.execFileImpl === 'function') return wrapExecFile(options.execFileImpl);
  return defaultRunner;
}

/** Invoke the runner and normalise its result into `{ error, stdout, stderr }`. */
async function invoke(runner, command, args, options = {}) {
  const payload = {
    timeoutMs: options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs,
    maxBuffer: options.maxBuffer === undefined ? MAX_OUTPUT_BUFFER : options.maxBuffer,
  };
  try {
    const result = (await runner(command, args, payload)) || {};
    return {
      error: result.error || null,
      stdout: result.stdout === undefined || result.stdout === null ? '' : String(result.stdout),
      stderr: result.stderr === undefined || result.stderr === null ? '' : String(result.stderr),
    };
  } catch (err) {
    return {
      error: err instanceof Error ? err : new Error(String(err)),
      stdout: '',
      stderr: err && typeof err.stderr === 'string' ? err.stderr : '',
    };
  }
}

function isToolMissing(result, toolName) {
  const err = result.error;
  if (!err) return false;
  if (err.code === 'ENOENT' || /ENOENT/.test(String(err.message || ''))) return true;
  const stderr = result.stderr || '';
  if (
    /command not found|not recognized as an internal or external command|is not installed/i.test(
      stderr
    )
  ) {
    return true;
  }
  if (!toolName) return false;
  const escaped = toolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[\\s'":])${escaped}['"]?\\s*:?\\s*(not found|no such file)`, 'i').test(
    stderr
  );
}

function errorMessage(result, fallback) {
  const stderr = (result.stderr || '').trim();
  if (stderr) return stderr;
  const message = result.error && result.error.message ? String(result.error.message).trim() : '';
  return message || fallback;
}

/**
 * Probe whether a single command is on PATH by running `which` (`where` on
 * Windows) through the injected runner.
 *
 * @param {string} name Command name (e.g. `pdftotext`)
 * @param {object} [options] Accepts `runner`, `execFileImpl`, `platform`,
 *        `timeoutMs`, `maxBuffer`.
 * @returns {Promise<boolean>}
 */
async function checkCommand(name, options = {}) {
  const runner = resolveRunner(options);
  const platform = options.platform || process.platform;
  const probe = platform === 'win32' ? 'where' : 'which';
  const result = await invoke(runner, probe, [name], options);
  return !result.error;
}

/**
 * Probe which PDF tooling is installed. Runs one `which`/`where` probe per
 * tool (deterministic — no caching).
 *
 * @param {object} [options] Same as `checkCommand`.
 * @returns {Promise<{pdftotext: boolean, pdftoppm: boolean, tesseract: boolean, ocrmypdf: boolean}>}
 */
async function availableTools(options = {}) {
  const tools = {};
  for (const name of TOOL_NAMES) {
    tools[name] = await checkCommand(name, options);
  }
  return tools;
}

/**
 * True when the path has a `.pdf` extension (case-insensitive).
 *
 * @param {unknown} filePath
 * @returns {boolean}
 */
function isPdfFile(filePath) {
  return (
    typeof filePath === 'string' &&
    filePath.trim() !== '' &&
    path.extname(filePath).toLowerCase() === '.pdf'
  );
}

function validateOutputPath(outputPath) {
  if (outputPath === undefined || outputPath === null) return { ok: true, value: undefined };
  if (typeof outputPath !== 'string' || outputPath.trim() === '') {
    return { ok: false, error: 'Output path must be a non-empty string' };
  }
  return { ok: true, value: outputPath };
}

/** Clean one page: strip trailing spaces, join wrapped words, collapse blank
 * runs, and trim. */
function cleanPage(rawPage, dehyphenate) {
  let page = rawPage
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n');
  if (dehyphenate) {
    // Join "exam-\nple" -> "example"; leave capitalised continuations intact.
    page = page.replace(/([A-Za-z])-\n([a-z])/g, '$1$2');
  }
  page = page.replace(/\n{3,}/g, '\n\n');
  return page.trim();
}

/**
 * Convert raw `pdftotext` output (pages separated by form feeds) into clean
 * Markdown. Pure and deterministic.
 *
 * Options:
 * - `pageHeadings` (default true): prefix each page with `## Page N` when the
 *   text contains more than one page. Single-page text gets no heading.
 * - `dehyphenate` (default true): join lower-case hyphenated line wraps.
 *
 * @param {string} text Raw extracted text
 * @param {{pageHeadings?: boolean, dehyphenate?: boolean}} [options]
 * @returns {string} Markdown ending in a single newline, or '' when empty
 */
function buildMarkdownFromText(text, options = {}) {
  if (typeof text !== 'string' || text.trim() === '') return '';

  const pageHeadings = options.pageHeadings !== false;
  const dehyphenate = options.dehyphenate !== false;

  const pages = text.replace(/\r\n?/g, '\n').split('\f');
  // pdftotext ends each page with a form feed, leaving a trailing empty page.
  if (pages.length > 1 && pages[pages.length - 1].trim() === '') pages.pop();

  const includeHeadings = pageHeadings && pages.length > 1;
  const rendered = [];
  pages.forEach((rawPage, index) => {
    const body = cleanPage(rawPage, dehyphenate);
    if (!body) return;
    rendered.push(includeHeadings ? `## Page ${index + 1}\n\n${body}` : body);
  });
  if (rendered.length === 0) return '';

  const content = rendered.join('\n\n').replace(/\n{3,}/g, '\n\n');
  return `${content}\n`;
}

/**
 * Extract plain text from a PDF with `pdftotext` (poppler-utils).
 *
 * @param {object} params
 * @param {string} params.inputPath Path to the source PDF
 * @param {string} [params.outputPath] Optional file to write the extracted text to
 * @param {object} [params.options] `runner`, `execFileImpl`, `fs`, `timeoutMs`,
 *        `maxBuffer`
 * @returns {Promise<{success: boolean, text?: string, outputPath?: string,
 *          code?: string, error?: string}>}
 */
async function extractText({ inputPath, outputPath, options = {} } = {}) {
  if (typeof inputPath !== 'string' || inputPath.trim() === '') {
    return { success: false, code: 'invalid_input', error: 'Input PDF path is required' };
  }
  const outCheck = validateOutputPath(outputPath);
  if (!outCheck.ok) return { success: false, code: 'invalid_output', error: outCheck.error };

  const fsImpl = options.fs || fs;
  if (!fsImpl.existsSync(inputPath)) {
    return { success: false, code: 'input_not_found', error: 'Input PDF not found' };
  }

  const runner = resolveRunner(options);
  const result = await invoke(
    runner,
    'pdftotext',
    ['-layout', '-enc', 'UTF-8', inputPath, '-'],
    options
  );
  if (result.error) {
    if (isToolMissing(result, 'pdftotext')) {
      return {
        success: false,
        code: 'tool_missing',
        error: 'pdftotext is not installed. Install poppler-utils (pdftotext) and try again.',
      };
    }
    return {
      success: false,
      code: 'extract_failed',
      error: errorMessage(result, 'pdftotext failed'),
    };
  }

  const text = result.stdout;
  const response = { success: true, text };
  if (outCheck.value !== undefined) {
    try {
      fsImpl.writeFileSync(outCheck.value, text, 'utf8');
    } catch (err) {
      return {
        success: false,
        code: 'write_failed',
        error: `Could not write output file: ${err.message}`,
      };
    }
    response.outputPath = outCheck.value;
  }
  return response;
}

/**
 * Extract a PDF and convert the text to Markdown.
 *
 * @param {object} params
 * @param {string} params.inputPath Path to the source PDF
 * @param {string} [params.outputPath] Optional Markdown output file
 * @param {object} [params.options] Extraction options plus `pageHeadings`,
 *        `dehyphenate`, and `fs`
 * @returns {Promise<{success: boolean, markdown?: string, outputPath?: string,
 *          code?: string, error?: string}>}
 */
async function toMarkdown({ inputPath, outputPath, options = {} } = {}) {
  const outCheck = validateOutputPath(outputPath);
  if (!outCheck.ok) return { success: false, code: 'invalid_output', error: outCheck.error };

  const extracted = await extractText({ inputPath, options });
  if (!extracted.success) {
    return { success: false, code: extracted.code, error: extracted.error };
  }

  const markdown = buildMarkdownFromText(extracted.text, options);
  const response = { success: true, markdown };
  if (outCheck.value !== undefined) {
    const fsImpl = options.fs || fs;
    try {
      fsImpl.writeFileSync(outCheck.value, markdown, 'utf8');
    } catch (err) {
      return {
        success: false,
        code: 'write_failed',
        error: `Could not write output file: ${err.message}`,
      };
    }
    response.outputPath = outCheck.value;
  }
  return response;
}

function pageNumberFromName(name) {
  const match = /(\d+)(?=\.[^.]+$)/.exec(name);
  return match ? Number.parseInt(match[1], 10) : Number.MAX_SAFE_INTEGER;
}

function listPageImages(fsImpl, tempDir) {
  const entries = fsImpl.readdirSync(tempDir) || [];
  return entries
    .filter((name) => typeof name === 'string' && /^page.*\.png$/i.test(name))
    .sort((a, b) => pageNumberFromName(a) - pageNumberFromName(b) || a.localeCompare(b));
}

/**
 * OCR a scanned PDF: render pages with `pdftoppm`, recognise each page with
 * `tesseract`, and return both raw text and Markdown.
 *
 * Requires both `pdftoppm` and `tesseract` (unless `options.available`
 * supplies a pre-probed availability map). Temporary page images are removed
 * in a `finally` block unless `options.keepTemp` is true.
 *
 * @param {object} params
 * @param {string} params.inputPath Path to the source PDF
 * @param {string} [params.outputPath] Optional output file; `.md`/`.markdown`
 *        receives Markdown, any other extension receives raw text
 * @param {string} [params.language='eng'] Tesseract language code(s), e.g.
 *        `eng` or `eng+hin`
 * @param {object} [params.options] `runner`, `execFileImpl`, `fs`, `os`,
 *        `tempDir`, `maxPages` (default 200), `keepTemp`, `timeoutMs`,
 *        `maxBuffer`, `available`, plus Markdown options
 * @returns {Promise<{success: boolean, text?: string, markdown?: string,
 *          pages?: number, outputPath?: string, code?: string,
 *          error?: string}>}
 */
async function ocrPdf({ inputPath, outputPath, language = 'eng', options = {} } = {}) {
  if (typeof inputPath !== 'string' || inputPath.trim() === '') {
    return { success: false, code: 'invalid_input', error: 'Input PDF path is required' };
  }
  if (typeof language !== 'string' || !OCR_LANGUAGE_PATTERN.test(language)) {
    return {
      success: false,
      code: 'invalid_language',
      error: 'Invalid OCR language code. Use letters, digits, "_", "+", "." or "-" (e.g. eng+hin).',
    };
  }
  const outCheck = validateOutputPath(outputPath);
  if (!outCheck.ok) return { success: false, code: 'invalid_output', error: outCheck.error };

  const maxPages = options.maxPages === undefined ? DEFAULT_MAX_PAGES : options.maxPages;
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    return {
      success: false,
      code: 'invalid_options',
      error: 'maxPages must be a positive integer',
    };
  }

  const fsImpl = options.fs || fs;
  if (!fsImpl.existsSync(inputPath)) {
    return { success: false, code: 'input_not_found', error: 'Input PDF not found' };
  }

  const tools = options.available || (await availableTools(options));
  if (!tools.pdftoppm || !tools.tesseract) {
    const missing = [];
    if (!tools.pdftoppm) missing.push('pdftoppm');
    if (!tools.tesseract) missing.push('tesseract');
    return {
      success: false,
      code: 'tool_missing',
      error: `OCR requires pdftoppm and tesseract. Missing: ${missing.join(
        ', '
      )}. Install poppler-utils and tesseract-ocr and try again.`,
    };
  }

  let tempDir = options.tempDir;
  if (!tempDir) {
    const osImpl = options.os || os;
    try {
      tempDir = fsImpl.mkdtempSync(path.join(osImpl.tmpdir(), 'pdf-text-tools-'));
    } catch (err) {
      return {
        success: false,
        code: 'temp_error',
        error: `Could not create temp directory: ${err.message}`,
      };
    }
  }

  try {
    const runner = resolveRunner(options);
    const renderPrefix = path.join(tempDir, 'page');
    const render = await invoke(
      runner,
      'pdftoppm',
      ['-r', String(DEFAULT_OCR_DPI), '-png', inputPath, renderPrefix],
      options
    );
    if (render.error) {
      if (isToolMissing(render, 'pdftoppm')) {
        return {
          success: false,
          code: 'tool_missing',
          error: 'pdftoppm is not installed. Install poppler-utils (pdftoppm) and try again.',
        };
      }
      return {
        success: false,
        code: 'ocr_failed',
        error: `pdftoppm failed: ${errorMessage(render, 'pdftoppm failed')}`,
      };
    }

    const images = listPageImages(fsImpl, tempDir);
    if (images.length === 0) {
      return {
        success: false,
        code: 'ocr_failed',
        error: 'pdftoppm produced no page images for this PDF',
      };
    }
    if (images.length > maxPages) {
      return {
        success: false,
        code: 'too_many_pages',
        error: `PDF has ${images.length} pages, which exceeds the OCR limit of ${maxPages}`,
      };
    }

    const pageTexts = [];
    for (let index = 0; index < images.length; index += 1) {
      const imagePath = path.join(tempDir, images[index]);
      const result = await invoke(
        runner,
        'tesseract',
        [imagePath, 'stdout', '-l', language],
        options
      );
      if (result.error) {
        if (isToolMissing(result, 'tesseract')) {
          return {
            success: false,
            code: 'tool_missing',
            error: 'tesseract is not installed. Install tesseract-ocr and try again.',
          };
        }
        return {
          success: false,
          code: 'ocr_failed',
          error: `OCR failed on page ${index + 1}: ${errorMessage(result, 'tesseract failed')}`,
        };
      }
      pageTexts.push(result.stdout);
    }

    const text = pageTexts.join('\f');
    const markdown = buildMarkdownFromText(text, options);
    const response = { success: true, text, markdown, pages: images.length };
    if (outCheck.value !== undefined) {
      const wantsMarkdown = /\.(md|markdown)$/i.test(outCheck.value);
      try {
        fsImpl.writeFileSync(outCheck.value, wantsMarkdown ? markdown : text, 'utf8');
      } catch (err) {
        return {
          success: false,
          code: 'write_failed',
          error: `Could not write output file: ${err.message}`,
        };
      }
      response.outputPath = outCheck.value;
    }
    return response;
  } finally {
    if (!options.keepTemp) {
      try {
        fsImpl.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        /* best-effort cleanup; never mask the OCR result */
      }
    }
  }
}

module.exports = {
  availableTools,
  extractText,
  toMarkdown,
  ocrPdf,
  isPdfFile,
  buildMarkdownFromText,
};

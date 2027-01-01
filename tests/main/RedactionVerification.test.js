/**
 * @jest-environment node
 *
 * Redaction verification report tests — pure verification logic (injected
 * page-info extractor) plus integration through applyAnnotations/redactPdfFile.
 */
const { PDFDocument, StandardFonts, rgb } = require('@cantoo/pdf-lib');
const PdfAnnotations = require('../../src/main/PdfAnnotations');

function item(str, x, y, width = 90, height = 12) {
  return { str, x, y, width, height };
}

describe('PdfAnnotations.verifyRedaction (injected extractor)', () => {
  let fixtureBytes;
  beforeAll(async () => {
    const doc = await PDFDocument.create();
    doc.addPage([600, 800]);
    fixtureBytes = await doc.save();
  });

  const originalInfo = {
    text: 'The secret code is ALPHA-42 please keep it confidential',
    items: [
      item('The', 40, 700, 20),
      item('secret', 62, 700, 40),
      item('code', 104, 700, 30),
      item('is', 136, 700, 12),
      item('ALPHA-42', 40, 685, 70),
      item('please', 40, 660, 40),
      item('keep', 82, 660, 30),
      item('it', 114, 660, 12),
      item('confidential', 128, 660, 70),
    ],
    hasImages: false,
    rotation: 0,
  };

  test('verifies a rasterized page as true redaction', async () => {
    const outputInfo = {
      text: '',
      items: [],
      hasImages: true,
      rotation: 0,
    };
    let call = 0;
    const extract = async (_bytes, _page) => {
      call++;
      return call === 1 ? originalInfo : outputInfo;
    };
    const report = await PdfAnnotations.verifyRedaction({
      inputBytes: fixtureBytes,
      outputBytes: fixtureBytes,
      page: 1,
      x: 35,
      y: 680,
      width: 90,
      height: 25,
      extractPageInfo: extract,
    });
    expect(report.verified).toBe(true);
    expect(report.method).toBe('rasterized');
    expect(report.summary).toContain('TRUE REDACTION VERIFIED');
    expect(report.checks.every((check) => check.status === 'pass')).toBe(true);
    expect(report.removedTokenCount).toBeGreaterThan(0);
    expect(report.leakedTokenCount).toBe(0);
    expect(report.removedTokenHashes.length).toBeGreaterThan(0);
    expect(report.removedTokenHashes[0]).toMatch(/^[a-f0-9]{16}$/);
    // The report must not contain the redacted plaintext token.
    expect(JSON.stringify(report)).not.toContain('ALPHA-42');
  });

  test('reports a cover-only page as not verified with leaked tokens', async () => {
    let call = 0;
    const report = await PdfAnnotations.verifyRedaction({
      inputBytes: fixtureBytes,
      outputBytes: fixtureBytes,
      page: 1,
      x: 35,
      y: 680,
      width: 90,
      height: 25,
      extractPageInfo: async (_bytes, _page) => {
        call++;
        return call === 1 ? originalInfo : originalInfo;
      },
    });
    expect(report.verified).toBe(false);
    expect(report.method).toBe('cover-only');
    expect(report.summary).toContain('VISUAL COVER ONLY');
    expect(report.leakedTokenCount).toBeGreaterThanOrEqual(1);
    expect(report.checks.find((check) => check.id === 'page-rasterized').status).toBe('fail');
    expect(report.checks.find((check) => check.id === 'area-text-removable').status).toBe('fail');
  });

  test('can check a rasterized page whose original had no text but an image', async () => {
    const imageOnlyOriginal = { text: '', items: [], hasImages: true, rotation: 0 };
    const imageOnlyOutput = { text: '', items: [], hasImages: true, rotation: 0 };
    let call = 0;
    const report = await PdfAnnotations.verifyRedaction({
      inputBytes: fixtureBytes,
      outputBytes: fixtureBytes,
      page: 1,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      extractPageInfo: async () => {
        call++;
        return call === 1 ? imageOnlyOriginal : imageOnlyOutput;
      },
    });
    expect(report.verified).toBe(false);
    expect(report.method).toBe('unverified');
    expect(report.summary).toContain('UNVERIFIED');
    expect(report.checks.find((check) => check.id === 'page-rasterized').status).toBe('warn');
  });

  test('reports unknown when the output has neither text nor an image', async () => {
    const outputInfo = { text: '', items: [], hasImages: false, rotation: 0 };
    let call = 0;
    const report = await PdfAnnotations.verifyRedaction({
      inputBytes: fixtureBytes,
      outputBytes: fixtureBytes,
      page: 1,
      x: 35,
      y: 680,
      width: 90,
      height: 25,
      extractPageInfo: async () => {
        call++;
        return call === 1 ? originalInfo : outputInfo;
      },
    });
    expect(report.verified).toBe(false);
    expect(report.method).toBe('unknown');
    expect(report.checks.find((check) => check.id === 'page-rasterized').status).toBe('warn');
  });

  test('is conservative on rotated pages', async () => {
    const rotated = { ...originalInfo, rotation: 90 };
    let call = 0;
    const report = await PdfAnnotations.verifyRedaction({
      inputBytes: fixtureBytes,
      outputBytes: fixtureBytes,
      page: 1,
      // A rect far away from the text still catches text because rotation makes
      // coordinate mapping unreliable and verification treats the page as in-scope.
      x: 500,
      y: 10,
      width: 20,
      height: 20,
      extractPageInfo: async () => {
        call++;
        return call === 1 ? rotated : rotated;
      },
    });
    expect(report.verified).toBe(false);
    expect(report.method).toBe('cover-only');
    expect(report.checks.find((check) => check.id === 'page-rotation').status).toBe('warn');
    expect(report.leakedTokenCount).toBeGreaterThan(0);
  });

  test('returns a failed report instead of throwing when inspection fails', async () => {
    let call = 0;
    const report = await PdfAnnotations.verifyRedaction({
      inputBytes: fixtureBytes,
      outputBytes: fixtureBytes,
      page: 1,
      x: 10,
      y: 10,
      width: 50,
      height: 20,
      extractPageInfo: async () => {
        call++;
        if (call === 2) throw new Error('corrupt output stream');
        return originalInfo;
      },
    });
    expect(report.verified).toBe(false);
    expect(report.method).toBe('unknown');
    expect(report.error).toMatch(/corrupt output stream/);
    expect(report.summary).toContain('VERIFICATION FAILED');
  });

  test('rejects invalid page and rectangle inputs', async () => {
    await expect(
      PdfAnnotations.verifyRedaction({
        inputBytes: fixtureBytes,
        outputBytes: fixtureBytes,
        page: 0,
        x: 0,
        y: 0,
        width: 10,
        height: 10,
      })
    ).rejects.toThrow(/page must be a positive integer/);
    await expect(
      PdfAnnotations.verifyRedaction({
        inputBytes: fixtureBytes,
        outputBytes: fixtureBytes,
        page: 1,
        x: 0,
        y: 0,
        width: 0,
        height: 10,
      })
    ).rejects.toThrow(/width and height greater than 0/);
    await expect(
      PdfAnnotations.verifyRedaction({
        page: 1,
        x: 0,
        y: 0,
        width: 10,
        height: 10,
      })
    ).rejects.toThrow(/Original PDF bytes or inputPath is required/);
  });
});

describe('Redaction verification through file operations', () => {
  async function createSecretPdf() {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([600, 800]);
    page.drawText('SECRET ALPHA CODE', {
      x: 40,
      y: 680,
      size: 18,
      font,
      color: rgb(0, 0, 0),
    });
    page.drawText('Visible footer text', {
      x: 40,
      y: 60,
      size: 12,
      font,
      color: rgb(0, 0, 0),
    });
    return doc.save();
  }

  test('applyAnnotations redact returns a cover-only verification failure when rasterization is disabled', async () => {
    const tmpDir = require('fs').mkdtempSync(
      require('path').join(require('os').tmpdir(), 'pw-verify-')
    );
    try {
      const inputPath = require('path').join(tmpDir, 'in.pdf');
      const outputPath = require('path').join(tmpDir, 'out.pdf');
      require('fs').writeFileSync(inputPath, await createSecretPdf());
      const result = await PdfAnnotations.applyAnnotations({
        action: 'redact',
        inputPath,
        outputPath,
        page: 1,
        x: 35,
        y: 675,
        width: 200,
        height: 30,
        trueRemoval: false,
      });
      expect(result.success).toBe(true);
      expect(result.trueRemoval).toBe(false);
      expect(result.verified).toBe(false);
      expect(result.verification).toBeTruthy();
      expect(result.verification.method).toBe('cover-only');
      expect(result.verification.summary).toMatch(/VISUAL COVER ONLY|NOT VERIFIED/);
      expect(Array.isArray(result.verification.checks)).toBe(true);
    } finally {
      require('fs').rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('redactPdfFile includes the verification report', async () => {
    const tmpDir = require('fs').mkdtempSync(
      require('path').join(require('os').tmpdir(), 'pw-verify-')
    );
    try {
      const inputPath = require('path').join(tmpDir, 'in.pdf');
      const outputPath = require('path').join(tmpDir, 'out.pdf');
      require('fs').writeFileSync(inputPath, await createSecretPdf());
      const result = await PdfAnnotations.redactPdfFile({
        inputPath,
        outputPath,
        page: 1,
        x: 35,
        y: 675,
        width: 200,
        height: 30,
        trueRemoval: false,
      });
      expect(result.success).toBe(true);
      expect(result.verified).toBe(false);
      expect(result.verification).toMatchObject({ verified: false, page: 1 });
      expect(result.verification.generatedAt).toMatch(/\(IST\)$/);
    } finally {
      require('fs').rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

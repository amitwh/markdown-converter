/**
 * @jest-environment node
 *
 * DocumentCompare tests — structured review comparison for Markdown, text,
 * DOCX/Office (injected extractor) and PDF (injected text extractor).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const DocumentCompare = require('../../src/main/DocumentCompare');

function doc(text, overrides = {}) {
  return {
    text,
    kind: 'markdown',
    name: 'doc.md',
    path: '/tmp/doc.md',
    ...overrides,
  };
}

describe('parseBlocks', () => {
  test('parses headings, paragraphs, lists, code fences, tables, blockquotes', () => {
    const blocks = DocumentCompare.parseBlocks(
      [
        '# Title',
        '',
        'First paragraph line one',
        'line two.',
        '',
        '- item one',
        '1. ordered item',
        '',
        '> quoted text',
        '',
        '```js',
        'const x = 1;',
        '```',
        '',
        '| Name | Value |',
        '| --- | --- |',
        '| A | 1 |',
      ].join('\n')
    );
    const kinds = blocks.map((block) => block.kind);
    expect(kinds).toEqual(['heading', 'paragraph', 'list', 'list', 'blockquote', 'code', 'table']);
    expect(blocks[0]).toMatchObject({ level: 1, text: 'Title', startLine: 1 });
    expect(blocks[1].text).toBe('First paragraph line one\nline two.');
    expect(blocks[2].normalized).toContain('li:0:ul:item one');
    expect(blocks[3].normalized).toContain('li:0:ol:ordered item');
    expect(blocks[5].language).toBe('js');
    expect(blocks[6].rows).toEqual([
      ['Name', 'Value'],
      ['A', '1'],
    ]);
  });

  test('treats PDF text as paragraph blocks split on blank lines', () => {
    const blocks = DocumentCompare.parseBlocks('Paragraph one.\n\nParagraph two.', { kind: 'pdf' });
    expect(blocks).toHaveLength(2);
    expect(blocks.map((block) => block.text)).toEqual(['Paragraph one.', 'Paragraph two.']);
  });

  test('parses setext headings and horizontal rules', () => {
    const blocks = DocumentCompare.parseBlocks('Main Title\n==========\n\nText\n\n---');
    expect(blocks[0]).toMatchObject({ kind: 'heading', level: 1, text: 'Main Title' });
    expect(blocks.some((block) => block.kind === 'hr')).toBe(true);
  });
});

describe('compareTexts', () => {
  test('reports identical documents', () => {
    const result = DocumentCompare.compareTexts(
      doc('# Title\n\nSame text.'),
      doc('# Title\n\nSame text.')
    );
    expect(result.identical).toBe(true);
    expect(result.paragraphs).toEqual([]);
    expect(result.headings).toEqual([]);
    expect(result.tables).toEqual([]);
    expect(result.moved).toEqual([]);
    expect(result.sectionsMoved).toEqual([]);
    expect(result.summary.totalChanges).toBe(0);
  });

  test('detects changed, added and removed paragraphs', () => {
    const result = DocumentCompare.compareTexts(
      doc('Alpha paragraph.\n\nBeta paragraph.\n\nGamma paragraph.'),
      doc('Alpha paragraph.\n\nBeta paragraph revised.\n\nEpsilon text.')
    );
    expect(result.identical).toBe(false);
    const types = result.paragraphs.map((entry) => entry.type);
    expect(types.filter((type) => type === 'changed')).toHaveLength(1);
    expect(types.filter((type) => type === 'added')).toHaveLength(1);
    expect(types.filter((type) => type === 'removed')).toHaveLength(1);
    const changed = result.paragraphs.find((entry) => entry.type === 'changed');
    expect(changed.oldText).toBe('Beta paragraph.');
    expect(changed.newText).toBe('Beta paragraph revised.');
    expect(result.summary.paragraphs).toMatchObject({ added: 1, removed: 1, changed: 1 });
    expect(result.metadataChanges.some((entry) => entry.label === 'Words')).toBe(true);
  });

  test('detects heading additions, removals and changes', () => {
    const result = DocumentCompare.compareTexts(
      doc('# Report\n\n## Old Section\n\nBody.\n\n## Renamed\n\nText.'),
      doc(
        '# Report\n\n## Old Section\n\nBody.\n\n## Renamed Again\n\nText.\n\n## New Section\n\nMore.'
      )
    );
    const headingTypes = result.headings.map(
      (entry) => `${entry.type}:${entry.oldText || entry.newText}`
    );
    expect(headingTypes).toContain('changed:Renamed');
    expect(headingTypes).toContain('added:New Section');
    expect(result.summary.headings).toMatchObject({ added: 1, removed: 0, changed: 1 });
  });

  test('detects a block moved without counting it as an edit', () => {
    const result = DocumentCompare.compareTexts(
      doc('First paragraph.\n\nSecond paragraph.\n\nThird paragraph.'),
      doc('Second paragraph.\n\nFirst paragraph.\n\nThird paragraph.')
    );
    expect(result.moved).toHaveLength(1);
    expect(result.moved[0]).toMatchObject({ type: 'moved', kind: 'paragraph' });
    expect(['First paragraph.', 'Second paragraph.']).toContain(result.moved[0].text);
    expect(result.summary.paragraphs.moved).toBe(1);
    expect(result.summary.paragraphs.changed).toBe(0);
    expect(result.summary.paragraphs.added).toBe(0);
    expect(result.summary.paragraphs.removed).toBe(0);
  });

  test('detects moved top-level sections separately from edits', () => {
    const sectionA = '## Alpha\n\nAlpha body text.';
    const sectionB = '## Beta\n\nBeta body text.';
    const sectionC = '## Gamma\n\nGamma body text.';
    const result = DocumentCompare.compareTexts(
      doc(`${sectionA}\n\n${sectionB}\n\n${sectionC}`),
      doc(`${sectionB}\n\n${sectionC}\n\n${sectionA}`)
    );
    expect(result.sectionsMoved.length).toBeGreaterThanOrEqual(1);
    const movedHeadings = result.sectionsMoved.map((entry) => entry.heading);
    expect(movedHeadings).toContain('Alpha');
  });

  test('compares table rows and cells, counting cell changes', () => {
    const oldTable =
      '| Item | Qty | Rate |\n| --- | --- | --- |\n| Cement | 10 | 400 |\n| Sand | 5 | 600 |';
    const newTable =
      '| Item | Qty | Rate |\n| --- | --- | --- |\n| Cement | 12 | 400 |\n| Sand | 5 | 650 |\n| Gravel | 3 | 500 |';
    const result = DocumentCompare.compareTexts(doc(oldTable), doc(newTable));
    expect(result.tables).toHaveLength(1);
    const tableChange = result.tables[0];
    expect(tableChange.type).toBe('changed');
    expect(tableChange.cellChanges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 2, column: 2, oldCell: '10', newCell: '12' }),
        expect.objectContaining({ row: 3, column: 3, oldCell: '600', newCell: '650' }),
      ])
    );
    expect(tableChange.rowsAdded).toBe(1);
    expect(result.summary.tables.cellsChanged).toBe(2);
  });

  test('compares PDF page counts as metadata', () => {
    const result = DocumentCompare.compareTexts(
      doc('Page one text.', { kind: 'pdf', name: 'a.pdf', pages: 2 }),
      doc('Page one text changed.', { kind: 'pdf', name: 'b.pdf', pages: 3 })
    );
    expect(result.metadataChanges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Page count', oldValue: '2', newValue: '3' }),
      ])
    );
    expect(result.files.a.pages).toBe(2);
    expect(result.files.b.pages).toBe(3);
  });

  test('merges accepted and rejected changes into a revised Markdown document', () => {
    const a = '# Report\n\nKeep this.\n\nChange me now.\n\nRemove me.\n';
    const b = '# Report\n\nKeep this.\n\nChange me please.\n\nIntroduce fresh paragraph.\n';
    const base = DocumentCompare.compareTexts(doc(a), doc(b));
    const changed = base.paragraphs.find((entry) => entry.type === 'changed');
    const added = base.paragraphs.find((entry) => entry.type === 'added');
    const removed = base.paragraphs.find((entry) => entry.type === 'removed');

    const rejected = DocumentCompare.compareTexts(doc(a), doc(b), { decisions: {} });
    expect(rejected.mergedMarkdown).toBe(a);

    const accepted = DocumentCompare.compareTexts(doc(a), doc(b), {
      decisions: { [changed.id]: 'accept', [added.id]: 'accept', [removed.id]: 'accept' },
    });
    expect(accepted.mergedMarkdown).toContain('Change me please.');
    expect(accepted.mergedMarkdown).toContain('Introduce fresh paragraph.');
    expect(accepted.mergedMarkdown).not.toContain('Remove me.');
    expect(accepted.mergedMarkdown).not.toContain('Change me now.');

    const partial = DocumentCompare.compareTexts(doc(a), doc(b), {
      decisions: { [changed.id]: 'accept', [removed.id]: 'reject' },
    });
    expect(partial.mergedMarkdown).toContain('Change me please.');
    expect(partial.mergedMarkdown).toContain('Remove me.');
    expect(partial.mergedMarkdown).not.toContain('Introduce fresh paragraph.');
  });

  test('moves accepted moved blocks and keeps rejected ones in place', () => {
    const a = 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n';
    const b = 'Second paragraph.\n\nFirst paragraph.\n\nThird paragraph.\n';
    const base = DocumentCompare.compareTexts(doc(a), doc(b));
    const moved = base.moved[0];
    const accepted = DocumentCompare.compareTexts(doc(a), doc(b), {
      decisions: { [moved.id]: 'accept' },
    });
    expect(accepted.mergedMarkdown.indexOf('Second paragraph.')).toBeLessThan(
      accepted.mergedMarkdown.indexOf('First paragraph.')
    );
    const rejected = DocumentCompare.compareTexts(doc(a), doc(b), { decisions: {} });
    expect(rejected.mergedMarkdown.indexOf('First paragraph.')).toBeLessThan(
      rejected.mergedMarkdown.indexOf('Second paragraph.')
    );
  });
});

describe('buildReviewReport', () => {
  test('builds a Markdown report with summary, changes and decisions', () => {
    const result = DocumentCompare.compareTexts(
      doc('# Title\n\nOld paragraph.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |'),
      doc('# Title\n\nNew paragraph.\n\n| A | B |\n| --- | --- |\n| 1 | 3 |')
    );
    const changed = result.paragraphs[0];
    const report = DocumentCompare.buildReviewReport(result, { [changed.id]: 'accept' });
    expect(report).toContain('# Document Review Report');
    expect(report).toContain('## Summary');
    expect(report).toContain('## Paragraph changes');
    expect(report).toContain('## Table changes');
    expect(report).toContain('## Review decisions');
    expect(report).toContain('Accepted');
    expect(report).toContain('Old paragraph.');
    expect(report).toContain('New paragraph.');
    expect(report).toContain('| 2 | 2 | `2` | `3` |');
  });

  test('truncates long snippets and notes large approximate comparisons', () => {
    const longText = 'word '.repeat(400);
    const result = DocumentCompare.compareTexts(doc(longText), doc(`${longText} extra`));
    result.approximate = true;
    result.truncated = true;
    const report = DocumentCompare.buildReviewReport(result);
    expect(report).toContain('truncated');
    expect(report).toContain('approximate matching strategy');
    expect(report).toContain('comparison block limit');
  });

  test('reports identical documents clearly', () => {
    const result = DocumentCompare.compareTexts(doc('Same.'), doc('Same.'));
    const report = DocumentCompare.buildReviewReport(result);
    expect(report).toContain('No differences detected');
    expect(report).toContain('No differences were found');
  });
});

describe('extractDocument and compareDocuments', () => {
  let tmpDir;
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-compare-'));
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('reads Markdown and text files directly', async () => {
    const a = path.join(tmpDir, 'a.md');
    const b = path.join(tmpDir, 'b.txt');
    fs.writeFileSync(a, '# A\n\nText.');
    fs.writeFileSync(b, 'Plain text.');
    const md = await DocumentCompare.extractDocument(a);
    expect(md).toMatchObject({ kind: 'markdown', name: 'a.md', text: '# A\n\nText.' });
    const txt = await DocumentCompare.extractDocument(b);
    expect(txt.kind).toBe('text');
  });

  test('uses injected Office and PDF extractors', async () => {
    const docxPath = path.join(tmpDir, 'report.docx');
    const pdfPath = path.join(tmpDir, 'report.pdf');
    fs.writeFileSync(docxPath, 'placeholder');
    fs.writeFileSync(pdfPath, 'placeholder');
    const officeToMarkdown = jest.fn().mockResolvedValue({
      success: true,
      markdown: '# DOCX Title\n\nDOCX body.',
    });
    const pdfExtractText = jest.fn().mockResolvedValue({ success: true, text: 'PDF body text.' });
    const getPdfPageCount = jest.fn().mockResolvedValue(4);

    const docx = await DocumentCompare.extractDocument(docxPath, { officeToMarkdown });
    expect(docx.kind).toBe('docx');
    expect(docx.text).toContain('DOCX body.');
    expect(officeToMarkdown).toHaveBeenCalledWith(docxPath);

    const pdf = await DocumentCompare.extractDocument(pdfPath, {
      pdfExtractText,
      getPdfPageCount,
    });
    expect(pdf.kind).toBe('pdf');
    expect(pdf.pages).toBe(4);
    expect(pdfExtractText).toHaveBeenCalledWith({ inputPath: pdfPath, preserveLines: true });
  });

  test('compares a DOCX against a PDF end to end with injected extractors', async () => {
    const docxPath = path.join(tmpDir, 'old.docx');
    const pdfPath = path.join(tmpDir, 'new.pdf');
    fs.writeFileSync(docxPath, 'x');
    fs.writeFileSync(pdfPath, 'y');
    const result = await DocumentCompare.compareDocuments(docxPath, pdfPath, {
      officeToMarkdown: async () => ({ success: true, markdown: 'Same paragraph.' }),
      pdfExtractText: async () => ({ success: true, text: 'Same paragraph.' }),
      getPdfPageCount: async () => 1,
    });
    expect(result.success).toBe(true);
    expect(result.paragraphs).toHaveLength(0);
    expect(result.metadataChanges.some((entry) => entry.label === 'Format')).toBe(true);
  });

  test('rejects unsupported formats, missing files and oversized files', async () => {
    const unknown = path.join(tmpDir, 'file.xyz');
    fs.writeFileSync(unknown, 'abc');
    await expect(DocumentCompare.extractDocument(unknown)).rejects.toThrow(/Unsupported format/);
    await expect(DocumentCompare.extractDocument(path.join(tmpDir, 'missing.md'))).rejects.toThrow(
      /File not found/
    );
    const big = path.join(tmpDir, 'big.md');
    fs.writeFileSync(big, 'x'.repeat(200));
    await expect(DocumentCompare.extractDocument(big, { maxBytes: 50 })).rejects.toThrow(/larger/);
  });

  test('fails loudly when extraction dependencies are missing or fail', async () => {
    const docxPath = path.join(tmpDir, 'a.docx');
    const pdfPath = path.join(tmpDir, 'a.pdf');
    fs.writeFileSync(docxPath, 'x');
    fs.writeFileSync(pdfPath, 'y');
    await expect(DocumentCompare.extractDocument(docxPath)).rejects.toThrow(/Office extraction/);
    await expect(DocumentCompare.extractDocument(pdfPath)).rejects.toThrow(/PDF text extraction/);
    await expect(
      DocumentCompare.extractDocument(docxPath, {
        officeToMarkdown: async () => ({ success: false, error: 'bad zip' }),
      })
    ).rejects.toThrow(/bad zip/);
  });
});

/**
 * @jest-environment node
 *
 * ExportThemes tests: LaTeX header generation (content + injection safety)
 * and DOCX styles.xml patching against a minimal pandoc-style fixture.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const PizZip = require('pizzip');
const {
  THEMES,
  getTheme,
  listThemes,
  buildLatexThemeHeader,
  applyDocxTheme,
  buildHtmlThemeCss,
} = require('../../src/main/ExportThemes');

// Minimal pandoc-like word/styles.xml: heading + hyperlink styles + docDefaults
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:rPr><w:b/><w:color w:val="2E74B5"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Title">
    <w:name w:val="Title"/>
    <w:rPr><w:b/></w:rPr>
  </w:style>
  <w:style w:type="character" w:styleId="Hyperlink">
    <w:name w:val="Hyperlink"/>
    <w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr>
  </w:style>
</w:styles>`;

function writeDocxFixture(filePath) {
  const zip = new PizZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
  );
  zip.file('word/styles.xml', STYLES_XML);
  zip.file('word/document.xml', '<w:document/>');
  fs.writeFileSync(filePath, zip.generate({ type: 'nodebuffer' }));
}

function readStyles(filePath) {
  return new PizZip(fs.readFileSync(filePath)).file('word/styles.xml').asText();
}

describe('ExportThemes', () => {
  describe('definitions', () => {
    it('lists themes with labels in a stable order, default first', () => {
      const list = listThemes();
      expect(list[0].id).toBe('default');
      expect(list.map((t) => t.id)).toEqual(Object.keys(THEMES));
      expect(list.every((t) => t.label && t.description)).toBe(true);
    });

    it('falls back to default for unknown ids', () => {
      expect(getTheme('nope').id).toBeUndefined(); // default theme has no id field
      expect(getTheme('nope').label).toBe('ConcreteInfo (Brand)');
      expect(getTheme('modern').label).toBe('Modern');
    });

    it('uses the ConcreteInfo brand theme for default', () => {
      expect(THEMES.default.pdf.brand).toBe(true);
      expect(THEMES.default.docx).toBeNull();
    });
  });

  describe('buildLatexThemeHeader', () => {
    it('returns the brand header for default and unknown ids', () => {
      for (const id of ['default', 'unknown-id']) {
        const tex = buildLatexThemeHeader(id);
        expect(tex).not.toBeNull();
        expect(tex).toContain('\\definecolor{mcthemeheading1}{HTML}{1C1917}');
        expect(tex).toContain('\\definecolor{mcthemeheading2}{HTML}{C93A18}');
        expect(tex).toContain('\\definecolor{mcthemeheading3}{HTML}{1C1917}');
        expect(tex).toContain('\\definecolor{mcthemelink}{HTML}{0E9FD8}');
        expect(tex).toContain('\\definecolor{mcthemerule}{HTML}{E5461F}');
        expect(tex).toContain('helvet');
        expect(tex).toContain('\\titleformat{\\section}');
        expect(tex).not.toContain('fancyhdr');
      }
    });

    it('adds the brand footer when requested', () => {
      const tex = buildLatexThemeHeader('default', {
        brandFooter: true,
        date: new Date('2026-12-31T19:00:00Z'),
      });
      expect(tex).toContain('fancyhdr');
      expect(tex).toContain('\\lfoot{ConcreteInfo}');
      expect(tex).toContain('\\cfoot{01/01/2027 (IST)}');
      expect(tex).toContain('\\rfoot{Page \\thepage{} of \\pageref{LastPage}}');
    });

    it('omits the brand footer for non-brand themes even when requested', () => {
      const tex = buildLatexThemeHeader('modern', { brandFooter: true });
      expect(tex).not.toContain('fancyhdr');
    });

    it('emits xcolor, heading color, and titlesec formatting', () => {
      const tex = buildLatexThemeHeader('modern');
      expect(tex).toContain('\\usepackage{xcolor}');
      // \definecolor{mcthemeheading}{HTML}{1E4FD8}
      expect(tex).toContain('\\definecolor{mcthemeheading}{HTML}{1E4FD8}');
      expect(tex).toContain('\\definecolor{mcthemelink}{HTML}{0E7490}');
      expect(tex).toContain('\\titleformat{\\section}');
      // modern = sans headings
      expect(tex).toContain('helvet');
    });

    it('omits section rules and helvet for themes that decline them', () => {
      const tex = buildLatexThemeHeader('minimal');
      expect(tex).not.toContain('helvet');
      expect(tex).not.toContain('titlerule');
    });

    it('only inlines hex literals (no user input reaches LaTeX)', () => {
      for (const id of Object.keys(THEMES)) {
        const tex = buildLatexThemeHeader(id);
        if (!tex) continue;
        // Every color is the {HTML}{HEXHEXHEX} literal form
        const colors = tex.match(/\{HTML\}\{([^}]*)\}/g) || [];
        expect(colors.length).toBeGreaterThan(0);
        for (const c of colors) {
          expect(c).toMatch(/^\{HTML\}\{[A-F0-9]{6}\}$/);
        }
      }
    });
  });

  describe('HTML theme CSS', () => {
    it('returns no override CSS for the default brand theme or unknown ids', () => {
      expect(buildHtmlThemeCss('default')).toBe('');
      expect(buildHtmlThemeCss('does-not-exist')).toBe('');
    });

    it('generates colour, font, dark-mode and print rules for non-default themes', () => {
      const modern = buildHtmlThemeCss('modern');
      expect(modern).toContain('/* Export theme: Modern */');
      expect(modern).toContain('color: #1E4FD8');
      expect(modern).toContain('a {\n  color: #0E7490;\n}');
      expect(modern).toContain('border-bottom: 1px solid #C7D2FE');
      expect(modern).toContain("'Calibri'");
      expect(modern).toContain('@media (prefers-color-scheme: dark)');
      expect(modern).toContain('@media print');

      const classic = buildHtmlThemeCss('classic');
      expect(classic).toContain("'Cambria', Georgia, 'Times New Roman', serif");
      expect(classic).toContain('color: #1F3A5F');

      const minimal = buildHtmlThemeCss('minimal');
      expect(minimal).toContain('border-bottom: 0;');
    });

    it('never emits markup characters or unsafe CSS from theme definitions', () => {
      for (const theme of listThemes()) {
        const css = buildHtmlThemeCss(theme.id);
        expect(css).not.toContain('<');
        expect(css).not.toContain('>');
      }
    });
  });

  describe('applyDocxTheme', () => {
    let tmpDir, docxPath;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'theme_'));
      docxPath = path.join(tmpDir, 'doc.docx');
      writeDocxFixture(docxPath);
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });

    it('is a no-op returning false for the default theme', () => {
      expect(applyDocxTheme(docxPath, 'default')).toBe(false);
      expect(readStyles(docxPath)).toBe(STYLES_XML);
    });

    it('recolors headings, swaps heading font, and recolors hyperlinks', () => {
      const applied = applyDocxTheme(docxPath, 'modern');
      expect(applied).toBe(true);

      const xml = readStyles(docxPath);
      // Heading color + font injected
      expect(xml).toContain('<w:color w:val="1E4FD8"/>');
      expect(xml).toContain('w:ascii="Calibri"');
      // Heading2's old color is replaced, not duplicated
      expect(xml).not.toContain('2E74B5');
      const h1 = /w:styleId="Heading1"[\s\S]*?<\/w:style>/.exec(xml)[0];
      expect(h1.match(/<w:color/g)).toHaveLength(1);
      // Hyperlink recolored
      expect(xml).not.toContain('0563C1');
      expect(xml).toContain('<w:color w:val="0E7490"/>');
      // Body font lands in docDefaults
      expect(xml).toMatch(/<w:rPrDefault>\s*<w:rPr><w:rFonts w:ascii="Calibri"/);
    });

    it('preserves unrelated style content', () => {
      applyDocxTheme(docxPath, 'classic');
      const xml = readStyles(docxPath);
      expect(xml).toContain('<w:sz w:val="32"/>');
      expect(xml).toContain('<w:u w:val="single"/>');
      expect(xml).toContain('<w:outlineLvl w:val="0"/>');
    });

    it('tolerates styles.xml without an rPr block in a style', () => {
      // Title style in the fixture has rPr; craft one without it
      const bare = STYLES_XML.replace(
        /(<w:style w:type="paragraph" w:styleId="Title">\s*<w:name w:val="Title"\/>)\s*<w:rPr><w:b\/><\/w:rPr>/,
        '$1'
      );
      const zip = new PizZip();
      zip.file('[Content_Types].xml', '<Types/>');
      zip.file('word/styles.xml', bare);
      fs.writeFileSync(docxPath, zip.generate({ type: 'nodebuffer' }));

      expect(applyDocxTheme(docxPath, 'sepia')).toBe(true);
      const xml = readStyles(docxPath);
      const title = /w:styleId="Title"[\s\S]*?<\/w:style>/.exec(xml)[0];
      expect(title).toContain('<w:color w:val="7C4A21"/>');
    });

    it('returns false when styles.xml is missing', () => {
      const zip = new PizZip();
      zip.file('[Content_Types].xml', '<Types/>');
      fs.writeFileSync(docxPath, zip.generate({ type: 'nodebuffer' }));
      expect(applyDocxTheme(docxPath, 'modern')).toBe(false);
    });
  });
});

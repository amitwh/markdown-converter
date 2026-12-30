/**
 * @jest-environment node
 */
const PizZip = require('pizzip');
const DocxTheme = require('../../src/main/DocxTheme');

const {
  DEFAULT_THEME,
  parseThemeXml,
  parseStylesXml,
  resolveDocxTheme,
  resolveDefaultTheme,
  resolveMonospaceFamily,
  getSystemMonospaceFallback,
  SYSTEM_MONOSPACE_FALLBACKS,
  summarizeTheme,
  normalizeHexColor,
  isMonospaceFont,
  relativeLuminance,
  isDarkColor,
  lightenColor,
  contrastTextColor,
  mapThemeColor,
} = DocxTheme;

const THEME_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Custom">
  <a:themeElements>
    <a:clrScheme name="Custom">
      <a:dk1><a:sysClr val="windowText" lastClr="1A1A1A"/></a:dk1>
      <a:lt1><a:srgbClr val="#FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="222222"/></a:dk2>
      <a:lt2><a:srgbClr val="ECEFF3"/></a:lt2>
      <a:accent1><a:srgbClr val="1F4E79"/></a:accent1>
      <a:accent2><a:srgbClr val="2E75B6"/></a:accent2>
      <a:accent3><a:srgbClr val="70AD47"/></a:accent3>
      <a:accent4><a:srgbClr val="FFC000"/></a:accent4>
      <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
      <a:accent6><a:srgbClr val="ED7D31"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Custom">
      <a:majorFont><a:latin typeface="Georgia"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>`;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>
        <w:color w:val="262626"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:rPr><w:color w:val="1F4E79"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:customStyle="1" w:styleId="Code">
    <w:name w:val="Code"/>
    <w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F0F0F0"/></w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono"/>
      <w:color w:val="222222"/>
      <w:sz w:val="18"/>
    </w:rPr>
  </w:style>
  <w:style w:type="table" w:styleId="TableGrid">
    <w:name w:val="Table Grid"/>
    <w:tblPr>
      <w:tblBorders>
        <w:top w:val="single" w:sz="4" w:space="0" w:color="2E75B6"/>
        <w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/>
      </w:tblBorders>
    </w:tblPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ThemedAccent">
    <w:name w:val="Themed Accent"/>
    <w:rPr><w:color w:val="auto" w:themeColor="accent1"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ThemedText1">
    <w:name w:val="Themed Text1"/>
    <w:rPr><w:color w:themeColor="text1"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ThemedBackground1">
    <w:name w:val="Themed Background1"/>
    <w:rPr><w:color w:themeColor="background1"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ExplicitWithTheme">
    <w:name w:val="Explicit With Theme"/>
    <w:rPr><w:color w:val="123456" w:themeColor="accent1"/></w:rPr>
  </w:style>
</w:styles>`;

function makeZip(parts) {
  const zip = new PizZip();
  for (const [name, content] of Object.entries(parts)) {
    zip.file(name, content);
  }
  return zip;
}

describe('DocxTheme.DEFAULT_THEME', () => {
  test('preserves the exporter hardcoded values exactly', () => {
    expect(DEFAULT_THEME).toEqual({
      source: 'default',
      accentColor: 'F58220',
      tableBorderColor: 'F58220',
      tableBodyFillColor: 'FFFFFF',
      headerTextColor: 'FFFFFF',
      codeShading: 'F5F5F5',
      codeFont: 'JetBrains Mono',
      asciiFont: 'JetBrains Mono',
      inlineCodeFont: 'JetBrains Mono',
      codeTextColor: null,
      arrowColor: 'FF0000',
      colors: {},
      fonts: {},
    });
  });
});

describe('DocxTheme.parseThemeXml', () => {
  test('parses srgbClr and sysClr lastClr colours, normalising case and #', () => {
    const { colors } = parseThemeXml(THEME_XML);
    expect(colors).toEqual({
      dk1: '1A1A1A',
      lt1: 'FFFFFF',
      dk2: '222222',
      lt2: 'ECEFF3',
      accent1: '1F4E79',
      accent2: '2E75B6',
      accent3: '70AD47',
      accent4: 'FFC000',
      accent5: '5B9BD5',
      accent6: 'ED7D31',
      hlink: '0563C1',
      folHlink: '954F72',
    });
  });

  test('parses major and minor latin typefaces', () => {
    expect(parseThemeXml(THEME_XML).fonts).toEqual({
      major: 'Georgia',
      minor: 'Calibri',
    });
  });

  test('tolerates missing or garbage XML and empty elements', () => {
    expect(parseThemeXml(null)).toEqual({ colors: {}, fonts: {} });
    expect(parseThemeXml('')).toEqual({ colors: {}, fonts: {} });
    expect(parseThemeXml('<not-xml')).toEqual({ colors: {}, fonts: {} });
    expect(
      parseThemeXml(
        '<a:theme><a:clrScheme><a:accent1><a:srgbClr val="nope"/></a:accent1></a:clrScheme></a:theme>'
      )
    ).toEqual({ colors: {}, fonts: {} });
    expect(
      parseThemeXml('<a:theme><a:themeElements><a:fontScheme><a:majorFont><a:latin typeface=""/></a:majorFont></a:fontScheme></a:themeElements></a:theme>')
        .fonts
    ).toEqual({});
  });
});

describe('DocxTheme.parseStylesXml', () => {
  const colors = parseThemeXml(THEME_XML).colors;

  test('extracts docDefaults, Heading1, code style and TableGrid border', () => {
    const info = parseStylesXml(STYLES_XML, colors);
    expect(info.docDefaults).toEqual({ font: 'Calibri', color: '262626' });
    expect(info.styles.Heading1.color).toBe('1F4E79');
    expect(info.codeStyle).toEqual({
      styleId: 'Code',
      name: 'Code',
      font: 'JetBrains Mono',
      color: '222222',
      shading: 'F0F0F0',
      size: 18,
    });
    expect(info.monospaceFont).toBe('JetBrains Mono');
    expect(info.heading1Color).toBe('1F4E79');
    expect(info.tableGridBorderColor).toBe('2E75B6');
  });

  test('maps w:themeColor aliases to theme colours, explicit hex wins', () => {
    const info = parseStylesXml(STYLES_XML, colors);
    expect(info.styles.ThemedAccent.color).toBe('1F4E79');
    expect(info.styles.ThemedText1.color).toBe('1A1A1A');
    expect(info.styles.ThemedBackground1.color).toBe('FFFFFF');
    expect(info.styles.ExplicitWithTheme.color).toBe('123456');
  });

  test('detects Word built-in preformatted styles and their monospace font', () => {
    const xml = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="HTMLPreformatted">
        <w:name w:val="HTML Preformatted"/>
        <w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr>
      </w:style>
    </w:styles>`;
    const info = parseStylesXml(xml, {});
    expect(info.codeStyle.styleId).toBe('HTMLPreformatted');
    expect(info.codeStyle.font).toBe('Courier New');
    expect(info.monospaceFont).toBe('Courier New');
  });

  test('ignores code-like style names without font, colour or shading', () => {
    const xml = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="Code">
        <w:name w:val="Code"/>
      </w:style>
    </w:styles>`;
    expect(parseStylesXml(xml, {}).codeStyle).toBeNull();
  });

  test('returns empty defaults for garbage or empty input', () => {
    expect(parseStylesXml(null, colors)).toEqual({
      docDefaults: { font: null, color: null },
      styles: {},
      codeStyle: null,
      monospaceFont: null,
      heading1Color: null,
      tableGridBorderColor: null,
    });
    expect(parseStylesXml('not xml at all', colors).styles).toEqual({});
  });
});

describe('DocxTheme.resolveDocxTheme', () => {
  test('resolves a full theme + styles template', () => {
    const zip = makeZip({
      'word/theme/theme1.xml': THEME_XML,
      'word/styles.xml': STYLES_XML,
    });
    const theme = resolveDocxTheme(zip);

    expect(theme).toMatchObject({
      source: 'template',
      accentColor: '1F4E79',
      tableBorderColor: '2E75B6',
      tableBodyFillColor: 'FFFFFF',
      headerTextColor: 'FFFFFF',
      codeShading: 'F0F0F0',
      codeTextColor: '222222',
      codeFont: 'JetBrains Mono',
      inlineCodeFont: 'JetBrains Mono',
      asciiFont: 'JetBrains Mono',
      arrowColor: '1F4E79',
    });
    expect(theme.colors.accent1).toBe('1F4E79');
    expect(theme.colors.dk1).toBe('1A1A1A');
    expect(theme.fonts).toEqual({ major: 'Georgia', minor: 'Calibri' });
  });

  test('falls back to the first word/theme/*.xml part when theme1.xml is absent', () => {
    const zip = makeZip({
      'word/theme/theme2.xml': THEME_XML,
      'word/styles.xml': STYLES_XML,
    });
    expect(resolveDocxTheme(zip).accentColor).toBe('1F4E79');
  });

  test('accepts a minimal PizZip-like object', () => {
    const parts = {
      'word/theme/theme1.xml': THEME_XML,
      'word/styles.xml': STYLES_XML,
    };
    const zipLike = {
      file: (name) => (parts[name] ? { asText: () => parts[name] } : null),
    };
    expect(resolveDocxTheme(zipLike).codeFont).toBe('JetBrains Mono');
  });

  test('uses dark header text when the accent colour is light', () => {
    const lightTheme = THEME_XML.replace('<a:accent1><a:srgbClr val="1F4E79"/></a:accent1>', '<a:accent1><a:srgbClr val="FFD966"/></a:accent1>');
    const zip = makeZip({ 'word/theme/theme1.xml': lightTheme });
    const theme = resolveDocxTheme(zip);

    expect(theme.source).toBe('template');
    expect(theme.accentColor).toBe('FFD966');
    expect(theme.headerTextColor).toBe('1A1A1A');
    expect(theme.codeFont).toBe('JetBrains Mono');
    expect(theme.asciiFont).toBe('JetBrains Mono');
    expect(theme.arrowColor).toBe('FFD966');
    expect(theme.codeShading).toBe('ECEFF3');
  });

  test('skips a dark lt2 and lightens the accent for code shading', () => {
    const darkLt2Theme = THEME_XML.replace(
      '<a:lt2><a:srgbClr val="ECEFF3"/></a:lt2>',
      '<a:lt2><a:srgbClr val="1A1A1A"/></a:lt2>'
    );
    const styles = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="Code">
        <w:name w:val="Code"/>
        <w:rPr><w:rFonts w:ascii="JetBrains Mono"/></w:rPr>
      </w:style>
    </w:styles>`;
    const theme = resolveDocxTheme(
      makeZip({ 'word/theme/theme1.xml': darkLt2Theme, 'word/styles.xml': styles })
    );

    expect(theme.codeShading).toBe(lightenColor('1F4E79', 0.88));
    expect(theme.codeShading).toBe('E4EAEF');
    expect(isDarkColor(theme.codeShading)).toBe(false);
    expect(theme.codeTextColor).toBeNull();
  });

  test('uses contrast text when the code shading itself is dark', () => {
    const styles = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="Code">
        <w:name w:val="Code"/>
        <w:pPr><w:shd w:val="clear" w:color="auto" w:fill="1A1A1A"/></w:pPr>
        <w:rPr><w:rFonts w:ascii="JetBrains Mono"/></w:rPr>
      </w:style>
    </w:styles>`;
    const theme = resolveDocxTheme(
      makeZip({ 'word/theme/theme1.xml': THEME_XML, 'word/styles.xml': styles })
    );
    expect(theme.codeShading).toBe('1A1A1A');
    expect(theme.codeTextColor).toBe('FFFFFF');
  });

  test('uses a light lt2 as code shading and lt1 as table body fill when light', () => {
    const softLt1 = THEME_XML.replace(
      '<a:lt1><a:srgbClr val="#FFFFFF"/></a:lt1>',
      '<a:lt1><a:srgbClr val="F7F9FB"/></a:lt1>'
    );
    const styles = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
    </w:styles>`;
    const theme = resolveDocxTheme(
      makeZip({ 'word/theme/theme1.xml': softLt1, 'word/styles.xml': styles })
    );
    expect(theme.tableBodyFillColor).toBe('F7F9FB');
    expect(theme.codeShading).toBe('ECEFF3');
  });

  test('resolves a template with styles only (no theme)', () => {
    const styles = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:docDefaults><w:rPrDefault><w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>
      </w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="Heading1">
        <w:name w:val="heading 1"/>
        <w:rPr><w:color w:val="1F4E79"/></w:rPr>
      </w:style>
      <w:style w:type="paragraph" w:styleId="Code">
        <w:name w:val="Code"/>
        <w:rPr><w:rFonts w:ascii="JetBrains Mono"/><w:color w:val="333333"/></w:rPr>
      </w:style>
    </w:styles>`;
    const theme = resolveDocxTheme(makeZip({ 'word/styles.xml': styles }));

    expect(theme.source).toBe('template');
    expect(theme.accentColor).toBe('1F4E79');
    expect(theme.tableBorderColor).toBe('1F4E79');
    expect(theme.headerTextColor).toBe('FFFFFF');
    expect(theme.codeShading).toBe('E4EAEF');
    expect(theme.codeTextColor).toBe('333333');
    expect(theme.codeFont).toBe('JetBrains Mono');
    expect(theme.asciiFont).toBe('JetBrains Mono');
    expect(theme.arrowColor).toBe('1F4E79');
    expect(theme.colors).toEqual({});
    expect(theme.fonts).toEqual({});
  });

  test('uses the active monospace family when styles have no code style', () => {
    const styles = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:docDefaults><w:rPrDefault><w:rPr>
        <w:rFonts w:ascii="Lato" w:hAnsi="Lato"/>
      </w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
    </w:styles>`;
    const theme = resolveDocxTheme(makeZip({ 'word/styles.xml': styles }));
    expect(theme.codeFont).toBe('JetBrains Mono');
    expect(theme.inlineCodeFont).toBe('JetBrains Mono');
    expect(theme.asciiFont).toBe('JetBrains Mono');
    // No accent/heading colour → historical accent preserved.
    expect(theme.accentColor).toBe('F58220');
    expect(theme.arrowColor).toBe('F58220');
  });

  test('uses the active monospace family even when template code style is proportional', () => {
    const styles = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="Code">
        <w:name w:val="Code"/>
        <w:rPr><w:rFonts w:ascii="Arial"/></w:rPr>
      </w:style>
      <w:style w:type="paragraph" w:styleId="Terminal">
        <w:name w:val="Terminal"/>
        <w:rPr><w:rFonts w:ascii="DejaVu Sans Mono"/></w:rPr>
      </w:style>
    </w:styles>`;
    const theme = resolveDocxTheme(makeZip({ 'word/styles.xml': styles }));
    expect(theme.codeFont).toBe('JetBrains Mono');
    expect(theme.inlineCodeFont).toBe('JetBrains Mono');
    expect(theme.asciiFont).toBe('JetBrains Mono');
  });

  test('returns DEFAULT_THEME exactly for missing, empty or garbage files', () => {
    expect(resolveDocxTheme(null)).toEqual(DEFAULT_THEME);
    expect(resolveDocxTheme(undefined)).toEqual(DEFAULT_THEME);
    expect(resolveDocxTheme(makeZip({}))).toEqual(DEFAULT_THEME);
    expect(
      resolveDocxTheme(
        makeZip({
          'word/theme/theme1.xml': 'not xml',
          'word/styles.xml': 'also not xml',
        })
      )
    ).toEqual(DEFAULT_THEME);
    expect(resolveDocxTheme(makeZip({ 'word/theme/theme1.xml': '<a:theme/>' }))).toEqual(
      DEFAULT_THEME
    );
    expect(
      resolveDocxTheme(
        makeZip({
          'word/styles.xml':
            '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>',
        })
      )
    ).toEqual(DEFAULT_THEME);
  });

  test('preserves the historical default contrast and arrow colour', () => {
    const theme = resolveDocxTheme(makeZip({}));
    expect(theme.source).toBe('default');
    expect(contrastTextColor('F58220', {})).toBe('FFFFFF');
    expect(contrastTextColor(theme.accentColor, theme.colors)).toBe('FFFFFF');
    expect(theme.arrowColor).toBe('FF0000');
    expect(theme.codeShading).toBe('F5F5F5');
    expect(theme.codeFont).toBe('JetBrains Mono');
  });
});

describe('DocxTheme monospace resolution', () => {
  const proportionalStyles = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:docDefaults><w:rPrDefault><w:rPr>
      <w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/>
      <w:color w:val="262626"/>
    </w:rPr></w:rPrDefault></w:docDefaults>
    <w:style w:type="paragraph" w:styleId="Heading1">
      <w:name w:val="heading 1"/>
      <w:rPr><w:color w:val="1F4E79"/></w:rPr>
    </w:style>
    <w:style w:type="paragraph" w:styleId="Code">
      <w:name w:val="Code"/>
      <w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F0F0F0"/></w:pPr>
      <w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:color w:val="222222"/></w:rPr>
    </w:style>
  </w:styles>`;

  test('ignores proportional theme and code-style fonts while preserving theme colours', () => {
    const theme = resolveDocxTheme(
      makeZip({
        'word/theme/theme1.xml': THEME_XML,
        'word/styles.xml': proportionalStyles,
      })
    );
    expect(theme.source).toBe('template');
    expect(theme.fonts).toEqual({ major: 'Georgia', minor: 'Calibri' });
    expect(theme.codeFont).toBe('JetBrains Mono');
    expect(theme.inlineCodeFont).toBe('JetBrains Mono');
    expect(theme.asciiFont).toBe('JetBrains Mono');
    expect(theme.accentColor).toBe('1F4E79');
    expect(theme.tableBorderColor).toBe('1F4E79');
    expect(theme.headerTextColor).toBe('FFFFFF');
    expect(theme.codeShading).toBe('F0F0F0');
    expect(theme.codeTextColor).toBe('222222');
    expect(theme.arrowColor).toBe('1F4E79');
  });

  test('honours the Fira Code monospace setting', () => {
    const theme = resolveDocxTheme(
      makeZip({
        'word/theme/theme1.xml': THEME_XML,
        'word/styles.xml': proportionalStyles,
      }),
      { monospaceSettings: { monospaceFont: 'fira-code' } }
    );
    expect(theme.codeFont).toBe('Fira Code');
    expect(theme.inlineCodeFont).toBe('Fira Code');
    expect(theme.asciiFont).toBe('Fira Code');
    expect(theme.accentColor).toBe('1F4E79');
    expect(theme.codeShading).toBe('F0F0F0');
  });

  test('falls back to the system monospace list when the bundled TTF is unavailable', () => {
    const zip = makeZip({
      'word/theme/theme1.xml': THEME_XML,
      'word/styles.xml': proportionalStyles,
    });
    const linuxTheme = resolveDocxTheme(zip, {
      bundledMonospaceAvailable: false,
      platform: 'linux',
    });
    expect(linuxTheme.codeFont).toBe('DejaVu Sans Mono');
    expect(linuxTheme.inlineCodeFont).toBe('DejaVu Sans Mono');
    expect(linuxTheme.asciiFont).toBe('DejaVu Sans Mono');
    expect(linuxTheme.accentColor).toBe('1F4E79');

    const windowsTheme = resolveDocxTheme(zip, {
      bundledMonospaceAvailable: false,
      platform: 'win32',
    });
    expect(windowsTheme.codeFont).toBe('Consolas');

    const detectedTheme = resolveDocxTheme(zip, {
      bundledMonospaceAvailable: false,
      systemMonospaceFonts: ['Menlo', 'Courier New'],
    });
    expect(detectedTheme.codeFont).toBe('Menlo');

    const firaInstalled = resolveDocxTheme(zip, {
      monospaceFont: 'fira-code',
      bundledMonospaceAvailable: false,
      systemMonospaceFonts: ['Fira Code'],
    });
    expect(firaInstalled.codeFont).toBe('Fira Code');
  });

  test('resolveDefaultTheme uses the active monospace family', () => {
    expect(resolveDefaultTheme().codeFont).toBe('JetBrains Mono');
    expect(resolveDefaultTheme().colors).toEqual({});
    const fira = resolveDefaultTheme({ monospaceFont: 'fira-code' });
    expect(fira.codeFont).toBe('Fira Code');
    expect(fira.asciiFont).toBe('Fira Code');
    expect(fira.inlineCodeFont).toBe('Fira Code');
    expect(fira.accentColor).toBe('F58220');
    expect(fira.arrowColor).toBe('FF0000');
  });

  test('resolveMonospaceFamily maps settings keys and fallback candidates', () => {
    expect(resolveMonospaceFamily()).toBe('JetBrains Mono');
    expect(resolveMonospaceFamily({ monospaceSettings: { monospaceFont: 'fira-code' } })).toBe(
      'Fira Code'
    );
    expect(resolveMonospaceFamily({ monospaceFont: 'fira-code' })).toBe('Fira Code');
    expect(resolveMonospaceFamily({ bundledMonospaceAvailable: false, platform: 'linux' })).toBe(
      'DejaVu Sans Mono'
    );
    expect(resolveMonospaceFamily({ bundledMonospaceAvailable: false, platform: 'darwin' })).toBe(
      'Menlo'
    );
    expect(resolveMonospaceFamily({ bundledMonospaceAvailable: false, platform: 'win32' })).toBe(
      'Consolas'
    );
    expect(
      resolveMonospaceFamily({
        bundledMonospaceAvailable: false,
        systemMonospaceFonts: ['SF Mono'],
      })
    ).toBe('SF Mono');
    expect(getSystemMonospaceFallback('linux')).toBe('DejaVu Sans Mono');
    expect(SYSTEM_MONOSPACE_FALLBACKS).toEqual(
      expect.arrayContaining([
        'Fira Code',
        'JetBrains Mono',
        'Cascadia Mono',
        'SF Mono',
        'Menlo',
        'Monaco',
        'Consolas',
        'DejaVu Sans Mono',
        'Liberation Mono',
        'Courier New',
      ])
    );
  });
});

describe('DocxTheme helpers', () => {
  test('normalizeHexColor accepts # and rejects invalid values', () => {
    expect(normalizeHexColor('#1f4e79')).toBe('1F4E79');
    expect(normalizeHexColor('1F4E79')).toBe('1F4E79');
    expect(normalizeHexColor('auto')).toBeNull();
    expect(normalizeHexColor('FFF')).toBeNull();
    expect(normalizeHexColor(123)).toBeNull();
  });

  test('isMonospaceFont recognises common monospace families', () => {
    expect(isMonospaceFont('Consolas')).toBe(true);
    expect(isMonospaceFont('JetBrains Mono')).toBe(true);
    expect(isMonospaceFont('Cascadia Code')).toBe(true);
    expect(isMonospaceFont('Courier New')).toBe(true);
    expect(isMonospaceFont('Georgia')).toBe(false);
    expect(isMonospaceFont('')).toBe(false);
  });

  test('relativeLuminance and contrast helpers follow WCAG luminance', () => {
    expect(relativeLuminance('FFFFFF')).toBe(1);
    expect(relativeLuminance('000000')).toBe(0);
    expect(isDarkColor('F58220')).toBe(true);
    expect(isDarkColor('FFD966')).toBe(false);
    expect(contrastTextColor('F58220', {})).toBe('FFFFFF');
    expect(contrastTextColor('FFD966', { dk1: '1A1A1A' })).toBe('1A1A1A');
  });

  test('lightenColor blends toward white and validates input', () => {
    expect(lightenColor('000000', 0.5)).toBe('808080');
    expect(lightenColor('1F4E79', 0.88)).toBe('E4EAEF');
    expect(lightenColor('not-a-colour', 0.5)).toBeNull();
  });

  test('mapThemeColor resolves aliases and accents', () => {
    const colors = { dk1: '111111', lt1: 'EEEEEE', accent1: '1F4E79', hlink: '0563C1' };
    expect(mapThemeColor('text1', colors)).toBe('111111');
    expect(mapThemeColor('background1', colors)).toBe('EEEEEE');
    expect(mapThemeColor('accent1', colors)).toBe('1F4E79');
    expect(mapThemeColor('hlink', colors)).toBe('0563C1');
    expect(mapThemeColor('unknown', colors)).toBeNull();
    expect(mapThemeColor('accent1', null)).toBeNull();
  });

  test('summarizeTheme returns UI-ready values', () => {
    const theme = resolveDocxTheme(
      makeZip({ 'word/theme/theme1.xml': THEME_XML, 'word/styles.xml': STYLES_XML })
    );
    expect(summarizeTheme(theme)).toEqual({
      accentColor: '1F4E79',
      headerTextColor: 'FFFFFF',
      codeShading: 'F0F0F0',
      codeFont: 'JetBrains Mono',
      asciiFont: 'JetBrains Mono',
      colors: theme.colors,
      fonts: { major: 'Georgia', minor: 'Calibri' },
    });
  });
});

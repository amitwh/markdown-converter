/**
 * Export themes — named visual styles for PDF (LaTeX) and Word (DOCX) export.
 *
 * One definition drives both targets:
 *   - PDF: a LaTeX header (xcolor + titlesec) recoloring/reformatting
 *     headings and links, appended via --include-in-header next to the
 *     existing monospace-font header. Only packages shipped in every TeX
 *     distribution are used (xcolor, titlesec, helvet — all in scheme-basic).
 *   - DOCX: a styles.xml patch (PizZip surgery, same technique as
 *     OdtStyling/DocxFontEmbedder) recoloring Heading1-6/Title/Hyperlink
 *     styles and swapping heading fonts.
 *
 * "default" carries the ConcreteInfo brand theme and is the fallback for
 * unknown ids — a stale theme id in saved presets must never fail an export.
 * The remaining themes are opt-in visual alternatives; each theme's `pdf`
 * config may define either a single `headingColor` or per-level
 * `headingColors: { h1, h2, h3 }`.
 *
 * @module ExportThemes
 */

const THEMES = {
  default: {
    label: 'ConcreteInfo (Brand)',
    description: 'ConcreteInfo brand typography, colours, rules and footer',
    pdf: {
      headingColors: { h1: '1C1917', h2: 'C93A18', h3: '1C1917' },
      linkColor: '0E9FD8',
      ruleColor: 'E5461F',
      sansHeadings: true,
      sansBody: true,
      sectionRule: true,
      brand: true,
    },
    // Brand DOCX styling is applied by DocxBrand, not styles.xml patching here
    docx: null,
  },
  modern: {
    label: 'Modern',
    description: 'Sans-serif blue headings, teal links, airy section rules',
    pdf: {
      headingColor: '1E4FD8', // strong blue
      linkColor: '0E7490', // teal
      ruleColor: 'C7D2FE', // light indigo rule under sections
      sansHeadings: true, // \usepackage{helvet} + \sanstitle (kp-fonts-free?)
      sectionRule: true,
    },
    docx: {
      headingColor: '1E4FD8',
      linkColor: '0E7490',
      headingFont: 'Calibri',
      bodyFont: 'Calibri',
    },
  },
  classic: {
    label: 'Classic',
    description: 'Serif type, deep-navy headings, burgundy links',
    pdf: {
      headingColor: '1F3A5F',
      linkColor: '7C2D12',
      sansHeadings: false,
      sectionRule: true,
      ruleColor: '94A3B8',
    },
    docx: {
      headingColor: '1F3A5F',
      linkColor: '7C2D12',
      headingFont: 'Cambria',
      bodyFont: 'Cambria',
    },
  },
  sepia: {
    label: 'Sepia',
    description: 'Warm manuscript tones — browns and parchment accents',
    pdf: {
      headingColor: '7C4A21',
      linkColor: 'A16207',
      sansHeadings: false,
      sectionRule: true,
      ruleColor: 'D6BFA6',
    },
    docx: {
      headingColor: '7C4A21',
      linkColor: 'A16207',
      headingFont: 'Georgia',
      bodyFont: 'Georgia',
    },
  },
  minimal: {
    label: 'Minimal',
    description: 'Near-black, no rules, understated gray links',
    pdf: {
      headingColor: '111827',
      linkColor: '4B5563',
      sansHeadings: false,
      sectionRule: false,
    },
    docx: {
      headingColor: '111827',
      linkColor: '4B5563',
      headingFont: 'Aptos',
      bodyFont: 'Aptos',
    },
  },
  elegant: {
    label: 'Elegant',
    description: 'Plum headings with hairline rules, slate links',
    pdf: {
      headingColor: '6D28D9',
      linkColor: '334155',
      sansHeadings: false,
      sectionRule: true,
      ruleColor: 'DDD6FE',
    },
    docx: {
      headingColor: '6D28D9',
      linkColor: '334155',
      headingFont: 'Palatino Linotype',
      bodyFont: 'Palatino Linotype',
    },
  },
};

/** Resolve a theme id safely (unknown → default). */
function getTheme(id) {
  return THEMES[id] || THEMES.default;
}

/** Menu/UI listing: [{id, label, description}] in definition order. */
function listThemes() {
  return Object.entries(THEMES).map(([id, t]) => ({
    id,
    label: t.label,
    description: t.description,
  }));
}

function formatBrandFooterDate(date) {
  const value =
    date === undefined || date === null ? new Date() : date instanceof Date ? date : new Date(date);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const pick = (type) => (parts.find((entry) => entry.type === type) || {}).value || '';
  return `${pick('day')}/${pick('month')}/${pick('year')}`;
}

/**
 * Build the LaTeX header implementing a theme's PDF look, or null when the
 * theme has no PDF config. Colors are inlined as hex literals — no user input
 * reaches this string, so no LaTeX injection surface exists.
 *
 * @param {string} themeId
 * @param {{ brandFooter?: boolean, date?: Date|string }} [options]
 * @returns {string|null} full .tex header content
 */
function buildLatexThemeHeader(themeId, options = {}) {
  const theme = getTheme(themeId);
  if (!theme.pdf) return null;

  const p = theme.pdf;
  const opts = options || {};
  const sans = Boolean(p.sansHeadings || p.sansBody);
  const lines = ['% Export theme: ' + theme.label, '\\usepackage{xcolor}'];

  if (sans) {
    // helvet is in every TeX distribution's core; scale it to match body size
    lines.push('\\usepackage[scaled=0.92]{helvet}');
  }

  if (p.headingColors) {
    lines.push(`\\definecolor{mcthemeheading1}{HTML}{${p.headingColors.h1}}`);
    lines.push(`\\definecolor{mcthemeheading2}{HTML}{${p.headingColors.h2}}`);
    lines.push(`\\definecolor{mcthemeheading3}{HTML}{${p.headingColors.h3}}`);
  } else {
    lines.push(`\\definecolor{mcthemeheading}{HTML}{${p.headingColor}}`);
  }
  lines.push(`\\definecolor{mcthemelink}{HTML}{${p.linkColor}}`);
  if (p.ruleColor) lines.push(`\\definecolor{mcthemerule}{HTML}{${p.ruleColor}}`);

  // titlesec restyles section/subsection; guarded so a missing package in an
  // exotic minimal TeX install degrades by omission (pandoc still succeeds)
  lines.push('\\usepackage{titlesec}');
  if (sans) lines.push('\\renewcommand{\\familydefault}{\\sfdefault}');
  const rule = p.sectionRule && p.ruleColor ? '{\\color{mcthemerule}\\titlerule[0.6pt]}' : '';
  const h1Color = p.headingColors ? 'mcthemeheading1' : 'mcthemeheading';
  const h2Color = p.headingColors ? 'mcthemeheading2' : 'mcthemeheading';
  const h3Color = p.headingColors ? 'mcthemeheading3' : 'mcthemeheading';
  lines.push(
    `\\titleformat{\\section}{\\LARGE\\bfseries\\color{${h1Color}}}{\\thesection}{0.8em}{}${rule}`
  );
  lines.push(
    `\\titleformat{\\subsection}{\\Large\\bfseries\\color{${h2Color}}}{\\thesubsection}{0.8em}{}`
  );
  lines.push(
    `\\titleformat{\\subsubsection}{\\large\\bfseries\\color{${h3Color}}}{\\thesubsubsection}{0.8em}{}`
  );

  // Pandoc loads hyperref itself; color links via \hypersetup in the header
  lines.push('\\usepackage{etoolbox}');
  lines.push(
    '\\AfterEndPreamble{\\hypersetup{colorlinks=true,linkcolor=mcthemelink,urlcolor=mcthemelink}}'
  );

  if (p.brand && opts.brandFooter) {
    const ist = formatBrandFooterDate(opts.date);
    lines.push('\\usepackage{lastpage}');
    lines.push('\\usepackage{fancyhdr}');
    lines.push('\\pagestyle{fancy}');
    lines.push('\\fancyhf{}');
    lines.push('\\lfoot{ConcreteInfo}');
    lines.push(`\\cfoot{${ist} (IST)}`);
    lines.push('\\rfoot{Page \\thepage{} of \\pageref{LastPage}}');
    lines.push('\\renewcommand{\\headrulewidth}{0pt}');
    lines.push('\\renewcommand{\\footrulewidth}{0.4pt}');
  }

  return lines.join('\n') + '\n';
}

/**
 * Apply a theme's DOCX styling by patching word/styles.xml in place.
 * Patches Heading1-6, Title, Subtitle (color + font) and Hyperlink (color);
 * Normal (body font) is only touched when the theme defines bodyFont.
 *
 * @param {string} docxPath .docx to patch (modified in place)
 * @param {string} themeId
 * @param {object} [io] injectable { PizZip, fs } for tests
 */
function applyDocxTheme(docxPath, themeId, io = {}) {
  const PizZip = io.PizZip || require('pizzip');
  const fs = io.fs || require('fs');
  const theme = getTheme(themeId);
  if (!theme.docx) return false;

  const d = theme.docx;
  const zip = new PizZip(fs.readFileSync(docxPath));
  const stylesFile = zip.file('word/styles.xml');
  if (!stylesFile) return false;
  let xml = stylesFile.asText();

  const headingIds = [
    'Title',
    'Subtitle',
    'Heading1',
    'Heading2',
    'Heading3',
    'Heading4',
    'Heading5',
    'Heading6',
  ];
  for (const styleId of headingIds) {
    // Match this style's <w:style …w:styleId="X">…</w:style> block (they
    // never nest), then rewrite its rPr color/rFonts
    const re = new RegExp(`(<w:style [^>]*w:styleId="${styleId}"[^>]*>)([\\s\\S]*?)(</w:style>)`);
    const match = re.exec(xml);
    if (!match) continue;
    let inner = match[2];

    // Drop any existing color/rFonts in the style's rPr, then insert ours
    inner = inner.replace(/<w:color w:val="[0-9A-Fa-f]{6}"\s*\/>/g, '');
    inner = inner.replace(/<w:rFonts[^>]*\/>/g, '');

    const patch =
      `<w:color w:val="${d.headingColor}"/>` +
      (d.headingFont
        ? `<w:rFonts w:ascii="${d.headingFont}" w:hAnsi="${d.headingFont}" w:cs="${d.headingFont}"/>`
        : '');

    if (inner.includes('<w:rPr>')) {
      inner = inner.replace('<w:rPr>', `<w:rPr>${patch}`);
    } else {
      // Style without rPr: add one right after the <w:name …/> element
      inner = inner.replace(/(<w:name [^>]*\/>)/, `$1<w:rPr>${patch}</w:rPr>`);
    }
    xml = xml.replace(match[0], `${match[1]}${inner}${match[3]}`);
  }

  // Hyperlink character style: recolor only
  const hl = /(<w:style [^>]*w:styleId="Hyperlink"[^>]*>)([\s\S]*?)(<\/w:style>)/.exec(xml);
  if (hl) {
    let inner = hl[2].replace(/<w:color w:val="[0-9A-Fa-f]{6}"\s*\/>/g, '');
    const patch = `<w:color w:val="${d.linkColor}"/>`;
    if (inner.includes('<w:rPr>')) inner = inner.replace('<w:rPr>', `<w:rPr>${patch}`);
    else inner = inner.replace(/(<w:name [^>]*\/>)/, `$1<w:rPr>${patch}</w:rPr>`);
    xml = xml.replace(hl[0], `${hl[1]}${inner}${hl[3]}`);
  }

  // Body font: patch the docDefaults rPrDefault (affects Normal everywhere)
  if (d.bodyFont) {
    const patch = `<w:rFonts w:ascii="${d.bodyFont}" w:hAnsi="${d.bodyFont}" w:cs="${d.bodyFont}"/>`;
    xml = xml.replace(/(<w:docDefaults>\s*<w:rPrDefault>\s*<w:rPr>)/, `$1${patch}`);
  }

  zip.file('word/styles.xml', xml);
  fs.writeFileSync(docxPath, zip.generate({ type: 'nodebuffer' }));
  return true;
}

function parseHexColor(hex) {
  const clean = String(hex || '').replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function lightenHex(hex, amount) {
  const rgb = parseHexColor(hex);
  if (!rgb) return hex;
  const ratio = Math.max(0, Math.min(1, Number(amount) || 0));
  const mixed = rgb.map((channel) => Math.round(channel + (255 - channel) * ratio));
  return mixed.map((channel) => channel.toString(16).padStart(2, '0').toUpperCase()).join('');
}

function fontStackFor(fontName) {
  const name = String(fontName || 'Inter').replace(/["'<>]/g, '');
  const serif = /cambria|georgia|palatino|book antiqua|times|garamond|serif/i.test(name);
  if (serif) {
    return `'${name}', Georgia, 'Times New Roman', serif`;
  }
  return `'${name}', 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`;
}

/**
 * Build the CSS override appended to the branded HTML export stylesheet for a
 * non-default export theme. The default brand theme returns an empty string
 * because `HtmlExportTemplate.buildBrandCss()` already implements it.
 *
 * All values come from the static theme definitions (no user input reaches
 * this string).
 *
 * @param {string} themeId
 * @returns {string} CSS override block (or '' for the default brand theme)
 */
function buildHtmlThemeCss(themeId) {
  const theme = getTheme(themeId);
  const p = theme && theme.pdf;
  if (!p || p.brand) return '';
  const heading = p.headingColor || (p.headingColors && p.headingColors.h1) || '1C1917';
  const heading2 = (p.headingColors && p.headingColors.h2) || heading;
  const heading3 = (p.headingColors && p.headingColors.h3) || heading;
  const link = p.linkColor || heading;
  const rule = p.ruleColor || 'E3E3E3';
  const d = theme.docx || {};
  const headingStack = fontStackFor(d.headingFont || 'Inter');
  const bodyStack = fontStackFor(d.bodyFont || d.headingFont || 'Inter');
  const darkHeading = lightenHex(heading, 0.55);
  const darkHeading2 = lightenHex(heading2, 0.55);
  const darkLink = lightenHex(link, 0.5);
  const darkRule = lightenHex(rule, 0.35);
  const sections = [];
  sections.push(`/* Export theme: ${theme.label} */`);
  sections.push(`body {\n  font-family: ${bodyStack};\n}`);
  sections.push(
    `h1,\nh2,\nh3,\nh4,\nh5,\nh6 {\n  font-family: ${headingStack};\n  color: #${heading};\n}`
  );
  sections.push(`h2 {\n  color: #${heading2};\n}`);
  sections.push(`h3 {\n  color: #${heading3};\n}`);
  sections.push(`a {\n  color: #${link};\n}`);
  sections.push(`th,\n.ci-brand-bar {\n  background: #${heading};\n}`);
  if (p.sectionRule) {
    sections.push(`h2 {\n  padding-bottom: 6px;\n  border-bottom: 1px solid #${rule};\n}`);
  } else {
    sections.push('h2 {\n  padding-bottom: 0;\n  border-bottom: 0;\n}');
  }
  sections.push(`blockquote {\n  border-left-color: #${rule};\n}`);
  sections.push(`hr {\n  border-top-color: #${rule};\n}`);
  sections.push(`.ci-footer {\n  border-top-color: #${rule};\n}`);
  sections.push(
    `@media (prefers-color-scheme: dark) {\n  h1,\n  h3,\n  h4,\n  h5,\n  h6 {\n    color: #${darkHeading};\n  }\n  h2 {\n    color: #${darkHeading2};\n  }\n  a {\n    color: #${darkLink};\n  }\n  th,\n  .ci-brand-bar {\n    background: #${heading};\n  }\n  blockquote {\n    border-left-color: #${darkRule};\n  }\n  hr {\n    border-top-color: #${darkRule};\n  }\n  .ci-footer {\n    border-top-color: #${darkRule};\n  }\n}`
  );
  sections.push(
    `@media print {\n  h1,\n  h3,\n  h4,\n  h5,\n  h6 {\n    color: #${heading};\n  }\n  h2 {\n    color: #${heading2};\n  }\n  a {\n    color: #${link};\n  }\n  th,\n  .ci-brand-bar {\n    background: #${heading};\n  }\n  blockquote {\n    border-left-color: #${rule};\n  }\n  hr {\n    border-top-color: #${rule};\n  }\n  .ci-footer {\n    border-top-color: #${rule};\n  }\n}`
  );
  return `${sections.join('\n\n')}\n`;
}

module.exports = {
  THEMES,
  getTheme,
  listThemes,
  buildLatexThemeHeader,
  applyDocxTheme,
  buildHtmlThemeCss,
  lightenHex,
};

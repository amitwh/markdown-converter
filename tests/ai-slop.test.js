/**
 * @jest-environment node
 */
const AiSlop = require('../src/ai-slop/AiSlop');

const {
  SLOP_VOCABULARY,
  SLOP_PHRASES,
  SLOP_PATTERN_SOURCE,
  getSlopRegex,
  analyzeText,
  formatReport,
  buildRewriteSystemPrompt,
  buildRewriteUserPrompt,
} = AiSlop;

const rulesOf = (analysis) => analysis.findings.map((finding) => finding.rule);

const expectFindingAt = (analysis, rule, text, needle) => {
  const finding = analysis.findings.find((item) => item.rule === rule);
  expect(finding).toBeDefined();
  const index = text.indexOf(needle);
  expect(finding.index).toBe(index);
  expect(finding.match).toBe(needle);
  expect(text.slice(finding.index, finding.index + finding.match.length)).toBe(finding.match);
  return finding;
};

describe('AiSlop exports', () => {
  test('exposes rule tables and expected functions', () => {
    expect(Array.isArray(SLOP_VOCABULARY)).toBe(true);
    expect(Array.isArray(SLOP_PHRASES)).toBe(true);
    expect(SLOP_VOCABULARY.length).toBeGreaterThan(20);
    expect(SLOP_PHRASES.length).toBeGreaterThan(10);
    expect(typeof SLOP_PATTERN_SOURCE).toBe('string');
    expect(typeof getSlopRegex).toBe('function');
    expect(typeof analyzeText).toBe('function');
    expect(typeof formatReport).toBe('function');
    expect(typeof buildRewriteSystemPrompt).toBe('function');
    expect(typeof buildRewriteUserPrompt).toBe('function');
    for (const rule of [...SLOP_VOCABULARY, ...SLOP_PHRASES]) {
      expect(typeof rule.rule).toBe('string');
      expect(['vocabulary', 'phrase']).toContain(rule.category);
      expect(rule.pattern).toBeInstanceOf(RegExp);
    }
  });
});

describe('getSlopRegex', () => {
  test('matches blocklist vocabulary and phrase tells', () => {
    const regex = getSlopRegex();
    const slopSamples = [
      'We delve into the numbers.',
      'A rich tapestry of skills.',
      'We leverage the platform.',
      'A seamless handover.',
      'Unlock the potential.',
      "It's not just testing, it's quality.",
      "In today's fast-paced world, speed wins.",
      'The ever-evolving landscape of concrete.',
      "Let's dive in.",
      'Buckle up, crews.',
      'Rest assured, it works.',
      'Look no further.',
      'Curing plays a vital role in strength.',
      'A meticulous check.',
      'An unwavering commitment.',
      'A testament to good work.',
      'A pivotal moment.',
      'Paramount to success.',
    ];
    for (const sample of slopSamples) {
      expect(regex.test(sample)).toBe(true);
    }
  });

  test('does not match clean practitioner prose', () => {
    const regex = getSlopRegex();
    const clean = [
      'The crew poured concrete into the formwork and checked the slump.',
      'We cast nine cubes from the third batch and tested them at 28 days.',
      'The press was re-calibrated in July.',
      'The 28-day mean was 32 MPa.',
    ];
    for (const sample of clean) {
      expect(regex.test(sample)).toBe(false);
    }
  });
});

describe('clean practitioner Markdown', () => {
  const clean = [
    '## Cube-test acceptance',
    '',
    'We cast nine cubes from the third batch and tested them at 7 and 28 days. The 28-day mean was 32 MPa, which clears the 25 MPa acceptance limit in our mix submittal.',
    '',
    'The press had drifted out of calibration in June, so two earlier results were discarded. We re-calibrated the press and repeated the tests on 14 July.',
  ].join('\n');

  test('produces no findings and a perfect score', () => {
    const analysis = analyzeText(clean);
    expect(analysis.findings).toEqual([]);
    expect(analysis.score).toBe(100);
    expect(analysis.summary).toEqual({ total: 0, warning: 0, info: 0 });
  });

  test('computes accurate stats', () => {
    const { stats } = analyzeText(clean);
    expect(stats).toEqual({
      words: 61,
      sentences: 4,
      paragraphs: 3,
      emDashes: 0,
      emDashPer300Words: 0,
      boldSpans: 0,
      bulletItems: 0,
      proseBlocks: 2,
      triads: 0,
    });
  });
});

describe('empty and invalid input', () => {
  test.each([
    ['empty string', ''],
    ['whitespace', '   \n\t  '],
    ['null', null],
    ['undefined', undefined],
    ['number', 42],
  ])('returns zeroed analysis for %s', (_label, input) => {
    const analysis = analyzeText(input);
    expect(analysis).toEqual({
      findings: [],
      stats: {
        words: 0,
        sentences: 0,
        paragraphs: 0,
        emDashes: 0,
        emDashPer300Words: 0,
        boldSpans: 0,
        bulletItems: 0,
        proseBlocks: 0,
        triads: 0,
      },
      summary: { total: 0, warning: 0, info: 0 },
      score: 100,
    });
  });
});

describe('vocabulary blocklist', () => {
  const cases = [
    ['delve', 'We delve into the test results.', 'vocabulary-delve', 'delve'],
    ['tapestry', 'The report weaves a rich tapestry of claims.', 'vocabulary-tapestry', 'tapestry'],
    ['leverage', 'We will leverage the existing plant data.', 'vocabulary-leverage', 'leverage'],
    ['utilize', 'We utilize the cube press every morning.', 'vocabulary-utilize', 'utilize'],
    ['seamless', 'The handover was seamless.', 'vocabulary-seamless', 'seamless'],
    [
      'seamlessly',
      'The mix flowed seamlessly into the forms.',
      'vocabulary-seamless',
      'seamlessly',
    ],
    ['unlock', 'The new mix will unlock faster curing.', 'vocabulary-unlock', 'unlock'],
    ['unleash', 'The upgrade will unleash real gains.', 'vocabulary-unleash', 'unleash'],
    ['supercharge', 'The pump will supercharge the pour.', 'vocabulary-supercharge', 'supercharge'],
    [
      'game-changer',
      'The press is a real game-changer.',
      'vocabulary-game-changer',
      'game-changer',
    ],
    [
      'cutting-edge',
      'They bought cutting-edge testing gear.',
      'vocabulary-cutting-edge',
      'cutting-edge',
    ],
    [
      'state-of-the-art',
      'The lab has state-of-the-art equipment.',
      'vocabulary-state-of-the-art',
      'state-of-the-art',
    ],
    ['holistic', 'We need a holistic view of the plant.', 'vocabulary-holistic', 'holistic'],
    [
      'meticulously',
      'She meticulously checked every cube.',
      'vocabulary-meticulous',
      'meticulously',
    ],
    [
      'tirelessly',
      'The crew worked tirelessly through the night.',
      'vocabulary-tireless',
      'tirelessly',
    ],
    [
      'unwavering',
      'Her unwavering focus kept the pour on track.',
      'vocabulary-unwavering',
      'unwavering',
    ],
    [
      'testament to',
      'The result is a testament to good curing.',
      'vocabulary-testament-to',
      'testament to',
    ],
    ['pivotal', 'Moisture control is pivotal to strength.', 'vocabulary-pivotal', 'pivotal'],
    ['paramount', 'Safety is paramount on site.', 'vocabulary-paramount', 'paramount'],
    ['underscore', 'The retest will underscore the fix.', 'vocabulary-underscore', 'underscore'],
    ['bolster', 'The extra tests bolster our case.', 'vocabulary-bolster', 'bolster'],
    ['elevate', 'The new lab will elevate quality.', 'vocabulary-elevate', 'elevate'],
    ['realm', 'This falls in the realm of mix design.', 'vocabulary-realm', 'realm'],
    ['journey', 'The audit was a long journey.', 'vocabulary-journey', 'journey'],
    [
      'comprehensive',
      'We ran a comprehensive review of the plant.',
      'vocabulary-comprehensive',
      'comprehensive',
    ],
    ['robust', 'We shipped a robust solution for batching.', 'vocabulary-robust', 'robust'],
    ['foster', 'The program will foster innovation across crews.', 'vocabulary-foster', 'foster'],
    [
      'navigate',
      'We must navigate the complexities of the code.',
      'vocabulary-navigate',
      'navigate',
    ],
    ['landscape', 'The competitive landscape changed fast.', 'vocabulary-landscape', 'landscape'],
  ];

  test.each(cases)(
    'flags %s with correct rule, match, and position',
    (_word, text, rule, needle) => {
      const analysis = analyzeText(text);
      const finding = expectFindingAt(analysis, rule, text, needle);
      expect(finding.category).toBe('vocabulary');
      expect(finding.severity).toBe('warning');
      expect(finding.line).toBe(1);
      expect(finding.column).toBe(text.indexOf(needle) + 1);
      expect(typeof finding.message).toBe('string');
      expect(finding.message.length).toBeGreaterThan(0);
      expect(typeof finding.suggestion).toBe('string');
    }
  );

  test('flags crucial only when overused beyond ~1 per 300 words', () => {
    const single = analyzeText('Curing is crucial for strength.');
    expect(rulesOf(single)).not.toContain('vocabulary-crucial');

    const repeated = analyzeText('Quality is crucial. Curing is crucial too.');
    const crucial = repeated.findings.filter((finding) => finding.rule === 'vocabulary-crucial');
    expect(crucial).toHaveLength(2);
    expect(crucial.map((finding) => finding.match)).toEqual(['crucial', 'crucial']);
  });

  test('unearned-claim words carry review guidance', () => {
    const comprehensive = analyzeText('We ran a comprehensive review of the plant.').findings[0];
    expect(comprehensive.message.toLowerCase()).toContain('unearned-claim');
    const stateOfTheArt = analyzeText('The lab has state-of-the-art equipment.').findings[0];
    expect(stateOfTheArt.message.toLowerCase()).toContain('unearned-claim');
  });
});

describe('context heuristics', () => {
  test('financial, operating, and mechanical leverage are not flagged', () => {
    expect(analyzeText('Financial leverage matters when we buy a mixer.').findings).toEqual([]);
    expect(
      analyzeText('Operating leverage and mechanical leverage both come from fixed costs.').findings
    ).toEqual([]);
  });

  test('leveraging a platform is flagged', () => {
    const analysis = analyzeText('We are leveraging the platform to track pours.');
    expect(rulesOf(analysis)).toContain('vocabulary-leverage');
  });

  test('literal navigation is not flagged', () => {
    expect(analyzeText('Navigate to File > Save to export the PDF.').findings).toEqual([]);
    expect(analyzeText('Use the arrow keys to navigate the grid.').findings).toEqual([]);
  });

  test('metaphorical navigation is flagged', () => {
    expect(rulesOf(analyzeText('We must navigate the complexities of the code.'))).toContain(
      'vocabulary-navigate'
    );
    expect(rulesOf(analyzeText('Teams navigate through the regulatory maze.'))).toContain(
      'vocabulary-navigate'
    );
  });

  test('robust joint detail is not flagged but robust solution is', () => {
    expect(analyzeText('The robust joint detail carried the load.').findings).toEqual([]);
    expect(rulesOf(analyzeText('We shipped a robust solution for batching.'))).toContain(
      'vocabulary-robust'
    );
  });

  test('foster care is not flagged but foster innovation is', () => {
    expect(analyzeText('She works in foster care and visits families.').findings).toEqual([]);
    expect(rulesOf(analyzeText('The program will foster collaboration across crews.'))).toContain(
      'vocabulary-foster'
    );
  });

  test('physical landscape is not flagged but metaphorical landscape is', () => {
    expect(analyzeText('Landscape architecture is a separate trade.').findings).toEqual([]);
    expect(analyzeText('Landscape design includes planting plans.').findings).toEqual([]);
    expect(rulesOf(analyzeText('The competitive landscape changed fast.'))).toContain(
      'vocabulary-landscape'
    );
    expect(rulesOf(analyzeText('The landscape of construction software is crowded.'))).toContain(
      'vocabulary-landscape'
    );
  });
});

describe('phrase tells', () => {
  const cases = [
    ['phrase-not-just', "It's not just about testing, it's about the process."],
    ['phrase-fast-paced-world', "In today's fast-paced world, every pour matters."],
    ['phrase-ever-evolving-landscape', 'We work in the ever-evolving landscape of concrete.'],
    ['phrase-at-end-of-day', 'At the end of the day, the cubes tell the truth.'],
    ['phrase-when-it-comes-to', 'When it comes to quality, the press matters most.'],
    ['phrase-serves-as', 'The plant serves as a benchmark for nearby sites.'],
    ['phrase-acts-as', 'The slab acts as a bridge between the two wings.'],
    ['phrase-vital-role', 'Curing plays a vital role in strength gain.'],
    ['phrase-key-lies-in', 'The key to consistent strength lies in moisture control.'],
    ['phrase-lets-dive-in', "Let's dive in and check the numbers."],
    ['phrase-buckle-up', 'Buckle up, because mix design gets messy.'],
    ['phrase-whether-youre', "Whether you're a homeowner or a contractor, check the mix."],
    ['phrase-rest-assured', 'Rest assured, the cubes will be tested.'],
    ['phrase-look-no-further', 'Look no further for a reliable mix.'],
    ['phrase-not-only-but', 'It not only cut cost, but it also sped up the pour.'],
  ];

  test.each(cases)('flags %s', (rule, text) => {
    const analysis = analyzeText(text);
    const finding = analysis.findings.find((item) => item.rule === rule);
    expect(finding).toBeDefined();
    expect(finding.category).toBe('phrase');
    expect(finding.severity).toBe('warning');
    expect(text.slice(finding.index, finding.index + finding.match.length)).toBe(finding.match);
    expect(finding.line).toBe(1);
    expect(finding.column).toBe(finding.index + 1);
  });

  test('"when it comes to" is only flagged as an opening frame', () => {
    expect(rulesOf(analyzeText('When it comes to quality, the press matters most.'))).toContain(
      'phrase-when-it-comes-to'
    );
    expect(analyzeText('The cost is low when it comes to repairs.').findings).toEqual([]);
  });
});

describe('sycophantic openers', () => {
  test('flags an opener at document start', () => {
    const text =
      'Great question! The cube press drifted out of calibration in June, so we discarded the earlier results.';
    const analysis = analyzeText(text);
    const finding = expectFindingAt(
      analysis,
      'structure-sycophantic-opener',
      text,
      'Great question!'
    );
    expect(finding.line).toBe(1);
    expect(finding.column).toBe(1);
  });

  test('flags an opener at paragraph start', () => {
    const text = 'We poured the slab on Monday.\n\nAbsolutely! The pump arrived late on Friday.';
    const analysis = analyzeText(text);
    const finding = analysis.findings.find((item) => item.rule === 'structure-sycophantic-opener');
    expect(finding).toBeDefined();
    expect(finding.match).toBe('Absolutely!');
    expect(finding.line).toBe(3);
    expect(finding.column).toBe(1);
  });

  test('does not flag the wording mid-sentence', () => {
    const analysis = analyzeText('The inspector said it was a good question for the lab.');
    expect(analysis.findings).toEqual([]);
  });
});

describe('summary closers', () => {
  test.each([
    ['In conclusion', 'We tested nine cubes.\n\nIn conclusion, all nine passed.'],
    ['To summarize', 'We tested nine cubes.\n\nTo summarize, all nine passed.'],
    ['Ultimately', 'We swapped the filter.\n\nUltimately, the gauge stayed steady.'],
  ])('flags %s as a final paragraph opener', (needle, text) => {
    const analysis = analyzeText(text);
    const finding = analysis.findings.find((item) => item.rule === 'structure-summary-closer');
    expect(finding).toBeDefined();
    expect(finding.match).toBe(needle);
    expect(finding.line).toBe(3);
    expect(finding.column).toBe(1);
  });

  test('does not flag an action or decision closer', () => {
    const text = [
      'We replaced the filter and checked the press. The gauge held steady through the next pour.',
      '',
      'Replace the filter every 200 hours and re-check the press before the next pour.',
    ].join('\n');
    expect(analyzeText(text).findings).toEqual([]);
  });
});

describe('em-dash density', () => {
  test('flags three em dashes in under 300 words and reports accurate stats', () => {
    const text =
      'We checked the forms — twice — before the pour. The pump stalled at the east wall — again.';
    const analysis = analyzeText(text);
    expect(analysis.stats.emDashes).toBe(3);
    expect(analysis.stats.emDashPer300Words).toBe(56.25);
    expect(rulesOf(analysis)).toContain('structure-em-dash-density');
    const density = analysis.findings.find(
      (finding) => finding.rule === 'structure-em-dash-density'
    );
    expect(density.match).toBe('—');
    expect(density.index).toBe(text.lastIndexOf('—'));
  });

  test('does not flag two em dashes in a 300+ word document when paragraphs keep one each', () => {
    const sentence = 'The crew poured concrete into the formwork.';
    const filler = Array(23).fill(sentence).join(' ');
    const text = [
      `First paragraph — with one aside. ${filler}`,
      '',
      `Second paragraph — with another aside. ${filler}`,
    ].join('\n');
    const analysis = analyzeText(text);
    expect(analysis.stats.emDashes).toBe(2);
    expect(analysis.stats.emDashPer300Words).toBeLessThanOrEqual(2);
    expect(analysis.findings).toEqual([]);
  });

  test('flags more than one em dash in a single paragraph', () => {
    const sentence = 'The crew poured concrete into the formwork.';
    const filler = Array(44).fill(sentence).join(' ');
    const text = [
      `We checked the forms — twice — before the pour. ${filler}`,
      '',
      'Replace the filter every 200 hours.',
    ].join('\n');
    const analysis = analyzeText(text);
    expect(analysis.stats.emDashes).toBe(2);
    expect(analysis.stats.emDashPer300Words).toBeLessThanOrEqual(2);
    const findings = analysis.findings.filter(
      (finding) => finding.rule === 'structure-em-dash-per-paragraph'
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].match).toBe('—');
    expect(findings[0].line).toBe(1);
  });

  test('counts only em dashes, not hyphenated compounds', () => {
    const analysis = analyzeText('The 28-day re-calibrated cube-test means nothing here.');
    expect(analysis.stats.emDashes).toBe(0);
    expect(analysis.findings).toEqual([]);
  });
});

describe('hedging stacks', () => {
  test('flags stacked hedges', () => {
    const text =
      'This may potentially possibly delay the pour. The mix could possibly be over-wet.';
    const analysis = analyzeText(text);
    const hedges = analysis.findings.filter(
      (finding) => finding.rule === 'structure-hedging-stack'
    );
    expect(hedges).toHaveLength(2);
    expect(hedges.map((finding) => finding.match)).toEqual([
      'may potentially possibly',
      'could possibly',
    ]);
    expect(hedges[0].line).toBe(1);
    expect(hedges[0].column).toBe(6);
  });

  test('flags "might perhaps" and accepts a single deliberate qualifier', () => {
    expect(rulesOf(analyzeText('The mix might perhaps be over-wet.'))).toContain(
      'structure-hedging-stack'
    );
    expect(analyzeText('The mix may be over-wet.').findings).toEqual([]);
  });
});

describe('uniform paragraph lengths', () => {
  test('flags three consecutive prose paragraphs of nearly equal length', () => {
    const text = [
      'The crew poured the slab on Monday morning.',
      '',
      'The crew poured the slab on Tuesday morning.',
      '',
      'The crew poured the slab on Wednesday morning.',
    ].join('\n');
    const analysis = analyzeText(text);
    expect(analysis.stats.words).toBe(24);
    const finding = analysis.findings.find((item) => item.rule === 'structure-uniform-paragraphs');
    expect(finding).toBeDefined();
    expect(finding.category).toBe('structure');
    expect(finding.line).toBe(1);
    expect(finding.column).toBe(1);
  });

  test('does not flag varied paragraph lengths', () => {
    const text = [
      'The crew poured the slab on Monday.',
      '',
      'We tested nine cubes from the third batch on Tuesday and the press held steady at 240 kN through every cycle.',
      '',
      'The results passed.',
    ].join('\n');
    expect(analyzeText(text).findings).toEqual([]);
  });

  test('does not apply to documents of 800 words or more', () => {
    const sentence = 'The crew poured concrete into the formwork.';
    const paragraph = Array(43).fill(sentence).join(' ');
    const text = [paragraph, paragraph, paragraph].join('\n\n');
    const analysis = analyzeText(text);
    expect(analysis.stats.words).toBe(903);
    expect(rulesOf(analysis)).not.toContain('structure-uniform-paragraphs');
    expect(analysis.findings).toEqual([]);
  });
});

describe('rule-of-three tics', () => {
  test('does not flag a single justified triad', () => {
    expect(
      analyzeText('We checked moisture, batching tolerance, and transport time.').findings
    ).toEqual([]);
  });

  test('flags three triads across the document', () => {
    const text = [
      'We plan, execute, and deliver every pour.',
      '',
      'The mix must be strong, durable, and workable.',
      '',
      'Keep records clear, complete, and current.',
    ].join('\n');
    const analysis = analyzeText(text);
    expect(analysis.stats.triads).toBe(3);
    const triads = analysis.findings.filter(
      (finding) => finding.rule === 'structure-rule-of-three'
    );
    expect(triads).toHaveLength(3);
    expect(triads[0].line).toBe(1);
    expect(triads[1].line).toBe(3);
    expect(triads[2].line).toBe(5);
  });

  test('flags two triads in one paragraph', () => {
    const text = 'We plan, execute, and deliver. We check, record, and file the results.';
    const analysis = analyzeText(text);
    const triads = analysis.findings.filter(
      (finding) => finding.rule === 'structure-rule-of-three'
    );
    expect(triads).toHaveLength(2);
  });
});

describe('bullet-itis and bold inflation', () => {
  test('flags a bullet-only document and bold lead-in bullets', () => {
    const text = [
      '- **Moisture correction:** Adjust water for aggregate moisture.',
      '- **Batching tolerance:** Weigh each ingredient to within limits.',
      '- **Transport time:** Discharge within 90 minutes.',
      '- **Curing:** Keep the slab damp for seven days.',
      '- **Testing:** Cast cubes from every batch.',
    ].join('\n');
    const analysis = analyzeText(text);
    expect(analysis.stats.bulletItems).toBe(5);
    expect(analysis.stats.boldSpans).toBe(5);
    expect(rulesOf(analysis)).toContain('structure-bullet-density');
    expect(rulesOf(analysis)).toContain('structure-bold-lead-in-bullets');
    expect(rulesOf(analysis)).toContain('structure-bold-density');
  });

  test('does not flag normal prose with a short plain list', () => {
    const text = [
      'We poured the slab on Monday and stripped the forms on Wednesday. The surface showed two shallow voids near the east edge, so we patched them with a fine grout before sealing.',
      '',
      "- East edge patch: grout mixed at the supplier's recommended ratio.",
      '- Cure: seven days wet.',
    ].join('\n');
    const analysis = analyzeText(text);
    expect(analysis.stats.bulletItems).toBe(2);
    expect(analysis.findings).toEqual([]);
  });

  test('flags excessive bold spans', () => {
    const text =
      'The **first** point matters. The **second** point also matters. The **third** point matters most.';
    const analysis = analyzeText(text);
    expect(analysis.stats.boldSpans).toBe(3);
    const finding = analysis.findings.find((item) => item.rule === 'structure-bold-density');
    expect(finding).toBeDefined();
    expect(finding.message).toContain('Emphasis inflation');
  });

  test('flags more than three bold spans in one paragraph even in longer docs', () => {
    const text =
      'The **first** point matters. The **second** point matters. The **third** point matters. The **fourth** point matters.';
    const analysis = analyzeText(text);
    expect(analysis.stats.boldSpans).toBe(4);
    expect(rulesOf(analysis)).toContain('structure-bold-density');
  });

  test('does not flag a single bold term', () => {
    const analysis = analyzeText(
      'The **cube press** drifted out of calibration in June, so we discarded those results and retested.'
    );
    expect(analysis.stats.boldSpans).toBe(1);
    expect(analysis.findings).toEqual([]);
  });
});

describe('fabricated precision', () => {
  test('flags unverified clause citations as info', () => {
    const text = 'As per IS 456 Cl. 16.3.2.1, the cube mean must clear the limit.';
    const analysis = analyzeText(text);
    const finding = analysis.findings.find((item) => item.rule === 'precision-citation');
    expect(finding).toBeDefined();
    expect(finding.category).toBe('precision');
    expect(finding.severity).toBe('info');
    expect(finding.match).toBe('IS 456 Cl. 16.3.2.1');
    expect(finding.line).toBe(1);
    expect(finding.column).toBe(text.indexOf('IS 456') + 1);
    expect(finding.suggestion).toContain('[VERIFY:');
    expect(analysis.findings.filter((item) => item.rule === 'precision-citation')).toHaveLength(1);
  });

  test.each([
    'ASTM D1234 covers this test.',
    'EN 1992 gives the design rules.',
    'The procedure follows ISO 9001:2015.',
    'See Cl. 16.3.2.1 for the requirement.',
  ])('flags citation variant: %s', (text) => {
    const analysis = analyzeText(text);
    expect(
      analysis.findings.some(
        (item) => item.rule === 'precision-citation' || item.rule === 'precision-clause'
      )
    ).toBe(true);
  });

  test('flags a bare percentage with no source or base', () => {
    const text = 'Studies show 73% of projects fail.';
    const analysis = analyzeText(text);
    const finding = analysis.findings.find((item) => item.rule === 'precision-percent');
    expect(finding).toBeDefined();
    expect(finding.severity).toBe('info');
    expect(finding.match).toBe('73%');
    expect(finding.index).toBe(text.indexOf('73%'));
  });

  test('does not flag a percentage that names its source or base', () => {
    const analysis = analyzeText('According to the 2025 plant report, 73% passed.');
    expect(analysis.findings).toEqual([]);

    const sample = analyzeText('Of 40 cubes (n = 40), 73% passed the 28-day test.');
    expect(sample.findings).toEqual([]);
  });

  test('does not flag a strength value that names its base and sample', () => {
    const analysis = analyzeText('32 MPa (28-day cube mean, this batch).');
    expect(analysis.findings).toEqual([]);
  });
});

describe('code masking and offsets', () => {
  const text = [
    '## Notes',
    '',
    'Fixed the leak — again.',
    '',
    '```js',
    "const journey = 'delve tapestry seamless';",
    '// leverage unlock unleash supercharge',
    '```',
    '',
    'We utilized the new press.',
    '',
  ].join('\n');

  test('skips vocabulary inside fenced code blocks and keeps later line numbers correct', () => {
    const analysis = analyzeText(text);
    expect(rulesOf(analysis)).toEqual(['vocabulary-utilize']);
    const finding = analysis.findings[0];
    expect(finding.match).toBe('utilized');
    expect(finding.line).toBe(10);
    expect(finding.column).toBe(4);
    expect(finding.index).toBe(text.indexOf('utilized'));
  });

  test('code does not corrupt word or em-dash stats', () => {
    const { stats } = analyzeText(text);
    expect(stats.words).toBe(10);
    expect(stats.emDashes).toBe(1);
  });

  test('skips vocabulary inside inline code spans', () => {
    const inline = 'Run `delve --code` then check the press.';
    const analysis = analyzeText(inline);
    expect(analysis.findings).toEqual([]);
    expect(analysis.stats.words).toBe(5);
  });

  test('skips tilde-fenced code blocks too', () => {
    const tilde = ['~~~', 'unleash the tapestry', '~~~', '', 'We utilized the press.'].join('\n');
    const analysis = analyzeText(tilde);
    expect(rulesOf(analysis)).toEqual(['vocabulary-utilize']);
    expect(analysis.findings[0].line).toBe(5);
  });

  test('skips Markdown link URLs while still scanning link text', () => {
    const urlOnly = 'See [the docs](https://example.com/journey/tapestry) for details.';
    expect(analyzeText(urlOnly).findings).toEqual([]);

    const linkText = 'See [the journey](https://example.com/docs) for details.';
    const analysis = analyzeText(linkText);
    expect(rulesOf(analysis)).toEqual(['vocabulary-journey']);
    expect(analysis.findings[0].match).toBe('journey');
  });

  test('handles CRLF line numbers and columns', () => {
    const crlf = 'Line one.\r\nWe utilized the press.\r\n';
    const analysis = analyzeText(crlf);
    const finding = analysis.findings[0];
    expect(finding.rule).toBe('vocabulary-utilize');
    expect(finding.match).toBe('utilized');
    expect(finding.line).toBe(2);
    expect(finding.column).toBe(4);
    expect(finding.index).toBe(crlf.indexOf('utilized'));
  });

  test('handles unicode characters before a finding', () => {
    const unicode = 'Café résumé utilize the press.';
    const analysis = analyzeText(unicode);
    const finding = expectFindingAt(analysis, 'vocabulary-utilize', unicode, 'utilize');
    expect(finding.line).toBe(1);
    expect(finding.column).toBe(13);
  });

  test('locates findings on later lines of multi-paragraph documents', () => {
    const multi = 'First paragraph is clean.\n\nSecond paragraph uses a seamless handover.\n';
    const analysis = analyzeText(multi);
    const finding = analysis.findings.find((item) => item.rule === 'vocabulary-seamless');
    expect(finding).toBeDefined();
    expect(finding.line).toBe(3);
    expect(finding.column).toBe(25);
  });
});

describe('reporting, scoring, and prompts', () => {
  test('findings are sorted by index and summary/score match them', () => {
    const text =
      'We delve into the mix design. As per IS 456 Cl. 16.3.2.1, the cube mean must clear the limit. Studies show 73% of projects fail.';
    const analysis = analyzeText(text);
    expect(rulesOf(analysis)).toEqual([
      'vocabulary-delve',
      'precision-citation',
      'precision-percent',
    ]);
    expect(analysis.summary).toEqual({ total: 3, warning: 1, info: 2 });
    expect(analysis.score).toBe(91);
    const indexes = analysis.findings.map((finding) => finding.index);
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
    for (const finding of analysis.findings) {
      expect(['vocabulary', 'phrase', 'structure', 'precision']).toContain(finding.category);
      expect(['warning', 'info']).toContain(finding.severity);
      expect(finding.line).toBeGreaterThanOrEqual(1);
      expect(finding.column).toBeGreaterThanOrEqual(1);
    }
  });

  test('score clamps at zero', () => {
    const text = Array(25).fill('We delve into the readings.').join(' ');
    const analysis = analyzeText(text);
    expect(analysis.findings.length).toBeGreaterThanOrEqual(20);
    expect(analysis.score).toBe(0);
  });

  test('formatReport renders summary, locations, rules, messages, and matches', () => {
    const analysis = analyzeText(
      'We delve into the mix. As per IS 456 Cl. 16.3.2.1, 73% fail.\n\nGreat question! Use **bold** here.'
    );
    const report = formatReport(analysis);
    expect(report).toContain('AI Slop Report');
    expect(report).toContain('Score: 86/100');
    expect(report).toContain('Findings: 4 (2 warning, 2 info)');
    expect(report).toContain('## Vocabulary');
    expect(report).toContain('## Structure');
    expect(report).toContain('## Precision');
    expect(report).toContain('1:4 [warning] vocabulary-delve');
    expect(report).toContain('3:1 [warning] structure-sycophantic-opener');
    expect(report).toContain('Match: "delve"');
    expect(report).toContain('Match: "IS 456 Cl. 16.3.2.1"');
    expect(report).toContain('Fix:');
  });

  test('formatReport handles empty analyses', () => {
    const report = formatReport(analyzeText('Clean prose only.'));
    expect(report).toContain('Findings: 0 (0 warning, 0 info)');
    expect(report).toContain('No slop findings');
    expect(formatReport(null)).toContain('Findings: 0');
  });

  test('system prompt encodes blocklist, discipline, and output constraints', () => {
    const prompt = buildRewriteSystemPrompt();
    const lower = prompt.toLowerCase();
    for (const term of [
      'delve',
      'tapestry',
      'seamless',
      'leverage',
      'utilize',
      'unlock',
      'unleash',
      'supercharge',
      'game-changer',
      'cutting-edge',
      'state-of-the-art',
      'holistic',
      'meticulously',
      'tirelessly',
      'unwavering',
      'testament to',
      'pivotal',
      'paramount',
      'underscore',
      'bolster',
      'elevate',
      'realm',
      'journey',
      'comprehensive',
      'crucial',
      'navigate',
      'foster',
      'robust',
    ]) {
      expect(lower).toContain(term);
    }
    for (const phrase of [
      "it's not just x, it's y",
      "in today's fast-paced world",
      'ever-evolving landscape',
      'at the end of the day',
      'when it comes to',
      'serves as a',
      'vital/crucial role in',
      'the key to x lies in',
      "let's dive in",
      'buckle up',
      "whether you're a x or a y",
      'rest assured',
      'look no further',
      'not only',
    ]) {
      expect(lower).toContain(phrase);
    }
    expect(lower).toContain('practitioner voice');
    expect(lower).toContain('varied rhythm');
    expect(lower).toContain('claims sized to evidence');
    expect(lower).toContain('preserve markdown structure');
    expect(lower).toContain('headings');
    expect(lower).toContain('tables');
    expect(lower).toContain('code blocks');
    expect(lower).toContain('[verify');
    expect(lower).toContain('return only the rewritten');
    expect(lower).toContain('no preamble');
    expect(lower).toContain('do not fabricate');
    expect(lower).toContain('do not flatten');
  });

  test('user prompt embeds the document text', () => {
    const documentText = '## Heading\n\nWe leverage the platform.';
    const prompt = buildRewriteUserPrompt(documentText);
    expect(prompt).toContain(documentText);
    expect(prompt).toContain('Return ONLY');
    expect(prompt).toContain('[VERIFY:');
  });
});

describe('performance', () => {
  test('analyzes a 50KB document quickly', () => {
    const big = Array(800)
      .fill('The crew poured concrete into the formwork and checked the slump.')
      .join('\n\n');
    expect(big.length).toBeGreaterThan(50000);
    const started = Date.now();
    const analysis = analyzeText(big);
    const elapsed = Date.now() - started;
    expect(analysis.stats.words).toBe(8800);
    expect(analysis.findings).toEqual([]);
    expect(elapsed).toBeLessThan(2000);
  });
});

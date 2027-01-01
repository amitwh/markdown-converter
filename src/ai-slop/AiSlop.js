/**
 * AI slop detection and rewrite prompt helpers for Markdown/text.
 *
 * Implements the `ci-ai-slop-remover` skill rules: vocabulary blocklist with
 * context heuristics (so "financial leverage" and "robust joint detail" survive),
 * phrase tells, structural tells (uniform paragraphs, triads, bullet-itis,
 * sycophantic openers, summary closers, bold inflation, em-dash density, hedging
 * stacks), and fabricated-precision flags (citations/clause numbers and bare
 * percentages).
 *
 * Pure module (no fs/Electron/DOM) so it can be unit-tested directly.
 *
 * Fenced code blocks, inline code spans, and Markdown link URLs are masked with
 * spaces before scanning; every newline and character offset is preserved so
 * findings always point back at the original Markdown line/column.
 *
 * @module AiSlop
 */
'use strict';

const DEFAULT_OPTIONS = {
  maxWordsForUniformity: 800,
  uniformTolerance: 0.1,
  warningPenalty: 5,
  infoPenalty: 2,
};

const LIST_LINE_PATTERN = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\S/;
const FENCE_OPEN_PATTERN = /^[ \t]{0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE_PATTERN = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/;

const ROBUST_MARKETING_NOUNS = new Set([
  'solution',
  'solutions',
  'platform',
  'platforms',
  'framework',
  'frameworks',
  'system',
  'systems',
  'suite',
  'ecosystem',
  'experience',
  'performance',
  'security',
  'feature',
  'features',
  'tool',
  'tools',
  'tooling',
  'app',
  'application',
  'applications',
  'architecture',
  'service',
  'services',
  'pipeline',
  'infrastructure',
  'functionality',
  'capabilities',
  'support',
  'integration',
  'integrations',
  'approach',
  'strategy',
  'methodology',
  'process',
  'processes',
  'workflow',
  'workflows',
  'analytics',
  'api',
  'backend',
  'frontend',
  'operations',
  'governance',
  'compliance',
  'reporting',
  'design',
  'designs',
  'automation',
]);

const LEVERAGE_NOUN_ADJECTIVES = new Set([
  'financial',
  'operating',
  'mechanical',
  'economic',
  'debt',
  'market',
  'gross',
  'net',
  'total',
  'high',
  'low',
  'price',
  'negotiating',
  'bargaining',
]);

const LEVERAGE_OBJECT_WORDS = new Set([
  'the',
  'a',
  'an',
  'our',
  'your',
  'this',
  'these',
  'those',
  'its',
  'their',
  'his',
  'her',
  'my',
  'data',
  'technology',
  'existing',
  'new',
  'company',
  'team',
  'resources',
  'tools',
  'platform',
  'system',
  'systems',
  'process',
  'processes',
  'insights',
  'knowledge',
  'automation',
  'software',
  'hardware',
  'cloud',
  'budget',
  'staff',
  'people',
  'expertise',
  'skills',
  'capabilities',
  'relationships',
  'network',
  'partnerships',
  'assets',
  'infrastructure',
  'workflow',
  'workflows',
]);

const LITERAL_LANDSCAPE_NOUNS = new Set([
  'architecture',
  'architect',
  'architects',
  'design',
  'designs',
  'designer',
  'designers',
  'painting',
  'paintings',
  'painter',
  'gardening',
  'gardener',
  'lighting',
  'photography',
  'photographer',
  'planting',
  'maintenance',
  'construction',
  'drainage',
  'irrigation',
  'materials',
  'material',
  'contractor',
  'contractors',
  'plan',
  'plans',
  'planning',
  'survey',
  'surveying',
  'feature',
  'features',
]);

const LANDSCAPE_METAPHOR_WORDS =
  /(?:ever[-\s]evolving|fast[-\s]paced|rapidly[-\s]changing|ever[-\s]changing|digital|business|technology|technological|competitive|changing|modern|current|evolving|regulatory|market|industry|industrial|global|media|political|economic|startup|ai|software|data|threat|security|financial|tax|legal|privacy|cloud|mobile|retail|energy)/i;

const FOSTER_COLLOCATIONS = new Set([
  'innovation',
  'innovations',
  'culture',
  'growth',
  'collaboration',
  'collaborations',
  'community',
  'communities',
  'creativity',
  'trust',
  'relationship',
  'relationships',
  'excellence',
  'environment',
  'teamwork',
  'engagement',
  'productivity',
  'learning',
  'transformation',
  'change',
  'development',
  'partnership',
  'partnerships',
  'connection',
  'connections',
  'dialogue',
  'inclusion',
  'diversity',
  'ownership',
  'accountability',
]);

const NAVIGATE_METAPHOR_TARGETS = [
  'the complexities',
  'the complexity',
  'the landscape',
  'the challenges',
  'the world',
  'the process',
  'the transition',
  'the future',
  'the intricacies',
  'the nuances',
  'the maze',
  'the waters',
  'the terrain',
  'through the',
  'your way',
  'these challenges',
  'these complexities',
  'this landscape',
  'this process',
  'the changing',
  'the evolving',
  'the unknown',
  'the regulatory',
  'the digital',
  'the market',
  'the industry',
];

/**
 * Vocabulary blocklist rules. Each pattern is global + case-insensitive; rules
 * that need context supply an `accept` predicate. `maxPer300` flags a word only
 * when the document overuses it (roughly one per 300 words).
 */
const SLOP_VOCABULARY = [
  {
    rule: 'vocabulary-delve',
    term: 'delve',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bdelv(?:e|es|ed|ing)\b/gi,
    message: "'delve' is a generated-text tell — use a plain verb that names the action.",
    suggestion:
      "Replace with 'examine', 'check', or the specific action (e.g. 'read the test log').",
  },
  {
    rule: 'vocabulary-tapestry',
    term: 'tapestry',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\btapestr(?:y|ies)\b/gi,
    message: "'tapestry' (especially 'rich tapestry') is a generated-text cliché.",
    suggestion: 'Name the concrete mix, set, or list of things you actually mean.',
  },
  {
    rule: 'vocabulary-leverage',
    term: 'leverage',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bleverag(?:e|es|ed|ing)\b/gi,
    message:
      "'leverage' as a verb is a generated-text tell; keep only the financial/mechanical noun.",
    suggestion: "Replace with 'use', 'build on', or name the actual tool or resource.",
    accept: ({ matched, text, index, end }) => {
      const form = matched.toLowerCase();
      if (/(?:ing|ed|es)$/.test(form)) return true;
      const previous = previousWord(text, index);
      if (LEVERAGE_NOUN_ADJECTIVES.has(previous)) return false;
      const next = nextWord(text, end);
      return LEVERAGE_OBJECT_WORDS.has(next);
    },
  },
  {
    rule: 'vocabulary-utilize',
    term: 'utilize',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\butili[sz](?:e|es|ed|ing)\b/gi,
    message: "'utilize' is padded where 'use' works.",
    suggestion: "Use 'use' unless the sentence needs a more specific verb.",
  },
  {
    rule: 'vocabulary-seamless',
    term: 'seamless',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bseamless(?:ly)?\b/gi,
    message: "'seamless'/'seamlessly' is a generated-text quality claim.",
    suggestion: 'Describe the actual handover, tolerance, or step that works without friction.',
  },
  {
    rule: 'vocabulary-unlock',
    term: 'unlock',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bunlock(?:s|ed|ing)?\b/gi,
    message: "'unlock' is marketing phrasing.",
    suggestion: 'Say what the change enables, with the concrete mechanism.',
  },
  {
    rule: 'vocabulary-unleash',
    term: 'unleash',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bunleash(?:es|ed|ing)?\b/gi,
    message: "'unleash' is marketing phrasing.",
    suggestion: 'State the measurable gain or the action it replaces.',
  },
  {
    rule: 'vocabulary-supercharge',
    term: 'supercharge',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bsupercharg(?:e|es|ed|ing)\b/gi,
    message: "'supercharge' is marketing phrasing.",
    suggestion: 'Name the concrete improvement (cycle time, strength, cost).',
  },
  {
    rule: 'vocabulary-game-changer',
    term: 'game-changer',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bgame[-\s]?chang(?:er|ers|ing)\b/gi,
    message: "'game-changer' is a generated-text superlative.",
    suggestion: 'State what changed and by how much, with the evidence.',
  },
  {
    rule: 'vocabulary-cutting-edge',
    term: 'cutting-edge',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bcutting[-\s]edge\b/gi,
    message: "'cutting-edge' is an unearned claim.",
    suggestion: 'Name the specific equipment, method, or version.',
  },
  {
    rule: 'vocabulary-state-of-the-art',
    term: 'state-of-the-art',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bstate[-\s]of[-\s]the[-\s]art\b/gi,
    message: "'state-of-the-art' is an unearned-claim review — describe the capability.",
    suggestion: 'Name the equipment/method and its actual limit or capability.',
  },
  {
    rule: 'vocabulary-holistic',
    term: 'holistic',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bholistic(?:ally)?\b/gi,
    message: "'holistic' is a generated-text abstraction.",
    suggestion: 'List the parts or state the scope concretely.',
  },
  {
    rule: 'vocabulary-meticulous',
    term: 'meticulous',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bmeticulous(?:ly)?\b/gi,
    message: "'meticulous'/'meticulously' is a generated-text praise word.",
    suggestion: 'Show the check or tolerance instead of praising the care.',
  },
  {
    rule: 'vocabulary-tireless',
    term: 'tireless',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\btireless(?:ly)?\b/gi,
    message: "'tireless'/'tirelessly' is a generated-text praise word.",
    suggestion: 'Say what the crew did and for how long, without the praise.',
  },
  {
    rule: 'vocabulary-unwavering',
    term: 'unwavering',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bunwavering(?:ly)?\b/gi,
    message: "'unwavering' is a generated-text praise word.",
    suggestion: 'Drop the praise and state the commitment or result.',
  },
  {
    rule: 'vocabulary-testament-to',
    term: 'testament to',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\btestament to\b/gi,
    message: "'testament to' is a generated-text frame.",
    suggestion: "Say 'shows' or 'proves' — or state the result and let it speak.",
  },
  {
    rule: 'vocabulary-pivotal',
    term: 'pivotal',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bpivotal\b/gi,
    message: "'pivotal' is a generated-text emphasis word.",
    suggestion: 'State the consequence or dependency directly.',
  },
  {
    rule: 'vocabulary-crucial',
    term: 'crucial',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bcrucial(?:ly)?\b/gi,
    message:
      "'crucial' is overused as emphasis; keep it only where the point is literally decisive.",
    suggestion:
      "Use 'essential', 'limiting', or name the consequence, and cut the repeated emphasis.",
    maxPer300: 1,
  },
  {
    rule: 'vocabulary-navigate',
    term: 'navigate',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bnavigat(?:e|es|ed|ing)\b/gi,
    message: "'navigate' is metaphorical here; literal navigation is fine.",
    suggestion: "Use 'handle', 'work through', or name the obstacle.",
    accept: ({ text, end }) => {
      const following = text
        .slice(end, end + 48)
        .toLowerCase()
        .replace(/\s+/g, ' ');
      return NAVIGATE_METAPHOR_TARGETS.some((target) => following.startsWith(` ${target}`));
    },
  },
  {
    rule: 'vocabulary-underscore',
    term: 'underscore',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bunderscor(?:e|es|ed|ing)\b/gi,
    message: "'underscore' as a verb is generated-text filler.",
    suggestion: "Use 'show' or 'confirm' and point at the evidence.",
  },
  {
    rule: 'vocabulary-bolster',
    term: 'bolster',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bbolster(?:s|ed|ing)?\b/gi,
    message: "'bolster' is generated-text filler.",
    suggestion: "Use 'support', 'strengthen', or name what the evidence does.",
  },
  {
    rule: 'vocabulary-paramount',
    term: 'paramount',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bparamount\b/gi,
    message: "'paramount' is an inflated priority claim.",
    suggestion: "State the priority or rule plainly (e.g. 'We stop the pour if ...').",
  },
  {
    rule: 'vocabulary-landscape',
    term: 'landscape',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\blandscap(?:e|es)\b/gi,
    message:
      "'landscape' used metaphorically is a generated-text cliché; literal/physical landscape is fine.",
    suggestion: 'Name the actual field, market, or standard (e.g. "concrete mix design").',
    accept: ({ text, index, end }) => {
      const next = nextWord(text, end);
      if (LITERAL_LANDSCAPE_NOUNS.has(next)) return false;
      const previous = previousWord(text, index);
      if (LANDSCAPE_METAPHOR_WORDS.test(previous)) return true;
      const before = text.slice(Math.max(0, index - 40), index);
      if (LANDSCAPE_METAPHOR_WORDS.test(before)) return true;
      const after = text.slice(end, end + 12);
      return /^\s+of\b/i.test(after);
    },
  },
  {
    rule: 'vocabulary-realm',
    term: 'realm',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\brealm(?:s)?\b/gi,
    message: "'realm' is a generated-text abstraction.",
    suggestion: "Say 'field', 'scope', or name the actual topic.",
  },
  {
    rule: 'vocabulary-elevate',
    term: 'elevate',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\belevat(?:e|es|ed|ing)\b/gi,
    message: "'elevate' is marketing phrasing.",
    suggestion: 'Name the concrete improvement and who measured it.',
  },
  {
    rule: 'vocabulary-foster',
    term: 'foster',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bfoster(?:s|ed|ing)?\b/gi,
    message:
      "'foster' in a marketing collocation is a generated-text tell; 'foster care' and similar are fine.",
    suggestion: "Use 'build' or 'grow' when that is what you mean.",
    accept: ({ text, end }) => {
      const following = text.slice(end, end + 60);
      const match = /^[ \t]+(?:(?:a|an|the)[ \t]+)?([A-Za-z][A-Za-z-]*)/i.exec(following);
      return Boolean(match && FOSTER_COLLOCATIONS.has(match[1].toLowerCase()));
    },
  },
  {
    rule: 'vocabulary-robust',
    term: 'robust',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\brobust(?:ly)?\b/gi,
    message:
      "'robust' in a marketing sense is an unearned-claim review; technical senses like 'robust joint detail' are fine.",
    suggestion: 'Describe the load case, tolerance, or failure mode the design handles.',
    accept: ({ text, end }) => ROBUST_MARKETING_NOUNS.has(nextWord(text, end)),
  },
  {
    rule: 'vocabulary-comprehensive',
    term: 'comprehensive',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bcomprehensive(?:ly)?\b/gi,
    message: "'comprehensive' is an unearned-claim review — say what is covered.",
    suggestion: 'Name the scope or list the coverage instead of claiming completeness.',
  },
  {
    rule: 'vocabulary-journey',
    term: 'journey',
    category: 'vocabulary',
    severity: 'warning',
    pattern: /\bjourney(?:s|ed|ing)?\b/gi,
    message: "'journey' used metaphorically is a generated-text tell; literal travel is fine.",
    suggestion: 'Name the phases or events instead.',
  },
];

const SLOP_PHRASES = [
  {
    rule: 'phrase-not-just',
    category: 'phrase',
    severity: 'warning',
    pattern:
      /\bit(?:'|’)s not (?:just|only)\b[^.\n]{0,140}?(?:,\s*(?:it(?:'|’)s|but)\b)|\bit(?:'|’)s not (?:just|only)\b/gi,
    message: '"it\'s not just X, it\'s Y" is a generated-text rhetorical frame.',
    suggestion: 'State the claim directly without the contrast frame.',
  },
  {
    rule: 'phrase-fast-paced-world',
    category: 'phrase',
    severity: 'warning',
    pattern: /\bin today(?:'|’)s fast[-\s]paced\b/gi,
    message: '"in today\'s fast-paced world" is a filler opener.',
    suggestion: 'Delete the frame and open with the claim.',
  },
  {
    rule: 'phrase-ever-evolving-landscape',
    category: 'phrase',
    severity: 'warning',
    pattern: /\bever[-\s]evolving landscape(?: of)?\b/gi,
    message: "'ever-evolving landscape' is a generated-text cliché.",
    suggestion: 'Name the actual field, market, or standard you mean.',
  },
  {
    rule: 'phrase-at-end-of-day',
    category: 'phrase',
    severity: 'warning',
    pattern: /\bat the end of the day\b/gi,
    message: '"at the end of the day" is filler.',
    suggestion: "Cut it or say 'in practice' and state the point directly.",
  },
  {
    rule: 'phrase-when-it-comes-to',
    category: 'phrase',
    severity: 'warning',
    pattern: /\bwhen it comes to\b/gi,
    message: '"when it comes to" opens with a frame instead of the claim.',
    suggestion: "Rewrite as 'For X, ...' or start with the subject.",
    accept: ({ text, index }) => isParagraphStart(text, index),
  },
  {
    rule: 'phrase-serves-as',
    category: 'phrase',
    severity: 'warning',
    pattern: /\bserves? as\b/gi,
    message: '"serves as a" is a padded linking phrase.',
    suggestion: "Use 'is' or a concrete verb (e.g. 'The plant is the benchmark').",
  },
  {
    rule: 'phrase-acts-as',
    category: 'phrase',
    severity: 'warning',
    pattern: /\bacts? as an?\b/gi,
    message: '"acts as a" (metaphorical) pads the verb.',
    suggestion: "Use 'is' or the literal verb; keep it only for a literal function.",
  },
  {
    rule: 'phrase-vital-role',
    category: 'phrase',
    severity: 'warning',
    pattern: /\bplays? (?:a\s+)?(?:vital|crucial|key|pivotal)\s+role in\b/gi,
    message: '"plays a vital/crucial role in" is a generated-text frame.',
    suggestion: "Say what it does: 'Curing raises strength gain.'",
  },
  {
    rule: 'phrase-key-lies-in',
    category: 'phrase',
    severity: 'warning',
    pattern: /\bthe key to\b[^.\n]{1,80}?\blies in\b/gi,
    message: '"the key to X lies in" is a rhetorical frame.',
    suggestion: "State the cause directly: 'Moisture control sets strength.'",
  },
  {
    rule: 'phrase-lets-dive-in',
    category: 'phrase',
    severity: 'warning',
    pattern: /\blet(?:'|’)s dive (?:in|into)\b/gi,
    message: '"let\'s dive in" is a chatty filler opener.',
    suggestion: 'Delete it and start with the content.',
  },
  {
    rule: 'phrase-buckle-up',
    category: 'phrase',
    severity: 'warning',
    pattern: /\bbuckle up\b/gi,
    message: '"buckle up" is conversational filler.',
    suggestion: 'Delete it and start with the content.',
  },
  {
    rule: 'phrase-whether-youre',
    category: 'phrase',
    severity: 'warning',
    pattern: /\bwhether you(?:'|’)re (?:a|an) [^.\n]{1,60}? or (?:a|an) [^.\n]{1,60}?\b/gi,
    message: '"whether you\'re a X or a Y" is a generated-text audience frame.',
    suggestion: 'Address the reader once and state what applies to both cases.',
  },
  {
    rule: 'phrase-rest-assured',
    category: 'phrase',
    severity: 'warning',
    pattern: /\brest assured\b/gi,
    message: '"rest assured" is filler.',
    suggestion: 'Delete it or state the fact plainly.',
  },
  {
    rule: 'phrase-look-no-further',
    category: 'phrase',
    severity: 'warning',
    pattern: /\blook no further\b/gi,
    message: '"look no further" is marketing filler.',
    suggestion: 'Delete it and state what the product or process does.',
  },
  {
    rule: 'phrase-not-only-but',
    category: 'phrase',
    severity: 'warning',
    pattern: /\bnot only\b[^.\n]{1,160}?\bbut\b/gi,
    message: '"not only ..., but ..." is a generated-text parallelism tic.',
    suggestion: 'Split into two plain sentences or state the main point first.',
  },
];

const SYCOPHANTIC_OPENER =
  /^(?:(?:great|excellent|good|fantastic|wonderful|terrific)[ \t]+(?:question|point|catch|idea|insight)|absolutely|that(?:'|’)s[ \t]+(?:a[ \t]+)?(?:great|excellent|good|valid|fair|important|insightful)[ \t]+(?:question|point|catch|observation)|you(?:'|’)re[ \t]+absolutely[ \t]+(?:right|correct)|i(?:'|’)d[ \t]+be[ \t]+(?:happy|glad|delighted)[ \t]+to[ \t]+help)(?:[!,.:]+)?(?=[ \t]|$)/i;

const SUMMARY_CLOSER_OPENER =
  /^(?:in conclusion|to summarize|in summary|to sum up|summing up|in closing|all in all|ultimately)(?=[,.:!]|[ \t]|$)/i;

const HEDGING_REGEX =
  /\b(?:may|might|could|would|can|should)[ \t]+(?:possibly|perhaps|potentially|conceivably|arguably)(?:[ \t]+(?:possibly|perhaps|potentially|conceivably))?\b|\b(?:maybe|perhaps|possibly|potentially|conceivably)[ \t]+(?:maybe|perhaps|possibly|potentially|conceivably)\b/gi;

const TRIAD_REGEX =
  /\b([A-Za-z][A-Za-z'’-]*(?:[ \t]+[A-Za-z][A-Za-z'’-]*){0,2}),[ \t]+([A-Za-z][A-Za-z'’-]*(?:[ \t]+[A-Za-z][A-Za-z'’-]*){0,2}),?[ \t]+(?:and|or)[ \t]+([A-Za-z][A-Za-z'’-]*(?:[ \t]+[A-Za-z][A-Za-z'’-]*){0,2})\b/g;

const BOLD_REGEX = /(?<![A-Za-z0-9_])(\*\*|__)(?=\S)([^\n]*?\S)\1(?![A-Za-z0-9_])/g;

const CITATION_REGEX =
  /\b(?:IS|ISO|EN|BS(?:[-\s]?EN)?|ASTM|ACI|AS|NZS|DIN|JIS)\s*:?\s*[A-Z]?\s?\d+(?:[.\-:]\d+)*(?:\s*(?:[Pp]art|[Cc]lause|[Cc]l\.?|[Ss]ection|[Ss]ec\.?|[Tt]able|[Aa]nnex(?:ure)?|§)\s*[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)*\b/g;

const CLAUSE_REGEX = /\b(?:[Cc]l\.?|[Cc]lause|[Ss]ection|[Ss]ec\.?|§)[ \t]*\d+(?:\.\d+)+\b/g;

const PERCENT_REGEX = /\b\d+(?:\.\d+)?[ \t]?%/g;

const PRECISION_CUE_REGEX =
  /\b(?:according to|source[sd]?|survey(?:ed|s)?(?: of)?|n[ \t]*=[ \t]*\d+|batch(?:es)?|sample[ds]?|report(?:ed|s)?|mean|median|measured|measurements?|dataset|data set|tested|audit(?:ed)?|census|record(?:ed|s)?|log(?:ged|s)?)\b/i;

/**
 * Combined case-insensitive slop pattern for CI/hooks (adapted from the skill's
 * grep-able list). Context heuristics live in `analyzeText`; this regex is the
 * broad first-pass grep.
 */
const SLOP_PATTERN_SOURCE = [
  '\\bdelv(?:e|es|ed|ing)\\b',
  '\\btapestr(?:y|ies)\\b',
  '\\bleverag(?:e|es|ed|ing)\\b',
  '\\butili[sz](?:e|es|ed|ing)\\b',
  '\\bseamless(?:ly)?\\b',
  '\\bunlock(?:s|ed|ing)?\\b',
  '\\bunleash(?:es|ed|ing)?\\b',
  '\\bsupercharg(?:e|es|ed|ing)\\b',
  '\\bgame[\\s-]?chang(?:er|ers|ing)\\b',
  '\\bcutting[\\s-]edge\\b',
  '\\bstate[\\s-]of[\\s-]the[\\s-]art\\b',
  '\\bholistic(?:ally)?\\b',
  '\\bmeticulous(?:ly)?\\b',
  '\\btireless(?:ly)?\\b',
  '\\bunwavering(?:ly)?\\b',
  '\\btestament to\\b',
  '\\bpivotal\\b',
  '\\bparamount\\b',
  '\\bever[\\s-]evolving\\b',
  '\\bfast[\\s-]paced world\\b',
  "it['’]s not (?:just|only)\\b",
  '\\bnot only\\b',
  "\\blet['’]s dive (?:in|into)\\b",
  '\\bbuckle up\\b',
  '\\brest assured\\b',
  '\\blook no further\\b',
  '\\bplays? (?:a )?(?:vital|crucial|key|pivotal) role in\\b',
  '\\bnavigat(?:e|es|ed|ing) the (?:complexities|landscape|challenges|world|process|transition)\\b',
  '\\bjourney(?:s|ed|ing)?\\b',
  '\\brealm(?:s)?\\b',
  '\\belevat(?:e|es|ed|ing)\\b',
  '\\bfoster(?:s|ed|ing)?\\b',
  '\\brobust(?:ly)?\\b',
  '\\bcomprehensive(?:ly)?\\b',
  '\\bcrucial(?:ly)?\\b',
  '\\bunderscor(?:e|es|ed|ing)\\b',
  '\\bbolster(?:s|ed|ing)?\\b',
  '\\blandscap(?:e|es)\\b',
  '\\bwhen it comes to\\b',
  '\\bserves? as\\b',
  '\\bacts? as an?\\b',
  '\\bin conclusion\\b',
  '\\bto summarize\\b',
  '\\bin summary\\b',
  '\\bultimately\\b',
  '\\b(?:IS|ISO|EN|BS|ASTM|ACI|DIN|JIS)\\s*:?\\s*[A-Z]?\\d+',
].join('|');

/**
 * Return the combined case-insensitive slop regex for CI/hooks.
 * @returns {RegExp}
 */
function getSlopRegex() {
  return new RegExp(SLOP_PATTERN_SOURCE, 'i');
}

// ---------------------------------------------------------------------------
// Text utilities
// ---------------------------------------------------------------------------

function forEachMatch(pattern, text, callback) {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const regex = new RegExp(pattern.source, flags);
  let match = regex.exec(text);
  while (match !== null) {
    callback(match);
    if (match[0].length === 0) regex.lastIndex += 1;
    match = regex.exec(text);
  }
}

function nextWord(text, end) {
  const match = /^[ \t]+([A-Za-z][A-Za-z-]*)/.exec(text.slice(end, end + 48));
  return match ? match[1].toLowerCase() : '';
}

function previousWord(text, index) {
  const before = text.slice(Math.max(0, index - 48), index);
  const match = /([A-Za-z][A-Za-z-]*)[ \t]+$/.exec(before);
  return match ? match[1].toLowerCase() : '';
}

function getLines(text) {
  const lines = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text[i] === '\n') {
      if (i === text.length && start === text.length && lines.length > 0) break;
      let end = i;
      if (end > start && text[end - 1] === '\r') end -= 1;
      lines.push({ start, end, content: text.slice(start, end) });
      start = i + 1;
    }
  }
  return lines;
}

function countWords(text) {
  const matches = text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu);
  return matches ? matches.length : 0;
}

function roundTo(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function isParagraphStart(text, index) {
  const prefix = text.slice(0, index);
  const boundary = /\n[ \t]*\r?\n/g;
  let lastEnd = 0;
  let match = boundary.exec(prefix);
  while (match !== null) {
    lastEnd = match.index + match[0].length;
    match = boundary.exec(prefix);
  }
  const before = prefix.slice(lastEnd);
  return /^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)?$/.test(before);
}

// ---------------------------------------------------------------------------
// Masking (preserves length and newlines)
// ---------------------------------------------------------------------------

function maskChars(chars, start, end) {
  for (let i = start; i < end; i++) {
    if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
  }
}

function maskMarkdown(text) {
  const chars = text.split('');

  // 1. Fenced code blocks (``` / ~~~), including the fence lines.
  let fenceChar = '';
  let fenceLen = 0;
  for (const line of getLines(text)) {
    if (fenceLen > 0) {
      maskChars(chars, line.start, line.end);
      const close = FENCE_CLOSE_PATTERN.exec(line.content);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    const open = FENCE_OPEN_PATTERN.exec(line.content);
    if (open) {
      fenceChar = open[1][0];
      fenceLen = open[1].length;
      maskChars(chars, line.start, line.end);
    }
  }

  // 2. Inline code spans (`...`), never crossing a newline.
  const afterFence = chars.join('');
  forEachMatch(/(`+)([^`\n]*?)\1/g, afterFence, (match) => {
    maskChars(chars, match.index, match.index + match[0].length);
  });

  // 3. Markdown link/image URLs inside ](...), keeping the link text.
  const afterInline = chars.join('');
  forEachMatch(/\]\(([^)\n]*)\)/g, afterInline, (match) => {
    maskChars(chars, match.index + 2, match.index + match[0].length - 1);
  });

  return chars.join('');
}

// ---------------------------------------------------------------------------
// Block parsing
// ---------------------------------------------------------------------------

function finalizeBlock(block, original, masked) {
  const maskedText = masked.slice(block.start, block.end);
  const firstLine = (block.lines[0] || '').trim();
  let type = 'prose';
  if (block.isCode) type = 'code';
  else if (/^#{1,6}(?:\s|$)/.test(firstLine)) type = 'heading';
  else if (/^>\s?/.test(firstLine)) type = 'quote';
  else if (LIST_LINE_PATTERN.test(block.lines[0] || '')) type = 'list';
  else if (block.lines[0] && block.lines[0].includes('|')) {
    if (block.lines.some((line) => /^\s*\|?\s*:?-{3,}:?\s*(?:\||$)/.test(line))) type = 'table';
  }
  const leading = maskedText.search(/\S/);
  const contentStart = leading === -1 ? block.start : block.start + leading;
  const trimmedEnd = maskedText.trimEnd().length;
  const contentEnd = block.start + trimmedEnd;
  return {
    start: block.start,
    end: block.end,
    lines: block.lines,
    isCode: block.isCode,
    maskedText,
    type,
    contentStart,
    contentEnd,
    wordCount: countWords(maskedText),
  };
}

function parseBlocks(original, masked) {
  const lines = getLines(original);
  const raw = [];
  let current = null;
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  const flush = () => {
    if (current) {
      raw.push(current);
      current = null;
    }
  };

  for (const line of lines) {
    const content = line.content;
    let blank = false;
    if (inFence) {
      const close = FENCE_CLOSE_PATTERN.exec(content);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        inFence = false;
      }
    } else {
      const open = FENCE_OPEN_PATTERN.exec(content);
      if (open) {
        inFence = true;
        fenceChar = open[1][0];
        fenceLen = open[1].length;
      } else {
        blank = content.trim().length === 0;
      }
    }
    if (blank) {
      flush();
      continue;
    }
    if (!current) {
      current = {
        start: line.start,
        end: line.end,
        lines: [content],
        isCode: FENCE_OPEN_PATTERN.test(content),
      };
    } else {
      current.end = line.end;
      current.lines.push(content);
    }
  }
  flush();

  return raw.map((block) => finalizeBlock(block, original, masked));
}

function collectBullets(masked) {
  const bullets = [];
  for (const line of getLines(masked)) {
    if (!LIST_LINE_PATTERN.test(line.content)) continue;
    const trimmedStart = line.content.length - line.content.trimStart().length;
    const index = line.start + trimmedStart;
    const rest = line.content.slice(trimmedStart).replace(/^(?:[-*+]|\d+[.)])[ \t]+/, '');
    bullets.push({
      index,
      lineEnd: line.end,
      boldLeadIn: /^(?:\*\*|__)[^*_\n]+(?:\*\*|__)/.test(rest),
    });
  }
  return bullets;
}

function collectBoldMatches(masked) {
  const matches = [];
  forEachMatch(BOLD_REGEX, masked, (match) => {
    matches.push({ index: match.index, end: match.index + match[0].length });
  });
  return matches;
}

function collectEmDashes(masked) {
  const positions = [];
  let index = masked.indexOf('—');
  while (index !== -1) {
    positions.push(index);
    index = masked.indexOf('—', index + 1);
  }
  return positions;
}

function collectTriads(masked) {
  const matches = [];
  forEachMatch(TRIAD_REGEX, masked, (match) => {
    matches.push({ index: match.index, end: match.index + match[0].length });
  });
  return matches;
}

function countSentences(proseBlocks) {
  let count = 0;
  for (const block of proseBlocks) {
    const text = block.maskedText.trim();
    if (!text) continue;
    const parts = text.split(/[.!?]+(?:\s+|$)/).filter((part) => part.trim().length > 0);
    count += parts.length;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Rule detectors
// ---------------------------------------------------------------------------

function scanVocabulary(masked, original, words, addFinding) {
  for (const rule of SLOP_VOCABULARY) {
    const candidates = [];
    forEachMatch(rule.pattern, masked, (match) => {
      const matched = match[0];
      const end = match.index + matched.length;
      if (rule.accept && !rule.accept({ matched, text: masked, index: match.index, end })) return;
      candidates.push({ index: match.index, end });
    });
    if (candidates.length === 0) continue;
    if (rule.maxPer300) {
      const limit = Math.max(1, Math.floor((words / 300) * rule.maxPer300));
      if (candidates.length <= limit) continue;
    }
    for (const candidate of candidates) {
      addFinding({
        rule: rule.rule,
        category: 'vocabulary',
        severity: rule.severity || 'warning',
        message: rule.message,
        suggestion: rule.suggestion,
        match: original.slice(candidate.index, candidate.end),
        index: candidate.index,
      });
    }
  }
}

function scanPhrases(masked, original, addFinding) {
  for (const rule of SLOP_PHRASES) {
    forEachMatch(rule.pattern, masked, (match) => {
      const end = match.index + match[0].length;
      if (
        rule.accept &&
        !rule.accept({ matched: match[0], text: masked, index: match.index, end })
      ) {
        return;
      }
      addFinding({
        rule: rule.rule,
        category: 'phrase',
        severity: rule.severity || 'warning',
        message: rule.message,
        suggestion: rule.suggestion,
        match: original.slice(match.index, end),
        index: match.index,
      });
    });
  }
}

function detectUniformParagraphs(proseBlocks, totalWords, original, options, addFinding) {
  if (totalWords >= options.maxWordsForUniformity) return;
  const paragraphs = proseBlocks.filter((block) => block.wordCount > 0);
  let lastFlagged = -1;
  for (let i = 0; i + 2 < paragraphs.length; i++) {
    if (i <= lastFlagged) continue;
    const counts = [
      paragraphs[i].wordCount,
      paragraphs[i + 1].wordCount,
      paragraphs[i + 2].wordCount,
    ];
    const min = Math.min(...counts);
    const max = Math.max(...counts);
    if (min === 0 || max / min > 1 + options.uniformTolerance) continue;
    const block = paragraphs[i];
    const index = block.contentStart;
    addFinding({
      rule: 'structure-uniform-paragraphs',
      category: 'structure',
      severity: 'warning',
      message: `Three consecutive paragraphs are nearly the same length (~${Math.round(
        (min + max) / 2
      )} words each); uniform blocks read machine-made.`,
      suggestion:
        'Vary paragraph length — mix short, punchy paragraphs with longer explanatory ones.',
      match: original.slice(index, Math.min(block.contentEnd, index + 60)),
      index,
    });
    lastFlagged = i + 2;
  }
}

function detectTriads(triadMatches, original, blocks, addFinding) {
  if (triadMatches.length === 0) return;
  const blockOf = (index) => blocks.find((block) => index >= block.start && index < block.end);
  const paragraphCounts = new Map();
  for (const match of triadMatches) {
    const block = blockOf(match.index);
    const key = block ? block.start : -1;
    paragraphCounts.set(key, (paragraphCounts.get(key) || 0) + 1);
  }
  const excessiveParagraphs = new Set();
  for (const [key, count] of paragraphCounts) {
    if (count >= 2) excessiveParagraphs.add(key);
  }
  const excessiveDocument = triadMatches.length >= 3;
  if (!excessiveDocument && excessiveParagraphs.size === 0) return;
  for (const match of triadMatches) {
    const block = blockOf(match.index);
    const key = block ? block.start : -1;
    if (!excessiveDocument && !excessiveParagraphs.has(key)) continue;
    const message = excessiveDocument
      ? `Rule-of-three tic: ${triadMatches.length} triads in this document. Triads everywhere read generated; keep only the ones that earn their place.`
      : 'Rule-of-three tic: two triads in one paragraph. Break the pattern; keep a triad only when it earns its place.';
    addFinding({
      rule: 'structure-rule-of-three',
      category: 'structure',
      severity: 'warning',
      message,
      suggestion:
        'Break most triads into two items or ordinary prose; keep at most one justified triad.',
      match: original.slice(match.index, match.end),
      index: match.index,
    });
  }
}

function detectBullets(blocks, bullets, words, original, addFinding) {
  const listWords = blocks
    .filter((block) => block.type === 'list')
    .reduce((sum, block) => sum + block.wordCount, 0);
  const highDensity = bullets.length >= 5 && words > 0 && listWords * 2 >= words;
  if (highDensity) {
    const first = bullets[0];
    addFinding({
      rule: 'structure-bullet-density',
      category: 'structure',
      severity: 'warning',
      message: `Bullet-itis: ${bullets.length} bullet items carry ${listWords} of ${words} words; prose carries reasoning and bullets carry parallel items.`,
      suggestion:
        'Turn the reasoning back into prose paragraphs and keep bullets only for genuinely parallel items.',
      match: original.slice(first.index, first.lineEnd),
      index: first.index,
    });
  }
  const boldLeadIns = bullets.filter((bullet) => bullet.boldLeadIn);
  if (boldLeadIns.length >= 4) {
    const first = boldLeadIns[0];
    addFinding({
      rule: 'structure-bold-lead-in-bullets',
      category: 'structure',
      severity: 'warning',
      message: `Bold-lead-in bullets: ${boldLeadIns.length} bullets open with a bolded label, a common generated-list pattern.`,
      suggestion:
        'Drop the bold labels and write the bullet as a plain sentence, or convert the list to prose.',
      match: original.slice(first.index, first.lineEnd),
      index: first.index,
    });
  }
}

function detectBoldDensity(boldMatches, blocks, stats, original, addFinding) {
  const emitted = new Set();
  const emit = (match, message) => {
    if (emitted.has(match.index)) return;
    emitted.add(match.index);
    addFinding({
      rule: 'structure-bold-density',
      category: 'structure',
      severity: 'warning',
      message,
      suggestion:
        'Bold only the one thing per section worth finding by skim; remove the rest of the emphasis.',
      match: original.slice(match.index, match.end),
      index: match.index,
    });
  };
  if (stats.words > 0 && boldMatches.length >= 2 && boldMatches.length * 50 > stats.words) {
    emit(
      boldMatches[0],
      `Emphasis inflation: ${boldMatches.length} bold spans across ${stats.words} words (more than one per 50 words).`
    );
  }
  for (const block of blocks) {
    if (block.type === 'code') continue;
    const inBlock = boldMatches.filter(
      (match) => match.index >= block.start && match.index < block.end
    );
    if (inBlock.length > 3) {
      emit(
        inBlock[0],
        `Emphasis inflation: ${inBlock.length} bold spans in one paragraph (more than three).`
      );
    }
  }
}

function detectEmDashes(blocks, emDashPositions, words, original, addFinding) {
  if (emDashPositions.length > 2 && words > 0 && (emDashPositions.length / words) * 300 > 2) {
    const index = emDashPositions[2];
    addFinding({
      rule: 'structure-em-dash-density',
      category: 'structure',
      severity: 'warning',
      message: `${emDashPositions.length} em-dash asides in ${words} words (${roundTo(
        (emDashPositions.length / words) * 300,
        1
      )} per 300 words); the threshold is about two per 300.`,
      suggestion: 'Cut most em-dash asides; use commas, parentheses, or a second sentence.',
      match: original.slice(index, index + 1),
      index,
    });
  }
  for (const block of blocks) {
    if (block.type !== 'prose' && block.type !== 'quote') continue;
    const inBlock = emDashPositions.filter((pos) => pos >= block.start && pos < block.end);
    for (const index of inBlock.slice(1)) {
      addFinding({
        rule: 'structure-em-dash-per-paragraph',
        category: 'structure',
        severity: 'warning',
        message: 'More than one em-dash aside in a paragraph (keep at most one).',
        suggestion: 'Replace the extra em-dash aside with commas or parentheses, or drop it.',
        match: original.slice(index, index + 1),
        index,
      });
    }
  }
}

function detectHedgingStacks(masked, original, addFinding) {
  forEachMatch(HEDGING_REGEX, masked, (match) => {
    const end = match.index + match[0].length;
    addFinding({
      rule: 'structure-hedging-stack',
      category: 'structure',
      severity: 'warning',
      message: `Hedging stack ("${match[0]}") — collapse to one deliberate qualifier sized to the evidence.`,
      suggestion:
        'Pick a single qualifier ("may", "likely", "usually") that matches the evidence strength.',
      match: original.slice(match.index, end),
      index: match.index,
    });
  });
}

function detectSycophanticOpeners(blocks, original, addFinding) {
  for (const block of blocks) {
    if (block.type !== 'prose' && block.type !== 'quote') continue;
    const trimmed = block.maskedText.trimStart();
    const match = SYCOPHANTIC_OPENER.exec(trimmed);
    if (!match) continue;
    const index = block.contentStart;
    addFinding({
      rule: 'structure-sycophantic-opener',
      category: 'structure',
      severity: 'warning',
      message: 'Sycophantic opener — delete it and start with the answer or claim.',
      suggestion: 'Remove the flattery; open with the answer, decision, or first fact.',
      match: original.slice(index, Math.min(index + match[0].length, block.contentEnd)),
      index,
    });
  }
}

function detectSummaryCloser(blocks, original, addFinding) {
  const contentBlocks = blocks.filter((block) => block.type !== 'code');
  if (contentBlocks.length === 0) return;
  const last = contentBlocks[contentBlocks.length - 1];
  if (last.type !== 'prose' && last.type !== 'quote') return;
  const trimmed = last.maskedText.trimStart();
  const match = SUMMARY_CLOSER_OPENER.exec(trimmed);
  if (!match) return;
  const index = last.contentStart;
  addFinding({
    rule: 'structure-summary-closer',
    category: 'structure',
    severity: 'warning',
    message:
      "Summary-for-summary's-sake closer — end with the action or decision instead of restating the point.",
    suggestion: 'Cut the recap and close with what the reader should do, decide, or check.',
    match: original.slice(index, Math.min(index + match[0].length, last.contentEnd)),
    index,
  });
}

function buildSentenceStarts(text) {
  const starts = [0];
  const boundary = /[.!?](?=\s|$)|\n/g;
  let match = boundary.exec(text);
  while (match !== null) {
    const next = match.index + 1;
    if (next < text.length) starts.push(next);
    match = boundary.exec(text);
  }
  return starts;
}

function sentenceRange(starts, text, index) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid] <= index) low = mid;
    else high = mid - 1;
  }
  const start = starts[low];
  const end = low + 1 < starts.length ? starts[low + 1] : text.length;
  return text.slice(start, end);
}

function detectPrecision(masked, original, addFinding) {
  const citationRanges = [];
  forEachMatch(CITATION_REGEX, masked, (match) => {
    const end = match.index + match[0].length;
    citationRanges.push({ start: match.index, end });
    addFinding({
      rule: 'precision-citation',
      category: 'precision',
      severity: 'info',
      message: `Citation or clause number "${match[0]}" must be verified against the current standard or removed; generated drafts invent clause numbers.`,
      suggestion: `Verify against the source, or replace with [VERIFY: ${match[0]}].`,
      match: original.slice(match.index, end),
      index: match.index,
    });
  });

  forEachMatch(CLAUSE_REGEX, masked, (match) => {
    const end = match.index + match[0].length;
    const overlaps = citationRanges.some((range) => match.index < range.end && end > range.start);
    if (overlaps) return;
    addFinding({
      rule: 'precision-clause',
      category: 'precision',
      severity: 'info',
      message: `Bare clause reference "${match[0]}" — verify it exists in the cited standard.`,
      suggestion: `Verify the clause number or mark [VERIFY: ${match[0]}].`,
      match: original.slice(match.index, end),
      index: match.index,
    });
  });

  const sentenceStarts = buildSentenceStarts(masked);
  forEachMatch(PERCENT_REGEX, masked, (match) => {
    const end = match.index + match[0].length;
    const sentence = sentenceRange(sentenceStarts, masked, match.index);
    if (PRECISION_CUE_REGEX.test(sentence)) return;
    addFinding({
      rule: 'precision-percent',
      category: 'precision',
      severity: 'info',
      message: `Bare statistic "${match[0]}" — name the base and source, verify it, or remove it.`,
      suggestion: `State the base and source (e.g. "of 40 batches, per the lab report") or mark [VERIFY: ${match[0]}].`,
      match: original.slice(match.index, end),
      index: match.index,
    });
  });
}

// ---------------------------------------------------------------------------
// Analysis entry point
// ---------------------------------------------------------------------------

function emptyStats() {
  return {
    words: 0,
    sentences: 0,
    paragraphs: 0,
    emDashes: 0,
    emDashPer300Words: 0,
    boldSpans: 0,
    bulletItems: 0,
    proseBlocks: 0,
    triads: 0,
  };
}

function emptyAnalysis() {
  return {
    findings: [],
    stats: emptyStats(),
    summary: { total: 0, warning: 0, info: 0 },
    score: 100,
  };
}

function buildLocator(original) {
  const lineStarts = [0];
  for (let i = 0; i < original.length; i++) {
    if (original[i] === '\n') lineStarts.push(i + 1);
  }
  return (index) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid] <= index) low = mid;
      else high = mid - 1;
    }
    return { line: low + 1, column: index - lineStarts[low] + 1 };
  };
}

function buildAnalysis(findings, stats, options = DEFAULT_OPTIONS) {
  let warning = 0;
  let info = 0;
  for (const finding of findings) {
    if (finding.severity === 'info') info += 1;
    else warning += 1;
  }
  const score = Math.max(
    0,
    Math.min(100, Math.round(100 - warning * options.warningPenalty - info * options.infoPenalty))
  );
  return {
    findings,
    stats,
    summary: { total: findings.length, warning, info },
    score,
  };
}

/**
 * Analyze Markdown/text for AI slop tells.
 *
 * @param {string} markdown
 * @param {object} [options]
 * @param {number} [options.maxWordsForUniformity=800]
 * @param {number} [options.uniformTolerance=0.1]
 * @param {number} [options.warningPenalty=5]
 * @param {number} [options.infoPenalty=2]
 * @returns {{findings: object[], stats: object, summary: object, score: number}}
 */
function analyzeText(markdown, options = {}) {
  if (typeof markdown !== 'string' || markdown.trim().length === 0) {
    return emptyAnalysis();
  }
  const opts = { ...DEFAULT_OPTIONS, ...(options || {}) };
  const original = markdown;
  const masked = maskMarkdown(original);
  const blocks = parseBlocks(original, masked);
  const bullets = collectBullets(masked);
  const boldMatches = collectBoldMatches(masked);
  const emDashPositions = collectEmDashes(masked);
  const triadMatches = collectTriads(masked);
  const words = countWords(masked);
  const proseBlocks = blocks.filter((block) => block.type === 'prose');
  const stats = {
    words,
    sentences: countSentences(proseBlocks),
    paragraphs: blocks.filter((block) => block.type !== 'code').length,
    emDashes: emDashPositions.length,
    emDashPer300Words: words > 0 ? roundTo((emDashPositions.length / words) * 300, 2) : 0,
    boldSpans: boldMatches.length,
    bulletItems: bullets.length,
    proseBlocks: proseBlocks.length,
    triads: triadMatches.length,
  };

  const findings = [];
  const locate = buildLocator(original);
  const addFinding = (finding) => {
    const location = locate(finding.index);
    findings.push({
      rule: finding.rule,
      category: finding.category,
      severity: finding.severity,
      message: finding.message,
      suggestion: finding.suggestion,
      match: finding.match,
      index: finding.index,
      line: location.line,
      column: location.column,
    });
  };

  scanVocabulary(masked, original, words, addFinding);
  scanPhrases(masked, original, addFinding);
  detectUniformParagraphs(proseBlocks, words, original, opts, addFinding);
  detectTriads(triadMatches, original, blocks, addFinding);
  detectBullets(blocks, bullets, words, original, addFinding);
  detectBoldDensity(boldMatches, blocks, stats, original, addFinding);
  detectEmDashes(blocks, emDashPositions, words, original, addFinding);
  detectHedgingStacks(masked, original, addFinding);
  detectSycophanticOpeners(blocks, original, addFinding);
  detectSummaryCloser(blocks, original, addFinding);
  detectPrecision(masked, original, addFinding);

  findings.sort((a, b) => a.index - b.index || a.rule.localeCompare(b.rule));
  return buildAnalysis(findings, stats, opts);
}

// ---------------------------------------------------------------------------
// Reporting and rewrite prompts
// ---------------------------------------------------------------------------

/**
 * Format an analysis as a readable plain-text/Markdown report.
 * @param {object} analysis result from analyzeText
 * @returns {string}
 */
function formatReport(analysis) {
  const result =
    analysis && Array.isArray(analysis.findings) && analysis.summary && analysis.stats
      ? analysis
      : emptyAnalysis();
  const { findings, summary, score, stats } = result;
  const lines = [];
  lines.push('AI Slop Report');
  lines.push(`Score: ${score}/100`);
  lines.push(`Findings: ${summary.total} (${summary.warning} warning, ${summary.info} info)`);
  lines.push(
    `Stats: ${stats.words} words, ${stats.paragraphs} paragraphs, ${stats.emDashes} em dashes (${stats.emDashPer300Words} per 300 words), ${stats.boldSpans} bold spans, ${stats.bulletItems} bullets, ${stats.triads} triads`
  );
  if (findings.length === 0) {
    lines.push('');
    lines.push('No slop findings. Clean draft.');
    return lines.join('\n');
  }
  const categories = [
    ['vocabulary', 'Vocabulary'],
    ['phrase', 'Phrase'],
    ['structure', 'Structure'],
    ['precision', 'Precision'],
  ];
  for (const [category, title] of categories) {
    const group = findings.filter((finding) => finding.category === category);
    if (group.length === 0) continue;
    lines.push('');
    lines.push(`## ${title}`);
    for (const finding of group) {
      lines.push(
        `${finding.line}:${finding.column} [${finding.severity}] ${finding.rule} — ${finding.message}`
      );
      lines.push(`  Match: ${JSON.stringify(finding.match)}`);
      lines.push(`  Fix: ${finding.suggestion}`);
    }
  }
  return lines.join('\n');
}

/**
 * Build the system prompt for an LLM rewrite pass that strips AI slop.
 * @returns {string}
 */
function buildRewriteSystemPrompt() {
  return [
    "You are a senior practitioner-editor. Rewrite the supplied Markdown/text to remove generated-content tells while preserving the author's meaning, facts, and Markdown structure. Work as an editor, not a thesaurus.",
    '',
    'REWRITE DISCIPLINE',
    '- Practitioner voice: write like the person who did the work — concrete nouns, specific actions, what failed, what it cost, what fixed it.',
    '- Claims sized to evidence: write "usually" when the evidence says usually, not "always"; right-size hedging instead of stacking or zeroing it.',
    '- Varied rhythm: mix short declaratives with longer explanatory sentences; vary paragraph length (never three near-identical paragraphs in a row).',
    '- Kill the frame, keep the point: delete "in today\'s fast-paced world"-style openers and "in conclusion"-style closers; start with the claim and end with the action or decision.',
    '- Read aloud: any sentence you would not say to a site engineer gets rewritten.',
    '- Do not flatten the voice into blandness: keep any distinctive, concrete wording that earns its place.',
    '',
    'CUT THESE GENERATED-TEXT TELLS (unless the subject genuinely demands the word)',
    '- Vocabulary blocklist: delve, delve into, tapestry, rich tapestry, leverage (verb), utilize (when "use" works), seamless, seamlessly, unlock, unleash, supercharge, game-changer, journey, landscape (metaphorical), realm, elevate, foster (when "build"/"grow" works), robust (marketing sense), cutting-edge, state-of-the-art (unearned), comprehensive (unearned), holistic, meticulously, tirelessly, unwavering, testament to, pivotal, crucial (overuse), navigate (metaphorical), underscore, bolster, paramount. Keep legitimate technical/financial uses, e.g. "financial leverage" or "robust joint detail".',
    '- Phrase tells: "it\'s not just X, it\'s Y", "in today\'s fast-paced world", "in the ever-evolving landscape of", "at the end of the day", "when it comes to" (opening), "serves as a", "acts as a" (metaphorical), "plays a vital/crucial role in", "the key to X lies in", "let\'s dive in", "buckle up", "whether you\'re a X or a Y", "rest assured", "look no further", "not only ..., but ...".',
    '- Structural tells: uniform paragraph length; rule-of-three triads ("clear, concise, and compelling") everywhere; bullet-itis and bolded-lead-in bullets; sycophantic openers ("Great question!", "Absolutely!", "That\'s an excellent point."); summary-for-summary\'s-sake closers ("In conclusion...", "To summarize...", "In summary...", "Ultimately..."); bolded-phrase-every-sentence; hedging stacks ("may potentially possibly", "could possibly", "might perhaps"); more than about two em-dash asides per 300 words or more than one per paragraph.',
    '',
    'FABRICATED PRECISION — NEVER INVENT',
    '- Do not fabricate citations, clause numbers, standard editions, dates, or statistics. Verify any citation, clause number, or standard (e.g. IS 456 Cl. 16.3.2.1, ASTM D1234, EN 1992) against a source; if you cannot verify it, remove it or mark it [VERIFY: <what to check>].',
    '- Numbers must name their base and source (e.g. "32 MPa, 28-day cube mean, this batch"); otherwise remove the number or mark it [VERIFY: <what to check>].',
    '- Do not swap blocklist words for synonyms and call it done — rewrite the sentence from the evidence out.',
    '',
    'PRESERVE',
    '- Preserve meaning and every verifiable fact.',
    '- Preserve Markdown structure exactly: YAML frontmatter, headings, lists, tables, code blocks, inline code, links, images, and emphasis where it is not slop.',
    "- Preserve the author's legitimate voice and domain terminology.",
    '',
    'OUTPUT',
    '- Return ONLY the rewritten document text. No preamble, no explanation, no notes, no surrounding code fence, and no commentary.',
  ].join('\n');
}

/**
 * Build the user prompt for an LLM rewrite pass that strips AI slop.
 * @param {string} text document to rewrite
 * @returns {string}
 */
function buildRewriteUserPrompt(text) {
  const documentText = typeof text === 'string' ? text : String(text ?? '');
  return [
    'Rewrite the following Markdown/text with the AI slop remover rules.',
    'Preserve meaning, facts, YAML frontmatter, headings, lists, tables, code blocks, inline code, and links.',
    'Verify or remove any citation or statistic; mark unverifiable claims [VERIFY: <what to check>].',
    'Return ONLY the rewritten document text, with no preamble or commentary.',
    '',
    '--- BEGIN DOCUMENT ---',
    documentText,
    '--- END DOCUMENT ---',
  ].join('\n');
}

// High-confidence rule-based replacements used by the offline "Offline cleanup"
// action. Rules not listed here are left for human review (they need context
// or structural rewriting). Forms are matched case-insensitively and
// capitalisation is preserved from the original match.
const OFFLINE_WORD_REPLACEMENTS = {
  'vocabulary-utilize': {
    utilize: 'use',
    utilizes: 'uses',
    utilized: 'used',
    utilizing: 'using',
    utilise: 'use',
    utilises: 'uses',
    utilised: 'used',
    utilising: 'using',
  },
  'vocabulary-leverage': {
    leverage: 'use',
    leverages: 'uses',
    leveraged: 'used',
    leveraging: 'using',
  },
  'vocabulary-delve': {
    delve: 'examine',
    delves: 'examines',
    delved: 'examined',
    delving: 'examining',
  },
  'vocabulary-seamless': {
    seamless: 'smooth',
    seamlessly: 'smoothly',
  },
  'vocabulary-unlock': {
    unlock: 'enable',
    unlocks: 'enables',
    unlocked: 'enabled',
    unlocking: 'enabling',
  },
  'vocabulary-cutting-edge': {
    'cutting-edge': 'modern',
    'cutting edge': 'modern',
  },
  'vocabulary-state-of-the-art': {
    'state-of-the-art': 'modern',
    'state of the art': 'modern',
  },
  'vocabulary-holistic': {
    holistic: 'complete',
    holistically: 'as a whole',
  },
  'vocabulary-meticulous': {
    meticulous: 'careful',
    meticulously: 'carefully',
  },
  'vocabulary-testament-to': {
    'testament to': 'shows',
  },
  'vocabulary-pivotal': {
    pivotal: 'central',
  },
  'vocabulary-underscore': {
    underscore: 'show',
    underscores: 'shows',
    underscored: 'showed',
    underscoring: 'showing',
  },
  'vocabulary-bolster': {
    bolster: 'strengthen',
    bolsters: 'strengthens',
    bolstered: 'strengthened',
    bolstering: 'strengthening',
  },
  'vocabulary-paramount': {
    paramount: 'most important',
  },
  'vocabulary-navigate': {
    navigate: 'handle',
    navigates: 'handles',
    navigated: 'handled',
    navigating: 'handling',
  },
  'vocabulary-crucial': {
    crucial: 'essential',
    crucially: 'essentially',
  },
  'vocabulary-elevate': {
    elevate: 'raise',
    elevates: 'raises',
    elevated: 'raised',
    elevating: 'raising',
  },
  'vocabulary-foster': {
    foster: 'support',
    fosters: 'supports',
    fostered: 'supported',
    fostering: 'supporting',
  },
  'vocabulary-comprehensive': {
    comprehensive: 'complete',
  },
  'vocabulary-robust': {
    robust: 'strong',
  },
};

const OFFLINE_PHRASE_REPLACEMENTS = {
  'phrase-fast-paced-world': 'currently',
  'phrase-at-end-of-day': 'in practice',
  'phrase-when-it-comes-to': 'for',
};

function offlinePhraseReplacement(rule, matched) {
  switch (rule) {
    case 'phrase-ever-evolving-landscape':
      return /(?:^|\s)of$/i.test(matched.trim()) ? 'field of' : 'field';
    case 'phrase-serves-as':
      return /^serves/i.test(matched) ? 'is' : 'are';
    case 'phrase-acts-as': {
      const article = /\ban$/i.test(matched) ? 'an' : 'a';
      const verb = /^acts/i.test(matched) ? 'is' : 'are';
      return `${verb} ${article}`;
    }
    case 'phrase-vital-role':
      return /^plays/i.test(matched.trim()) ? 'drives' : 'drive';
    default:
      return Object.prototype.hasOwnProperty.call(OFFLINE_PHRASE_REPLACEMENTS, rule)
        ? OFFLINE_PHRASE_REPLACEMENTS[rule]
        : null;
  }
}

function applyMatchCase(original, replacement) {
  if (!replacement) return '';
  if (original === original.toUpperCase() && /[A-Z]/.test(original)) {
    return replacement.toUpperCase();
  }
  if (/^[A-Z]/.test(original)) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

/**
 * Rule-based offline cleanup — applies only high-confidence replacements
 * derived from analysis findings. Never calls an AI provider and never touches
 * code blocks / inline code (findings are masked by the analyzer).
 *
 * @param {string} markdown
 * @returns {{ text: string, changed: boolean, changes: Array<{rule:string,index:number,before:string,after:string}> }}
 */
function offlineRewrite(markdown) {
  const original = typeof markdown === 'string' ? markdown : '';
  if (!original) return { text: '', changed: false, changes: [] };
  const analysis = analyzeText(original);
  const edits = [];
  let lastEnd = -1;
  const sorted = [...analysis.findings].sort(
    (a, b) => a.index - b.index || a.rule.localeCompare(b.rule)
  );
  for (const finding of sorted) {
    if (typeof finding.index !== 'number' || typeof finding.match !== 'string') continue;
    const start = finding.index;
    const end = start + finding.match.length;
    if (start < lastEnd) continue; // overlapping finding already addressed
    const matched = finding.match;
    let replacement = null;
    const wordMap = OFFLINE_WORD_REPLACEMENTS[finding.rule];
    if (wordMap) {
      const key = matched.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(wordMap, key)) {
        replacement = applyMatchCase(matched, wordMap[key]);
      }
    } else {
      const phrase = offlinePhraseReplacement(finding.rule, matched);
      if (phrase !== null) replacement = applyMatchCase(matched, phrase);
    }
    if (replacement === null) continue;
    if (replacement === matched) continue;
    let editEnd = end;
    let before = matched;
    if (finding.rule === 'phrase-fast-paced-world') {
      const rest = original.slice(end);
      const worldMatch = /^\s+world\b/i.exec(rest);
      if (worldMatch) {
        editEnd = end + worldMatch[0].length;
        before = original.slice(start, editEnd);
      }
    }
    edits.push({ start, end: editEnd, before, after: replacement, rule: finding.rule });
    lastEnd = editEnd;
  }
  if (edits.length === 0) return { text: original, changed: false, changes: [] };
  let output = original;
  for (let i = edits.length - 1; i >= 0; i -= 1) {
    const edit = edits[i];
    output = output.slice(0, edit.start) + edit.after + output.slice(edit.end);
  }
  return {
    text: output,
    changed: output !== original,
    changes: edits.map(({ rule, index, before, after }) => ({
      rule,
      index,
      before,
      after,
    })),
  };
}

/** Strip a single outer ```markdown fence added by some AI models. */
function stripWrappingCodeFence(text) {
  if (typeof text !== 'string') return '';
  const trimmed = text.trim();
  const match = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1\s*$/.exec(trimmed);
  if (!match) return text;
  return match[2];
}

module.exports = {
  SLOP_VOCABULARY,
  SLOP_PHRASES,
  SLOP_PATTERN_SOURCE,
  getSlopRegex,
  analyzeText,
  formatReport,
  buildRewriteSystemPrompt,
  buildRewriteUserPrompt,
  offlineRewrite,
  stripWrappingCodeFence,
};

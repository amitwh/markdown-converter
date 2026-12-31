/**
 * Reusable AI prompt library store (v5, M3.6).
 *
 * Pure CommonJS helpers: no DOM, no Electron, no IPC. The persisted shape is
 * `{ custom: PromptEntry[], disabledBuiltIns: string[] }` where each custom
 * entry is `{ id, title, category, description, system, userTemplate,
 * createdAt, updatedAt }`. All mutating helpers return new objects and never
 * modify their inputs.
 *
 * @module prompt-library
 */

const MAX_CUSTOM_PROMPTS = 200;
const MAX_ID_LENGTH = 120;
const MAX_TITLE_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 400;
const MAX_CATEGORY_LENGTH = 60;
const MAX_BODY_LENGTH = 8000;
const MAX_TIMESTAMP_LENGTH = 64;
const DEFAULT_CATEGORY = 'General';
const CUSTOM_ID_PREFIX = 'custom_';

/**
 * Built-in Markdown-writing prompts. `userTemplate` supports the
 * `{{selection}}`, `{{document}}`, `{{input}}` and `{{title}}` tokens.
 */
const BUILT_IN_PROMPTS = [
  {
    id: 'builtin-summarize',
    title: 'Summarize',
    category: 'Writing',
    description: 'Turn a long passage into a short summary with key points.',
    system:
      'You are a precise editor. Summarize the user text in Markdown. Lead with a two-sentence ' +
      'overview, then list the key points as concise bullets. Do not invent facts or add commentary.',
    userTemplate: 'Summarize the following text:\n\n{{selection}}',
  },
  {
    id: 'builtin-improve-writing',
    title: 'Improve Writing',
    category: 'Writing',
    description: 'Rewrite a draft for clarity, flow and concision.',
    system:
      'You are a professional editor. Rewrite the user text for clarity, flow, grammar and ' +
      'concision while preserving meaning and Markdown formatting. Return only the improved ' +
      'Markdown, with no preamble or explanation.',
    userTemplate: 'Improve this draft:\n\n{{document}}',
  },
  {
    id: 'builtin-outline',
    title: 'Create Outline',
    category: 'Writing',
    description: 'Draft a structured outline from a topic or document.',
    system:
      'You are a writing planner. Create a clear Markdown outline with a short introduction, ' +
      'numbered sections and nested bullets for supporting points. Keep headings specific and ' +
      'actionable.',
    userTemplate: 'Create an outline for:\n\n{{input}}',
  },
  {
    id: 'builtin-translate',
    title: 'Translate',
    category: 'Writing',
    description: 'Translate a passage while preserving Markdown and tone.',
    system:
      'You are a careful translator. Translate the user text into clear, natural English, ' +
      'preserving Markdown formatting, tone and technical terms. Return only the translation.',
    userTemplate: 'Translate the following text to English:\n\n{{selection}}',
  },
  {
    id: 'builtin-technical-spec',
    title: 'Technical Specification',
    category: 'Technical',
    description: 'Turn notes into a structured technical specification.',
    system:
      'You are a senior software engineer. Convert the user notes into a concise Markdown ' +
      'technical specification with sections for Goal, Scope, Requirements, Design, Alternatives, ' +
      'Risks and Open Questions. Use bullets and tables where they improve clarity; do not ' +
      'invent requirements.',
    userTemplate: 'Write a technical specification from these notes:\n\n{{document}}',
  },
  {
    id: 'builtin-release-notes',
    title: 'Release Notes',
    category: 'Technical',
    description: 'Draft user-facing release notes from a set of changes.',
    system:
      'You are a release manager. Turn the user changes into Markdown release notes grouped ' +
      'under Added, Changed, Fixed and Removed. Write one concise, user-facing bullet per change ' +
      'and omit empty sections.',
    userTemplate: 'Draft release notes from these changes:\n\n{{document}}',
  },
  {
    id: 'builtin-changelog',
    title: 'Changelog Entry',
    category: 'Technical',
    description: 'Write a Keep a Changelog style entry for a release.',
    system:
      'You are maintaining a changelog. Write a Markdown changelog entry using Keep a Changelog ' +
      'sections (Added, Changed, Deprecated, Removed, Fixed, Security). Include only sections ' +
      'with real changes and keep each entry short.',
    userTemplate: 'Write a changelog entry for this release:\n\n{{document}}',
  },
  {
    id: 'builtin-meeting-minutes',
    title: 'Meeting Minutes',
    category: 'Business',
    description: 'Convert rough meeting notes into structured minutes.',
    system:
      'You are a meeting secretary. Turn the user notes into Markdown meeting minutes with ' +
      'Attendees, Decisions, Action Items (owner and due date where available) and Discussion ' +
      'Summary. Do not invent details.',
    userTemplate: 'Write meeting minutes from these notes:\n\n{{input}}',
  },
  {
    id: 'builtin-email-reply',
    title: 'Email Reply',
    category: 'Business',
    description: 'Draft a clear, professional reply to an email.',
    system:
      'You are a professional business writer. Draft a concise email reply to the user message. ' +
      'Keep a polite, direct tone and end with a clear next step. Return only the email body, ' +
      'ready to paste.',
    userTemplate: 'Draft a reply to this message:\n\n{{selection}}',
  },
  {
    id: 'builtin-executive-summary',
    title: 'Executive Summary',
    category: 'Business',
    description: 'Create a short executive summary from a long document.',
    system:
      'You are an executive communications writer. Summarize the document for senior ' +
      'decision-makers in Markdown: one-paragraph bottom line, key findings as bullets and ' +
      'recommended next steps. Be brief and factual.',
    userTemplate: 'Write an executive summary of this document:\n\n{{document}}',
  },
  {
    id: 'builtin-proofread',
    title: 'Proofread',
    category: 'Editing',
    description: 'Correct grammar, spelling and punctuation without rewriting style.',
    system:
      'You are a meticulous proofreader. Fix grammar, spelling, punctuation and typos in the ' +
      'user text while preserving voice, facts and Markdown formatting. Return only the ' +
      'corrected Markdown.',
    userTemplate: 'Proofread this text:\n\n{{selection}}',
  },
  {
    id: 'builtin-action-items',
    title: 'Extract Action Items',
    category: 'Editing',
    description: 'Pull decisions and action items out of a transcript or notes.',
    system:
      'You are a detail-oriented assistant. Extract decisions and action items from the user ' +
      'text as a Markdown checklist. Include owners and dates only when they appear in the text; ' +
      'flag missing owners as TBD.',
    userTemplate: 'Extract the action items from this text:\n\n{{input}}',
  },
];

const BUILT_IN_IDS = new Set(BUILT_IN_PROMPTS.map((prompt) => prompt.id));
const TEMPLATE_TOKEN_PATTERN = /\{\{(selection|document|input|title)\}\}/g;

let customIdCounter = 0;

function emptyLibrary() {
  return { custom: [], disabledBuiltIns: [] };
}

function asString(value) {
  return typeof value === 'string' ? value : '';
}

function trimToLength(value, max) {
  return asString(value).trim().slice(0, max).trim();
}

function compareText(left, right) {
  const a = asString(left).toLowerCase();
  const b = asString(right).toLowerCase();
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function comparePrompts(left, right) {
  return (
    compareText(left.category, right.category) ||
    compareText(left.title, right.title) ||
    compareText(left.id, right.id)
  );
}

function toIsoTimestamp(now) {
  let date;
  if (now instanceof Date) {
    date = now;
  } else if (typeof now === 'number' || typeof now === 'string') {
    date = new Date(now);
  } else {
    date = new Date();
  }
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function validateTitle(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('Title is required.');
  }
  const title = value.trim();
  if (title.length > MAX_TITLE_LENGTH) {
    throw new Error(`Title must be ${MAX_TITLE_LENGTH} characters or fewer.`);
  }
  return title;
}

function validateUserTemplate(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('User prompt template is required.');
  }
  const template = value.trim();
  if (template.length > MAX_BODY_LENGTH) {
    throw new Error(`User prompt template must be ${MAX_BODY_LENGTH} characters or fewer.`);
  }
  return template;
}

function generateCustomId(existingIds) {
  let id;
  do {
    customIdCounter += 1;
    const random = Math.random().toString(36).slice(2, 8);
    id = `${CUSTOM_ID_PREFIX}${Date.now().toString(36)}_${customIdCounter.toString(36)}_${random}`;
  } while (existingIds.has(id));
  return id;
}

/**
 * Sanitize a single persisted custom prompt entry.
 *
 * Title, system, userTemplate and description are trimmed and capped; blank
 * titles/templates, missing ids and ids that collide with a built-in id are
 * dropped. Returns `null` for invalid entries.
 *
 * @param {object} entry
 * @returns {object|null}
 */
function normalizePrompt(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;

  const id = trimToLength(entry.id, MAX_ID_LENGTH);
  if (!id || BUILT_IN_IDS.has(id)) return null;

  const title = trimToLength(entry.title, MAX_TITLE_LENGTH);
  if (!title) return null;

  const userTemplate = trimToLength(entry.userTemplate, MAX_BODY_LENGTH);
  if (!userTemplate) return null;

  const category = trimToLength(entry.category, MAX_CATEGORY_LENGTH) || DEFAULT_CATEGORY;
  const description = trimToLength(entry.description, MAX_DESCRIPTION_LENGTH);
  const system = trimToLength(entry.system, MAX_BODY_LENGTH);
  const createdAt = trimToLength(entry.createdAt, MAX_TIMESTAMP_LENGTH);
  const updatedAt = trimToLength(entry.updatedAt, MAX_TIMESTAMP_LENGTH) || createdAt;

  return { id, title, category, description, system, userTemplate, createdAt, updatedAt };
}

/**
 * Sanitize a persisted prompt library. Invalid custom entries and duplicate
 * ids are dropped, custom prompts are capped at 200, and disabled built-in ids
 * are filtered to known built-ins with duplicates removed.
 *
 * @param {*} value
 * @returns {{custom: object[], disabledBuiltIns: string[]}}
 */
function normalizePromptLibrary(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const custom = [];
  const seenIds = new Set();

  if (Array.isArray(source.custom)) {
    for (const entry of source.custom) {
      if (custom.length >= MAX_CUSTOM_PROMPTS) break;
      const prompt = normalizePrompt(entry);
      if (!prompt || seenIds.has(prompt.id)) continue;
      seenIds.add(prompt.id);
      custom.push(prompt);
    }
  }

  const disabledBuiltIns = [];
  const seenDisabled = new Set();
  if (Array.isArray(source.disabledBuiltIns)) {
    for (const id of source.disabledBuiltIns) {
      if (typeof id !== 'string') continue;
      const trimmed = id.trim();
      if (!BUILT_IN_IDS.has(trimmed) || seenDisabled.has(trimmed)) continue;
      seenDisabled.add(trimmed);
      disabledBuiltIns.push(trimmed);
    }
  }

  return { custom, disabledBuiltIns };
}

/**
 * List active prompts (enabled built-ins + custom), sorted by category then
 * title. Each entry carries `source: 'built-in' | 'custom'`.
 *
 * @param {object} library
 * @returns {object[]}
 */
function listPrompts(library) {
  const normalized = normalizePromptLibrary(library);
  const disabled = new Set(normalized.disabledBuiltIns);

  const builtIns = BUILT_IN_PROMPTS.filter((prompt) => !disabled.has(prompt.id)).map((prompt) => ({
    id: prompt.id,
    title: prompt.title,
    category: prompt.category,
    description: prompt.description,
    system: prompt.system,
    userTemplate: prompt.userTemplate,
    source: 'built-in',
  }));

  const custom = normalized.custom.map((prompt) => ({
    id: prompt.id,
    title: prompt.title,
    category: prompt.category,
    description: prompt.description,
    system: prompt.system,
    userTemplate: prompt.userTemplate,
    createdAt: prompt.createdAt,
    updatedAt: prompt.updatedAt,
    source: 'custom',
  }));

  return [...builtIns, ...custom].sort(comparePrompts);
}

/**
 * Case-insensitive substring search over title, description, category and
 * system. A blank query returns a shallow copy of the list.
 *
 * @param {object[]} prompts
 * @param {string} query
 * @returns {object[]}
 */
function searchPrompts(prompts, query) {
  if (!Array.isArray(prompts)) return [];
  const term = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (!term) return prompts.slice();

  return prompts.filter((prompt) => {
    if (!prompt || typeof prompt !== 'object') return false;
    return ['title', 'description', 'category', 'system'].some((field) => {
      const value = prompt[field];
      return typeof value === 'string' && value.toLowerCase().includes(term);
    });
  });
}

function pickPatchText(changes, key, current, max, fallback) {
  if (!Object.prototype.hasOwnProperty.call(changes, key) || changes[key] === undefined) {
    return current;
  }
  return trimToLength(changes[key], max) || fallback;
}

/**
 * Create a custom prompt and append it to a new library object.
 *
 * @param {object} library
 * @param {object} input `{ title, category?, description?, system?, userTemplate }`
 * @param {Date|number|string} [now]
 * @returns {{prompt: object, library: object}}
 * @throws {Error} when title/userTemplate are blank or too long, or the library is full
 */
function createCustomPrompt(library, input, now) {
  const normalized = normalizePromptLibrary(library);
  if (normalized.custom.length >= MAX_CUSTOM_PROMPTS) {
    throw new Error(`Prompt library is full (maximum ${MAX_CUSTOM_PROMPTS} custom prompts).`);
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Prompt details are required.');
  }

  const title = validateTitle(input.title);
  const userTemplate = validateUserTemplate(input.userTemplate);
  const category = trimToLength(input.category, MAX_CATEGORY_LENGTH) || DEFAULT_CATEGORY;
  const description = trimToLength(input.description, MAX_DESCRIPTION_LENGTH);
  const system = trimToLength(input.system, MAX_BODY_LENGTH);
  const timestamp = toIsoTimestamp(now);
  const existingIds = new Set(normalized.custom.map((prompt) => prompt.id));
  const id = generateCustomId(existingIds);

  const prompt = {
    id,
    title,
    category,
    description,
    system,
    userTemplate,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const nextLibrary = {
    custom: [...normalized.custom, { ...prompt }],
    disabledBuiltIns: [...normalized.disabledBuiltIns],
  };

  return { prompt, library: nextLibrary };
}

/**
 * Update an existing custom prompt. Returns `null` when the id is unknown;
 * throws when patched title/userTemplate are invalid.
 *
 * @param {object} library
 * @param {string} id
 * @param {object} patch
 * @param {Date|number|string} [now]
 * @returns {{prompt: object, library: object}|null}
 */
function updateCustomPrompt(library, id, patch, now) {
  const normalized = normalizePromptLibrary(library);
  const targetId = typeof id === 'string' ? id.trim() : '';
  if (!targetId) return null;

  const index = normalized.custom.findIndex((prompt) => prompt.id === targetId);
  if (index === -1) return null;

  const current = normalized.custom[index];
  const changes = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};

  const title =
    Object.prototype.hasOwnProperty.call(changes, 'title') && changes.title !== undefined
      ? validateTitle(changes.title)
      : current.title;
  const userTemplate =
    Object.prototype.hasOwnProperty.call(changes, 'userTemplate') &&
    changes.userTemplate !== undefined
      ? validateUserTemplate(changes.userTemplate)
      : current.userTemplate;

  const updated = {
    ...current,
    title,
    category: pickPatchText(
      changes,
      'category',
      current.category,
      MAX_CATEGORY_LENGTH,
      DEFAULT_CATEGORY
    ),
    description: pickPatchText(
      changes,
      'description',
      current.description,
      MAX_DESCRIPTION_LENGTH,
      ''
    ),
    system: pickPatchText(changes, 'system', current.system, MAX_BODY_LENGTH, ''),
    userTemplate,
    createdAt: current.createdAt,
    updatedAt: toIsoTimestamp(now),
  };

  const custom = normalized.custom.map((prompt, i) => (i === index ? updated : prompt));

  return {
    prompt: { ...updated },
    library: {
      custom,
      disabledBuiltIns: [...normalized.disabledBuiltIns],
    },
  };
}

/**
 * Remove a custom prompt by id. Unknown ids are a no-op; a new library object
 * is always returned.
 *
 * @param {object} library
 * @param {string} id
 * @returns {object}
 */
function deleteCustomPrompt(library, id) {
  const normalized = normalizePromptLibrary(library);
  const targetId = typeof id === 'string' ? id.trim() : '';
  if (!targetId) return normalized;

  return {
    custom: normalized.custom.filter((prompt) => prompt.id !== targetId),
    disabledBuiltIns: [...normalized.disabledBuiltIns],
  };
}

/**
 * Enable or disable a built-in prompt. Unknown ids are ignored.
 *
 * @param {object} library
 * @param {string} id
 * @param {boolean} enabled
 * @returns {object}
 */
function setBuiltInEnabled(library, id, enabled) {
  const normalized = normalizePromptLibrary(library);
  const targetId = typeof id === 'string' ? id.trim() : '';
  if (!BUILT_IN_IDS.has(targetId)) return normalized;

  const disabledBuiltIns = normalized.disabledBuiltIns.filter((entry) => entry !== targetId);
  if (enabled === false) disabledBuiltIns.push(targetId);

  return {
    custom: normalized.custom.map((prompt) => ({ ...prompt })),
    disabledBuiltIns,
  };
}

/**
 * Fill `{{selection}}`, `{{document}}`, `{{input}}` and `{{title}}` tokens in
 * a prompt's userTemplate. Missing context values become empty strings and
 * unknown tokens are left untouched. Output is not trimmed.
 *
 * @param {object|string} prompt
 * @param {object} [context]
 * @returns {string}
 */
function renderUserPrompt(prompt, context = {}) {
  let template = '';
  if (typeof prompt === 'string') {
    template = prompt;
  } else if (prompt && typeof prompt === 'object' && typeof prompt.userTemplate === 'string') {
    template = prompt.userTemplate;
  }
  if (!template) return '';

  const source = context && typeof context === 'object' && !Array.isArray(context) ? context : {};

  return template.replace(TEMPLATE_TOKEN_PATTERN, (match, key) => {
    const value = source[key];
    if (value === undefined || value === null) return '';
    return typeof value === 'string' ? value : String(value);
  });
}

/**
 * Parse a persisted JSON string into a normalized prompt library. Any invalid
 * JSON, non-object payload or missing structure yields an empty library.
 *
 * @param {string} raw
 * @returns {{custom: object[], disabledBuiltIns: string[]}}
 */
function parsePromptLibraryJson(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return emptyLibrary();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyLibrary();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyLibrary();
  return normalizePromptLibrary(parsed);
}

/**
 * Return a normalized, deep-cloned library object suitable for persisting
 * with JSON.stringify.
 *
 * @param {object} library
 * @returns {{custom: object[], disabledBuiltIns: string[]}}
 */
function serializePromptLibrary(library) {
  return normalizePromptLibrary(library);
}

module.exports = {
  BUILT_IN_PROMPTS,
  normalizePrompt,
  normalizePromptLibrary,
  listPrompts,
  searchPrompts,
  createCustomPrompt,
  updateCustomPrompt,
  deleteCustomPrompt,
  setBuiltInEnabled,
  renderUserPrompt,
  parsePromptLibraryJson,
  serializePromptLibrary,
};

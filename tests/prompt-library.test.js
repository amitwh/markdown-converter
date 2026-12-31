/**
 * @jest-environment node
 *
 * Tests for the pure prompt library store (v5, M3.6).
 */

const {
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
} = require('../src/plugins/built-in/ai-assistant/prompt-library');

function customInput(overrides = {}) {
  return {
    title: 'Tighten Release Notes',
    category: 'Writing',
    description: 'Rewrite release notes for end users.',
    system: 'You are a release writer.',
    userTemplate: 'Tighten these notes:\n\n{{document}}',
    ...overrides,
  };
}

function makeLibraryWithCustom(count) {
  let library = { custom: [], disabledBuiltIns: [] };
  for (let i = 0; i < count; i += 1) {
    library = createCustomPrompt(
      library,
      customInput({ title: `Prompt ${i}`, userTemplate: `Run {{input}} ${i}` }),
      1700000000000 + i
    ).library;
  }
  return library;
}

describe('BUILT_IN_PROMPTS', () => {
  it('provides at least ten curated prompts with unique ids and required fields', () => {
    expect(Array.isArray(BUILT_IN_PROMPTS)).toBe(true);
    expect(BUILT_IN_PROMPTS.length).toBeGreaterThanOrEqual(10);

    const ids = new Set();
    BUILT_IN_PROMPTS.forEach((prompt) => {
      expect(typeof prompt.id).toBe('string');
      expect(prompt.id).not.toBe('');
      expect(ids.has(prompt.id)).toBe(false);
      ids.add(prompt.id);
      ['title', 'category', 'description', 'system', 'userTemplate'].forEach((field) => {
        expect(typeof prompt[field]).toBe('string');
        expect(prompt[field].trim()).not.toBe('');
      });
    });
  });

  it('covers the expected writing task categories', () => {
    const categories = new Set(BUILT_IN_PROMPTS.map((prompt) => prompt.category));
    expect(categories).toEqual(new Set(['Writing', 'Technical', 'Business', 'Editing']));
  });

  it('covers summarize, improve, spec, release notes, minutes, proofread, translate, outline, email and changelog', () => {
    const haystack = BUILT_IN_PROMPTS.map((prompt) =>
      `${prompt.id} ${prompt.title} ${prompt.description}`.toLowerCase()
    ).join('\n');
    const required = [
      /summar/,
      /improve/,
      /technical spec|specification/,
      /release notes/,
      /meeting minutes/,
      /proofread/,
      /translate/,
      /outline/,
      /email reply/,
      /changelog/,
    ];
    required.forEach((pattern) => expect(haystack).toMatch(pattern));
  });

  it('uses only supported document placeholders in built-in templates', () => {
    const allowed = new Set(['selection', 'document', 'input', 'title']);
    BUILT_IN_PROMPTS.forEach((prompt) => {
      const tokens = Array.from(prompt.userTemplate.matchAll(/\{\{([^}]+)\}\}/g)).map(
        (match) => match[1]
      );
      expect(tokens.length).toBeGreaterThan(0);
      tokens.forEach((token) => expect(allowed.has(token)).toBe(true));
    });
  });
});

describe('normalizePrompt', () => {
  it('trims fields, defaults the category and preserves timestamps', () => {
    const prompt = normalizePrompt({
      id: '  custom_1  ',
      title: '  My prompt  ',
      category: '  ',
      description: '  Desc  ',
      system: '  System  ',
      userTemplate: '  Write {{input}}  ',
      createdAt: ' 2026-01-01T00:00:00.000Z ',
      updatedAt: ' 2026-01-02T00:00:00.000Z ',
    });

    expect(prompt).toEqual({
      id: 'custom_1',
      title: 'My prompt',
      category: 'General',
      description: 'Desc',
      system: 'System',
      userTemplate: 'Write {{input}}',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });
  });

  it('caps title, description, system and user template lengths', () => {
    const prompt = normalizePrompt({
      id: 'custom_caps',
      title: 't'.repeat(200),
      description: 'd'.repeat(1000),
      system: 's'.repeat(12000),
      userTemplate: 'u'.repeat(12000),
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    expect(prompt.title).toHaveLength(120);
    expect(prompt.description).toHaveLength(400);
    expect(prompt.system).toHaveLength(8000);
    expect(prompt.userTemplate).toHaveLength(8000);
  });

  it('falls back updatedAt to createdAt when missing', () => {
    const prompt = normalizePrompt({
      id: 'custom_ts',
      title: 'Prompt',
      userTemplate: 'Do {{input}}',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(prompt.updatedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('drops non-objects, blank required fields, missing ids and built-in id collisions', () => {
    expect(normalizePrompt(null)).toBeNull();
    expect(normalizePrompt('nope')).toBeNull();
    expect(normalizePrompt([])).toBeNull();
    expect(normalizePrompt({ title: 'No id', userTemplate: 'x' })).toBeNull();
    expect(normalizePrompt({ id: 'custom_1', title: '   ', userTemplate: 'x' })).toBeNull();
    expect(normalizePrompt({ id: 'custom_1', title: 'T', userTemplate: '   ' })).toBeNull();
    expect(
      normalizePrompt({
        id: BUILT_IN_PROMPTS[0].id,
        title: 'Collides',
        userTemplate: 'x',
      })
    ).toBeNull();
  });
});

describe('normalizePromptLibrary', () => {
  it('returns an empty library for invalid payloads', () => {
    const empty = { custom: [], disabledBuiltIns: [] };
    expect(normalizePromptLibrary(null)).toEqual(empty);
    expect(normalizePromptLibrary('nope')).toEqual(empty);
    expect(normalizePromptLibrary([])).toEqual(empty);
    expect(normalizePromptLibrary({ custom: 'nope', disabledBuiltIns: {} })).toEqual(empty);
  });

  it('drops invalid and duplicate custom entries and caps at 200 prompts', () => {
    const entries = [];
    for (let i = 0; i < 230; i += 1) {
      entries.push({
        id: `custom_${i}`,
        title: `Prompt ${i}`,
        userTemplate: 'Write {{input}}',
      });
    }
    entries.splice(1, 0, { id: 'custom_0', title: 'Duplicate', userTemplate: 'dup' });
    entries.splice(2, 0, { id: '', title: 'No id', userTemplate: 'x' });
    entries.splice(3, 0, { id: 'custom_bad', title: 'No template', userTemplate: ' ' });

    const library = normalizePromptLibrary({ custom: entries, disabledBuiltIns: [] });
    expect(library.custom).toHaveLength(200);
    expect(library.custom[0].id).toBe('custom_0');
    expect(library.custom[1].id).toBe('custom_1');
    expect(new Set(library.custom.map((prompt) => prompt.id)).size).toBe(200);
  });

  it('filters disabled built-ins to known unique ids', () => {
    const library = normalizePromptLibrary({
      custom: [],
      disabledBuiltIns: [
        'builtin-summarize',
        'builtin-summarize',
        'not-a-prompt',
        null,
        42,
        ' builtin-proofread ',
      ],
    });
    expect(library.disabledBuiltIns).toEqual(['builtin-summarize', 'builtin-proofread']);
  });

  it('does not mutate its input object', () => {
    const input = {
      custom: [
        {
          id: ' custom_1 ',
          title: ' Prompt ',
          userTemplate: ' Do {{input}} ',
          extra: 'drop me',
        },
      ],
      disabledBuiltIns: ['builtin-summarize', 'bad'],
    };
    const snapshot = JSON.parse(JSON.stringify(input));
    const library = normalizePromptLibrary(input);
    expect(input).toEqual(snapshot);
    expect(library.custom[0]).toEqual({
      id: 'custom_1',
      title: 'Prompt',
      category: 'General',
      description: '',
      system: '',
      userTemplate: 'Do {{input}}',
      createdAt: '',
      updatedAt: '',
    });
  });
});

describe('listPrompts', () => {
  it('returns enabled built-ins plus custom prompts sorted by category then title with source', () => {
    const base = makeLibraryWithCustom(1);
    const library = {
      custom: [
        ...base.custom,
        {
          ...base.custom[0],
          id: 'custom_alpha',
          title: 'Alpha Draft',
          category: 'Writing',
        },
      ],
      disabledBuiltIns: ['builtin-proofread'],
    };

    const prompts = listPrompts(library);
    expect(prompts.find((prompt) => prompt.id === 'builtin-proofread')).toBeUndefined();

    const categories = prompts.map((prompt) => prompt.category.toLowerCase());
    expect(categories).toEqual([...categories].sort());

    for (let i = 1; i < prompts.length; i += 1) {
      const previous = prompts[i - 1];
      const current = prompts[i];
      if (previous.category.toLowerCase() === current.category.toLowerCase()) {
        expect(previous.title.toLowerCase() <= current.title.toLowerCase()).toBe(true);
      }
    }

    const custom = prompts.find((prompt) => prompt.id === 'custom_alpha');
    expect(custom.source).toBe('custom');
    expect(custom.createdAt).toBeTruthy();
    expect(prompts.find((prompt) => prompt.id === 'builtin-summarize').source).toBe('built-in');
  });

  it('puts custom prompts in the right sorted position and returns fresh objects', () => {
    const library = createCustomPrompt(
      { custom: [], disabledBuiltIns: [] },
      customInput({ title: 'Alpha Draft', category: 'Writing' }),
      '2026-01-01T00:00:00.000Z'
    ).library;

    const prompts = listPrompts(library);
    const writingTitles = prompts
      .filter((prompt) => prompt.category === 'Writing')
      .map((prompt) => prompt.title);
    expect(writingTitles[0]).toBe('Alpha Draft');
    expect(writingTitles).toContain('Summarize');

    prompts[0].title = 'MUTATED';
    expect(listPrompts(library)[0].title).not.toBe('MUTATED');
  });
});

describe('searchPrompts', () => {
  const prompts = [
    {
      id: 'a',
      title: 'Meeting Minutes',
      description: 'Convert notes into actions.',
      category: 'Business',
      system: 'You are a secretary.',
      userTemplate: 'secret token {{input}}',
    },
    {
      id: 'b',
      title: 'Proofread',
      description: 'Fix grammar issues.',
      category: 'Editing',
      system: 'You are a meticulous editor.',
      userTemplate: 'Proofread {{selection}}',
    },
  ];

  it('returns a copy of all prompts for a blank query', () => {
    const result = searchPrompts(prompts, '   ');
    expect(result).toEqual(prompts);
    expect(result).not.toBe(prompts);
  });

  it('matches title, description, category and system case-insensitively', () => {
    expect(searchPrompts(prompts, 'MEETING').map((p) => p.id)).toEqual(['a']);
    expect(searchPrompts(prompts, 'grammar').map((p) => p.id)).toEqual(['b']);
    expect(searchPrompts(prompts, 'business').map((p) => p.id)).toEqual(['a']);
    expect(searchPrompts(prompts, 'secretary').map((p) => p.id)).toEqual(['a']);
  });

  it('returns an empty list for no matches and non-array input', () => {
    expect(searchPrompts(prompts, 'zzzz')).toEqual([]);
    expect(searchPrompts(null, 'x')).toEqual([]);
    expect(searchPrompts(prompts, 'secret token')).toEqual([]);
  });
});

describe('createCustomPrompt', () => {
  it('creates a normalized custom prompt with timestamp and does not mutate the library', () => {
    const original = { custom: [], disabledBuiltIns: ['builtin-proofread'] };
    const snapshot = JSON.parse(JSON.stringify(original));
    const now = new Date('2026-03-01T10:00:00.000Z');

    const { prompt, library } = createCustomPrompt(original, customInput(), now);

    expect(original).toEqual(snapshot);
    expect(prompt.id).toMatch(/^custom_/);
    expect(prompt.title).toBe('Tighten Release Notes');
    expect(prompt.createdAt).toBe('2026-03-01T10:00:00.000Z');
    expect(prompt.updatedAt).toBe('2026-03-01T10:00:00.000Z');
    expect(library.custom).toHaveLength(1);
    expect(library.custom[0]).toEqual(prompt);
    expect(library.disabledBuiltIns).toEqual(['builtin-proofread']);
    expect(library).not.toBe(original);
  });

  it('defaults missing optional fields and unique ids', () => {
    const first = createCustomPrompt(
      { custom: [], disabledBuiltIns: [] },
      { title: 'Quick Note', userTemplate: 'Do {{input}}' },
      1700000000000
    );
    const second = createCustomPrompt(first.library, {
      title: 'Quick Note',
      userTemplate: 'Do {{input}}',
    });

    expect(first.prompt.category).toBe('General');
    expect(first.prompt.description).toBe('');
    expect(first.prompt.system).toBe('');
    expect(first.prompt.id).not.toBe(second.prompt.id);
    expect(second.library.custom).toHaveLength(2);
    expect(first.library.custom).toHaveLength(1);
  });

  it('rejects blank or oversize title and user template with clear messages', () => {
    const empty = { custom: [], disabledBuiltIns: [] };
    expect(() => createCustomPrompt(empty, customInput({ title: '  ' }))).toThrow(
      /Title is required/
    );
    expect(() => createCustomPrompt(empty, customInput({ userTemplate: '  ' }))).toThrow(
      /User prompt template is required/
    );
    expect(() => createCustomPrompt(empty, customInput({ title: 'x'.repeat(121) }))).toThrow(
      /Title must be 120 characters or fewer/
    );
    expect(() =>
      createCustomPrompt(empty, customInput({ userTemplate: 'x'.repeat(8001) }))
    ).toThrow(/User prompt template must be 8000 characters or fewer/);
    expect(() => createCustomPrompt(empty, null)).toThrow(/Prompt details are required/);
  });

  it('rejects creating more than 200 custom prompts', () => {
    const full = makeLibraryWithCustom(200);
    expect(() => createCustomPrompt(full, customInput())).toThrow(/maximum 200 custom prompts/);
  });
});

describe('updateCustomPrompt', () => {
  it('applies a partial patch, preserves createdAt and bumps updatedAt', () => {
    const created = createCustomPrompt(
      { custom: [], disabledBuiltIns: [] },
      customInput(),
      '2026-01-01T00:00:00.000Z'
    );
    const snapshot = JSON.parse(JSON.stringify(created.library));

    const updated = updateCustomPrompt(
      created.library,
      created.prompt.id,
      { title: 'New Title', userTemplate: 'New {{input}}' },
      '2026-02-02T00:00:00.000Z'
    );

    expect(created.library).toEqual(snapshot);
    expect(updated.prompt.id).toBe(created.prompt.id);
    expect(updated.prompt.title).toBe('New Title');
    expect(updated.prompt.userTemplate).toBe('New {{input}}');
    expect(updated.prompt.category).toBe('Writing');
    expect(updated.prompt.description).toBe('Rewrite release notes for end users.');
    expect(updated.prompt.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(updated.prompt.updatedAt).toBe('2026-02-02T00:00:00.000Z');
    expect(updated.library.custom[0]).toEqual(updated.prompt);
  });

  it('validates patched title and user template', () => {
    const created = createCustomPrompt({ custom: [], disabledBuiltIns: [] }, customInput());
    expect(() => updateCustomPrompt(created.library, created.prompt.id, { title: ' ' })).toThrow(
      /Title is required/
    );
    expect(() =>
      updateCustomPrompt(created.library, created.prompt.id, { userTemplate: '   ' })
    ).toThrow(/User prompt template is required/);
    expect(() =>
      updateCustomPrompt(created.library, created.prompt.id, { title: 'x'.repeat(121) })
    ).toThrow(/Title must be 120/);
  });

  it('returns null for unknown or blank ids', () => {
    const created = createCustomPrompt({ custom: [], disabledBuiltIns: [] }, customInput());
    expect(updateCustomPrompt(created.library, 'missing', { title: 'Nope' })).toBeNull();
    expect(updateCustomPrompt(created.library, '', { title: 'Nope' })).toBeNull();
    expect(updateCustomPrompt(null, 'custom_x', {})).toBeNull();
  });
});

describe('deleteCustomPrompt', () => {
  it('removes a custom prompt without mutating the original library', () => {
    const first = createCustomPrompt({ custom: [], disabledBuiltIns: [] }, customInput());
    const second = createCustomPrompt(first.library, customInput({ title: 'Second' }));
    const snapshot = JSON.parse(JSON.stringify(second.library));

    const next = deleteCustomPrompt(second.library, first.prompt.id);
    expect(next.custom.map((prompt) => prompt.title)).toEqual(['Second']);
    expect(second.library).toEqual(snapshot);
  });

  it('is a no-op for unknown ids and always returns a fresh library', () => {
    const created = createCustomPrompt({ custom: [], disabledBuiltIns: [] }, customInput());
    const next = deleteCustomPrompt(created.library, 'missing');
    expect(next).toEqual(created.library);
    expect(next).not.toBe(created.library);
  });
});

describe('setBuiltInEnabled', () => {
  it('disables and re-enables a built-in without duplication or mutation', () => {
    const original = { custom: [], disabledBuiltIns: [] };
    const disabled = setBuiltInEnabled(original, 'builtin-summarize', false);
    expect(disabled.disabledBuiltIns).toEqual(['builtin-summarize']);
    expect(original.disabledBuiltIns).toEqual([]);
    expect(listPrompts(disabled).some((prompt) => prompt.id === 'builtin-summarize')).toBe(false);

    const disabledAgain = setBuiltInEnabled(disabled, 'builtin-summarize', false);
    expect(disabledAgain.disabledBuiltIns).toEqual(['builtin-summarize']);

    const enabled = setBuiltInEnabled(disabledAgain, 'builtin-summarize', true);
    expect(enabled.disabledBuiltIns).toEqual([]);
    expect(listPrompts(enabled).some((prompt) => prompt.id === 'builtin-summarize')).toBe(true);
  });

  it('ignores unknown built-in ids', () => {
    const library = { custom: [], disabledBuiltIns: [] };
    expect(setBuiltInEnabled(library, 'not-a-builtin', false)).toEqual(library);
    expect(setBuiltInEnabled(library, null, false)).toEqual(library);
  });
});

describe('renderUserPrompt', () => {
  it('replaces selection, document, input and title tokens, including repeats', () => {
    const prompt = {
      userTemplate:
        'Title: {{title}}\nSelection: {{selection}}\nDoc: {{document}}\nInput: {{input}}\nAgain: {{selection}}',
    };
    const rendered = renderUserPrompt(prompt, {
      title: 'Draft',
      selection: 'SEL',
      document: 'DOC',
      input: 'IN',
    });
    expect(rendered).toBe('Title: Draft\nSelection: SEL\nDoc: DOC\nInput: IN\nAgain: SEL');
  });

  it('turns missing or null context values into empty strings', () => {
    const prompt = { userTemplate: 'A{{selection}}B{{document}}C{{input}}D{{title}}E' };
    expect(renderUserPrompt(prompt)).toBe('ABCDE');
    expect(
      renderUserPrompt(prompt, { selection: null, document: undefined, input: 0, title: false })
    ).toBe('ABC0DfalseE');
  });

  it('leaves unknown tokens untouched and does not re-expand context values', () => {
    const prompt = { userTemplate: '{{unknown}} {{input}} {{another}}' };
    expect(renderUserPrompt(prompt, { input: '{{title}}', title: 'SHOULD NOT APPEAR' })).toBe(
      '{{unknown}} {{title}} {{another}}'
    );
  });

  it('does not trim output and preserves surrounding whitespace', () => {
    const prompt = { userTemplate: '  Line one\n\n{{input}}\n  ' };
    expect(renderUserPrompt(prompt, { input: 'body' })).toBe('  Line one\n\nbody\n  ');
  });

  it('handles string prompts, empty prompts and non-object contexts', () => {
    expect(renderUserPrompt('Hi {{input}}', 'not-an-object')).toBe('Hi ');
    expect(renderUserPrompt('Hi {{input}}', { input: 'there' })).toBe('Hi there');
    expect(renderUserPrompt(null, { input: 'x' })).toBe('');
    expect(renderUserPrompt({}, { input: 'x' })).toBe('');
  });
});

describe('parsePromptLibraryJson and serializePromptLibrary', () => {
  it('returns an empty library for invalid JSON and non-object payloads', () => {
    const empty = { custom: [], disabledBuiltIns: [] };
    expect(parsePromptLibraryJson('')).toEqual(empty);
    expect(parsePromptLibraryJson('   ')).toEqual(empty);
    expect(parsePromptLibraryJson('{broken')).toEqual(empty);
    expect(parsePromptLibraryJson('null')).toEqual(empty);
    expect(parsePromptLibraryJson('[]')).toEqual(empty);
    expect(parsePromptLibraryJson(null)).toEqual(empty);
  });

  it('parses and normalizes a persisted library', () => {
    const raw = JSON.stringify({
      custom: [
        {
          id: 'custom_1',
          title: '  My Prompt  ',
          userTemplate: '  Summarize {{selection}}  ',
          extra: 'ignored',
        },
        { id: 'custom_1', title: 'Duplicate', userTemplate: 'x' },
      ],
      disabledBuiltIns: ['builtin-summarize', 'bogus'],
    });

    const library = parsePromptLibraryJson(raw);
    expect(library.custom).toHaveLength(1);
    expect(library.custom[0].title).toBe('My Prompt');
    expect(library.custom[0].userTemplate).toBe('Summarize {{selection}}');
    expect(library.disabledBuiltIns).toEqual(['builtin-summarize']);
  });

  it('serializes to a normalized deep clone that round-trips through JSON', () => {
    const created = createCustomPrompt(
      { custom: [], disabledBuiltIns: ['builtin-proofread'] },
      customInput(),
      '2026-01-01T00:00:00.000Z'
    );
    const serialized = serializePromptLibrary(created.library);

    expect(serialized).toEqual(created.library);
    expect(serialized).not.toBe(created.library);
    expect(serialized.custom).not.toBe(created.library.custom);
    expect(serialized.custom[0]).not.toBe(created.library.custom[0]);
    expect(serialized.disabledBuiltIns).not.toBe(created.library.disabledBuiltIns);

    serialized.custom[0].title = 'Changed';
    serialized.disabledBuiltIns.push('builtin-summarize');
    expect(created.library.custom[0].title).toBe('Tighten Release Notes');
    expect(created.library.disabledBuiltIns).toEqual(['builtin-proofread']);

    const roundTripped = parsePromptLibraryJson(JSON.stringify(created.library));
    expect(roundTripped).toEqual(created.library);
  });

  it('normalizes dirty input when serializing', () => {
    const serialized = serializePromptLibrary({
      custom: [
        { id: 'custom_1', title: 'x'.repeat(130), userTemplate: 'T {{input}}' },
        { id: 'bad' },
      ],
      disabledBuiltIns: ['bogus', 'builtin-summarize'],
    });
    expect(serialized.custom).toHaveLength(1);
    expect(serialized.custom[0].title).toHaveLength(120);
    expect(serialized.disabledBuiltIns).toEqual(['builtin-summarize']);
  });
});

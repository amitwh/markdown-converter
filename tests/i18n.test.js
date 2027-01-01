/**
 * @jest-environment node
 *
 * i18n message catalogue + locale switch seam.
 * Runs without Electron: the module only loads JSON catalogs.
 */

const fs = require('fs');
const path = require('path');

const i18n = require('../src/i18n');
const { SUPPORTED_LOCALES, LOCALES, DEFAULT_LOCALE, FALLBACK_LOCALE, normalizeLocale, createI18n } =
  i18n;

const EN_PATH = path.join(__dirname, '..', 'src', 'i18n', 'locales', 'en.json');
const HI_PATH = path.join(__dirname, '..', 'src', 'i18n', 'locales', 'hi.json');

function flattenKeys(node, prefix = '') {
  const keys = [];
  for (const [key, value] of Object.entries(node)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      keys.push(...flattenKeys(value, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

function getAtPath(node, dotted) {
  return dotted.split('.').reduce((acc, segment) => (acc ? acc[segment] : undefined), node);
}

function stripSpaces(value) {
  return value.replace(/[\u00a0\u202f\u2009]/g, ' ');
}

describe('i18n catalogs', () => {
  const enRaw = fs.readFileSync(EN_PATH, 'utf8');
  const hiRaw = fs.readFileSync(HI_PATH, 'utf8');

  test('en.json and hi.json are valid JSON objects', () => {
    let en;
    let hi;
    expect(() => {
      en = JSON.parse(enRaw);
    }).not.toThrow();
    expect(() => {
      hi = JSON.parse(hiRaw);
    }).not.toThrow();
    expect(en && typeof en === 'object' && !Array.isArray(en)).toBe(true);
    expect(hi && typeof hi === 'object' && !Array.isArray(hi)).toBe(true);
  });

  test('en and hi have the same key set', () => {
    const en = JSON.parse(enRaw);
    const hi = JSON.parse(hiRaw);
    expect(flattenKeys(hi)).toEqual(flattenKeys(en));
  });

  test('every leaf in both catalogs is a non-empty string', () => {
    for (const raw of [enRaw, hiRaw]) {
      const parsed = JSON.parse(raw);
      const keys = flattenKeys(parsed);
      expect(keys.length).toBeGreaterThanOrEqual(50);
      for (const key of keys) {
        const value = getAtPath(parsed, key);
        expect(typeof value).toBe('string');
        expect(value.trim().length).toBeGreaterThan(0);
      }
    }
  });

  test('starter catalogue covers the expected feature areas', () => {
    const en = JSON.parse(enRaw);
    const keys = flattenKeys(en);
    for (const prefix of [
      'appName',
      'menu.file',
      'file.new',
      'edit.undo',
      'view.togglePreview',
      'tools.aiSlop',
      'dialogs.preferences.title',
      'dialogs.shortcuts.title',
      'dialogs.publish.title',
      'dialogs.diagnostics.title',
      'dialogs.localModels.title',
      'status.saved',
      'common.close',
      'notifications.fileSaved',
    ]) {
      expect(keys).toContain(prefix);
    }
  });
});

describe('module constants', () => {
  test('exposes supported locales and metadata', () => {
    expect(SUPPORTED_LOCALES).toEqual(['en', 'hi']);
    expect(LOCALES).toEqual([
      { id: 'en', label: 'English' },
      { id: 'hi', label: 'हिन्दी' },
    ]);
    expect(DEFAULT_LOCALE).toBe('en');
    expect(FALLBACK_LOCALE).toBe('en');
  });
});

describe('normalizeLocale', () => {
  test.each(['en', 'en-US', 'EN', 'en_us', '  En-gB  ', 'en-IN-x'])(
    'normalizes %p to en',
    (input) => {
      expect(normalizeLocale(input)).toBe('en');
    }
  );

  test.each(['hi', 'hi-IN', 'HI_in', ' hi ', 'hi-Deva-IN'])('normalizes %p to hi', (input) => {
    expect(normalizeLocale(input)).toBe('hi');
  });

  test.each(['fr', 'de-DE', '', '   ', null, undefined, 42, {}, ['en']])(
    'returns null for unsupported or invalid %p',
    (input) => {
      expect(normalizeLocale(input)).toBeNull();
    }
  );
});

describe('createI18n basics', () => {
  let instance;

  beforeEach(() => {
    instance = createI18n();
  });

  test('defaults to en and resolves nested keys', () => {
    expect(instance.getLocale()).toBe('en');
    expect(instance.t('appName')).toBe('MarkdownConverter');
    expect(instance.t('menu.file')).toBe('File');
    expect(instance.t('file.new')).toBe('New');
    expect(instance.t('dialogs.preferences.title')).toBe('Preferences');
    expect(instance.t('notifications.fileSaved')).toBe('File saved');
  });

  test('normalizes initial locale option and falls back to en for unknown locales', () => {
    const hindi = createI18n({ locale: 'hi-IN' });
    expect(hindi.getLocale()).toBe('hi');
    expect(hindi.t('menu.file')).toBe('फ़ाइल');
    expect(hindi.t('file.save')).toBe('सहेजें');

    const unknown = createI18n({ locale: 'fr-FR' });
    expect(unknown.getLocale()).toBe('en');
    expect(unknown.t('menu.file')).toBe('File');
  });

  test('custom catalogs extend and override built-in locales', () => {
    const custom = createI18n({
      locale: 'en',
      catalogs: {
        en: {
          file: { new: 'Fresh document' },
          custom: { onlyEnglish: 'English only' },
        },
        fr: { appName: 'Traducteur' },
      },
    });

    expect(custom.t('file.new')).toBe('Fresh document');
    expect(custom.t('file.open')).toBe('Open');
    expect(custom.t('custom.onlyEnglish')).toBe('English only');
    expect(custom.t('appName')).toBe('MarkdownConverter');
  });

  test('resolves flat dotted keys and prefers an exact flat key over nesting', () => {
    const flat = createI18n({
      catalogs: {
        en: {
          'flat.key': 'Flat value',
          a: { b: 'Nested value' },
          'a.b': 'Literal dotted value',
          greeting: 'Hello {name}',
        },
      },
    });

    expect(flat.t('flat.key')).toBe('Flat value');
    expect(flat.t('a.b')).toBe('Literal dotted value');
    expect(flat.t('greeting', { name: 'Asha' })).toBe('Hello Asha');
  });

  test('catalog values are not shared with the caller-supplied object', () => {
    const override = { title: 'Custom title' };
    const custom = createI18n({ catalogs: { en: { mutable: override } } });
    override.title = 'Mutated outside';
    expect(custom.t('mutable.title')).toBe('Custom title');
  });
});

describe('interpolation', () => {
  let instance;

  beforeEach(() => {
    instance = createI18n({
      catalogs: {
        en: {
          messages: {
            welcome: 'Welcome {name}, you have {count} new {item}',
            repeated: '{name}, {name}!',
            greeting: 'Hello {name}',
          },
        },
      },
    });
  });

  test('replaces multiple tokens and stringifies values', () => {
    expect(instance.t('messages.welcome', { name: 'Asha', count: 3, item: 'messages' })).toBe(
      'Welcome Asha, you have 3 new messages'
    );
    expect(instance.t('messages.greeting', { name: 0 })).toBe('Hello 0');
    expect(instance.t('messages.greeting', { name: false })).toBe('Hello false');
  });

  test('replaces repeated tokens', () => {
    expect(instance.t('messages.repeated', { name: 'Ravi' })).toBe('Ravi, Ravi!');
  });

  test('leaves missing, null and undefined variables untouched', () => {
    expect(instance.t('messages.welcome', { name: 'Asha' })).toBe(
      'Welcome Asha, you have {count} new {item}'
    );
    expect(instance.t('messages.greeting', { name: null })).toBe('Hello {name}');
    expect(instance.t('messages.greeting', { name: undefined })).toBe('Hello {name}');
    expect(instance.t('messages.greeting')).toBe('Hello {name}');
    expect(instance.t('messages.greeting', null)).toBe('Hello {name}');
  });

  test('interpolates defaultValue strings', () => {
    expect(instance.t('missing.key', { name: 'Asha' }, { defaultValue: 'Hi {name}' })).toBe(
      'Hi Asha'
    );
  });

  test('leaves non-identifier brace content untouched', () => {
    const catalog = createI18n({ catalogs: { en: { json: '{"a": 1}' } } });
    expect(catalog.t('json')).toBe('{"a": 1}');
  });
});

describe('lookup fallback chain', () => {
  test('falls back to fallbackLocale before returning the key', () => {
    const missingKeyHandler = jest.fn();
    const instance = createI18n({
      locale: 'hi',
      missingKeyHandler,
      catalogs: { en: { custom: { onlyEnglish: 'English only' } } },
    });

    expect(instance.t('custom.onlyEnglish')).toBe('English only');
    expect(missingKeyHandler).not.toHaveBeenCalled();
  });

  test('honors a custom fallbackLocale option', () => {
    const instance = createI18n({
      locale: 'en',
      fallbackLocale: 'hi',
      catalogs: { hi: { custom: { onlyHindi: 'केवल हिंदी' } } },
    });

    expect(instance.t('custom.onlyHindi')).toBe('केवल हिंदी');
  });

  test('uses en as fallback when fallbackLocale is unsupported', () => {
    const instance = createI18n({
      locale: 'hi',
      fallbackLocale: 'fr',
      catalogs: { en: { custom: { onlyEnglish: 'English only' } } },
    });

    expect(instance.t('custom.onlyEnglish')).toBe('English only');
  });

  test('returns defaultValue, then fallback option, then the key', () => {
    const instance = createI18n();
    expect(instance.t('no.such.key')).toBe('no.such.key');
    expect(instance.t('no.such.key', {}, { defaultValue: 'Default text' })).toBe('Default text');
    expect(instance.t('no.such.key', {}, { fallback: 'Fallback text' })).toBe('Fallback text');
    expect(
      instance.t('no.such.key', {}, { defaultValue: 'Default text', fallback: 'Fallback text' })
    ).toBe('Default text');
    expect(instance.t('no.such.key', {}, { defaultValue: 123 })).toBe('no.such.key');
  });

  test('treats non-string catalog values (object nodes) as missing keys', () => {
    const missingKeyHandler = jest.fn();
    const instance = createI18n({ missingKeyHandler });
    expect(instance.t('menu')).toBe('menu');
    expect(missingKeyHandler).toHaveBeenCalledWith('menu', 'en');
  });
});

describe('missingKeyHandler', () => {
  test('is invoked once per call with key and current locale', () => {
    const missingKeyHandler = jest.fn();
    const instance = createI18n({ locale: 'hi', missingKeyHandler });

    expect(instance.t('does.not.exist')).toBe('does.not.exist');
    expect(missingKeyHandler).toHaveBeenCalledTimes(1);
    expect(missingKeyHandler).toHaveBeenCalledWith('does.not.exist', 'hi');

    instance.t('does.not.exist');
    expect(missingKeyHandler).toHaveBeenCalledTimes(2);
  });

  test('is not invoked when the key resolves in the current locale', () => {
    const missingKeyHandler = jest.fn();
    const instance = createI18n({ missingKeyHandler });
    expect(instance.t('file.new')).toBe('New');
    expect(missingKeyHandler).not.toHaveBeenCalled();
  });

  test('is invoked even when a defaultValue supplies the output', () => {
    const missingKeyHandler = jest.fn();
    const instance = createI18n({ missingKeyHandler });
    expect(instance.t('absent.key', {}, { defaultValue: 'Shown' })).toBe('Shown');
    expect(missingKeyHandler).toHaveBeenCalledWith('absent.key', 'en');
  });

  test('a throwing handler does not break translation', () => {
    const instance = createI18n({
      missingKeyHandler: () => {
        throw new Error('handler failed');
      },
    });
    expect(instance.t('absent.key')).toBe('absent.key');
    expect(instance.t('absent.key', {}, { defaultValue: 'Safe' })).toBe('Safe');
  });
});

describe('setLocale and subscribers', () => {
  test('switches translation and normalizes locale input', () => {
    const instance = createI18n();
    expect(instance.t('menu.file')).toBe('File');
    expect(instance.setLocale('hi-IN')).toBe(true);
    expect(instance.getLocale()).toBe('hi');
    expect(instance.t('menu.file')).toBe('फ़ाइल');
    expect(instance.setLocale('EN')).toBe(true);
    expect(instance.getLocale()).toBe('en');
  });

  test('rejects unsupported locales and keeps the current locale', () => {
    const instance = createI18n({ locale: 'hi' });
    const listener = jest.fn();
    instance.subscribe(listener);

    expect(instance.setLocale('fr')).toBe(false);
    expect(instance.setLocale('')).toBe(false);
    expect(instance.setLocale(null)).toBe(false);
    expect(instance.getLocale()).toBe('hi');
    expect(listener).not.toHaveBeenCalled();
  });

  test('setting the same locale returns true without notifying', () => {
    const instance = createI18n({ locale: 'en' });
    const listener = jest.fn();
    instance.subscribe(listener);

    expect(instance.setLocale('en-US')).toBe(true);
    expect(listener).not.toHaveBeenCalled();
  });

  test('notifies all subscribers with the new locale', () => {
    const instance = createI18n();
    const first = jest.fn();
    const second = jest.fn();
    instance.subscribe(first);
    instance.subscribe(second);

    instance.setLocale('hi');
    expect(first).toHaveBeenCalledWith('hi');
    expect(second).toHaveBeenCalledWith('hi');
  });

  test('unsubscribe stops notifications and is idempotent', () => {
    const instance = createI18n();
    const listener = jest.fn();
    const unsubscribe = instance.subscribe(listener);

    unsubscribe();
    unsubscribe();
    instance.setLocale('hi');
    expect(listener).not.toHaveBeenCalled();
  });

  test('a throwing listener is isolated from other listeners and setLocale', () => {
    const instance = createI18n();
    const broken = jest.fn(() => {
      throw new Error('listener failed');
    });
    const healthy = jest.fn();
    instance.subscribe(broken);
    instance.subscribe(healthy);

    expect(instance.setLocale('hi')).toBe(true);
    expect(broken).toHaveBeenCalledWith('hi');
    expect(healthy).toHaveBeenCalledWith('hi');
    expect(instance.getLocale()).toBe('hi');
  });

  test('subscribe rejects non-function listeners', () => {
    const instance = createI18n();
    expect(() => instance.subscribe('not a function')).toThrow(TypeError);
    expect(() => instance.subscribe(null)).toThrow(TypeError);
  });
});

describe('catalog inspection helpers', () => {
  test('getAvailableLocales returns metadata copies', () => {
    const instance = createI18n();
    const available = instance.getAvailableLocales();
    expect(available).toEqual(LOCALES);

    available[0].label = 'Mutated';
    available.push({ id: 'xx', label: 'Extra' });
    expect(instance.getAvailableLocales()).toEqual(LOCALES);
  });

  test('getCatalog returns a deep copy of the requested catalog', () => {
    const instance = createI18n();
    const en = JSON.parse(fs.readFileSync(EN_PATH, 'utf8'));
    const hi = JSON.parse(fs.readFileSync(HI_PATH, 'utf8'));

    const fetched = instance.getCatalog('en');
    expect(fetched).toEqual(en);
    fetched.menu.file = 'Mutated';
    fetched.file.new = 'Mutated';
    expect(instance.getCatalog('en')).toEqual(en);
    expect(instance.t('menu.file')).toBe('File');
    expect(instance.t('file.new')).toBe('New');

    expect(instance.getCatalog('hi-IN')).toEqual(hi);
    expect(instance.getCatalog('fr')).toBeNull();
  });

  test('getCatalog defaults to the current locale and includes custom overrides', () => {
    const instance = createI18n({
      locale: 'hi',
      catalogs: { hi: { custom: { banner: 'नमस्ते' } } },
    });
    expect(instance.getCatalog().menu.file).toBe('फ़ाइल');
    expect(instance.getCatalog().custom.banner).toBe('नमस्ते');
  });

  test('hasKey checks a specific locale catalog without fallback', () => {
    const instance = createI18n({
      locale: 'hi',
      catalogs: { en: { custom: { onlyEnglish: 'English only' } } },
    });

    expect(instance.hasKey('file.new')).toBe(true);
    expect(instance.hasKey('file.new', 'hi-IN')).toBe(true);
    expect(instance.hasKey('menu')).toBe(false);
    expect(instance.hasKey('missing.key')).toBe(false);
    expect(instance.hasKey('custom.onlyEnglish', 'en')).toBe(true);
    expect(instance.hasKey('custom.onlyEnglish')).toBe(false);
    expect(instance.hasKey('file.new', 'fr')).toBe(false);
  });
});

describe('formatNumber', () => {
  test('uses Indian digit grouping for en-IN', () => {
    const instance = createI18n();
    expect(stripSpaces(instance.formatNumber(100000))).toBe('1,00,000');
    expect(stripSpaces(instance.formatNumber(12345678))).toBe('1,23,45,678');
    expect(stripSpaces(instance.formatNumber(1000))).toBe('1,000');
    expect(stripSpaces(instance.formatNumber(-100000))).toBe('-1,00,000');
  });

  test('uses the current locale and accepts a locale override', () => {
    const instance = createI18n({ locale: 'hi' });
    expect(stripSpaces(instance.formatNumber(100000))).toBe('1,00,000');
    expect(stripSpaces(instance.formatNumber(100000, { locale: 'en' }))).toBe('1,00,000');
    expect(stripSpaces(instance.formatNumber(1234.5, { maximumFractionDigits: 0 }))).toBe('1,235');
  });
});

describe('formatCurrency', () => {
  test('formats INR with rupee symbol and Indian grouping', () => {
    const instance = createI18n();
    const formatted = stripSpaces(instance.formatCurrency(100000));
    expect(formatted).toContain('₹');
    expect(formatted).toBe('₹1,00,000.00');
    expect(stripSpaces(instance.formatCurrency(500))).toBe('₹500.00');
  });

  test('uses the current locale and accepts a locale override', () => {
    const instance = createI18n({ locale: 'hi' });
    const hindi = stripSpaces(instance.formatCurrency(1250000));
    expect(hindi).toContain('₹');
    expect(hindi).toBe('₹12,50,000.00');
    expect(stripSpaces(instance.formatCurrency(100000, { locale: 'en' }))).toBe('₹1,00,000.00');
  });
});

describe('formatDate', () => {
  test('formats DD/MM/YYYY in Asia/Kolkata', () => {
    const instance = createI18n();
    expect(instance.formatDate('2026-12-31T20:00:00Z')).toBe('01/01/2027');
    expect(instance.formatDate(new Date(Date.UTC(2026, 11, 31, 20, 0, 0)))).toBe('01/01/2027');
    expect(instance.formatDate(Date.UTC(2026, 11, 31, 20, 0, 0))).toBe('01/01/2027');
    expect(instance.formatDate('2026-06-15T09:00:00Z')).toBe('15/06/2026');
  });

  test('defaults to the current instant in DD/MM/YYYY shape', () => {
    const instance = createI18n();
    expect(instance.formatDate()).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
  });

  test('appends HH:mm in 24-hour IST time when withTime is set', () => {
    const instance = createI18n();
    expect(instance.formatDate('2026-12-31T20:00:00Z', { withTime: true })).toBe(
      '01/01/2027 01:30'
    );
    expect(instance.formatDate('2027-01-01T18:45:00Z', { withTime: true })).toBe(
      '02/01/2027 00:15'
    );
    expect(instance.formatDate('2026-06-15T09:45:00Z', { withTime: true })).toBe(
      '15/06/2026 15:15'
    );
  });

  test('uses the current locale and accepts a locale override', () => {
    const instance = createI18n({ locale: 'hi' });
    expect(instance.formatDate('2026-12-31T20:00:00Z')).toBe('01/01/2027');
    expect(instance.formatDate('2026-12-31T20:00:00Z', { locale: 'en' })).toBe('01/01/2027');
    expect(instance.formatDate('2026-12-31T20:00:00Z', { locale: 'fr' })).toBe('01/01/2027');
  });

  test('throws RangeError for invalid dates', () => {
    const instance = createI18n();
    expect(() => instance.formatDate('not-a-date')).toThrow(RangeError);
    expect(() => instance.formatDate(new Date(NaN))).toThrow(RangeError);
  });
});

describe('default singleton exports', () => {
  afterEach(() => {
    i18n._resetForTests();
  });

  test('exposes convenience functions bound to a default en instance', () => {
    expect(i18n.getLocale()).toBe('en');
    expect(i18n.t('file.new')).toBe('New');
    expect(i18n.getAvailableLocales()).toEqual(LOCALES);
    expect(stripSpaces(i18n.formatNumber(100000))).toBe('1,00,000');
    expect(stripSpaces(i18n.formatCurrency(100000))).toBe('₹1,00,000.00');
    expect(i18n.formatDate('2026-12-31T20:00:00Z')).toBe('01/01/2027');
  });

  test('setLocale affects t and rejects unsupported locales', () => {
    expect(i18n.setLocale('hi-IN')).toBe(true);
    expect(i18n.getLocale()).toBe('hi');
    expect(i18n.t('menu.file')).toBe('फ़ाइल');
    expect(i18n.setLocale('zz')).toBe(false);
    expect(i18n.getLocale()).toBe('hi');
  });

  test('subscribe receives locale changes and unsubscribe stops them', () => {
    const listener = jest.fn();
    const unsubscribe = i18n.subscribe(listener);

    i18n.setLocale('hi');
    expect(listener).toHaveBeenCalledWith('hi');

    unsubscribe();
    i18n.setLocale('en');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  test('_resetForTests restores en and clears subscribers', () => {
    const listener = jest.fn();
    i18n.subscribe(listener);
    i18n.setLocale('hi');

    i18n._resetForTests();
    expect(i18n.getLocale()).toBe('en');
    expect(i18n.t('file.new')).toBe('New');

    i18n.setLocale('hi');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

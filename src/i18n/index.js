/**
 * i18n message catalogue + locale switch seam.
 *
 * Pure CommonJS with no Electron dependency: the built-in JSON catalogues are
 * required directly so both the main process and tests can use this module.
 *
 * Contract notes:
 * - Keys may be flat (`"a.b": "..."`) or nested (`a: { b: "..." }`). An exact
 *   flat key wins over nested traversal.
 * - Lookup order: current locale -> fallback locale -> `options.defaultValue`
 *   -> `options.fallback` -> the key itself. Only string values resolve; a key
 *   pointing at an object is treated as missing.
 * - `missingKeyHandler(key, locale)` runs once per `t()` call when the key is
 *   absent from both the current and fallback catalogues (even if a default
 *   value supplies the output). Handler errors are swallowed.
 * - Interpolation uses `{name}` tokens. Values are stringified; a variable that
 *   is absent, null or undefined leaves its `{name}` token untouched. Other
 *   brace content is not touched.
 * - `normalizeLocale()` returns a supported base language or `null`.
 * - `setLocale()` returns `false` (locale unchanged) for unsupported inputs,
 *   `true` on success. Switching to the current locale returns `true` without
 *   notifying subscribers. Listener errors are isolated.
 * - Dates are rendered in Asia/Kolkata as DD/MM/YYYY (HH:mm with `withTime`),
 *   built from Intl parts so the app-wide IST/DD-MM-YYYY rules always hold.
 */

const BUILT_IN_CATALOGS = {
  en: require('./locales/en.json'),
  hi: require('./locales/hi.json'),
};

const SUPPORTED_LOCALES = ['en', 'hi'];
const LOCALES = [
  { id: 'en', label: 'English' },
  { id: 'hi', label: 'हिन्दी' },
];
const DEFAULT_LOCALE = 'en';
const FALLBACK_LOCALE = 'en';

const INTL_LOCALES = {
  en: 'en-IN',
  hi: 'hi-IN',
};

const IST_TIME_ZONE = 'Asia/Kolkata';

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PLACEHOLDER_PATTERN = /\{([A-Za-z0-9_.$-]+)\}/g;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cloneDeep(value) {
  if (Array.isArray(value)) return value.map(cloneDeep);
  if (isPlainObject(value)) {
    const copy = {};
    for (const key of Object.keys(value)) {
      if (BLOCKED_KEYS.has(key)) continue;
      copy[key] = cloneDeep(value[key]);
    }
    return copy;
  }
  return value;
}

function mergeCatalogs(base, override) {
  const result = cloneDeep(base);
  if (!isPlainObject(override)) return result;
  for (const key of Object.keys(override)) {
    if (BLOCKED_KEYS.has(key)) continue;
    const next = override[key];
    if (isPlainObject(next) && isPlainObject(result[key])) {
      result[key] = mergeCatalogs(result[key], next);
    } else {
      result[key] = cloneDeep(next);
    }
  }
  return result;
}

/**
 * Normalize a locale tag such as `en-US`, `EN` or `hi_IN` to a supported base
 * language (`en` / `hi`). Returns `null` for unsupported or invalid input.
 */
function normalizeLocale(locale) {
  if (typeof locale !== 'string') return null;
  const base = locale.trim().toLowerCase().replace(/_/g, '-').split('-')[0];
  return SUPPORTED_LOCALES.includes(base) ? base : null;
}

function resolveKey(catalog, key) {
  if (!isPlainObject(catalog) || typeof key !== 'string' || key.length === 0) return undefined;

  if (Object.prototype.hasOwnProperty.call(catalog, key)) {
    const direct = catalog[key];
    if (typeof direct === 'string') return direct;
  }

  if (!key.includes('.')) return undefined;

  let node = catalog;
  for (const segment of key.split('.')) {
    if (!isPlainObject(node) || !Object.prototype.hasOwnProperty.call(node, segment)) {
      return undefined;
    }
    node = node[segment];
  }
  return typeof node === 'string' ? node : undefined;
}

function interpolate(template, vars) {
  if (typeof template !== 'string' || !template.includes('{')) return template;
  const values = isPlainObject(vars) ? vars : {};
  return template.replace(PLACEHOLDER_PATTERN, (match, name) => {
    if (!Object.prototype.hasOwnProperty.call(values, name)) return match;
    const value = values[name];
    if (value === undefined || value === null) return match;
    return String(value);
  });
}

function intlLocaleFor(locale) {
  return INTL_LOCALES[locale] || INTL_LOCALES[DEFAULT_LOCALE];
}

const dateFormatterCache = new Map();

function getDateFormatter(intlLocale, withTime) {
  const cacheKey = `${intlLocale}|${withTime ? 'time' : 'date'}`;
  let formatter = dateFormatterCache.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(intlLocale, {
      timeZone: IST_TIME_ZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      ...(withTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}),
    });
    dateFormatterCache.set(cacheKey, formatter);
  }
  return formatter;
}

function formatNumberFor(getCurrentLocale, value, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const { locale: requestedLocale, ...intlOptions } = opts;
  const locale = normalizeLocale(requestedLocale) || getCurrentLocale();
  return new Intl.NumberFormat(intlLocaleFor(locale), intlOptions).format(Number(value));
}

function formatCurrencyFor(getCurrentLocale, amount, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const { locale: requestedLocale, ...intlOptions } = opts;
  const locale = normalizeLocale(requestedLocale) || getCurrentLocale();
  return new Intl.NumberFormat(intlLocaleFor(locale), {
    ...intlOptions,
    style: 'currency',
    currency: 'INR',
  }).format(Number(amount));
}

function formatDateFor(getCurrentLocale, date = new Date(), options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const locale = normalizeLocale(opts.locale) || getCurrentLocale();
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) {
    throw new RangeError('formatDate: invalid date');
  }

  const parts = getDateFormatter(intlLocaleFor(locale), Boolean(opts.withTime)).formatToParts(
    value
  );
  const pick = (type) => {
    const part = parts.find((entry) => entry.type === type);
    return part ? part.value : '';
  };
  const datePart = `${pick('day')}/${pick('month')}/${pick('year')}`;
  return opts.withTime ? `${datePart} ${pick('hour')}:${pick('minute')}` : datePart;
}

/**
 * Create an isolated i18n instance.
 *
 * @param {object} [options]
 * @param {string} [options.locale='en'] Supported locale (normalized; invalid falls back to en).
 * @param {string} [options.fallbackLocale='en'] Fallback locale (normalized; invalid falls back to en).
 * @param {object} [options.catalogs] Per-locale catalog overrides/extensions, merged over built-ins.
 * @param {(key: string, locale: string) => void} [options.missingKeyHandler]
 */
function createI18n(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const catalogs = {};

  for (const id of SUPPORTED_LOCALES) {
    catalogs[id] = mergeCatalogs(BUILT_IN_CATALOGS[id] || {}, null);
  }
  if (isPlainObject(opts.catalogs)) {
    for (const [rawLocale, catalog] of Object.entries(opts.catalogs)) {
      const id = normalizeLocale(rawLocale);
      if (id && isPlainObject(catalog)) {
        catalogs[id] = mergeCatalogs(catalogs[id], catalog);
      }
    }
  }

  const fallbackLocale = normalizeLocale(opts.fallbackLocale) || FALLBACK_LOCALE;
  let currentLocale = normalizeLocale(opts.locale) || DEFAULT_LOCALE;
  const missingKeyHandler =
    typeof opts.missingKeyHandler === 'function' ? opts.missingKeyHandler : null;
  const listeners = new Set();

  const getLocale = () => currentLocale;

  function reportMissingKey(key) {
    if (!missingKeyHandler) return;
    try {
      missingKeyHandler(key, currentLocale);
    } catch {
      // A broken handler must not break translation.
    }
  }

  function resolveTemplate(key, callOptions) {
    const primary = resolveKey(catalogs[currentLocale], key);
    if (primary !== undefined) return primary;

    if (fallbackLocale && fallbackLocale !== currentLocale) {
      const fallbackValue = resolveKey(catalogs[fallbackLocale], key);
      if (fallbackValue !== undefined) return fallbackValue;
    }

    reportMissingKey(key);
    if (typeof callOptions.defaultValue === 'string') return callOptions.defaultValue;
    if (typeof callOptions.fallback === 'string') return callOptions.fallback;
    return key;
  }

  function t(key, vars = {}, callOptions = {}) {
    const opts = isPlainObject(callOptions) ? callOptions : {};
    const template = resolveTemplate(key, opts);
    return interpolate(template, vars);
  }

  function setLocale(locale) {
    const normalized = normalizeLocale(locale);
    if (!normalized) return false;
    if (normalized === currentLocale) return true;

    currentLocale = normalized;
    for (const listener of Array.from(listeners)) {
      try {
        listener(currentLocale);
      } catch {
        // Listener failures are isolated; the locale switch still succeeds.
      }
    }
    return true;
  }

  function getAvailableLocales() {
    return LOCALES.filter((entry) => Boolean(catalogs[entry.id])).map((entry) => ({ ...entry }));
  }

  function getCatalog(locale = currentLocale) {
    const normalized = normalizeLocale(locale);
    if (!normalized || !catalogs[normalized]) return null;
    return cloneDeep(catalogs[normalized]);
  }

  function hasKey(key, locale = currentLocale) {
    const normalized = normalizeLocale(locale);
    if (!normalized || !catalogs[normalized]) return false;
    return resolveKey(catalogs[normalized], key) !== undefined;
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('subscribe(listener) requires a function');
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    t,
    setLocale,
    getLocale,
    getAvailableLocales,
    getCatalog,
    hasKey,
    formatNumber: (value, formatOptions) => formatNumberFor(getLocale, value, formatOptions),
    formatDate: (date, formatOptions) => formatDateFor(getLocale, date, formatOptions),
    formatCurrency: (amount, formatOptions) => formatCurrencyFor(getLocale, amount, formatOptions),
    subscribe,
  };
}

let singleton = createI18n();

function t(...args) {
  return singleton.t(...args);
}

function setLocale(locale) {
  return singleton.setLocale(locale);
}

function getLocale() {
  return singleton.getLocale();
}

function getAvailableLocales() {
  return singleton.getAvailableLocales();
}

function formatNumber(value, options) {
  return singleton.formatNumber(value, options);
}

function formatDate(date, options) {
  return singleton.formatDate(date, options);
}

function formatCurrency(amount, options) {
  return singleton.formatCurrency(amount, options);
}

function subscribe(listener) {
  return singleton.subscribe(listener);
}

function _resetForTests() {
  singleton = createI18n();
}

module.exports = {
  SUPPORTED_LOCALES,
  LOCALES,
  DEFAULT_LOCALE,
  FALLBACK_LOCALE,
  normalizeLocale,
  createI18n,
  t,
  setLocale,
  getLocale,
  getAvailableLocales,
  formatNumber,
  formatDate,
  formatCurrency,
  subscribe,
  _resetForTests,
};

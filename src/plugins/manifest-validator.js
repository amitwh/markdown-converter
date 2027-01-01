'use strict';

/**
 * Plugin SDK v2 manifest validator.
 *
 * Pure CommonJS (no fs/path/Electron) so it can run in the plugin loader,
 * the renderer, tests and a future web build.
 *
 * Validation contract
 * -------------------
 * `validateManifest(manifest, options)` never throws; it returns:
 *
 *   { valid: boolean, errors: string[], warnings: string[], normalized?: object }
 *
 * Required fields:
 *   - `id`: lowercase string matching `PLUGIN_ID_PATTERN`, max 80 characters.
 *     The pattern permits a leading underscore so the bundled `_sample`
 *     manifest validates; normal plugin ids should start with `[a-z0-9]`.
 *   - `name`: non-empty string, max 120 characters.
 *   - `version`: semver-ish `MAJOR.MINOR.PATCH` (optional `-prerelease` / `+build`).
 *   - `description`: non-empty string, max 500 characters.
 *
 * Optional fields:
 *   - `icon`: string.
 *   - `apiVersion`: integer, default 1; accepted values are 1 and 2. Anything
 *     else is an error. Omitting it produces a warning and normalises to 1.
 *   - `extensionPoints`: object. Validated keys are `sidebar` (array of
 *     `{ id, title, order? }`, unique ids) and `commands` (array of
 *     `{ id, label, shortcut?, handler? }`, unique ids). Other keys (for
 *     example the built-in `statusBar` and `exportFormats`) are preserved
 *     untouched and are not errors.
 *   - `settings`: array of `{ key, type, default, label }`, unique keys;
 *     allowed types are `string`, `number`, `boolean` and `select`.
 *     `default` is required and must match the declared type (`select`
 *     defaults to a string).
 *   - `permissions`: array of strings from `ALLOWED_PERMISSIONS`. Unknown
 *     permissions are reported as warnings, not errors, so plugins written
 *     against a newer SDK still load on older hosts; they are retained in the
 *     normalised manifest.
 *   - `entry`: safe relative path (no absolute paths, drive letters, URL
 *     schemes, null bytes or `..` segments).
 *
 * Unknown top-level fields are ignored (neither errors nor warnings).
 * `options.loadedIds` may be a Set or array of already-loaded plugin ids; a
 * duplicate produces `Duplicate plugin id: "<id>"` in `errors`.
 *
 * `normalized` is returned only when the manifest is valid. It is a shallow
 * clone with defaulted `apiVersion` (the input object is never mutated).
 *
 * @module manifest-validator
 */

const SUPPORTED_API_VERSIONS = Object.freeze([1, 2]);
const DEFAULT_API_VERSION = 1;

const ALLOWED_PERMISSIONS = Object.freeze([
  'filesystem:read',
  'filesystem:write',
  'network',
  'clipboard',
  'notifications',
]);

const ALLOWED_SETTING_TYPES = Object.freeze(['string', 'number', 'boolean', 'select']);

// Leading underscore is tolerated for the bundled `_sample` plugin; all other
// ids must begin with a lowercase letter or digit.
const PLUGIN_ID_PATTERN = /^[a-z0-9_][a-z0-9._-]*$/;
const EXTENSION_ID_PATTERN = /^[a-z0-9_][a-z0-9._-]*$/;
const SETTING_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9._-]*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+].*)?$/;
const MAX_ID_LENGTH = 80;
const MAX_NAME_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_SETTING_KEY_LENGTH = 80;
const MAX_EXTENSION_ID_LENGTH = 80;

/** @param {*} value @returns {boolean} */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {*} value @returns {boolean} */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Validate a required string field and push error messages.
 * @param {object} manifest
 * @param {string} field
 * @param {number} maxLength
 * @param {string[]} errors
 * @returns {boolean} true when present, a string and within the length cap
 */
function validateRequiredString(manifest, field, maxLength, errors) {
  const value = manifest[field];
  if (value === undefined || value === null || value === '') {
    errors.push(`Manifest missing required field: ${field}`);
    return false;
  }
  if (typeof value !== 'string') {
    errors.push(`Manifest field "${field}" must be a string`);
    return false;
  }
  if (value.trim().length === 0) {
    errors.push(`Manifest field "${field}" must be a non-empty string`);
    return false;
  }
  if (value.length > maxLength) {
    errors.push(`Manifest field "${field}" must be at most ${maxLength} characters`);
    return false;
  }
  return true;
}

function validatePluginId(manifest, loadedIds, errors) {
  if (!validateRequiredString(manifest, 'id', MAX_ID_LENGTH, errors)) return;
  const id = manifest.id;
  if (!PLUGIN_ID_PATTERN.test(id)) {
    errors.push(
      `Manifest field "id" must match ${PLUGIN_ID_PATTERN} (lowercase letters, digits, ".", "_" or "-")`
    );
    return;
  }
  if (loadedIds && loadedIds.has(id)) {
    errors.push(`Duplicate plugin id: "${id}"`);
  }
}

function validateApiVersion(manifest, errors, warnings) {
  if (manifest.apiVersion === undefined) {
    warnings.push(`Manifest does not declare apiVersion; defaulting to ${DEFAULT_API_VERSION}`);
    return DEFAULT_API_VERSION;
  }
  const { apiVersion } = manifest;
  if (typeof apiVersion !== 'number' || !Number.isInteger(apiVersion)) {
    errors.push('Manifest field "apiVersion" must be an integer number');
    return DEFAULT_API_VERSION;
  }
  if (!SUPPORTED_API_VERSIONS.includes(apiVersion)) {
    errors.push(
      `Unsupported apiVersion: ${apiVersion} (supported: ${SUPPORTED_API_VERSIONS.join(', ')})`
    );
    return DEFAULT_API_VERSION;
  }
  return apiVersion;
}

function validateUniqueExtensionId(id, fieldPath, seen, kind, errors) {
  if (id === undefined || id === null || id === '') {
    errors.push(`Manifest field "${fieldPath}" is required`);
    return;
  }
  if (typeof id !== 'string') {
    errors.push(`Manifest field "${fieldPath}" must be a string`);
    return;
  }
  if (id.length > MAX_EXTENSION_ID_LENGTH || !EXTENSION_ID_PATTERN.test(id)) {
    errors.push(
      `Manifest field "${fieldPath}" must match ${EXTENSION_ID_PATTERN} and be at most ${MAX_EXTENSION_ID_LENGTH} characters`
    );
    return;
  }
  if (seen.has(id)) {
    errors.push(`Duplicate ${kind} id: "${id}"`);
    return;
  }
  seen.add(id);
}

function validateSidebar(sidebar, errors) {
  if (sidebar === undefined) return;
  if (!Array.isArray(sidebar)) {
    errors.push('Manifest field "extensionPoints.sidebar" must be an array');
    return;
  }
  const seen = new Set();
  sidebar.forEach((item, index) => {
    const path = `extensionPoints.sidebar[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`Manifest field "${path}" must be an object`);
      return;
    }
    validateUniqueExtensionId(item.id, `${path}.id`, seen, 'sidebar', errors);
    if (!isNonEmptyString(item.title)) {
      errors.push(`Manifest field "${path}.title" must be a non-empty string`);
    }
    if (
      item.order !== undefined &&
      (typeof item.order !== 'number' || !Number.isFinite(item.order))
    ) {
      errors.push(`Manifest field "${path}.order" must be a finite number`);
    }
  });
}

function validateCommands(commands, errors) {
  if (commands === undefined) return;
  if (!Array.isArray(commands)) {
    errors.push('Manifest field "extensionPoints.commands" must be an array');
    return;
  }
  const seen = new Set();
  commands.forEach((item, index) => {
    const path = `extensionPoints.commands[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`Manifest field "${path}" must be an object`);
      return;
    }
    validateUniqueExtensionId(item.id, `${path}.id`, seen, 'command', errors);
    if (!isNonEmptyString(item.label)) {
      errors.push(`Manifest field "${path}.label" must be a non-empty string`);
    }
    if (item.shortcut !== undefined && typeof item.shortcut !== 'string') {
      errors.push(`Manifest field "${path}.shortcut" must be a string`);
    }
    if (item.handler !== undefined && typeof item.handler !== 'string') {
      errors.push(`Manifest field "${path}.handler" must be a string`);
    }
  });
}

function validateExtensionPoints(extensionPoints, errors) {
  if (extensionPoints === undefined) return;
  if (!isPlainObject(extensionPoints)) {
    errors.push('Manifest field "extensionPoints" must be an object');
    return;
  }
  validateSidebar(extensionPoints.sidebar, errors);
  validateCommands(extensionPoints.commands, errors);
}

function isValidSettingDefault(type, value) {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'select':
      return typeof value === 'string';
    default:
      return false;
  }
}

function validateSettings(settings, errors) {
  if (settings === undefined) return;
  if (!Array.isArray(settings)) {
    errors.push('Manifest field "settings" must be an array');
    return;
  }
  const seen = new Set();
  settings.forEach((item, index) => {
    const path = `settings[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`Manifest field "${path}" must be an object`);
      return;
    }

    const keyValue = item.key;
    if (keyValue === undefined || keyValue === null || keyValue === '') {
      errors.push(`Manifest field "${path}.key" is required`);
    } else if (typeof keyValue !== 'string') {
      errors.push(`Manifest field "${path}.key" must be a string`);
    } else if (keyValue.length > MAX_SETTING_KEY_LENGTH || !SETTING_KEY_PATTERN.test(keyValue)) {
      errors.push(
        `Manifest field "${path}.key" must match ${SETTING_KEY_PATTERN} and be at most ${MAX_SETTING_KEY_LENGTH} characters`
      );
    } else if (seen.has(keyValue)) {
      errors.push(`Duplicate setting key: "${keyValue}"`);
    } else {
      seen.add(keyValue);
    }

    const typeValid = ALLOWED_SETTING_TYPES.includes(item.type);
    if (!typeValid) {
      errors.push(
        `Manifest field "${path}.type" must be one of: ${ALLOWED_SETTING_TYPES.join(', ')}`
      );
    }

    if (!isNonEmptyString(item.label)) {
      errors.push(`Manifest field "${path}.label" must be a non-empty string`);
    }

    if (!Object.prototype.hasOwnProperty.call(item, 'default')) {
      errors.push(`Manifest field "${path}.default" is required`);
    } else if (typeValid && !isValidSettingDefault(item.type, item.default)) {
      errors.push(`Manifest field "${path}.default" must be a valid ${item.type} value`);
    }
  });
}

function validatePermissions(permissions, errors, warnings) {
  if (permissions === undefined) return;
  if (!Array.isArray(permissions)) {
    errors.push('Manifest field "permissions" must be an array');
    return;
  }
  permissions.forEach((permission, index) => {
    if (!isNonEmptyString(permission)) {
      errors.push(`Manifest field "permissions[${index}]" must be a non-empty string`);
      return;
    }
    if (!ALLOWED_PERMISSIONS.includes(permission)) {
      warnings.push(
        `Unknown permission: "${permission}" (allowed: ${ALLOWED_PERMISSIONS.join(', ')})`
      );
    }
  });
}

function validateEntry(entry, errors) {
  if (entry === undefined) return;
  if (!isNonEmptyString(entry)) {
    errors.push('Manifest field "entry" must be a non-empty relative path');
    return;
  }
  if (entry.includes('\0')) {
    errors.push('Manifest field "entry" must not contain null bytes');
    return;
  }
  if (/^[\\/]/.test(entry) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(entry)) {
    errors.push(
      'Manifest field "entry" must be a relative path (absolute paths and URLs are not allowed)'
    );
    return;
  }
  if (entry.split(/[\\/]/).includes('..')) {
    errors.push('Manifest field "entry" must not contain ".." segments');
  }
}

function cloneNormalized(manifest, apiVersion) {
  const normalized = { ...manifest, apiVersion };
  if (isPlainObject(manifest.extensionPoints)) {
    const extensionPoints = { ...manifest.extensionPoints };
    if (Array.isArray(extensionPoints.sidebar)) {
      extensionPoints.sidebar = extensionPoints.sidebar.map((item) => ({ ...item }));
    }
    if (Array.isArray(extensionPoints.commands)) {
      extensionPoints.commands = extensionPoints.commands.map((item) => ({ ...item }));
    }
    normalized.extensionPoints = extensionPoints;
  }
  if (Array.isArray(manifest.settings)) {
    normalized.settings = manifest.settings.map((item) => ({ ...item }));
  }
  if (Array.isArray(manifest.permissions)) {
    normalized.permissions = [...manifest.permissions];
  }
  return normalized;
}

/**
 * Validate a plugin manifest.
 *
 * @param {object} manifest Parsed manifest object.
 * @param {object} [options]
 * @param {Set<string>|string[]} [options.loadedIds] Ids of already-loaded plugins.
 * @returns {{valid: boolean, errors: string[], warnings: string[], normalized?: object}}
 */
function validateManifest(manifest, options = {}) {
  const errors = [];
  const warnings = [];

  if (!isPlainObject(manifest)) {
    return { valid: false, errors: ['Manifest must be an object'], warnings };
  }

  const opts = isPlainObject(options) ? options : {};
  let loadedIds = null;
  if (opts.loadedIds instanceof Set) loadedIds = opts.loadedIds;
  else if (Array.isArray(opts.loadedIds)) loadedIds = new Set(opts.loadedIds);

  validatePluginId(manifest, loadedIds, errors);
  validateRequiredString(manifest, 'name', MAX_NAME_LENGTH, errors);

  const version = manifest.version;
  if (version === undefined || version === null || version === '') {
    errors.push('Manifest missing required field: version');
  } else if (typeof version !== 'string') {
    errors.push('Manifest field "version" must be a string');
  } else if (!VERSION_PATTERN.test(version)) {
    errors.push('Manifest field "version" must be a semver string matching MAJOR.MINOR.PATCH');
  }

  validateRequiredString(manifest, 'description', MAX_DESCRIPTION_LENGTH, errors);

  if (manifest.icon !== undefined && typeof manifest.icon !== 'string') {
    errors.push('Manifest field "icon" must be a string');
  }

  const apiVersion = validateApiVersion(manifest, errors, warnings);
  validateExtensionPoints(manifest.extensionPoints, errors);
  validateSettings(manifest.settings, errors);
  validatePermissions(manifest.permissions, errors, warnings);
  validateEntry(manifest.entry, errors);

  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }
  return {
    valid: true,
    errors,
    warnings,
    normalized: cloneNormalized(manifest, apiVersion),
  };
}

module.exports = {
  validateManifest,
  SUPPORTED_API_VERSIONS,
  DEFAULT_API_VERSION,
  ALLOWED_PERMISSIONS,
  ALLOWED_SETTING_TYPES,
};

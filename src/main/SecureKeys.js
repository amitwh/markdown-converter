'use strict';

/**
 * API-key protection using Electron safeStorage (Windows DPAPI, macOS
 * Keychain, Linux Secret Service/libsecret or KWallet). Values are stored as
 * `pwenc:v1:<base64>` envelopes inside settings.json and decrypted only in
 * main memory when needed. When safeStorage is unavailable or uses the
 * Linux `basic_text` fallback, the caller is told honestly via
 * getStorageInfo() and plaintext is preserved rather than faking security.
 *
 * @module SecureKeys
 */

const ENVELOPE_PREFIX = 'pwenc:v1:';
const AI_KEY_SETTING = 'plugins.ai-assistant.apiKey';
const AI_PROFILES_SETTING = 'plugins.ai-assistant.profiles';

function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(ENVELOPE_PREFIX);
}

/**
 * Report the platform's credential-storage capability without exposing keys.
 * @param {object} safeStorage electron.safeStorage-like API
 */
function getStorageInfo(safeStorage) {
  let available = false;
  try {
    available = Boolean(
      safeStorage &&
        typeof safeStorage.isEncryptionAvailable === 'function' &&
        safeStorage.isEncryptionAvailable()
    );
  } catch {
    available = false;
  }
  let backend = 'none';
  if (available) {
    try {
      if (typeof safeStorage.getSelectedStorageBackend === 'function') {
        backend = String(safeStorage.getSelectedStorageBackend() || 'unknown');
      } else if (process.platform === 'win32') backend = 'dpapi';
      else if (process.platform === 'darwin') backend = 'keychain';
      else backend = 'unknown';
    } catch {
      backend = 'unknown';
    }
  }
  const strong =
    available && !['none', 'unknown', 'basic_text', 'plaintext'].includes(backend);
  let note = 'API keys cannot be encrypted on this system and are stored locally in plaintext.';
  if (available && backend === 'basic_text') {
    note = 'No OS keyring is available; keys use a weak fallback obfuscation (basic_text).';
  } else if (available && strong) {
    note = `API keys are encrypted at rest using the OS credential store (${backend}).`;
  } else if (available) {
    note = `API keys are encrypted at rest (backend: ${backend}).`;
  }
  return { available, backend, strong, encryptedAtRest: available, note };
}

/** Encrypt one secret; returns input unchanged when encryption is unavailable. */
function encryptSecret(plaintext, safeStorage) {
  if (typeof plaintext !== 'string' || plaintext.length === 0) return plaintext;
  if (isEncrypted(plaintext)) return plaintext;
  if (!getStorageInfo(safeStorage).available) return plaintext;
  try {
    const buf = safeStorage.encryptString(plaintext);
    if (!buf) return plaintext;
    return `${ENVELOPE_PREFIX}${Buffer.from(buf).toString('base64')}`;
  } catch {
    return plaintext;
  }
}

/** Decrypt one stored secret; malformed/corrupt envelopes decrypt to ''. */
function decryptSecret(stored, safeStorage) {
  if (typeof stored !== 'string' || stored.length === 0) return '';
  if (!isEncrypted(stored)) return stored;
  if (!safeStorage || typeof safeStorage.decryptString !== 'function') return '';
  try {
    const raw = Buffer.from(stored.slice(ENVELOPE_PREFIX.length), 'base64');
    const plain = safeStorage.decryptString(raw);
    return typeof plain === 'string' ? plain : String(plain ?? '');
  } catch {
    return '';
  }
}

function mapProfileKeys(profiles, transform) {
  if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles)) return profiles;
  const out = {};
  for (const [provider, profile] of Object.entries(profiles)) {
    if (
      profile &&
      typeof profile === 'object' &&
      !Array.isArray(profile) &&
      typeof profile.apiKey === 'string' &&
      profile.apiKey.length > 0
    ) {
      out[provider] = { ...profile, apiKey: transform(profile.apiKey) };
    } else {
      out[provider] = profile;
    }
  }
  return out;
}

function encryptProfiles(profiles, safeStorage) {
  return mapProfileKeys(profiles, (key) => encryptSecret(key, safeStorage));
}

function decryptProfiles(profiles, safeStorage) {
  return mapProfileKeys(profiles, (key) => decryptSecret(key, safeStorage));
}

/**
 * Migrate plaintext AI keys in a raw settings object to encrypted envelopes.
 * Returns a new object (does not mutate input) and whether anything changed.
 */
function migrateSettingsObject(settings, safeStorage) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    return { settings, changed: false };
  }
  if (!getStorageInfo(safeStorage).available) return { settings, changed: false };
  const next = { ...settings };
  let changed = false;
  const rawKey = next[AI_KEY_SETTING];
  if (typeof rawKey === 'string' && rawKey && !isEncrypted(rawKey)) {
    const enc = encryptSecret(rawKey, safeStorage);
    if (enc !== rawKey) {
      next[AI_KEY_SETTING] = enc;
      changed = true;
    }
  }
  const rawProfiles = next[AI_PROFILES_SETTING];
  if (rawProfiles && typeof rawProfiles === 'object' && !Array.isArray(rawProfiles)) {
    const encProfiles = encryptProfiles(rawProfiles, safeStorage);
    if (JSON.stringify(encProfiles) !== JSON.stringify(rawProfiles)) {
      next[AI_PROFILES_SETTING] = encProfiles;
      changed = true;
    }
  }
  return { settings: next, changed };
}

module.exports = {
  ENVELOPE_PREFIX,
  AI_KEY_SETTING,
  AI_PROFILES_SETTING,
  isEncrypted,
  getStorageInfo,
  encryptSecret,
  decryptSecret,
  encryptProfiles,
  decryptProfiles,
  migrateSettingsObject,
};

/** @jest-environment node */
const SecureKeys = require('../../src/main/SecureKeys');
const AtomicFile = require('../../src/main/AtomicFile');
const fs = require('fs');
const os = require('os');
const path = require('path');

function fakeSafeStorage(overrides = {}) {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (plain) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf) => {
      const text = buf.toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('corrupt ciphertext');
      return text.slice(4);
    },
    ...overrides,
  };
}

describe('SecureKeys', () => {
  test('encrypts and decrypts secrets with an envelope', () => {
    const ss = fakeSafeStorage();
    const stored = SecureKeys.encryptSecret('sk-secret', ss);
    expect(SecureKeys.isEncrypted(stored)).toBe(true);
    expect(stored).not.toContain('sk-secret');
    expect(SecureKeys.decryptSecret(stored, ss)).toBe('sk-secret');
    // already-encrypted values are not double-wrapped
    expect(SecureKeys.encryptSecret(stored, ss)).toBe(stored);
  });

  test('handles plaintext legacy values, empties and corrupt envelopes', () => {
    const ss = fakeSafeStorage();
    expect(SecureKeys.decryptSecret('plain-key', ss)).toBe('plain-key');
    expect(SecureKeys.decryptSecret('', ss)).toBe('');
    expect(SecureKeys.encryptSecret('', ss)).toBe('');
    expect(SecureKeys.decryptSecret(SecureKeys.ENVELOPE_PREFIX + 'not-base64', ss)).toBe('');
    expect(
      SecureKeys.decryptSecret(
        SecureKeys.ENVELOPE_PREFIX + 'AAAA',
        fakeSafeStorage({
          decryptString: () => {
            throw new Error('bad decrypt');
          },
        })
      )
    ).toBe('');
  });

  test('reports capability honestly and never fakes encryption when unavailable', () => {
    const unavailable = fakeSafeStorage({ isEncryptionAvailable: () => false });
    expect(SecureKeys.getStorageInfo(unavailable)).toEqual(
      expect.objectContaining({ available: false, strong: false, encryptedAtRest: false })
    );
    expect(SecureKeys.getStorageInfo(unavailable).note).toMatch(/plaintext/);
    expect(SecureKeys.encryptSecret('plain', unavailable)).toBe('plain');

    const basic = fakeSafeStorage({ getSelectedStorageBackend: () => 'basic_text' });
    expect(SecureKeys.getStorageInfo(basic)).toEqual(
      expect.objectContaining({ available: true, strong: false, backend: 'basic_text' })
    );
    expect(SecureKeys.getStorageInfo(basic).note).toMatch(/basic_text/);

    expect(SecureKeys.getStorageInfo(fakeSafeStorage()).strong).toBe(true);
  });

  test('encrypts/decrypts nested profile API keys without touching other fields', () => {
    const ss = fakeSafeStorage();
    const profiles = {
      openai: { model: 'gpt-4o-mini', baseUrl: '', apiKey: 'sk-openai' },
      ollama: { model: 'llama3.1', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '' },
      local: { model: '/models/a.gguf', baseUrl: '', apiKey: '' },
    };
    const encrypted = SecureKeys.encryptProfiles(profiles, ss);
    expect(SecureKeys.isEncrypted(encrypted.openai.apiKey)).toBe(true);
    expect(encrypted.openai.model).toBe('gpt-4o-mini');
    expect(encrypted.ollama.apiKey).toBe('');
    expect(encrypted.local.baseUrl).toBe('');
    const decrypted = SecureKeys.decryptProfiles(encrypted, ss);
    expect(decrypted).toEqual(profiles);
  });

  test('migrates plaintext settings to encrypted form once', () => {
    const ss = fakeSafeStorage();
    const raw = {
      theme: 'dracula',
      'plugins.ai-assistant.apiKey': 'sk-plain',
      'plugins.ai-assistant.profiles': {
        openai: { model: 'gpt-4o-mini', baseUrl: '', apiKey: 'sk-prof' },
      },
    };
    const first = SecureKeys.migrateSettingsObject(raw, ss);
    expect(first.changed).toBe(true);
    expect(SecureKeys.isEncrypted(first.settings['plugins.ai-assistant.apiKey'])).toBe(true);
    expect(
      SecureKeys.isEncrypted(first.settings['plugins.ai-assistant.profiles'].openai.apiKey)
    ).toBe(true);
    expect(first.settings.theme).toBe('dracula');
    // idempotent
    const second = SecureKeys.migrateSettingsObject(first.settings, ss);
    expect(second.changed).toBe(false);
  });
});

describe('AtomicFile', () => {
  test('writes JSON atomically and leaves no temp files behind', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-'));
    try {
      const file = path.join(dir, 'nested', 'data.json');
      expect(AtomicFile.writeJsonAtomic(file, { ok: true })).toBe(true);
      expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ ok: true });
      expect(fs.readdirSync(path.dirname(file))).toEqual(['data.json']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('cleans up the temp file and returns false when write fails', () => {
    const calls = [];
    const fakeFs = {
      mkdirSync: () => {},
      writeFileSync: (tmp) => {
        calls.push(tmp);
        throw new Error('disk full');
      },
      renameSync: () => {
        throw new Error('should not rename');
      },
      unlinkSync: () => {
        calls.push('unlinked');
      },
    };
    expect(AtomicFile.writeTextAtomic('/tmp/x.json', 'data', fakeFs)).toBe(false);
    expect(calls).toContain('unlinked');
    expect(AtomicFile.writeTextAtomic('', 'data', fakeFs)).toBe(false);
  });
});

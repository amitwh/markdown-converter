/**
 * @jest-environment node
 *
 * Diagnostics tests — opt-in, privacy-safe error/diagnostic capture.
 */
const { createDiagnostics, redactString, sanitizeContext } = require('../../src/main/Diagnostics');

const FIXED_MS = Date.UTC(2027, 0, 1, 0, 0, 0);
const FIXED_IST = '2027-01-01T05:30:00+05:30';

function makeClock(start = FIXED_MS, step = 1000) {
  let current = start;
  return () => {
    const value = current;
    current += step;
    return value;
  };
}

function makeError(message, stack) {
  const error = new Error(message);
  if (stack !== undefined) error.stack = stack;
  return error;
}

describe('redactString', () => {
  test('returns empty string for null/undefined and stringifies other primitives', () => {
    expect(redactString(null)).toBe('');
    expect(redactString(undefined)).toBe('');
    expect(redactString(0)).toBe('0');
    expect(redactString(123)).toBe('123');
    expect(redactString(true)).toBe('true');
    expect(redactString('plain text')).toBe('plain text');
  });

  test('redacts email addresses', () => {
    const out = redactString('contact alice@example.com or bob.smith+tag@sub.example.co.in');
    expect(out).toBe('contact <email> or <email>');
    expect(out).not.toContain('@');
  });

  test('redacts credentials in URLs', () => {
    const out = redactString('fetch https://user:pass@example.com/api?x=1 failed');
    expect(out).toBe('fetch https://[REDACTED]@example.com/api?x=1 failed');
    expect(out).not.toContain('user');
    expect(out).not.toContain('pass');

    const usernameOnly = redactString('http://tokenonly@host.test/path');
    expect(usernameOnly).toBe('http://[REDACTED]@host.test/path');
  });

  test('redacts bearer tokens case-insensitively', () => {
    const upper = redactString('Authorization: Bearer abcDEF1234567890');
    expect(upper).toBe('Authorization: Bearer [REDACTED]');
    expect(upper).not.toContain('abcDEF');

    const lower = redactString('authorization: bearer zyxWVU9876543210');
    expect(lower).toBe('authorization: Bearer [REDACTED]');
  });

  test('redacts common API key formats', () => {
    const input = [
      'openai=sk-proj-abc123XYZ789',
      'ghp=ghp_abcdef1234567890',
      'pat=github_pat_11ABCDEFG_abcdef123456',
      'aws=AKIAABCDEFGHIJKLMNOP',
      'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123456',
    ].join(' ');
    const out = redactString(input);
    expect(out).not.toContain('sk-proj-abc123XYZ789');
    expect(out).not.toContain('ghp_abcdef1234567890');
    expect(out).not.toContain('github_pat_11ABCDEFG');
    expect(out).not.toContain('AKIAABCDEFGHIJKLMNOP');
    expect(out).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(out.match(/\[REDACTED\]/g)).toHaveLength(5);
  });

  test('redacts long hex and mixed-category base64-like tokens only', () => {
    const hex = 'a'.repeat(64);
    expect(redactString(`digest ${hex}`)).toBe('digest [REDACTED]');
    expect(redactString(`md5 ${'0123456789abcdef'.repeat(2)}`)).toBe('md5 [REDACTED]');

    const base64Token = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIj';
    expect(redactString(`token ${base64Token}`)).toBe('token [REDACTED]');

    const longLowercase = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuv';
    expect(redactString(longLowercase)).toBe(longLowercase);
  });

  test('redacts Unix, macOS and Windows home directories', () => {
    expect(redactString('at /home/alice/project/file.js:12')).toBe('at ~/project/file.js:12');
    expect(redactString('/Users/bob/Library/Logs/app.log')).toBe('~/Library/Logs/app.log');
    expect(redactString('C:\\Users\\carol\\AppData\\Roaming\\app.log')).toBe(
      '~\\AppData\\Roaming\\app.log'
    );
    expect(redactString('C:/Users/carol/AppData/app.log')).toBe('~/AppData/app.log');
    expect(redactString('c:\\users\\CAROL\\x')).toBe('~\\x');
  });

  test('supports injected homeDir and paths prefixes', () => {
    expect(
      redactString('path /srv/private/alice/notes.md', { homeDir: '/srv/private/alice' })
    ).toBe('path ~/notes.md');
    expect(
      redactString('file D:\\Profiles\\Dan\\draft.md', { paths: ['D:\\Profiles\\Dan\\'] })
    ).toBe('file ~\\draft.md');
    expect(redactString('/home/alice/x', { homeDir: '/', paths: [''] })).toBe('~/x');
  });

  test('is idempotent across combined secrets and does not over-redact ordinary text', () => {
    const input = [
      'user alice@example.com',
      'token Bearer abcDEF123456',
      'key sk-proj-abc123XYZ789',
      'url https://user:pass@example.com/x',
      'path /home/alice/app.js',
      'safe monkey keyboard author',
    ].join('\n');
    const once = redactString(input);
    expect(redactString(once)).toBe(once);
    expect(once).toContain('safe monkey keyboard author');
    expect(once).not.toContain('alice');
    expect(once).not.toContain('abcDEF');
    expect(once).not.toContain('sk-proj');
    expect(once).not.toContain('user:pass');
    expect(once).not.toContain('/home/alice');
  });
});

describe('sanitizeContext', () => {
  test('rejects non-plain roots', () => {
    expect(sanitizeContext(null)).toEqual({});
    expect(sanitizeContext(undefined)).toEqual({});
    expect(sanitizeContext([])).toEqual({});
    expect(sanitizeContext(['a', 'b'])).toEqual({});
    expect(sanitizeContext('text')).toEqual({});
    expect(sanitizeContext(42)).toEqual({});
    expect(sanitizeContext(new Date())).toEqual({});
    expect(sanitizeContext(new Map())).toEqual({});
    expect(sanitizeContext(() => {})).toEqual({});
  });

  test('keeps plain values and drops undefined entries', () => {
    expect(
      sanitizeContext({
        text: 'hello',
        count: 2,
        ratio: 1.5,
        ok: true,
        missing: undefined,
        nothing: null,
      })
    ).toEqual({ text: 'hello', count: 2, ratio: 1.5, ok: true, nothing: null });
  });

  test('redacts sensitive keys case-insensitively at the root and nested', () => {
    const out = sanitizeContext({
      apiKey: 'a',
      API_KEY: 'b',
      'api-key': 'c',
      token: 'd',
      accessToken: 'e',
      refresh_token: 'f',
      password: 'g',
      Passwd: 'h',
      secret: 'i',
      clientSecret: 'j',
      authorization: 'k',
      Authorization: 'l',
      cookie: 'm',
      'Set-Cookie': 'n',
      key: 'o',
      privateKey: 'p',
      credential: 'q',
      credentials: 'r',
      'x-api-key': 's',
      nested: { api_key: 't', safe: 'ok' },
    });
    for (const key of [
      'apiKey',
      'API_KEY',
      'api-key',
      'token',
      'accessToken',
      'refresh_token',
      'password',
      'Passwd',
      'secret',
      'clientSecret',
      'authorization',
      'Authorization',
      'cookie',
      'Set-Cookie',
      'key',
      'privateKey',
      'credential',
      'credentials',
      'x-api-key',
    ]) {
      expect(out[key]).toBe('[REDACTED]');
    }
    expect(out.nested).toEqual({ api_key: '[REDACTED]', safe: 'ok' });
  });

  test('does not redact benign keys that merely resemble sensitive names', () => {
    const out = sanitizeContext({
      userName: 'alice',
      docPath: 'notes.md',
      count: 3,
      monkey: 'm',
      keyboard: 'k',
      author: 'a',
    });
    expect(out).toEqual({
      userName: 'alice',
      docPath: 'notes.md',
      count: 3,
      monkey: 'm',
      keyboard: 'k',
      author: 'a',
    });
  });

  test('enforces the depth limit of 3', () => {
    const out = sanitizeContext({
      l1: {
        l2: {
          l3: {
            l4: { l5: 'too deep' },
            kept: 'value',
          },
        },
      },
    });
    expect(out.l1.l2.l3.kept).toBe('value');
    expect(out.l1.l2.l3.l4).toBe('[Truncated]');
  });

  test('caps keys at 20 per object', () => {
    const input = {};
    for (let i = 0; i < 25; i += 1) input[`k${i}`] = i;
    const out = sanitizeContext(input);
    expect(Object.keys(out)).toHaveLength(20);
    expect(out).toHaveProperty('k0');
    expect(out).toHaveProperty('k19');
    expect(out).not.toHaveProperty('k20');
  });

  test('caps string values at 500 characters after redaction', () => {
    const long = 'x'.repeat(800);
    const out = sanitizeContext({ long });
    expect(out.long).toHaveLength(500);
    expect(out.long.endsWith('...')).toBe(true);

    const secret = sanitizeContext({ msg: `sk-1234567890 ${'y'.repeat(800)}` });
    expect(secret.msg.startsWith('[REDACTED] ')).toBe(true);
    expect(secret.msg).not.toContain('sk-1234567890');
    expect(secret.msg).toHaveLength(500);
  });

  test('strips control characters from keys and string values', () => {
    const out = sanitizeContext({
      'safe\u0000Name': 'a\u0000b\nc\u001fd',
      'api\u0000Key': 'secret',
    });
    expect(out.safeName).toBe('abcd');
    expect(out.apiKey).toBe('[REDACTED]');
  });

  test('redacts secrets embedded in context keys', () => {
    const out = sanitizeContext({
      'alice@example.com': 'value',
      'sk-1234567890': 'value',
      safe: 'ok',
    });
    expect(out).toEqual({ '<email>': 'value', '[REDACTED]': 'value', safe: 'ok' });
  });

  test('exposes non-plain nested objects as [Unserializable]', () => {
    class Example {
      constructor() {
        this.value = 1;
      }
    }
    const out = sanitizeContext({
      date: new Date(),
      error: new Error('hidden'),
      map: new Map([['a', 1]]),
      set: new Set([1]),
      regexp: /abc/,
      fn: () => 1,
      symbol: Symbol('s'),
      instance: new Example(),
    });
    expect(out).toEqual({
      date: '[Unserializable]',
      error: '[Unserializable]',
      map: '[Unserializable]',
      set: '[Unserializable]',
      regexp: '[Unserializable]',
      fn: '[Unserializable]',
      symbol: '[Unserializable]',
      instance: '[Unserializable]',
    });
  });

  test('sanitizes nested arrays and bounds their length', () => {
    const out = sanitizeContext({
      list: ['a@b.com', 'sk-1234567890', 42, null, { token: 'zzz' }, undefined],
      longList: Array.from({ length: 30 }, (_, i) => i),
      nested: [[[[1]]]],
    });
    expect(out.list).toEqual(['<email>', '[REDACTED]', 42, null, { token: '[REDACTED]' }, null]);
    expect(out.longList).toHaveLength(20);
    expect(out.nested).toEqual([[['[Truncated]']]]);
  });

  test('redacts strings inside nested values using injected homeDir', () => {
    const out = sanitizeContext(
      {
        user: 'alice@example.com',
        path: '/srv/private/alice/notes.md',
        nested: { actor: 'Bob', file: '/home/bob/x' },
        count: NaN,
        big: BigInt(10),
      },
      { homeDir: '/srv/private/alice' }
    );
    expect(out.user).toBe('<email>');
    expect(out.path).toBe('~/notes.md');
    expect(out.nested).toEqual({ actor: 'Bob', file: '~/x' });
    expect(out.count).toBe('NaN');
    expect(out.big).toBe('10');
  });

  test('drops prototype-polluting keys and handles cycles without crashing', () => {
    const malicious = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":"x","prototype":"y","safe":"ok"}'
    );
    const out = sanitizeContext(malicious);
    expect(out).toEqual({ safe: 'ok' });
    expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(false);
    expect({}.polluted).toBeUndefined();

    const cyclic = { name: 'loop' };
    cyclic.self = cyclic;
    const sanitized = sanitizeContext(cyclic);
    expect(sanitized.name).toBe('loop');
    expect(sanitized.self.self.self.self).toBe('[Truncated]');
  });

  test('marks throwing getters as [Unreadable]', () => {
    const input = {
      get bad() {
        throw new Error('nope');
      },
      ok: 'yes',
    };
    expect(sanitizeContext(input)).toEqual({ bad: '[Unreadable]', ok: 'yes' });
  });

  test('honours explicit limit overrides', () => {
    expect(sanitizeContext({ a: 1, b: 2 }, { maxKeys: 1 })).toEqual({ a: 1 });
    expect(sanitizeContext({ text: 'abcdefghij' }, { maxStringLength: 5 })).toEqual({
      text: 'ab...',
    });
  });
});

describe('createDiagnostics — consent and default state', () => {
  test('is disabled by default and capture is a no-op with no persistence', () => {
    const store = { get: jest.fn(), set: jest.fn() };
    const diagnostics = createDiagnostics({ store, now: makeClock() });

    expect(diagnostics.isEnabled()).toBe(false);
    expect(diagnostics.getConsent()).toBe(false);
    expect(diagnostics.captureError(new Error('boom'))).toBeNull();
    expect(diagnostics.captureMessage('hello')).toBeNull();
    expect(diagnostics.listEvents()).toEqual([]);
    expect(store.set).not.toHaveBeenCalled();
    expect(store.get).toHaveBeenCalledWith('diagnostics');

    const stats = diagnostics.stats();
    expect(stats).toEqual({
      enabled: false,
      eventCount: 0,
      maxEvents: 100,
      oldest: null,
      newest: null,
    });

    const parsed = JSON.parse(diagnostics.exportJson());
    expect(parsed.enabled).toBe(false);
    expect(parsed.events).toEqual([]);
  });

  test('only literal true enables diagnostics', () => {
    const diagnostics = createDiagnostics();
    expect(diagnostics.setEnabled('true')).toBe(false);
    expect(diagnostics.isEnabled()).toBe(false);
    expect(diagnostics.setEnabled(1)).toBe(false);
    expect(diagnostics.setEnabled(true)).toBe(true);
    expect(diagnostics.isEnabled()).toBe(true);
  });

  test('toggling on persists state under the default or custom storage key', () => {
    const map = new Map();
    const diagnostics = createDiagnostics({ store: map, appVersion: '4.19.2' });

    expect(diagnostics.setEnabled(true)).toBe(true);
    expect(map.get('diagnostics')).toEqual({ enabled: true, events: [] });

    diagnostics.captureMessage('ready');
    const persisted = map.get('diagnostics');
    expect(Object.keys(persisted).sort()).toEqual(['enabled', 'events']);
    expect(persisted.events).toHaveLength(1);
    expect(persisted.events[0].message).toBe('ready');

    const custom = new Map();
    const customDiagnostics = createDiagnostics({ store: custom, storageKey: 'myDiagnostics' });
    customDiagnostics.setEnabled(true);
    expect(custom.has('myDiagnostics')).toBe(true);
    expect(custom.has('diagnostics')).toBe(false);
  });

  test('invalid store objects fall back to in-memory storage', () => {
    const diagnostics = createDiagnostics({ store: { get: 'not-a-function' } });
    expect(() => diagnostics.setEnabled(true)).not.toThrow();
    const event = diagnostics.captureMessage('still works');
    expect(event.message).toBe('still works');
    expect(diagnostics.listEvents()).toHaveLength(1);
  });

  test('defaults platform to process.platform and tolerates invalid metadata', () => {
    const defaults = createDiagnostics();
    defaults.setEnabled(true);
    expect(defaults.captureMessage('x').platform).toBe(process.platform);
    expect(defaults.captureMessage('y').appVersion).toBe('');

    const map = new Map();
    const invalid = createDiagnostics({
      store: map,
      appVersion: { nested: true },
      platform: null,
      now: () => FIXED_MS,
    });
    expect(() => invalid.setEnabled(true)).not.toThrow();
    const event = invalid.captureMessage('x');
    expect(event.appVersion).toBe('');
    expect(event.platform).toBe('');
  });
});

describe('createDiagnostics — captureError and captureMessage', () => {
  function enabledDiagnostics(extra = {}) {
    const map = new Map();
    const diagnostics = createDiagnostics({
      store: map,
      appVersion: '4.19.2',
      platform: 'linux',
      now: () => FIXED_MS,
      ...extra,
    });
    diagnostics.setEnabled(true);
    return { diagnostics, map };
  }

  test('captures an Error with the full event shape', () => {
    const { diagnostics } = enabledDiagnostics();
    const error = makeError('boom', 'Error: boom\n    at run (/home/alice/app.js:4:2)');
    const event = diagnostics.captureError(error, { file: 'notes.md', count: 2 });

    expect(Object.keys(event).sort()).toEqual([
      'appVersion',
      'context',
      'id',
      'level',
      'message',
      'platform',
      'stack',
      'timestamp',
    ]);
    expect(event.id).toMatch(/^evt-\d+-0$/);
    expect(event.timestamp).toBe(FIXED_IST);
    expect(event.level).toBe('error');
    expect(event.message).toBe('boom');
    expect(event.stack).toBe('Error: boom\n    at run (~/app.js:4:2)');
    expect(event.context).toEqual({ file: 'notes.md', count: 2 });
    expect(event.appVersion).toBe('4.19.2');
    expect(event.platform).toBe('linux');
    expect(Number.isNaN(Date.parse(event.timestamp))).toBe(false);
  });

  test('handles string, error-like object and arbitrary non-Error values', () => {
    const { diagnostics } = enabledDiagnostics();

    expect(diagnostics.captureError('plain string').message).toBe('plain string');
    expect(diagnostics.captureError('').message).toBe('Unknown error');

    const errorLike = {
      name: 'CustomError',
      message: 'custom boom',
      stack: 'CustomError: custom boom\n    at /Users/bob/x.js',
    };
    const likeEvent = diagnostics.captureError(errorLike);
    expect(likeEvent.message).toBe('custom boom');
    expect(likeEvent.stack).toBe('CustomError: custom boom\n    at ~/x.js');

    expect(diagnostics.captureError({ code: 42 }).message).toBe('{"code":42}');
    expect(diagnostics.captureError(123).message).toBe('123');
    expect(diagnostics.captureError(null).message).toBe('Unknown error');
    expect(diagnostics.captureError(undefined).message).toBe('Unknown error');

    const empty = diagnostics.captureError(new Error(''));
    expect(empty.message).toBe('Error');

    const circular = {};
    circular.self = circular;
    const circularEvent = diagnostics.captureError(circular);
    const parsedCircular = JSON.parse(circularEvent.message);
    expect(parsedCircular.self.self.self.self).toBe('[Truncated]');

    const secretObject = diagnostics.captureError({
      password: 'hunter2',
      apiKey: 'raw-key',
      note: 'visible',
    });
    expect(secretObject.message).not.toContain('hunter2');
    expect(secretObject.message).not.toContain('raw-key');
    expect(JSON.parse(secretObject.message)).toEqual({
      password: '[REDACTED]',
      apiKey: '[REDACTED]',
      note: 'visible',
    });
  });

  test('ignores non-plain context roots and sanitizes plain context', () => {
    const { diagnostics } = enabledDiagnostics();
    const event = diagnostics.captureError(new Error('boom'), ['not', 'plain']);
    expect(event.context).toEqual({});

    const sanitized = diagnostics.captureError(new Error('boom'), {
      apiKey: 'raw-secret',
      nested: { password: 'p', safe: 'ok' },
      email: 'alice@example.com',
      file: '/home/alice/x.md',
      list: [1, 'b@c.com'],
    });
    expect(sanitized.context).toEqual({
      apiKey: '[REDACTED]',
      nested: { password: '[REDACTED]', safe: 'ok' },
      email: '<email>',
      file: '~/x.md',
      list: [1, '<email>'],
    });
  });

  test('redacts secrets and home paths from messages and stacks', () => {
    const { diagnostics } = enabledDiagnostics();
    const error = makeError(
      'upload failed for alice@example.com using sk-1234567890',
      'Error: sk-1234567890\n    at fetch (C:\\Users\\carol\\app.js:1:1)\n    Authorization: Bearer abcDEF123456'
    );
    const event = diagnostics.captureError(error);
    expect(event.message).toBe('upload failed for <email> using [REDACTED]');
    expect(event.stack).not.toContain('sk-1234567890');
    expect(event.stack).not.toContain('carol');
    expect(event.stack).not.toContain('abcDEF');
    expect(event.stack).toContain('~\\app.js');
    expect(event.stack).toContain('Bearer [REDACTED]');
  });

  test('captures messages with allowed levels and falls back to info', () => {
    const { diagnostics } = enabledDiagnostics();
    expect(diagnostics.captureMessage('a').level).toBe('info');
    expect(diagnostics.captureMessage('b', { level: 'warn' }).level).toBe('warn');
    expect(diagnostics.captureMessage('c', { level: 'error' }).level).toBe('error');
    expect(diagnostics.captureMessage('d', { level: 'WARN' }).level).toBe('warn');
    expect(diagnostics.captureMessage('e', { level: 'debug' }).level).toBe('info');
    const event = diagnostics.captureMessage('f', { level: 'warn', context: { apiKey: 'x' } });
    expect(event.stack).toBe('');
    expect(event.context).toEqual({ apiKey: '[REDACTED]' });
  });

  test('handles non-string message values', () => {
    const { diagnostics } = enabledDiagnostics();
    expect(diagnostics.captureMessage(new Error('from error')).message).toBe('from error');
    expect(diagnostics.captureMessage({ a: 1 }).message).toBe('{"a":1}');
    expect(diagnostics.captureMessage(42).message).toBe('42');
    expect(diagnostics.captureMessage(null).message).toBe('');
    expect(diagnostics.captureMessage(undefined).message).toBe('');

    const secretMessage = diagnostics.captureMessage({ password: 'hunter2', note: 'visible' });
    expect(secretMessage.message).not.toContain('hunter2');
    expect(JSON.parse(secretMessage.message)).toEqual({
      password: '[REDACTED]',
      note: 'visible',
    });
  });

  test('truncates messages to 1000 chars and stacks to 4000 chars', () => {
    const { diagnostics } = enabledDiagnostics();
    const error = makeError('m'.repeat(1500), `${'s'.repeat(1500)}\n${'t'.repeat(3500)}`);
    const event = diagnostics.captureError(error);
    expect(event.message).toHaveLength(1000);
    expect(event.message.endsWith('...')).toBe(true);
    expect(event.stack).toHaveLength(4000);
    expect(event.stack.endsWith('...')).toBe(true);
    expect(event.stack).toContain('\n');

    const secretAtStart = diagnostics.captureMessage(`sk-1234567890 ${'x'.repeat(1200)}`);
    expect(secretAtStart.message.startsWith('[REDACTED] ')).toBe(true);
    expect(secretAtStart.message).toHaveLength(1000);
    expect(secretAtStart.message).not.toContain('sk-1234567890');
  });

  test('strips control characters from messages and preserves stack newlines', () => {
    const { diagnostics } = enabledDiagnostics();
    const message = diagnostics.captureMessage('bad\u0000\u0007\n\rtext');
    expect(message.message).toBe('badtext');

    const error = makeError('x', 'line1\r\nline2\u0000\tindented');
    const event = diagnostics.captureError(error);
    expect(event.stack).toBe('line1\nline2\tindented');
  });

  test('supports injected idGenerator', () => {
    const generator = jest.fn(({ timestamp, seq, level }) => `id-${level}-${seq}-${timestamp}`);
    const { diagnostics } = enabledDiagnostics({ idGenerator: generator });
    const first = diagnostics.captureMessage('one', { level: 'warn' });
    const second = diagnostics.captureMessage('two');
    expect(first.id).toBe(`id-warn-0-${FIXED_MS}`);
    expect(second.id).toBe(`id-info-1-${FIXED_MS}`);
    expect(generator).toHaveBeenCalledWith({ timestamp: FIXED_MS, seq: 0, level: 'warn' });

    const failing = enabledDiagnostics({
      idGenerator: () => {
        throw new Error('bad generator');
      },
    }).diagnostics;
    expect(failing.captureMessage('fallback').id).toMatch(/^evt-\d+-0$/);
  });

  test('toggling off stops capture but retains existing events and does not upload', () => {
    const uploader = jest.fn();
    const { diagnostics, map } = enabledDiagnostics({ uploader });
    diagnostics.captureMessage('before');
    expect(diagnostics.setEnabled(false)).toBe(false);

    expect(diagnostics.captureError(new Error('ignored'))).toBeNull();
    expect(diagnostics.captureMessage('ignored')).toBeNull();
    expect(diagnostics.listEvents()).toHaveLength(1);
    expect(diagnostics.listEvents()[0].message).toBe('before');
    expect(map.get('diagnostics').events).toHaveLength(1);
    expect(uploader).not.toHaveBeenCalled();

    diagnostics.setEnabled(true);
    diagnostics.captureMessage('after');
    expect(diagnostics.listEvents().map((e) => e.message)).toEqual(['after', 'before']);
  });
});

describe('createDiagnostics — ring buffer, persistence and stats', () => {
  test('keeps newest events up to maxEvents and lists newest first', () => {
    const map = new Map();
    const clock = makeClock(FIXED_MS, 1000);
    const diagnostics = createDiagnostics({ store: map, maxEvents: 3, now: clock });
    diagnostics.setEnabled(true);

    for (let i = 1; i <= 5; i += 1) diagnostics.captureMessage(`m${i}`);

    const listed = diagnostics.listEvents();
    expect(listed.map((e) => e.message)).toEqual(['m5', 'm4', 'm3']);
    expect(map.get('diagnostics').events.map((e) => e.message)).toEqual(['m3', 'm4', 'm5']);

    const stats = diagnostics.stats();
    expect(stats).toEqual({
      enabled: true,
      eventCount: 3,
      maxEvents: 3,
      oldest: '2027-01-01T05:30:02+05:30',
      newest: '2027-01-01T05:30:04+05:30',
    });
  });

  test('invalid maxEvents falls back to the default of 100', () => {
    expect(createDiagnostics({ maxEvents: 0 }).stats().maxEvents).toBe(100);
    expect(createDiagnostics({ maxEvents: -5 }).stats().maxEvents).toBe(100);
    expect(createDiagnostics({ maxEvents: Number.NaN }).stats().maxEvents).toBe(100);
    expect(createDiagnostics({ maxEvents: 2.9 }).stats().maxEvents).toBe(2);
  });

  test('persists state across instances and continues id sequence without collisions', () => {
    const map = new Map();
    const fixedNow = () => FIXED_MS;
    const first = createDiagnostics({
      store: map,
      appVersion: '4.19.2',
      platform: 'linux',
      now: fixedNow,
    });
    first.setEnabled(true);
    const e1 = first.captureMessage('one');
    const e2 = first.captureMessage('two');
    expect(e1.id).toMatch(/-0$/);
    expect(e2.id).toMatch(/-1$/);

    const second = createDiagnostics({
      store: map,
      appVersion: '4.19.2',
      platform: 'linux',
      now: fixedNow,
    });
    expect(second.isEnabled()).toBe(true);
    expect(second.listEvents().map((e) => e.message)).toEqual(['two', 'one']);

    const e3 = second.captureMessage('three');
    expect(e3.id).toMatch(/-2$/);
    expect(second.listEvents().map((e) => e.id)).toHaveLength(3);
    expect(new Set(second.listEvents().map((e) => e.id)).size).toBe(3);

    second.setEnabled(false);
    expect(map.get('diagnostics').enabled).toBe(false);
    expect(map.get('diagnostics').events.map((e) => e.message)).toEqual(['one', 'two', 'three']);

    const third = createDiagnostics({ store: map, now: fixedNow });
    expect(third.isEnabled()).toBe(false);
    expect(third.listEvents().map((e) => e.message)).toEqual(['three', 'two', 'one']);
    expect(third.captureMessage('blocked')).toBeNull();
  });

  test('works with an app-store style {get,set} object and JSON string state', () => {
    const backing = new Map();
    const store = {
      get: jest.fn((key) => (backing.has(key) ? backing.get(key) : undefined)),
      set: jest.fn((key, value) => backing.set(key, value)),
    };
    const diagnostics = createDiagnostics({ store, now: () => FIXED_MS });
    diagnostics.setEnabled(true);
    diagnostics.captureMessage('hello');
    expect(store.get).toHaveBeenCalledWith('diagnostics');
    expect(store.set).toHaveBeenCalledWith(
      'diagnostics',
      expect.objectContaining({ enabled: true })
    );

    const serializedStore = {
      get: () => JSON.stringify(backing.get('diagnostics')),
      set: jest.fn(),
    };
    const reloaded = createDiagnostics({ store: serializedStore, now: () => FIXED_MS });
    expect(reloaded.isEnabled()).toBe(true);
    expect(reloaded.listEvents().map((e) => e.message)).toEqual(['hello']);
  });

  test('recovers from corrupt store values, corrupt events and read failures', () => {
    const invalidJson = createDiagnostics({
      store: { get: () => 'not json {', set: jest.fn() },
    });
    expect(invalidJson.isEnabled()).toBe(false);
    expect(invalidJson.listEvents()).toEqual([]);

    const wrongShape = createDiagnostics({
      store: { get: () => ({ enabled: 'yes', events: 'nope' }), set: jest.fn() },
    });
    expect(wrongShape.isEnabled()).toBe(false);
    expect(wrongShape.listEvents()).toEqual([]);

    const arrayState = createDiagnostics({
      store: { get: () => ['not', 'an', 'object'], set: jest.fn() },
    });
    expect(arrayState.isEnabled()).toBe(false);

    const throwingRead = createDiagnostics({
      store: {
        get: () => {
          throw new Error('read failed');
        },
        set: jest.fn(),
      },
      now: () => FIXED_MS,
    });
    expect(throwingRead.isEnabled()).toBe(false);
    expect(throwingRead.captureMessage('blocked')).toBeNull();

    const rawState = {
      enabled: true,
      events: [
        'garbage',
        null,
        { foo: 'bar' },
        {
          id: 'evt-custom-1',
          timestamp: '2027-01-01T05:30:00+05:30',
          level: 'error',
          message: 'mail a@b.com sk-1234567890',
          stack: 'at /home/alice/x.js',
          context: { apiKey: 'raw-secret', doc: '/home/alice/note.md' },
          appVersion: '1.0.0',
          platform: 'linux',
        },
        {
          message: 'missing metadata',
          level: 'bogus',
          context: ['array', 'context'],
        },
      ],
    };
    const recovered = createDiagnostics({
      store: { get: () => rawState, set: jest.fn() },
      appVersion: '4.19.2',
      platform: 'linux',
      maxEvents: 2,
      now: () => FIXED_MS,
    });
    expect(recovered.isEnabled()).toBe(true);
    const events = recovered.listEvents();
    expect(events).toHaveLength(2);

    const restored = events[1];
    expect(restored.id).toBe('evt-custom-1');
    expect(restored.message).toBe('mail <email> [REDACTED]');
    expect(restored.stack).toBe('at ~/x.js');
    expect(restored.context).toEqual({ apiKey: '[REDACTED]', doc: '~/note.md' });
    expect(restored.appVersion).toBe('1.0.0');

    const incomplete = events[0];
    expect(incomplete.message).toBe('missing metadata');
    expect(incomplete.id).toBe('evt-restored-4');
    expect(incomplete.timestamp).toBe(FIXED_IST);
    expect(incomplete.level).toBe('info');
    expect(incomplete.context).toEqual({});
    expect(incomplete.appVersion).toBe('4.19.2');
    expect(incomplete.platform).toBe('linux');
  });

  test('tolerates store write failures and rejected async writes', async () => {
    const throwing = createDiagnostics({
      store: {
        get: () => undefined,
        set: () => {
          throw new Error('write failed');
        },
      },
      now: () => FIXED_MS,
    });
    expect(() => throwing.setEnabled(true)).not.toThrow();
    expect(() => throwing.captureError(new Error('boom'))).not.toThrow();
    expect(throwing.listEvents()).toHaveLength(1);
    expect(() => throwing.clear()).not.toThrow();
    expect(throwing.listEvents()).toEqual([]);

    const rejecting = createDiagnostics({
      store: {
        get: () => undefined,
        set: () => Promise.reject(new Error('async write failed')),
      },
      now: () => FIXED_MS,
    });
    rejecting.setEnabled(true);
    expect(rejecting.captureMessage('still captured').message).toBe('still captured');
    await Promise.resolve();
    expect(rejecting.listEvents()).toHaveLength(1);
  });

  test('returns defensive copies from capture and listEvents', () => {
    const map = new Map();
    const diagnostics = createDiagnostics({ store: map, now: () => FIXED_MS });
    diagnostics.setEnabled(true);
    const captured = diagnostics.captureError(new Error('boom'), { nested: { a: 1 } });
    captured.context.nested.a = 999;
    captured.message = 'mutated';

    const listed = diagnostics.listEvents();
    expect(listed[0].message).toBe('boom');
    expect(listed[0].context.nested.a).toBe(1);
    listed[0].context.nested.a = 777;
    expect(diagnostics.listEvents()[0].context.nested.a).toBe(1);
    expect(map.get('diagnostics').events[0].context.nested.a).toBe(1);
  });

  test('stats reports timestamps and empty state correctly', () => {
    const clock = makeClock(FIXED_MS, 1000);
    const diagnostics = createDiagnostics({ now: clock });
    expect(diagnostics.stats()).toEqual({
      enabled: false,
      eventCount: 0,
      maxEvents: 100,
      oldest: null,
      newest: null,
    });

    diagnostics.setEnabled(true);
    diagnostics.captureMessage('a');
    diagnostics.captureMessage('b');
    expect(diagnostics.stats()).toEqual({
      enabled: true,
      eventCount: 2,
      maxEvents: 100,
      oldest: '2027-01-01T05:30:00+05:30',
      newest: '2027-01-01T05:30:01+05:30',
    });
  });
});

describe('createDiagnostics — report, exportJson and clear', () => {
  test('getReport and exportJson include metadata, newest-first events and no secrets', () => {
    const envKey = 'DIAGNOSTICS_TEST_ENV_SECRET';
    process.env[envKey] = 'env-secret-abc-987';
    try {
      const map = new Map();
      const diagnostics = createDiagnostics({
        store: map,
        appVersion: '4.19.2',
        platform: 'linux',
        now: () => FIXED_MS,
      });
      diagnostics.setEnabled(true);
      diagnostics.captureError(
        new Error('failed for alice@example.com sk-1234567890 at /home/alice/app.js'),
        { apiKey: 'raw-api-key', doc: '/home/alice/note.md', count: 2 }
      );
      diagnostics.captureMessage('second event', { level: 'warn', context: { step: 'save' } });

      const report = diagnostics.getReport();
      expect(report).toContain('MarkdownConverter Diagnostics Report');
      expect(report).toContain(`Generated: ${FIXED_IST}`);
      expect(report).toContain('App Version: 4.19.2');
      expect(report).toContain('Platform: linux');
      expect(report).toContain('Diagnostics Enabled: yes');
      expect(report).toContain('Event Count: 2');
      expect(report).toContain('[warn]');
      expect(report).toContain('second event');
      expect(report).toContain('[error]');
      expect(report).toContain('Message: failed for <email> [REDACTED] at ~/app.js');
      expect(report).toContain('Context: {"apiKey":"[REDACTED]","doc":"~/note.md","count":2}');
      expect(report.indexOf('second event')).toBeLessThan(report.indexOf('failed for'));
      expect(report).not.toContain('alice@example.com');
      expect(report).not.toContain('raw-api-key');
      expect(report).not.toContain('sk-1234567890');
      expect(report).not.toContain('/home/alice');
      expect(report).not.toContain('env-secret-abc-987');

      const json = diagnostics.exportJson();
      const parsed = JSON.parse(json);
      expect(Object.keys(parsed).sort()).toEqual([
        'appVersion',
        'enabled',
        'events',
        'generatedAt',
        'platform',
      ]);
      expect(parsed.generatedAt).toBe(FIXED_IST);
      expect(parsed.appVersion).toBe('4.19.2');
      expect(parsed.platform).toBe('linux');
      expect(parsed.enabled).toBe(true);
      expect(parsed.events.map((e) => e.message)).toEqual([
        'second event',
        'failed for <email> [REDACTED] at ~/app.js',
      ]);
      expect(json).not.toContain('alice@example.com');
      expect(json).not.toContain('raw-api-key');
      expect(json).not.toContain('sk-1234567890');
      expect(json).not.toContain('/home/alice');
      expect(json).not.toContain('env-secret-abc-987');
    } finally {
      delete process.env[envKey];
    }
  });

  test('report handles an empty event list', () => {
    const diagnostics = createDiagnostics({
      appVersion: '4.19.2',
      platform: 'linux',
      now: () => FIXED_MS,
    });
    const report = diagnostics.getReport();
    expect(report).toContain('Event Count: 0');
    expect(report).toContain('No events recorded.');
  });

  test('clear removes events, persists and keeps enabled state', () => {
    const map = new Map();
    const diagnostics = createDiagnostics({ store: map, now: () => FIXED_MS });
    diagnostics.setEnabled(true);
    diagnostics.captureMessage('one');
    diagnostics.captureMessage('two');

    expect(diagnostics.clear()).toBe(2);
    expect(diagnostics.listEvents()).toEqual([]);
    expect(map.get('diagnostics')).toEqual({ enabled: true, events: [] });
    expect(diagnostics.isEnabled()).toBe(true);
    expect(diagnostics.stats().eventCount).toBe(0);
    expect(diagnostics.getReport()).toContain('No events recorded.');

    diagnostics.captureMessage('after clear');
    expect(diagnostics.listEvents().map((e) => e.message)).toEqual(['after clear']);

    diagnostics.setEnabled(false);
    expect(diagnostics.clear()).toBe(1);
    expect(map.get('diagnostics')).toEqual({ enabled: false, events: [] });
  });

  test('subscribe notifies on changes and unsubscribes cleanly', () => {
    const diagnostics = createDiagnostics();
    const calls = [];
    const unsubscribe = diagnostics.subscribe((info) => calls.push(info));

    diagnostics.setEnabled(true);
    diagnostics.captureMessage('hi');
    diagnostics.clear();
    diagnostics.setEnabled(false);
    diagnostics.setEnabled(false);

    expect(calls).toEqual([
      { type: 'toggle', enabled: true, eventCount: 0 },
      { type: 'capture', enabled: true, eventCount: 1 },
      { type: 'clear', enabled: true, eventCount: 0 },
      { type: 'toggle', enabled: false, eventCount: 0 },
    ]);

    diagnostics.setEnabled(true);
    const before = calls.length;
    unsubscribe();
    unsubscribe();
    diagnostics.captureMessage('not observed');
    expect(calls).toHaveLength(before);
    expect(typeof diagnostics.subscribe('not a function')).toBe('function');
  });

  test('throwing listeners do not break capture', () => {
    const diagnostics = createDiagnostics({ now: () => FIXED_MS });
    diagnostics.setEnabled(true);
    diagnostics.subscribe(() => {
      throw new Error('listener failed');
    });
    expect(() => diagnostics.captureMessage('safe')).not.toThrow();
    expect(diagnostics.listEvents()).toHaveLength(1);
  });
});

describe('createDiagnostics — submitReport', () => {
  function setup(uploader) {
    const diagnostics = createDiagnostics({
      uploader,
      appVersion: '4.19.2',
      platform: 'linux',
      now: () => FIXED_MS,
    });
    diagnostics.setEnabled(true);
    return diagnostics;
  }

  test('returns disabled when diagnostics are off', async () => {
    const uploader = jest.fn();
    const diagnostics = createDiagnostics({ uploader });
    await expect(diagnostics.submitReport({ consent: true })).resolves.toEqual({
      submitted: false,
      reason: 'disabled',
    });
    expect(uploader).not.toHaveBeenCalled();
  });

  test('returns no_uploader or no_consent when preconditions are missing', async () => {
    const withoutUploader = createDiagnostics({ appVersion: '4.19.2' });
    withoutUploader.setEnabled(true);
    await expect(withoutUploader.submitReport({ consent: true })).resolves.toEqual({
      submitted: false,
      reason: 'no_uploader',
    });

    const uploader = jest.fn();
    const withUploader = setup(uploader);
    await expect(withUploader.submitReport()).resolves.toEqual({
      submitted: false,
      reason: 'no_consent',
    });
    await expect(withUploader.submitReport({ consent: false })).resolves.toEqual({
      submitted: false,
      reason: 'no_consent',
    });
    await expect(withUploader.submitReport({ consent: 'true' })).resolves.toEqual({
      submitted: false,
      reason: 'no_consent',
    });
    await expect(withUploader.submitReport(null)).resolves.toEqual({
      submitted: false,
      reason: 'no_consent',
    });
    expect(uploader).not.toHaveBeenCalled();
  });

  test('never auto-submits on capture or toggle and requires fresh consent per call', async () => {
    const uploader = jest.fn().mockResolvedValue({ id: 'up-1' });
    const diagnostics = createDiagnostics({ uploader, appVersion: '4.19.2', platform: 'linux' });
    diagnostics.setEnabled(true);
    diagnostics.captureError(new Error('boom'));
    diagnostics.captureMessage('hello');
    diagnostics.setEnabled(false);
    diagnostics.setEnabled(true);
    expect(uploader).not.toHaveBeenCalled();

    await expect(diagnostics.submitReport({ consent: true })).resolves.toEqual({
      submitted: true,
      result: { id: 'up-1' },
    });
    await expect(diagnostics.submitReport()).resolves.toEqual({
      submitted: false,
      reason: 'no_consent',
    });
    expect(uploader).toHaveBeenCalledTimes(1);
  });

  test('uploader receives sanitized payloads only, without secrets or env values', async () => {
    const envKey = 'DIAGNOSTICS_SUBMIT_ENV_SECRET';
    process.env[envKey] = 'env-submit-secret-123';
    try {
      const uploader = jest.fn().mockResolvedValue({ ok: true });
      const diagnostics = setup(uploader);
      diagnostics.captureError(
        new Error('failed for alice@example.com sk-1234567890 /home/alice/app.js'),
        { apiKey: 'raw-api-key', token: 'raw-token', doc: '/home/alice/note.md', count: 1 }
      );
      diagnostics.captureMessage('second', { context: { note: 'bob@example.com' } });

      const result = await diagnostics.submitReport({ consent: true });
      expect(result).toEqual({ submitted: true, result: { ok: true } });
      expect(uploader).toHaveBeenCalledTimes(1);

      const payload = uploader.mock.calls[0][0];
      expect(Object.keys(payload).sort()).toEqual(['appVersion', 'json', 'platform', 'report']);
      expect(payload.appVersion).toBe('4.19.2');
      expect(payload.platform).toBe('linux');

      const texts = [payload.report, payload.json];
      for (const text of texts) {
        expect(text).not.toContain('alice@example.com');
        expect(text).not.toContain('bob@example.com');
        expect(text).not.toContain('raw-api-key');
        expect(text).not.toContain('raw-token');
        expect(text).not.toContain('sk-1234567890');
        expect(text).not.toContain('/home/alice');
        expect(text).not.toContain('env-submit-secret-123');
      }

      const parsed = JSON.parse(payload.json);
      expect(parsed.appVersion).toBe('4.19.2');
      expect(parsed.platform).toBe('linux');
      expect(parsed.enabled).toBe(true);
      expect(parsed.events).toHaveLength(2);
      expect(parsed.events[1].context.apiKey).toBe('[REDACTED]');
    } finally {
      delete process.env[envKey];
    }
  });

  test('sanitizes and truncates uploader failures', async () => {
    const rejecting = setup(
      jest
        .fn()
        .mockRejectedValue(
          new Error(
            `upload failed for bob@example.com sk-1234567890 /Users/bob/key ${'z'.repeat(600)}`
          )
        )
    );
    rejecting.captureMessage('one');
    const failed = await rejecting.submitReport({ consent: true });
    expect(failed.submitted).toBe(false);
    expect(failed.reason).toBe('upload_failed');
    expect(typeof failed.error).toBe('string');
    expect(failed.error.length).toBeLessThanOrEqual(500);
    expect(failed.error).not.toContain('bob@example.com');
    expect(failed.error).not.toContain('sk-1234567890');
    expect(failed.error).not.toContain('/Users/bob');
    expect(failed.error).toContain('<email>');
    expect(failed.error).toContain('[REDACTED]');

    const throwing = setup(() => {
      throw new Error('sync boom');
    });
    await expect(throwing.submitReport({ consent: true })).resolves.toEqual({
      submitted: false,
      reason: 'upload_failed',
      error: 'sync boom',
    });

    const stringThrow = setup(jest.fn().mockRejectedValue('raw failure sk-1234567890'));
    await expect(stringThrow.submitReport({ consent: true })).resolves.toEqual({
      submitted: false,
      reason: 'upload_failed',
      error: 'raw failure [REDACTED]',
    });

    const emptyFailure = setup(jest.fn().mockRejectedValue(new Error('')));
    await expect(emptyFailure.submitReport({ consent: true })).resolves.toEqual({
      submitted: false,
      reason: 'upload_failed',
      error: 'Upload failed',
    });
  });
});

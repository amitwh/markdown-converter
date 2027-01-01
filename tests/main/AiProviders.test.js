/**
 * @jest-environment node
 *
 * AiProviders tests with a stubbed fetch — no network access. Verifies the
 * provider dispatch, auth handling, timeouts, and the user-safe error paths.
 */
const {
  complete,
  listModels,
  testConnection,
  resolveSettings,
  AiProviderError,
  PROVIDER_DEFAULTS,
  MAX_PROMPT_CHARS,
} = require('../../src/main/AiProviders');

/** Build a fetch stub returning the given JSON with status 200. */
function okFetch(body) {
  return jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => body,
  });
}

describe('AiProviders', () => {
  describe('resolveSettings', () => {
    it('applies provider defaults for base URL and model', () => {
      const s = resolveSettings({ provider: 'ollama' });
      expect(s.baseUrl).toBe(PROVIDER_DEFAULTS.ollama.baseUrl);
      expect(s.model).toBe(PROVIDER_DEFAULTS.ollama.defaultModel);
      expect(s.apiKey).toBe('');
    });

    it('does not require an API key for local providers', () => {
      expect(() => resolveSettings({ provider: 'lmstudio' })).not.toThrow();
      expect(() => resolveSettings({ provider: 'ollama' })).not.toThrow();
      // Self-hosted *-compatible proxies may front their own auth
      expect(() =>
        resolveSettings({ provider: 'anthropic-compatible', baseUrl: 'http://localhost:4000' })
      ).not.toThrow();
      expect(() =>
        resolveSettings({
          provider: 'openai-compatible',
          baseUrl: 'http://localhost:4000',
          model: 'llama3.1',
        })
      ).not.toThrow();
    });

    it('requires a model for openai-compatible when no default exists', () => {
      expect(() =>
        resolveSettings({ provider: 'openai-compatible', baseUrl: 'http://localhost:4000' })
      ).toThrow(/model name/i);
    });

    it('requires an API key for remote providers', () => {
      expect(() => resolveSettings({ provider: 'openai' })).toThrow(AiProviderError);
      expect(() => resolveSettings({ provider: 'anthropic' })).toThrow(/API key/);
    });

    it('rejects unknown providers and non-http(s) base URLs', () => {
      expect(() => resolveSettings({ provider: 'nope' })).toThrow(/Unknown AI provider/);
      expect(() =>
        resolveSettings({ provider: 'openai-compatible', apiKey: 'k', baseUrl: 'file:///etc' })
      ).toThrow(/Invalid API base URL/);
    });

    it('clamps temperature into [0, 2]', () => {
      expect(resolveSettings({ provider: 'ollama', temperature: 99 }).temperature).toBe(2);
      expect(resolveSettings({ provider: 'ollama', temperature: -5 }).temperature).toBe(0);
    });
  });

  describe('complete', () => {
    const messages = [{ role: 'user', content: 'hello' }];

    it('rejects requests with no messages', async () => {
      await expect(complete({ provider: 'ollama', messages: [] })).rejects.toThrow(/No messages/);
    });

    it('rejects prompts over the size cap', async () => {
      await expect(
        complete({
          provider: 'ollama',
          messages: [{ role: 'user', content: 'x'.repeat(MAX_PROMPT_CHARS + 1) }],
        })
      ).rejects.toThrow(/too large/i);
    });

    it('sends the OpenAI chat-completions shape with a bearer key', async () => {
      const fetchImpl = okFetch({ choices: [{ message: { content: 'hi there' } }] });
      const result = await complete(
        { provider: 'openai', apiKey: 'sk-test', messages },
        { fetchImpl }
      );

      expect(result.content).toBe('hi there');
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe('https://api.openai.com/v1/chat/completions');
      expect(init.headers.Authorization).toBe('Bearer sk-test');
      const body = JSON.parse(init.body);
      expect(body.messages[0].role).toBe('user');
    });

    it('appends /v1 once for bare openai-compatible base URLs and works keyless', async () => {
      const fetchImpl = okFetch({ choices: [{ message: { content: 'local ok' } }] });
      const result = await complete(
        {
          provider: 'openai-compatible',
          baseUrl: 'http://localhost:4000',
          model: 'llama3.1',
          messages,
        },
        { fetchImpl }
      );

      expect(result.content).toBe('local ok');
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe('http://localhost:4000/v1/chat/completions');
      expect(init.headers.Authorization).toBeUndefined();
    });

    it('does not double /v1 when an openai-compatible base already ends with it', async () => {
      const fetchImpl = okFetch({ choices: [{ message: { content: 'ok' } }] });
      await complete(
        {
          provider: 'openai-compatible',
          baseUrl: 'http://localhost:4000/v1/',
          model: 'llama3.1',
          messages,
        },
        { fetchImpl }
      );
      expect(fetchImpl.mock.calls[0][0]).toBe('http://localhost:4000/v1/chat/completions');
    });

    it('prepends the system prompt as a system message for OpenAI-style providers', async () => {
      const fetchImpl = okFetch({ choices: [{ message: { content: 'ok' } }] });
      await complete({ provider: 'ollama', system: 'be brief', messages }, { fetchImpl });
      const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
      expect(body.messages[0]).toEqual({ role: 'system', content: 'be brief' });
    });

    it('sends the Anthropic messages shape with x-api-key header', async () => {
      const fetchImpl = okFetch({
        content: [{ type: 'text', text: 'claude says hi' }],
      });
      const result = await complete(
        { provider: 'anthropic', apiKey: 'ak-test', system: 'be nice', messages },
        { fetchImpl }
      );

      expect(result.content).toBe('claude says hi');
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe('https://api.anthropic.com/v1/messages');
      expect(init.headers['x-api-key']).toBe('ak-test');
      expect(init.headers['anthropic-version']).toBe('2023-06-01');
      const body = JSON.parse(init.body);
      expect(body.system).toBe('be nice');
    });

    it('routes anthropic-compatible to the custom base with Bearer + x-api-key auth', async () => {
      const fetchImpl = okFetch({ content: [{ type: 'text', text: 'proxy ok' }] });
      const result = await complete(
        {
          provider: 'anthropic-compatible',
          baseUrl: 'http://localhost:4000',
          apiKey: 'proxy-key',
          messages,
        },
        { fetchImpl }
      );

      expect(result.content).toBe('proxy ok');
      const [url, init] = fetchImpl.mock.calls[0];
      // Base without a /v1 suffix gets one appended
      expect(url).toBe('http://localhost:4000/v1/messages');
      // Both auth styles are sent so LiteLLM/Bedrock-style gateways accept it
      expect(init.headers['x-api-key']).toBe('proxy-key');
      expect(init.headers.Authorization).toBe('Bearer proxy-key');
      expect(init.headers['anthropic-version']).toBe('2023-06-01');
    });

    it('does not double the /v1 segment when the base already ends with it', async () => {
      const fetchImpl = okFetch({ content: [{ type: 'text', text: 'ok' }] });
      await complete(
        {
          provider: 'anthropic-compatible',
          baseUrl: 'http://localhost:4000/v1/',
          messages,
        },
        { fetchImpl }
      );
      // Trailing slash is stripped by resolveSettings, so the base ends in /v1
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe('http://localhost:4000/v1/messages');
      // Keyless proxies must work without auth headers
      expect(init.headers.Authorization).toBeUndefined();
      expect(init.headers['x-api-key']).toBeUndefined();
    });

    it('rejects anthropic-compatible without a base URL', async () => {
      await expect(
        complete({ provider: 'anthropic-compatible', messages }, { fetchImpl: okFetch({}) })
      ).rejects.toThrow(/Invalid API base URL/);
    });

    it('surfaces HTTP failures as user-safe errors without the body', async () => {
      const fetchImpl = jest.fn().mockResolvedValue({ ok: false, status: 401 });
      await expect(
        complete({ provider: 'openai', apiKey: 'bad', messages }, { fetchImpl })
      ).rejects.toThrow(/HTTP 401/);
    });

    it('normalises OpenAI content arrays and legacy text responses', async () => {
      const arrayFetch = okFetch({
        choices: [
          {
            message: {
              content: [
                { type: 'text', text: 'Hello ' },
                { type: 'text', text: 'array' },
              ],
            },
          },
        ],
      });
      await expect(
        complete({ provider: 'openai', apiKey: 'k', messages }, { fetchImpl: arrayFetch })
      ).resolves.toEqual({ content: 'Hello array' });

      const legacyFetch = okFetch({ choices: [{ text: 'legacy text' }] });
      await expect(
        complete({ provider: 'openai', apiKey: 'k', messages }, { fetchImpl: legacyFetch })
      ).resolves.toEqual({ content: 'legacy text' });
    });

    it('includes a short provider error message when the HTTP body has one', async () => {
      const fetchImpl = jest.fn().mockResolvedValue({
        ok: false,
        status: 404,
        json: async () => ({ error: { message: 'model gpt-missing not found' } }),
      });
      await expect(
        complete({ provider: 'openai', apiKey: 'k', messages }, { fetchImpl })
      ).rejects.toThrow(/HTTP 404.*model gpt-missing not found/);
    });

    it('rejects unexpected response shapes', async () => {
      const fetchImpl = okFetch({ unexpected: true });
      await expect(
        complete({ provider: 'openai', apiKey: 'k', messages }, { fetchImpl })
      ).rejects.toThrow(/unexpected response/i);
    });

    it('surfaces aborts as timeouts', async () => {
      const fetchImpl = jest.fn(
        (_url, init) =>
          new Promise((_res, rej) => {
            init.signal.addEventListener('abort', () =>
              rej(new Error('The operation was aborted'))
            );
          })
      );
      await expect(
        complete({ provider: 'ollama', messages }, { fetchImpl, timeoutMs: 30 })
      ).rejects.toThrow();
    });
  });

  describe('listModels / testConnection', () => {
    it('lists sorted unique OpenAI-compatible models without requiring a model name', async () => {
      const fetchImpl = okFetch({
        data: [{ id: 'llama3.1' }, { id: 'gpt-4o-mini' }, { id: 'llama3.1' }],
      });
      const models = await listModels(
        {
          provider: 'openai-compatible',
          baseUrl: 'http://localhost:4000',
          model: '',
        },
        { fetchImpl }
      );
      expect(models).toEqual(['gpt-4o-mini', 'llama3.1']);
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe('http://localhost:4000/v1/models');
      expect(init.method).toBe('GET');
      expect(init.headers.Authorization).toBeUndefined();
    });

    it('sends bearer auth and handles /v1 suffix for OpenAI model listing', async () => {
      const fetchImpl = okFetch({ data: [{ id: 'gpt-4o-mini' }] });
      await listModels({ provider: 'openai', apiKey: 'sk-test' }, { fetchImpl });
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe('https://api.openai.com/v1/models');
      expect(init.headers.Authorization).toBe('Bearer sk-test');
    });

    it('lists Anthropic models via the messages API host and headers', async () => {
      const fetchImpl = okFetch({ data: [{ id: 'claude-sonnet-5-6' }] });
      const models = await listModels(
        { provider: 'anthropic', apiKey: 'ak-test' },
        { fetchImpl }
      );
      expect(models).toEqual(['claude-sonnet-5-6']);
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe('https://api.anthropic.com/v1/models');
      expect(init.headers['x-api-key']).toBe('ak-test');
      expect(init.headers['anthropic-version']).toBe('2023-06-01');
    });

    it('surfaces HTTP errors as AiProviderError', async () => {
      const fetchImpl = jest.fn().mockResolvedValue({ ok: false, status: 401 });
      await expect(
        listModels({ provider: 'openai', apiKey: 'bad' }, { fetchImpl })
      ).rejects.toMatchObject({ code: 'http_401' });
    });

    it('testConnection returns ok + models on success', async () => {
      const fetchImpl = okFetch({ models: [{ name: 'llama3.1' }] });
      await expect(
        testConnection({ provider: 'ollama' }, { fetchImpl })
      ).resolves.toEqual({ ok: true, models: ['llama3.1'] });
    });
  });

  describe('vision attachments', () => {
    const PNG_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
    const imageMessages = [
      {
        role: 'user',
        content: 'Describe this image',
        attachments: [{ name: 'photo.png', dataUrl: PNG_URL }],
      },
    ];

    it('sends OpenAI-style image_url content parts when attachments are present', async () => {
      const fetchImpl = okFetch({ choices: [{ message: { content: 'a cat' } }] });
      const result = await complete(
        { provider: 'openai', apiKey: 'sk-test', messages: imageMessages },
        { fetchImpl }
      );
      expect(result.content).toBe('a cat');
      const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
      expect(body.messages[0].content).toEqual([
        { type: 'text', text: 'Describe this image' },
        { type: 'image_url', image_url: { url: PNG_URL } },
      ]);
    });

    it('sends Anthropic-style base64 image blocks', async () => {
      const fetchImpl = okFetch({ content: [{ type: 'text', text: 'a dog' }] });
      const result = await complete(
        { provider: 'anthropic', apiKey: 'ak-test', messages: imageMessages },
        { fetchImpl }
      );
      expect(result.content).toBe('a dog');
      const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
      expect(body.messages[0].content).toEqual([
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
          },
        },
        { type: 'text', text: 'Describe this image' },
      ]);
    });

    it('rejects invalid/oversized attachments before calling the provider', async () => {
      const fetchImpl = jest.fn();
      await expect(
        complete(
          {
            provider: 'openai',
            apiKey: 'k',
            messages: [
              {
                role: 'user',
                content: 'x',
                attachments: [{ name: 'a.svg', dataUrl: 'data:image/svg+xml;base64,AAAA' }],
              },
            ],
          },
          { fetchImpl }
        )
      ).rejects.toMatchObject({ code: 'invalid_attachment' });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('reports a clear text-only error for the built-in local GGUF provider', async () => {
      const fetchImpl = jest.fn();
      await expect(
        complete({ provider: 'local-gguf', messages: imageMessages }, { fetchImpl })
      ).rejects.toMatchObject({ code: 'vision_unsupported' });
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  });
});

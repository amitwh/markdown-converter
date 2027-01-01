/**
 * AI provider adapters for the AI Assistant plugin (main process side).
 *
 * All network calls happen here in the main process, never in the renderer:
 *   - the renderer's CSP does not need to whitelist AI endpoints
 *   - API keys never cross the IPC boundary into the renderer
 *   - every provider gets the same timeout/size/error sanitization rules
 *
 * Supported providers:
 *   - `openai`           → https://api.openai.com/v1 (chat completions)
 *   - `anthropic`        → https://api.anthropic.com (messages API)
 *   - `ollama`           → http://localhost:11434/v1 (OpenAI-compatible)
 *   - `lmstudio`         → http://localhost:1234/v1 (OpenAI-compatible)
 *   - `openai-compatible`→ any baseUrl speaking the OpenAI chat schema
 *   - `anthropic-compatible` → any baseUrl speaking the Anthropic messages
 *     schema (LiteLLM proxies, Bedrock gateways, local Claude-compatible
 *     servers); baseUrl is required, the API key is optional because many
 *     proxies are keyless or front their own auth
 *
 * The module takes an injectable `fetchImpl` (defaulting to global fetch) so
 * tests can stub the network without monkey-patching.
 *
 * @module AiProviders
 */

/* global AbortController */

const AiAttachments = require('./AiAttachments');

// Hard caps shared by every provider: a runaway selection (or a hostile
// plugin caller) must not be able to push a 50MB "prompt" at an API.
const MAX_PROMPT_CHARS = 200 * 1024;
const DEFAULT_TIMEOUT_MS = 120000;

// Sensible defaults per provider; every field is overridable via settings.
const PROVIDER_DEFAULTS = {
  openai: { baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini' },
  anthropic: { baseUrl: 'https://api.anthropic.com', defaultModel: 'claude-sonnet-5-6' },
  ollama: { baseUrl: 'http://localhost:11434/v1', defaultModel: 'llama3.1' },
  lmstudio: { baseUrl: 'http://localhost:1234/v1', defaultModel: 'local-model' },
  'openai-compatible': { baseUrl: '', defaultModel: '' },
  'anthropic-compatible': { baseUrl: '', defaultModel: 'claude-sonnet-5-6' },
  // Built-in local GGUF engine (node-llama-cpp). Requests are served by
  // src/main/LocalLlama.js, never over HTTP; no API key or base URL is used.
  'local-gguf': { baseUrl: '', defaultModel: '' },
};

/** Provider ids that speak the OpenAI chat-completions schema. */
const OPENAI_STYLE = new Set(['openai', 'ollama', 'lmstudio', 'openai-compatible']);

class AiProviderError extends Error {
  /**
   * @param {string} message User-safe message (never include keys or raw HTML)
   * @param {string} code Machine-readable code for the renderer
   */
  constructor(message, code) {
    super(message);
    this.name = 'AiProviderError';
    this.code = code;
  }
}

/**
 * Validate and normalize a completion request shared by all providers.
 * @returns {{provider:string, baseUrl:string, apiKey:string, model:string,
 *            temperature:number}} resolved settings
 * @throws {AiProviderError} on unknown provider / missing key / bad URL
 */
function resolveSettings({
  provider,
  baseUrl,
  apiKey,
  model,
  temperature,
  requireKey = true,
  requireModel = true,
} = {}) {
  const defaults = PROVIDER_DEFAULTS[provider];
  if (!defaults) {
    throw new AiProviderError(
      `Unknown AI provider "${provider}". Configure the AI Assistant plugin first.`,
      'not_configured'
    );
  }

  // Local providers (ollama/lmstudio) and self-hosted *-compatible proxies
  // don't need a key; branded cloud endpoints do.
  const needsKey =
    requireKey &&
    provider !== 'ollama' &&
    provider !== 'lmstudio' &&
    provider !== 'openai-compatible' &&
    provider !== 'anthropic-compatible' &&
    provider !== 'local-gguf';
  if (needsKey && !apiKey) {
    throw new AiProviderError(
      `The "${provider}" provider needs an API key. Add one in AI Assistant settings.`,
      'missing_key'
    );
  }

  // Only allow http(s) base URLs to avoid file:// and other exotic schemes.
  // The built-in local GGUF engine runs in-process and needs no base URL.
  const resolvedBase = (baseUrl || defaults.baseUrl || '').replace(/\/+$/, '');
  if (provider !== 'local-gguf' && !/^https?:\/\//.test(resolvedBase)) {
    throw new AiProviderError(`Invalid API base URL for provider "${provider}".`, 'bad_base_url');
  }

  const resolvedModel = model || defaults.defaultModel;
  if (requireModel === true && !resolvedModel) {
    throw new AiProviderError(
      `The "${provider}" provider needs a model name. Add one in AI Assistant settings.`,
      'missing_model'
    );
  }

  return {
    provider,
    baseUrl: resolvedBase,
    apiKey: apiKey || '',
    model: resolvedModel,
    temperature: typeof temperature === 'number' ? Math.max(0, Math.min(2, temperature)) : 0.7,
  };
}

/**
 * Build the OpenAI-compatible chat-completions URL. Bases that already end in
 * `/v1` are used as-is; bare hosts (e.g. `http://localhost:4000`) get `/v1`
 * appended so the common proxy convention works without extra config.
 * @param {string} baseUrl normalized base URL without trailing slash
 * @returns {string}
 */
function withOpenAiV1(baseUrl) {
  return /\/v1$/i.test(baseUrl) ? baseUrl : `${baseUrl}/v1`;
}

function buildOpenAiChatUrl(baseUrl) {
  return `${withOpenAiV1(baseUrl)}/chat/completions`;
}

function buildAnthropicUrl(baseUrl, pathSuffix) {
  const base = /\/v1$/i.test(baseUrl) ? baseUrl : `${baseUrl}/v1`;
  return `${base}/${pathSuffix.replace(/^\/+/, '')}`;
}

function extractModelIds(data) {
  const raw = Array.isArray(data)
    ? data
    : Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.models)
        ? data.models
        : [];
  const ids = raw
    .map((item) =>
      typeof item === 'string' ? item : item?.id || item?.name || item?.model || ''
    )
    .map((id) => String(id).trim())
    .filter(Boolean);
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

/**
 * List available model IDs from the configured provider's `/models` endpoint.
 * Used by the AI settings modal for model discovery and connection testing.
 * Does not require a model to be selected.
 *
 * @param {object} request provider settings (same shape as complete())
 * @param {object} [options] { fetchImpl, timeoutMs }
 * @returns {Promise<string[]>} sorted unique model IDs
 */
async function listModels(request, options = {}) {
  const fetchImpl = options.fetchImpl || global.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new AiProviderError('No fetch implementation available.', 'no_fetch');
  }
  const timeoutMs = options.timeoutMs || 15000;
  const settings = resolveSettings({ ...request, requireModel: false });
  if (settings.provider === 'local-gguf') {
    const name = settings.model ? settings.model.split(/[\\/]/).pop() : '';
    return name ? [name] : [];
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let url;
    const headers = {};
    if (OPENAI_STYLE.has(settings.provider)) {
      url = `${withOpenAiV1(settings.baseUrl)}/models`;
      if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;
    } else {
      url = buildAnthropicUrl(settings.baseUrl, 'models');
      headers['anthropic-version'] = '2023-06-01';
      if (settings.apiKey) {
        headers['x-api-key'] = settings.apiKey;
        headers.Authorization = `Bearer ${settings.apiKey}`;
      }
    }
    const response = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal });
    if (!response.ok) {
      throw new AiProviderError(
        `Could not list models (HTTP ${response.status}). Check the provider, API key, and base URL.`,
        `http_${response.status}`
      );
    }
    const data = await response.json();
    return extractModelIds(data);
  } catch (err) {
    if (err instanceof AiProviderError) throw err;
    if (err && err.name === 'AbortError') {
      throw new AiProviderError('Model listing timed out.', 'timeout');
    }
    throw new AiProviderError('Could not reach the AI provider.', 'network_error');
  } finally {
    clearTimeout(timer);
  }
}

async function testConnection(request, options = {}) {
  const models = await listModels(request, options);
  return { ok: true, models };
}

/** Normalise message content that may be a string or an array of parts. */
function contentToText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        if (part && typeof part.content === 'string') return part.content;
        return '';
      })
      .join('');
  }
  return null;
}

function extractOpenAiText(data) {
  const fromMessage = contentToText(data?.choices?.[0]?.message?.content);
  if (fromMessage !== null) return fromMessage;
  if (typeof data?.choices?.[0]?.text === 'string') return data.choices[0].text;
  return null;
}

function extractAnthropicText(data) {
  if (!Array.isArray(data?.content)) return '';
  return data.content
    .filter((block) => block && block.type === 'text')
    .map((block) => block.text || '')
    .join('');
}

function extractOpenAiDelta(parsed) {
  const delta = parsed?.choices?.[0]?.delta?.content;
  const text = contentToText(delta);
  return text || '';
}

/** Build a user-safe AiProviderError including a short provider detail. */
async function buildHttpError(response) {
  let detail = '';
  try {
    if (response && typeof response.json === 'function') {
      const data = await response.json();
      const raw =
        (data && data.error && typeof data.error === 'object' && data.error.message) ||
        (data && typeof data.error === 'string' && data.error) ||
        (data && typeof data.message === 'string' && data.message) ||
        '';
      if (typeof raw === 'string') {
        detail = raw.replace(/\s+/g, ' ').trim().slice(0, 200);
      }
    }
  } catch {
    // body not JSON or already consumed — fall back to generic hint
  }
  return new AiProviderError(
    `AI request failed (HTTP ${response.status}).${
      detail ? ` ${detail}` : ' Check the model name, API key, and base URL.'
    }`,
    `http_${response.status}`
  );
}

/**
 * Call a chat-completion style provider (OpenAI schema).
 * @returns {Promise<string>} assistant message text
 */
async function callOpenAiStyle(settings, { system, messages }, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const body = {
      model: settings.model,
      temperature: settings.temperature,
      messages: [
        ...(system ? [{ role: 'system', content: system }] : []),
        ...AiAttachments.toOpenAiMessages(messages),
      ],
    };
    const headers = { 'Content-Type': 'application/json' };
    // Local servers accept (and ignore) bearer keys; harmless to send always
    if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;

    const response = await fetchImpl(buildOpenAiChatUrl(settings.baseUrl), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw await buildHttpError(response);
    }
    const data = await response.json();
    const text = extractOpenAiText(data);
    if (typeof text !== 'string') {
      throw new AiProviderError(
        'AI provider returned an unexpected response shape.',
        'bad_response'
      );
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Call Anthropic's messages API.
 * @returns {Promise<string>} first text block of the reply
 */
async function callAnthropic(settings, { system, messages }, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Anthropic splits system prompts out of the message list
    const body = {
      model: settings.model,
      max_tokens: 4096,
      temperature: settings.temperature,
      system: system || undefined,
      messages: AiAttachments.toAnthropicMessages(messages),
    };
    const headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (settings.apiKey) {
      // Official API keys travel via x-api-key; many compatible gateways
      // (LiteLLM proxies, Bedrock fronts) expect a Bearer token instead.
      // Sending both is harmless for the official endpoint and maximizes
      // proxy compatibility.
      headers['x-api-key'] = settings.apiKey;
      headers.Authorization = `Bearer ${settings.apiKey}`;
    }
    // Bases may or may not already carry the /v1 prefix — handle both so a
    // "http://host:4000" proxy base and an "http://host:4000/v1" style base
    // both land on a single /v1/messages path.
    const messagesUrl = settings.baseUrl.endsWith('/v1')
      ? `${settings.baseUrl}/messages`
      : `${settings.baseUrl}/v1/messages`;
    const response = await fetchImpl(messagesUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw await buildHttpError(response);
    }
    const data = await response.json();
    const text = extractAnthropicText(data);
    if (!text) {
      throw new AiProviderError(
        'AI provider returned an unexpected response shape.',
        'bad_response'
      );
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run a chat completion against the configured provider.
 *
 * @param {object} request - { provider, baseUrl, apiKey, model, temperature,
 *                            system, messages: [{role, content}] }
 * @param {object} [options] - { fetchImpl, timeoutMs }
 * @returns {Promise<{content: string}>}
 * @throws {AiProviderError} with user-safe messages (code field for UI logic)
 */
async function complete(request, options = {}) {
  const fetchImpl = options.fetchImpl || global.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new AiProviderError('No fetch implementation available.', 'no_fetch');
  }
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;

  const inspection = AiAttachments.inspectRequest(request?.messages);
  if (!inspection.ok) {
    throw new AiProviderError(inspection.error, inspection.code);
  }
  const sanitizedMessages = inspection.messages;
  const totalChars =
    (request.system?.length || 0) +
    sanitizedMessages.reduce(
      (n, m) => n + (typeof m?.content === 'string' ? m.content.length : 0),
      0
    );
  if (totalChars > MAX_PROMPT_CHARS) {
    throw new AiProviderError(
      'Prompt is too large (over 200KB). Try a smaller selection.',
      'prompt_too_large'
    );
  }

  if (request?.provider === 'local-gguf' && inspection.attachmentCount > 0) {
    throw new AiProviderError(
      'The built-in Local GGUF engine is text-only. Choose a vision-capable provider for image attachments.',
      'vision_unsupported'
    );
  }
  const settings = resolveSettings(request);
  if (settings.provider === 'local-gguf') {
    if (inspection.attachmentCount > 0) {
      throw new AiProviderError(
        'The built-in Local GGUF engine is text-only. Choose a vision-capable provider for image attachments.',
        'vision_unsupported'
      );
    }
    throw new AiProviderError(
      'Local GGUF requests are handled by the built-in local engine.',
      'local_engine_required'
    );
  }
  const providerRequest = { ...request, messages: sanitizedMessages };
  if (OPENAI_STYLE.has(settings.provider)) {
    const content = await callOpenAiStyle(settings, providerRequest, fetchImpl, timeoutMs);
    return { content };
  }
  const content = await callAnthropic(settings, providerRequest, fetchImpl, timeoutMs);
  return { content };
}

/**
 * Stream a chat completion as an async iterable of text chunks.
 *
 * Supports the same providers as complete(). For SSE-supporting endpoints
 * (openai, anthropic, and their compatible variants; ollama and lmstudio
 * transparently support the openai schema), parses the chunked response
 * and yields each delta. For endpoints without working streaming, falls
 * back to a single chunk containing the full response.
 *
 * @param {object} request - same shape as complete()
 * @param {object} [options] - { fetchImpl, timeoutMs, signal }
 * @returns {AsyncIterable<string>}
 * @throws {AiProviderError} only on synchronous setup failures (auth,
 *   bad URL, oversized prompt). Network/HTTP errors during streaming are
 *   thrown when the consumer awaits a yield that follows the failure.
 */
async function* completeStream(request, options = {}) {
  const fetchImpl = options.fetchImpl || global.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new AiProviderError('No fetch implementation available.', 'no_fetch');
  }
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;

  const inspection = AiAttachments.inspectRequest(request?.messages);
  if (!inspection.ok) {
    throw new AiProviderError(inspection.error, inspection.code);
  }
  const sanitizedMessages = inspection.messages;
  const totalChars =
    (request.system?.length || 0) +
    sanitizedMessages.reduce(
      (n, m) => n + (typeof m?.content === 'string' ? m.content.length : 0),
      0
    );
  if (totalChars > MAX_PROMPT_CHARS) {
    throw new AiProviderError(
      'Prompt is too large (over 200KB). Try a smaller selection.',
      'prompt_too_large'
    );
  }

  if (request?.provider === 'local-gguf' && inspection.attachmentCount > 0) {
    throw new AiProviderError(
      'The built-in Local GGUF engine is text-only. Choose a vision-capable provider for image attachments.',
      'vision_unsupported'
    );
  }
  const settings = resolveSettings(request);
  if (settings.provider === 'local-gguf') {
    if (inspection.attachmentCount > 0) {
      throw new AiProviderError(
        'The built-in Local GGUF engine is text-only. Choose a vision-capable provider for image attachments.',
        'vision_unsupported'
      );
    }
    throw new AiProviderError(
      'Local GGUF requests are handled by the built-in local engine.',
      'local_engine_required'
    );
  }
  const providerRequest = { ...request, messages: sanitizedMessages };
  if (OPENAI_STYLE.has(settings.provider)) {
    yield* streamOpenAiStyle(settings, providerRequest, fetchImpl, timeoutMs, options.signal);
    return;
  }
  yield* streamAnthropic(settings, providerRequest, fetchImpl, timeoutMs, options.signal);
}

/**
 * Detect whether a streaming response is a real SSE stream or a plain JSON
 * response (some OpenAI-compatible servers ignore `stream: true`).
 */
function isEventStreamResponse(response) {
  const canReadStream = Boolean(
    response && response.body && typeof response.body.getReader === 'function'
  );
  let contentType = '';
  try {
    if (response && response.headers && typeof response.headers.get === 'function') {
      contentType = String(response.headers.get('content-type') || '').toLowerCase();
    }
  } catch {
    contentType = '';
  }
  if (!canReadStream) return false;
  if (contentType && !contentType.includes('text/event-stream')) return false;
  return true;
}

async function* streamOpenAiStyle(settings, request, fetchImpl, timeoutMs, callerSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  try {
    const body = {
      model: settings.model,
      temperature: settings.temperature,
      stream: true,
      messages: [
        ...(request.system ? [{ role: 'system', content: request.system }] : []),
        ...AiAttachments.toOpenAiMessages(request.messages),
      ],
    };
    const headers = { 'Content-Type': 'application/json' };
    if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;

    const response = await fetchImpl(buildOpenAiChatUrl(settings.baseUrl), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw await buildHttpError(response);
    }
    if (!isEventStreamResponse(response)) {
      // Endpoint ignored stream:true and returned one JSON completion.
      const data = await response.json();
      const text = extractOpenAiText(data);
      if (typeof text !== 'string') {
        throw new AiProviderError(
          'AI provider returned an unexpected response shape.',
          'bad_response'
        );
      }
      if (text) yield text;
      return;
    }
    yield* parseSseStream(response, (data) => {
      try {
        const parsed = JSON.parse(data);
        return extractOpenAiDelta(parsed);
      } catch {
        return '';
      }
    });
  } finally {
    clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
  }
}

async function* streamAnthropic(settings, request, fetchImpl, timeoutMs, callerSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  try {
    const body = {
      model: settings.model,
      max_tokens: 4096,
      temperature: settings.temperature,
      stream: true,
      system: request.system || undefined,
      messages: AiAttachments.toAnthropicMessages(request.messages),
    };
    const headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (settings.apiKey) {
      headers['x-api-key'] = settings.apiKey;
      headers.Authorization = `Bearer ${settings.apiKey}`;
    }
    const messagesUrl = settings.baseUrl.endsWith('/v1')
      ? `${settings.baseUrl}/messages`
      : `${settings.baseUrl}/v1/messages`;

    const response = await fetchImpl(messagesUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw await buildHttpError(response);
    }
    if (!isEventStreamResponse(response)) {
      const data = await response.json();
      const text = extractAnthropicText(data);
      if (!text) {
        throw new AiProviderError(
          'AI provider returned an unexpected response shape.',
          'bad_response'
        );
      }
      yield text;
      return;
    }
    // Anthropic SSE uses event: content_block_delta + data: {delta:{text}}
    yield* parseSseStream(response, (data) => {
      try {
        const parsed = JSON.parse(data);
        if (parsed?.type === 'content_block_delta') {
          return parsed?.delta?.text || '';
        }
        return '';
      } catch {
        return '';
      }
    });
  } finally {
    clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
  }
}

/**
 * Parse an SSE stream from a Response. Yields parsed chunks per `data:` line.
 * Handles the [DONE] sentinel used by OpenAI.
 */
async function* parseSseStream(response, parseData) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        if (line.startsWith('data:')) {
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') return;
          const chunk = parseData(payload);
          if (chunk) yield chunk;
        } else if (line.startsWith('event:')) {
          // Anthropic event type is captured via parseData on the following
          // data: line. Nothing to do at event: prefix.
        }
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }
}

module.exports = {
  complete,
  completeStream,
  listModels,
  testConnection,
  resolveSettings,
  AiProviderError,
  PROVIDER_DEFAULTS,
  MAX_PROMPT_CHARS,
};

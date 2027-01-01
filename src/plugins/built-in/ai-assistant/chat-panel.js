/**
 * AI Assistant chat sidebar panel.
 *
 * Renders a compact chat interface (conversation switcher, message list,
 * composer, status badge) and wires it to the plugin's IPC-backed completion
 * helper. All network work happens in the main process; this file only manages
 * conversation state.
 *
 * Conversations are kept in memory by default (a single in-session chat).
 * When the host supplies `loadConversations` / `saveConversations` adapters the
 * panel restores saved chats on mount and persists every change.
 *
 * @module AiChatPanel
 */

const {
  DEFAULT_TITLE,
  createConversation,
  deriveTitle,
  normalizeConversations,
  searchConversations,
  upsertConversation,
  deleteConversation,
  renameConversation,
  serializeConversations,
} = require('./conversations');
const {
  buildContext: defaultBuildContext,
  formatContextBlocks,
} = require('../../../ai-assist/context-builder');

const NEW_CHAT_OPTION = '__new_chat__';
const SETUP_NOTICE =
  'Set up a provider first (OpenAI, Anthropic, or a local Ollama/LM Studio server) via the Setup button.';
const STREAM_CHUNK_CHANNEL = 'ai-assistant:stream-chunk';
const STREAM_DONE_CHANNEL = 'ai-assistant:stream-done';
const STREAM_ERROR_CHANNEL = 'ai-assistant:stream-error';
const STREAM_FALLBACK_CODES = new Set(['unsupported', 'no_handler']);
const GENERATING_PLACEHOLDER = 'Generating…';

let requestIdCounter = 0;

/** Unique id for one streaming request (time + counter + random suffix). */
function makeRequestId() {
  requestIdCounter += 1;
  const suffix = Math.random().toString(36).slice(2, 8);
  return `chat-${Date.now()}-${requestIdCounter.toString(36)}${suffix}`;
}

/** Project-convention display date (DD/MM/YYYY), or '' for invalid stamps. */
function formatConversationDate(timestamp) {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB');
}

/** Select-option label: title plus an optional DD/MM/YYYY date. */
function conversationLabel(conversation) {
  const title = conversation.title || deriveTitle(conversation.messages, DEFAULT_TITLE);
  const date = formatConversationDate(conversation.updatedAt);
  return date ? `${title} · ${date}` : title;
}

/**
 * Render the chat panel into its sidebar container.
 *
 * @param {HTMLElement} container Sidebar panel content element
 * @param {object} deps
 * @param {Function} deps.complete async ({system, messages}) => {content}
 * @param {Function} [deps.streamStart] async ({requestId, request}) => {ok, error?, code?}
 * @param {Function} [deps.streamCancel] async ({requestId}) => {ok}
 * @param {Function} [deps.onStreamEvent] (channel, handler) => cleanup
 * @param {Function} deps.insertAtCursor (text) => void — insert reply in doc
 * @param {Function} deps.getSelection () => string — for "use selection"
 * @param {{provider:string, model:string, configured:boolean}} deps.statusInfo
 * @param {Function} deps.onOpenSettings () => void — jump to provider config
 * @param {Function} [deps.loadConversations] () => Promise<Array>|Array
 * @param {Function} [deps.saveConversations] (conversations) => Promise<void>|void
 * @param {Function} [deps.getDocuments] () => Promise<Array<{path,title?,text}>>|Array
 * @param {Function} [deps.buildContext] (query, documents) => context result
 * @param {Function} [deps.copyText] (text) => Promise<void> — clipboard adapter
 */
function renderChatPanel(container, deps) {
  container.replaceChildren();

  const panel = document.createElement('div');
  panel.className = 'ws-panel ai-chat-panel';
  panel.innerHTML = `
    <div class="ws-section">
      <div class="ai-chat-status">
        <span class="ai-chat-badge" data-role="badge"></span>
        <button class="ws-btn ws-btn-sm" data-role="settings" type="button">Setup…</button>
      </div>
      <div class="ai-chat-conversation-bar">
        <div class="ai-chat-conversation-header"
          style="display: flex; gap: 4px; align-items: center; margin-top: 8px;">
          <select data-role="conversation-select" aria-label="Conversation"
            style="flex: 1; min-width: 0;"></select>
          <button class="ws-btn ws-btn-sm" data-role="new-chat" type="button">New</button>
          <button class="ws-btn ws-btn-sm" data-role="rename-chat" type="button"
            title="Rename conversation">Rename</button>
          <button class="ws-btn ws-btn-sm" data-role="delete-chat" type="button"
            title="Delete conversation">Delete</button>
        </div>
        <input data-role="conversation-search" type="search" placeholder="Search chats…"
          aria-label="Search conversations"
          style="width: 100%; box-sizing: border-box; margin-top: 6px;" />
        <div class="ai-chat-rename-row hidden" data-role="rename-row" hidden
          style="gap: 4px; align-items: center; margin-top: 4px;">
          <input data-role="rename-input" type="text" aria-label="Conversation name" />
          <button class="ws-btn ws-btn-sm" data-role="rename-save" type="button">Save</button>
          <button class="ws-btn ws-btn-sm" data-role="rename-cancel" type="button">Cancel</button>
        </div>
      </div>
      <div class="ai-chat-messages" data-role="messages" aria-live="polite"></div>
      <div class="ai-chat-composer">
        <textarea data-role="input" rows="3" placeholder="Ask about your document…
(Shift+Enter for newline)"></textarea>
        <div class="ai-chat-actions">
          <label class="ai-chat-context-toggle hidden" data-role="context-toggle" hidden>
            <input type="checkbox" data-role="use-context" /> Use document context
          </label>
          <button class="ws-btn" data-role="use-selection" type="button"
            title="Insert the current editor selection into the composer">Use selection</button>
          <button class="ws-btn" data-role="stop" type="button"
            aria-label="Stop generating" title="Stop generating" hidden>Stop</button>
          <button class="ws-btn ws-btn-primary" data-role="send" type="button">Send</button>
        </div>
        <div class="ai-chat-context-status" data-role="context-status" aria-live="polite"></div>
        <div class="ai-chat-footer">
          <button class="ws-btn ws-btn-sm" data-role="insert-last" type="button"
            title="Insert the last assistant reply at the cursor">Insert last reply</button>
          <button class="ws-btn ws-btn-sm" data-role="clear" type="button">Clear chat</button>
        </div>
        <div class="ai-chat-chat-status" data-role="chat-status" aria-live="polite"></div>
      </div>
    </div>`;
  container.appendChild(panel);

  // --- Element handles -----------------------------------------------------
  const badge = panel.querySelector('[data-role="badge"]');
  const messagesEl = panel.querySelector('[data-role="messages"]');
  const inputEl = panel.querySelector('[data-role="input"]');
  const sendBtn = panel.querySelector('[data-role="send"]');
  const stopBtn = panel.querySelector('[data-role="stop"]');
  const insertLastBtn = panel.querySelector('[data-role="insert-last"]');
  const useSelectionBtn = panel.querySelector('[data-role="use-selection"]');
  const contextToggle = panel.querySelector('[data-role="context-toggle"]');
  const useContextCheckbox = panel.querySelector('[data-role="use-context"]');
  const contextStatusEl = panel.querySelector('[data-role="context-status"]');
  const chatStatusEl = panel.querySelector('[data-role="chat-status"]');
  const clearBtn = panel.querySelector('[data-role="clear"]');
  const settingsBtn = panel.querySelector('[data-role="settings"]');
  const conversationSelect = panel.querySelector('[data-role="conversation-select"]');
  const newChatBtn = panel.querySelector('[data-role="new-chat"]');
  const renameChatBtn = panel.querySelector('[data-role="rename-chat"]');
  const deleteChatBtn = panel.querySelector('[data-role="delete-chat"]');
  const searchInput = panel.querySelector('[data-role="conversation-search"]');
  const renameRow = panel.querySelector('[data-role="rename-row"]');
  const renameInput = panel.querySelector('[data-role="rename-input"]');
  const renameSaveBtn = panel.querySelector('[data-role="rename-save"]');
  const renameCancelBtn = panel.querySelector('[data-role="rename-cancel"]');

  // --- Conversation state --------------------------------------------------
  const initialConversation = createConversation();
  let conversations = [initialConversation];
  let activeId = initialConversation.id;
  let searchQuery = '';
  let stateVersion = 0;
  let busy = false;
  let pendingConversationId = null;
  let busyEl = null;
  let busyLabel = 'Thinking…';
  let regenerateToken = 0;
  let requestSeq = 0;
  let activeRequestSeq = 0;
  let activeStream = null;
  let statusInfo = deps.statusInfo || { provider: '', model: '', configured: false };

  if (typeof deps.getDocuments === 'function') {
    contextToggle.hidden = false;
    contextToggle.classList.remove('hidden');
  }

  function clearContextStatus() {
    contextStatusEl.textContent = '';
    contextStatusEl.classList.remove('ai-chat-context-status-error');
  }

  function setContextStatus(message, isError) {
    contextStatusEl.textContent = message;
    contextStatusEl.classList.toggle('ai-chat-context-status-error', Boolean(isError));
  }

  function clearChatStatus() {
    chatStatusEl.textContent = '';
    chatStatusEl.classList.remove('ai-chat-chat-status-error');
  }

  function setChatStatus(message, isError) {
    chatStatusEl.textContent = message;
    chatStatusEl.classList.toggle('ai-chat-chat-status-error', Boolean(isError));
  }

  /** Invalidate an in-flight regenerate so its late result is ignored. */
  function invalidateRegenerate() {
    regenerateToken += 1;
  }

  function activeConversation() {
    return conversations.find((conversation) => conversation.id === activeId) || null;
  }

  /** Mark a user-driven mutation (guards the async load against races). */
  function touchState() {
    stateVersion += 1;
  }

  /** Persist a normalized snapshot; failures never break the chat. */
  function persist() {
    if (typeof deps.saveConversations !== 'function') return;
    try {
      const result = deps.saveConversations(serializeConversations(conversations));
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    } catch {
      // Persistence is best-effort: the chat stays usable in memory.
    }
  }

  /** Bump updatedAt and derive a title while the conversation is still untitled. */
  function syncConversationMeta(conversation) {
    conversation.updatedAt = Date.now();
    if (!conversation.title || conversation.title === DEFAULT_TITLE) {
      conversation.title = deriveTitle(conversation.messages, DEFAULT_TITLE);
    }
  }

  function renderBadge() {
    const { provider, model, configured } = statusInfo;
    badge.textContent = configured ? `${provider} · ${model}` : 'Not configured';
    badge.classList.toggle('ai-chat-badge-ok', Boolean(configured));
    badge.classList.toggle('ai-chat-badge-off', !configured);
    sendBtn.disabled = !configured || busy;
    updateStopButton();
  }

  /** Show/enable the Stop control only while a stream is active. */
  function updateStopButton() {
    const streaming = Boolean(activeStream && !activeStream.settled);
    stopBtn.hidden = !streaming;
    stopBtn.classList.toggle('hidden', !streaming);
    stopBtn.disabled =
      !streaming ||
      Boolean(activeStream && (activeStream.cancelRequested || activeStream.cancelledByNavigation));
  }

  /** Replace the cached provider status and repaint the badge/send gate. */
  function updateStatus(next) {
    statusInfo =
      next && typeof next === 'object' ? next : { provider: '', model: '', configured: false };
    renderBadge();
    renderMessages();
  }

  function renderConversationOptions() {
    const active = activeConversation();
    const listed = searchConversations(conversations, searchQuery);
    // Keep the active chat visible even when it does not match the filter.
    if (active && !listed.some((conversation) => conversation.id === active.id)) {
      listed.unshift(active);
    }

    conversationSelect.replaceChildren();
    const newOption = document.createElement('option');
    newOption.value = NEW_CHAT_OPTION;
    newOption.textContent = DEFAULT_TITLE;
    conversationSelect.appendChild(newOption);
    listed.forEach((conversation) => {
      const option = document.createElement('option');
      option.value = conversation.id;
      option.textContent = conversationLabel(conversation);
      conversationSelect.appendChild(option);
    });
    if (active) conversationSelect.value = active.id;
  }

  function createActionButton(action, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ws-btn ws-btn-sm ai-chat-msg-action';
    button.dataset.action = action;
    button.textContent = label;
    return button;
  }

  /**
   * Append one chat message. Conversation messages carry their index and
   * action buttons; setup/error notices omit `index` and stay read-only.
   */
  function appendMessage(role, text, index) {
    const item = document.createElement('div');
    item.className = `ai-chat-msg ai-chat-msg-${role}`;
    const isConversationMessage = Number.isInteger(index);
    if (isConversationMessage) {
      item.dataset.role = 'message';
      item.dataset.index = String(index);
    }
    const roleEl = document.createElement('div');
    roleEl.className = 'ai-chat-msg-role';
    roleEl.textContent = role === 'user' ? 'You' : 'AI';
    const bodyEl = document.createElement('div');
    bodyEl.className = 'ai-chat-msg-body';
    bodyEl.textContent = text;
    item.appendChild(roleEl);
    item.appendChild(bodyEl);
    if (isConversationMessage) {
      const actions = document.createElement('div');
      actions.className = 'ai-chat-msg-actions';
      if (role === 'assistant') {
        actions.appendChild(createActionButton('copy', 'Copy'));
        actions.appendChild(createActionButton('regenerate', 'Regenerate'));
      } else if (role === 'user') {
        actions.appendChild(createActionButton('edit', 'Edit'));
      }
      if (actions.childNodes.length) item.appendChild(actions);
    }
    messagesEl.appendChild(item);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function appendBusy(label = busyLabel) {
    const item = document.createElement('div');
    item.className = 'ai-chat-msg ai-chat-msg-assistant ai-chat-msg-busy';
    item.dataset.role = 'busy';
    item.textContent = label;
    messagesEl.appendChild(item);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return item;
  }

  function removeBusy() {
    if (busyEl && busyEl.parentNode) busyEl.remove();
    busyEl = null;
  }

  /** Remove the live streaming bubble from the message list. */
  function removeStreamBubble(stream) {
    if (!stream) return;
    const bubble = stream.bubble;
    if (bubble && bubble.item && bubble.item.parentNode) bubble.item.remove();
    stream.bubble = null;
  }

  /** Detach every stream listener registered for a request. */
  function cleanupStream(stream) {
    if (!stream) return;
    const offs = stream.offs || [];
    stream.offs = [];
    offs.forEach((off) => {
      try {
        if (typeof off === 'function') off();
      } catch {
        // Listener teardown is best-effort.
      }
    });
  }

  /**
   * Create (or reuse) the live assistant bubble for an in-flight stream.
   * Chunks update its body directly so the rest of the chat is not repainted.
   */
  function ensureStreamBubble(stream) {
    if (!stream || activeId !== stream.convId) return null;
    if (stream.bubble && stream.bubble.item && stream.bubble.item.isConnected) {
      return stream.bubble;
    }
    removeBusy();
    const item = document.createElement('div');
    item.className = 'ai-chat-msg ai-chat-msg-assistant ai-chat-msg-streaming';
    item.dataset.role = 'streaming';
    item.dataset.state = 'generating';
    item.setAttribute('aria-busy', 'true');
    const roleEl = document.createElement('div');
    roleEl.className = 'ai-chat-msg-role';
    roleEl.textContent = 'AI';
    const bodyEl = document.createElement('div');
    bodyEl.className = 'ai-chat-msg-body';
    bodyEl.textContent = stream.content || GENERATING_PLACEHOLDER;
    item.appendChild(roleEl);
    item.appendChild(bodyEl);
    messagesEl.appendChild(item);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    stream.bubble = { item, bodyEl };
    return stream.bubble;
  }

  function streamAvailable() {
    return typeof deps.streamStart === 'function' && typeof deps.onStreamEvent === 'function';
  }

  /** Non-streaming completion path (also the fallback when streaming fails). */
  async function completeRequest(request) {
    try {
      const result = await deps.complete(request);
      if (result && result.error) {
        return { type: 'error', message: String(result.error) };
      }
      const content = result && typeof result.content === 'string' ? result.content : '';
      if (!content.trim()) {
        return { type: 'error', message: 'AI provider returned an empty response.' };
      }
      return { type: 'done', content };
    } catch (error) {
      return { type: 'error', message: (error && error.message) || 'request failed' };
    }
  }

  /**
   * Run one completion. Uses streaming when the host supplies stream deps,
   * transparently falling back to `deps.complete` when streaming is missing,
   * rejected, or reports `{ok:false, code:'unsupported'|'no_handler'}`.
   * Resolves with `{type:'done'|'aborted', content}`, `{type:'error', message,
   * content?}`, or `{type:'cancelled'}` — never rejects.
   */
  function runAIRequest({ convId, request }) {
    if (!streamAvailable()) return completeRequest(request);

    return new Promise((resolve) => {
      const requestId = makeRequestId();
      const stream = {
        requestId,
        convId,
        content: '',
        bubble: null,
        offs: [],
        settled: false,
        cancelRequested: false,
        cancelledByNavigation: false,
      };

      const settle = (outcome) => {
        if (stream.settled) return;
        stream.settled = true;
        cleanupStream(stream);
        removeStreamBubble(stream);
        if (activeStream === stream) activeStream = null;
        updateStopButton();
        resolve(outcome);
      };
      stream.settle = settle;
      stream.resolveRaw = resolve;

      const handleChunk = (payload) => {
        if (stream.cancelRequested || stream.cancelledByNavigation) return;
        const chunk =
          typeof payload.chunk === 'string' ? payload.chunk : String(payload.chunk ?? '');
        if (!chunk) return;
        stream.content += chunk;
        const bubble = ensureStreamBubble(stream);
        if (bubble) {
          bubble.bodyEl.textContent = stream.content || GENERATING_PLACEHOLDER;
          messagesEl.scrollTop = messagesEl.scrollHeight;
        }
      };

      const handleDone = (payload) => {
        if (stream.cancelRequested || stream.cancelledByNavigation) {
          settle({ type: 'aborted', content: stream.content });
          return;
        }
        let content = stream.content;
        if (!content && payload && typeof payload.content === 'string') {
          content = payload.content;
        }
        if (!content.trim()) {
          settle({ type: 'error', message: 'AI returned an empty response.' });
          return;
        }
        settle({ type: 'done', content });
      };

      const handleError = (payload) => {
        const code = payload && payload.code;
        if (stream.cancelRequested || stream.cancelledByNavigation || code === 'aborted') {
          settle({ type: 'aborted', content: stream.content });
          return;
        }
        const message = (payload && payload.message) || 'request failed';
        if (stream.content.trim()) {
          settle({ type: 'error', message, content: stream.content });
        } else {
          settle({ type: 'error', message });
        }
      };

      const wrap = (handler) => (first, second) => {
        if (stream.settled) return;
        const payload = second !== undefined ? second : first;
        if (!payload || payload.requestId !== requestId) return;
        handler(payload);
      };

      const fallback = () => {
        if (stream.settled) return;
        if (stream.cancelRequested || stream.cancelledByNavigation) {
          settle({ type: 'aborted', content: stream.content });
          return;
        }
        // Tear down stream listeners/placeholder, then complete non-streaming.
        stream.settled = true;
        cleanupStream(stream);
        removeStreamBubble(stream);
        if (activeStream === stream) activeStream = null;
        updateStopButton();
        if (activeId === convId && pendingConversationId === convId) {
          removeBusy();
          busyEl = appendBusy();
        }
        completeRequest(request).then((outcome) => resolve(outcome));
      };

      activeStream = stream;
      updateStopButton();

      let subscribed = true;
      try {
        const register = (channel, handler) => {
          const off = deps.onStreamEvent(channel, wrap(handler));
          if (typeof off === 'function') stream.offs.push(off);
        };
        register(STREAM_CHUNK_CHANNEL, handleChunk);
        register(STREAM_DONE_CHANNEL, handleDone);
        register(STREAM_ERROR_CHANNEL, handleError);
      } catch {
        subscribed = false;
      }
      if (!subscribed) {
        fallback();
        return;
      }

      ensureStreamBubble(stream);

      (async () => {
        let startResult;
        try {
          startResult = await deps.streamStart({ requestId, request });
        } catch {
          fallback();
          return;
        }
        if (stream.settled) return;
        if (startResult === null || startResult === undefined) {
          fallback();
          return;
        }
        if (startResult && startResult.ok === false) {
          if (STREAM_FALLBACK_CODES.has(startResult.code)) {
            fallback();
            return;
          }
          settle({ type: 'error', message: startResult.error || 'AI request failed.' });
        }
      })();
    });
  }

  /** Append an assistant reply to its conversation and render it if active. */
  function pushAssistantMessage(convId, content) {
    const target = conversations.find((entry) => entry.id === convId);
    if (!target) return null;
    target.messages.push({ role: 'assistant', content });
    target.updatedAt = Date.now();
    conversations = upsertConversation(conversations, target);
    persist();
    if (activeId === convId) {
      removeBusy();
      appendMessage('assistant', content, target.messages.length - 1);
    }
    renderConversationOptions();
    return target;
  }

  /** Turn a completion outcome into conversation/DOM state. */
  function applyOutcome(convId, outcome) {
    if (!outcome || outcome.type === 'cancelled') return;
    if (outcome.type === 'done') {
      const content = typeof outcome.content === 'string' ? outcome.content : '';
      if (content.trim()) {
        pushAssistantMessage(convId, content);
      } else if (activeId === convId) {
        removeBusy();
        appendMessage('assistant', 'Error: AI returned an empty response.');
      }
      return;
    }
    if (outcome.type === 'aborted') {
      if (activeId === convId) clearChatStatus();
      const content = typeof outcome.content === 'string' ? outcome.content : '';
      if (content.trim()) {
        pushAssistantMessage(convId, content);
      } else {
        if (activeId === convId) removeBusy();
        persist();
      }
      return;
    }
    if (outcome.type === 'error') {
      const partial = typeof outcome.content === 'string' ? outcome.content : '';
      if (partial.trim()) pushAssistantMessage(convId, partial);
      if (activeId === convId) {
        const message = `Error: ${outcome.message || 'request failed'}`;
        removeBusy();
        appendMessage('assistant', message);
        setChatStatus(message, true);
      }
    }
  }

  /** Cancel an active stream without creating a conversation message. */
  function cancelActiveStream() {
    const stream = activeStream;
    if (!stream || stream.settled) return false;
    stream.cancelledByNavigation = true;
    cleanupStream(stream);
    removeStreamBubble(stream);
    stream.settled = true;
    if (activeStream === stream) activeStream = null;
    updateStopButton();
    if (typeof deps.streamCancel === 'function') {
      try {
        const result = deps.streamCancel({ requestId: stream.requestId });
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch {
        // Cancellation is best-effort; late events are already ignored.
      }
    }
    if (typeof stream.resolveRaw === 'function') stream.resolveRaw({ type: 'cancelled' });
    return true;
  }

  /** Reset busy state immediately after cancelling a stream for navigation. */
  function resetBusyState() {
    activeRequestSeq = 0;
    busy = false;
    pendingConversationId = null;
    busyLabel = 'Thinking…';
    removeBusy();
    updateStopButton();
    renderBadge();
  }

  function cancelStreamOnNavigation() {
    if (activeStream && !activeStream.settled) {
      cancelActiveStream();
      resetBusyState();
    }
  }

  async function stopGenerating() {
    const stream = activeStream;
    if (!stream || stream.settled || stream.cancelRequested) return;
    stream.cancelRequested = true;
    setChatStatus('Cancelling…');
    updateStopButton();
    if (typeof deps.streamCancel !== 'function') {
      if (!stream.settled) stream.settle({ type: 'aborted', content: stream.content });
      return;
    }
    try {
      await deps.streamCancel({ requestId: stream.requestId });
    } catch {
      if (activeStream === stream && !stream.settled) {
        stream.settle({ type: 'aborted', content: stream.content });
      }
    }
  }

  /** Repaint the active conversation; setup notices are display-only. */
  function renderMessages() {
    messagesEl.replaceChildren();
    busyEl = null;
    const conversation = activeConversation();
    if (!conversation) return;
    if (conversation.messages.length === 0) {
      if (!statusInfo.configured) appendMessage('assistant', SETUP_NOTICE);
    } else {
      conversation.messages.forEach((message, index) =>
        appendMessage(message.role, message.content, index)
      );
    }
    if (busy && pendingConversationId === conversation.id) {
      if (activeStream && activeStream.convId === conversation.id && !activeStream.settled) {
        activeStream.bubble = null;
        ensureStreamBubble(activeStream);
      } else {
        busyEl = appendBusy();
      }
    }
  }

  function closeRenameRow() {
    renameRow.hidden = true;
    renameRow.classList.add('hidden');
  }

  function openRenameRow() {
    const conversation = activeConversation();
    if (!conversation) return;
    renameInput.value = conversation.title || DEFAULT_TITLE;
    renameRow.hidden = false;
    renameRow.classList.remove('hidden');
    renameInput.focus();
    if (typeof renameInput.select === 'function') renameInput.select();
  }

  function saveRename() {
    const conversation = activeConversation();
    if (!conversation) {
      closeRenameRow();
      return;
    }
    const title = renameInput.value.trim();
    if (!title) {
      closeRenameRow();
      return;
    }
    conversations = renameConversation(conversations, conversation.id, title);
    touchState();
    persist();
    closeRenameRow();
    renderConversationOptions();
  }

  function createNewChat() {
    const conversation = createConversation();
    cancelStreamOnNavigation();
    invalidateRegenerate();
    conversations = upsertConversation(conversations, conversation);
    activeId = conversation.id;
    closeRenameRow();
    clearContextStatus();
    clearChatStatus();
    touchState();
    persist();
    renderConversationOptions();
    renderMessages();
    inputEl.focus();
  }

  function deleteActiveChat() {
    if (!activeId) return;
    cancelStreamOnNavigation();
    invalidateRegenerate();
    conversations = deleteConversation(conversations, activeId);
    if (conversations.length === 0) {
      const fresh = createConversation();
      conversations = [fresh];
      activeId = fresh.id;
    } else {
      activeId = conversations[0].id;
    }
    closeRenameRow();
    clearContextStatus();
    clearChatStatus();
    touchState();
    persist();
    renderConversationOptions();
    renderMessages();
  }

  function switchConversation(id) {
    if (!id || id === activeId) {
      renderConversationOptions();
      return;
    }
    if (!conversations.some((conversation) => conversation.id === id)) {
      renderConversationOptions();
      return;
    }
    // Conversation objects are the single source of truth: the outgoing chat's
    // messages are already stored and persisted, so switching only repaints.
    cancelStreamOnNavigation();
    activeId = id;
    invalidateRegenerate();
    closeRenameRow();
    clearContextStatus();
    clearChatStatus();
    renderConversationOptions();
    renderMessages();
    inputEl.focus();
  }

  function isContextEnabled() {
    return Boolean(useContextCheckbox.checked) && typeof deps.getDocuments === 'function';
  }

  /** Build the optional document-context system prompt for a query. */
  async function buildContextSystem(convId, query) {
    if (!isContextEnabled()) return '';
    try {
      const documents = await deps.getDocuments();
      const builder =
        typeof deps.buildContext === 'function' ? deps.buildContext : defaultBuildContext;
      let contextResult = builder(query, documents);
      if (contextResult && typeof contextResult.then === 'function') {
        contextResult = await contextResult;
      }
      const blocks =
        contextResult && Array.isArray(contextResult.blocks) ? contextResult.blocks : [];
      let contextText =
        contextResult && typeof contextResult.text === 'string' ? contextResult.text.trim() : '';
      if (!contextText && blocks.length) contextText = formatContextBlocks(blocks).trim();

      if (contextText) {
        const blockCount = blocks.length || 1;
        const docCount =
          new Set(
            blocks
              .map((block) => (block && typeof block.path === 'string' ? block.path : ''))
              .filter(Boolean)
          ).size || 1;
        const truncated = Boolean(contextResult && contextResult.truncated);
        const truncationNote = truncated
          ? '\n\n(Some document context was truncated to fit the context budget.)'
          : '';
        if (activeId === convId) {
          setContextStatus(
            `Used ${blockCount} context block(s) from ${docCount} document(s)` +
              (truncated ? ' (truncated)' : '')
          );
        }
        return (
          'Use the following document context when answering. ' +
          'Cite sources like [path:line] when relevant.\n\n' +
          `${contextText}${truncationNote}`
        );
      }
      if (activeId === convId) setContextStatus('No relevant document context found.');
    } catch (error) {
      if (activeId === convId) {
        setContextStatus(`Context unavailable: ${(error && error.message) || 'failed'}`, true);
      }
    }
    return '';
  }

  async function send() {
    const text = inputEl.value.trim();
    if (!text || busy || !statusInfo.configured) return;
    const conversation = activeConversation();
    if (!conversation) return;

    const convId = conversation.id;
    const mySeq = ++requestSeq;
    activeRequestSeq = mySeq;
    busy = true;
    pendingConversationId = convId;
    busyLabel = 'Thinking…';
    renderBadge();
    inputEl.value = '';
    conversation.messages.push({ role: 'user', content: text });
    syncConversationMeta(conversation);
    conversations = upsertConversation(conversations, conversation);
    touchState();
    persist();
    renderConversationOptions();
    renderMessages();
    clearContextStatus();
    clearChatStatus();

    // Keep a rolling window of the last 12 turns so long chats don't grow
    // request payloads unboundedly.
    const windowMessages = conversation.messages.slice(-12);
    let systemPrompt = '';
    if (isContextEnabled()) {
      systemPrompt = await buildContextSystem(convId, text);
    }
    if (activeRequestSeq !== mySeq) return;

    try {
      const request = { messages: windowMessages };
      if (systemPrompt) request.system = systemPrompt;
      const outcome = await runAIRequest({ convId, request });
      if (activeRequestSeq !== mySeq) return;
      applyOutcome(convId, outcome);
    } catch (error) {
      if (activeRequestSeq === mySeq && activeId === convId) {
        removeBusy();
        appendMessage('assistant', `Error: ${(error && error.message) || 'request failed'}`);
      }
    } finally {
      if (activeRequestSeq === mySeq) {
        busy = false;
        pendingConversationId = null;
        busyLabel = 'Thinking…';
        removeBusy();
        renderBadge();
        inputEl.focus();
      }
    }
  }

  async function copyAssistantMessage(text) {
    const raw = typeof text === 'string' ? text : '';
    try {
      if (typeof deps.copyText === 'function') {
        await deps.copyText(raw);
      } else if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(raw);
      } else {
        setChatStatus('Copy unavailable.', true);
        return;
      }
      setChatStatus('Copied response.');
    } catch (error) {
      setChatStatus(`Copy failed: ${(error && error.message) || 'unknown error'}`, true);
    }
  }

  function editMessageAt(index) {
    if (busy) return;
    const conversation = activeConversation();
    const message = conversation && conversation.messages[index];
    if (!message || message.role !== 'user') return;
    inputEl.value = message.content;
    conversation.messages = conversation.messages.slice(0, index);
    syncConversationMeta(conversation);
    conversations = upsertConversation(conversations, conversation);
    touchState();
    persist();
    renderConversationOptions();
    renderMessages();
    setChatStatus('Editing message — Send to resend.');
    inputEl.focus();
  }

  async function regenerateAt(index) {
    if (busy || !statusInfo.configured) return;
    const conversation = activeConversation();
    if (!conversation) return;
    const targetMessage = conversation.messages[index];
    if (!targetMessage || targetMessage.role !== 'assistant') return;

    // Locate the user prompt this reply answers.
    let userIndex = -1;
    for (let i = Math.min(index, conversation.messages.length - 1); i >= 0; i -= 1) {
      if (conversation.messages[i] && conversation.messages[i].role === 'user') {
        userIndex = i;
        break;
      }
    }
    if (userIndex === -1) return;
    const query = conversation.messages[userIndex].content;

    const convId = conversation.id;
    const token = ++regenerateToken;
    const mySeq = ++requestSeq;
    activeRequestSeq = mySeq;
    const history = conversation.messages.slice(0, index);
    const windowMessages = history.slice(-12);

    conversation.messages = history;
    syncConversationMeta(conversation);
    conversations = upsertConversation(conversations, conversation);
    busy = true;
    pendingConversationId = convId;
    busyLabel = 'Regenerating…';
    touchState();
    persist();
    renderBadge();
    renderConversationOptions();
    renderMessages();
    clearContextStatus();
    clearChatStatus();

    try {
      let systemPrompt = '';
      if (isContextEnabled()) {
        systemPrompt = await buildContextSystem(convId, query);
        if (token !== regenerateToken || activeRequestSeq !== mySeq) return;
      }

      const request = { messages: windowMessages };
      if (systemPrompt) request.system = systemPrompt;
      const outcome = await runAIRequest({ convId, request });
      if (token !== regenerateToken || activeRequestSeq !== mySeq) return;
      applyOutcome(convId, outcome);
    } catch (error) {
      if (token !== regenerateToken || activeRequestSeq !== mySeq) return;
      if (activeId === convId) {
        removeBusy();
        appendMessage('assistant', `Error: ${(error && error.message) || 'request failed'}`);
      }
    } finally {
      if (activeRequestSeq === mySeq) {
        busy = false;
        pendingConversationId = null;
        busyLabel = 'Thinking…';
        removeBusy();
        renderBadge();
        inputEl.focus();
      }
    }
  }

  // --- Wire events ----------------------------------------------------------
  sendBtn.addEventListener('click', send);
  stopBtn.addEventListener('click', () => {
    stopGenerating();
  });
  messagesEl.addEventListener('click', (event) => {
    const button =
      event.target && event.target.closest ? event.target.closest('[data-action]') : null;
    if (!button || !messagesEl.contains(button)) return;
    const item = button.closest('[data-role="message"]');
    if (!item) return;
    const index = Number(item.dataset.index);
    if (!Number.isInteger(index)) return;
    const conversation = activeConversation();
    if (!conversation) return;
    const message = conversation.messages[index];
    if (!message) return;
    const action = button.dataset.action;
    if (action === 'copy' && message.role === 'assistant') {
      copyAssistantMessage(message.content);
    } else if (action === 'regenerate' && message.role === 'assistant') {
      regenerateAt(index);
    } else if (action === 'edit' && message.role === 'user') {
      editMessageAt(index);
    }
  });
  inputEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  });
  useSelectionBtn.addEventListener('click', () => {
    const sel = deps.getSelection();
    if (sel) inputEl.value += (inputEl.value ? '\n\n' : '') + sel;
    inputEl.focus();
  });
  insertLastBtn.addEventListener('click', () => {
    const conversation = activeConversation();
    if (!conversation) return;
    const lastReply = [...conversation.messages]
      .reverse()
      .find((message) => message.role === 'assistant');
    if (lastReply && lastReply.content) deps.insertAtCursor(lastReply.content);
  });
  clearBtn.addEventListener('click', () => {
    const conversation = activeConversation();
    if (!conversation) return;
    cancelStreamOnNavigation();
    invalidateRegenerate();
    conversation.messages = [];
    conversation.title = DEFAULT_TITLE;
    conversation.updatedAt = Date.now();
    conversations = upsertConversation(conversations, conversation);
    touchState();
    persist();
    closeRenameRow();
    clearContextStatus();
    clearChatStatus();
    renderConversationOptions();
    renderMessages();
  });
  settingsBtn.addEventListener('click', () => deps.onOpenSettings());

  conversationSelect.addEventListener('change', () => {
    const value = conversationSelect.value;
    if (value === NEW_CHAT_OPTION) {
      createNewChat();
      return;
    }
    switchConversation(value);
  });
  newChatBtn.addEventListener('click', createNewChat);
  renameChatBtn.addEventListener('click', openRenameRow);
  deleteChatBtn.addEventListener('click', deleteActiveChat);
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value || '';
    renderConversationOptions();
  });
  renameSaveBtn.addEventListener('click', saveRename);
  renameCancelBtn.addEventListener('click', closeRenameRow);
  renameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveRename();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeRenameRow();
    }
  });

  renderBadge();
  renderConversationOptions();
  renderMessages();

  if (typeof deps.loadConversations === 'function') {
    const startVersion = stateVersion;
    try {
      Promise.resolve(deps.loadConversations())
        .then((saved) => {
          if (stateVersion !== startVersion) return;
          const loaded = normalizeConversations(saved);
          if (!loaded.length) return;
          conversations = loaded;
          activeId = conversations[0].id;
          closeRenameRow();
          renderConversationOptions();
          renderMessages();
        })
        .catch(() => {
          // Keep the fresh in-memory conversation when loading fails.
        });
    } catch {
      // Keep the fresh in-memory conversation when loading throws synchronously.
    }
  }

  /** Tear down listeners and abort any in-flight stream. */
  function destroy() {
    const stream = activeStream;
    if (stream && !stream.settled) {
      stream.cancelledByNavigation = true;
      cleanupStream(stream);
      removeStreamBubble(stream);
      stream.settled = true;
      activeStream = null;
      if (typeof deps.streamCancel === 'function') {
        try {
          const result = deps.streamCancel({ requestId: stream.requestId });
          if (result && typeof result.catch === 'function') result.catch(() => {});
        } catch {
          // Teardown cancellation is best-effort.
        }
      }
      if (typeof stream.resolveRaw === 'function') stream.resolveRaw({ type: 'cancelled' });
    } else if (activeStream) {
      cleanupStream(activeStream);
      activeStream = null;
    }
    activeRequestSeq = 0;
    busy = false;
    pendingConversationId = null;
    removeBusy();
    updateStopButton();
    if (panel.parentNode) panel.remove();
  }

  return { updateStatus, renderBadge, destroy };
}

module.exports = { renderChatPanel, NEW_CHAT_OPTION };

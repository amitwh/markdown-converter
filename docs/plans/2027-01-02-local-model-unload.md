# 2027-01-02 — Local GGUF model unload fix

## Problem

Reported: "the app does not unload the local model from system, the unload model
button does not work."

Two distinct defects were reproduced with node-llama-cpp 3.22.5:

1. **Native memory is not returned to the OS.** `LocalLlama.unloadModel()` disposes
   `LlamaEmbeddingContext` / `LlamaContext` / `LlamaModel` / `Llama` in-process and
   reports `loaded: false` (the GGUF mmap is unmapped), but the Electron/Nodes
   process keeps ~120–310 MB resident after unload (glibc/CRT arenas from libuv
   worker threads, loaded GPU backend libraries and driver pools, CUDA/Vulkan
   backend globals that node-llama-cpp's native addon never re-initialises after
   the first `addonDispose`). Repeated load/unload cycles keep growing RSS
   (+60 MB, +28 MB, …). The model is therefore never truly "unloaded from the
   system" until the app exits.
2. **The AI Assistant Settings modal keeps claiming the model is loaded after
   Unload.** The click handler invokes `local-llama:unload` and sets the status
   text, but never refreshes `localStatusCache`, so the usage summary still reads
   "Local GGUF: loaded (cuda/vulkan) · …" — the button looks like it did nothing.

Additional robustness gaps found while probing:

- Disposal is serialised inside one process; a rejected or wedged native
  `dispose()` (e.g. after an aborted generation) would make `unloadModel()`
  reject or hang forever with `safeDispose` swallowing the error.
- `unloadModel()` during an in-flight generation disposes the context underneath
  the running prompt; the generation later overwrites `status.error` with
  `Object is disposed` after unload already cleared it.
- On Windows the CUDA probe (`probeCudaBackend`) disposes a temporary `Llama`
  instance, permanently setting the native addon's module-global
  `backendDisposed = true`; the real model's `addonDispose()` then returns early
  without calling `llama_backend_free()`.

## Approach

Run the built-in Local GGUF engine in a dedicated child process and **terminate
that process on Unload**. Process exit is the only mechanism that reliably
returns all native RAM/VRAM, unloads GPU backend libraries and resets native
module globals. The existing pure `LocalLlama` manager stays untouched as the
in-worker engine (plus targeted hardening).

### Files

- `src/main/LocalLlamaWorker.js` (new) — child entry hosting
  `createLocalLlamaManager()`; serves `status`, `getConfig`, `saveConfig`,
  `checkAvailability`, `detectGpu`, `loadModel`, `generate` (streaming `token`
  messages + `abort`), `embed`. Supports both Electron `utilityProcess`
  (`process.parentPort`) and `child_process.fork` (`process.send`) transports.
- `src/main/LocalLlamaHost.js` (new) — main-process client exposing the same
  interface as the manager (`getConfig`, `saveConfig`, `checkAvailability`,
  `detectGpu`, `getStatus`, `loadModel`, `unloadModel`, `generate`, `embed`,
  `dispose`). Spawns the worker lazily, caches status/config synchronously,
  streams tokens, forwards aborts, rejects pending requests on worker exit, and
  on `unloadModel()` kills the worker (no graceful request needed) and resets
  status.
- `src/main/LocalLlama.js` — harden generation/unload coordination: track active
  generations with an internal AbortController, abort them on `unloadModel()`
  and wait bounded for them to settle before disposing; bounded disposal
  (`disposeTimeoutMs` option, default 15000) so a wedged native promise cannot
  hang unload/load; clear `error` after disposal completes.
- `src/main.js` — construct `LocalLlamaHost.createLocalLlamaHost({ store, fsImpl: fs,
  appVersion })` under the existing `localLlamaManager` variable name; kill the
  worker on `before-quit`.
- `src/plugins/built-in/ai-assistant/index.js` — after a successful
  `local-llama:unload`, update `localStatusCache` from `result.status` (or mark
  `loaded: false`) and call `updateUsageSummary()`.
- `src/renderer/local-models-dialog.js` — already re-renders from `result.status`;
  no change expected.
- Rebuild `src/renderer/app.bundle.js` (`npm run build:renderer`).
- Tests: `tests/main/LocalLlamaHost.test.js` (new, injected fake worker),
  `tests/main/LocalLlama.test.js` (abort-on-unload, dispose timeout, clear
  error), `tests/ai-assistant-plugin.test.js` (usage summary updates after
  unload).

### Verification

- `npx jest tests/main/LocalLlama.test.js tests/main/LocalLlamaHost.test.js
  tests/ai-assistant-plugin.test.js tests/local-models-dialog.test.js`
- Standalone Node integration check against real node-llama-cpp 3.22.5 with
  `stories15M-q4_0.gguf` and `Qwen2.5-0.5B-Instruct-Q4_K_M.gguf`: host →
  worker `loadModel` → `generate` (streamed tokens) → `unloadModel()` → worker
  process gone, RSS of parent back near baseline, reload succeeds in a fresh
  process.
- `npm run lint`, `npm test`.

/** Loading, readiness and cleanup of the audio context, worklet module and worker. */
import type { CaptureAssets } from "./contracts.js";
import { deferred, type Deferred } from "./deferred.js";
import { IsonError, toIsonError } from "./errors.js";
import { isWorkerToOwner, sampleRate } from "./protocol.js";
import { isValidContextRate, validateAssets } from "./settings.js";

/** Live resources owned by one prepared or running capture. */
export interface CaptureResources {
  readonly context: AudioContext;
  readonly worker: Worker;
  readonly ready: Promise<void>;
  readonly deviceRate: boolean;
  isClosed(): boolean;
  close(): void;
}

interface ContextBundle {
  readonly context: AudioContext;
  readonly deviceRate: boolean;
}

function openContext(rate: number | "device"): AudioContext {
  if (rate !== "device" && !isValidContextRate(rate)) {
    throw new IsonError("INVALID_OPTIONS", "Ison contextRate must be an integer between 8000 and 192000 Hz", {
      stage: "resources",
    });
  }
  const context = new AudioContext(rate === "device" ? undefined : { sampleRate: rate });
  if (!isValidContextRate(context.sampleRate)) {
    void context.close().catch(() => undefined);
    throw new IsonError("UNSUPPORTED_CONTEXT_RATE", "Ison received an unsupported audio context sample rate", {
      stage: "resources",
    });
  }
  return context;
}

function openContextWithFallback(options: CaptureAssets, allowDeviceFallback: boolean): ContextBundle {
  let deviceRate = options.contextRate === "device" || !allowDeviceFallback;
  try {
    return { context: openContext(deviceRate ? "device" : (options.contextRate ?? sampleRate)), deviceRate };
  } catch (error) {
    if (options.contextRate !== undefined || deviceRate) {
      throw toIsonError(error, "UNSUPPORTED_CONTEXT_RATE", "resources");
    }
    deviceRate = true;
    return { context: openContext("device"), deviceRate };
  }
}

function requireWorklet(context: AudioContext): void {
  if (context.audioWorklet) {
    return;
  }
  void context.close().catch(() => undefined);
  throw new IsonError("WORKLET_UNAVAILABLE", "Ison requires AudioWorklet in a secure context", { stage: "resources" });
}

interface ResourceState {
  readonly context: AudioContext;
  readonly loaded: Deferred;
  worker: Worker | undefined;
  closed: boolean;
}

function closeResources(state: ResourceState): void {
  if (state.closed) return;
  state.closed = true;
  state.loaded.reject(new IsonError("RESOURCES_CLOSED", "Ison capture resources closed", { stage: "resources" }));
  state.worker?.terminate();
  void state.context.close().catch(() => undefined);
}

function createWorker(options: CaptureAssets): Worker {
  if (options.workerUrl) return new Worker(options.workerUrl, { type: "module" });
  return new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
}

function wireResources(state: ResourceState, options: CaptureAssets): { ready: Promise<void> } {
  const worklet = state.context.audioWorklet.addModule(
    String(options.workletUrl ?? new URL("./worklet.js", import.meta.url)),
  );
  const loaded = state.loaded;
  const ready = Promise.all([worklet, loaded.promise]).then(() => undefined);
  void ready.catch(() => closeResources(state));
  const worker = createWorker(options);
  state.worker = worker;
  worker.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (!isWorkerToOwner(data)) return;
    if (data === "loaded") loaded.resolve();
  };
  worker.onerror = () => {
    loaded.reject(new IsonError("WORKER_LOAD_FAILED", "Ison Worker failed to load", { stage: "resources" }));
  };
  worker.postMessage({ type: "prepare" });
  return { ready };
}

/** Loads the audio graph and worker before a user gesture asks to start. */
export function loadCaptureResources(options: CaptureAssets = {}): CaptureResources {
  validateAssets(options);
  const bundle = openContextWithFallback(options, true);
  requireWorklet(bundle.context);
  const state: ResourceState = { context: bundle.context, loaded: deferred(), worker: undefined, closed: false };
  try {
    const { ready } = wireResources(state, options);
    const worker = state.worker;
    if (!worker) throw new IsonError("WORKER_LOAD_FAILED", "Ison Worker failed to load", { stage: "resources" });
    return {
      context: bundle.context,
      worker,
      ready,
      deviceRate: bundle.deviceRate,
      isClosed: () => state.closed,
      close: () => closeResources(state),
    };
  } catch (error) {
    closeResources(state);
    throw toIsonError(error, "WORKER_LOAD_FAILED", "resources");
  }
}

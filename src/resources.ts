/** Loading, readiness and cleanup of the audio context, worklet module and worker. */
import type { CaptureAssets } from "./contracts.js";
import { deferred, type Deferred } from "./deferred.js";
import { IsonError, toIsonError } from "./errors.js";
import { isWorkerToOwner, sampleRate } from "./protocol.js";
import { isValidContextRate, validateAssets } from "./settings.js";

/** An audio context with the worklet module loading in it. */
export interface OpenedContext {
  readonly context: AudioContext;
  readonly ready: Promise<void>;
}

/** Live resources owned by one prepared or running capture. */
export interface CaptureResources {
  /** The current audio context. */
  readonly context: AudioContext;
  readonly worker: Worker;
  /** The worker and the current context's worklet module have loaded. */
  readonly ready: Promise<void>;
  /** True when the context's rate was chosen, so no other rate is worth a retry. */
  readonly deviceRate: boolean;
  isClosed(): boolean;
  close(): void;
  /** Opens another context at `rate` with the worklet module; the current one stays until `adopt`. */
  openContext(rate: number): OpenedContext;
  /** Makes an opened context the current one and closes the one before. */
  adopt(opened: OpenedContext): void;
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
  context: AudioContext;
  worklet: Promise<unknown>;
  deviceRate: boolean;
  readonly loaded: Deferred;
  readonly opened: Set<AudioContext>;
  readonly workletUrl: string | undefined;
  worker: Worker | undefined;
  closed: boolean;
}

/**
 * Loads the worklet module into `context`. The default URL is written out inside the call, so bundlers (Vite, webpack
 * 5) find the file and emit it; the file has no imports, so it loads wherever it is emitted.
 */
function addWorklet(context: AudioContext, workletUrl: string | undefined): Promise<void> {
  const loading =
    workletUrl === undefined
      ? context.audioWorklet.addModule(new URL("./assets/ison-worklet.js", import.meta.url))
      : context.audioWorklet.addModule(workletUrl);
  return Promise.resolve(loading).then(() => undefined);
}

function closeContext(context: AudioContext): void {
  try {
    void Promise.resolve(context.close()).catch(() => undefined);
  } catch {
    return;
  }
}

function closeResources(state: ResourceState): void {
  if (state.closed) return;
  state.closed = true;
  state.loaded.reject(new IsonError("RESOURCES_CLOSED", "Ison capture resources closed", { stage: "resources" }));
  state.worker?.terminate();
  closeContext(state.context);
  for (const context of state.opened) closeContext(context);
  state.opened.clear();
}

function openExtra(state: ResourceState, rate: number): OpenedContext {
  if (state.closed) throw new IsonError("RESOURCES_CLOSED", "Ison capture resources closed", { stage: "resources" });
  const context = openContext(rate);
  requireWorklet(context);
  state.opened.add(context);
  let worklet: Promise<void>;
  try {
    worklet = addWorklet(context, state.workletUrl);
  } catch (error) {
    worklet = Promise.reject(toIsonError(error, "WORKLET_LOAD_FAILED", "resources"));
  }
  void worklet.catch(() => undefined);
  return { context, ready: Promise.all([worklet, state.loaded.promise]).then(() => undefined) };
}

function adoptContext(state: ResourceState, opened: OpenedContext): void {
  if (opened.context === state.context) return;
  state.opened.delete(opened.context);
  closeContext(state.context);
  state.context = opened.context;
  state.worklet = opened.ready;
  state.deviceRate = true;
}

/** The default URL is written out inside `new Worker`, where Vite and webpack 5 look for a worker to bundle. */
function createWorker(options: CaptureAssets): Worker {
  if (options.workerUrl) return new Worker(options.workerUrl, { type: "module" });
  return new Worker(new URL("./assets/ison-worker.js", import.meta.url), { type: "module" });
}

function wireResources(state: ResourceState, options: CaptureAssets): void {
  const worklet = addWorklet(state.context, state.workletUrl);
  state.worklet = worklet;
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
}

function resourcesOf(state: ResourceState, worker: Worker): CaptureResources {
  return {
    get context() {
      return state.context;
    },
    worker,
    get ready() {
      return Promise.all([state.worklet, state.loaded.promise]).then(() => undefined);
    },
    get deviceRate() {
      return state.deviceRate;
    },
    isClosed: () => state.closed,
    close: () => closeResources(state),
    openContext: (rate) => openExtra(state, rate),
    adopt: (opened) => adoptContext(state, opened),
  };
}

/** Loads the audio graph and worker before a user gesture asks to start. */
export function loadCaptureResources(options: CaptureAssets = {}): CaptureResources {
  validateAssets(options);
  const bundle = openContextWithFallback(options, true);
  requireWorklet(bundle.context);
  const state: ResourceState = {
    context: bundle.context,
    worklet: Promise.resolve(),
    deviceRate: bundle.deviceRate,
    loaded: deferred(),
    opened: new Set(),
    workletUrl: options.workletUrl === undefined ? undefined : String(options.workletUrl),
    worker: undefined,
    closed: false,
  };
  try {
    wireResources(state, options);
    const worker = state.worker;
    if (!worker) throw new IsonError("WORKER_LOAD_FAILED", "Ison Worker failed to load", { stage: "resources" });
    return resourcesOf(state, worker);
  } catch (error) {
    closeResources(state);
    throw toIsonError(error, "WORKER_LOAD_FAILED", "resources");
  }
}

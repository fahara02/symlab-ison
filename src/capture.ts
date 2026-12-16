/** Public capture entry points: prepare before a gesture, or start immediately. */
import type {
  CaptureAssets,
  CaptureOptions,
  CaptureSession,
  CaptureSinkOptions,
  PreparedCapture,
} from "./contracts.js";
import { IsonError, toIsonError } from "./errors.js";
import { loadCaptureResources, type CaptureResources } from "./resources.js";
import { startSession } from "./session.js";

interface PreparedState {
  readonly options: CaptureAssets;
  resources: CaptureResources | undefined;
  loadFailure: Error | undefined;
  available: boolean;
}

async function startPrepared(
  state: PreparedState,
  track: MediaStreamTrack,
  sinkOptions: CaptureSinkOptions,
): Promise<CaptureSession> {
  if (!state.available) {
    throw new IsonError("PREPARED_USED", "Ison prepared capture has already been used or disposed", {
      stage: "prepare",
    });
  }
  state.available = false;
  const resources = state.resources;
  if (!resources) {
    throw (
      state.loadFailure ??
      new IsonError("WORKLET_LOAD_FAILED", "Ison prepared capture failed to load", { stage: "prepare" })
    );
  }
  // A failed load already closed the graph; surface the load error instead of
  // letting the device-rate fallback silently reload fresh assets.
  if (resources.isClosed()) {
    throw (
      state.loadFailure ??
      new IsonError("WORKLET_LOAD_FAILED", "Ison prepared capture failed to load", { stage: "prepare" })
    );
  }
  try {
    return await startSession(track, { ...state.options, ...sinkOptions } as CaptureOptions, resources);
  } catch (error) {
    resources.close();
    throw error;
  }
}

/** Loads the modules before Start. This does not request or connect a track. */
export function prepareCapture(options: CaptureAssets = {}): PreparedCapture {
  const state: PreparedState = { options, resources: undefined, loadFailure: undefined, available: true };
  try {
    state.resources = loadCaptureResources(options);
  } catch (error) {
    state.loadFailure = toIsonError(error, "WORKLET_LOAD_FAILED", "prepare");
  }
  let ready: Promise<void>;
  if (state.resources) {
    const sourceReady = state.resources.ready;
    ready = sourceReady.catch((error: unknown) => {
      state.loadFailure = toIsonError(error, "WORKLET_LOAD_FAILED", "prepare");
      throw state.loadFailure;
    });
  } else {
    ready = Promise.reject(
      state.loadFailure ??
        new IsonError("WORKLET_LOAD_FAILED", "Ison prepared capture failed to load", { stage: "prepare" }),
    );
  }
  void ready.catch(() => undefined);
  return {
    ready,
    start: (track, sinkOptions) => startPrepared(state, track, sinkOptions),
    dispose: () => {
      if (!state.available) return;
      state.available = false;
      state.resources?.close();
    },
  };
}

/** Start from a user gesture. The caller owns and releases the supplied track. */
export function startCapture(track: MediaStreamTrack, options: CaptureOptions): Promise<CaptureSession> {
  return startSession(track, options);
}

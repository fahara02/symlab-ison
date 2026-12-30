/** Starting a capture's audio: checking the track, choosing the context's rate and connecting the source. */
import type { CaptureOptions } from "./contracts.js";
import { IsonError, toIsonError } from "./errors.js";
import { loadCaptureResources, type CaptureResources } from "./resources.js";
import type { Tap } from "./tap.js";
import { trackRate } from "./track-info.js";

/** Resources and the source connected in their context. */
export interface SourceConnection {
  readonly resources: CaptureResources;
  readonly source: MediaStreamAudioSourceNode;
}

/** Refuses anything but a live audio track. */
export function validateTrack(track: MediaStreamTrack, stage = "start"): void {
  let live = false;
  try {
    live = track.kind === "audio" && track.readyState === "live";
  } catch (error) {
    throw new IsonError("INVALID_TRACK", "Ison requires a live audio track", { cause: error, stage });
  }
  if (!live) throw new IsonError("INVALID_TRACK", "Ison requires a live audio track", { stage });
}

/**
 * Resources whose context runs at the track's own rate when the track says what it is, so the browser converts
 * nothing and Ison's fixed filter does all the resampling. Without a rate, the 16 kHz context of before.
 */
export function resourcesFor(
  track: MediaStreamTrack,
  options: CaptureOptions,
  prepared: CaptureResources | undefined,
): CaptureResources {
  const rate = options.contextRate === undefined ? trackRate(track) : undefined;
  if (rate === undefined) return prepared ?? loadCaptureResources(options);
  if (!prepared) {
    try {
      return loadCaptureResources({ ...options, contextRate: rate });
    } catch {
      return loadCaptureResources(options);
    }
  }
  if (prepared.context.sampleRate !== rate) {
    try {
      prepared.adopt(prepared.openContext(rate));
    } catch {
      // Keep the prepared context: the browser converts, as before.
    }
  }
  return prepared;
}

/** Connects the track, retrying once at the device rate when the browser refuses the chosen one. */
export function connectSource(
  track: MediaStreamTrack,
  options: CaptureOptions,
  first: CaptureResources,
): SourceConnection {
  let resources = first;
  try {
    return { resources, source: resources.context.createMediaStreamSource(new MediaStream([track])) };
  } catch (error) {
    const unusable = resources.isClosed();
    resources.close();
    if (options.contextRate !== undefined || resources.deviceRate || unusable) {
      throw toIsonError(error, "CAPTURE_FAILED", "source");
    }
    resources = loadCaptureResources({ ...options, contextRate: "device" });
    try {
      return { resources, source: resources.context.createMediaStreamSource(new MediaStream([track])) };
    } catch (fallbackError) {
      resources.close();
      throw toIsonError(fallbackError, "CAPTURE_FAILED", "source");
    }
  }
}

/** Runs one cleanup step; a failure there must not stop the next. */
export function runCleanup(action: () => void): void {
  try {
    action();
  } catch {
    return;
  }
}

/** Disconnects and closes a tap that is no longer the capture's. */
export function closeTap(tap: Pick<Tap, "source" | "node">): void {
  runCleanup(() => tap.source.disconnect());
  runCleanup(() => tap.node.disconnect());
  runCleanup(() => tap.node.port.close());
}

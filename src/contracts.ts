/** Public contracts for starting, preparing and draining a capture. */
import type { CaptureEventListener, ProcessingName } from "./protocol.js";

/** Asset locations and context rate settings. */
export interface CaptureAssets {
  /** Try a 16 kHz context by default. Use "device" to test explicit conversion. */
  readonly contextRate?: number | "device";
  /** URL of the compiled worklet module. */
  readonly workletUrl?: URL | string;
  /** URL of the compiled worker module. */
  readonly workerUrl?: URL | string;
}

/** Buffer and timing settings for one capture session. */
export interface CaptureSettings {
  /** Frame duration: 10 or 20 ms. Default: 20. */
  readonly frameMs?: 10 | 20;
  /** Sink buffer budget in milliseconds. Default: 300. */
  readonly bufferMs?: number;
  /** Startup and drain timeout in milliseconds. Default: 5000. */
  readonly timeoutMs?: number;
  /**
   * The encoding of frames. Default and only choice today: "pcm", 16 kHz PCM16. "opus" is reserved and not yet
   * available: it waits on a quality gate, and asking for it fails with `NOT_YET`.
   */
  readonly encoding?: "pcm" | "opus";
  /**
   * The voice processing your profile asked for. When the browser turns on one you set to false, a `processingForced`
   * mark says so. Default: read from the track's own constraints.
   */
  readonly processing?: Partial<Record<ProcessingName, boolean>>;
  /** Keep the screen awake while recording, where the browser allows it. Default: true. */
  readonly wakeLock?: boolean;
  /** Level, in dB below full scale, under which ten seconds of sound earn a `tooQuiet` hint. Default: -50. */
  readonly quietDb?: number;
  /** "stop" (the default) drains the capture when the track ends; "wait" keeps it open for `switchTrack`. */
  readonly whenTrackEnds?: "stop" | "wait";
}

/** Where a capture sends its events: a callback or a MessagePort. */
export type CaptureSinkOptions = CaptureSettings &
  (
    | { readonly onEvent: CaptureEventListener; readonly sink?: never }
    | { readonly sink: MessagePort; readonly onEvent?: never }
  );

/** All options for starting one capture session. */
export type CaptureOptions = CaptureAssets & CaptureSinkOptions;

/** A running capture session. */
export interface CaptureSession {
  /** The audio context sample rate, 16 kHz when the host accepted the native graph. */
  readonly contextRate: number;
  /** Settles on a successful drain or fatal error. */
  readonly done: Promise<void>;
  /** Stop capture, drain the tail frame and release resources. Idempotent. */
  stop(): Promise<void>;
  /**
   * Carries on from another live audio track, such as a new microphone. The old track's last sample ends a segment and
   * a `deviceChange` mark starts the next. You keep ownership of both tracks.
   */
  switchTrack(track: MediaStreamTrack): Promise<void>;
}

/** A prepared audio graph and worker that can be started once from a user gesture. */
export interface PreparedCapture {
  /** Both worklet and worker modules have loaded. */
  readonly ready: Promise<void>;
  /** Start using the prepared resources once. */
  start(track: MediaStreamTrack, options: CaptureSinkOptions): Promise<CaptureSession>;
  /** Release unused resources. Once started, the session owns them. */
  dispose(): void;
}

/** Typed errors for Ison's public API and internal boundaries. */

/** Stable codes for failures raised by Ison. */
export type IsonErrorCode =
  | "INVALID_OPTIONS"
  | "INVALID_TRACK"
  | "UNSUPPORTED_CONTEXT_RATE"
  | "WORKLET_UNAVAILABLE"
  | "WORKLET_LOAD_FAILED"
  | "WORKER_LOAD_FAILED"
  | "WORKER_FAILED"
  | "START_TIMEOUT"
  | "DRAIN_TIMEOUT"
  | "RESOURCES_CLOSED"
  | "PREPARED_USED"
  | "RESAMPLER_CLOSED"
  | "BUFFER_EXHAUSTED"
  | "INPUT_GAP"
  | "TRACK_ENDED"
  | "WORKLET_FAILED"
  | "SINK_FAILED"
  | "PROTOCOL"
  | "CAPTURE_FAILED";

/** Extra context attached to an IsonError. */
export interface IsonErrorDetails {
  /** The lifecycle stage where the error happened. */
  readonly stage?: string;
  /** The first affected sample offset, when known. */
  readonly sampleOffset?: number;
  /** The underlying error, if any. */
  readonly cause?: unknown;
}

const libraryErrors = new WeakSet<Error>();

/** An error raised by Ison with a stable code, a sentence, and optional context. */
export class IsonError extends Error {
  readonly code: IsonErrorCode;
  readonly stage: string | undefined;
  readonly sampleOffset: number | undefined;

  constructor(code: IsonErrorCode, message: string, details: IsonErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = "IsonError";
    this.code = code;
    this.stage = details.stage;
    this.sampleOffset = details.sampleOffset;
    libraryErrors.add(this);
  }
}

/** Tells an IsonError apart from an error thrown by a host or a caller. */
export function isIsonError(error: unknown): error is IsonError {
  return error instanceof Error && libraryErrors.has(error);
}

/** Wraps any thrown value as an IsonError, preserving IsonErrors and their messages. */
export function toIsonError(error: unknown, code: IsonErrorCode = "CAPTURE_FAILED", stage?: string): IsonError {
  if (isIsonError(error)) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new IsonError(code, message, { cause: error, stage });
}

/** Maps a worker/worklet text failure to a stable error code. */
export function codeFromMessage(message: string): IsonErrorCode {
  if (/buffer exhausted/i.test(message)) return "BUFFER_EXHAUSTED";
  if (/input sample gap/i.test(message)) return "INPUT_GAP";
  if (/resampler already flushed/i.test(message)) return "RESAMPLER_CLOSED";
  return "CAPTURE_FAILED";
}

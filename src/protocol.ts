/** Wire protocol types, constants and runtime guards for Ison's worklet, worker and sink ports. */

/** Output sample rate in Hz. */
export const sampleRate = 16_000;
/** Lowest accepted audio context sample rate. */
export const minContextRate = 8_000;
/** Highest accepted audio context sample rate. */
export const maxContextRate = 192_000;
/** Accepted frame durations in milliseconds. */
export const frameDurations = [10, 20] as const;
/** Default frame duration in milliseconds. */
export const defaultFrameMs = 20;
/** Default sink buffer in milliseconds. */
export const defaultBufferMs = 300;
/** Highest accepted sink buffer in milliseconds. */
export const maxBufferMs = 5_000;
/** Default startup and drain timeout in milliseconds. */
export const defaultTimeoutMs = 5_000;
/** Short grace for an external sink to receive a terminal fault event. */
export const sinkFaultGraceMs = 250;
/**
 * Protocol version exchanged in worker/worklet setup messages. Raise it whenever a message changes shape, so that a
 * worker or worklet left in a cache is refused at setup. 2: structured faults, context notices, `buffered`.
 */
export const protocolVersion = 2;

/** Audio context states reported to a sink. */
export type ContextState = "running" | "suspended" | "interrupted";

/** Structured failure shared by worker, sink and owner messages. */
export interface Fault {
  readonly code: string;
  readonly message: string;
  readonly sampleOffset: number;
}

/**
 * One captured PCM16 frame delivered to a sink.
 * Offsets count captured samples, so wall-clock time may pass between two neighbouring offsets while the context is paused.
 */
export interface PcmFrame {
  readonly type: "frame";
  readonly sequence: number;
  readonly sampleOffset: number;
  readonly samples: number;
  readonly partial: boolean;
  readonly pcm: ArrayBuffer;
  readonly firstSampleAtMs: number;
  readonly captureReadyAtMs: number;
  readonly workerAtMs: number;
  /** Frame buffers out of the pool when this frame was sent, this one included: 1 means the sink is keeping up. */
  readonly buffered: number;
}

/** Events delivered to a capture sink. */
export type CaptureEvent =
  | PcmFrame
  | { readonly type: "track"; readonly state: "muted" | "unmuted" | "ended" }
  | { readonly type: "context"; readonly state: ContextState }
  | { readonly type: "end"; readonly samples: number }
  | { readonly type: "error"; readonly code: string; readonly message: string; readonly sampleOffset: number };

/** Callback receiving capture events synchronously. */
export type CaptureEventListener = (event: CaptureEvent) => void;

/** Replies sent by a sink port back to the worker. */
export type SinkReply =
  | { readonly type: "recycle"; readonly buffer: ArrayBuffer }
  | { readonly type: "drained" }
  | { readonly type: "failed" }
  | { readonly type: "error"; readonly code: string; readonly message: string; readonly sampleOffset: number };

/** Messages sent from the worklet to the worker through the input port. */
export type InputMessage =
  | {
      readonly type: "input";
      readonly data: ArrayBuffer;
      readonly samples: number;
      readonly offset: number;
      readonly firstAtMs: number;
      readonly readyAtMs: number;
    }
  | { readonly type: "track"; readonly state: "muted" | "unmuted" | "ended" }
  | { readonly type: "stop" }
  | { readonly type: "error"; readonly code?: string; readonly message: string };

/** Setup message sent from the main thread to the worker. */
export interface WorkerSetup {
  readonly input: MessagePort;
  readonly output: MessagePort;
  readonly inputRate: number;
  readonly frameSamples: number;
  readonly outputSlots: number;
  readonly version?: number;
}

/** Setup message sent from the main thread to the worklet. */
export interface WorkletSetup {
  readonly input: MessagePort;
  readonly inputSamples: number;
  readonly inputSlots: number;
  readonly sampleRate?: number;
  readonly version?: number;
}

/** Messages sent from the worker back to the main thread. */
export type WorkerToOwner = "loaded" | "ready" | "drained" | { readonly error: Fault } | { readonly fault: Fault };

/** Messages sent from the worklet back to the main thread. */
export type WorkletToOwner = "ready" | { readonly error: Fault };

/** Context state notice sent from the owner to the worker. */
export interface OwnerContextMessage {
  readonly type: "context";
  readonly state: ContextState;
}

/** Tells an unknown value apart from a record. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasFunction(value: unknown, key: string): boolean {
  return isRecord(value) && typeof value[key] === "function";
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isPositiveNumber(value: unknown): value is number {
  return isNumber(value) && value > 0;
}

function isPositiveInteger(value: unknown): value is number {
  return isPositiveNumber(value) && Number.isSafeInteger(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return isNumber(value) && value >= 0 && Number.isSafeInteger(value);
}

function hasOptionalProtocolVersion(value: Record<string, unknown>): boolean {
  return value.version === undefined || value.version === protocolVersion;
}

function isMessagePortLike(value: unknown): value is MessagePort {
  return hasFunction(value, "postMessage");
}

/** Validates a structured failure payload. */
export function isFault(value: unknown): value is Fault {
  if (!isRecord(value)) return false;
  return (
    typeof value.code === "string" &&
    value.code.length > 0 &&
    typeof value.message === "string" &&
    isNonNegativeInteger(value.sampleOffset)
  );
}

/** Validates the worker preparation message. */
export function isPrepareMessage(value: unknown): boolean {
  return isRecord(value) && value.type === "prepare";
}

function hasWorkerPorts(value: Record<string, unknown>): boolean {
  return isMessagePortLike(value.input) && isMessagePortLike(value.output);
}

function hasWorkerSizes(value: Record<string, unknown>): boolean {
  return (
    isPositiveNumber(value.inputRate) && isPositiveInteger(value.frameSamples) && isPositiveInteger(value.outputSlots)
  );
}

/** Validates the worker setup message. */
export function isWorkerSetup(value: unknown): value is WorkerSetup {
  if (!isRecord(value)) return false;
  if (!hasWorkerPorts(value)) return false;
  if (!hasWorkerSizes(value)) return false;
  return hasOptionalProtocolVersion(value);
}

function hasWorkletSizes(value: Record<string, unknown>): boolean {
  if (!isPositiveInteger(value.inputSamples) || !isPositiveInteger(value.inputSlots)) return false;
  return value.sampleRate === undefined || isPositiveNumber(value.sampleRate);
}

/** Validates the worklet setup message. */
export function isWorkletSetup(value: unknown): value is WorkletSetup {
  if (!isRecord(value)) return false;
  if (!isMessagePortLike(value.input)) return false;
  if (!hasWorkletSizes(value)) return false;
  return hasOptionalProtocolVersion(value);
}

function isTrackState(value: unknown): value is "muted" | "unmuted" | "ended" {
  return value === "muted" || value === "unmuted" || value === "ended";
}

/** Tells an audio context state apart from unknown values. */
export function isContextState(value: unknown): value is ContextState {
  return value === "running" || value === "suspended" || value === "interrupted";
}

function isInputControl(value: Record<string, unknown>): boolean {
  if (value.type === "track") return isTrackState(value.state);
  if (value.type === "stop") return true;
  if (value.type === "error") {
    return typeof value.message === "string" && (value.code === undefined || typeof value.code === "string");
  }
  return false;
}

function hasInputBuffer(value: Record<string, unknown>): boolean {
  if (!(value.data instanceof ArrayBuffer)) return false;
  if (!isNonNegativeInteger(value.samples)) return false;
  return (value.samples as number) * 4 <= value.data.byteLength;
}

function hasInputTiming(value: Record<string, unknown>): boolean {
  return isPositiveNumber(value.offset) || value.offset === 0;
}

function isInputPayload(value: Record<string, unknown>): boolean {
  if (!hasInputBuffer(value) || !hasInputTiming(value)) return false;
  return isNumber(value.firstAtMs) && isNumber(value.readyAtMs);
}

/** Validates an input message arriving from the worklet. */
export function isInputMessage(value: unknown): value is InputMessage {
  if (!isRecord(value)) return false;
  if (isInputControl(value)) return true;
  if (value.type !== "input") return false;
  return isInputPayload(value);
}

/** Validates a reply arriving from a sink. */
export function isSinkReply(value: unknown): value is SinkReply {
  if (!isRecord(value)) return false;
  if (value.type === "recycle") return value.buffer instanceof ArrayBuffer;
  if (value.type === "error") return isFault(value);
  return value.type === "drained" || value.type === "failed";
}

function isFrameIntegers(value: Record<string, unknown>): boolean {
  return (
    Number.isSafeInteger(value.sequence) &&
    Number.isSafeInteger(value.sampleOffset) &&
    Number.isSafeInteger(value.samples) &&
    isNonNegativeInteger(value.buffered)
  );
}

function isFramePayload(value: Record<string, unknown>): boolean {
  return (
    typeof value.partial === "boolean" &&
    value.pcm instanceof ArrayBuffer &&
    isNumber(value.firstSampleAtMs) &&
    isNumber(value.captureReadyAtMs) &&
    isNumber(value.workerAtMs)
  );
}

function isFrameEvent(value: Record<string, unknown>): boolean {
  return isFrameIntegers(value) && isFramePayload(value);
}

/** Validates an event arriving at a sink. */
export function isCaptureEvent(value: unknown): value is CaptureEvent {
  if (!isRecord(value)) return false;
  if (value.type === "track") return isTrackState(value.state);
  if (value.type === "context") return isContextState(value.state);
  if (value.type === "end") return Number.isSafeInteger(value.samples);
  if (value.type === "error") return isFault(value);
  return value.type === "frame" && isFrameEvent(value);
}

/** Validates a context state notice arriving at the worker. */
export function isOwnerContextMessage(value: unknown): value is OwnerContextMessage {
  return isRecord(value) && value.type === "context" && isContextState(value.state);
}

/** Validates a message arriving from the worker. */
export function isWorkerToOwner(value: unknown): value is WorkerToOwner {
  if (value === "loaded" || value === "ready" || value === "drained") return true;
  if (!isRecord(value)) return false;
  if ("error" in value) return isFault(value.error);
  return "fault" in value && isFault(value.fault);
}

/** Validates a message arriving from the worklet. */
export function isWorkletToOwner(value: unknown): value is WorkletToOwner {
  if (value === "ready") return true;
  return isRecord(value) && "error" in value && isFault(value.error);
}

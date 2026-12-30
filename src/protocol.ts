/** Wire protocol types, constants and runtime guards for Ison's worklet, worker and sink ports. */
import {
  isResolvedSankshep,
  isSankshepMarkBody,
  isSankshepPart,
  isSankshepRequest,
  type SankshepMark,
  type SankshepPart,
  type SankshepRequest,
  type SankshepSettings,
} from "./sankshep.js";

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
 * 3: resampling in the worklet, marks, segments, track switches. 4: frames say their `codec`, the `sankshep` mark,
 * and the Sankshep `encode` request and `encoded` answer on the sink port.
 */
export const protocolVersion = 4;
/** Output samples in one worklet buffer when the worklet resamples: 5 ms at 16 kHz. */
export const resampledInputSamples = 80;
/** Default level under which a long stretch is too quiet, in dB below full scale. */
export const defaultQuietDb = -50;

/** Audio context states reported to a sink. */
export type ContextState = "running" | "suspended" | "interrupted";

/** Why the microphone went away: the track was muted or ended, its device vanished, or the system took the audio. */
export type MicLostWhy = "muted" | "ended" | "deviceLost" | "suspended" | "interrupted";
/** The three kinds of browser voice processing a track may have. */
export type ProcessingName = "echoCancellation" | "noiseSuppression" | "autoGainControl";
/** Advice for the person recording. A hint never cuts the sound. */
export type HintKind = "clipping" | "tooQuiet" | "noWakeLock";
/** Why samples are missing: render quanta never reached the worklet, or the audio clock fell behind real time. */
export type GapWhy = "dropped" | "drift";

/** Which input device a track reads, as far as the browser says. Empty strings when it does not. */
export interface DeviceRef {
  readonly deviceId: string;
  readonly groupId: string;
  readonly label: string;
}

/** What `getSettings()` says about a track's voice processing; null when the browser does not say. */
export interface ProcessingReport {
  readonly echoCancellation: boolean | null;
  readonly noiseSuppression: boolean | null;
  readonly autoGainControl: boolean | null;
}

/** The input device changed. A new segment starts at `atSample`; the frame before it may be short. */
export interface DeviceChangeMark {
  readonly type: "deviceChange";
  readonly atSample: number;
  readonly segment: number;
  readonly from: DeviceRef;
  readonly to: DeviceRef;
  /** The new device's sample rate, in Hz (0 when the browser does not say). */
  readonly sampleRate: number;
}

/** The microphone went away. A new segment starts at `atSample`. */
export interface MicLostMark {
  readonly type: "micLost";
  readonly atSample: number;
  readonly segment: number;
  readonly why: MicLostWhy;
}

/** About `samples` samples (at 16 kHz) are missing before `atSample`. Nothing was padded. A new segment starts here. */
export interface GapMark {
  readonly type: "gap";
  readonly atSample: number;
  readonly segment: number;
  readonly samples: number;
  readonly why: GapWhy;
}

/** A track's voice processing, as the browser reports it, at the start and after each device change. */
export interface ProcessingMark extends ProcessingReport {
  readonly type: "processing";
  readonly atSample: number;
}

/** The browser turned on processing the profile asked to be off. */
export interface ProcessingForcedMark {
  readonly type: "processingForced";
  readonly atSample: number;
  readonly which: ProcessingName;
}

/** A hint for the person recording: clipping, too quiet, or the screen may sleep. */
export interface HintMark {
  readonly type: "hint";
  readonly atSample: number;
  readonly kind: HintKind;
}

/** Marks: typed events placed at a sample position. Those that start a segment carry its number. */
export type CaptureMark =
  DeviceChangeMark | MicLostMark | GapMark | ProcessingMark | ProcessingForcedMark | HintMark | SankshepMark;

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
  /** The segment this frame belongs to: 0 at the start, one more at each device change, mic loss or gap. */
  readonly segment: number;
  /** The frame's encoding: always "pcm" (Ison 1.5 on; absent before). Sankshep parts come as `encoded` events. */
  readonly codec?: "pcm";
}

/** Events delivered to a capture sink. */
export type CaptureEvent =
  | PcmFrame
  | { readonly type: "track"; readonly state: "muted" | "unmuted" | "ended" }
  | { readonly type: "context"; readonly state: ContextState }
  | { readonly type: "end"; readonly samples: number }
  | { readonly type: "error"; readonly code: string; readonly message: string; readonly sampleOffset: number }
  | SankshepPart
  | CaptureMark;

/** Callback receiving capture events synchronously. */
export type CaptureEventListener = (event: CaptureEvent) => void;

/** Replies sent by a sink port back to the worker. */
export type SinkReply =
  | { readonly type: "recycle"; readonly buffer: ArrayBuffer }
  | { readonly type: "drained" }
  | { readonly type: "failed" }
  | SankshepRequest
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
  | { readonly type: "mark"; readonly at: number; readonly mark: WorkletMark }
  | { readonly type: "stop" }
  /** The worklet's last message before a new one takes over the input. */
  | { readonly type: "handOver" }
  | { readonly type: "error"; readonly code?: string; readonly message: string };

/** A mark the worklet places; `at` counts the 16 kHz samples this worklet has produced. */
export type WorkletMark =
  | { readonly type: "micLost"; readonly why: MicLostWhy }
  | { readonly type: "gap"; readonly samples: number; readonly why: GapWhy }
  | { readonly type: "hint"; readonly kind: "clipping" | "tooQuiet" };

/** Setup message sent from the main thread to the worker. */
export interface WorkerSetup {
  readonly input: MessagePort;
  readonly output: MessagePort;
  readonly inputRate: number;
  readonly frameSamples: number;
  readonly outputSlots: number;
  readonly version?: number;
  /** Sankshep is asked for, at this bitrate. Absent: off. */
  readonly sankshep?: Required<SankshepSettings>;
}

/** Setup message sent from the main thread to the worklet. */
export interface WorkletSetup {
  readonly input: MessagePort;
  readonly inputSamples: number;
  readonly inputSlots: number;
  readonly sampleRate?: number;
  readonly version?: number;
  /** Level under which a long stretch is too quiet, in dB below full scale. */
  readonly quietDb?: number;
}

/** Messages sent from the worker back to the main thread. */
export type WorkerToOwner =
  "loaded" | "ready" | "drained" | "switched" | { readonly error: Fault } | { readonly fault: Fault };

/** Messages sent from the worklet back to the main thread. */
export type WorkletToOwner = "ready" | { readonly error: Fault };

/** Context state notice sent from the owner to the worker. */
export interface OwnerContextMessage {
  readonly type: "context";
  readonly state: ContextState;
}

/** A mark the owner hands the worker to place at the current sample. */
export type OwnerNote =
  | Omit<ProcessingMark, "atSample">
  | Omit<ProcessingForcedMark, "atSample">
  | { readonly type: "hint"; readonly kind: "noWakeLock" };

/** Note sent from the owner to the worker. */
export interface OwnerNoteMessage {
  readonly type: "note";
  readonly note: OwnerNote;
}

/** Tells the worker that a new worklet will take over the input at the end of the current one. */
export interface OwnerSwitchMessage {
  readonly type: "switch";
  readonly input: MessagePort;
  readonly from: DeviceRef;
  readonly to: DeviceRef;
  readonly sampleRate: number;
  readonly processing: ProcessingReport;
  readonly forced: readonly ProcessingName[];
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
  if (value.sankshep !== undefined && !isResolvedSankshep(value.sankshep)) return false;
  return hasOptionalProtocolVersion(value);
}

function hasWorkletSizes(value: Record<string, unknown>): boolean {
  if (!isPositiveInteger(value.inputSamples) || !isPositiveInteger(value.inputSlots)) return false;
  if (value.quietDb !== undefined && !isNumber(value.quietDb)) return false;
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

/** Tells a mic-loss reason apart from unknown values. */
export function isMicLostWhy(value: unknown): value is MicLostWhy {
  return (
    value === "muted" || value === "ended" || value === "deviceLost" || value === "suspended" || value === "interrupted"
  );
}

/** Tells a processing name apart from unknown values. */
export function isProcessingName(value: unknown): value is ProcessingName {
  return value === "echoCancellation" || value === "noiseSuppression" || value === "autoGainControl";
}

function isHintKind(value: unknown): value is HintKind {
  return value === "clipping" || value === "tooQuiet" || value === "noWakeLock";
}

function isGapWhy(value: unknown): value is GapWhy {
  return value === "dropped" || value === "drift";
}

function isDeviceRef(value: unknown): value is DeviceRef {
  if (!isRecord(value)) return false;
  return typeof value.deviceId === "string" && typeof value.groupId === "string" && typeof value.label === "string";
}

function isFlag(value: unknown): value is boolean | null {
  return value === null || typeof value === "boolean";
}

function isProcessingReport(value: Record<string, unknown>): boolean {
  return isFlag(value.echoCancellation) && isFlag(value.noiseSuppression) && isFlag(value.autoGainControl);
}

function isWorkletMark(value: unknown): value is WorkletMark {
  if (!isRecord(value)) return false;
  if (value.type === "micLost") return isMicLostWhy(value.why);
  if (value.type === "gap") return isPositiveInteger(value.samples) && isGapWhy(value.why);
  return value.type === "hint" && (value.kind === "clipping" || value.kind === "tooQuiet");
}

function isInputError(value: Record<string, unknown>): boolean {
  return typeof value.message === "string" && (value.code === undefined || typeof value.code === "string");
}

function isInputControl(value: Record<string, unknown>): boolean {
  if (value.type === "track") return isTrackState(value.state);
  if (value.type === "mark") return isNonNegativeInteger(value.at) && isWorkletMark(value.mark);
  if (value.type === "stop" || value.type === "handOver") return true;
  return value.type === "error" && isInputError(value);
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
  if (value.type === "encode") return isSankshepRequest(value);
  return value.type === "drained" || value.type === "failed";
}

function isFrameIntegers(value: Record<string, unknown>): boolean {
  return (
    Number.isSafeInteger(value.sequence) &&
    Number.isSafeInteger(value.sampleOffset) &&
    Number.isSafeInteger(value.samples) &&
    isNonNegativeInteger(value.buffered) &&
    (value.segment === undefined || isNonNegativeInteger(value.segment)) &&
    (value.codec === undefined || value.codec === "pcm")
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

function isSegmentMark(value: Record<string, unknown>): boolean {
  if (!isNonNegativeInteger(value.segment)) return false;
  if (value.type === "micLost") return isMicLostWhy(value.why);
  if (value.type === "gap") return isPositiveInteger(value.samples) && isGapWhy(value.why);
  if (value.type !== "deviceChange") return false;
  return isDeviceRef(value.from) && isDeviceRef(value.to) && isNonNegativeInteger(value.sampleRate);
}

function isPlainMark(value: Record<string, unknown>): boolean {
  if (value.type === "processing") return isProcessingReport(value);
  if (value.type === "processingForced") return isProcessingName(value.which);
  if (value.type === "sankshep") return isSankshepMarkBody(value);
  return value.type === "hint" && isHintKind(value.kind);
}

/** Validates a mark: a typed event at a sample position. */
export function isCaptureMark(value: unknown): value is CaptureMark {
  if (!isRecord(value) || !isNonNegativeInteger(value.atSample)) return false;
  return isPlainMark(value) || isSegmentMark(value);
}

/** Validates an event arriving at a sink. */
export function isCaptureEvent(value: unknown): value is CaptureEvent {
  if (!isRecord(value)) return false;
  if (isCaptureMark(value)) return true;
  return isStateEvent(value) || isDataEvent(value);
}

function isStateEvent(value: Record<string, unknown>): boolean {
  if (value.type === "track") return isTrackState(value.state);
  if (value.type === "context") return isContextState(value.state);
  return value.type === "end" && Number.isSafeInteger(value.samples);
}

function isDataEvent(value: Record<string, unknown>): boolean {
  if (value.type === "error") return isFault(value);
  if (value.type === "encoded") return isSankshepPart(value);
  return value.type === "frame" && isFrameEvent(value);
}

/** Validates a context state notice arriving at the worker. */
export function isOwnerContextMessage(value: unknown): value is OwnerContextMessage {
  return isRecord(value) && value.type === "context" && isContextState(value.state);
}

function isOwnerNote(value: unknown): value is OwnerNote {
  if (!isRecord(value)) return false;
  if (value.type === "processing") return isProcessingReport(value);
  if (value.type === "processingForced") return isProcessingName(value.which);
  return value.type === "hint" && value.kind === "noWakeLock";
}

/** Validates a note arriving at the worker. */
export function isOwnerNoteMessage(value: unknown): value is OwnerNoteMessage {
  return isRecord(value) && value.type === "note" && isOwnerNote(value.note);
}

function hasSwitchDevices(value: Record<string, unknown>): boolean {
  return isDeviceRef(value.from) && isDeviceRef(value.to) && isNonNegativeInteger(value.sampleRate);
}

function hasSwitchProcessing(value: Record<string, unknown>): boolean {
  if (!isRecord(value.processing) || !isProcessingReport(value.processing)) return false;
  return Array.isArray(value.forced) && value.forced.every(isProcessingName);
}

/** Validates a track switch arriving at the worker. */
export function isOwnerSwitchMessage(value: unknown): value is OwnerSwitchMessage {
  if (!isRecord(value) || value.type !== "switch" || !isMessagePortLike(value.input)) return false;
  return hasSwitchDevices(value) && hasSwitchProcessing(value);
}

/** Validates a message arriving from the worker. */
export function isWorkerToOwner(value: unknown): value is WorkerToOwner {
  if (value === "loaded" || value === "ready" || value === "drained" || value === "switched") return true;
  if (!isRecord(value)) return false;
  if ("error" in value) return isFault(value.error);
  return "fault" in value && isFault(value.fault);
}

/** Validates a message arriving from the worklet. */
export function isWorkletToOwner(value: unknown): value is WorkletToOwner {
  if (value === "ready") return true;
  return isRecord(value) && "error" in value && isFault(value.error);
}

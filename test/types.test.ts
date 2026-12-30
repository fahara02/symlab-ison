/** Compile-time contract checks for the published declarations. Run with `npm run typecheck`. */
import type {
  CaptureAssets,
  CaptureEvent,
  CaptureMark,
  CaptureOptions,
  CaptureSession,
  DeviceChangeMark,
  GapMark,
  IsonErrorCode,
  MicLostMark,
  PcmFrame,
  PreparedCapture,
  SankshepCodec,
  SankshepMark,
  SankshepPart,
  SankshepRequest,
  SankshepSettings,
  SankshepView,
} from "../dist/index.js";
import { chooseCodec, IsonError, requestSankshep, sampleRate } from "../dist/index.js";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

export type SampleRateIs16000 = Expect<Equal<typeof sampleRate, 16000>>;
export type PcmFrameHasPcm = Expect<Equal<PcmFrame["pcm"], ArrayBuffer>>;
export type PcmFrameHasBuffered = Expect<Equal<PcmFrame["buffered"], number>>;
export type CaptureEventHasFrame = Expect<Equal<Extract<CaptureEvent, { type: "frame" }>, PcmFrame>>;
export type CaptureEventHasContext = Expect<
  Equal<
    Extract<CaptureEvent, { type: "context" }>,
    { readonly type: "context"; readonly state: "running" | "suspended" | "interrupted" }
  >
>;
export type ErrorCodeIsTyped = Expect<Equal<IsonError["code"], IsonErrorCode>>;
export type AssetsContextRate = Expect<Equal<CaptureAssets["contextRate"], number | "device" | undefined>>;

const onEvent: CaptureOptions = {
  contextRate: "device",
  frameMs: 10,
  bufferMs: 500,
  timeoutMs: 2000,
  onEvent(event) {
    if (event.type === "frame") {
      const bytes: number = event.samples * 2;
      void bytes;
    }
  },
};
void onEvent;

declare const port: MessagePort;
const onPort: CaptureOptions = { sink: port, frameMs: 20 };
void onPort;

declare const session: CaptureSession;
const rate: number = session.contextRate;
const done: Promise<void> = session.done;
const stopped: Promise<void> = session.stop();
void rate;
void done;
void stopped;

declare const prepared: PreparedCapture;
const ready: Promise<void> = prepared.ready;
void ready;

const frame: PcmFrame = {
  type: "frame",
  sequence: 0,
  sampleOffset: 0,
  samples: 320,
  partial: false,
  pcm: new ArrayBuffer(640),
  firstSampleAtMs: 0,
  captureReadyAtMs: 0,
  workerAtMs: 0,
  buffered: 1,
  segment: 0,
};
// @ts-expect-error frame fields are readonly
frame.samples = 1;

// @ts-expect-error a sink and onEvent cannot both be provided
const bothSinks: CaptureOptions = { onEvent: () => undefined, sink: port };
void bothSinks;

// @ts-expect-error frameMs only accepts 10 or 20
const badFrameMs: CaptureOptions = { onEvent: () => undefined, frameMs: 15 };
void badFrameMs;

// @ts-expect-error one sink is required
const noSink: CaptureOptions = {};
void noSink;

new IsonError("INVALID_OPTIONS", "message", { stage: "options" });
// @ts-expect-error unknown error codes are rejected
new IsonError("NOPE", "message");

export type MarksAreEvents = Expect<Equal<Extract<CaptureEvent, CaptureMark>, CaptureMark>>;
export type DeviceChangeHasSample = Expect<Equal<DeviceChangeMark["atSample"], number>>;
export type MicLostWhyIsTyped = Expect<
  Equal<MicLostMark["why"], "muted" | "ended" | "deviceLost" | "suspended" | "interrupted">
>;
export type GapHasSamples = Expect<Equal<GapMark["samples"], number>>;
export type EncodingIsTheOldSpelling = Expect<Equal<CaptureOptions["encoding"], "pcm" | "opus" | undefined>>;
export type SankshepIsOptional = Expect<Equal<CaptureOptions["sankshep"], boolean | SankshepSettings | undefined>>;
export type SankshepPartsSayTheirCodec = Expect<Equal<SankshepPart["codec"], SankshepCodec>>;
export type SankshepMarkIsAMark = Expect<Equal<Extract<CaptureMark, { type: "sankshep" }>, SankshepMark>>;
const codec: SankshepCodec = chooseCodec({ linkWeak: false, backlogMs: 0 } satisfies SankshepView);
void codec;
const request: SankshepRequest = { type: "encode", id: 1, atSample: 0, codec: "pcm", samples: 320 };
void request;
void requestSankshep;

const marks: CaptureOptions = {
  onEvent(event) {
    if (event.type === "deviceChange") void [event.from.deviceId, event.to.label, event.sampleRate, event.segment];
    if (event.type === "micLost") void event.why;
    if (event.type === "gap") void event.samples;
    if (event.type === "processingForced") void event.which;
    if (event.type === "hint") void event.kind;
  },
  processing: { echoCancellation: false },
  quietDb: -45,
  wakeLock: false,
  whenTrackEnds: "wait",
};
void marks;
const switched: Promise<void> = session.switchTrack({} as MediaStreamTrack);
void switched;
new IsonError("NOT_YET", "Opus waits on a quality gate");
// @ts-expect-error processing names are checked
const badProcessing: CaptureOptions = { onEvent: () => undefined, processing: { reverb: false } };
void badProcessing;

/** Compile-time contract checks for the published declarations. Run with `npm run typecheck`. */
import type {
  CaptureAssets,
  CaptureEvent,
  CaptureOptions,
  CaptureSession,
  IsonErrorCode,
  PcmFrame,
  PreparedCapture,
} from "../dist/index.js";
import { IsonError, sampleRate } from "../dist/index.js";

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

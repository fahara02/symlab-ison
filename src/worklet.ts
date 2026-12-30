/**
 * AudioWorklet entry: converts render quanta to 16 kHz with Ison's fixed filter, watches the level and the audio
 * clock, and forwards pooled buffers to the worker. Each quantum does bounded work and allocates nothing, except the
 * message that hands a full buffer on.
 */
import {
  defaultQuietDb,
  isMicLostWhy,
  isRecord,
  isWorkletSetup,
  type InputMessage,
  type WorkletMark,
  type WorkletSetup,
  type WorkletToOwner,
} from "./protocol.js";
import { StreamingResampler } from "./resampler.js";
import { DriftWatch, hintClipping, hintTooQuiet, LevelWatch } from "./watch.js";

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;
declare const currentFrame: number;
declare const sampleRate: number;

/** A jump of the wall clock against the sample clock longer than this is a pause, not the jitter of rendering. */
const pauseMs = 250;
/** Ison's output rate. In this scope `sampleRate` is the audio context's. */
const targetRate = 16_000;
/** The render quantum the scratch buffer is first sized for. */
const quantum = 128;

type TrackState = "muted" | "unmuted" | "ended";

function isTrackState(value: unknown): value is TrackState {
  return value === "muted" || value === "unmuted" || value === "ended";
}

function readCurrentFrame(): number | undefined {
  if (typeof currentFrame !== "number" || !Number.isFinite(currentFrame)) return undefined;
  return currentFrame;
}

function readSampleRate(): number | undefined {
  if (typeof sampleRate !== "number" || !Number.isFinite(sampleRate)) return undefined;
  return sampleRate;
}

/** Converts, watches and buffers render quanta, and transfers 16 kHz buffers to the worker. */
class IsonTap extends AudioWorkletProcessor {
  private input?: MessagePort;
  private available: Float32Array<ArrayBuffer>[] = [];
  private active?: Float32Array<ArrayBuffer>;
  private filled = 0;
  /** 16 kHz samples sent to the worker. */
  private offset = 0;
  private firstAtMs = 0;
  private closed = false;
  private startedAtMs = 0;
  private anchorFrame = 0;
  private anchored = false;
  /** How far the sample clock was behind the wall clock at the last quantum. */
  private behindMs = 0;
  /** How far the wall clock has been set back since the start. */
  private clockErrorMs = 0;
  private stampedMs = 0;
  private renderedFrames = 0;
  private rate = targetRate;
  private ratio = 1;
  private lookahead = 0;
  private resampler: StreamingResampler | undefined;
  private scratch = new Float32Array(0);
  private level: LevelWatch | undefined;
  private drift: DriftWatch | undefined;
  /** Input samples taken so far. */
  private inputCount = 0;
  /** The context frame of input sample 0, for the block in hand. */
  private shift = 0;
  /** The context frame just after the block in hand. */
  private frameEnd = 0;

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<unknown>) => this.handleMessage(data);
  }

  private handleMessage(data: unknown): void {
    if (!this.input) {
      if (isWorkletSetup(data)) this.setup(data);
      else this.rejectSetup();
      return;
    }
    if (isRecord(data)) this.handleControl(data, this.input);
  }

  private handleControl(data: Record<string, unknown>, input: MessagePort): void {
    if (data.type === "track" && isTrackState(data.state)) {
      input.postMessage({ type: "track", state: data.state } satisfies InputMessage);
    } else if (data.type === "micLost" && isMicLostWhy(data.why)) {
      this.markCut({ type: "micLost", why: data.why }, this.timelineFrame());
    } else if (data.type === "stop" || data.type === "handOver") this.stop(data.type);
  }

  private rejectSetup(): void {
    const error = { code: "PROTOCOL", message: "Ison invalid worklet setup", sampleOffset: 0 };
    this.port.postMessage({ error } satisfies WorkletToOwner);
  }

  private setup(setup: WorkletSetup): void {
    const { input, inputSamples, inputSlots } = setup;
    this.input = input;
    this.rate = setup.sampleRate ?? readSampleRate() ?? targetRate;
    this.ratio = this.rate / targetRate;
    if (this.rate !== targetRate) {
      const resampler = new StreamingResampler(this.rate, targetRate);
      this.resampler = resampler;
      this.lookahead = (resampler.taps - 1) / 2;
      this.scratch = new Float32Array(Math.max(resampler.maxOutput(quantum), resampler.maxFlush));
    }
    this.level = new LevelWatch(this.rate, setup.quietDb ?? defaultQuietDb);
    this.drift = new DriftWatch(this.rate);
    this.startedAtMs = Date.now();
    this.anchorFrame = readCurrentFrame() ?? 0;
    this.renderedFrames = this.anchorFrame;
    this.available = Array.from({ length: inputSlots }, () => new Float32Array(inputSamples));
    input.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      if (!this.closed) this.available.push(new Float32Array(data));
    };
    this.port.postMessage("ready");
  }

  private timelineFrame(): number {
    return Math.max(readCurrentFrame() ?? 0, this.renderedFrames);
  }

  /**
   * Keeps the sample clock, which only counts rendered frames, in step with the wall clock: moved on after a pause, and
   * back when a burst of rendering runs ahead, for no sample was captured in the future. Corrections of the computer's
   * clock are left out.
   */
  private followClock(frame: number): void {
    if (!this.anchored) {
      this.anchored = true;
      this.startedAtMs = Date.now();
      this.anchorFrame = frame;
    }
    const behind = Date.now() - this.clockErrorMs - this.timeAt(frame);
    const jump = behind - this.behindMs;
    if (jump > pauseMs) this.startedAtMs += jump;
    else if (jump < -pauseMs) this.clockErrorMs += jump;
    else if (behind < 0) {
      this.startedAtMs += behind;
      this.behindMs = 0;
    } else this.behindMs = behind;
  }

  /** Quanta the context rendered that never reached `process`, and an audio clock slower than real time, are gaps. */
  private checkClock(frame: number, length: number): void {
    const current = readCurrentFrame();
    if (this.anchored && current !== undefined && current > this.renderedFrames) {
      this.markGap(current - this.renderedFrames, "dropped", frame);
    }
    this.followClock(frame);
    const driftMs = this.drift?.observe(this.behindMs, length) ?? 0;
    if (driftMs <= 0) return;
    this.startedAtMs += driftMs;
    this.behindMs = Math.max(0, this.behindMs - driftMs);
    this.markGap((driftMs * this.rate) / 1000, "drift", frame);
  }

  private markGap(inputFrames: number, why: "dropped" | "drift", frame: number): void {
    const samples = Math.round((inputFrames * targetRate) / this.rate);
    if (samples >= 1) this.markCut({ type: "gap", samples, why }, frame);
  }

  /** Sends what is buffered, then the mark, so the mark falls exactly between the samples before and after it. */
  private markCut(mark: WorkletMark, frame: number): void {
    if (!this.input || this.closed) return;
    this.send(this.stamp(frame));
    this.input.postMessage({ type: "mark", at: this.offset, mark } satisfies InputMessage);
  }

  private checkLevel(samples: Float32Array): void {
    const due = this.level?.scan(samples, samples.length) ?? 0;
    if (due & hintClipping) this.postHint("clipping");
    if (due & hintTooQuiet) this.postHint("tooQuiet");
  }

  private postHint(kind: "clipping" | "tooQuiet"): void {
    const mark = { type: "hint", kind } as const;
    this.input?.postMessage({ type: "mark", at: this.offset + this.filled, mark } satisfies InputMessage);
  }

  private timeAt(frame: number): number {
    return this.startedAtMs + ((frame - this.anchorFrame) * 1000) / this.rate;
  }

  /** The time of a frame for a message; never earlier than the one before. */
  private stamp(frame: number): number {
    this.stampedMs = Math.max(this.stampedMs, this.timeAt(frame));
    return this.stampedMs;
  }

  /** The context frame a 16 kHz output sample is centred on. */
  private frameOf(output: number): number {
    return this.shift + output * this.ratio;
  }

  private readyFrame(): number {
    return Math.min(this.frameEnd, this.frameOf(this.offset + this.filled) + this.lookahead);
  }

  private send(readyAtMs: number): void {
    if (!this.active || !this.filled) return;
    const data = this.active.buffer;
    this.input?.postMessage(
      {
        type: "input",
        data,
        samples: this.filled,
        offset: this.offset,
        firstAtMs: this.firstAtMs,
        readyAtMs,
      } satisfies InputMessage,
      [data],
    );
    this.offset += this.filled;
    this.filled = 0;
    this.active = undefined;
  }

  process(inputs: Float32Array[][]): boolean {
    const samples = inputs[0]?.[0];
    if (!this.input || this.closed) return !this.closed;
    if (!samples?.length) {
      // Nothing connected: the clock runs on, but no quantum was dropped.
      if (this.anchored) this.renderedFrames = Math.max(this.renderedFrames, (readCurrentFrame() ?? 0) + quantum);
      return true;
    }
    const frame = this.timelineFrame();
    this.checkClock(frame, samples.length);
    this.checkLevel(samples);
    const keepAlive = this.take(samples, frame);
    this.renderedFrames = frame + samples.length;
    return keepAlive;
  }

  private take(samples: Float32Array, frame: number): boolean {
    this.shift = frame - this.inputCount;
    this.inputCount += samples.length;
    this.frameEnd = frame + samples.length;
    const resampler = this.resampler;
    if (!resampler) return this.consume(samples, samples.length);
    if (this.scratch.length < resampler.maxOutput(samples.length)) {
      this.scratch = new Float32Array(resampler.maxOutput(samples.length));
    }
    return this.consume(this.scratch, resampler.pushInto(samples, this.scratch));
  }

  /** Flushes the converter and the buffer, then ends this worklet's stream: a stop, or a hand-over to the next. */
  private stop(type: "stop" | "handOver"): void {
    if (this.closed || !this.input) return;
    if (this.resampler) {
      this.shift = this.renderedFrames - this.inputCount;
      this.frameEnd = this.renderedFrames;
      if (!this.consume(this.scratch, this.resampler.flushInto(this.scratch))) return;
    }
    this.send(this.stamp(this.timelineFrame()));
    this.closed = true;
    this.input.postMessage({ type } satisfies InputMessage);
  }

  private consume(source: Float32Array, length: number): boolean {
    let cursor = 0;
    while (cursor < length) {
      const active = this.active ?? this.acquire(this.stamp(this.frameOf(this.offset + this.filled)));
      if (!active) return false;
      cursor = this.fill(active, source, cursor, length);
      if (this.filled === active.length) this.send(this.stamp(this.readyFrame()));
    }
    return true;
  }

  private fill(active: Float32Array<ArrayBuffer>, source: Float32Array, cursor: number, end: number): number {
    const length = Math.min(end - cursor, active.length - this.filled);
    for (let index = 0; index < length; index++) active[this.filled + index] = source[cursor + index] ?? 0;
    this.filled += length;
    return cursor + length;
  }

  private acquire(at: number): Float32Array<ArrayBuffer> | undefined {
    this.active = this.available.pop();
    this.firstAtMs = at;
    if (this.active) return this.active;
    this.closed = true;
    this.input?.postMessage({
      type: "error",
      code: "BUFFER_EXHAUSTED",
      message: "Ison input buffer exhausted",
    } satisfies InputMessage);
    return undefined;
  }
}

registerProcessor("symlab-ison-capture", IsonTap);

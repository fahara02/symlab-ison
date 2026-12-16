/** AudioWorklet entry: captures render quanta into pooled input buffers and forwards them to the worker. */
import { isRecord, isWorkletSetup, type InputMessage, type WorkletSetup, type WorkletToOwner } from "./protocol.js";

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;
declare const currentFrame: number;
declare const sampleRate: number;

/** A jump of the wall clock against the sample clock longer than this is a pause, not the jitter of rendering. */
const pauseMs = 250;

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

/** Buffers render quanta into fixed-size input buffers and transfers them to the worker. */
class IsonTap extends AudioWorkletProcessor {
  private input?: MessagePort;
  private available: Float32Array<ArrayBuffer>[] = [];
  private active?: Float32Array<ArrayBuffer>;
  private filled = 0;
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
  private rate = 16_000;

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
    if (!isRecord(data)) return;
    if (data.type === "track" && isTrackState(data.state)) {
      this.input.postMessage({ type: "track", state: data.state } satisfies InputMessage);
    } else if (data.type === "stop" && !this.closed) {
      this.send(this.stamp(this.timelineFrame()));
      this.closed = true;
      this.input.postMessage({ type: "stop" } satisfies InputMessage);
    }
  }

  private rejectSetup(): void {
    const error = { code: "PROTOCOL", message: "Ison invalid worklet setup", sampleOffset: 0 };
    this.port.postMessage({ error } satisfies WorkletToOwner);
  }

  private setup({ input, inputSamples, inputSlots, sampleRate: setupRate }: WorkletSetup): void {
    this.input = input;
    this.rate = setupRate ?? readSampleRate() ?? 16_000;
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

  private timeAt(frame: number): number {
    return this.startedAtMs + ((frame - this.anchorFrame) * 1000) / this.rate;
  }

  /** The time of a frame for a message; never earlier than the one before. */
  private stamp(frame: number): number {
    this.stampedMs = Math.max(this.stampedMs, this.timeAt(frame));
    return this.stampedMs;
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
    if (!samples?.length) return !this.closed;
    if (!this.input || this.closed) return !this.closed;
    const frame = this.timelineFrame();
    this.followClock(frame);
    const keepAlive = this.consume(samples, frame);
    this.renderedFrames = frame + samples.length;
    return keepAlive;
  }

  private consume(samples: Float32Array, frameStart: number): boolean {
    let cursor = 0;
    while (cursor < samples.length) {
      const active = this.active ?? this.acquire(this.stamp(frameStart + cursor));
      if (!active) return false;
      cursor = this.fill(active, samples, cursor);
      if (this.filled === active.length) this.send(this.stamp(frameStart + cursor));
    }
    return true;
  }

  private fill(active: Float32Array<ArrayBuffer>, samples: Float32Array, cursor: number): number {
    const length = Math.min(samples.length - cursor, active.length - this.filled);
    for (let index = 0; index < length; index++) active[this.filled + index] = samples[cursor + index] ?? 0;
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

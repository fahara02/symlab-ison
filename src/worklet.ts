/** AudioWorklet entry: captures render quanta into pooled input buffers and forwards them to the worker. */
import type { InputMessage, WorkletSetup } from "./protocol.js";

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

type TrackState = "muted" | "unmuted" | "ended";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTrackState(value: unknown): value is TrackState {
  return value === "muted" || value === "unmuted" || value === "ended";
}

function isWorkletSetup(value: unknown): value is WorkletSetup {
  if (!isRecord(value) || !isRecord(value.input)) return false;
  if (typeof value.input.postMessage !== "function") return false;
  return Number.isSafeInteger(value.inputSamples) && Number.isSafeInteger(value.inputSlots);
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

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<unknown>) => this.handleMessage(data);
  }

  private handleMessage(data: unknown): void {
    if (!this.input) {
      if (isWorkletSetup(data)) this.setup(data);
      return;
    }
    if (!isRecord(data)) return;
    if (data.type === "track" && isTrackState(data.state)) {
      this.input.postMessage({ type: "track", state: data.state } satisfies InputMessage);
    } else if (data.type === "stop" && !this.closed) {
      this.send(Date.now());
      this.closed = true;
      this.input.postMessage({ type: "stop" } satisfies InputMessage);
    }
  }

  private setup({ input, inputSamples, inputSlots }: WorkletSetup): void {
    this.input = input;
    this.available = Array.from({ length: inputSlots }, () => new Float32Array(inputSamples));
    input.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      if (!this.closed) this.available.push(new Float32Array(data));
    };
    this.port.postMessage("ready");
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
    return this.consume(samples);
  }

  private consume(samples: Float32Array): boolean {
    const at = Date.now();
    let cursor = 0;
    while (cursor < samples.length) {
      const active = this.active ?? this.acquire(at);
      if (!active) return false;
      cursor = this.fill(active, samples, cursor);
      if (this.filled === active.length) this.send(at);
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
    this.input?.postMessage({ type: "error", message: "Ison input buffer exhausted" } satisfies InputMessage);
    return undefined;
  }
}

registerProcessor("symlab-ison-capture", IsonTap);

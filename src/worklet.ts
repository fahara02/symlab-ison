import type { InputMessage, WorkletSetup } from "./protocol.js";

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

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
    this.port.onmessage = ({ data }) => {
      if (!this.input) this.setup(data as WorkletSetup);
      else if (data.type === "track") this.input.postMessage(data);
      else if (data.type === "stop" && !this.closed) {
        this.send(Date.now());
        this.closed = true;
        this.input.postMessage({ type: "stop" } satisfies InputMessage);
      }
    };
  }

  private setup({ input, inputSamples, inputSlots }: WorkletSetup) {
    this.input = input;
    this.available = Array.from({ length: inputSlots }, () => new Float32Array(inputSamples));
    input.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      if (!this.closed) this.available.push(new Float32Array(data));
    };
    this.port.postMessage("ready");
  }

  private send(readyAtMs: number) {
    if (!this.active || !this.filled) return;
    const data = this.active.buffer;
    this.input?.postMessage({
      type: "input", data, samples: this.filled, offset: this.offset,
      firstAtMs: this.firstAtMs, readyAtMs,
    } satisfies InputMessage, [data]);
    this.offset += this.filled;
    this.filled = 0;
    this.active = undefined;
  }

  process(inputs: Float32Array[][]) {
    const samples = inputs[0]?.[0];
    if (!this.input || this.closed || !samples?.length) return !this.closed;
    const at = Date.now();
    let cursor = 0;
    while (cursor < samples.length) {
      if (!this.active) {
        this.active = this.available.pop();
        this.firstAtMs = at;
        if (!this.active) {
          this.closed = true;
          this.input.postMessage({ type: "error", message: "Ison input buffer exhausted" } satisfies InputMessage);
          return false;
        }
      }
      const length = Math.min(samples.length - cursor, this.active.length - this.filled);
      for (let i = 0; i < length; i++) this.active[this.filled + i] = samples[cursor + i];
      cursor += length;
      this.filled += length;
      if (this.filled === this.active.length) this.send(at);
    }
    return true;
  }
}

registerProcessor("symlab-ison-capture", IsonTap);

/** The worker-side capture engine: input framing, resampling, output buffering and drain protocol. */
import { IsonError } from "./errors.js";
import { FramePool } from "./frame-pool.js";
import { pcm16 } from "./pcm.js";
import {
  isInputMessage,
  isSinkReply,
  sampleRate,
  type CaptureEvent,
  type InputMessage,
  type SinkReply,
  type WorkerSetup,
  type WorkerToOwner,
} from "./protocol.js";
import { StreamingResampler } from "./resampler.js";

/** Where the worker sends control messages to the main thread. */
export interface WorkerOwner {
  postMessage(message: WorkerToOwner): void;
}

/** Owns one worker capture: ports, buffer pool, resampler and drain state. */
export class WorkerCapture {
  private readonly input: MessagePort;
  private readonly output: MessagePort;
  private readonly inputRate: number;
  private readonly frameSamples: number;
  private readonly owner: WorkerOwner;
  private readonly pool: FramePool;
  private readonly resampler: StreamingResampler | undefined;
  private frame: DataView<ArrayBuffer> | undefined;
  private offset = 0;
  private received = 0;
  private sequence = 0;
  private filled = 0;
  private status: "running" | "ending" | "done" = "running";
  private firstSampleAtMs = 0;
  private captureReadyAtMs = 0;
  private inputOffset = 0;
  private inputFirstAtMs = 0;
  private failure: string | undefined;

  constructor(setup: WorkerSetup, owner: WorkerOwner) {
    this.input = setup.input;
    this.output = setup.output;
    this.inputRate = setup.inputRate;
    this.frameSamples = setup.frameSamples;
    this.owner = owner;
    this.pool = new FramePool(setup.frameSamples, setup.outputSlots);
    this.resampler = setup.inputRate === sampleRate ? undefined : new StreamingResampler(setup.inputRate);
    setup.input.onmessage = ({ data }: MessageEvent<unknown>) => this.handleInput(data);
    setup.output.onmessage = ({ data }: MessageEvent<unknown>) => this.handleSink(data);
  }

  private handleInput(data: unknown): void {
    if (this.status !== "running") return;
    try {
      if (!isInputMessage(data)) throw new IsonError("PROTOCOL", "Ison invalid input message", { stage: "worker" });
      this.dispatchInput(data);
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error));
    }
  }

  private dispatchInput(data: InputMessage): void {
    if (data.type === "input") this.acceptInput(data);
    else if (data.type === "track") this.output.postMessage(data);
    else if (data.type === "error") this.fail(data.message);
    else this.stopCapture();
  }

  private acceptInput(data: Extract<InputMessage, { type: "input" }>): void {
    if (data.offset !== this.received) throw new IsonError("INPUT_GAP", "Ison input sample gap", { stage: "worker" });
    this.received += data.samples;
    this.inputOffset = data.offset;
    this.inputFirstAtMs = data.firstAtMs;
    this.captureReadyAtMs = data.readyAtMs;
    const samples = new Float32Array(data.data, 0, data.samples);
    if (this.resampler) this.resampler.push(samples, (sample) => this.takeSample(sample));
    else for (const sample of samples) this.takeSample(sample);
    this.input.postMessage(data.data, [data.data]);
  }

  private stopCapture(): void {
    this.resampler?.flush((sample) => this.takeSample(sample));
    this.sendFrame();
    this.status = "ending";
    this.output.postMessage({ type: "end", samples: this.offset } satisfies CaptureEvent);
  }

  private handleSink(data: unknown): void {
    if (!isSinkReply(data)) {
      this.fail("Ison invalid sink reply");
      return;
    }
    this.applySinkReply(data);
    if (data.type === "recycle" && this.status === "running") this.pool.release(data.buffer);
  }

  private applySinkReply(data: SinkReply): void {
    if (data.type === "error") this.fail(data.message);
    else if (data.type === "failed" && this.failure) this.owner.postMessage({ error: this.failure });
    else if (data.type === "drained" && this.status === "ending") this.finishDrain();
  }

  private finishDrain(): void {
    this.status = "done";
    this.owner.postMessage("drained");
  }

  private fail(message: string): void {
    if (this.status === "done") return;
    this.status = "done";
    this.failure = message;
    this.output.postMessage({ type: "error", message, sampleOffset: this.offset } satisfies CaptureEvent);
    this.owner.postMessage({ fault: message });
  }

  private sendFrame(): void {
    if (!this.frame || !this.filled) return;
    const pcm = this.frame.buffer;
    this.output.postMessage(
      {
        type: "frame",
        sequence: this.sequence++,
        sampleOffset: this.offset,
        samples: this.filled,
        partial: this.filled < this.frameSamples,
        pcm,
        firstSampleAtMs: this.firstSampleAtMs,
        captureReadyAtMs: this.captureReadyAtMs,
        workerAtMs: performance.timeOrigin + performance.now(),
      } satisfies CaptureEvent,
      [pcm],
    );
    this.offset += this.filled;
    this.filled = 0;
    this.frame = undefined;
  }

  private takeSample(value: number): void {
    if (!this.frame) {
      this.frame = this.pool.acquire();
      if (!this.frame) throw new IsonError("BUFFER_EXHAUSTED", "Ison output buffer exhausted", { stage: "worker" });
      // Map the first output sample to the clock of the input block used to produce it.
      this.firstSampleAtMs =
        this.inputFirstAtMs + 1000 * (this.offset / sampleRate - this.inputOffset / this.inputRate);
    }
    this.frame.setInt16(this.filled * 2, pcm16(value), true);
    this.filled++;
    if (this.filled === this.frameSamples) this.sendFrame();
  }
}

/** The worker-side capture engine: input framing, resampling, output buffering and drain protocol. */
import { isIsonError, isIsonErrorCode, IsonError } from "./errors.js";
import { FramePool } from "./frame-pool.js";
import { pcm16 } from "./pcm.js";
import {
  isInputMessage,
  isSinkReply,
  protocolVersion,
  sampleRate,
  type CaptureEvent,
  type ContextState,
  type Fault,
  type InputMessage,
  type OwnerNote,
  type OwnerSwitchMessage,
  type SinkReply,
  type WorkerSetup,
  type WorkerToOwner,
  type WorkletMark,
} from "./protocol.js";
import { StreamingResampler } from "./resampler.js";
import { SankshepWorker } from "./sankshep-worker.js";

/** Where the worker sends control messages to the main thread. */
export interface WorkerOwner {
  postMessage(message: WorkerToOwner): void;
}

/** Owns one worker capture: ports, buffer pool, resampler and drain state. */
export class WorkerCapture {
  private input: MessagePort;
  private readonly output: MessagePort;
  private readonly inputRate: number;
  private readonly frameSamples: number;
  private readonly owner: WorkerOwner;
  private readonly pool: FramePool;
  private readonly resampler: StreamingResampler | undefined;
  private readonly contextEnabled: boolean;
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
  private failure: Fault | undefined;
  private segment = 0;
  /** The output offset where the current input port's samples begin. */
  private portBase = 0;
  private pending: OwnerSwitchMessage | undefined;
  /** The old worklet has ended its stream before the switch message arrived. */
  private handOverDue = false;
  private readonly queued: unknown[] = [];
  private readonly sankshep: SankshepWorker;

  constructor(setup: WorkerSetup, owner: WorkerOwner) {
    this.input = setup.input;
    this.output = setup.output;
    this.inputRate = setup.inputRate;
    this.frameSamples = setup.frameSamples;
    this.owner = owner;
    this.pool = new FramePool(setup.frameSamples, setup.outputSlots);
    this.resampler = setup.inputRate === sampleRate ? undefined : new StreamingResampler(setup.inputRate);
    this.contextEnabled = setup.version === protocolVersion;
    const post = (event: CaptureEvent, transfer: Transferable[]): void => this.output.postMessage(event, transfer);
    this.sankshep = new SankshepWorker(setup.sankshep, post, this.contextEnabled);
    setup.input.onmessage = ({ data }: MessageEvent<unknown>) => this.handleInput(data);
    setup.output.onmessage = ({ data }: MessageEvent<unknown>) => this.handleSink(data);
    this.sankshep.start();
  }

  /** Forwards an audio context state notice when the worker protocol version matches. */
  sendContext(state: ContextState): void {
    if (!this.contextEnabled || this.status === "done") return;
    this.output.postMessage({ type: "context", state } satisfies CaptureEvent);
  }

  /** Places a mark from the owner at the next sample. */
  sendNote(note: OwnerNote): void {
    if (!this.contextEnabled || this.status !== "running") return;
    this.output.postMessage({ ...note, atSample: this.offset + this.filled } satisfies CaptureEvent);
  }

  /** Readies a new worklet's port; it takes over when the current one stops. */
  beginSwitch(message: OwnerSwitchMessage): void {
    if (this.status !== "running" || this.pending) {
      message.input.close();
      return;
    }
    this.pending = message;
    message.input.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (this.pending === message) this.queued.push(data);
      else this.handleInput(data);
    };
    if (this.handOverDue) this.handOver(message);
  }

  private handleInput(data: unknown): void {
    if (this.status !== "running") return;
    try {
      if (!isInputMessage(data)) throw new IsonError("PROTOCOL", "Ison invalid input message", { stage: "worker" });
      this.dispatchInput(data);
    } catch (error) {
      this.fail(error);
    }
  }

  private dispatchInput(data: InputMessage): void {
    if (data.type === "input") this.acceptInput(data);
    else if (data.type === "track") this.output.postMessage(data);
    else if (data.type === "mark") this.placeMark(data.mark);
    else if (data.type === "error") this.failInputError(data);
    else if (data.type === "stop") this.stopCapture();
    else if (this.pending) this.handOver(this.pending);
    else this.handOverDue = true;
  }

  /** Ends the frame in hand, so no frame spans two segments, and starts the next segment. */
  private cut(): void {
    this.sendFrame();
    this.segment++;
  }

  private placeMark(mark: WorkletMark): void {
    if (!this.contextEnabled) return;
    if (mark.type === "hint") {
      this.output.postMessage({ ...mark, atSample: this.offset + this.filled } satisfies CaptureEvent);
      return;
    }
    this.cut();
    this.output.postMessage({ ...mark, atSample: this.offset, segment: this.segment } satisfies CaptureEvent);
  }

  /** The old worklet has sent its last sample: the new one's samples start a segment here. */
  private handOver(next: OwnerSwitchMessage): void {
    this.cut();
    const atSample = this.offset;
    const { from, to, sampleRate: rate, processing, forced } = next;
    if (this.contextEnabled) {
      this.output.postMessage({ type: "deviceChange", atSample, segment: this.segment, from, to, sampleRate: rate });
      if (Object.values(processing).some((value) => value !== null)) {
        this.output.postMessage({ type: "processing", atSample, ...processing } satisfies CaptureEvent);
      }
      for (const which of forced) this.output.postMessage({ type: "processingForced", atSample, which });
    }
    this.input.onmessage = null;
    this.input.close();
    this.input = next.input;
    this.portBase = atSample;
    this.received = 0;
    this.pending = undefined;
    this.handOverDue = false;
    this.owner.postMessage("switched");
    for (const data of this.queued.splice(0)) this.handleInput(data);
  }

  private failInputError(data: Extract<InputMessage, { type: "error" }>): void {
    const code = isIsonErrorCode(data.code) ? data.code : "CAPTURE_FAILED";
    this.fail(new IsonError(code, data.message, { stage: "worklet" }));
  }

  private acceptInput(data: Extract<InputMessage, { type: "input" }>): void {
    if (data.offset !== this.received) throw new IsonError("INPUT_GAP", "Ison input sample gap", { stage: "worker" });
    this.received += data.samples;
    this.inputOffset = this.portBase + data.offset;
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
    try {
      if (!isSinkReply(data)) throw new IsonError("PROTOCOL", "Ison invalid sink reply", { stage: "worker" });
      this.applySinkReply(data);
      if (data.type === "recycle" && this.status !== "done") this.pool.release(data.buffer);
    } catch (error) {
      this.fail(error);
    }
  }

  private applySinkReply(data: SinkReply): void {
    if (data.type === "error") this.failSinkError(data);
    else if (data.type === "failed" && this.failure) this.owner.postMessage({ error: this.failure });
    else if (data.type === "drained" && this.status === "ending") this.finishDrain();
    else if (data.type === "encode") this.sankshep.handle(data);
  }

  private failSinkError(data: Extract<SinkReply, { type: "error" }>): void {
    const code = isIsonErrorCode(data.code) ? data.code : "CAPTURE_FAILED";
    this.fail(new IsonError(code, data.message, { stage: "sink", sampleOffset: data.sampleOffset }));
  }

  private finishDrain(): void {
    this.status = "done";
    this.owner.postMessage("drained");
  }

  private fail(error: unknown): void {
    if (this.status === "done") return;
    const fault = this.faultFrom(error);
    this.status = "done";
    this.failure = fault;
    this.output.postMessage({ type: "error", ...fault } satisfies CaptureEvent);
    this.owner.postMessage({ fault });
  }

  private faultFrom(error: unknown): Fault {
    if (isIsonError(error)) {
      return {
        code: error.code,
        message: error.message,
        sampleOffset: error.sampleOffset ?? this.offset,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { code: "CAPTURE_FAILED", message, sampleOffset: this.offset };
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
        buffered: this.pool.inUse,
        segment: this.segment,
        codec: "pcm",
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

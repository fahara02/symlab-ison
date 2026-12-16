/** Fixed-size pool of output buffers recycled through the sink port. */
import { IsonError } from "./errors.js";

/** Holds preallocated PCM frame buffers until the worker needs one. */
export class FramePool {
  private readonly buffers: ArrayBuffer[];
  private outstanding = 0;
  private readonly frameBytes: number;
  private readonly slots: number;

  constructor(frameSamples: number, slots: number) {
    if (!Number.isSafeInteger(frameSamples) || frameSamples <= 0 || !Number.isSafeInteger(slots) || slots <= 0) {
      throw new IsonError("INVALID_OPTIONS", "Ison frame pool sizes must be positive integers", { stage: "worker" });
    }
    this.frameBytes = frameSamples * 2;
    this.slots = slots;
    this.buffers = Array.from({ length: slots }, () => new ArrayBuffer(this.frameBytes));
  }

  /** Number of buffers currently handed out or waiting for a recycle. */
  get inUse(): number {
    return this.outstanding;
  }

  /** Number of buffers ready to be handed out. */
  get available(): number {
    return this.buffers.length;
  }

  /** Total number of buffers in the pool. */
  get capacity(): number {
    return this.slots;
  }

  /** Takes a buffer, or undefined when the sink has stalled and exhausted the pool. */
  acquire(): DataView<ArrayBuffer> | undefined {
    const buffer = this.buffers.pop();
    if (!buffer) return undefined;
    this.outstanding++;
    return new DataView(buffer);
  }

  /** Returns a transferred sink buffer to the pool after validating its count and size. */
  release(buffer: ArrayBuffer): void {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== this.frameBytes) {
      throw new IsonError("PROTOCOL", "Ison frame pool received a buffer of the wrong size", { stage: "worker" });
    }
    if (this.outstanding <= 0) {
      throw new IsonError("PROTOCOL", "Ison frame pool received a buffer that was not handed out", {
        stage: "worker",
      });
    }
    this.outstanding--;
    this.buffers.push(buffer);
  }
}

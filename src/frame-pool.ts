/** Fixed-size pool of output buffers recycled through the sink port. */
import { IsonError } from "./errors.js";

/** Holds preallocated PCM frame buffers until the worker needs one. */
export class FramePool {
  private readonly buffers: ArrayBuffer[];

  constructor(frameSamples: number, slots: number) {
    if (!Number.isSafeInteger(frameSamples) || frameSamples <= 0 || !Number.isSafeInteger(slots) || slots <= 0) {
      throw new IsonError("INVALID_OPTIONS", "Ison frame pool sizes must be positive integers", { stage: "worker" });
    }
    this.buffers = Array.from({ length: slots }, () => new ArrayBuffer(frameSamples * 2));
  }

  /** Takes a buffer, or undefined when the sink has stalled and exhausted the pool. */
  acquire(): DataView<ArrayBuffer> | undefined {
    const buffer = this.buffers.pop();
    return buffer ? new DataView(buffer) : undefined;
  }

  /** Returns a transferred sink buffer to the pool. */
  release(buffer: ArrayBuffer): void {
    this.buffers.push(buffer);
  }
}

import { RATE } from "./wav.mjs";

/**
 * Server-side capture pipeline: accepts 16 kHz PCM16 frames (20 ms by default),
 * checks continuity, tracks ingest latency, and assembles the final WAV.
 * Shared by the live WebSocket server and the headless replay benchmark so both
 * exercise exactly the same processing path.
 */
export class CapturePipeline {
  constructor({ frameMs = 20, onFrame } = {}) {
    this.frameMs = frameMs;
    this.frameSamples = frameMs * RATE / 1000;
    this.onFrame = onFrame;
    this.chunks = [];
    this.samples = 0;
    this.frames = 0;
    this.anomalies = [];
    this.lastFrameSamples = 0;
    this.startedAt = 0;
    this.firstFrameAt = 0;
    this.lastFrameAt = 0;
    this.arrivalIntervals = [];
    this.stoppedAt = 0;
    this.complete = false;
  }

  /** nowMs is injectable so the replay benchmark can pace frames deterministically. */
  push(pcm, nowMs = performance.now()) {
    if (this.complete) throw new Error("Pipeline already stopped");
    if (pcm.byteLength % 2) throw new Error("Odd PCM byte count");
    const samples = pcm.byteLength / 2;
    if (!this.frames) {
      this.startedAt = nowMs;
      this.firstFrameAt = nowMs;
    } else {
      this.arrivalIntervals.push(nowMs - this.lastFrameAt);
    }
    // Full frames must carry exactly frameSamples; only the final frame may be partial.
    if (samples !== this.frameSamples) this.anomalies.push(this.frames);
    this.lastFrameSamples = samples;
    this.lastFrameAt = nowMs;
    this.frames++;
    this.samples += samples;
    this.chunks.push(Buffer.from(pcm));
    this.onFrame?.(samples, nowMs);
  }

  stop(nowMs = performance.now()) {
    if (this.complete) return this.report();
    this.complete = true;
    this.stoppedAt = nowMs;
    return this.report();
  }

  pcm() {
    return Buffer.concat(this.chunks);
  }

  report() {
    const intervals = this.arrivalIntervals.slice().sort((a, b) => a - b);
    const percentile = p => intervals.length ? intervals[Math.min(intervals.length - 1, Math.floor(p * intervals.length))] : 0;
    // The stop drain legitimately produces one partial final frame.
    const legalTail = this.lastFrameSamples > 0 && this.lastFrameSamples < this.frameSamples
      && this.anomalies.includes(this.frames - 1);
    const gaps = this.anomalies.length - (legalTail ? 1 : 0);
    return {
      frames: this.frames,
      samples: this.samples,
      seconds: this.samples / RATE,
      gaps,
      firstFrameLatencyMs: this.firstFrameAt - this.startedAt,
      ingestSpanMs: this.lastFrameAt - this.firstFrameAt,
      intervalP50Ms: percentile(0.5),
      intervalP95Ms: percentile(0.95),
      intervalMaxMs: intervals.at(-1) ?? 0,
      drainMs: this.stoppedAt - this.lastFrameAt,
    };
  }
}

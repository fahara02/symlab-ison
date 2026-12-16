/** Stateful polyphase windowed-sinc resampler used when the host cannot open a native 16 kHz graph. */
import { IsonError } from "./errors.js";
import { sampleRate } from "./protocol.js";

const phases = 256;
const minTaps = 64;
const transitionWidth = 12;
const cutoffRatio = 0.45;
const windowCenter = 0.42;
const windowFirst = 0.5;
const windowSecond = 0.08;

/** Streaming converter from an arbitrary input rate to 16 kHz. */
export class StreamingResampler {
  private readonly taps: number;
  private readonly table: Float32Array;
  private readonly history: Float32Array;
  private readonly mask: number;
  private total = 0;
  private count = 0;
  private center = 0;
  private phase = 0;
  private closed = false;

  constructor(
    readonly inputRate: number,
    readonly outputRate = sampleRate,
  ) {
    this.validateRates();
    this.taps = Math.max(minTaps, 2 * Math.ceil((transitionWidth * inputRate) / outputRate));
    this.history = new Float32Array(2 ** Math.ceil(Math.log2(this.taps + 1)));
    this.mask = this.history.length - 1;
    this.table = new Float32Array(this.taps * phases);
    this.buildTable();
  }

  /** Feeds one block of input samples and emits converted output samples. */
  push(input: Float32Array, emit: (sample: number) => void): void {
    if (this.closed) throw new IsonError("RESAMPLER_CLOSED", "Ison resampler already flushed", { stage: "resampler" });
    for (const value of input) {
      this.history[this.total++ & this.mask] = value;
      while (this.center + this.taps / 2 < this.total) this.emit(emit);
    }
  }

  /** Flushes the remaining lookahead; a second call is harmless. */
  flush(emit: (sample: number) => void): void {
    if (this.closed) return;
    this.closed = true;
    const expected = Math.floor((this.total * this.outputRate) / this.inputRate);
    while (this.count < expected) this.emit(emit);
  }

  private validateRates(): void {
    const valid = (rate: number): boolean => Number.isFinite(rate) && rate > 0;
    if (!valid(this.inputRate) || !valid(this.outputRate)) {
      throw new IsonError("INVALID_OPTIONS", "Ison resampler rates must be positive finite numbers", {
        stage: "resampler",
      });
    }
  }

  private buildTable(): void {
    const cutoff = cutoffRatio * Math.min(1, this.outputRate / this.inputRate);
    const half = this.taps / 2;
    for (let phase = 0; phase < phases; phase++) {
      const base = phase * this.taps;
      let total = 0;
      for (let tap = 0; tap < this.taps; tap++) {
        const coefficient = this.coefficient(tap, phase, half, cutoff);
        this.table[base + tap] = coefficient;
        total += coefficient;
      }
      this.normalizeRow(base, total);
    }
  }

  private normalizeRow(base: number, total: number): void {
    for (let tap = 0; tap < this.taps; tap++) {
      this.table[base + tap] = (this.table[base + tap] as number) / total;
    }
  }

  private coefficient(tap: number, phase: number, half: number, cutoff: number): number {
    const distance = tap + 1 - half - phase / phases;
    const angle = 2 * Math.PI * cutoff * distance;
    const window =
      windowCenter +
      windowFirst * Math.cos((Math.PI * distance) / half) +
      windowSecond * Math.cos((2 * Math.PI * distance) / half);
    return window * 2 * cutoff * (angle === 0 ? 1 : Math.sin(angle) / angle);
  }

  private emit(sink: (sample: number) => void): void {
    const base = Math.floor((this.phase * phases) / this.outputRate) * this.taps;
    const start = this.center + 1 - this.taps / 2;
    let sum = 0;
    for (let tap = 0; tap < this.taps; tap++) {
      const index = start + tap;
      if (index >= 0 && index < this.total) {
        sum += (this.history[index & this.mask] as number) * (this.table[base + tap] as number);
      }
    }
    this.phase += this.inputRate;
    this.center += Math.floor(this.phase / this.outputRate);
    this.phase %= this.outputRate;
    this.count++;
    sink(sum);
  }
}

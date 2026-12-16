/** Stateful polyphase windowed-sinc resampler used when the host cannot open a native 16 kHz graph. */
import { IsonError } from "./errors.js";
import { sampleRate } from "./protocol.js";

const phases = 256;
const minTaps = 161;
const transitionWidth = 12;
const cutoffRatio = 0.4795;
const kaiserBeta = 6.25;
const maxCachedTables = 8;
const tables = new Map<string, Float32Array>();

function besselI0(value: number): number {
  let sum = 1;
  let term = 1;
  for (let order = 1; order < 80; order++) {
    term *= (value * value) / (4 * order * order);
    sum += term;
    if (term <= sum * 1e-12) break;
  }
  return sum;
}

function createTable(inputRate: number, outputRate: number, taps: number): Float32Array {
  const half = (taps - 1) / 2;
  const cutoff = cutoffRatio * Math.min(1, outputRate / inputRate);
  const table = new Float32Array(taps * phases);
  const denominator = besselI0(kaiserBeta);
  for (let phase = 0; phase < phases; phase++) {
    const base = phase * taps;
    let total = 0;
    for (let tap = 0; tap < taps; tap++) {
      const distance = tap - half - phase / phases;
      const angle = 2 * Math.PI * cutoff * distance;
      const sinc = angle === 0 ? 1 : Math.sin(angle) / angle;
      const ratio = distance / (half + 0.5);
      const window = Math.abs(ratio) >= 1 ? 0 : besselI0(kaiserBeta * Math.sqrt(1 - ratio * ratio)) / denominator;
      const coefficient = window * sinc;
      table[base + tap] = coefficient;
      total += coefficient;
    }
    for (let tap = 0; tap < taps; tap++) table[base + tap] = (table[base + tap] as number) / total;
  }
  const mid = (taps - 1) / 2;
  for (let tap = 0; tap < mid; tap++) {
    const pair = taps - 1 - tap;
    const average = ((table[tap] as number) + (table[pair] as number)) / 2;
    table[tap] = average;
    table[pair] = average;
  }
  return table;
}

function tableFor(inputRate: number, outputRate: number, taps: number): Float32Array {
  const key = `${inputRate}:${outputRate}:${taps}`;
  const cached = tables.get(key);
  if (cached) return cached;
  const table = createTable(inputRate, outputRate, taps);
  if (tables.size >= maxCachedTables) tables.clear();
  tables.set(key, table);
  return table;
}

/** Streaming converter from an arbitrary input rate to 16 kHz. */
export class StreamingResampler {
  private readonly taps: number;
  private readonly half: number;
  private readonly table: Float32Array;
  private readonly history: Float32Array;
  private readonly integerStep: number;
  private window: Float32Array;
  private output: Float32Array;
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
    const wanted = Math.max(minTaps, 2 * Math.ceil((transitionWidth * inputRate) / outputRate));
    this.taps = wanted % 2 === 0 ? wanted + 1 : wanted;
    this.half = (this.taps - 1) / 2;
    this.table = tableFor(inputRate, outputRate, this.taps);
    const ratio = inputRate / outputRate;
    this.integerStep = inputRate >= outputRate && Number.isSafeInteger(ratio) ? ratio : 0;
    this.history = new Float32Array(this.taps);
    this.window = new Float32Array(this.taps);
    this.output = new Float32Array(64);
  }

  /** Feeds one block of input samples and emits converted output samples. */
  push(input: Float32Array, emit: (sample: number) => void): void {
    if (this.closed) throw new IsonError("RESAMPLER_CLOSED", "Ison resampler already flushed", { stage: "resampler" });
    if (!input.length) return;
    const length = input.length;
    this.ensureWindow(length);
    const window = this.window;
    window.set(this.history, 0);
    window.set(input, this.taps);
    const base = this.total - this.taps;
    this.total += length;
    this.ensureOutput(Math.ceil((length * this.outputRate) / this.inputRate) + 2);
    const produced = this.render(window, base, this.output.length, true);
    this.history.set(window.subarray(length, length + this.taps), 0);
    this.dispatch(produced, emit);
  }

  /** Flushes the remaining lookahead; a second call is harmless. */
  flush(emit: (sample: number) => void): void {
    if (this.closed) return;
    this.closed = true;
    const expected = Math.floor((this.total * this.outputRate) / this.inputRate);
    const remaining = expected - this.count;
    if (remaining <= 0) return;
    const window = new Float32Array(this.taps * 2);
    window.set(this.history, 0);
    this.ensureOutput(remaining);
    const produced = this.render(window, this.total - this.taps, remaining, false);
    this.dispatch(produced, emit);
  }

  private validateRates(): void {
    const valid = (rate: number): boolean => Number.isFinite(rate) && rate > 0;
    if (!valid(this.inputRate) || !valid(this.outputRate)) {
      throw new IsonError("INVALID_OPTIONS", "Ison resampler rates must be positive finite numbers", {
        stage: "resampler",
      });
    }
  }

  private ensureWindow(length: number): void {
    const needed = this.taps + length;
    if (this.window.length < needed) this.window = new Float32Array(needed);
  }

  private ensureOutput(length: number): void {
    if (this.output.length < length) this.output = new Float32Array(length);
  }

  private render(window: Float32Array, base: number, maxCount: number, lookahead: boolean): number {
    if (this.integerStep > 0) return this.renderInteger(window, base, maxCount, lookahead);
    let produced = 0;
    while (produced < maxCount && (!lookahead || this.center + this.half < this.total)) {
      const row = Math.floor((this.phase * phases) / this.outputRate) * this.taps;
      const offset = this.center - this.half - base;
      this.output[produced] = this.convolve(window, offset, row);
      produced++;
      this.advance();
    }
    return produced;
  }

  private renderInteger(window: Float32Array, base: number, maxCount: number, lookahead: boolean): number {
    let produced = 0;
    while (produced + 4 <= maxCount && (!lookahead || this.center + 3 * this.integerStep + this.half < this.total)) {
      this.convolveFour(window, this.center - this.half - base, produced);
      produced += 4;
      this.center += 4 * this.integerStep;
      this.count += 4;
    }
    while (produced < maxCount && (!lookahead || this.center + this.half < this.total)) {
      const offset = this.center - this.half - base;
      this.output[produced] = this.convolve(window, offset, 0);
      produced++;
      this.advance();
    }
    return produced;
  }

  private advance(): void {
    this.phase += this.inputRate;
    this.center += Math.floor(this.phase / this.outputRate);
    this.phase %= this.outputRate;
    this.count++;
  }

  private convolveFour(window: Float32Array, offset: number, index: number): void {
    const table = this.table;
    const taps = this.taps;
    const half = this.half;
    const step = this.integerStep;
    const offset1 = offset + step;
    const offset2 = offset + 2 * step;
    const offset3 = offset + 3 * step;
    let sum0 = 0;
    let sum1 = 0;
    let sum2 = 0;
    let sum3 = 0;
    for (let tap = 0; tap < half; tap++) {
      const coefficient = table[tap] as number;
      const pair0 = (window[offset + tap] as number) + (window[offset + taps - 1 - tap] as number);
      const pair1 = (window[offset1 + tap] as number) + (window[offset1 + taps - 1 - tap] as number);
      const pair2 = (window[offset2 + tap] as number) + (window[offset2 + taps - 1 - tap] as number);
      const pair3 = (window[offset3 + tap] as number) + (window[offset3 + taps - 1 - tap] as number);
      sum0 += pair0 * coefficient;
      sum1 += pair1 * coefficient;
      sum2 += pair2 * coefficient;
      sum3 += pair3 * coefficient;
    }
    const center = table[half] as number;
    this.output[index] = sum0 + (window[offset + half] as number) * center;
    this.output[index + 1] = sum1 + (window[offset1 + half] as number) * center;
    this.output[index + 2] = sum2 + (window[offset2 + half] as number) * center;
    this.output[index + 3] = sum3 + (window[offset3 + half] as number) * center;
  }

  private convolve(window: Float32Array, offset: number, row: number): number {
    const table = this.table;
    const taps = this.taps;
    let sum0 = 0;
    let sum1 = 0;
    let sum2 = 0;
    let sum3 = 0;
    let tap = 0;
    if (row !== 0) {
      for (; tap + 3 < taps; tap += 4) {
        sum0 += (window[offset + tap] as number) * (table[row + tap] as number);
        sum1 += (window[offset + tap + 1] as number) * (table[row + tap + 1] as number);
        sum2 += (window[offset + tap + 2] as number) * (table[row + tap + 2] as number);
        sum3 += (window[offset + tap + 3] as number) * (table[row + tap + 3] as number);
      }
      for (; tap < taps; tap++) sum0 += (window[offset + tap] as number) * (table[row + tap] as number);
      return sum0 + sum1 + sum2 + sum3;
    }
    const mid = this.half;
    const upper = offset + taps - 1;
    for (; tap + 3 < mid; tap += 4) {
      sum0 += ((window[offset + tap] as number) + (window[upper - tap] as number)) * (table[tap] as number);
      sum1 += ((window[offset + tap + 1] as number) + (window[upper - tap - 1] as number)) * (table[tap + 1] as number);
      sum2 += ((window[offset + tap + 2] as number) + (window[upper - tap - 2] as number)) * (table[tap + 2] as number);
      sum3 += ((window[offset + tap + 3] as number) + (window[upper - tap - 3] as number)) * (table[tap + 3] as number);
    }
    for (; tap < mid; tap++) {
      sum0 += ((window[offset + tap] as number) + (window[upper - tap] as number)) * (table[tap] as number);
    }
    return sum0 + sum1 + sum2 + sum3 + (window[offset + mid] as number) * (table[mid] as number);
  }

  private dispatch(produced: number, emit: (sample: number) => void): void {
    for (let index = 0; index < produced; index++) emit(this.output[index] as number);
  }
}

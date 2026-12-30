/**
 * Streaming polyphase windowed-sinc resampler with fixed taps: the same input gives the same output bits in every
 * browser, in Node and in ison-core (Rust).
 *
 * Two rules make it so. The taps are computed with +, −, ×, ÷, `Math.sqrt` and `Math.floor` alone, which IEEE 754
 * defines to the bit, and never with `Math.sin`, whose last bit an engine may choose. And every output sample is one
 * sum in a fixed order, at double precision, rounded once to single precision. `crates/ison-core/tests/vectors.json`,
 * written by the Rust crate, pins both.
 */
import { IsonError } from "./errors.js";
import { sampleRate } from "./protocol.js";

/** Filter phases between two input samples. */
export const filterPhases = 256;
const minTaps = 161;
const transitionWidth = 12;
const cutoffRatio = 0.4795;
const kaiserBeta = 6.25;
const sineTerms = 14;
const maxCachedTables = 8;
const renderQuantum = 128;
const tables = new Map<string, Float32Array>();

/** The modified Bessel function I0, from its series: the Kaiser window's shape. */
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

/** sin(πx) from its Taylor series after reduction to [−½, ½]: no engine-chosen bits. Mirrors `sin_pi` in Rust. */
export function sinPi(x: number): number {
  const whole = Math.floor(x + 0.5);
  const angle = Math.PI * (x - whole);
  const square = angle * angle;
  let term = angle;
  let sum = angle;
  for (let order = 1; order < sineTerms; order++) {
    term = (term * -square) / (2 * order * (2 * order + 1));
    sum += term;
  }
  return whole % 2 === 0 ? sum : -sum;
}

function tapValue(distance: number, cutoff: number, half: number, denominator: number): number {
  const x = 2 * cutoff * distance;
  const sinc = x === 0 ? 1 : sinPi(x) / (Math.PI * x);
  const ratio = distance / (half + 0.5);
  const window = Math.abs(ratio) >= 1 ? 0 : besselI0(kaiserBeta * Math.sqrt(1 - ratio * ratio)) / denominator;
  return window * sinc;
}

function fillRow(table: Float32Array, phase: number, taps: number, cutoff: number): void {
  const half = (taps - 1) / 2;
  const denominator = besselI0(kaiserBeta);
  const base = phase * taps;
  let total = 0;
  for (let tap = 0; tap < taps; tap++) {
    const coefficient = tapValue(tap - half - phase / filterPhases, cutoff, half, denominator);
    table[base + tap] = coefficient;
    total += coefficient;
  }
  for (let tap = 0; tap < taps; tap++) table[base + tap] = (table[base + tap] as number) / total;
}

/** The taps for one pair of rates: `filterPhases` rows of `taps`, row 0 exactly symmetric. */
function createTable(inputRate: number, outputRate: number, taps: number): Float32Array {
  const cutoff = cutoffRatio * Math.min(1, outputRate / inputRate);
  const table = new Float32Array(taps * filterPhases);
  for (let phase = 0; phase < filterPhases; phase++) fillRow(table, phase, taps, cutoff);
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

/** The number of taps for a pair of rates: odd, at least 161, wider for steeper ratios. */
export function tapsFor(inputRate: number, outputRate: number): number {
  const wanted = Math.max(minTaps, 2 * Math.ceil((transitionWidth * inputRate) / outputRate));
  return wanted % 2 === 0 ? wanted + 1 : wanted;
}

/**
 * Streaming converter from an arbitrary input rate to 16 kHz. `pushInto` and `flushInto` write into an array you
 * own and allocate nothing once the first block of each size has been seen, so the audio thread can call them.
 */
export class StreamingResampler {
  /** Taps per phase. */
  readonly taps: number;
  private readonly half: number;
  private readonly table: Float32Array;
  private readonly step: number;
  private readonly tail: Float32Array;
  /** The last `taps` input samples, then the block being converted. */
  private window: Float32Array;
  private scratch: Float32Array;
  private target: Float32Array;
  private targetAt = 0;
  /** Up to four outputs of other rows waiting to be summed side by side: offset, row and index of each. */
  private readonly lanes = new Int32Array(12);
  private pending = 0;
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
    this.taps = tapsFor(inputRate, outputRate);
    this.half = (this.taps - 1) / 2;
    this.table = tableFor(inputRate, outputRate, this.taps);
    const ratio = inputRate / outputRate;
    this.step = inputRate >= outputRate && Number.isSafeInteger(ratio) ? ratio : 0;
    this.window = new Float32Array(this.taps + renderQuantum);
    this.tail = new Float32Array(this.taps * 2);
    this.scratch = new Float32Array(this.maxOutput(renderQuantum));
    this.target = this.scratch;
  }

  /** The most samples one `pushInto` of `length` input samples may write. */
  maxOutput(length: number): number {
    return Math.ceil((length * this.outputRate) / this.inputRate) + 2;
  }

  /** The most samples `flushInto` may write. */
  get maxFlush(): number {
    return Math.ceil(((this.half + 1) * this.outputRate) / this.inputRate) + 2;
  }

  /** Output samples produced so far. */
  get produced(): number {
    return this.count;
  }

  /** The filter, row by row: for checking it against ison-core. */
  coefficients(): Float32Array {
    return this.table.slice();
  }

  /** Converts `length` samples of `input` into `output` from index `at`; returns how many it wrote. */
  pushInto(input: Float32Array, output: Float32Array, at = 0, length = input.length): number {
    if (this.closed) throw new IsonError("RESAMPLER_CLOSED", "Ison resampler already flushed", { stage: "resampler" });
    if (length <= 0) return 0;
    const taps = this.taps;
    if (this.window.length < taps + length) this.grow(taps + length);
    const window = this.window;
    for (let index = 0; index < length; index++) window[taps + index] = input[index] as number;
    const base = this.total - taps;
    this.total += length;
    this.target = output;
    this.targetAt = at;
    const produced = this.render(window, base, output.length - at, true);
    window.copyWithin(0, length, length + taps);
    return produced;
  }

  /** Writes the samples the look-ahead held back, so the total is ⌊input × out ÷ in⌋. A second call writes none. */
  flushInto(output: Float32Array, at = 0): number {
    if (this.closed) return 0;
    this.closed = true;
    const expected = Math.floor((this.total * this.outputRate) / this.inputRate);
    const remaining = Math.min(expected - this.count, output.length - at);
    if (remaining <= 0) return 0;
    const tail = this.tail;
    for (let index = 0; index < this.taps; index++) tail[index] = this.window[index] as number;
    this.target = output;
    this.targetAt = at;
    return this.render(tail, this.total - this.taps, remaining, false);
  }

  /** Feeds one block of input samples and emits converted output samples. */
  push(input: Float32Array, emit: (sample: number) => void): void {
    if (this.scratch.length < this.maxOutput(input.length)) {
      this.scratch = new Float32Array(this.maxOutput(input.length));
    }
    const produced = this.pushInto(input, this.scratch);
    for (let index = 0; index < produced; index++) emit(this.scratch[index] as number);
  }

  /** Flushes the remaining lookahead; a second call is harmless. */
  flush(emit: (sample: number) => void): void {
    const output = new Float32Array(this.maxFlush);
    const produced = this.flushInto(output);
    for (let index = 0; index < produced; index++) emit(output[index] as number);
  }

  private validateRates(): void {
    const valid = (rate: number): boolean => Number.isFinite(rate) && rate > 0;
    if (!valid(this.inputRate) || !valid(this.outputRate)) {
      throw new IsonError("INVALID_OPTIONS", "Ison resampler rates must be positive finite numbers", {
        stage: "resampler",
      });
    }
  }

  private grow(length: number): void {
    const window = new Float32Array(length);
    window.set(this.window.subarray(0, this.taps));
    this.window = window;
  }

  /** Writes up to `limit` samples to the target; `ahead` stops where the look-ahead runs out. */
  private render(window: Float32Array, base: number, limit: number, ahead: boolean): number {
    const output = this.target;
    const at = this.targetAt;
    let produced = this.step > 0 ? this.renderSteps(window, base, limit, ahead) : 0;
    while (produced < limit && (!ahead || this.center + this.half < this.total)) {
      const row = Math.floor((this.phase * filterPhases) / this.outputRate) * this.taps;
      const offset = this.center - this.half - base;
      if (row === 0) output[at + produced] = this.symmetric(window, offset);
      else this.queue(window, offset, row, at + produced);
      produced++;
      this.advance();
    }
    this.drain(window);
    return produced;
  }

  /** With a whole-number step every output is on row 0: four at a time while the look-ahead allows. */
  private renderSteps(window: Float32Array, base: number, limit: number, ahead: boolean): number {
    const step = this.step;
    let produced = 0;
    while (produced + 4 <= limit && (!ahead || this.center + 3 * step + this.half < this.total)) {
      this.symmetricFour(window, this.center - this.half - base, this.target, this.targetAt + produced);
      produced += 4;
      this.center += 4 * step;
      this.count += 4;
    }
    return produced;
  }

  /** Holds an output of a non-symmetric row until four can be summed side by side. */
  private queue(window: Float32Array, offset: number, row: number, index: number): void {
    const lane = this.pending * 3;
    this.lanes[lane] = offset;
    this.lanes[lane + 1] = row;
    this.lanes[lane + 2] = index;
    if (++this.pending === 4) this.convolveFour(window);
  }

  private drain(window: Float32Array): void {
    const lanes = this.lanes;
    for (let lane = 0; lane < this.pending * 3; lane += 3) {
      this.target[lanes[lane + 2] as number] = this.convolve(window, lanes[lane] as number, lanes[lane + 1] as number);
    }
    this.pending = 0;
  }

  private advance(): void {
    this.phase += this.inputRate;
    this.center += Math.floor(this.phase / this.outputRate);
    this.phase %= this.outputRate;
    this.count++;
  }

  /** Row 0 is symmetric: add each pair of samples, then multiply once. Sum in tap order, the centre last. */
  private symmetric(window: Float32Array, offset: number): number {
    const table = this.table;
    const half = this.half;
    const upper = offset + this.taps - 1;
    let sum = 0;
    for (let tap = 0; tap < half; tap++) {
      sum += ((window[offset + tap] as number) + (window[upper - tap] as number)) * (table[tap] as number);
    }
    return sum + (window[offset + half] as number) * (table[half] as number);
  }

  /** Four outputs of row 0 at once, `step` samples apart: each summed exactly as `symmetric` sums it. */
  private symmetricFour(window: Float32Array, offset: number, output: Float32Array, at: number): void {
    const table = this.table;
    const half = this.half;
    const last = this.taps - 1;
    const step = this.step;
    const offset1 = offset + step;
    const offset2 = offset + 2 * step;
    const offset3 = offset + 3 * step;
    let sum0 = 0;
    let sum1 = 0;
    let sum2 = 0;
    let sum3 = 0;
    for (let tap = 0; tap < half; tap++) {
      const coefficient = table[tap] as number;
      sum0 += ((window[offset + tap] as number) + (window[offset + last - tap] as number)) * coefficient;
      sum1 += ((window[offset1 + tap] as number) + (window[offset1 + last - tap] as number)) * coefficient;
      sum2 += ((window[offset2 + tap] as number) + (window[offset2 + last - tap] as number)) * coefficient;
      sum3 += ((window[offset3 + tap] as number) + (window[offset3 + last - tap] as number)) * coefficient;
    }
    const centre = table[half] as number;
    output[at] = sum0 + (window[offset + half] as number) * centre;
    output[at + 1] = sum1 + (window[offset1 + half] as number) * centre;
    output[at + 2] = sum2 + (window[offset2 + half] as number) * centre;
    output[at + 3] = sum3 + (window[offset3 + half] as number) * centre;
  }

  /** Four queued outputs, each summed exactly as `convolve` sums it, side by side so the sums overlap. */
  private convolveFour(window: Float32Array): void {
    const lanes = this.lanes;
    const table = this.table;
    const taps = this.taps;
    const o0 = lanes[0] as number;
    const r0 = lanes[1] as number;
    const o1 = lanes[3] as number;
    const r1 = lanes[4] as number;
    const o2 = lanes[6] as number;
    const r2 = lanes[7] as number;
    const o3 = lanes[9] as number;
    const r3 = lanes[10] as number;
    let sum0 = 0;
    let sum1 = 0;
    let sum2 = 0;
    let sum3 = 0;
    for (let tap = 0; tap < taps; tap++) {
      sum0 += (window[o0 + tap] as number) * (table[r0 + tap] as number);
      sum1 += (window[o1 + tap] as number) * (table[r1 + tap] as number);
      sum2 += (window[o2 + tap] as number) * (table[r2 + tap] as number);
      sum3 += (window[o3 + tap] as number) * (table[r3 + tap] as number);
    }
    const output = this.target;
    output[lanes[2] as number] = sum0;
    output[lanes[5] as number] = sum1;
    output[lanes[8] as number] = sum2;
    output[lanes[11] as number] = sum3;
    this.pending = 0;
  }

  /** Any other row: one sum in tap order. */
  private convolve(window: Float32Array, offset: number, row: number): number {
    const table = this.table;
    const taps = this.taps;
    let sum = 0;
    for (let tap = 0; tap < taps; tap++) sum += (window[offset + tap] as number) * (table[row + tap] as number);
    return sum;
  }
}

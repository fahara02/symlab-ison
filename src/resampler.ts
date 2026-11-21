const phases = 256;

// Keep the fractional phase and filter history across blocks. The symmetric filter
// looks ahead by half a kernel. Flush zero-pads that lookahead to the nominal length.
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

  constructor(readonly inputRate: number, readonly outputRate = 16_000) {
    this.taps = Math.max(64, 2 * Math.ceil(12 * inputRate / outputRate));
    this.history = new Float32Array(2 ** Math.ceil(Math.log2(this.taps + 1)));
    this.mask = this.history.length - 1;
    this.table = new Float32Array(this.taps * phases);
    const cutoff = 0.45 * Math.min(1, outputRate / inputRate);
    const half = this.taps / 2;
    for (let phase = 0; phase < phases; phase++) {
      const base = phase * this.taps;
      let total = 0;
      for (let tap = 0; tap < this.taps; tap++) {
        const distance = tap + 1 - half - phase / phases;
        const angle = 2 * Math.PI * cutoff * distance;
        const window = 0.42 + 0.5 * Math.cos(Math.PI * distance / half)
          + 0.08 * Math.cos(2 * Math.PI * distance / half);
        const coefficient = window * 2 * cutoff * (angle === 0 ? 1 : Math.sin(angle) / angle);
        this.table[base + tap] = coefficient;
        total += coefficient;
      }
      for (let tap = 0; tap < this.taps; tap++) {
        this.table[base + tap] /= total;
      }
    }
  }

  push(input: Float32Array, emit: (sample: number) => void) {
    if (this.closed) throw new Error("Ison resampler already flushed");
    for (const value of input) {
      this.history[this.total++ & this.mask] = value;
      while (this.center + this.taps / 2 < this.total) this.emit(emit);
    }
  }

  flush(emit: (sample: number) => void) {
    if (this.closed) return;
    this.closed = true;
    const expected = Math.floor(this.total * this.outputRate / this.inputRate);
    while (this.count < expected) this.emit(emit);
  }

  private emit(sink: (sample: number) => void) {
    const base = Math.floor(this.phase * phases / this.outputRate) * this.taps;
    const start = this.center + 1 - this.taps / 2;
    let sum = 0;
    for (let tap = 0; tap < this.taps; tap++) {
      const index = start + tap;
      if (index >= 0 && index < this.total) {
        sum += this.history[index & this.mask] * this.table[base + tap];
      }
    }
    this.phase += this.inputRate;
    this.center += Math.floor(this.phase / this.outputRate);
    this.phase %= this.outputRate;
    this.count++;
    sink(sum);
  }
}

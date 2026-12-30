/**
 * What the worklet watches besides the sound itself: the level, for hints, and the audio clock, for gaps. Fixed work
 * per sample, no allocation after construction: both run on the audio thread.
 */

/** A sample at or above this magnitude is full scale: it would be 32767 or −32768 in PCM16. */
export const fullScale = 32_767 / 32_768;
/** Full-scale samples in a row that make a clipping hint. */
export const clipRun = 3;
/** The shortest time between two clipping hints, in milliseconds. */
export const clipHintSpacingMs = 2_000;
/** How long the level must stay under the quiet level for a tooQuiet hint, in milliseconds. */
export const quietHoldMs = 10_000;
/** The level is measured over blocks this long, in milliseconds. */
export const levelBlockMs = 100;
/** The audio clock is checked against the wall clock over windows this long, in milliseconds. */
export const driftWindowMs = 10_000;
/** The audio clock may fall behind the wall clock by this share of a window before it is a gap. */
export const driftLimit = 0.005;

/** Hints due after a block. */
export const hintClipping = 1;
/** Hints due after a block. */
export const hintTooQuiet = 2;

/** Watches the level for clipping runs and long quiet. Hints are rate-limited and never cut anything. */
export class LevelWatch {
  private readonly blockLength: number;
  private readonly quietPower: number;
  private readonly holdSamples: number;
  private readonly spacingSamples: number;
  private run = 0;
  private energy = 0;
  private blockFill = 0;
  private quietFor = 0;
  private sinceClip: number;
  private due = 0;

  constructor(rate: number, quietDb: number) {
    this.blockLength = Math.max(1, Math.round((rate * levelBlockMs) / 1000));
    this.quietPower = 10 ** (quietDb / 10);
    this.holdSamples = Math.round((rate * quietHoldMs) / 1000);
    this.spacingSamples = Math.round((rate * clipHintSpacingMs) / 1000);
    this.sinceClip = this.spacingSamples;
  }

  /** Scans one block and returns the hints now due, as `hintClipping | hintTooQuiet` bits. */
  scan(samples: Float32Array, length: number): number {
    this.due = 0;
    let clipped = false;
    for (let index = 0; index < length; index++) {
      const value = samples[index] as number;
      if (value >= fullScale || value <= -fullScale) clipped = ++this.run >= clipRun || clipped;
      else this.run = 0;
      this.energy += value * value;
      if (++this.blockFill === this.blockLength) this.endBlock();
    }
    this.sinceClip += length;
    if (clipped && this.sinceClip >= this.spacingSamples) {
      this.sinceClip = 0;
      this.due |= hintClipping;
    }
    return this.due;
  }

  private endBlock(): void {
    const power = this.energy / this.blockLength;
    this.energy = 0;
    this.blockFill = 0;
    this.quietFor = power < this.quietPower ? this.quietFor + this.blockLength : 0;
    if (this.quietFor < this.holdSamples) return;
    this.quietFor = 0;
    this.due |= hintTooQuiet;
  }
}

/**
 * Watches how far the audio clock falls behind the wall clock. Render jitter only ever adds lag, so the least lag of
 * each window is its true value; when it grows by more than `driftLimit` of a window, that much sound is missing.
 */
export class DriftWatch {
  private readonly windowFrames: number;
  private frames = 0;
  private least = Number.POSITIVE_INFINITY;
  private baseline = Number.NaN;

  constructor(rate: number) {
    this.windowFrames = Math.round((rate * driftWindowMs) / 1000);
  }

  /** Feeds the lag after `frames` frames; returns the milliseconds of drift to report, or 0. */
  observe(lagMs: number, frames: number): number {
    if (lagMs < this.least) this.least = lagMs;
    this.frames += frames;
    if (this.frames < this.windowFrames) return 0;
    const least = this.least;
    this.frames = 0;
    this.least = Number.POSITIVE_INFINITY;
    if (Number.isNaN(this.baseline)) {
      this.baseline = least;
      return 0;
    }
    const growth = least - this.baseline;
    if (growth > driftLimit * driftWindowMs) return growth;
    this.baseline = least;
    return 0;
  }
}

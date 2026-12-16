/** PCM16 conversion helpers shared by the worklet, worker and public compatibility view. */

/** Quantizes a normalized Float32 sample to signed 16-bit PCM. */
export function pcm16(sample: number): number {
  const clipped = Math.max(-1, Math.min(1, sample));
  return Math.trunc(clipped * (clipped < 0 ? 32_768 : 32_767));
}

/** Uses the center of each quantization bin so re-encoding preserves every PCM16 byte. */
export function pcm16ToFloat32(pcm: ArrayBuffer, samples = pcm.byteLength / 2): Float32Array<ArrayBuffer> {
  const data = new DataView(pcm);
  const result = new Float32Array(samples);
  for (let index = 0; index < samples; index++) {
    const value = data.getInt16(index * 2, true);
    if (value < 0) result[index] = Math.max(-1, (value - 0.5) / 32_768);
    else if (value === 0) result[index] = 0;
    else result[index] = Math.min(1, (value + 0.5) / 32_767);
  }
  return result;
}

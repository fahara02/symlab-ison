export function pcm16(sample: number) {
  const clipped = Math.max(-1, Math.min(1, sample));
  return Math.trunc(clipped * (clipped < 0 ? 32_768 : 32_767));
}

/** Use the center of each quantization bin so re-encoding preserves the bytes. */
export function pcm16ToFloat32(pcm: ArrayBuffer, samples = pcm.byteLength / 2): Float32Array<ArrayBuffer> {
  const data = new DataView(pcm);
  const result = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const n = data.getInt16(i * 2, true);
    result[i] = n < 0 ? Math.max(-1, (n - 0.5) / 32_768)
      : n === 0 ? 0 : Math.min(1, (n + 0.5) / 32_767);
  }
  return result;
}

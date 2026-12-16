import assert from "node:assert/strict";
import { test } from "node:test";
import { StreamingResampler } from "../dist/resampler.js";
import { pcm16, pcm16ToFloat32 } from "../dist/pcm.js";

function convert(rate, values, sizes) {
  const converter = new StreamingResampler(rate);
  const result = [];
  const emit = (sample) => result.push(sample);
  for (let offset = 0, block = 0; offset < values.length; block++) {
    const size = sizes[block % sizes.length];
    converter.push(values.subarray(offset, offset + size), emit);
    offset += size;
  }
  converter.flush(emit);
  converter.flush(emit);
  return result;
}

for (const rate of [44_100, 48_000]) {
  test(`${rate} Hz conversion conserves the timeline across chunk boundaries`, () => {
    const input = Float32Array.from({ length: rate + 811 }, (_, i) => Math.sin(i * 0.137));
    const oneBlock = convert(rate, input, [input.length]);
    const fragmented = convert(rate, input, [128, 3, 251, 2048]);
    assert.equal(fragmented.length, Math.floor((input.length * 16_000) / rate));
    assert.deepEqual(fragmented, oneBlock);
  });

  test(`${rate} Hz conversion rejects 11 kHz and preserves speech-band audio`, () => {
    function rms(hz) {
      const input = Float32Array.from({ length: rate }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate));
      const result = convert(rate, input, [128]).slice(160, -160);
      return Math.sqrt(result.reduce((sum, value) => sum + value * value, 0) / result.length);
    }
    assert.ok(Math.abs(rms(1000) - Math.SQRT1_2) < 0.005);
    assert.ok(rms(11_000) < 0.004);
  });
}

test("The Float32 compatibility view preserves all possible PCM16 bytes", () => {
  const pcm = new ArrayBuffer(65_536 * 2);
  const view = new DataView(pcm);
  for (let i = 0; i < 65_536; i++) view.setInt16(i * 2, i - 32_768, true);
  const samples = pcm16ToFloat32(pcm);
  for (let i = 0; i < samples.length; i++) assert.equal(pcm16(samples[i]) || 0, i - 32_768);
});

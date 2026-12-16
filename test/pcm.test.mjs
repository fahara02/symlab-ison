import assert from "node:assert/strict";
import { test } from "node:test";
import { StreamingResampler } from "../dist/resampler.js";
import { FramePool } from "../dist/frame-pool.js";
import { isIsonError } from "../dist/index.js";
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

test("PCM16 quantization rounds to the nearest level instead of truncating", () => {
  assert.equal(pcm16(1.5 / 32_767), 2);
  assert.equal(pcm16(0.25), 8192);
  assert.equal(pcm16(0.5), 16_384);
  assert.equal(pcm16(-0.5), -16_384);
  assert.equal(pcm16(-1.5 / 32_768), -1);
  assert.equal(pcm16(1), 32_767);
  assert.equal(pcm16(-1), -32_768);
  const pcm = new ArrayBuffer(65_536 * 2);
  const view = new DataView(pcm);
  for (let value = -32_768; value <= 32_767; value++) {
    view.setInt16((value + 32_768) * 2, value, true);
  }
  const samples = pcm16ToFloat32(pcm);
  for (let index = 0; index < samples.length; index++) {
    assert.equal(pcm16(samples[index]) || 0, index - 32_768);
  }
});

for (const rate of [44_100, 48_000]) {
  test(`${rate} Hz resampler meets the speech-band and stopband table`, () => {
    const toneDb = (hz) => {
      const input = Float32Array.from({ length: rate * 2 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate));
      const result = convert(rate, input, [128]).slice(8000, -8000);
      const rms = Math.sqrt(result.reduce((sum, value) => sum + value * value, 0) / result.length);
      return 20 * Math.log10(rms / Math.SQRT1_2);
    };
    const six = toneDb(6000);
    const seven = toneDb(7000);
    const sevenHalf = toneDb(7500);
    const eightOne = toneDb(8100);
    const nine = toneDb(9000);
    assert.ok(Math.abs(six) <= 0.5, `6 kHz at ${six.toFixed(2)} dB`);
    assert.ok(Math.abs(seven) <= 0.5, `7 kHz at ${seven.toFixed(2)} dB`);
    assert.ok(sevenHalf >= -3 && sevenHalf <= 3, `7.5 kHz at ${sevenHalf.toFixed(2)} dB`);
    assert.ok(eightOne <= -30, `8.1 kHz at ${eightOne.toFixed(2)} dB`);
    assert.ok(nine <= -70, `9 kHz at ${nine.toFixed(2)} dB`);
  });
}

test("FramePool refuses a wrong-size or extra recycle as PROTOCOL", () => {
  const pool = new FramePool(320, 2);
  const first = pool.acquire();
  const second = pool.acquire();
  assert.ok(first);
  assert.ok(second);
  assert.equal(pool.inUse, 2);
  assert.equal(pool.acquire(), undefined);
  assert.throws(
    () => pool.release(new ArrayBuffer(10)),
    (error) => isIsonError(error) && error.code === "PROTOCOL" && /wrong size/.test(error.message),
  );
  pool.release(first.buffer);
  pool.release(second.buffer);
  assert.equal(pool.inUse, 0);
  for (let index = 0; index < 1000; index++) {
    assert.throws(
      () => pool.release(new ArrayBuffer(640)),
      (error) => isIsonError(error) && error.code === "PROTOCOL" && /not handed out/.test(error.message),
    );
  }
  assert.equal(pool.available, 2);
  assert.ok(pool.acquire());
  assert.ok(pool.acquire());
  assert.equal(pool.acquire(), undefined);
});

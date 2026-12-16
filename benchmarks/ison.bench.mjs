/**
 * Ison micro-benchmarks. Run with `npm run bench` (builds dist first).
 *
 * Measures the pure hot paths: PCM16 conversion, streaming resampling, frame-pool recycling,
 * and protocol guards.
 */
import { performance } from "node:perf_hooks";
import { pcm16, pcm16ToFloat32 } from "../dist/pcm.js";
import { FramePool } from "../dist/frame-pool.js";
import { StreamingResampler } from "../dist/resampler.js";
import { isCaptureEvent, isInputMessage, isSinkReply } from "../dist/protocol.js";

function bench(name, iterations, run, unit = "ops/s") {
  for (let index = 0; index < Math.min(iterations, 100); index++) run(index);
  const started = performance.now();
  for (let index = 0; index < iterations; index++) run(index);
  const elapsed = performance.now() - started;
  const value = iterations / (elapsed / 1000);
  console.log(`${name.padEnd(42)} ${elapsed.toFixed(1).padStart(9)} ms  ${value.toFixed(0).padStart(12)} ${unit}`);
  return { name, iterations, elapsed };
}

const results = [];

{
  const bytes = new ArrayBuffer(16_000 * 2);
  results.push(bench("pcm16ToFloat32 (1 s @ 16 kHz)", 2_000, () => pcm16ToFloat32(bytes), "frames/s"));
}

{
  const samples = new Float32Array(1_000_000).fill(0.5);
  results.push(
    bench(
      "pcm16 quantize (1M samples)",
      20,
      () => {
        let total = 0;
        for (const sample of samples) total += pcm16(sample);
        if (total === 0) throw new Error("unreachable");
      },
      "passes/s",
    ),
  );
}

{
  const input = new Float32Array(48_000).fill(0.25);
  const resampler = new StreamingResampler(48_000);
  results.push(
    bench(
      "resample 48 kHz -> 16 kHz (1 s audio)",
      200,
      () => {
        const local = new StreamingResampler(48_000);
        local.push(input, () => undefined);
        local.flush(() => undefined);
      },
      "seconds/s",
    ),
  );
  void resampler;
}

{
  const pool = new FramePool(320, 4);
  results.push(
    bench(
      "frame pool acquire + release",
      500_000,
      () => {
        const buffer = pool.acquire();
        if (!buffer) throw new Error("pool unexpectedly empty");
        pool.release(buffer.buffer);
      },
      "cycles/s",
    ),
  );
}

{
  const frame = {
    type: "frame",
    sequence: 0,
    sampleOffset: 0,
    samples: 320,
    partial: false,
    pcm: new ArrayBuffer(640),
    firstSampleAtMs: 0,
    captureReadyAtMs: 0,
    workerAtMs: 0,
    buffered: 1,
  };
  const input = {
    type: "input",
    offset: 0,
    samples: 320,
    data: new ArrayBuffer(1280),
    firstAtMs: 0,
    readyAtMs: 0,
  };
  results.push(
    bench(
      "protocol guards (frame + input + reply)",
      500_000,
      () => {
        if (!isCaptureEvent(frame) || !isInputMessage(input) || !isSinkReply({ type: "drained" })) {
          throw new Error("guard rejected a valid message");
        }
      },
      "checks/s",
    ),
  );
}

global.gc?.();
const heapBefore = process.memoryUsage().heapUsed;
const kept = [];
for (let index = 0; index < 10_000; index++) kept.push(new FramePool(4, 1));
global.gc?.();
const heapAfter = process.memoryUsage().heapUsed;
const mb = (heapAfter - heapBefore) / (1024 * 1024);
console.log(`\nmemory: 10,000 frame pools - ${mb.toFixed(1)} MB heap delta (${kept.length} pools retained)`);
console.log(`completed ${results.length} benchmark groups`);

import assert from "node:assert/strict";
import { test } from "node:test";
import { pcm16, pcm16ToFloat32 } from "../../dist/pcm.js";
import { FramePool } from "../../dist/frame-pool.js";
import { StreamingResampler } from "../../dist/resampler.js";
import { collectEvents, workerFixture } from "./helpers.mjs";

test("PCM16 quantization round-trips every representable sample without drift", () => {
  const bytes = new ArrayBuffer(65_536 * 2);
  const view = new DataView(bytes);
  for (let index = 0; index < 65_536; index++) view.setInt16(index * 2, index - 32_768, true);
  const samples = pcm16ToFloat32(bytes);
  for (let index = 0; index < samples.length; index++) {
    assert.equal(pcm16(samples[index]) || 0, index - 32_768);
  }
});

test("frame pool acquire and release preserve the exact buffer and exhaust atomically", () => {
  const pool = new FramePool(4, 2);
  const first = pool.acquire();
  const second = pool.acquire();
  assert.ok(first);
  assert.ok(second);
  assert.equal(pool.acquire(), undefined);
  pool.release(first.buffer);
  const recycled = pool.acquire();
  assert.equal(recycled.buffer, first.buffer);
  assert.equal(pool.acquire(), undefined);
  pool.release(second.buffer);
  assert.ok(pool.acquire());
});

test("a resampler emits the exact timeline count and never more after flush", () => {
  const resampler = new StreamingResampler(48_000);
  const input = new Float32Array(48_000).fill(0.25);
  const output = [];
  resampler.push(input, (sample) => output.push(sample));
  resampler.flush((sample) => output.push(sample));
  resampler.flush((sample) => output.push(sample));
  assert.equal(output.length, 16_000);
});

test("an input offset gap is refused without emitting a partial frame", { timeout: 4000 }, async (t) => {
  const fixture = await workerFixture(t, 2);
  const events = collectEvents(fixture.output);
  fixture.send(5, new Float32Array(320).fill(0.25));
  await events.waitFor((items) => items.some((item) => item.type === "error"));
  assert.deepEqual(
    events.events.map((event) => event.type),
    ["error"],
  );
  assert.equal(events.events[0].sampleOffset, 0);
  assert.match(events.events[0].message, /input sample gap/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { StreamingResampler } from "../../dist/resampler.js";
import { FramePool } from "../../dist/frame-pool.js";
import { collectEvents, workerFixture } from "./helpers.mjs";

test("resampler flush is idempotent", () => {
  const resampler = new StreamingResampler(44_100);
  const output = [];
  resampler.push(new Float32Array(44_100).fill(0.25), (sample) => output.push(sample));
  resampler.flush((sample) => output.push(sample));
  const afterFirst = output.length;
  resampler.flush((sample) => output.push(sample));
  assert.equal(output.length, afterFirst);
  assert.equal(afterFirst, 16_000);
});

test("frame pool release/acquire repeats deterministically", () => {
  const pool = new FramePool(4, 1);
  const first = pool.acquire();
  assert.ok(first);
  assert.equal(pool.acquire(), undefined);
  pool.release(first.buffer);
  const second = pool.acquire();
  assert.equal(second.buffer, first.buffer);
  pool.release(first.buffer);
  assert.equal(pool.acquire().buffer, first.buffer);
});

test(
  "stopping a worker twice still drains exactly one end event and one drained message",
  { timeout: 4000 },
  async (t) => {
    const fixture = await workerFixture(t, 4);
    const events = collectEvents(fixture.output);
    fixture.send(0, new Float32Array(319).fill(0.25));
    fixture.stop();
    fixture.stop();
    await events.waitFor((items) => items.some((item) => item.type === "end"));
    assert.deepEqual(
      events.events.map((event) => event.type),
      ["frame", "end"],
    );
    assert.equal(events.events[0].samples, 319);
    assert.equal(events.events[0].partial, true);
    assert.equal(events.events[1].samples, 319);
  },
);

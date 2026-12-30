import assert from "node:assert/strict";
import { test } from "node:test";
import { collectEvents, workerFixture } from "./helpers.mjs";

test("worker frames arrive in sequence with contiguous sample offsets", { timeout: 4000 }, async (t) => {
  const fixture = await workerFixture(t, 4);
  const events = collectEvents(fixture.output);
  fixture.send(0, new Float32Array(319).fill(-1));
  fixture.send(319, Float32Array.of(1, 0, 0.5));
  fixture.stop();
  await events.waitFor((items) => items.some((item) => item.type === "end"));
  assert.deepEqual(
    events.events.map((event) => event.type),
    ["frame", "frame", "end"],
  );
  const [first, second, end] = events.events;
  assert.deepEqual([first.sequence, first.sampleOffset, first.samples, first.partial], [0, 0, 320, false]);
  assert.deepEqual([second.sequence, second.sampleOffset, second.samples, second.partial], [1, 320, 2, true]);
  assert.equal(end.samples, 322);
});

test("worker processes input messages in order and refuses a later gap", { timeout: 4000 }, async (t) => {
  const fixture = await workerFixture(t, 4);
  const events = collectEvents(fixture.output);
  fixture.send(0, new Float32Array(160).fill(0.25));
  fixture.send(160, new Float32Array(160).fill(0.25));
  fixture.send(999, new Float32Array(160).fill(0.25));
  await events.waitFor((items) => items.some((item) => item.type === "error"));
  assert.deepEqual(
    events.events.map((event) => event.type),
    ["frame", "error"],
  );
  assert.equal(events.events[0].samples, 320);
  assert.equal(events.events[0].sampleOffset, 0);
  assert.equal(events.events[1].sampleOffset, 320);
});

test("a gap or a mic loss is marked between two samples and starts a segment; nothing is padded", async (t) => {
  const { protocolVersion } = await import("../../dist/protocol.js");
  const fixture = await workerFixture(t, 8, protocolVersion);
  const events = collectEvents(fixture.output);
  fixture.send(0, new Float32Array(100).fill(0.25));
  fixture.mark(100, { type: "gap", samples: 1280, why: "dropped" });
  fixture.send(100, new Float32Array(400).fill(0.25));
  fixture.mark(500, { type: "micLost", why: "interrupted" });
  fixture.mark(500, { type: "hint", kind: "clipping" });
  fixture.send(500, new Float32Array(20).fill(0.25));
  fixture.stop();
  await events.waitFor((items) => items.some((item) => item.type === "end"));
  const layout = events.events.map((event) =>
    event.type === "frame"
      ? ["frame", event.sampleOffset, event.samples, event.segment]
      : [event.type, event.atSample ?? event.samples, event.segment],
  );
  assert.deepEqual(layout, [
    ["frame", 0, 100, 0],
    ["gap", 100, 1],
    ["frame", 100, 320, 1],
    ["frame", 420, 80, 1],
    ["micLost", 500, 2],
    ["hint", 500, undefined],
    ["frame", 500, 20, 2],
    ["end", 520, undefined],
  ]);
});

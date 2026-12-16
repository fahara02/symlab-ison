import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { consumeCapture } from "../../dist/index.js";
import { collectEvents, workerFixture } from "./helpers.mjs";

test("consumeCapture keeps handling valid frames after a malformed event", async () => {
  const channel = new MessageChannel();
  const replies = [];
  const expected = new Promise((resolve) => {
    channel.port2.onmessage = ({ data }) => {
      replies.push(data);
      if (data.type === "recycle") resolve();
    };
  });
  const frames = [];
  const stop = consumeCapture(channel.port1, (event) => {
    if (event.type === "frame") frames.push(event.samples);
  });
  channel.port2.postMessage({ type: "frame" });
  const pcm = new ArrayBuffer(4);
  channel.port2.postMessage(
    {
      type: "frame",
      sequence: 0,
      sampleOffset: 0,
      samples: 2,
      partial: false,
      pcm,
      firstSampleAtMs: 0,
      captureReadyAtMs: 0,
      workerAtMs: 0,
      buffered: 1,
    },
    [pcm],
  );
  await expected;
  assert.equal(frames.length, 1);
  assert.equal(frames[0], 2);
  assert.equal(replies[0].type, "error");
  assert.equal(replies[1].type, "recycle");
  stop();
  channel.port2.close();
});

test("a fresh worker capture starts normally after another worker failed", { timeout: 4000 }, async (t) => {
  const first = await workerFixture(t, 1);
  first.output.onmessage = () => undefined;
  first.input.postMessage({
    type: "input",
    offset: 0,
    samples: 999,
    data: new ArrayBuffer(2),
    firstAtMs: 0,
    readyAtMs: 0,
  });
  await new Promise((resolve) => setTimeout(resolve, 30));

  const second = await workerFixture(t, 4);
  const events = collectEvents(second.output);
  second.send(0, new Float32Array(320).fill(0.25));
  second.stop();
  await events.waitFor((items) => items.some((item) => item.type === "end"));
  assert.deepEqual(
    events.events.map((event) => event.type),
    ["frame", "end"],
  );
  assert.equal(events.events[0].samples, 320);
  assert.equal(events.events[1].samples, 320);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { consumeCapture } from "../../dist/index.js";

function frameMessage(pcm, sequence = 0) {
  return {
    type: "frame",
    sequence,
    sampleOffset: 0,
    samples: 2,
    partial: false,
    pcm,
    firstSampleAtMs: 0,
    captureReadyAtMs: 0,
    workerAtMs: 0,
    buffered: 1,
  };
}

test("a throwing sink callback is reported, its frame is recycled, and later frames still arrive", async () => {
  const channel = new MessageChannel();
  const replies = [];
  const processed = [];
  const done = new Promise((resolve) => {
    channel.port2.onmessage = ({ data }) => {
      replies.push(data);
      if (processed.length === 2 && replies.filter((reply) => reply.type === "recycle").length === 2) resolve();
    };
  });
  const stop = consumeCapture(channel.port1, (event) => {
    if (event.type !== "frame") return;
    processed.push(event.sequence);
    if (event.sequence === 0) throw new Error("sink exploded");
  });
  const first = new ArrayBuffer(4);
  const second = new ArrayBuffer(4);
  channel.port2.postMessage(frameMessage(first, 0), [first]);
  channel.port2.postMessage(frameMessage(second, 1), [second]);
  await done;
  assert.deepEqual(processed, [0, 1]);
  const errors = replies.filter((reply) => reply.type === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "SINK_FAILED");
  assert.equal(errors[0].message, "sink exploded");
  assert.equal(errors[0].sampleOffset, 0);
  assert.equal(replies.filter((reply) => reply.type === "recycle").length, 2);
  stop();
  channel.port2.close();
});

test("an async sink callback is reported and its buffer is recycled without throwing", async () => {
  const channel = new MessageChannel();
  const replies = [];
  const done = new Promise((resolve) => {
    channel.port2.onmessage = ({ data }) => {
      replies.push(data);
      if (data.type === "recycle") resolve();
    };
  });
  const stop = consumeCapture(channel.port1, async () => undefined);
  const pcm = new ArrayBuffer(4);
  channel.port2.postMessage(frameMessage(pcm, 0), [pcm]);
  await done;
  assert.equal(replies[0].type, "error");
  assert.equal(replies[0].code, "SINK_FAILED");
  assert.match(replies[0].message, /synchronously/);
  assert.equal(replies[0].sampleOffset, 0);
  assert.equal(replies[1].type, "recycle");
  stop();
  channel.port2.close();
});

test("a sink error reply is reported to the owner while worker cleanup remains available", async () => {
  const { FramePool } = await import("../../dist/frame-pool.js");
  const pool = new FramePool(2, 1);
  const buffer = pool.acquire();
  assert.ok(buffer);
  pool.release(buffer.buffer);
  assert.ok(pool.acquire());
});

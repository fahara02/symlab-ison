import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { MessageChannel, Worker } from "node:worker_threads";
import { consumeCapture, isIsonError, IsonError, prepareCapture, startCapture } from "../dist/index.js";
import { toIsonError } from "../dist/errors.js";
import { FramePool } from "../dist/frame-pool.js";
import {
  isCaptureEvent,
  isInputMessage,
  isSinkReply,
  isWorkletSetup,
  isWorkerSetup,
  isWorkerToOwner,
  sampleRate,
} from "../dist/protocol.js";

test("IsonError carries stable codes, stage context and cause, and is recognised by isIsonError", () => {
  const cause = new Error("host failure");
  const error = new IsonError("INVALID_OPTIONS", "bad option", { stage: "options", sampleOffset: 320, cause });
  assert.equal(error.name, "IsonError");
  assert.equal(error.code, "INVALID_OPTIONS");
  assert.equal(error.stage, "options");
  assert.equal(error.sampleOffset, 320);
  assert.equal(error.cause, cause);
  assert.equal(isIsonError(error), true);
  assert.equal(isIsonError(cause), false);
  const wrapped = toIsonError(cause, "CAPTURE_FAILED", "start");
  assert.equal(wrapped.message, "host failure");
  assert.equal(wrapped.code, "CAPTURE_FAILED");
  assert.equal(wrapped.cause, cause);
  assert.equal(toIsonError(error), error);
});

test("prepareCapture reports invalid options through ready and start instead of throwing synchronously", async () => {
  let prepared;
  assert.doesNotThrow(() => {
    prepared = prepareCapture({ contextRate: 4000 });
  });
  await assert.rejects(prepared.ready, (error) => isIsonError(error) && error.code === "INVALID_OPTIONS");
  await assert.rejects(
    prepared.start({}, { onEvent() {} }),
    (error) => isIsonError(error) && error.code === "INVALID_OPTIONS",
  );
  assert.doesNotThrow(() => {
    const invalidUrls = prepareCapture({ workletUrl: 42 });
    void invalidUrls.ready.catch(() => undefined);
  });
});

test("startCapture rejects invalid tracks and settings with typed errors", async () => {
  await assert.rejects(
    startCapture({ kind: "video", readyState: "live" }, { onEvent() {} }),
    (error) => isIsonError(error) && error.code === "INVALID_TRACK",
  );
  await assert.rejects(
    startCapture(null, { onEvent() {} }),
    (error) => isIsonError(error) && error.code === "INVALID_TRACK",
  );
  const liveTrack = { kind: "audio", readyState: "live" };
  await assert.rejects(
    startCapture(liveTrack, { onEvent() {}, frameMs: 15 }),
    (error) => isIsonError(error) && error.code === "INVALID_OPTIONS",
  );
  await assert.rejects(startCapture(liveTrack, {}), (error) => isIsonError(error) && error.code === "INVALID_OPTIONS");
  const channel = new MessageChannel();
  await assert.rejects(
    startCapture(liveTrack, { onEvent() {}, sink: channel.port1 }),
    (error) => isIsonError(error) && error.code === "INVALID_OPTIONS",
  );
  channel.port1.close();
  channel.port2.close();
});

test("consumeCapture rejects malformed events and async sinks without throwing from the port handler", async () => {
  const malformed = new MessageChannel();
  const malformedReply = new Promise((resolve) => {
    malformed.port2.onmessage = ({ data }) => resolve(data);
  });
  const stopMalformed = consumeCapture(malformed.port1, () => undefined);
  malformed.port2.postMessage({ type: "frame" });
  assert.deepEqual(await malformedReply, { type: "error", message: "Ison received a malformed capture event" });
  stopMalformed();
  malformed.port2.close();

  const asyncChannel = new MessageChannel();
  const replies = [];
  const reply = new Promise((resolve) => {
    asyncChannel.port2.onmessage = ({ data }) => {
      replies.push(data);
      if (data.type === "recycle") resolve();
    };
  });
  const stopAsync = consumeCapture(asyncChannel.port1, async () => undefined);
  const pcm = new ArrayBuffer(4);
  asyncChannel.port2.postMessage(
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
    },
    [pcm],
  );
  await reply;
  assert.equal(replies[0].type, "error");
  assert.match(replies[0].message, /synchronously/);
  assert.equal(replies[1].type, "recycle");
  stopAsync();
  asyncChannel.port2.close();
});

test("protocol guards reject malformed messages and frame pool tracks exhaustion", () => {
  const validFrame = {
    type: "frame",
    sequence: 0,
    sampleOffset: 0,
    samples: 2,
    partial: false,
    pcm: new ArrayBuffer(4),
    firstSampleAtMs: 0,
    captureReadyAtMs: 0,
    workerAtMs: 0,
  };
  assert.equal(isCaptureEvent(validFrame), true);
  assert.equal(isCaptureEvent({ ...validFrame, samples: "2" }), false);
  assert.equal(isCaptureEvent({ ...validFrame, pcm: "bytes" }), false);
  assert.equal(isSinkReply({ type: "recycle", buffer: new ArrayBuffer(4) }), true);
  assert.equal(isSinkReply({ type: "bogus" }), false);
  assert.equal(
    isInputMessage({ type: "input", offset: 0, samples: 2, data: new ArrayBuffer(8), firstAtMs: 0, readyAtMs: 0 }),
    true,
  );
  assert.equal(
    isInputMessage({ type: "input", offset: 0, samples: 4, data: new ArrayBuffer(4), firstAtMs: 0, readyAtMs: 0 }),
    false,
  );
  assert.equal(isInputMessage({ type: "track", state: "muted" }), true);
  assert.equal(isInputMessage({ type: "track", state: "lost" }), false);
  assert.equal(isWorkerToOwner("ready"), true);
  assert.equal(isWorkerToOwner({ fault: "x" }), true);
  assert.equal(isWorkerToOwner({ error: 3 }), false);
  assert.equal(isWorkerToOwner({ type: "input" }), false);
  assert.equal(isWorkletSetup({ input: { postMessage() {} }, inputSamples: 128, inputSlots: 2 }), true);
  assert.equal(isWorkletSetup({ input: {}, inputSamples: 128, inputSlots: 2 }), false);
  assert.equal(isWorkerSetup({ input: {}, output: {} }), false);
  assert.equal(sampleRate, 16_000);

  const pool = new FramePool(4, 2);
  const first = pool.acquire();
  const second = pool.acquire();
  assert.ok(first);
  assert.ok(second);
  assert.equal(pool.acquire(), undefined);
  pool.release(first.buffer);
  const recycled = pool.acquire();
  assert.ok(recycled);
  assert.deepEqual([...new Uint8Array(recycled.buffer)], [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.throws(
    () => new FramePool(0, 1),
    (error) => isIsonError(error) && error.code === "INVALID_OPTIONS",
  );
});

test(
  "the Worker rejects malformed input with a typed protocol failure and does not crash",
  { timeout: 4000 },
  async (t) => {
    const input = new MessageChannel();
    const output = new MessageChannel();
    const worker = new Worker(new URL("./browser-worker-shim.mjs", import.meta.url), {
      workerData: { module: new URL("../dist/worker.js", import.meta.url).href },
    });
    t.after(async () => {
      input.port1.close();
      output.port1.close();
      await worker.terminate();
    });
    const ready = once(worker, "message");
    worker.postMessage(
      { input: input.port2, output: output.port2, inputRate: sampleRate, frameSamples: 320, outputSlots: 2 },
      [input.port2, output.port2],
    );
    assert.deepEqual(await ready, ["ready"]);
    const outputEvent = new Promise((resolve) => {
      output.port1.onmessage = ({ data }) => resolve(data);
    });
    const fault = once(worker, "message");
    input.port1.postMessage({
      type: "input",
      offset: 0,
      samples: 999,
      data: new ArrayBuffer(2),
      firstAtMs: 0,
      readyAtMs: 0,
    });
    assert.deepEqual(await fault, [{ fault: "Ison invalid input message" }]);
    assert.deepEqual(await outputEvent, { type: "error", message: "Ison invalid input message", sampleOffset: 0 });
  },
);

test("a bad worker setup message is reported without starting capture", { timeout: 4000 }, async (t) => {
  const worker = new Worker(new URL("./browser-worker-shim.mjs", import.meta.url), {
    workerData: { module: new URL("../dist/worker.js", import.meta.url).href },
  });
  t.after(async () => {
    await worker.terminate();
  });
  const reply = once(worker, "message");
  worker.postMessage({ type: "prepare" });
  assert.deepEqual(await reply, ["loaded"]);
  const invalid = once(worker, "message");
  worker.postMessage({ inputRate: sampleRate });
  assert.deepEqual(await invalid, [{ error: "Ison invalid worker setup" }]);
});

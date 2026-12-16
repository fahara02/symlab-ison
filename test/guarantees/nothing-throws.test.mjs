import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { MessageChannel, Worker } from "node:worker_threads";
import { consumeCapture, isIsonError, IsonError, prepareCapture, startCapture } from "../../dist/index.js";
import { toIsonError } from "../../dist/errors.js";
import {
  isCaptureEvent,
  isInputMessage,
  isSinkReply,
  isWorkletSetup,
  isWorkerSetup,
  isWorkerToOwner,
} from "../../dist/protocol.js";
import { collectEvents, workerFixture } from "./helpers.mjs";

test("IsonError is branded and carries code, stage, offset and cause", () => {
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
  assert.equal(wrapped.cause, cause);
  assert.equal(toIsonError(error), error);
});

test("invalid setup reports typed errors instead of mixing sync throws and rejections", async () => {
  let prepared;
  assert.doesNotThrow(() => {
    prepared = prepareCapture({ contextRate: 4000 });
  });
  await assert.rejects(prepared.ready, (error) => isIsonError(error) && error.code === "INVALID_OPTIONS");
  await assert.rejects(
    prepared.start({}, { onEvent() {} }),
    (error) => isIsonError(error) && error.code === "INVALID_OPTIONS",
  );
  await assert.rejects(
    startCapture({ kind: "video", readyState: "live" }, { onEvent() {} }),
    (error) => isIsonError(error) && error.code === "INVALID_TRACK",
  );
  await assert.rejects(
    startCapture({ kind: "audio", readyState: "live" }, { onEvent() {}, frameMs: 15 }),
    (error) => isIsonError(error) && error.code === "INVALID_OPTIONS",
  );
  await assert.rejects(
    startCapture({ kind: "audio", readyState: "live" }, {}),
    (error) => isIsonError(error) && error.code === "INVALID_OPTIONS",
  );
});

test("consumeCapture rejects malformed events and async sinks without crashing the handler", async () => {
  const malformed = new MessageChannel();
  const malformedReply = new Promise((resolve) => {
    malformed.port2.onmessage = ({ data }) => resolve(data);
  });
  const stopMalformed = consumeCapture(malformed.port1, () => undefined);
  malformed.port2.postMessage({ type: "frame" });
  assert.deepEqual(await malformedReply, {
    type: "error",
    code: "PROTOCOL",
    message: "Ison received a malformed capture event",
    sampleOffset: 0,
  });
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
      buffered: 1,
    },
    [pcm],
  );
  await reply;
  assert.equal(replies[0].type, "error");
  assert.equal(replies[0].code, "SINK_FAILED");
  assert.match(replies[0].message, /synchronously/);
  assert.equal(replies[0].sampleOffset, 0);
  assert.equal(replies[1].type, "recycle");
  stopAsync();
  asyncChannel.port2.close();
});

test("protocol guards reject malformed messages and accept valid ones", () => {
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
    buffered: 1,
  };
  assert.equal(isCaptureEvent(validFrame), true);
  assert.equal(isCaptureEvent({ ...validFrame, samples: "2" }), false);
  assert.equal(isCaptureEvent({ ...validFrame, pcm: "bytes" }), false);
  assert.equal(isCaptureEvent({ ...validFrame, buffered: undefined }), false);
  assert.equal(isSinkReply({ type: "recycle", buffer: new ArrayBuffer(4) }), true);
  assert.equal(isSinkReply({ type: "bogus" }), false);
  assert.equal(isSinkReply({ type: "error", code: "SINK_FAILED", message: "x", sampleOffset: 0 }), true);
  assert.equal(isSinkReply({ type: "error", message: "x" }), false);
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
  assert.equal(isWorkerToOwner({ fault: "x" }), false);
  assert.equal(isWorkerToOwner({ fault: { code: "PROTOCOL", message: "x", sampleOffset: 0 } }), true);
  assert.equal(isWorkerToOwner({ error: 3 }), false);
  assert.equal(isCaptureEvent({ type: "context", state: "suspended" }), true);
  assert.equal(isCaptureEvent({ type: "context", state: "closed" }), false);
  assert.equal(isWorkletSetup({ input: { postMessage() {} }, inputSamples: 128, inputSlots: 2 }), true);
  assert.equal(isWorkletSetup({ input: { postMessage() {} }, inputSamples: 128, inputSlots: 2, version: 999 }), false);
  assert.equal(isWorkletSetup({ input: {}, inputSamples: 128, inputSlots: 2 }), false);
  assert.equal(isWorkerSetup({ input: {}, output: {} }), false);
});

test("the Worker rejects malformed input with a typed protocol failure", { timeout: 4000 }, async (t) => {
  const fixture = await workerFixture(t, 2);
  fixture.output.onmessage = () => undefined;
  const fault = once(fixture.worker, "message");
  fixture.input.postMessage({
    type: "input",
    offset: 0,
    samples: 999,
    data: new ArrayBuffer(2),
    firstAtMs: 0,
    readyAtMs: 0,
  });
  assert.deepEqual(await fault, [
    { fault: { code: "PROTOCOL", message: "Ison invalid input message", sampleOffset: 0 } },
  ]);
});

test("a bad worker setup message is reported without starting capture", { timeout: 4000 }, async (t) => {
  const worker = new Worker(new URL("../browser-worker-shim.mjs", import.meta.url), {
    workerData: { module: new URL("../../dist/worker.js", import.meta.url).href },
  });
  t.after(async () => {
    await worker.terminate();
  });
  const reply = once(worker, "message");
  worker.postMessage({ type: "prepare" });
  assert.deepEqual(await reply, ["loaded"]);
  const invalid = once(worker, "message");
  worker.postMessage({ inputRate: 16_000 });
  assert.deepEqual(await invalid, [
    { error: { code: "PROTOCOL", message: "Ison invalid worker setup", sampleOffset: 0 } },
  ]);
});

test("worker fatal failure settles with the terminal error and preserves offset", { timeout: 4000 }, async (t) => {
  const fixture = await workerFixture(t, 1);
  const events = collectEvents(fixture.output);
  fixture.send(0, new Float32Array(320));
  fixture.send(320, new Float32Array(320));
  await events.waitFor((items) => items.some((item) => item.type === "error"));
  const error = events.events.at(-1);
  assert.equal(error.type, "error");
  assert.equal(error.code, "BUFFER_EXHAUSTED");
  assert.equal(error.message, "Ison output buffer exhausted");
  assert.equal(error.sampleOffset, 320);
});

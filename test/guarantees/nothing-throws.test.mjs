import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { MessageChannel, Worker } from "node:worker_threads";
import { consumeCapture, isIsonError, IsonError, prepareCapture, startCapture } from "../../dist/index.js";
import { toIsonError } from "../../dist/errors.js";
import {
  isCaptureEvent,
  isCaptureMark,
  isInputMessage,
  isOwnerNoteMessage,
  isOwnerSwitchMessage,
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

test("mark guards accept every documented mark and refuse malformed ones", () => {
  const device = { deviceId: "a", groupId: "g", label: "" };
  const valid = [
    { type: "deviceChange", atSample: 0, segment: 1, from: device, to: device, sampleRate: 48_000 },
    { type: "micLost", atSample: 5, segment: 2, why: "interrupted" },
    { type: "gap", atSample: 5, segment: 3, samples: 160, why: "drift" },
    { type: "processing", atSample: 0, echoCancellation: true, noiseSuppression: null, autoGainControl: false },
    { type: "processingForced", atSample: 0, which: "noiseSuppression" },
    { type: "hint", atSample: 9, kind: "tooQuiet" },
  ];
  for (const mark of valid) {
    assert.equal(isCaptureMark(mark), true, mark.type);
    assert.equal(isCaptureEvent(mark), true, mark.type);
  }
  const invalid = [
    { ...valid[0], from: { deviceId: 1 } },
    { ...valid[1], why: "stolen" },
    { ...valid[1], segment: -1 },
    { ...valid[2], samples: 0 },
    { ...valid[3], echoCancellation: "on" },
    { ...valid[4], which: "reverb" },
    { ...valid[5], kind: "loud" },
    { ...valid[5], atSample: 1.5 },
  ];
  for (const mark of invalid) assert.equal(isCaptureEvent(mark), false, JSON.stringify(mark));
  assert.equal(isInputMessage({ type: "mark", at: 3, mark: { type: "gap", samples: 2, why: "dropped" } }), true);
  assert.equal(isInputMessage({ type: "mark", at: -1, mark: { type: "hint", kind: "clipping" } }), false);
  assert.equal(isInputMessage({ type: "mark", at: 0, mark: { type: "hint", kind: "noWakeLock" } }), false);
  assert.equal(isInputMessage({ type: "handOver" }), true);
  assert.equal(isOwnerNoteMessage({ type: "note", note: { type: "hint", kind: "noWakeLock" } }), true);
  assert.equal(isOwnerNoteMessage({ type: "note", note: { type: "hint", kind: "clipping" } }), false);
  const port = { postMessage() {} };
  const processing = { echoCancellation: null, noiseSuppression: null, autoGainControl: null };
  const switchMessage = {
    type: "switch",
    input: port,
    from: device,
    to: device,
    sampleRate: 0,
    processing,
    forced: [],
  };
  assert.equal(isOwnerSwitchMessage(switchMessage), true);
  assert.equal(isOwnerSwitchMessage({ ...switchMessage, forced: ["reverb"] }), false);
  assert.equal(isWorkerToOwner("switched"), true);
});

test("a bad Sankshep or mark option is a typed rejection and never a synchronous throw", async () => {
  const track = { kind: "audio", readyState: "live" };
  const cases = [
    [{ onEvent() {}, sankshep: { bitrate: 1 } }, "INVALID_OPTIONS"],
    [{ onEvent() {}, quietDb: 5 }, "INVALID_OPTIONS"],
    [{ onEvent() {}, wakeLock: "yes" }, "INVALID_OPTIONS"],
    [{ onEvent() {}, whenTrackEnds: "later" }, "INVALID_OPTIONS"],
    [{ onEvent() {}, processing: { reverb: false } }, "INVALID_OPTIONS"],
  ];
  for (const [options, code] of cases) {
    let started;
    assert.doesNotThrow(() => {
      started = startCapture(track, options);
    });
    await assert.rejects(started, (error) => isIsonError(error) && error.code === code);
  }
});

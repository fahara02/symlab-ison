import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { MessageChannel, Worker } from "node:worker_threads";
import { consumeCapture } from "../dist/index.js";
import { protocolVersion } from "../dist/protocol.js";
import { collectEvents } from "./guarantees/helpers.mjs";

async function fixture(t, outputSlots = 4, observeRecycle = false, version) {
  const input = new MessageChannel();
  const output = new MessageChannel();
  const worker = new Worker(new URL("./browser-worker-shim.mjs", import.meta.url), {
    workerData: { module: new URL("../dist/worker.js", import.meta.url).href, observeRecycle },
  });
  t.after(async () => {
    input.port1.close();
    output.port1.close();
    await worker.terminate();
  });
  const ready = once(worker, "message");
  worker.postMessage(
    {
      input: input.port2,
      output: output.port2,
      inputRate: 16_000,
      frameSamples: 320,
      outputSlots,
      ...(version === undefined ? {} : { version }),
    },
    [input.port2, output.port2],
  );
  assert.deepEqual(await ready, ["ready"]);
  return {
    worker,
    output: output.port1,
    input: input.port1,
    send(offset, values) {
      input.port1.postMessage(
        {
          type: "input",
          offset,
          samples: values.length,
          data: values.buffer,
          firstAtMs: 0,
          readyAtMs: 0,
        },
        [values.buffer],
      );
    },
    stop() {
      input.port1.postMessage({ type: "stop" });
    },
  };
}

test("The Worker sends little-endian PCM and drains exactly one tail", { timeout: 3000 }, async (t) => {
  const capture = await fixture(t);
  const events = [];
  consumeCapture(capture.output, (event) => {
    events.push(event.type === "frame" ? { ...event, pcm: event.pcm.slice(0, event.samples * 2) } : event);
  });
  const ended = once(capture.worker, "message");
  capture.send(0, new Float32Array(319).fill(-1));
  capture.send(319, Float32Array.of(1, 0, 0.5));
  capture.stop();
  assert.deepEqual(await ended, ["drained"]);
  assert.deepEqual(
    events.map((event) => event.type),
    ["frame", "frame", "end"],
  );
  const [full, partial, end] = events;
  assert.deepEqual([full.sequence, full.sampleOffset, full.samples, full.partial], [0, 0, 320, false]);
  assert.deepEqual([partial.sequence, partial.sampleOffset, partial.samples, partial.partial], [1, 320, 2, true]);
  assert.deepEqual([...new Uint8Array(full.pcm).slice(-4)], [0, 128, 255, 127]);
  assert.deepEqual([...new Uint8Array(partial.pcm)], [0, 0, 0, 64]);
  assert.equal(end.samples, 322);
});

test("A stalled sink receives a terminal error at the first unsent offset", { timeout: 3000 }, async (t) => {
  const capture = await fixture(t, 1);
  const failed = once(capture.worker, "message");
  capture.send(0, new Float32Array(320));
  capture.send(320, new Float32Array(320));
  assert.deepEqual(await failed, [
    {
      fault: { code: "BUFFER_EXHAUSTED", message: "Ison output buffer exhausted", sampleOffset: 320 },
    },
  ]);
  const terminal = once(capture.worker, "message");
  const events = [];
  consumeCapture(capture.output, (event) => {
    events.push(event);
  });
  assert.deepEqual(await terminal, [
    {
      error: { code: "BUFFER_EXHAUSTED", message: "Ison output buffer exhausted", sampleOffset: 320 },
    },
  ]);
  assert.deepEqual(
    events.map((event) => event.type),
    ["frame", "error"],
  );
  assert.equal(events.at(-1).code, "BUFFER_EXHAUSTED");
  assert.equal(events.at(-1).sampleOffset, 320);
});

test("The Worker preserves exact bytes and offsets for 30 minutes of samples", { timeout: 45000 }, async (t) => {
  const outputSlots = 4;
  const capture = await fixture(t, outputSlots, true);
  const count = (30 * 60 * 16_000) / 320;
  let sent = 0,
    received = 0,
    end;
  consumeCapture(capture.output, (event) => {
    if (event.type === "end") end = event.samples;
    if (event.type !== "frame") return;
    assert.equal(event.sequence, received);
    assert.equal(event.sampleOffset, received * 320);
    assert.equal(event.samples, 320);
    const bytes = new DataView(event.pcm);
    const expected = received % 2 ? 16_384 : -16_384;
    for (let i = 0; i < event.samples; i++) assert.equal(bytes.getInt16(i * 2, true), expected);
    received++;
    if (received === count) capture.stop();
  });
  const drained = new Promise((resolve, reject) => {
    capture.worker.on("error", reject);
    capture.worker.on("message", (message) => {
      if (message === "recycled" && sent < count) send();
      if (message === "drained") resolve();
      if (message.fault || message.error) {
        reject(new Error((message.fault ?? message.error).message));
      }
    });
  });
  function send() {
    capture.send(sent * 320, new Float32Array(320).fill(sent % 2 ? 0.5 : -0.5));
    sent++;
  }
  for (let i = 0; i < outputSlots; i++) send();
  await drained;
  assert.equal(received, count);
  assert.equal(end, 30 * 60 * 16_000);
});

test("A malformed sink reply fails with PROTOCOL and the current offset", { timeout: 3000 }, async (t) => {
  const capture = await fixture(t, 2);
  const events = [];
  capture.output.onmessage = ({ data }) => events.push(data);
  const fault = once(capture.worker, "message");
  capture.output.postMessage({ type: "bogus" });
  assert.deepEqual(await fault, [{ fault: { code: "PROTOCOL", message: "Ison invalid sink reply", sampleOffset: 0 } }]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const error = events.find((event) => event.type === "error");
  assert.equal(error.code, "PROTOCOL");
  assert.equal(error.sampleOffset, 0);
});

test("A wrong-size recycled buffer fails with PROTOCOL at the bad reply", { timeout: 3000 }, async (t) => {
  const capture = await fixture(t, 2);
  const fault = once(capture.worker, "message");
  capture.output.onmessage = ({ data }) => {
    if (data.type === "frame") capture.output.postMessage({ type: "recycle", buffer: new ArrayBuffer(10) });
  };
  capture.send(0, new Float32Array(320));
  assert.deepEqual(await fault, [
    { fault: { code: "PROTOCOL", message: "Ison frame pool received a buffer of the wrong size", sampleOffset: 320 } },
  ]);
});

test("Extra recycles beyond handed-out buffers fail with PROTOCOL", { timeout: 3000 }, async (t) => {
  const capture = await fixture(t, 2);
  const fault = once(capture.worker, "message");
  let frames = 0;
  capture.output.onmessage = ({ data }) => {
    if (data.type !== "frame") return;
    frames++;
    capture.output.postMessage({ type: "recycle", buffer: data.pcm }, [data.pcm]);
    if (frames === 2) {
      for (let index = 0; index < 1000; index++) {
        capture.output.postMessage({ type: "recycle", buffer: new ArrayBuffer(640) });
      }
    }
  };
  capture.send(0, new Float32Array(320));
  capture.send(320, new Float32Array(320));
  const message = await fault;
  assert.equal(message[0].fault.code, "PROTOCOL");
  assert.match(message[0].fault.message, /not handed out/);
  assert.equal(message[0].fault.sampleOffset, 640);
});

test("Frames report how many buffers are waiting when they are sent", { timeout: 3000 }, async (t) => {
  const capture = await fixture(t, 8);
  const events = collectEvents(capture.output);
  for (let index = 0; index < 5; index++) capture.send(index * 320, new Float32Array(320));
  await events.waitFor((items) => items.filter((item) => item.type === "frame").length === 5);
  const buffered = events.events.filter((event) => event.type === "frame").map((event) => event.buffered);
  assert.deepEqual(buffered, [1, 2, 3, 4, 5]);
});

test("Context events are forwarded only when the worker protocol matches", { timeout: 3000 }, async (t) => {
  const legacy = await fixture(t, 4);
  const legacyEvents = collectEvents(legacy.output);
  legacy.worker.postMessage({ type: "context", state: "suspended" });
  legacy.send(0, new Float32Array(320));
  legacy.stop();
  await legacyEvents.waitFor((items) => items.some((item) => item.type === "end"));
  assert.deepEqual(
    legacyEvents.events.map((event) => event.type),
    ["frame", "end"],
  );

  const modern = await fixture(t, 4, false, protocolVersion);
  const modernEvents = collectEvents(modern.output);
  modern.worker.postMessage({ type: "context", state: "suspended" });
  await modernEvents.waitFor((items) => items.length >= 1);
  modern.worker.postMessage({ type: "context", state: "running" });
  await modernEvents.waitFor((items) => items.length >= 2);
  modern.send(0, new Float32Array(320));
  modern.stop();
  await modernEvents.waitFor((items) => items.some((item) => item.type === "end"));
  assert.deepEqual(modernEvents.events.slice(0, 2), [
    { type: "context", state: "suspended" },
    { type: "context", state: "running" },
  ]);
  assert.deepEqual(
    modernEvents.events.map((event) => event.type),
    ["context", "context", "frame", "end"],
  );
});

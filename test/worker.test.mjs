import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { MessageChannel, Worker } from "node:worker_threads";
import { consumeCapture } from "../dist/index.js";

async function fixture(t, outputSlots = 4, observeRecycle = false) {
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
  assert.deepEqual([...new Uint8Array(partial.pcm)], [0, 0, 255, 63]);
  assert.equal(end.samples, 322);
});

test("A stalled sink receives a terminal error at the first unsent offset", { timeout: 3000 }, async (t) => {
  const capture = await fixture(t, 1);
  const failed = once(capture.worker, "message");
  capture.send(0, new Float32Array(320));
  capture.send(320, new Float32Array(320));
  assert.deepEqual(await failed, [{ fault: "Ison output buffer exhausted" }]);
  const terminal = once(capture.worker, "message");
  const events = [];
  consumeCapture(capture.output, (event) => {
    events.push(event);
  });
  assert.deepEqual(await terminal, [{ error: "Ison output buffer exhausted" }]);
  assert.deepEqual(
    events.map((event) => event.type),
    ["frame", "error"],
  );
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
    const expected = received % 2 ? 16_383 : -16_384;
    for (let i = 0; i < event.samples; i++) assert.equal(bytes.getInt16(i * 2, true), expected);
    received++;
    if (received === count) capture.stop();
  });
  const drained = new Promise((resolve, reject) => {
    capture.worker.on("error", reject);
    capture.worker.on("message", (message) => {
      if (message === "recycled" && sent < count) send();
      if (message === "drained") resolve();
      if (message.fault || message.error) reject(new Error(message.fault ?? message.error));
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

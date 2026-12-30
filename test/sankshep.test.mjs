import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { MessageChannel, Worker } from "node:worker_threads";
import { chooseCodec, consumeCapture, isIsonError, requestSankshep } from "../dist/index.js";
import { isCaptureEvent, isSinkReply, protocolVersion } from "../dist/protocol.js";
import { defaultPreSkip, encoderConfig, preSkipOf } from "../dist/sankshep-encoder.js";
import { resolveSettings } from "../dist/settings.js";
import { workerSetup } from "../dist/tap.js";

const sink = { onEvent: () => {} };

/** A worker capture with Sankshep settings (or none) and a fake encoder behaviour (or no encoder at all). */
async function fixture(t, { sankshep, fakeEncoder, version = protocolVersion } = {}) {
  const input = new MessageChannel();
  const output = new MessageChannel();
  const worker = new Worker(new URL("./browser-worker-shim.mjs", import.meta.url), {
    workerData: { module: new URL("../dist/worker.js", import.meta.url).href, fakeEncoder },
  });
  t.after(async () => {
    input.port1.close();
    output.port1.close();
    await worker.terminate();
  });
  const ready = once(worker, "message");
  const setup = { input: input.port2, output: output.port2, inputRate: 16_000, frameSamples: 320, outputSlots: 4 };
  worker.postMessage({ ...setup, ...(version === "none" ? {} : { version }), ...(sankshep ? { sankshep } : {}) }, [
    input.port2,
    output.port2,
  ]);
  assert.deepEqual(await ready, ["ready"]);
  const events = [];
  consumeCapture(output.port1, (event) => events.push(event));
  return {
    events,
    port: output.port1,
    input: input.port1,
    async waitFor(predicate, timeoutMs = 3000) {
      const started = Date.now();
      while (!predicate(events)) {
        if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for worker events");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  };
}

const ramp = (length, from = 0) => Int16Array.from({ length }, (_, index) => ((from + index) * 37) % 30_000);

function encode(capture, id, atSample, pcm) {
  requestSankshep(capture.port, { type: "encode", id, atSample, codec: "opus", pcm: pcm.buffer, samples: pcm.length });
}

/** The fake decoder: concatenates each packet's samples after "SKF0" and keeps preSkip .. preSkip + samples. */
function fakeDecode(part) {
  const samples = [];
  for (const packet of part.packets) {
    const bytes = new Uint8Array(packet);
    assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), "SKF0");
    const view = new DataView(packet, 4);
    for (let at = 0; at < view.byteLength; at += 2) samples.push(view.getInt16(at, true));
  }
  return samples.slice(part.preSkip, part.preSkip + part.samples);
}

const encoded = (events) => events.filter((event) => event.type === "encoded");
const marks = (events) => events.filter((event) => event.type === "sankshep");

// covers: REQ-SANKSHEP-001
test("Sankshep is off by default, and asked for by sankshep or the old encoding opus", () => {
  assert.equal(resolveSettings(sink).sankshep, undefined);
  assert.equal(resolveSettings({ ...sink, encoding: "pcm" }).sankshep, undefined);
  assert.deepEqual(resolveSettings({ ...sink, sankshep: true }).sankshep, { bitrate: 24_000 });
  assert.deepEqual(resolveSettings({ ...sink, sankshep: { bitrate: 32_000 } }).sankshep, { bitrate: 32_000 });
  assert.deepEqual(resolveSettings({ ...sink, encoding: "opus" }).sankshep, { bitrate: 24_000 });
  assert.equal(resolveSettings({ ...sink, encoding: "opus", sankshep: false }).sankshep, undefined);
  for (const sankshep of [{ bitrate: 16_000 }, { bitrate: 40_000 }, { bitrate: 24_000.5 }, "yes", 1]) {
    assert.throws(
      () => resolveSettings({ ...sink, sankshep }),
      (error) => isIsonError(error) && error.code === "INVALID_OPTIONS",
    );
  }
  assert.throws(
    () => resolveSettings({ ...sink, encoding: "flac" }),
    (error) => error.code === "INVALID_OPTIONS",
  );
  const port = { postMessage() {} };
  assert.equal(workerSetup(port, port, resolveSettings(sink)).sankshep, undefined);
  assert.equal(workerSetup(port, port, resolveSettings(sink)).version, 4);
  assert.deepEqual(workerSetup(port, port, resolveSettings({ ...sink, sankshep: true })).sankshep, { bitrate: 24_000 });
});

// covers: REQ-SANKSHEP-002
test("A part is encoded as one fresh stream that decodes to exactly its samples", { timeout: 10_000 }, async (t) => {
  const capture = await fixture(t, { sankshep: { bitrate: 32_000 }, fakeEncoder: "ok" });
  await capture.waitFor((events) => marks(events).length === 1);
  assert.deepEqual(marks(capture.events)[0], { type: "sankshep", atSample: 0, codec: "opus", why: "available" });
  const first = ramp(1000);
  const second = ramp(640, 1000);
  encode(capture, 1, 0, first);
  encode(capture, 2, 1000, second);
  await capture.waitFor((events) => encoded(events).length === 2);
  const [a, b] = encoded(capture.events);
  assert.deepEqual([a.id, a.atSample, a.codec, a.samples, a.preSkip], [1, 0, "opus", 1000, 0]);
  assert.deepEqual([b.id, b.atSample, b.codec, b.samples], [2, 1000, "opus", 640]);
  assert.deepEqual(fakeDecode(a), [...ramp(1000)]);
  assert.deepEqual(fakeDecode(b), [...ramp(640, 1000)]);
  assert.equal(a.packets.length, Math.ceil((1000 + 320) / 320), "the samples, then one frame of zeros");
  assert.ok(isCaptureEvent(a));
  // One switch to Sankshep at the first part; the second part needs none.
  assert.deepEqual(marks(capture.events).slice(1), [{ type: "sankshep", atSample: 0, codec: "opus", why: "switched" }]);
  // A part that stays PCM marks the switch back and gets no answer.
  requestSankshep(capture.port, { type: "encode", id: 3, atSample: 1640, codec: "pcm", samples: 320 });
  await capture.waitFor((events) => marks(events).length === 3);
  assert.deepEqual(marks(capture.events)[2], { type: "sankshep", atSample: 1640, codec: "pcm", why: "switched" });
  assert.equal(encoded(capture.events).length, 2);
});

// covers: REQ-SANKSHEP-003
test("Where the browser cannot encode, the start mark says so and every part stays PCM", async (t) => {
  for (const fakeEncoder of ["unsupported", "rejects", undefined]) {
    const capture = await fixture(t, { sankshep: { bitrate: 24_000 }, fakeEncoder });
    await capture.waitFor((events) => marks(events).length === 1);
    assert.deepEqual(marks(capture.events)[0], { type: "sankshep", atSample: 0, codec: "pcm", why: "unsupported" });
    encode(capture, 7, 0, ramp(320));
    await capture.waitFor((events) => encoded(events).length === 1);
    const [part] = encoded(capture.events);
    assert.deepEqual(part, {
      type: "encoded",
      id: 7,
      atSample: 0,
      codec: "pcm",
      samples: 320,
      preSkip: 0,
      packets: [],
      why: "unsupported",
    });
    assert.equal(marks(capture.events).length, 1, "no switch: the part stayed PCM");
  }
});

// covers: REQ-SANKSHEP-004
test("An encoder that fails or hangs marks failed, and every later part is PCM", { timeout: 20_000 }, async (t) => {
  for (const fakeEncoder of ["error", "hang"]) {
    const capture = await fixture(t, { sankshep: { bitrate: 24_000 }, fakeEncoder });
    encode(capture, 1, 320, ramp(320));
    encode(capture, 2, 640, ramp(320));
    await capture.waitFor((events) => encoded(events).length === 2, 12_000);
    assert.deepEqual(
      encoded(capture.events).map((part) => [part.id, part.codec, part.why]),
      [
        [1, "pcm", "failed"],
        [2, "pcm", "failed"],
      ],
    );
    assert.deepEqual(
      marks(capture.events).map((mark) => [mark.atSample, mark.codec, mark.why]),
      [
        [0, "opus", "available"],
        [320, "opus", "switched"],
        [320, "pcm", "failed"],
      ],
    );
  }
});

// covers: REQ-SANKSHEP-005
test("Off by default: no mark, frames say pcm, and a request is answered PCM with why off", async (t) => {
  const capture = await fixture(t, { fakeEncoder: "ok" });
  capture.input.postMessage(
    { type: "input", offset: 0, samples: 320, data: new Float32Array(320).buffer, firstAtMs: 0, readyAtMs: 0 },
    [],
  );
  encode(capture, 4, 0, ramp(320));
  await capture.waitFor((events) => encoded(events).length === 1 && events.some((event) => event.type === "frame"));
  const frame = capture.events.find((event) => event.type === "frame");
  assert.equal(frame.codec, "pcm");
  assert.equal(encoded(capture.events)[0].why, "off");
  assert.equal(marks(capture.events).length, 0);
  // A frame without `codec` (Ison 1.4) is still a frame; one with another codec is not.
  const { codec: _codec, ...older } = { ...frame, pcm: new ArrayBuffer(640) };
  assert.ok(isCaptureEvent(older));
  assert.equal(isCaptureEvent({ ...older, codec: "opus" }), false);
});

// covers: REQ-SANKSHEP-005
test("A host of an older protocol gets no marks, and its requests are still answered", async (t) => {
  const capture = await fixture(t, { sankshep: { bitrate: 24_000 }, fakeEncoder: "ok", version: "none" });
  encode(capture, 1, 0, ramp(400));
  await capture.waitFor((events) => encoded(events).length === 1);
  assert.equal(encoded(capture.events)[0].codec, "opus");
  assert.equal(marks(capture.events).length, 0);
});

// covers: REQ-SANKSHEP-006
test("The policy chooses Sankshep on a weak link or a grown backlog, PCM otherwise", () => {
  assert.equal(chooseCodec({ linkWeak: false, backlogMs: 0 }), "pcm");
  assert.equal(chooseCodec({ linkWeak: true, backlogMs: 0 }), "opus");
  assert.equal(chooseCodec({ linkWeak: false, backlogMs: 9_999 }), "pcm");
  assert.equal(chooseCodec({ linkWeak: false, backlogMs: 10_000 }), "opus");
  assert.equal(chooseCodec({ linkWeak: false, backlogMs: 3_000 }, { backlogMs: 2_000 }), "opus");
});

// covers: REQ-SANKSHEP-007
test("Encode requests and answers are checked at the port", () => {
  const port = {
    sent: [],
    postMessage(message, transfer) {
      this.sent.push([message, transfer]);
    },
  };
  const pcm = new Int16Array(320);
  requestSankshep(port, { type: "encode", id: 1, atSample: 0, codec: "opus", pcm: pcm.buffer, samples: 320 });
  assert.equal(port.sent[0][1][0], pcm.buffer, "the part's buffer is transferred");
  const bad = [
    { type: "encode", id: -1, atSample: 0, codec: "opus", pcm: new ArrayBuffer(640), samples: 320 },
    { type: "encode", id: 1, atSample: 0, codec: "opus", pcm: new ArrayBuffer(10), samples: 320 },
    { type: "encode", id: 1, atSample: 0, codec: "opus", samples: 320 },
    { type: "encode", id: 1, atSample: 0, codec: "pcm", pcm: new ArrayBuffer(640), samples: 320 },
    { type: "encode", id: 1, atSample: 0, codec: "flac", samples: 0 },
    { type: "encode", id: 1, atSample: 0, codec: "opus", pcm: new ArrayBuffer(960_002), samples: 480_001 },
  ];
  for (const request of bad) {
    assert.equal(isSinkReply(request), false);
    assert.throws(
      () => requestSankshep(port, request),
      (error) => error.code === "INVALID_OPTIONS",
    );
  }
  const part = { type: "encoded", id: 1, atSample: 0, codec: "opus", samples: 1, preSkip: 0, packets: [] };
  assert.equal(isCaptureEvent(part), false, "an opus part has packets");
  assert.equal(isCaptureEvent({ ...part, codec: "pcm", why: "off" }), true);
  assert.equal(isCaptureEvent({ ...part, codec: "pcm" }), false, "a pcm answer says why");
  assert.equal(isCaptureEvent({ type: "sankshep", atSample: 0, codec: "opus", why: "maybe" }), false);
});

// covers: REQ-SANKSHEP-002
test("Mono 16 kHz, 20 ms frames, the asked bitrate; the pre-skip read from the header", () => {
  assert.deepEqual(encoderConfig(28_000), {
    codec: "opus",
    sampleRate: 16_000,
    numberOfChannels: 1,
    bitrate: 28_000,
    opus: { frameDuration: 20_000, format: "ogg" },
  });
  const head = new Uint8Array(19);
  head.set([..."OpusHead"].map((c) => c.charCodeAt(0)));
  new DataView(head.buffer).setUint16(10, 312, true);
  assert.equal(preSkipOf(head.buffer), 104);
  assert.equal(preSkipOf(new Uint8Array([0, ...head]).subarray(1)), 104);
  new DataView(head.buffer).setUint16(10, 0, true);
  assert.equal(preSkipOf(head), 0);
  assert.equal(preSkipOf(undefined), defaultPreSkip);
  assert.equal(preSkipOf(new Uint8Array(19)), defaultPreSkip);
});

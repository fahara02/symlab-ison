import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareCapture, startCapture } from "../dist/index.js";
import { pcm16 } from "../dist/pcm.js";
import { StreamingResampler } from "../dist/resampler.js";
import { audioHost, fakeTrack, recorder, waitUntil } from "./audio-host.mjs";

const at16k = { sampleRate: 16_000 };
const tone = (index) => ((index % 50) - 25) / 100;
const pause = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

/** Renders 16 kHz quanta in batches, waiting each time for the frames, so buffers come back as in a browser. */
async function renderPaced(host, track, record, count, value, options) {
  const received = () => record.of("frame").reduce((total, frame) => total + frame.samples, 0);
  const start = received();
  for (let done = 0; done < count; done += 100) {
    const batch = Math.min(100, count - done);
    host.render(track, batch, value, options);
    const target = start + (done + batch) * 128 - 2 * 320;
    await waitUntil(() => received() >= target, 4000);
  }
}

function frameLayout(events) {
  return events
    .filter((event) => event.type === "frame")
    .map(({ sampleOffset, samples, segment, partial }) => [sampleOffset, samples, segment, partial]);
}

function assertContiguous(events) {
  let next = 0;
  for (const frame of events.filter((event) => event.type === "frame")) {
    assert.equal(frame.sampleOffset, next, "offsets never skip or repeat");
    next += frame.samples;
  }
  return next;
}

test("A track that reports 48 kHz gets a 48 kHz context, and Ison's own filter converts", async (t) => {
  const host = audioHost(t);
  const track = fakeTrack({ settings: { sampleRate: 48_000 } });
  const record = recorder();
  const capture = await startCapture(track, { onEvent: record.onEvent, timeoutMs: 2000 });
  assert.equal(capture.contextRate, 48_000);
  assert.deepEqual(
    host.contexts.map((context) => context.sampleRate),
    [48_000],
  );
  host.render(track, 30, tone);
  await capture.stop();
  assert.equal(record.events.at(-1).samples, 1280);
  const expected = [];
  const resampler = new StreamingResampler(48_000);
  const input = Float32Array.from({ length: 30 * 128 }, (_, index) => tone(index));
  for (let at = 0; at < input.length; at += 128) resampler.push(input.subarray(at, at + 128), (v) => expected.push(v));
  resampler.flush((v) => expected.push(v));
  const received = record.of("frame").flatMap((frame) => [...new Int16Array(frame.pcm)]);
  assert.deepEqual(received, expected.map(pcm16), "the worklet's samples are the converter's, bit for bit");
});

test("A prepared 16 kHz graph moves to the track's own rate at start and keeps its worker", async (t) => {
  const host = audioHost(t);
  const warm = prepareCapture();
  await warm.ready;
  const track = fakeTrack({ settings: { sampleRate: 44_100 } });
  const capture = await warm.start(track, { onEvent() {}, timeoutMs: 2000 });
  assert.equal(capture.contextRate, 44_100);
  assert.deepEqual(
    host.contexts.map(({ sampleRate, closeCount }) => [sampleRate, closeCount]),
    [
      [16_000, 1],
      [44_100, 0],
    ],
  );
  await capture.stop();
  assert.equal(host.contexts[1].closeCount, 1);
});

test("getSettings is reported, and processing forced on against the profile is marked", async (t) => {
  audioHost(t);
  const track = fakeTrack({
    settings: { ...at16k, echoCancellation: true, noiseSuppression: false, autoGainControl: true },
    constraints: { echoCancellation: { exact: false }, autoGainControl: { ideal: true } },
  });
  const record = recorder();
  const capture = await startCapture(track, {
    onEvent: record.onEvent,
    processing: { autoGainControl: false },
    timeoutMs: 2000,
  });
  await waitUntil(() => record.of("processingForced").length === 2);
  await capture.stop();
  assert.deepEqual(record.of("processing"), [
    { type: "processing", atSample: 0, echoCancellation: true, noiseSuppression: false, autoGainControl: true },
  ]);
  assert.deepEqual(record.of("processingForced"), [
    { type: "processingForced", atSample: 0, which: "echoCancellation" },
    { type: "processingForced", atSample: 0, which: "autoGainControl" },
  ]);
});

test("A muted track is a micLost mark at the exact sample, and a new segment starts there", async (t) => {
  const host = audioHost(t);
  const track = fakeTrack({ settings: at16k });
  const record = recorder();
  const capture = await startCapture(track, { onEvent: record.onEvent, timeoutMs: 2000 });
  host.render(track, 3);
  track.dispatchEvent(new Event("mute"));
  await waitUntil(() => record.of("micLost").length === 1);
  track.dispatchEvent(new Event("unmute"));
  host.render(track, 3);
  await capture.stop();
  assert.deepEqual(record.of("micLost"), [{ type: "micLost", atSample: 384, segment: 1, why: "muted" }]);
  assert.deepEqual(frameLayout(record.events), [
    [0, 320, 0, false],
    [320, 64, 0, true],
    [384, 320, 1, false],
    [704, 64, 1, true],
  ]);
  const types = record.events.map((event) => event.type);
  assert.ok(types.indexOf("micLost") > types.indexOf("frame") && types.lastIndexOf("frame") > types.indexOf("micLost"));
});

test("An interrupted context is one micLost until the audio is back; a later loss is another", async (t) => {
  const host = audioHost(t);
  const track = fakeTrack({ settings: at16k });
  const record = recorder();
  const capture = await startCapture(track, { onEvent: record.onEvent, timeoutMs: 2000 });
  const context = host.contexts[0];
  host.render(track, 2);
  context.state = "interrupted";
  context.dispatchEvent(new Event("statechange"));
  context.state = "suspended";
  context.dispatchEvent(new Event("statechange"));
  await waitUntil(() => record.of("context").length === 2);
  context.state = "running";
  context.dispatchEvent(new Event("statechange"));
  host.render(track, 2);
  track.dispatchEvent(new Event("mute"));
  await waitUntil(() => record.of("micLost").length === 2);
  await capture.stop();
  assert.deepEqual(
    record.of("micLost").map(({ atSample, segment, why }) => [atSample, segment, why]),
    [
      [256, 1, "interrupted"],
      [512, 2, "muted"],
    ],
  );
});

test("A track that ends can wait for switchTrack, which marks the device change at the exact sample", async (t) => {
  const host = audioHost(t);
  const first = fakeTrack({ settings: { ...at16k, deviceId: "a", groupId: "ga" }, label: "Mic A" });
  const second = fakeTrack({
    settings: { ...at16k, deviceId: "b", groupId: "gb", echoCancellation: false },
    label: "Mic B",
  });
  const record = recorder();
  const capture = await startCapture(first, { onEvent: record.onEvent, whenTrackEnds: "wait", timeoutMs: 2000 });
  host.render(first, 3);
  first.readyState = "ended";
  first.dispatchEvent(new Event("ended"));
  await waitUntil(() => record.of("micLost").length === 1);
  await capture.switchTrack(second);
  host.render(second, 3);
  await capture.stop();
  assert.deepEqual(record.of("micLost"), [{ type: "micLost", atSample: 384, segment: 1, why: "ended" }]);
  assert.deepEqual(record.of("deviceChange"), [
    {
      type: "deviceChange",
      atSample: 384,
      segment: 2,
      from: { deviceId: "a", groupId: "ga", label: "Mic A" },
      to: { deviceId: "b", groupId: "gb", label: "Mic B" },
      sampleRate: 16_000,
    },
  ]);
  assert.deepEqual(record.of("processing"), [
    { type: "processing", atSample: 384, echoCancellation: false, noiseSuppression: null, autoGainControl: null },
  ]);
  assert.equal(assertContiguous(record.events), 768);
  assert.deepEqual(record.events.at(-1), { type: "end", samples: 768 });
  assert.equal(host.contexts.length, 1, "the same rate keeps the same context");
});

test("Switching to a track at another rate opens a context at that rate and joins without a gap", async (t) => {
  const host = audioHost(t);
  const first = fakeTrack({ settings: { ...at16k, deviceId: "a" } });
  const second = fakeTrack({ settings: { sampleRate: 44_100, deviceId: "b" } });
  const record = recorder();
  const capture = await startCapture(first, { onEvent: record.onEvent, timeoutMs: 2000 });
  host.render(first, 5, tone);
  await capture.switchTrack(second);
  assert.equal(capture.contextRate, 44_100);
  assert.deepEqual(
    host.contexts.map(({ sampleRate, closeCount }) => [sampleRate, closeCount]),
    [
      [16_000, 1],
      [44_100, 0],
    ],
  );
  host.render(second, 20, tone);
  await capture.stop();
  const change = record.of("deviceChange")[0];
  assert.equal(change.atSample, 640);
  assert.equal(change.sampleRate, 44_100);
  assert.equal(assertContiguous(record.events), 640 + Math.floor((20 * 128 * 16_000) / 44_100));
  assert.ok(frameLayout(record.events).every(([offset, , segment]) => segment === (offset < 640 ? 0 : 1)));
});

test("The default device moving under a track is a device change; a vanished device is a mic loss", async (t) => {
  const host = audioHost(t);
  const track = fakeTrack({ settings: { ...at16k, deviceId: "default", groupId: "g1" } });
  const record = recorder();
  const capture = await startCapture(track, { onEvent: record.onEvent, timeoutMs: 2000 });
  host.render(track, 3);
  track.settings.groupId = "g2";
  host.mediaDevices.dispatchEvent(new Event("devicechange"));
  await waitUntil(() => record.of("deviceChange").length === 1);
  host.render(track, 3);
  track.settings.deviceId = "usb-1";
  host.mediaDevices.devices = [{ kind: "audioinput", deviceId: "built-in" }];
  host.mediaDevices.dispatchEvent(new Event("devicechange"));
  await waitUntil(() => record.of("micLost").length === 1);
  await capture.stop();
  const [change] = record.of("deviceChange");
  assert.equal(change.atSample, 384);
  assert.equal(change.from.groupId, "g1");
  assert.equal(change.to.groupId, "g2");
  assert.equal(record.of("micLost")[0].why, "deviceLost");
  assert.equal(record.of("micLost")[0].atSample, 768);
});

test("Render quanta that never reached the worklet are a gap mark, and nothing is padded", async (t) => {
  const host = audioHost(t);
  const track = fakeTrack({ settings: at16k });
  const record = recorder();
  const capture = await startCapture(track, { onEvent: record.onEvent, timeoutMs: 2000 });
  host.nodeFor(track).scope.currentFrame = 0;
  host.render(track, 2);
  host.nodeFor(track).scope.currentFrame += 1280;
  host.render(track, 2);
  await capture.stop();
  assert.deepEqual(record.of("gap"), [{ type: "gap", atSample: 256, segment: 1, samples: 1280, why: "dropped" }]);
  assert.equal(assertContiguous(record.events), 512, "the missing samples are marked, not filled");
});

test("An audio clock 1 % slower than real time is a drift gap; 0.3 % is not", async (t) => {
  for (const [slower, gaps] of [
    [1.01, 1],
    [1.003, 0],
  ]) {
    const host = audioHost(t);
    const track = fakeTrack({ settings: at16k });
    const record = recorder();
    const capture = await startCapture(track, { onEvent: record.onEvent, bufferMs: 5000, timeoutMs: 4000 });
    host.nodeFor(track).scope.currentFrame = 0;
    await renderPaced(host, track, record, 2600, 0.1, { stepMs: 8 * slower });
    await capture.stop();
    const found = record.of("gap");
    assert.equal(found.length, gaps, `${slower}`);
    if (gaps) {
      assert.equal(found[0].why, "drift");
      assert.ok(Math.abs(found[0].samples - 1600) < 40, `about 100 ms missing, got ${found[0].samples}`);
    }
    assertContiguous(record.events);
  }
});

test("Clipping and long quiet are rate-limited hints that never cut a frame", async (t) => {
  const host = audioHost(t);
  const track = fakeTrack({ settings: at16k });
  const record = recorder();
  const capture = await startCapture(track, {
    onEvent: record.onEvent,
    bufferMs: 5000,
    quietDb: -30,
    timeoutMs: 4000,
  });
  const clipped = (index) => (index >= 10 && index < 13 ? 1 : 0.1);
  host.render(track, 1, clipped);
  host.render(track, 1, clipped);
  await renderPaced(host, track, record, 250, 0.1);
  host.render(track, 1, clipped);
  host.render(track, 1, (index) => (index % 2 ? 1 : -1) * (index === 5 ? 0.5 : 1) * 0.999);
  await renderPaced(host, track, record, 1260, 0.01);
  await capture.stop();
  assert.deepEqual(
    record.of("hint").map((hint) => hint.kind),
    ["clipping", "clipping", "tooQuiet"],
  );
  assert.equal(record.of("hint")[0].atSample, 0);
  assert.ok(
    frameLayout(record.events)
      .slice(0, -1)
      .every(([, samples]) => samples === 320),
    "hints cut nothing",
  );
});

test("The wake lock is held while recording and released at stop; a refusal is a hint", async (t) => {
  const granted = audioHost(t, { wakeLock: "grant" });
  const track = fakeTrack({ settings: at16k });
  const capture = await startCapture(track, { onEvent() {}, timeoutMs: 2000 });
  await waitUntil(() => granted.locks.requested === 1);
  await capture.stop();
  await waitUntil(() => granted.locks.released === 1);

  const refused = audioHost(t, { wakeLock: "refuse" });
  const record = recorder();
  const second = await startCapture(fakeTrack({ settings: at16k }), { onEvent: record.onEvent, timeoutMs: 2000 });
  await waitUntil(() => record.of("hint").length === 1);
  await second.stop();
  assert.deepEqual(record.of("hint"), [{ type: "hint", atSample: 0, kind: "noWakeLock" }]);
  assert.equal(refused.locks.requested, 1);

  const off = audioHost(t, { wakeLock: "grant" });
  const third = await startCapture(fakeTrack({ settings: at16k }), { onEvent() {}, wakeLock: false, timeoutMs: 2000 });
  await third.stop();
  assert.equal(off.locks.requested, 0);
});

// covers: REQ-SANKSHEP-003
test("The old encoding opus asks for Sankshep: with no encoder here the capture starts and stays PCM", async (t) => {
  const host = audioHost(t);
  const track = fakeTrack({ settings: at16k });
  await assert.rejects(startCapture(track, { onEvent() {}, encoding: "flac" }), { code: "INVALID_OPTIONS" });
  assert.equal(host.contexts.length, 0);
  const record = recorder();
  const capture = await startCapture(track, { onEvent: record.onEvent, encoding: "opus", timeoutMs: 2000 });
  await waitUntil(() => record.of("sankshep").length === 1, 2000);
  assert.deepEqual(record.of("sankshep")[0], { type: "sankshep", atSample: 0, codec: "pcm", why: "unsupported" });
  await capture.stop();
  const plain = await startCapture(track, { onEvent() {}, encoding: "pcm", timeoutMs: 2000 });
  await plain.stop();
});

test("switchTrack refuses a dead track without ending the capture, and refuses after stop", async (t) => {
  const host = audioHost(t);
  const track = fakeTrack({ settings: at16k });
  const record = recorder();
  const capture = await startCapture(track, { onEvent: record.onEvent, timeoutMs: 2000 });
  const dead = fakeTrack({ settings: at16k });
  dead.readyState = "ended";
  await assert.rejects(capture.switchTrack(dead), { code: "INVALID_TRACK" });
  host.render(track, 3);
  await capture.stop();
  assert.deepEqual(record.events.at(-1), { type: "end", samples: 384 });
  await assert.rejects(capture.switchTrack(fakeTrack({ settings: at16k })), { code: "RESOURCES_CLOSED" });
});

test("The worker joins two worklets at the old one's last sample, whichever message reaches it first", async (t) => {
  const { MessageChannel, Worker } = await import("node:worker_threads");
  const { once } = await import("node:events");
  const { protocolVersion } = await import("../dist/protocol.js");
  const { collectEvents } = await import("./guarantees/helpers.mjs");
  const device = (id) => ({ deviceId: id, groupId: "", label: "" });
  const block = (offset) => {
    const values = new Float32Array(160).fill(0.5);
    return { type: "input", offset, samples: 160, data: values.buffer, firstAtMs: 0, readyAtMs: 0 };
  };
  for (const switchFirst of [true, false]) {
    const input = new MessageChannel();
    const output = new MessageChannel();
    const worker = new Worker(new URL("./browser-worker-shim.mjs", import.meta.url), {
      workerData: { module: new URL("../dist/worker.js", import.meta.url).href },
    });
    t.after(() => worker.terminate());
    const ready = once(worker, "message");
    const setup = { input: input.port2, output: output.port2, inputRate: 16_000, frameSamples: 320, outputSlots: 4 };
    worker.postMessage({ ...setup, version: protocolVersion }, [input.port2, output.port2]);
    await ready;
    const sink = collectEvents(output.port1);
    const first = block(0);
    input.port1.postMessage(first, [first.data]);
    const next = new MessageChannel();
    const processing = { echoCancellation: null, noiseSuppression: null, autoGainControl: null };
    const message = { type: "switch", input: next.port2, from: device("a"), to: device("b"), sampleRate: 16_000 };
    const switched = once(worker, "message");
    const sendSwitch = () => worker.postMessage({ ...message, processing, forced: [] }, [next.port2]);
    if (switchFirst) sendSwitch();
    else input.port1.postMessage({ type: "handOver" });
    await pause(30);
    if (switchFirst) input.port1.postMessage({ type: "handOver" });
    else sendSwitch();
    const second = block(0);
    next.port1.postMessage(second, [second.data]);
    assert.equal((await switched).join(), "switched");
    next.port1.postMessage({ type: "stop" });
    await sink.waitFor((events) => events.some((event) => event.type === "end"));
    assert.deepEqual(frameLayout(sink.events), [
      [0, 160, 0, true],
      [160, 160, 1, true],
    ]);
    const change = sink.events.find((event) => event.type === "deviceChange");
    assert.deepEqual([change.atSample, change.segment, change.to.deviceId], [160, 1, "b"]);
    assert.deepEqual(sink.events.at(-1), { type: "end", samples: 320 });
    input.port1.close();
    next.port1.close();
    output.port1.close();
  }
});

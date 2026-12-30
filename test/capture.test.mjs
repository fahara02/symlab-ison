import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { MessageChannel, Worker as ThreadWorker } from "node:worker_threads";
import { prepareCapture, startCapture } from "../dist/index.js";

// The worklet and the modules it imports, as one script: a worklet scope in a vm context.
const tapModules = ["errors", "protocol", "resampler", "watch", "worklet"];
const tapSource = (
  await Promise.all(tapModules.map((name) => readFile(new URL(`../dist/${name}.js`, import.meta.url), "utf8")))
)
  .map((source) =>
    source
      .replace(/^import[^;]*;\s*$/gm, "")
      .replace(/^export\s+/gm, "")
      .replace(/\bexport\s*\{\s*\};?/g, ""),
  )
  .join("\n");

function audioHost(t, rejectNative = false, failWorklet = false, workletDate = Date) {
  const track = Object.assign(new EventTarget(), {
    kind: "audio",
    readyState: "live",
    muted: false,
    stop() {
      throw new Error("Ison must preserve the caller's track");
    },
  });
  const contexts = [],
    workers = [];
  class AudioContext extends EventTarget {
    constructor(options) {
      super();
      this.sampleRate = options?.sampleRate ?? 48_000;
      this.state = "running";
      this.closeCount = 0;
      this.resumeCount = 0;
      this.audioWorklet = {
        addModule: async () => {
          if (failWorklet) throw new Error("Host worklet module failed to load");
        },
      };
      contexts.push(this);
    }
    createMediaStreamSource(stream) {
      assert.equal(stream.tracks[0], track);
      if (rejectNative && this.sampleRate === 16_000) throw new Error("Host rejects a 16 kHz graph");
      return {
        connect: (node) => {
          this.node = node;
        },
        disconnect: () => {
          this.node = undefined;
        },
      };
    }
    async resume() {
      this.resumeCount++;
    }
    async close() {
      this.closeCount++;
    }
  }
  class AudioWorkletNode {
    constructor(_context, name) {
      const channel = new MessageChannel();
      this.port = channel.port1;
      this.workletPort = channel.port2;
      const worklet = this.workletPort;
      class AudioWorkletProcessor {
        port = worklet;
      }
      runInNewContext(tapSource, {
        AudioWorkletProcessor,
        Date: workletDate,
        Float32Array,
        registerProcessor: (registeredName, Processor) => {
          assert.equal(registeredName, name);
          this.processor = new Processor();
        },
      });
    }
    disconnect() {
      this.workletPort.close();
    }
  }
  class Worker {
    constructor() {
      const thread = new ThreadWorker(new URL("./browser-worker-shim.mjs", import.meta.url), {
        workerData: { module: new URL("../dist/worker.js", import.meta.url).href },
      });
      this.thread = thread;
      workers.push(thread);
      thread.on("message", (data) => this.onmessage?.({ data }));
      thread.on("error", (error) => this.onerror?.(error));
    }
    postMessage(data, transfer) {
      this.thread.postMessage(data, transfer);
    }
    terminate() {
      void this.thread.terminate();
    }
  }
  const globals = {
    Worker,
    AudioContext,
    AudioWorkletNode,
    MediaStream: class {
      constructor(tracks) {
        this.tracks = tracks;
      }
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() =>
      original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name),
    );
  }
  t.after(() => Promise.all(workers.map((worker) => worker.terminate())));
  return {
    contexts,
    workers,
    track,
    renderBlocks(count) {
      const node = contexts.at(-1).node;
      assert.ok(node, "Connect a source before rendering");
      const quantum = new Float32Array(128).fill(0.25);
      for (let i = 0; i < count; i++) node.processor.process([[quantum]]);
    },
  };
}

test(
  "Page-load preparation reuses the native graph and Worker without opening a track",
  { timeout: 4000 },
  async (t) => {
    const host = audioHost(t);
    const warm = prepareCapture();
    await warm.ready;
    assert.equal(host.contexts.length, 1);
    assert.equal(host.contexts[0].sampleRate, 16_000);
    assert.equal(host.contexts[0].resumeCount, 0);
    assert.equal(host.contexts[0].node, undefined);
    assert.equal(host.workers.length, 1);
    const frames = [];
    const options = {
      onEvent(event) {
        if (event.type === "frame") frames.push(event.samples);
      },
    };
    const capture = await warm.start(host.track, options);
    warm.dispose();
    assert.equal(host.contexts[0].closeCount, 0);
    assert.equal(host.contexts[0].resumeCount, 1);
    assert.equal(host.contexts.length, 1);
    assert.equal(host.workers.length, 1);
    host.renderBlocks(3);
    await capture.stop();
    assert.deepEqual(frames, [320, 64]);
    assert.equal(host.contexts[0].closeCount, 1);
    await assert.rejects(warm.start(host.track, options), /already been used/);
  },
);

test(
  "Disposing an unused preparation releases the graph and Worker without resuming audio",
  { timeout: 4000 },
  async (t) => {
    const host = audioHost(t);
    const warm = prepareCapture();
    warm.dispose();
    warm.dispose();
    await assert.rejects(warm.ready, /resources closed/);
    assert.equal(host.contexts[0].closeCount, 1);
    assert.equal(host.contexts[0].resumeCount, 0);
    assert.equal(host.track.readyState, "live");
  },
);

function eventsFor(track) {
  const events = [];
  const started = startCapture(track, {
    timeoutMs: 2000,
    onEvent(event) {
      events.push(event.type === "frame" ? { ...event, pcm: event.pcm.slice(0, event.samples * 2) } : event);
    },
  });
  return { events, started };
}

async function waitUntil(predicate, timeoutMs = 1500) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for capture event");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test(
  "Start and repeated Stop drain the real Worklet and Worker and leave a borrowed track live",
  { timeout: 4000 },
  async (t) => {
    const host = audioHost(t);
    for (let run = 0; run < 2; run++) {
      const { events, started } = eventsFor(host.track);
      const capture = await started;
      assert.equal(capture.contextRate, 16_000);
      host.renderBlocks(3);
      const stopped = capture.stop();
      assert.equal(stopped, capture.stop());
      await stopped;
      assert.equal(host.track.readyState, "live");
      assert.equal(host.contexts[run].closeCount, 1);
      assert.deepEqual(
        events.map((event) => event.type),
        ["frame", "frame", "end"],
      );
      assert.deepEqual(
        events.slice(0, 2).map(({ sampleOffset, samples, partial }) => [sampleOffset, samples, partial]),
        [
          [0, 320, false],
          [320, 64, true],
        ],
      );
      assert.equal(new DataView(events[1].pcm).getInt16(0, true), 8192);
      assert.equal(events[2].samples, 384);
    }
  },
);

test(
  "A rejected target-rate source retries at the device rate and closes both graphs",
  { timeout: 4000 },
  async (t) => {
    const host = audioHost(t, true);
    const { events, started } = eventsFor(host.track);
    const capture = await started;
    assert.equal(capture.contextRate, 48_000);
    host.renderBlocks(9);
    await capture.stop();
    assert.deepEqual(
      host.contexts.map(({ sampleRate, closeCount }) => [sampleRate, closeCount]),
      [
        [16_000, 1],
        [48_000, 1],
      ],
    );
    assert.deepEqual(
      events.filter((event) => event.type === "frame").map((event) => event.samples),
      [320, 64],
    );
    assert.equal(events.at(-1).samples, 384);
  },
);

test("Mute, unmute and track end are reported, and track end drains the capture", { timeout: 4000 }, async (t) => {
  const host = audioHost(t);
  const { events, started } = eventsFor(host.track);
  const capture = await started;
  host.renderBlocks(3);
  for (const type of ["mute", "unmute", "ended"]) host.track.dispatchEvent(new Event(type));
  await capture.done;
  assert.deepEqual(
    events.filter((event) => event.type === "track").map((event) => event.state),
    ["muted", "unmuted", "ended"],
  );
  assert.deepEqual(events.at(-1), { type: "end", samples: 384 });
  assert.equal(host.contexts[0].closeCount, 1);
});

test(
  "A failed preparation surfaces the load error from start instead of silently reloading",
  { timeout: 4000 },
  async (t) => {
    const host = audioHost(t, false, true);
    const warm = prepareCapture();
    await assert.rejects(warm.ready, /worklet module failed to load/);
    await assert.rejects(warm.start(host.track, { onEvent() {} }), /worklet module failed to load/);
    assert.equal(host.contexts.length, 1, "No fallback graph may be created after a failed load");
    assert.equal(host.contexts[0].closeCount, 1);
    assert.equal(host.contexts[0].resumeCount, 0);
  },
);

test("A fatal worker error settles an external sink promptly without a reply", { timeout: 4000 }, async (t) => {
  const host = audioHost(t);
  const output = new MessageChannel();
  const events = [];
  output.port1.onmessage = ({ data }) => {
    events.push(data);
  }; // never replies, never recycles
  const capture = await startCapture(host.track, { sink: output.port2, frameMs: 20, bufferMs: 20, timeoutMs: 3000 });
  host.renderBlocks(20);
  const began = performance.now();
  const error = await capture.done.then(
    () => {
      throw new Error("Expected a fatal rejection");
    },
    (e) => e,
  );
  assert.match(error.message, /buffer exhausted/);
  assert.equal(error.code, "BUFFER_EXHAUSTED");
  assert.equal(error.sampleOffset, 640);
  assert.ok(performance.now() - began < 1500, "Fault must not wait for the drain timeout");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(events.at(-1).type, "error");
  assert.equal(events.at(-1).code, "BUFFER_EXHAUSTED");
  assert.equal(events.at(-1).message, error.message);
  assert.equal(events.at(-1).sampleOffset, 640);
  output.port1.close();
});

test("A suspended context reports pause and recovery and resumes only once per pause", { timeout: 4000 }, async (t) => {
  const host = audioHost(t);
  const events = [];
  const capture = await startCapture(host.track, {
    timeoutMs: 2000,
    onEvent(event) {
      events.push(event);
    },
  });
  const context = host.contexts[0];
  assert.equal(context.resumeCount, 1);
  context.state = "suspended";
  context.dispatchEvent(new Event("statechange"));
  context.dispatchEvent(new Event("statechange"));
  await waitUntil(() => events.some((event) => event.type === "context"));
  assert.equal(context.resumeCount, 2);
  const paused = events.filter((event) => event.type === "context");
  assert.deepEqual(paused, [{ type: "context", state: "suspended" }]);
  context.state = "running";
  context.dispatchEvent(new Event("statechange"));
  await waitUntil(() => events.some((event) => event.type === "context" && event.state === "running"));
  assert.deepEqual(
    events.filter((event) => event.type === "context"),
    [
      { type: "context", state: "suspended" },
      { type: "context", state: "running" },
    ],
  );
  await capture.stop();
});

test("An interrupted context also pauses once, resumes once and reports recovery", { timeout: 4000 }, async (t) => {
  const host = audioHost(t);
  const events = [];
  const capture = await startCapture(host.track, {
    timeoutMs: 2000,
    onEvent(event) {
      events.push(event);
    },
  });
  const context = host.contexts[0];
  context.state = "interrupted";
  context.dispatchEvent(new Event("statechange"));
  await waitUntil(() => events.some((event) => event.type === "context" && event.state === "interrupted"));
  assert.equal(context.resumeCount, 2);
  context.state = "running";
  context.dispatchEvent(new Event("statechange"));
  await waitUntil(() => events.some((event) => event.type === "context" && event.state === "running"));
  assert.deepEqual(
    events.filter((event) => event.type === "context"),
    [
      { type: "context", state: "interrupted" },
      { type: "context", state: "running" },
    ],
  );
  await capture.stop();
});

test("A TypeError thrown by onEvent rejects done with SINK_FAILED, offset and cause", { timeout: 4000 }, async (t) => {
  const host = audioHost(t);
  const original = new TypeError("caller onEvent bug");
  const events = [];
  const capture = await startCapture(host.track, {
    timeoutMs: 2000,
    onEvent(event) {
      if (event.type === "frame") throw original;
      events.push(event);
    },
  });
  host.renderBlocks(3);
  const error = await capture.done.then(
    () => {
      throw new Error("Expected a fatal rejection");
    },
    (reason) => reason,
  );
  assert.equal(error.code, "SINK_FAILED");
  assert.equal(error.sampleOffset, 0);
  assert.equal(error.cause, original);
  await waitUntil(() => events.some((event) => event.type === "error"));
  const terminal = events.find((event) => event.type === "error");
  assert.equal(terminal.code, "SINK_FAILED");
  assert.equal(terminal.sampleOffset, 0);
});

test("An async onEvent rejects done with SINK_FAILED and its offset", { timeout: 4000 }, async (t) => {
  const host = audioHost(t);
  const capture = await startCapture(host.track, {
    timeoutMs: 2000,
    async onEvent() {
      await Promise.resolve();
    },
  });
  host.renderBlocks(3);
  const error = await capture.done.then(
    () => {
      throw new Error("Expected a fatal rejection");
    },
    (reason) => reason,
  );
  assert.equal(error.code, "SINK_FAILED");
  assert.equal(error.sampleOffset, 0);
  assert.match(error.message, /synchronously/);
  assert.ok(error.cause instanceof Error);
  assert.match(error.cause.message, /synchronously/);
});

test("Frame timestamps use the worklet sample clock when Date.now jumps back an hour", { timeout: 4000 }, async (t) => {
  let now = 1_000_000;
  const workletDate = {
    now() {
      return now;
    },
  };
  const host = audioHost(t, false, false, workletDate);
  const frames = [];
  const capture = await startCapture(host.track, {
    timeoutMs: 2000,
    onEvent(event) {
      if (event.type !== "frame") return;
      frames.push({
        first: event.firstSampleAtMs,
        ready: event.captureReadyAtMs,
        worker: event.workerAtMs,
      });
    },
  });
  // 128 samples at 16 kHz take 8 ms.
  const render = (blocks) => {
    for (let block = 0; block < blocks; block++) {
      host.renderBlocks(1);
      now += 8;
    }
  };
  render(5);
  await waitUntil(() => frames.length >= 1);
  now -= 3_600_000;
  render(20);
  await capture.stop();
  assert.ok(frames.length >= 3);
  for (let index = 1; index < frames.length; index++) {
    assert.ok(frames[index].first > frames[index - 1].first, "firstSampleAtMs must rise");
    assert.ok(frames[index].ready >= frames[index - 1].ready, "captureReadyAtMs must rise");
    assert.ok(frames[index].worker >= frames[index - 1].worker, "workerAtMs must rise");
  }
  assert.ok(frames.at(-1).first - frames[0].first < 5_000, "sample timestamps must not jump with Date.now");
});

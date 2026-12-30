// A fake browser for capture tests: tracks with settings and constraints, audio contexts at any rate, the real worklet
// run in a vm context (with a clock and `currentFrame` the test moves), the real worker in a thread, media devices
// and a wake lock.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { MessageChannel, Worker as ThreadWorker } from "node:worker_threads";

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

/** A live audio track that reports the given settings and constraints. */
export function fakeTrack({ settings = {}, constraints = {}, label = "" } = {}) {
  return Object.assign(new EventTarget(), {
    kind: "audio",
    readyState: "live",
    muted: false,
    label,
    settings: { ...settings },
    constraints: { ...constraints },
    getSettings() {
      return { ...this.settings };
    },
    getConstraints() {
      return { ...this.constraints };
    },
    stop() {
      throw new Error("Ison must preserve the caller's track");
    },
  });
}

function install(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() =>
    original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name),
  );
}

/** Installs the fake browser for one test. `wakeLock`: "grant", "refuse" or "absent". */
export function audioHost(t, { wakeLock = "absent", deviceRate = 48_000 } = {}) {
  const contexts = [];
  const workers = [];
  const clock = { now: Date.now() };
  const workletDate = { now: () => clock.now };
  const locks = { requested: 0, released: 0 };
  class AudioContext extends EventTarget {
    constructor(options) {
      super();
      this.sampleRate = options?.sampleRate ?? deviceRate;
      this.state = "running";
      this.closeCount = 0;
      this.resumeCount = 0;
      this.sources = [];
      this.audioWorklet = { addModule: async () => undefined };
      contexts.push(this);
    }
    createMediaStreamSource(stream) {
      const source = {
        track: stream.tracks[0],
        node: undefined,
        connect: (node) => {
          source.node = node;
        },
        disconnect: () => {
          source.node = undefined;
        },
      };
      this.sources.push(source);
      return source;
    }
    async resume() {
      this.resumeCount++;
    }
    async close() {
      this.closeCount++;
    }
  }
  class AudioWorkletNode {
    constructor(context, name) {
      const channel = new MessageChannel();
      this.port = channel.port1;
      this.workletPort = channel.port2;
      this.context = context;
      const worklet = this.workletPort;
      class AudioWorkletProcessor {
        port = worklet;
      }
      this.scope = {
        AudioWorkletProcessor,
        Date: workletDate,
        Float32Array,
        currentFrame: undefined,
        registerProcessor: (registeredName, Processor) => {
          assert.equal(registeredName, name);
          this.processor = new Processor();
        },
      };
      runInNewContext(tapSource, this.scope);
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
  const mediaDevices = Object.assign(new EventTarget(), {
    devices: [],
    async enumerateDevices() {
      return this.devices;
    },
  });
  const navigator = { mediaDevices };
  if (wakeLock !== "absent") {
    navigator.wakeLock = {
      async request(type) {
        assert.equal(type, "screen");
        locks.requested++;
        if (wakeLock === "refuse") throw new Error("NotAllowedError");
        return {
          released: false,
          async release() {
            this.released = true;
            locks.released++;
          },
        };
      },
    };
  }
  install(t, "Worker", Worker);
  install(t, "AudioContext", AudioContext);
  install(t, "AudioWorkletNode", AudioWorkletNode);
  install(t, "navigator", navigator);
  install(
    t,
    "MediaStream",
    class {
      constructor(tracks) {
        this.tracks = tracks;
      }
    },
  );
  t.after(() => Promise.all(workers.map((worker) => worker.terminate())));

  /** The node a track's live source feeds, in the newest context that has one. */
  function nodeFor(track) {
    for (const context of [...contexts].reverse()) {
      const source = context.sources.findLast((candidate) => candidate.track === track && candidate.node);
      if (source) return source.node;
    }
    throw new Error("no connected source for this track");
  }

  return {
    contexts,
    clock,
    locks,
    mediaDevices,
    nodeFor,
    /** Renders `count` quanta of `value` (a number or a function of the sample index) into the track's node. */
    render(track, count, value = 0.25, { stepMs, frameStep } = {}) {
      const node = nodeFor(track);
      const rate = node.context.sampleRate;
      for (let block = 0; block < count; block++) {
        const quantum = new Float32Array(128);
        for (let index = 0; index < 128; index++) {
          quantum[index] = typeof value === "function" ? value(block * 128 + index) : value;
        }
        node.processor.process([[quantum]]);
        if (node.scope.currentFrame !== undefined) node.scope.currentFrame += frameStep ?? 128;
        clock.now += stepMs ?? (128 * 1000) / rate;
      }
    },
  };
}

/** Collects capture events, copying frame bytes. */
export function recorder() {
  const events = [];
  return {
    events,
    onEvent(event) {
      events.push(event.type === "frame" ? { ...event, pcm: event.pcm.slice(0, event.samples * 2) } : event);
    },
    of(type) {
      return events.filter((event) => event.type === type);
    },
  };
}

export async function waitUntil(predicate, timeoutMs = 2000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for capture events");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

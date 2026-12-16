import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { protocolVersion } from "../dist/protocol.js";

test("The Worklet imports the protocol guard and answers a bad setup with an error", async (t) => {
  const source = await readFile(new URL("../dist/worklet.js", import.meta.url), "utf8");
  assert.match(source, /from "\.\/protocol\.js"/);
  const keys = ["AudioWorkletProcessor", "registerProcessor", "currentFrame"];
  const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  let activePort;
  class BaseProcessor {
    constructor() {
      this.port = activePort;
    }
  }
  let Processor;
  globalThis.AudioWorkletProcessor = BaseProcessor;
  globalThis.registerProcessor = (name, registered) => {
    assert.equal(name, "symlab-ison-capture");
    Processor = registered;
  };
  const url = `${pathToFileURL(fileURLToPath(new URL("../dist/worklet.js", import.meta.url))).href}?test=${Date.now()}`;
  await import(url);
  assert.equal(typeof Processor, "function");

  const messages = [];
  activePort = { postMessage: (message) => messages.push(message), onmessage: null };
  const processor = new Processor();
  const inputPort = { postMessage() {}, onmessage: null };

  activePort.onmessage({
    data: { input: inputPort, inputSamples: 128, inputSlots: 2, version: protocolVersion + 1 },
  });
  assert.deepEqual(messages.at(-1), {
    error: { code: "PROTOCOL", message: "Ison invalid worklet setup", sampleOffset: 0 },
  });

  messages.length = 0;
  activePort.onmessage({ data: { input: inputPort, inputSamples: 128, inputSlots: 2, version: protocolVersion } });
  assert.equal(messages.at(-1), "ready");

  // Ten seconds pass while the context is paused: no frames are rendered, then rendering goes on.
  const inputs = [];
  inputPort.postMessage = (message) => inputs.push(message);
  const realNow = Date.now;
  t.after(() => {
    Date.now = realNow;
  });
  let now = 5_000_000;
  Date.now = () => now;
  activePort = { postMessage() {}, onmessage: null };
  const paused = new Processor();
  globalThis.currentFrame = 0;
  activePort.onmessage({
    data: { input: inputPort, inputSamples: 128, inputSlots: 4, sampleRate: 16_000, version: protocolVersion },
  });
  paused.process([[new Float32Array(128)]]);
  now += 10_000;
  globalThis.currentFrame = 128;
  paused.process([[new Float32Array(128)]]);
  now -= 3_600_000; // the computer's clock is corrected
  globalThis.currentFrame = 256;
  paused.process([[new Float32Array(128)]]);
  assert.deepEqual(
    inputs.map((input) => input.firstAtMs),
    [5_000_000, 5_010_000, 5_010_008],
  );
});

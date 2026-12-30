// Bundlers and Content-Security-Policy: the default worker and worklet URLs are written where Vite and webpack 5 find
// them, the two files load alone, nothing on the default path is inline, blob: or data:, and the package exports them.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { Worker as ThreadWorker } from "node:worker_threads";
import { loadCaptureResources } from "../dist/resources.js";

const root = new URL("../", import.meta.url);
const packageJson = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
const IMPORT = /^\s*(?:import\b|export\b[^;]*\bfrom\b)|\bimport\(/m;

/** Fake globals that record each worklet URL and worker URL the capture asks for. */
function recordingBrowser(t) {
  const seen = { worklets: [], workers: [] };
  class AudioContext {
    constructor(options) {
      this.sampleRate = options?.sampleRate ?? 16_000;
      this.audioWorklet = { addModule: async (url) => void seen.worklets.push(url) };
    }
    async close() {}
  }
  class Worker {
    constructor(url, options) {
      seen.workers.push({ url, options });
      queueMicrotask(() => this.onmessage?.({ data: "loaded" }));
    }
    postMessage() {}
    terminate() {}
  }
  for (const [name, value] of Object.entries({ AudioContext, Worker })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() =>
      original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name),
    );
  }
  return seen;
}

// covers: REQ-BUNDLE-001
test("The default worker and worklet URLs are written inside new Worker and addModule, beside the package", async (t) => {
  const source = await readFile(new URL("dist/resources.js", root), "utf8");
  assert.match(
    source,
    /new Worker\(new URL\("\.\/assets\/ison-worker\.js", import\.meta\.url\), \{ type: "module" \}\)/,
  );
  assert.match(source, /audioWorklet\.addModule\(new URL\("\.\/assets\/ison-worklet\.js", import\.meta\.url\)\)/);

  const seen = recordingBrowser(t);
  const resources = loadCaptureResources({});
  await resources.ready;
  const extra = resources.openContext(48_000);
  await extra.ready;
  resources.close();
  const worklet = new URL("dist/assets/ison-worklet.js", root).href;
  assert.deepEqual(
    seen.worklets.map((url) => String(url)),
    [worklet, worklet],
  );
  assert.equal(String(seen.workers[0].url), new URL("dist/assets/ison-worker.js", root).href);
  assert.deepEqual(seen.workers[0].options, { type: "module" });
});

// covers: REQ-BUNDLE-002
test("workerUrl and workletUrl still choose where the two files are served from", async (t) => {
  const seen = recordingBrowser(t);
  const workletUrl = new URL("https://app.example/static/v9/ison-worklet.js");
  const resources = loadCaptureResources({ workerUrl: "/static/v9/ison-worker.js", workletUrl });
  await resources.ready;
  await resources.openContext(44_100).ready;
  resources.close();
  assert.deepEqual(seen.worklets, [workletUrl.href, workletUrl.href]);
  assert.deepEqual(seen.workers, [{ url: "/static/v9/ison-worker.js", options: { type: "module" } }]);
});

// covers: REQ-BUNDLE-003
test("The worklet file loads alone: no imports, and it registers its processor", async () => {
  const source = await readFile(new URL("dist/assets/ison-worklet.js", root), "utf8");
  assert.doesNotMatch(source, IMPORT);
  const registered = [];
  runInNewContext(source, {
    AudioWorkletProcessor: class {},
    registerProcessor: (name) => registered.push(name),
    currentFrame: 0,
    sampleRate: 16_000,
  });
  assert.deepEqual(registered, ["symlab-ison-capture"]);
});

// covers: REQ-BUNDLE-003
test("The worker file loads alone: no imports, and it answers prepare with loaded", async (t) => {
  const url = new URL("dist/assets/ison-worker.js", root);
  assert.doesNotMatch(await readFile(url, "utf8"), IMPORT);
  const worker = new ThreadWorker(new URL("./browser-worker-shim.mjs", import.meta.url), {
    workerData: { module: url.href },
  });
  t.after(() => worker.terminate());
  const answer = once(worker, "message");
  worker.postMessage({ type: "prepare" });
  assert.deepEqual(await answer, ["loaded"]);
});

// covers: REQ-BUNDLE-004
test("Nothing in the package makes an inline, blob: or data: script", async () => {
  const folders = [new URL("dist/", root), new URL("dist/assets/", root)];
  for (const folder of folders) {
    for (const name of await readdir(folder)) {
      if (!name.endsWith(".js")) continue;
      const source = await readFile(new URL(name, folder), "utf8");
      assert.doesNotMatch(source, /createObjectURL|["'`]blob:|["'`]data:|\beval\(|new Function\(/, name);
    }
  }
});

// covers: REQ-BUNDLE-005
test("The package exports the worker and the worklet, and publishes them", async () => {
  const exports = packageJson.exports;
  for (const [subpath, file] of [
    ["./worker", "./dist/assets/ison-worker.js"],
    ["./worklet", "./dist/assets/ison-worklet.js"],
    ["./worker.js", "./dist/assets/ison-worker.js"],
    ["./worklet.js", "./dist/assets/ison-worklet.js"],
  ]) {
    assert.equal(exports[subpath], file, subpath);
    assert.ok(
      packageJson.files.some((entry) => file.slice(2).startsWith(entry)),
      `${file} is published`,
    );
    assert.ok(packageJson.sideEffects.includes(file), `${file} keeps its side effects`);
    await readFile(new URL(file, root));
  }
});

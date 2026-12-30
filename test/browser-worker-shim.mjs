import { isMainThread, parentPort, workerData } from "node:worker_threads";

if (isMainThread) throw new Error("Load this shim in a worker");
globalThis.postMessage = (value, transfer) => parentPort.postMessage(value, transfer);
if (workerData.fakeEncoder) {
  globalThis.FAKE_ENCODER = workerData.fakeEncoder;
  await import(new URL("./fake-audio-encoder.mjs", import.meta.url).href);
}
await import(workerData.module);
parentPort.on("message", (data) => {
  if (workerData.observeRecycle) {
    const output = data.output;
    data.output = {
      postMessage: (message, transfer) => output.postMessage(message, transfer),
      set onmessage(callback) {
        output.onmessage = (event) => {
          callback(event);
          if (event.data.type === "recycle") parentPort.postMessage("recycled");
        };
      },
    };
  }
  globalThis.onmessage({ data });
});

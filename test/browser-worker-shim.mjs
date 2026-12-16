import { isMainThread, parentPort, workerData } from "node:worker_threads";

if (isMainThread) throw new Error("Load this shim in a worker");
globalThis.postMessage = (value, transfer) => parentPort.postMessage(value, transfer);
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

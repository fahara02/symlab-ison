import { once } from "node:events";
import { MessageChannel, Worker } from "node:worker_threads";

export async function workerFixture(t, outputSlots = 4, version = undefined) {
  const input = new MessageChannel();
  const output = new MessageChannel();
  const worker = new Worker(new URL("../browser-worker-shim.mjs", import.meta.url), {
    workerData: { module: new URL("../../dist/worker.js", import.meta.url).href },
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
  if ((await ready).join() !== "ready") throw new Error("worker did not become ready");
  return {
    worker,
    input: input.port1,
    output: output.port1,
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
    mark(at, mark) {
      input.port1.postMessage({ type: "mark", at, mark });
    },
  };
}

export function collectEvents(port) {
  const events = [];
  const waiters = [];
  port.onmessage = (event) => {
    const data = event.data;
    const display = data.type === "frame" ? { ...data, pcm: data.pcm.slice(0, data.samples * 2) } : data;
    events.push(display);
    for (const resolve of waiters.splice(0)) resolve();
  };
  return {
    events,
    async waitFor(predicate, timeoutMs = 2000) {
      const started = Date.now();
      while (!predicate(events)) {
        if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for worker events");
        await new Promise((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, 25);
        });
      }
    },
  };
}

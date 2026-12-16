/** Worker entry: validates setup messages and hands capture to WorkerCapture. */
import { IsonError } from "./errors.js";
import { isPrepareMessage, isWorkerSetup } from "./protocol.js";
import { WorkerCapture, type WorkerOwner } from "./worker-capture.js";

interface WorkerScope extends WorkerOwner {
  onmessage: (event: MessageEvent<unknown>) => void;
}

function workerScope(): WorkerScope {
  const candidate = globalThis as typeof globalThis & Partial<WorkerScope>;
  if (typeof candidate.postMessage !== "function") {
    throw new IsonError("WORKER_FAILED", "Ison Worker scope is missing postMessage", { stage: "worker" });
  }
  return candidate as WorkerScope;
}

function handleMessage(data: unknown, scope: WorkerScope): void {
  if (isPrepareMessage(data)) {
    scope.postMessage("loaded");
    return;
  }
  if (!isWorkerSetup(data)) {
    scope.postMessage({ error: "Ison invalid worker setup" });
    return;
  }
  try {
    void new WorkerCapture(data, scope);
    scope.postMessage("ready");
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
}

const scope = workerScope();
scope.onmessage = ({ data }) => handleMessage(data, scope);

/** Worker entry: validates setup messages and hands capture to WorkerCapture. */
import { isIsonError, IsonError, type IsonErrorCode } from "./errors.js";
import {
  isOwnerContextMessage,
  isOwnerNoteMessage,
  isOwnerSwitchMessage,
  isPrepareMessage,
  isWorkerSetup,
  type Fault,
  type WorkerSetup,
} from "./protocol.js";
import { WorkerCapture, type WorkerOwner } from "./worker-capture.js";

interface WorkerScope extends WorkerOwner {
  onmessage: (event: MessageEvent<unknown>) => void;
}

let capture: WorkerCapture | undefined;

function workerScope(): WorkerScope {
  const candidate = globalThis as typeof globalThis & Partial<WorkerScope>;
  if (typeof candidate.postMessage !== "function") {
    throw new IsonError("WORKER_FAILED", "Ison Worker scope is missing postMessage", { stage: "worker" });
  }
  return candidate as WorkerScope;
}

function faultOf(error: unknown, code: IsonErrorCode, message: string): Fault {
  if (isIsonError(error)) {
    return { code: error.code, message: error.message, sampleOffset: error.sampleOffset ?? 0 };
  }
  const text = error instanceof Error ? error.message : String(error);
  return { code, message: text || message, sampleOffset: 0 };
}

function startCapture(setup: WorkerSetup, scope: WorkerScope): void {
  try {
    capture = new WorkerCapture(setup, scope);
    scope.postMessage("ready");
  } catch (error) {
    scope.postMessage({ error: faultOf(error, "WORKER_FAILED", "Ison worker setup failed") });
  }
}

function handleMessage(data: unknown, scope: WorkerScope): void {
  if (isPrepareMessage(data)) {
    scope.postMessage("loaded");
    return;
  }
  if (isWorkerSetup(data)) {
    startCapture(data, scope);
    return;
  }
  if (!capture) {
    scope.postMessage({ error: { code: "PROTOCOL", message: "Ison invalid worker setup", sampleOffset: 0 } });
    return;
  }
  if (isOwnerContextMessage(data)) capture.sendContext(data.state);
  else if (isOwnerNoteMessage(data)) capture.sendNote(data.note);
  else if (isOwnerSwitchMessage(data)) capture.beginSwitch(data);
  else scope.postMessage({ error: { code: "PROTOCOL", message: "Ison invalid worker message", sampleOffset: 0 } });
}

const scope = workerScope();
scope.onmessage = ({ data }) => handleMessage(data, scope);

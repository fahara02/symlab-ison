/** Sink helper that consumes capture events and recycles frame buffers. */
import { isCaptureEvent, isRecord, type CaptureEvent, type CaptureEventListener } from "./protocol.js";
import { IsonError } from "./errors.js";

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (typeof value === "object" || typeof value === "function") && value !== null && "then" in value;
}

function sendReply(
  port: MessagePort,
  reply: Parameters<MessagePort["postMessage"]>[0],
  transfer?: Transferable[],
): void {
  if (transfer) port.postMessage(reply, transfer);
  else port.postMessage(reply);
}

function recycle(port: MessagePort, event: CaptureEvent): void {
  if (event.type !== "frame") return;
  try {
    sendReply(port, { type: "recycle", buffer: event.pcm }, [event.pcm]);
  } catch {
    // The port may already be closed by a fatal error; nothing else to recycle.
  }
}

/** Reads frame bytes synchronously. Copy the valid prefix when retaining them. */
export function consumeCapture(port: MessagePort, onEvent: CaptureEventListener): () => void {
  if (!isRecord(port) || typeof port.postMessage !== "function") {
    throw new IsonError("INVALID_OPTIONS", "Ison consumeCapture requires a MessagePort", { stage: "sink" });
  }
  if (typeof onEvent !== "function") {
    throw new IsonError("INVALID_OPTIONS", "Ison consumeCapture requires an onEvent function", { stage: "sink" });
  }
  port.onmessage = ({ data }: MessageEvent<unknown>) => {
    handleMessage(port, onEvent, data);
  };
  return () => port.close();
}

function handleMessage(port: MessagePort, onEvent: CaptureEventListener, data: unknown): void {
  if (!isCaptureEvent(data)) {
    sendReply(port, { type: "error", message: "Ison received a malformed capture event" });
    return;
  }
  try {
    const result: unknown = onEvent(data);
    if (isPromiseLike(result)) {
      Promise.resolve(result).catch(() => undefined);
      throw new IsonError("SINK_FAILED", "Ison sinks must consume frames synchronously", { stage: "sink" });
    }
    if (data.type === "end") sendReply(port, { type: "drained" });
  } catch (error) {
    sendReply(port, { type: "error", message: error instanceof Error ? error.message : String(error) });
  } finally {
    if (data.type === "error") sendReply(port, { type: "failed" });
    recycle(port, data);
  }
}

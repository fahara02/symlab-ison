/** Sink helper that consumes capture events and recycles frame buffers. */
import { isIsonError, IsonError } from "./errors.js";
import { isCaptureEvent, isRecord, type CaptureEvent, type CaptureEventListener, type Fault } from "./protocol.js";
import { isSankshepRequest, type SankshepRequest } from "./sankshep.js";

interface SinkState {
  offset: number;
  readonly onFailure?: (error: unknown) => void;
}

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

function faultFrom(error: unknown, offset: number): Fault {
  if (isIsonError(error)) {
    return { code: error.code, message: error.message, sampleOffset: error.sampleOffset ?? offset };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { code: "SINK_FAILED", message, sampleOffset: offset };
}

function notifyFailure(state: SinkState, error: unknown): void {
  try {
    state.onFailure?.(error);
  } catch {
    return;
  }
}

/** Reads frame bytes synchronously. Copy the valid prefix when retaining them. */
export function consumeCapture(
  port: MessagePort,
  onEvent: CaptureEventListener,
  onFailure?: (error: unknown) => void,
): () => void {
  if (!isRecord(port) || typeof port.postMessage !== "function") {
    throw new IsonError("INVALID_OPTIONS", "Ison consumeCapture requires a MessagePort", { stage: "sink" });
  }
  if (typeof onEvent !== "function") {
    throw new IsonError("INVALID_OPTIONS", "Ison consumeCapture requires an onEvent function", { stage: "sink" });
  }
  if (onFailure !== undefined && typeof onFailure !== "function") {
    throw new IsonError("INVALID_OPTIONS", "Ison consumeCapture requires an onFailure function", { stage: "sink" });
  }
  const state: SinkState = { offset: 0, onFailure };
  port.onmessage = ({ data }: MessageEvent<unknown>) => {
    handleMessage(port, onEvent, data, state);
  };
  return () => port.close();
}

function handleMessage(port: MessagePort, onEvent: CaptureEventListener, data: unknown, state: SinkState): void {
  if (!isCaptureEvent(data)) {
    sendReply(port, {
      type: "error",
      code: "PROTOCOL",
      message: "Ison received a malformed capture event",
      sampleOffset: state.offset,
    });
    return;
  }
  if (data.type === "frame" || data.type === "error") state.offset = data.sampleOffset;
  try {
    const result: unknown = onEvent(data);
    if (isPromiseLike(result)) {
      Promise.resolve(result).catch(() => undefined);
      throw new IsonError("SINK_FAILED", "Ison sinks must consume frames synchronously", { stage: "sink" });
    }
    if (data.type === "end") sendReply(port, { type: "drained" });
  } catch (error) {
    notifyFailure(state, error);
    sendReply(port, { type: "error", ...faultFrom(error, state.offset) });
  } finally {
    if (data.type === "error") sendReply(port, { type: "failed" });
    recycle(port, data);
  }
}

/**
 * Asks the capture's worker, on the sink port, to encode one finished part as Sankshep (or notes that a part stays
 * PCM). The answer comes as an `encoded` event to the sink, after the answers to earlier requests. The part's buffer
 * is transferred.
 */
export function requestSankshep(port: MessagePort, request: SankshepRequest): void {
  if (!isRecord(port) || typeof port.postMessage !== "function") {
    throw new IsonError("INVALID_OPTIONS", "Ison requestSankshep requires a MessagePort", { stage: "sink" });
  }
  if (!isSankshepRequest(request)) {
    throw new IsonError("INVALID_OPTIONS", "Ison requestSankshep requires a valid encode request", { stage: "sink" });
  }
  sendReply(port, request, request.pcm ? [request.pcm] : undefined);
}

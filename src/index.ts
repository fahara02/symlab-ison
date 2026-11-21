import { sampleRate, type CaptureEvent, type CaptureEventListener, type SinkReply } from "./protocol.js";
import type { WorkerSetup, WorkletSetup } from "./protocol.js";

export { sampleRate, type CaptureEvent, type PcmFrame } from "./protocol.js";
export { pcm16ToFloat32 } from "./pcm.js";

interface CaptureSettings {
  /** Try a 16 kHz context by default. Use "device" to test explicit conversion. */
  contextRate?: number | "device";
  frameMs?: 10 | 20;
  bufferMs?: number;
  workletUrl?: URL | string;
  workerUrl?: URL | string;
  timeoutMs?: number;
}

export type CaptureOptions = CaptureSettings & (
  { onEvent: CaptureEventListener; sink?: never } | { sink: MessagePort; onEvent?: never }
);

export interface CaptureSession {
  readonly contextRate: number;
  /** Settles on a successful drain or fatal error. */
  readonly done: Promise<void>;
  stop(): Promise<void>;
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** Read frame bytes synchronously. Copy the valid prefix when retaining them. */
export function consumeCapture(port: MessagePort, onEvent: CaptureEventListener) {
  port.onmessage = ({ data }: MessageEvent<CaptureEvent>) => {
    try {
      const result: unknown = onEvent(data);
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        Promise.resolve(result).catch(() => {});
        throw new TypeError("Ison sinks must consume frames synchronously");
      }
      if (data.type === "end") port.postMessage({ type: "drained" } satisfies SinkReply);
    } catch (error) {
      port.postMessage({ type: "error", message: String(error) } satisfies SinkReply);
    } finally {
      if (data.type === "error") port.postMessage({ type: "failed" } satisfies SinkReply);
      if (data.type === "frame") {
        const buffer = data.pcm;
        port.postMessage({ type: "recycle", buffer } satisfies SinkReply, [buffer]);
      }
    }
  };
  return () => port.close();
}

/** Start from a user gesture. The caller owns and releases the supplied track. */
export async function startCapture(track: MediaStreamTrack, options: CaptureOptions): Promise<CaptureSession> {
  if (track.kind !== "audio" || track.readyState !== "live") throw new TypeError("Ison requires a live audio track");
  const frameMs = options.frameMs ?? 20;
  const bufferMs = options.bufferMs ?? 300;
  const timeoutMs = options.timeoutMs ?? 5000;
  if ((frameMs !== 10 && frameMs !== 20) || !Number.isFinite(bufferMs) || bufferMs < frameMs || bufferMs > 5000
    || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError("Invalid Ison frame, buffer, or timeout setting");
  }
  if ((typeof options.onEvent === "function") === Boolean(options.sink)) {
    throw new TypeError("Ison requires one frame sink");
  }
  const stream = new MediaStream([track]);
  const requested = options.contextRate ?? sampleRate;
  if (requested !== "device" && (!Number.isSafeInteger(requested) || requested < 8000 || requested > 192000)) {
    throw new RangeError("Ison contextRate must be an integer between 8000 and 192000 Hz");
  }
  const createContext = (rate?: number) => new AudioContext(rate === undefined ? undefined : { sampleRate: rate });
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode;
  try {
    context = createContext(requested === "device" ? undefined : requested);
    source = context.createMediaStreamSource(stream);
  } catch (error) {
    await context?.close();
    if (options.contextRate !== undefined) throw error;
    context = createContext();
    try {
      source = context.createMediaStreamSource(stream);
    } catch (fallbackError) {
      await context.close();
      throw fallbackError;
    }
  }
  const graph = context;
  if (!Number.isSafeInteger(graph.sampleRate) || graph.sampleRate < 8000 || graph.sampleRate > 192000) {
    await graph.close();
    throw new RangeError("Ison received an unsupported audio context sample rate");
  }
  const resume = graph.resume();
  // Startup may fail before its other promises are awaited.
  void resume.catch(() => {});
  let tap: AudioWorkletNode | undefined;
  let worker: Worker | undefined;
  let releaseSink: (() => void) | undefined;
  let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  let stopping = false;
  let settled = false;
  let startupError: Error | undefined;
  const done = deferred();
  void done.promise.catch(() => {});
  const sendTrack = (state: "muted" | "unmuted" | "ended") => tap?.port.postMessage({ type: "track", state });
  const mute = () => sendTrack("muted");
  const unmute = () => sendTrack("unmuted");
  const ended = () => { sendTrack("ended"); void stop().catch(() => {}); };

  function settle(error?: Error) {
    if (settled) return;
    settled = true;
    startupError = error;
    clearTimeout(shutdownTimer);
    track.removeEventListener("mute", mute);
    track.removeEventListener("unmute", unmute);
    track.removeEventListener("ended", ended);
    source.disconnect();
    tap?.disconnect();
    tap?.port.close();
    worker?.terminate();
    releaseSink?.();
    void graph.close().catch(() => {});
    if (error) done.reject(error);
    else done.resolve();
  }

  function stop() {
    if (!stopping && !settled) {
      stopping = true;
      shutdownTimer = setTimeout(() => settle(new Error("Ison drain timed out")), timeoutMs);
      tap?.port.postMessage({ type: "stop" });
    }
    return done.promise;
  }

  const startupTimeout = new Promise<never>((_, reject) => {
    startupTimer = setTimeout(() => reject(new Error("Ison start timed out")), timeoutMs);
  });
  try {
    if (!graph.audioWorklet) throw new Error("Ison requires AudioWorklet in a secure context");
    await Promise.race([
      Promise.all([resume, graph.audioWorklet.addModule(String(options.workletUrl ?? new URL("./worklet.js", import.meta.url)))]),
      startupTimeout,
    ]);
    tap = new AudioWorkletNode(graph, "ison-pcm-capture", {
      numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit",
      channelInterpretation: "speakers",
    });
    tap.onprocessorerror = () => settle(new Error("Ison audio worklet failed"));
    worker = options.workerUrl
      ? new Worker(options.workerUrl, { type: "module" })
      : new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    const input = new MessageChannel();
    const output = options.sink ?? new MessageChannel();
    const sink = "port1" in output ? output.port1 : output;
    if (options.onEvent && "port2" in output) releaseSink = consumeCapture(output.port2, options.onEvent);
    const workerReady = deferred();
    const workletReady = deferred();
    worker.onmessage = ({ data }) => {
      if (data === "ready") workerReady.resolve();
      if (data === "drained") settle();
      if (data.error) settle(new Error(data.error));
      if (data.fault) {
        clearTimeout(shutdownTimer);
        shutdownTimer = setTimeout(() => settle(new Error(data.fault)), timeoutMs);
      }
    };
    worker.onerror = () => settle(new Error("Ison Worker failed"));
    tap.port.onmessage = ({ data }) => { if (data === "ready") workletReady.resolve(); };
    const frameSamples = frameMs * sampleRate / 1000;
    const inputSamples = graph.sampleRate === sampleRate ? frameSamples : Math.round(graph.sampleRate / 200);
    worker.postMessage({
      input: input.port2, output: sink, inputRate: graph.sampleRate,
      frameSamples, outputSlots: Math.ceil(bufferMs / frameMs) + 1,
    } satisfies WorkerSetup, [input.port2, sink]);
    tap.port.postMessage({
      input: input.port1, inputSamples, inputSlots: Math.ceil(bufferMs * graph.sampleRate / (1000 * inputSamples)) + 1,
    } satisfies WorkletSetup, [input.port1]);
    await Promise.race([Promise.all([workerReady.promise, workletReady.promise]), startupTimeout, done.promise]);
    if (startupError) throw startupError;
    if (track.readyState !== "live") throw new Error("Ison track ended during setup");
    track.addEventListener("mute", mute);
    track.addEventListener("unmute", unmute);
    track.addEventListener("ended", ended);
    if (track.muted) mute();
    source.connect(tap);
    return { contextRate: graph.sampleRate, done: done.promise, stop };
  } catch (error) {
    settle(error instanceof Error ? error : new Error(String(error)));
    throw error;
  } finally {
    clearTimeout(startupTimer);
  }
}

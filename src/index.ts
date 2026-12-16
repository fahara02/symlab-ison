import { sampleRate, type CaptureEvent, type CaptureEventListener, type SinkReply } from "./protocol.js";
import type { WorkerSetup, WorkletSetup } from "./protocol.js";

export { sampleRate, type CaptureEvent, type PcmFrame } from "./protocol.js";
export { pcm16ToFloat32 } from "./pcm.js";

interface CaptureAssets {
  /** Try a 16 kHz context by default. Use "device" to test explicit conversion. */
  contextRate?: number | "device";
  workletUrl?: URL | string;
  workerUrl?: URL | string;
}

interface CaptureSettings {
  frameMs?: 10 | 20;
  bufferMs?: number;
  timeoutMs?: number;
}

type CaptureSinkOptions = CaptureSettings & (
  { onEvent: CaptureEventListener; sink?: never } | { sink: MessagePort; onEvent?: never }
);

export type CaptureOptions = CaptureAssets & CaptureSinkOptions;

export interface CaptureSession {
  readonly contextRate: number;
  /** Settles on a successful drain or fatal error. */
  readonly done: Promise<void>;
  stop(): Promise<void>;
}

export interface PreparedCapture {
  /** Both modules have loaded. Call start from a user gesture. */
  readonly ready: Promise<void>;
  start(track: MediaStreamTrack, options: CaptureSinkOptions): Promise<CaptureSession>;
  /** Release unused resources. Once started, the session owns them. */
  dispose(): void;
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

function openContext(rate: number | "device") {
  if (rate !== "device" && (!Number.isSafeInteger(rate) || rate < 8000 || rate > 192000)) {
    throw new RangeError("Ison contextRate must be an integer between 8000 and 192000 Hz");
  }
  const context = new AudioContext(rate === "device" ? undefined : { sampleRate: rate });
  if (!Number.isSafeInteger(context.sampleRate) || context.sampleRate < 8000 || context.sampleRate > 192000) {
    void context.close().catch(() => {});
    throw new RangeError("Ison received an unsupported audio context sample rate");
  }
  return context;
}

function loadCaptureAssets(options: CaptureAssets, allowDeviceFallback = true) {
  let context: AudioContext;
  let deviceRate = options.contextRate === "device" || !allowDeviceFallback;
  try {
    context = openContext(deviceRate ? "device" : options.contextRate ?? sampleRate);
  } catch (error) {
    if (options.contextRate !== undefined || deviceRate) throw error;
    context = openContext("device");
    deviceRate = true;
  }
  if (!context.audioWorklet) {
    void context.close().catch(() => {});
    throw new Error("Ison requires AudioWorklet in a secure context");
  }

  let worker: Worker | undefined;
  let closed = false;
  const loaded = deferred();
  const close = () => {
    if (closed) return;
    closed = true;
    loaded.reject(new Error("Ison capture resources closed"));
    worker?.terminate();
    void context.close().catch(() => {});
  };
  void loaded.promise.catch(() => {});
  try {
    const worklet = context.audioWorklet.addModule(String(options.workletUrl ?? new URL("./worklet.js", import.meta.url)));
    const ready = Promise.all([worklet, loaded.promise]).then(() => {});
    void ready.catch(close);
    worker = options.workerUrl
      ? new Worker(options.workerUrl, { type: "module" })
      : new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => { if (data === "loaded") loaded.resolve(); };
    worker.onerror = () => loaded.reject(new Error("Ison Worker failed to load"));
    worker.postMessage({ type: "prepare" });
    return { context, worker, ready, close, deviceRate, isClosed: () => closed };
  } catch (error) {
    close();
    throw error;
  }
}

/** Load the modules before Start. This does not request or connect a track. */
export function prepareCapture(options: CaptureAssets = {}): PreparedCapture {
  const resources = loadCaptureAssets(options);
  let available = true;
  let loadError: Error | undefined;
  void resources.ready.catch(error => { loadError = error instanceof Error ? error : new Error(String(error)); });
  return {
    ready: resources.ready,
    async start(track, sink) {
      if (!available) throw new Error("Ison prepared capture has already been used or disposed");
      available = false;
      // A failed load already closed the graph; surface the load error instead of
      // letting the device-rate fallback silently reload fresh assets.
      if (resources.isClosed()) throw loadError ?? new Error("Ison prepared capture failed to load");
      try { return await startSession(track, { ...options, ...sink }, resources); }
      catch (error) { resources.close(); throw error; }
    },
    dispose() {
      if (!available) return;
      available = false;
      resources.close();
    },
  };
}

/** Start from a user gesture. The caller owns and releases the supplied track. */
export function startCapture(track: MediaStreamTrack, options: CaptureOptions): Promise<CaptureSession> {
  return startSession(track, options);
}

async function startSession(track: MediaStreamTrack, options: CaptureOptions, prepared?: ReturnType<typeof loadCaptureAssets>) {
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
  let resources = prepared ?? loadCaptureAssets(options);
  let source: MediaStreamAudioSourceNode;
  try {
    source = resources.context.createMediaStreamSource(stream);
  } catch (error) {
    const unusable = resources.isClosed();
    resources.close();
    if (options.contextRate !== undefined || resources.deviceRate || unusable) throw error;
    resources = loadCaptureAssets(options, false);
    try {
      source = resources.context.createMediaStreamSource(stream);
    } catch (fallbackError) {
      resources.close();
      throw fallbackError;
    }
  }
  const { context: graph, worker } = resources;
  let tap: AudioWorkletNode | undefined;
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
    releaseSink?.();
    resources.close();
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
    await Promise.race([
      Promise.all([graph.resume(), resources.ready]),
      startupTimeout,
    ]);
    tap = new AudioWorkletNode(graph, "symlab-ison-capture", {
      numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit",
      channelInterpretation: "speakers",
    });
    tap.onprocessorerror = () => settle(new Error("Ison audio worklet failed"));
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
        // The terminal error event is already queued to the sink. An external sink
        // owes no reply, so settle after a short bounded grace that lets the event
        // dispatch. An onEvent sink replies "failed" via the worker, with the drain
        // timeout as the backstop for a throwing handler.
        shutdownTimer = setTimeout(() => settle(new Error(data.fault)), options.sink ? Math.min(timeoutMs, 250) : timeoutMs);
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

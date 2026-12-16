/** One capture session: validation, source fallback, handshake, lifecycle and cleanup. */
import type { CaptureOptions, CaptureSession } from "./contracts.js";
import { deferred, type Deferred } from "./deferred.js";
import { isIsonErrorCode, IsonError, toIsonError } from "./errors.js";
import {
  isWorkletToOwner,
  isWorkerToOwner,
  protocolVersion,
  sampleRate,
  sinkFaultGraceMs,
  type ContextState,
  type Fault,
  type OwnerContextMessage,
  type WorkletSetup,
  type WorkerSetup,
} from "./protocol.js";
import { loadCaptureResources, type CaptureResources } from "./resources.js";
import { resolveSettings, type ResolvedSettings } from "./settings.js";
import { consumeCapture } from "./sink.js";

interface SourceConnection {
  readonly resources: CaptureResources;
  readonly source: MediaStreamAudioSourceNode;
}

function validateTrack(track: MediaStreamTrack): void {
  let live = false;
  try {
    live = track.kind === "audio" && track.readyState === "live";
  } catch (error) {
    throw new IsonError("INVALID_TRACK", "Ison requires a live audio track", { cause: error, stage: "start" });
  }
  if (!live) throw new IsonError("INVALID_TRACK", "Ison requires a live audio track", { stage: "start" });
}

function connectSource(
  track: MediaStreamTrack,
  options: CaptureOptions,
  prepared: CaptureResources | undefined,
): SourceConnection {
  let resources = prepared ?? loadCaptureResources(options);
  try {
    return { resources, source: resources.context.createMediaStreamSource(new MediaStream([track])) };
  } catch (error) {
    const unusable = resources.isClosed();
    resources.close();
    if (options.contextRate !== undefined || resources.deviceRate || unusable) {
      throw toIsonError(error, "CAPTURE_FAILED", "source");
    }
    resources = loadCaptureResources({ ...options, contextRate: "device" });
    try {
      return { resources, source: resources.context.createMediaStreamSource(new MediaStream([track])) };
    } catch (fallbackError) {
      resources.close();
      throw toIsonError(fallbackError, "CAPTURE_FAILED", "source");
    }
  }
}

function runCleanup(action: () => void): void {
  try {
    action();
  } catch {
    return;
  }
}

interface RuntimeInput {
  readonly track: MediaStreamTrack;
  readonly options: CaptureOptions;
  readonly settings: ResolvedSettings;
  readonly resources: CaptureResources;
  readonly source: MediaStreamAudioSourceNode;
}

class CaptureRuntime {
  private readonly track: MediaStreamTrack;
  private readonly options: CaptureOptions;
  private readonly settings: ResolvedSettings;
  private readonly resources: CaptureResources;
  private readonly source: MediaStreamAudioSourceNode;
  private readonly done: Deferred = deferred();
  private readonly workerReady: Deferred = deferred();
  private readonly workletReady: Deferred = deferred();
  private tap: AudioWorkletNode | undefined;
  private releaseSink: (() => void) | undefined;
  private removeContextListener: (() => void) | undefined;
  private shutdownTimer: ReturnType<typeof setTimeout> | undefined;
  private startupTimer: ReturnType<typeof setTimeout> | undefined;
  private sinkCause: unknown;
  private contextPaused = false;
  private lastContextState: ContextState | undefined;
  private stopping = false;
  private settled = false;
  private startupError: Error | undefined;
  private readonly onMute = (): void => this.sendTrack("muted");
  private readonly onUnmute = (): void => this.sendTrack("unmuted");
  private readonly onEnded = (): void => {
    this.sendTrack("ended");
    void this.stop().catch(() => undefined);
  };
  private readonly onContextStateChange = (): void => this.handleContextState();

  constructor(input: RuntimeInput) {
    this.track = input.track;
    this.options = input.options;
    this.settings = input.settings;
    this.resources = input.resources;
    this.source = input.source;
  }

  async start(): Promise<CaptureSession> {
    const startupTimeout = this.armStartupTimeout();
    try {
      await Promise.race([Promise.all([this.resources.context.resume(), this.resources.ready]), startupTimeout]);
      this.installTap();
      await Promise.race([
        Promise.all([this.workerReady.promise, this.workletReady.promise]),
        startupTimeout,
        this.done.promise,
      ]);
      if (this.startupError) throw this.startupError;
      this.ensureTrackLive();
      this.listenContext();
      this.attachTrack();
      return {
        contextRate: this.resources.context.sampleRate,
        done: this.done.promise,
        stop: () => this.stop(),
      };
    } catch (error) {
      const failure = toIsonError(error, "CAPTURE_FAILED", "start");
      this.settle(failure);
      throw failure;
    } finally {
      clearTimeout(this.startupTimer);
    }
  }

  private armStartupTimeout(): Promise<never> {
    return new Promise<never>((_, reject) => {
      this.startupTimer = setTimeout(
        () => reject(new IsonError("START_TIMEOUT", "Ison start timed out", { stage: "start" })),
        this.settings.timeoutMs,
      );
    });
  }

  private installTap(): void {
    const graph = this.resources.context;
    const tap = new AudioWorkletNode(graph, "symlab-ison-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
    });
    tap.onprocessorerror = () =>
      this.settle(new IsonError("WORKLET_FAILED", "Ison audio worklet failed", { stage: "running" }));
    this.tap = tap;
    const input = new MessageChannel();
    const sinkPort = this.sinkPort();
    this.wireWorker();
    tap.port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data === "ready") {
        this.workletReady.resolve();
        return;
      }
      if (isWorkletToOwner(data) && data !== "ready") {
        this.settle(this.errorFromFault(data.error, "worklet"));
        return;
      }
      this.settle(new IsonError("PROTOCOL", "Ison received a malformed worklet message", { stage: "worklet" }));
    };
    this.sendSetup(graph, tap, input, sinkPort);
  }

  private sinkPort(): MessagePort {
    const output = this.options.sink ?? new MessageChannel();
    const port = "port1" in output ? output.port1 : output;
    if (this.options.onEvent && "port2" in output) {
      this.releaseSink = consumeCapture(output.port2, this.options.onEvent, (error) => {
        if (this.sinkCause === undefined) this.sinkCause = error;
      });
    }
    return port;
  }

  private wireWorker(): void {
    const worker = this.resources.worker;
    worker.onmessage = ({ data }: MessageEvent<unknown>) => this.handleWorkerMessage(data);
    worker.onerror = () => this.settle(new IsonError("WORKER_FAILED", "Ison Worker failed", { stage: "start" }));
  }

  private handleWorkerMessage(data: unknown): void {
    if (!isWorkerToOwner(data)) {
      this.settle(new IsonError("PROTOCOL", "Ison received a malformed worker message", { stage: "worker" }));
      return;
    }
    if (data === "ready") {
      this.workerReady.resolve();
      return;
    }
    if (data === "drained") {
      this.settle();
      return;
    }
    if (data === "loaded") return;
    if ("error" in data) {
      this.settle(this.errorFromFault(data.error, "worker"));
      return;
    }
    this.handleFault(data.fault);
  }

  private errorFromFault(fault: Fault, stage: string): IsonError {
    const code = isIsonErrorCode(fault.code) ? fault.code : "CAPTURE_FAILED";
    return new IsonError(code, fault.message, { stage, sampleOffset: fault.sampleOffset, cause: this.sinkCause });
  }

  private handleFault(fault: Fault): void {
    clearTimeout(this.shutdownTimer);
    // The terminal error event is already queued to the sink. An external sink
    // owes no reply, so settle after a short bounded grace that lets the event dispatch.
    const grace = this.options.sink ? Math.min(this.settings.timeoutMs, sinkFaultGraceMs) : this.settings.timeoutMs;
    this.shutdownTimer = setTimeout(() => this.settle(this.errorFromFault(fault, "worker")), grace);
  }

  private sendSetup(graph: AudioContext, tap: AudioWorkletNode, input: MessageChannel, sinkPort: MessagePort): void {
    const frameSamples = (this.settings.frameMs * sampleRate) / 1000;
    const inputSamples = graph.sampleRate === sampleRate ? frameSamples : Math.round(graph.sampleRate / 200);
    const outputSlots = Math.ceil(this.settings.bufferMs / this.settings.frameMs) + 1;
    this.resources.worker.postMessage(
      {
        input: input.port2,
        output: sinkPort,
        inputRate: graph.sampleRate,
        frameSamples,
        outputSlots,
        version: protocolVersion,
      } satisfies WorkerSetup,
      [input.port2, sinkPort],
    );
    const inputSlots = Math.ceil((this.settings.bufferMs * graph.sampleRate) / (1000 * inputSamples)) + 1;
    tap.port.postMessage(
      {
        input: input.port1,
        inputSamples,
        inputSlots,
        sampleRate: graph.sampleRate,
        version: protocolVersion,
      } satisfies WorkletSetup,
      [input.port1],
    );
  }

  private listenContext(): void {
    const context = this.resources.context;
    if (typeof context.addEventListener === "function") {
      context.addEventListener("statechange", this.onContextStateChange);
      this.removeContextListener = () => context.removeEventListener("statechange", this.onContextStateChange);
      return;
    }
    const target = context as AudioContext & { onstatechange: ((event: Event) => void) | null };
    const previous = target.onstatechange;
    target.onstatechange = this.onContextStateChange;
    this.removeContextListener = () => {
      target.onstatechange = previous;
    };
  }

  private handleContextState(): void {
    let state: unknown;
    try {
      state = this.resources.context.state;
    } catch {
      return;
    }
    if (state === "suspended" || state === "interrupted") {
      this.markContextPaused(state);
      return;
    }
    if (state === "running") this.markContextRunning();
  }

  private markContextPaused(state: ContextState): void {
    const wasPaused = this.contextPaused;
    this.contextPaused = true;
    if (!wasPaused || state !== this.lastContextState) this.postContext(state);
    this.lastContextState = state;
    if (wasPaused) return;
    try {
      void Promise.resolve(this.resources.context.resume())
        .then(() => {
          if (this.resources.context.state === "running") this.markContextRunning();
        })
        .catch(() => undefined);
    } catch {
      return;
    }
  }

  private markContextRunning(): void {
    if (!this.contextPaused) return;
    this.contextPaused = false;
    this.lastContextState = "running";
    this.postContext("running");
  }

  private postContext(state: ContextState): void {
    if (this.settled) return;
    this.resources.worker.postMessage({ type: "context", state } satisfies OwnerContextMessage);
  }

  private ensureTrackLive(): void {
    let live = false;
    try {
      live = this.track.readyState === "live";
    } catch (error) {
      throw new IsonError("INVALID_TRACK", "Ison requires a live audio track", { cause: error, stage: "start" });
    }
    if (!live) throw new IsonError("TRACK_ENDED", "Ison track ended during setup", { stage: "start" });
  }

  private sendTrack(state: "muted" | "unmuted" | "ended"): void {
    this.tap?.port.postMessage({ type: "track", state });
  }

  private attachTrack(): void {
    const tap = this.tap;
    if (!tap) throw new IsonError("WORKLET_FAILED", "Ison audio worklet failed", { stage: "start" });
    try {
      this.track.addEventListener("mute", this.onMute);
      this.track.addEventListener("unmute", this.onUnmute);
      this.track.addEventListener("ended", this.onEnded);
      if (this.track.muted) this.sendTrack("muted");
      this.source.connect(tap);
    } catch (error) {
      throw toIsonError(error, "CAPTURE_FAILED", "start");
    }
  }

  private stop(): Promise<void> {
    if (!this.stopping && !this.settled) {
      this.stopping = true;
      this.shutdownTimer = setTimeout(
        () => this.settle(new IsonError("DRAIN_TIMEOUT", "Ison drain timed out", { stage: "stop" })),
        this.settings.timeoutMs,
      );
      this.tap?.port.postMessage({ type: "stop" });
    }
    return this.done.promise;
  }

  private settle(error?: Error): void {
    if (this.settled) return;
    this.settled = true;
    this.startupError = error;
    clearTimeout(this.shutdownTimer);
    clearTimeout(this.startupTimer);
    this.releaseResources();
    if (error) this.done.reject(error);
    else this.done.resolve();
  }

  private releaseResources(): void {
    const actions: (() => void)[] = [
      () => this.track.removeEventListener("mute", this.onMute),
      () => this.track.removeEventListener("unmute", this.onUnmute),
      () => this.track.removeEventListener("ended", this.onEnded),
      () => this.removeContextListener?.(),
      () => this.source.disconnect(),
      () => this.tap?.disconnect(),
      () => this.tap?.port.close(),
      () => this.releaseSink?.(),
      () => this.resources.close(),
    ];
    for (const action of actions) runCleanup(action);
  }
}

/** Starts a capture from the supplied live audio track; the caller keeps ownership of the track. */
export async function startSession(
  track: MediaStreamTrack,
  options: CaptureOptions,
  prepared?: CaptureResources,
): Promise<CaptureSession> {
  validateTrack(track);
  const settings = resolveSettings(options);
  const connection = connectSource(track, options, prepared);
  try {
    const runtime = new CaptureRuntime({
      track,
      options,
      settings,
      resources: connection.resources,
      source: connection.source,
    });
    return await runtime.start();
  } catch (error) {
    connection.resources.close();
    throw error;
  }
}

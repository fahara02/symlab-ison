/** One capture session: validation, source fallback, handshake, marks, track switches, lifecycle and cleanup. */
import type { CaptureOptions, CaptureSession } from "./contracts.js";
import { deferred, type Deferred } from "./deferred.js";
import { isIsonErrorCode, IsonError, toIsonError } from "./errors.js";
import {
  isWorkletToOwner,
  isWorkerToOwner,
  sinkFaultGraceMs,
  type ContextState,
  type DeviceRef,
  type Fault,
  type MicLostWhy,
  type OwnerContextMessage,
  type OwnerNote,
  type OwnerNoteMessage,
  type OwnerSwitchMessage,
} from "./protocol.js";
import type { CaptureResources, OpenedContext } from "./resources.js";
import { resolveSettings, type ResolvedSettings } from "./settings.js";
import { consumeCapture } from "./sink.js";
import { closeTap, connectSource, resourcesFor, runCleanup, validateTrack } from "./source.js";
import {
  bounded,
  createTapNode,
  deviceMissing,
  listenDevices,
  listenState,
  workerSetup,
  workletSetup,
  type Bound,
  type Tap,
} from "./tap.js";
import { deviceOf, forcedProcessing, processingOf, sameDevice, trackRate } from "./track-info.js";
import { WakeLockHold } from "./wake-lock.js";

interface RuntimeInput {
  readonly track: MediaStreamTrack;
  readonly options: CaptureOptions;
  readonly settings: ResolvedSettings;
  readonly resources: CaptureResources;
  readonly source: MediaStreamAudioSourceNode;
}

class CaptureRuntime {
  private track: MediaStreamTrack;
  private context: AudioContext;
  private source: MediaStreamAudioSourceNode;
  private readonly options: CaptureOptions;
  private readonly settings: ResolvedSettings;
  private readonly resources: CaptureResources;
  private readonly done: Deferred = deferred();
  private readonly workerReady: Deferred = deferred();
  private readonly workletReady: Deferred = deferred();
  private readonly wakeLock = new WakeLockHold(() => this.note({ type: "hint", kind: "noWakeLock" }));
  private readonly away = new Set<MicLostWhy>();
  private tap: AudioWorkletNode | undefined;
  private device: DeviceRef;
  private knownRate: number | undefined;
  private releaseSink: (() => void) | undefined;
  private removeContextListener: (() => void) | undefined;
  private removeDeviceListener: (() => void) | undefined;
  private shutdownTimer: ReturnType<typeof setTimeout> | undefined;
  private startupTimer: ReturnType<typeof setTimeout> | undefined;
  private switched: Deferred | undefined;
  private switching: Promise<void> = Promise.resolve();
  private switchBusy = false;
  private sinkCause: unknown;
  private contextPaused = false;
  private lastContextState: ContextState | undefined;
  private stopping = false;
  private settled = false;
  private startupError: Error | undefined;
  private readonly onMute = (): void => {
    this.sendTrack("muted");
    this.lose("muted");
  };
  private readonly onUnmute = (): void => {
    this.sendTrack("unmuted");
    this.away.delete("muted");
  };
  private readonly onEnded = (): void => {
    this.sendTrack("ended");
    this.lose("ended");
    if (this.settings.whenTrackEnds === "wait") runCleanup(() => this.source.disconnect());
    else void this.stop().catch(() => undefined);
  };
  private readonly onContextStateChange = (): void => this.handleContextState();
  private readonly onDeviceChange = (): void => void this.checkDevice();

  constructor(input: RuntimeInput) {
    this.track = input.track;
    this.options = input.options;
    this.settings = input.settings;
    this.resources = input.resources;
    this.context = input.resources.context;
    this.source = input.source;
    this.device = deviceOf(input.track);
    this.knownRate = trackRate(input.track);
  }

  async start(): Promise<CaptureSession> {
    const startupTimeout = this.armStartupTimeout();
    try {
      await Promise.race([Promise.all([this.context.resume(), this.resources.ready]), startupTimeout]);
      this.installTap();
      await Promise.race([
        Promise.all([this.workerReady.promise, this.workletReady.promise]),
        startupTimeout,
        this.done.promise,
      ]);
      if (this.startupError) throw this.startupError;
      this.ensureTrackLive();
      this.removeContextListener = listenState(this.context, this.onContextStateChange);
      this.announce();
      this.attachTrack();
      this.source.connect(this.requireTap());
      this.removeDeviceListener = listenDevices(this.onDeviceChange);
      if (this.settings.wakeLock) this.wakeLock.acquire();
      return this.session();
    } catch (error) {
      const failure = toIsonError(error, "CAPTURE_FAILED", "start");
      this.settle(failure);
      throw failure;
    } finally {
      clearTimeout(this.startupTimer);
    }
  }

  private session(): CaptureSession {
    const context = (): AudioContext => this.context;
    return {
      get contextRate() {
        return context().sampleRate;
      },
      done: this.done.promise,
      stop: () => this.stop(),
      switchTrack: (track) => this.switchTrack(track),
    };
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
    const tap = createTapNode(this.context);
    this.tap = tap;
    const input = new MessageChannel();
    const sinkPort = this.sinkPort();
    this.wireWorker();
    this.wireTap(tap, this.workletReady);
    this.resources.worker.postMessage(workerSetup(input.port2, sinkPort, this.settings), [input.port2, sinkPort]);
    tap.port.postMessage(workletSetup(this.context, input.port1, this.settings), [input.port1]);
  }

  /** Routes a worklet node's messages: `ready` resolves `ready`; an error before it rejects it, after it ends all. */
  private wireTap(tap: AudioWorkletNode, ready: Deferred): void {
    let isReady = false;
    const fail = (error: IsonError): void => {
      if (isReady) this.settle(error);
      else ready.reject(error);
    };
    tap.onprocessorerror = () =>
      this.settle(new IsonError("WORKLET_FAILED", "Ison audio worklet failed", { stage: "running" }));
    tap.port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data === "ready") {
        isReady = true;
        ready.resolve();
      } else if (isWorkletToOwner(data) && data !== "ready") fail(this.errorFromFault(data.error, "worklet"));
      else fail(new IsonError("PROTOCOL", "Ison received a malformed worklet message", { stage: "worklet" }));
    };
    void ready.promise.catch((error: unknown) => {
      if (tap === this.tap) this.settle(toIsonError(error, "WORKLET_FAILED", "worklet"));
    });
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
    if (data === "ready") this.workerReady.resolve();
    else if (data === "drained") this.settle();
    else if (data === "switched") this.switched?.resolve();
    else if (data === "loaded") return;
    else if ("error" in data) this.settle(this.errorFromFault(data.error, "worker"));
    else this.handleFault(data.fault);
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

  /** The track's processing, if the browser reports any, and any it forced on, placed before the first sample. */
  private announce(): void {
    const processing = processingOf(this.track);
    if (Object.values(processing).some((value) => value !== null)) this.note({ type: "processing", ...processing });
    for (const which of forcedProcessing(this.track, processing, this.settings.processing)) {
      this.note({ type: "processingForced", which });
    }
  }

  private note(note: OwnerNote): void {
    if (this.settled) return;
    this.resources.worker.postMessage({ type: "note", note } satisfies OwnerNoteMessage);
  }

  /** The microphone went away: one mark, at the sample where the worklet hears of it, until it comes back. */
  private lose(why: MicLostWhy): void {
    const first = this.away.size === 0;
    this.away.add(why);
    if (first && !this.settled) this.tap?.port.postMessage({ type: "micLost", why });
  }

  private handleContextState(): void {
    let state: unknown;
    try {
      state = this.context.state;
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
    // Ison never suspends its own context, so a pause is always the system's or the browser's.
    if (state === "suspended" || state === "interrupted") this.lose(state);
    if (wasPaused) return;
    const context = this.context;
    try {
      void Promise.resolve(context.resume())
        .then(() => {
          if (context === this.context && context.state === "running") this.markContextRunning();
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
    this.away.delete("suspended");
    this.away.delete("interrupted");
    this.postContext("running");
  }

  private postContext(state: ContextState): void {
    if (this.settled) return;
    this.resources.worker.postMessage({ type: "context", state } satisfies OwnerContextMessage);
  }

  /** On a device change: a vanished device is a mic loss; a moved default device or a new rate is a switch. */
  private async checkDevice(): Promise<void> {
    if (this.settled || this.stopping) return;
    const track = this.track;
    if (await deviceMissing(deviceOf(track))) this.lose("deviceLost");
    else if (this.deviceMoved(track) && track === this.track && !this.settled) {
      await this.switchTrack(track).catch(() => undefined);
    }
  }

  private deviceMoved(track: MediaStreamTrack): boolean {
    const rate = trackRate(track);
    return !sameDevice(deviceOf(track), this.device) || (rate !== undefined && rate !== this.knownRate);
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

  private requireTap(): AudioWorkletNode {
    if (!this.tap) throw new IsonError("WORKLET_FAILED", "Ison audio worklet failed", { stage: "start" });
    return this.tap;
  }

  private attachTrack(): void {
    try {
      this.track.addEventListener("mute", this.onMute);
      this.track.addEventListener("unmute", this.onUnmute);
      this.track.addEventListener("ended", this.onEnded);
      if (this.track.muted) this.onMute();
    } catch (error) {
      throw toIsonError(error, "CAPTURE_FAILED", "start");
    }
  }

  private detachTrack(): void {
    runCleanup(() => this.track.removeEventListener("mute", this.onMute));
    runCleanup(() => this.track.removeEventListener("unmute", this.onUnmute));
    runCleanup(() => this.track.removeEventListener("ended", this.onEnded));
  }

  private bound(stage: string): Bound {
    return { timeoutMs: this.settings.timeoutMs, stage, over: this.done.promise };
  }

  private switchTrack(track: MediaStreamTrack): Promise<void> {
    const run = this.switching.then(() => this.performSwitch(track));
    this.switching = run.catch(() => undefined);
    return run;
  }

  private async performSwitch(track: MediaStreamTrack): Promise<void> {
    if (this.stopping || this.settled) {
      throw new IsonError("RESOURCES_CLOSED", "Ison capture has stopped", { stage: "switch" });
    }
    validateTrack(track, "switch");
    this.switchBusy = true;
    try {
      const next = await this.openTap(track);
      try {
        await this.handOver(track, next);
      } catch (error) {
        const failure = toIsonError(error, "CAPTURE_FAILED", "switch");
        this.settle(failure);
        throw failure;
      }
    } finally {
      this.switchBusy = false;
    }
  }

  /** A context at the new track's rate (the current one if it matches), a source and a ready worklet node. */
  private async openTap(track: MediaStreamTrack): Promise<Tap> {
    const opened = this.contextFor(track);
    const fresh = opened.context !== this.context;
    let node: AudioWorkletNode | undefined;
    try {
      await bounded(Promise.all([fresh ? opened.context.resume() : undefined, opened.ready]), this.bound("switch"));
      const source = opened.context.createMediaStreamSource(new MediaStream([track]));
      node = createTapNode(opened.context);
      const input = new MessageChannel();
      const ready = deferred();
      this.wireTap(node, ready);
      node.port.postMessage(workletSetup(opened.context, input.port1, this.settings), [input.port1]);
      await bounded(ready.promise, this.bound("switch"));
      return { context: opened.context, source, node, input, fresh };
    } catch (error) {
      if (node) runCleanup(() => node?.port.close());
      if (fresh) runCleanup(() => void opened.context.close().catch(() => undefined));
      throw toIsonError(error, "CAPTURE_FAILED", "switch");
    }
  }

  /** A context at the track's rate: the current one when it matches, or when another cannot be opened. */
  private contextFor(track: MediaStreamTrack): OpenedContext {
    const current = { context: this.context, ready: Promise.resolve() };
    const rate = this.options.contextRate === undefined ? trackRate(track) : undefined;
    if (rate === undefined || rate === this.context.sampleRate) return current;
    try {
      return this.resources.openContext(rate);
    } catch {
      return current; // the browser converts the new track's rate
    }
  }

  /** The new tap starts filling while the old one drains; the worker joins them at the old one's last sample. */
  private async handOver(track: MediaStreamTrack, next: Tap): Promise<void> {
    const to = deviceOf(track);
    const processing = processingOf(track);
    const message: OwnerSwitchMessage = {
      type: "switch",
      input: next.input.port2,
      from: this.device,
      to,
      sampleRate: trackRate(track) ?? next.context.sampleRate,
      processing,
      forced: forcedProcessing(track, processing, this.settings.processing),
    };
    this.switched = deferred();
    this.resources.worker.postMessage(message, [next.input.port2]);
    const old = { source: this.source, node: this.requireTap() };
    this.detachTrack();
    next.source.connect(next.node);
    this.track = track;
    this.source = next.source;
    this.tap = next.node;
    this.device = to;
    this.knownRate = trackRate(track);
    this.away.clear();
    old.node.port.postMessage({ type: "handOver" });
    try {
      await bounded(this.switched.promise, this.bound("switch"));
    } finally {
      closeTap(old);
    }
    if (next.fresh) this.adoptContext(next);
    this.attachTrack();
  }

  private adoptContext(next: Tap): void {
    this.removeContextListener?.();
    this.resources.adopt({ context: next.context, ready: Promise.resolve() });
    this.context = next.context;
    this.contextPaused = false;
    this.removeContextListener = listenState(this.context, this.onContextStateChange);
  }

  private stop(): Promise<void> {
    if (!this.stopping && !this.settled) {
      this.stopping = true;
      if (this.switchBusy) void this.switching.then(() => this.sendStop());
      else this.sendStop();
    }
    return this.done.promise;
  }

  private sendStop(): void {
    if (this.settled) return;
    this.shutdownTimer = setTimeout(
      () => this.settle(new IsonError("DRAIN_TIMEOUT", "Ison drain timed out", { stage: "stop" })),
      this.settings.timeoutMs,
    );
    this.tap?.port.postMessage({ type: "stop" });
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
    this.detachTrack();
    const actions: (() => void)[] = [
      () => this.wakeLock.release(),
      () => this.removeContextListener?.(),
      () => this.removeDeviceListener?.(),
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
  const connection = connectSource(track, options, resourcesFor(track, options, prepared));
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

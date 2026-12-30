/** The audio-thread end of a capture, the setups sent to the worklet and worker, and the host events a capture hears. */
import type { ResolvedSettings } from "./settings.js";
import { IsonError } from "./errors.js";
import {
  protocolVersion,
  resampledInputSamples,
  sampleRate,
  type DeviceRef,
  type WorkerSetup,
  type WorkletSetup,
} from "./protocol.js";

/** A worklet node fed by a source, with the channel its buffers travel to the worker on. */
export interface Tap {
  readonly context: AudioContext;
  readonly source: MediaStreamAudioSourceNode;
  readonly node: AudioWorkletNode;
  readonly input: MessageChannel;
  /** True when the context was opened for this tap and is not yet the capture's. */
  readonly fresh: boolean;
}

/** Creates the capture node: one mono input, no output. */
export function createTapNode(context: AudioContext): AudioWorkletNode {
  return new AudioWorkletNode(context, "symlab-ison-capture", {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    channelCount: 1,
    channelCountMode: "explicit",
    channelInterpretation: "speakers",
  });
}

function frameSamplesOf(settings: ResolvedSettings): number {
  return (settings.frameMs * sampleRate) / 1000;
}

/** The worklet's setup: 16 kHz buffers, whole frames when no conversion is needed and 5 ms when it is. */
export function workletSetup(context: AudioContext, input: MessagePort, settings: ResolvedSettings): WorkletSetup {
  const inputSamples = context.sampleRate === sampleRate ? frameSamplesOf(settings) : resampledInputSamples;
  return {
    input,
    inputSamples,
    inputSlots: Math.ceil((settings.bufferMs * sampleRate) / (1000 * inputSamples)) + 1,
    sampleRate: context.sampleRate,
    version: protocolVersion,
    quietDb: settings.quietDb,
  };
}

/** The worker's setup. Its input is always 16 kHz: the worklet converts. */
export function workerSetup(input: MessagePort, output: MessagePort, settings: ResolvedSettings): WorkerSetup {
  return {
    input,
    output,
    inputRate: sampleRate,
    frameSamples: frameSamplesOf(settings),
    outputSlots: Math.ceil(settings.bufferMs / settings.frameMs) + 1,
    version: protocolVersion,
    ...(settings.sankshep ? { sankshep: settings.sankshep } : {}),
  };
}

/** Listens for a context's state changes; returns the way to stop. */
export function listenState(context: AudioContext, listener: () => void): () => void {
  if (typeof context.addEventListener === "function") {
    context.addEventListener("statechange", listener);
    return () => context.removeEventListener("statechange", listener);
  }
  const target = context as AudioContext & { onstatechange: ((event: Event) => void) | null };
  const previous = target.onstatechange;
  target.onstatechange = listener;
  return () => {
    target.onstatechange = previous;
  };
}

function mediaDevices(): MediaDevices | undefined {
  try {
    const devices = globalThis.navigator?.mediaDevices;
    return typeof devices?.addEventListener === "function" ? devices : undefined;
  } catch {
    return undefined;
  }
}

/** Listens for devices coming and going; returns the way to stop. */
export function listenDevices(listener: () => void): () => void {
  const devices = mediaDevices();
  if (!devices) return () => undefined;
  devices.addEventListener("devicechange", listener);
  return () => devices.removeEventListener("devicechange", listener);
}

/** Whether a named input device is no longer in the browser's list. Unknown answers count as present. */
export async function deviceMissing(device: DeviceRef): Promise<boolean> {
  if (!device.deviceId || device.deviceId === "default") return false;
  try {
    const inputs = (await (mediaDevices()?.enumerateDevices() ?? Promise.resolve([]))).filter(
      (info) => info.kind === "audioinput" && info.deviceId,
    );
    return inputs.length > 0 && !inputs.some((info) => info.deviceId === device.deviceId);
  } catch {
    return false;
  }
}

/** Limits for a step that waits on the audio graph or the worker. */
export interface Bound {
  readonly timeoutMs: number;
  readonly stage: string;
  /** Settles when the capture does; the wait ends then too. */
  readonly over: Promise<void>;
}

/** Waits for `promise`, but not past the timeout or the end of the capture. */
export function bounded<T>(promise: Promise<T>, bound: Bound): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new IsonError("START_TIMEOUT", `Ison ${bound.stage} timed out`, { stage: bound.stage })),
      bound.timeoutMs,
    );
  });
  const ended = bound.over.then(() => {
    throw new IsonError("RESOURCES_CLOSED", "Ison capture has ended", { stage: bound.stage });
  });
  return Promise.race([promise, timeout, ended]).finally(() => clearTimeout(timer));
}

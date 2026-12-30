/** Validation and normalization of capture options. */
import type { CaptureAssets, CaptureOptions } from "./contracts.js";
import { IsonError } from "./errors.js";
import {
  defaultBufferMs,
  defaultFrameMs,
  defaultQuietDb,
  defaultTimeoutMs,
  frameDurations,
  isProcessingName,
  isRecord,
  maxBufferMs,
  maxContextRate,
  minContextRate,
  type ProcessingName,
} from "./protocol.js";
import { isSankshepBitrate, sankshepBitrateDefault, type SankshepSettings } from "./sankshep.js";

/** Validated settings used by one capture session. */
export interface ResolvedSettings {
  readonly frameMs: 10 | 20;
  readonly bufferMs: number;
  readonly timeoutMs: number;
  readonly quietDb: number;
  readonly wakeLock: boolean;
  readonly whenTrackEnds: "stop" | "wait";
  readonly processing: Partial<Record<ProcessingName, boolean>> | undefined;
  /** Sankshep at this bitrate, or off. */
  readonly sankshep: Required<SankshepSettings> | undefined;
}

/** Quietest level accepted for `quietDb`. */
const minQuietDb = -120;

/** Whether a value is an accepted explicit audio context sample rate. */
export function isValidContextRate(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= minContextRate && (value as number) <= maxContextRate;
}

function validateAssetUrls(assets: CaptureAssets): void {
  const validUrl = (value: unknown): boolean =>
    value === undefined || typeof value === "string" || value instanceof URL;
  if (!validUrl(assets.workletUrl) || !validUrl(assets.workerUrl)) {
    throw new IsonError("INVALID_OPTIONS", "Ison asset URLs must be a URL or string", { stage: "options" });
  }
}

/** Validates context rate and asset URL options before loading resources. */
export function validateAssets(assets: CaptureAssets): void {
  if (!isRecord(assets)) {
    throw new IsonError("INVALID_OPTIONS", "Ison options must be an object", { stage: "options" });
  }
  if (assets.contextRate !== undefined && assets.contextRate !== "device" && !isValidContextRate(assets.contextRate)) {
    throw new IsonError("INVALID_OPTIONS", "Ison contextRate must be an integer between 8000 and 192000 Hz", {
      stage: "options",
    });
  }
  validateAssetUrls(assets);
}

function isFrameDuration(value: unknown): value is 10 | 20 {
  return frameDurations.includes(value as 10 | 20);
}

function isValidBuffer(value: unknown, frameMs: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= frameMs && value <= maxBufferMs;
}

function isValidTimeout(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function validateSinkChoice(options: CaptureOptions): void {
  const hasCallback = typeof options.onEvent === "function";
  if (hasCallback === Boolean(options.sink)) {
    throw new IsonError("INVALID_OPTIONS", "Ison requires one frame sink", { stage: "options" });
  }
}

function invalid(message: string): IsonError {
  return new IsonError("INVALID_OPTIONS", message, { stage: "options" });
}

function validateEncoding(encoding: unknown): void {
  if (encoding !== undefined && encoding !== "pcm" && encoding !== "opus") {
    throw invalid('Ison encoding must be "pcm" or "opus"');
  }
}

/** Sankshep's settings: off unless asked for, by `sankshep` or by the old spelling `encoding: "opus"`. */
function resolveSankshep(value: unknown, encoding: unknown): Required<SankshepSettings> | undefined {
  const asked = value ?? encoding === "opus";
  if (asked === false) return undefined;
  if (asked === true) return { bitrate: sankshepBitrateDefault };
  if (!isRecord(asked)) throw invalid("Ison sankshep must be a boolean or { bitrate }");
  const bitrate = asked.bitrate ?? sankshepBitrateDefault;
  if (!isSankshepBitrate(bitrate)) throw invalid("Ison sankshep bitrate must be an integer from 24000 to 32000");
  return { bitrate };
}

function validateProcessing(value: unknown): Partial<Record<ProcessingName, boolean>> | undefined {
  if (value === undefined) return undefined;
  const valid =
    isRecord(value) &&
    Object.entries(value).every(([name, wanted]) => isProcessingName(name) && typeof wanted === "boolean");
  if (!valid) {
    throw invalid("Ison processing must map echoCancellation, noiseSuppression or autoGainControl to booleans");
  }
  return value as Partial<Record<ProcessingName, boolean>>;
}

function validateQuietDb(value: unknown): number {
  const quietDb = value ?? defaultQuietDb;
  if (typeof quietDb !== "number" || !Number.isFinite(quietDb) || quietDb > 0 || quietDb < minQuietDb) {
    throw invalid("Ison quietDb must be a level from -120 to 0 dB");
  }
  return quietDb;
}

function validateTrackEnd(value: unknown): "stop" | "wait" {
  const whenTrackEnds = value ?? "stop";
  if (whenTrackEnds !== "stop" && whenTrackEnds !== "wait") {
    throw invalid('Ison whenTrackEnds must be "stop" or "wait"');
  }
  return whenTrackEnds;
}

function resolveMarkSettings(options: CaptureOptions): Omit<ResolvedSettings, "frameMs" | "bufferMs" | "timeoutMs"> {
  validateEncoding(options.encoding);
  const wakeLock = options.wakeLock ?? true;
  if (typeof wakeLock !== "boolean") throw invalid("Ison wakeLock must be a boolean");
  return {
    quietDb: validateQuietDb(options.quietDb),
    wakeLock,
    whenTrackEnds: validateTrackEnd(options.whenTrackEnds),
    processing: validateProcessing(options.processing),
    sankshep: resolveSankshep(options.sankshep, options.encoding),
  };
}

/** Validates frame, buffer, timeout and sink options. */
export function resolveSettings(options: CaptureOptions): ResolvedSettings {
  if (!isRecord(options)) {
    throw new IsonError("INVALID_OPTIONS", "Ison options must be an object", { stage: "options" });
  }
  const frameMs = options.frameMs ?? defaultFrameMs;
  const bufferMs = options.bufferMs ?? defaultBufferMs;
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  if (!isFrameDuration(frameMs)) {
    throw new IsonError("INVALID_OPTIONS", "Invalid Ison frame, buffer, or timeout setting", { stage: "options" });
  }
  if (!isValidBuffer(bufferMs, frameMs) || !isValidTimeout(timeoutMs)) {
    throw new IsonError("INVALID_OPTIONS", "Invalid Ison frame, buffer, or timeout setting", { stage: "options" });
  }
  validateSinkChoice(options);
  return { frameMs, bufferMs, timeoutMs, ...resolveMarkSettings(options) };
}

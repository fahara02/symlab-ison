/** Validation and normalization of capture options. */
import type { CaptureAssets, CaptureOptions } from "./contracts.js";
import { IsonError } from "./errors.js";
import {
  defaultBufferMs,
  defaultFrameMs,
  defaultTimeoutMs,
  frameDurations,
  isRecord,
  maxBufferMs,
  maxContextRate,
  minContextRate,
} from "./protocol.js";

/** Validated settings used by one capture session. */
export interface ResolvedSettings {
  readonly frameMs: 10 | 20;
  readonly bufferMs: number;
  readonly timeoutMs: number;
}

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
  return { frameMs, bufferMs, timeoutMs };
}

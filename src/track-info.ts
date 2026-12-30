/** What a track says about itself: its device, its sample rate and its voice processing. Hosts differ, so every read is guarded. */
import {
  maxContextRate,
  minContextRate,
  type DeviceRef,
  type ProcessingName,
  type ProcessingReport,
} from "./protocol.js";

const processingNames: readonly ProcessingName[] = ["echoCancellation", "noiseSuppression", "autoGainControl"];

function settingsOf(track: MediaStreamTrack): Record<string, unknown> {
  try {
    const settings: unknown = track.getSettings?.();
    return typeof settings === "object" && settings !== null ? (settings as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function constraintsOf(track: MediaStreamTrack): Record<string, unknown> {
  try {
    const constraints: unknown = track.getConstraints?.();
    return typeof constraints === "object" && constraints !== null ? (constraints as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The track's own sample rate, when the browser reports one Ison can open a context at. */
export function trackRate(track: MediaStreamTrack): number | undefined {
  const rate = settingsOf(track).sampleRate;
  if (!Number.isSafeInteger(rate)) return undefined;
  return (rate as number) >= minContextRate && (rate as number) <= maxContextRate ? (rate as number) : undefined;
}

/** The device a track reads. */
export function deviceOf(track: MediaStreamTrack): DeviceRef {
  const settings = settingsOf(track);
  let label = "";
  try {
    label = text(track.label);
  } catch {
    label = "";
  }
  return { deviceId: text(settings.deviceId), groupId: text(settings.groupId), label };
}

/** Whether two references name the same device. */
export function sameDevice(a: DeviceRef, b: DeviceRef): boolean {
  return a.deviceId === b.deviceId && a.groupId === b.groupId;
}

function flag(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** The voice processing `getSettings()` reports; null where it says nothing. */
export function processingOf(track: MediaStreamTrack): ProcessingReport {
  const settings = settingsOf(track);
  return {
    echoCancellation: flag(settings.echoCancellation),
    noiseSuppression: flag(settings.noiseSuppression),
    autoGainControl: flag(settings.autoGainControl),
  };
}

/** What a constraint asked for: `false`, `{ exact: false }` and `{ ideal: false }` all ask for off. */
function asked(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.exact === "boolean") return record.exact;
  return typeof record.ideal === "boolean" ? record.ideal : undefined;
}

/** The processing the profile turned off and the browser turned on anyway. */
export function forcedProcessing(
  track: MediaStreamTrack,
  report: ProcessingReport,
  profile: Partial<Record<ProcessingName, boolean>> | undefined,
): ProcessingName[] {
  const constraints = constraintsOf(track);
  return processingNames.filter((name) => {
    const wanted = profile?.[name] ?? asked(constraints[name]);
    return wanted === false && report[name] === true;
  });
}

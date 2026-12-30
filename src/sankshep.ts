/**
 * Sankshep ("abridgement"): the optional compressed path, off by default and gated on a quality measurement. Sankshep
 * uses the Opus codec. A host asks Ison's worker to encode one finished part at a time over the sink port; each part
 * is one self-contained stream, so it decodes to exactly its samples. This file holds the wire types, their guards
 * and the policy; it imports nothing, so the protocol may use it.
 */

/** The codec of a part: "pcm" (16 kHz PCM16, the default and the source of truth) or "opus" (Sankshep). */
export type SankshepCodec = "pcm" | "opus";

/** Why a Sankshep mark was placed. */
export type SankshepWhy = "available" | "unsupported" | "switched" | "failed";

/** Why an encode request was answered with PCM. */
export type SankshepFallback = "unsupported" | "failed" | "off";

/** Lowest accepted Sankshep bitrate, bits per second. */
export const sankshepBitrateMin = 24_000;
/** Highest accepted Sankshep bitrate, bits per second. */
export const sankshepBitrateMax = 32_000;
/** Default Sankshep bitrate, bits per second. */
export const sankshepBitrateDefault = 24_000;
/** Longest part one request may carry, in 16 kHz samples (30 s). */
export const sankshepSamplesMax = 480_000;
/** Samples of one Sankshep frame: 20 ms at 16 kHz. */
export const sankshepFrameSamples = 320;
/** Default backlog, in milliseconds of unconfirmed sound, from which the policy chooses Sankshep. */
export const sankshepBacklogMsDefault = 10_000;

/** Sankshep settings of a capture. */
export interface SankshepSettings {
  /** Bits per second, 24000 to 32000. Default: 24000. */
  readonly bitrate?: number;
}

/**
 * The codec changed, or Sankshep's availability is known. At the start (when asked for): "available" (codec "opus")
 * or "unsupported" (codec "pcm"). At a part whose codec differs from the last: "switched", at that part's first
 * sample. When the encoder fails: "failed", and every part after it is PCM.
 */
export interface SankshepMark {
  readonly type: "sankshep";
  readonly atSample: number;
  readonly codec: SankshepCodec;
  readonly why: SankshepWhy;
}

/**
 * A host's request, on the sink port: encode one finished part (`codec: "opus"`, with its samples), or note that the
 * part starting at `atSample` stays PCM (`codec: "pcm"`, no samples, answered by no event).
 */
export interface SankshepRequest {
  readonly type: "encode";
  /** The host's number for the request, echoed in the answer. */
  readonly id: number;
  /** The part's first sample, on the capture's clock. */
  readonly atSample: number;
  readonly codec: SankshepCodec;
  /** PCM16 little-endian samples of the part (with "opus"). */
  readonly pcm?: ArrayBuffer;
  readonly samples: number;
}

/**
 * The answer to an encode request. "opus": `packets` are 20 ms Opus packets of one fresh stream; a decoder keeps
 * decoded samples `preSkip` to `preSkip + samples`. "pcm": it could not be encoded (`why`); send the part's PCM.
 */
export interface SankshepPart {
  readonly type: "encoded";
  readonly id: number;
  readonly atSample: number;
  readonly codec: SankshepCodec;
  readonly samples: number;
  readonly preSkip: number;
  readonly packets: readonly ArrayBuffer[];
  readonly why?: SankshepFallback;
}

/** What the policy weighs at a part boundary. */
export interface SankshepView {
  /** The link to the hub is weak: down, slow to answer, or just come back. */
  readonly linkWeak: boolean;
  /** Milliseconds of sound kept on the device that the hub has not confirmed. */
  readonly backlogMs: number;
}

/** Where the policy's thresholds stand. */
export interface SankshepLimits {
  /** From this backlog on, parts go as Sankshep. Default: 10000. */
  readonly backlogMs?: number;
}

/** The default policy: Sankshep when the link is weak or the backlog has grown, PCM otherwise. */
export function chooseCodec(view: SankshepView, limits: SankshepLimits = {}): SankshepCodec {
  const backlogMs = limits.backlogMs ?? sankshepBacklogMsDefault;
  return view.linkWeak || view.backlogMs >= backlogMs ? "opus" : "pcm";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Tells a codec name apart from unknown values. */
export function isSankshepCodec(value: unknown): value is SankshepCodec {
  return value === "pcm" || value === "opus";
}

function isWhy(value: unknown): value is SankshepWhy {
  return value === "available" || value === "unsupported" || value === "switched" || value === "failed";
}

function isFallback(value: unknown): value is SankshepFallback {
  return value === "unsupported" || value === "failed" || value === "off";
}

/** Whether a bitrate is one Sankshep accepts. */
export function isSankshepBitrate(value: unknown): value is number {
  return isCount(value) && value >= sankshepBitrateMin && value <= sankshepBitrateMax;
}

/** Validates the worker's Sankshep settings. */
export function isResolvedSankshep(value: unknown): value is Required<SankshepSettings> {
  return isObject(value) && isSankshepBitrate(value.bitrate);
}

/** Validates a Sankshep mark (its `atSample` is checked with the other marks). */
export function isSankshepMarkBody(value: Record<string, unknown>): boolean {
  return value.type === "sankshep" && isSankshepCodec(value.codec) && isWhy(value.why);
}

function hasRequestPcm(value: Record<string, unknown>): boolean {
  if (value.codec === "pcm") return value.pcm === undefined;
  if (!(value.pcm instanceof ArrayBuffer)) return false;
  const samples = value.samples as number;
  return samples > 0 && samples <= sankshepSamplesMax && samples * 2 <= value.pcm.byteLength;
}

/** Validates an encode request arriving from a sink. */
export function isSankshepRequest(value: unknown): value is SankshepRequest {
  if (!isObject(value) || value.type !== "encode") return false;
  if (!isCount(value.id) || !isCount(value.atSample) || !isCount(value.samples)) return false;
  return isSankshepCodec(value.codec) && hasRequestPcm(value);
}

function hasPackets(value: Record<string, unknown>): boolean {
  if (!Array.isArray(value.packets)) return false;
  if (!value.packets.every((packet) => packet instanceof ArrayBuffer)) return false;
  if (value.codec === "pcm") return value.packets.length === 0 && isFallback(value.why);
  return value.packets.length > 0 && value.why === undefined;
}

/** Validates an encode answer arriving at a sink. */
export function isSankshepPart(value: unknown): value is SankshepPart {
  if (!isObject(value) || value.type !== "encoded") return false;
  if (!isCount(value.id) || !isCount(value.atSample) || !isCount(value.samples) || !isCount(value.preSkip)) {
    return false;
  }
  return isSankshepCodec(value.codec) && hasPackets(value);
}

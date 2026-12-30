/**
 * Sankshep's encoder in the worker: WebCodecs `AudioEncoder`, feature-detected, one fresh encoder per part. Each part
 * is one self-contained stream (it uses the Opus codec): its samples, then one frame of zeros so the encoder's
 * lookahead leaves nothing behind, then a flush. The pre-skip comes from the stream's identification header.
 */
import { sampleRate } from "./protocol.js";
import { sankshepFrameSamples } from "./sankshep.js";

/** Pre-skip assumed when the encoder gives no identification header, in 16 kHz samples (6.5 ms). */
export const defaultPreSkip = 104;
/** Longest one part's encoding may take before the part goes as PCM. */
export const encodeTimeoutMs = 5_000;

/** What WebCodecs gives per encoded chunk: its bytes. */
interface ChunkLike {
  readonly byteLength: number;
  copyTo(destination: ArrayBuffer): void;
}

interface ChunkMetadataLike {
  readonly decoderConfig?: { readonly description?: ArrayBuffer | ArrayBufferView };
}

interface EncoderLike {
  configure(config: unknown): void;
  encode(data: unknown): void;
  flush(): Promise<void>;
  close(): void;
}

interface EncoderClass {
  new (init: {
    output: (chunk: ChunkLike, metadata?: ChunkMetadataLike) => void;
    error: (error: unknown) => void;
  }): EncoderLike;
  isConfigSupported(config: unknown): Promise<{ readonly supported?: boolean }>;
}

type AudioDataClass = new (init: unknown) => { close(): void };

interface WebCodecs {
  readonly AudioEncoder: EncoderClass;
  readonly AudioData: AudioDataClass;
}

/** One encoded part: its packets in order and the samples a decoder skips first. */
export interface EncodedPart {
  readonly packets: ArrayBuffer[];
  readonly preSkip: number;
}

/** The encoder's configuration: mono 16 kHz, 20 ms frames, an identification header in the metadata. */
export function encoderConfig(bitrate: number): Record<string, unknown> {
  return {
    codec: "opus",
    sampleRate,
    numberOfChannels: 1,
    bitrate,
    opus: { frameDuration: 20_000, format: "ogg" },
  };
}

function webCodecs(): WebCodecs | undefined {
  const scope = globalThis as unknown as Partial<WebCodecs>;
  if (typeof scope.AudioEncoder !== "function" || typeof scope.AudioData !== "function") return undefined;
  if (typeof scope.AudioEncoder.isConfigSupported !== "function") return undefined;
  return scope as WebCodecs;
}

/** Whether this worker can encode Sankshep parts at this bitrate. Never throws. */
export async function sankshepSupported(bitrate: number): Promise<boolean> {
  const codecs = webCodecs();
  if (!codecs) return false;
  try {
    const answer = await codecs.AudioEncoder.isConfigSupported(encoderConfig(bitrate));
    return answer.supported === true;
  } catch {
    return false;
  }
}

function bytesOf(description: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (description instanceof ArrayBuffer) return new Uint8Array(description);
  return new Uint8Array(description.buffer, description.byteOffset, description.byteLength);
}

/** The pre-skip of an identification header ("OpusHead"), in 16 kHz samples; the default when it is not one. */
export function preSkipOf(description: ArrayBuffer | ArrayBufferView | undefined): number {
  if (description === undefined) return defaultPreSkip;
  const bytes = bytesOf(description);
  const magic = String.fromCharCode(...bytes.subarray(0, 8));
  if (bytes.length < 19 || magic !== "OpusHead") return defaultPreSkip;
  const at48k = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(10, true);
  return Math.ceil(at48k / 3);
}

function audioData(codecs: WebCodecs, samples: Int16Array, firstSample: number): { close(): void } {
  return new codecs.AudioData({
    format: "s16",
    sampleRate,
    numberOfFrames: samples.length,
    numberOfChannels: 1,
    timestamp: Math.round((firstSample * 1_000_000) / sampleRate),
    data: samples,
  });
}

function feed(codecs: WebCodecs, encoder: EncoderLike, pcm: Int16Array): void {
  const tail = new Int16Array(sankshepFrameSamples);
  for (const [samples, first] of [
    [pcm, 0],
    [tail, pcm.length],
  ] as const) {
    const data = audioData(codecs, samples, first);
    try {
      encoder.encode(data);
    } finally {
      data.close();
    }
  }
}

function within<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Sankshep encoding took too long")), timeoutMs);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

async function run(codecs: WebCodecs, pcm: Int16Array, bitrate: number): Promise<EncodedPart> {
  const packets: ArrayBuffer[] = [];
  let description: ArrayBuffer | ArrayBufferView | undefined;
  let failure: unknown;
  const encoder = new codecs.AudioEncoder({
    output: (chunk, metadata) => {
      const bytes = new ArrayBuffer(chunk.byteLength);
      chunk.copyTo(bytes);
      packets.push(bytes);
      description ??= metadata?.decoderConfig?.description;
    },
    error: (error) => {
      failure = error;
    },
  });
  try {
    encoder.configure(encoderConfig(bitrate));
    feed(codecs, encoder, pcm);
    await encoder.flush();
  } finally {
    encoder.close();
  }
  if (failure !== undefined) throw failure instanceof Error ? failure : new Error(String(failure));
  if (packets.length === 0) throw new Error("Sankshep encoder gave no packet");
  return { packets, preSkip: preSkipOf(description) };
}

/** Encodes one part as one fresh stream. Rejects when the encoder fails, gives nothing, or takes too long. */
export async function encodeSankshep(
  pcm: Int16Array,
  bitrate: number,
  timeoutMs = encodeTimeoutMs,
): Promise<EncodedPart> {
  const codecs = webCodecs();
  if (!codecs) throw new Error("WebCodecs AudioEncoder is not available");
  return within(run(codecs, pcm, bitrate), timeoutMs);
}

/** The worker's side of Sankshep: the start mark, encode requests answered in order, switch and failure marks. */
import type { CaptureEvent } from "./protocol.js";
import type { SankshepCodec, SankshepFallback, SankshepRequest, SankshepSettings, SankshepWhy } from "./sankshep.js";
import { encodeSankshep, sankshepSupported } from "./sankshep-encoder.js";

/** Where the worker's Sankshep events go: the sink port, with the buffers it transfers. */
export type SankshepPost = (event: CaptureEvent, transfer: Transferable[]) => void;

/** Answers a capture's encode requests, one at a time, in the order they came. */
export class SankshepWorker {
  private readonly settings: Required<SankshepSettings> | undefined;
  private readonly post: SankshepPost;
  /** Marks are placed only for a host of this protocol version. */
  private readonly marks: boolean;
  private available: Promise<boolean> = Promise.resolve(false);
  private codec: SankshepCodec = "pcm";
  private failed = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(settings: Required<SankshepSettings> | undefined, post: SankshepPost, marks: boolean) {
    this.settings = settings;
    this.post = post;
    this.marks = marks;
  }

  /** Finds out whether this worker can encode, and says so with a mark at sample 0. Off: nothing. */
  start(): void {
    const settings = this.settings;
    if (!settings) return;
    this.available = sankshepSupported(settings.bitrate).then((supported) => {
      this.mark(0, supported ? "opus" : "pcm", supported ? "available" : "unsupported");
      return supported;
    });
  }

  /** Takes one request; its answer follows every earlier one. */
  handle(request: SankshepRequest): void {
    this.queue = this.queue.then(() => this.answer(request)).catch(() => undefined);
  }

  private mark(atSample: number, codec: SankshepCodec, why: SankshepWhy): void {
    if (this.marks) this.post({ type: "sankshep", atSample, codec, why }, []);
  }

  private fallback(request: SankshepRequest, why: SankshepFallback): void {
    const { id, atSample, samples } = request;
    this.post({ type: "encoded", id, atSample, codec: "pcm", samples, preSkip: 0, packets: [], why }, []);
  }

  private async answer(request: SankshepRequest): Promise<void> {
    if (request.codec === "pcm") {
      if (this.codec === "opus") this.mark(request.atSample, "pcm", "switched");
      this.codec = "pcm";
      return;
    }
    const settings = this.settings;
    if (!settings) return this.fallback(request, "off");
    if (!(await this.available)) return this.fallback(request, "unsupported");
    if (this.failed) return this.fallback(request, "failed");
    await this.encode(request, settings.bitrate);
  }

  private async encode(request: SankshepRequest, bitrate: number): Promise<void> {
    if (this.codec !== "opus") this.mark(request.atSample, "opus", "switched");
    this.codec = "opus";
    const { id, atSample, samples } = request;
    try {
      const pcm = new Int16Array(request.pcm as ArrayBuffer, 0, samples);
      const { packets, preSkip } = await encodeSankshep(pcm, bitrate);
      this.post({ type: "encoded", id, atSample, codec: "opus", samples, preSkip, packets }, packets);
    } catch {
      this.failed = true;
      this.codec = "pcm";
      this.mark(atSample, "pcm", "failed");
      this.fallback(request, "failed");
    }
  }
}

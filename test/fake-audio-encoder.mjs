// A fake WebCodecs AudioEncoder for Ison's tests, installed on globalThis before Ison's worker loads. Its "codec" is
// the fake one every Sankshep test shares: each packet is "SKF0" then the PCM16LE bytes of up to 320 samples, and its
// identification header says a pre-skip of 0. FAKE_ENCODER (a global) picks a behaviour: "ok" (default),
// "unsupported", "rejects" (isConfigSupported throws), "error" (the encoder reports an error), "hang" (flush never
// settles).
const FRAME = 320;

function opusHead(preSkip48k) {
  const head = new Uint8Array(19);
  head.set([..."OpusHead"].map((c) => c.charCodeAt(0)));
  const view = new DataView(head.buffer);
  head[8] = 1;
  head[9] = 1;
  view.setUint16(10, preSkip48k, true);
  view.setUint32(12, 16_000, true);
  return head.buffer;
}

class FakeAudioData {
  constructor(init) {
    this.samples = Int16Array.from(init.data);
    this.format = init.format;
    this.sampleRate = init.sampleRate;
  }
  close() {}
}

class FakeAudioEncoder {
  static async isConfigSupported(config) {
    const mode = globalThis.FAKE_ENCODER ?? "ok";
    if (mode === "rejects") throw new Error("no");
    globalThis.FAKE_CONFIGS = [...(globalThis.FAKE_CONFIGS ?? []), config];
    return { supported: mode !== "unsupported", config };
  }
  constructor({ output, error }) {
    this.output = output;
    this.error = error;
    this.pending = [];
    this.first = true;
  }
  configure(config) {
    if (config.codec !== "opus" || config.sampleRate !== 16_000 || config.numberOfChannels !== 1) {
      throw new Error("unexpected config");
    }
  }
  encode(data) {
    if (data.format !== "s16") throw new Error("expected s16");
    for (const sample of data.samples) this.pending.push(sample);
    while (this.pending.length >= FRAME) this.emit(this.pending.splice(0, FRAME));
  }
  emit(samples) {
    const bytes = new Uint8Array(4 + samples.length * 2);
    bytes.set([83, 75, 70, 48]);
    const view = new DataView(bytes.buffer);
    samples.forEach((sample, index) => view.setInt16(4 + index * 2, sample, true));
    const chunk = { byteLength: bytes.length, copyTo: (destination) => new Uint8Array(destination).set(bytes) };
    const metadata = this.first ? { decoderConfig: { description: opusHead(0) } } : undefined;
    this.first = false;
    this.output(chunk, metadata);
  }
  async flush() {
    const mode = globalThis.FAKE_ENCODER ?? "ok";
    if (mode === "hang") return new Promise(() => {});
    if (mode === "error") this.error(new Error("encoder broke"));
    if (this.pending.length > 0) this.emit(this.pending.splice(0));
  }
  close() {}
}

globalThis.AudioEncoder = FakeAudioEncoder;
globalThis.AudioData = FakeAudioData;

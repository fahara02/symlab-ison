import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

function replace(source, before, after) {
  if (source.split(before).length !== 2) throw new Error(`recorded pilot source changed near ${before.split("\n")[0]}`);
  return source.replace(before, after);
}

const edits = {
  "lib/liveDictation.ts": source => {
    source = replace(source,
      "export async function openMicrophone(onFrame: (frame: Float32Array) => void, onSourceLost?: () => void): Promise<() => void> {",
      `export type CaptureClose = (() => void) & { drain?: () => Promise<void> };
export type ReadCaptureStream = (stream: MediaStream, onFrame: (frame: Float32Array) => void, onSourceLost?: () => void) => Promise<CaptureClose>;

export async function openMicrophone(onFrame: (frame: Float32Array) => void, onSourceLost?: () => void, attach: ReadCaptureStream = readAudioStream): Promise<CaptureClose> {`);
    return replace(source,
      "    const close = await readAudioStream(stream, onFrame);\n    return () => { stop(); close(); };",
      `    const close = await attach(stream, onFrame, lost);
    const abort: CaptureClose = () => { stop(); close(); };
    if (close.drain) abort.drain = async () => {
      stopped = true;
      try { await close.drain!(); } finally { stop(); }
    };
    return abort;`);
  },
  "lib/bufferedAudio.ts": source => {
    source = replace(source, "type PhraseOptions }", "type CaptureClose, type PhraseOptions }");
    source = replace(source, "open(frame: (samples: Float32Array) => void, sourceLost?: () => void): Promise<() => void>;",
      "open(frame: (samples: Float32Array) => void, sourceLost?: () => void): Promise<CaptureClose>;");
    source = replace(source, "  private close: (() => void) | null = null;",
      "  private close: CaptureClose | null = null;\n  private ending: Promise<void> | null = null;");
    source = replace(source, "    if (this.closed || this.paused) return;\n    if (!this.scope()",
      "    if ((this.closed && !this.ending) || this.paused || this.discard) return;\n    if (!this.scope()");
    return replace(source,
      `  async stop(discard = false, release = true) {
    this.discard ||= discard;
    if (!this.closed) { this.closed = true; this.close?.(); this.close = null; if (!this.discard) this.detector.flush(); }
    await this.writes;
    if (release) this.release();
  }`,
      `  async stop(discard = false, release = true, inputClosed?: () => void) {
    this.discard ||= discard;
    if (!this.closed) {
      this.closed = true;
      const close = this.close; this.close = null;
      if (!this.discard && close?.drain) {
        this.ending = Promise.resolve().then(() => this.discard ? close() : close.drain!())
          .catch((error: Error) => { this.deps.problem(error.message); })
          .finally(() => {
            this.ending = null;
            if (!this.discard) this.detector.flush();
          });
      } else {
        close?.();
        if (!this.discard) this.detector.flush();
      }
    }
    if (this.ending) await this.ending;
    inputClosed?.();
    await this.writes;
    if (release) this.release();
  }`);
  },
  "components/DictationBar.tsx": source => {
    source = replace(source, 'import { encodeWav, liveApi, openMicrophone } from "../lib/liveDictation";',
      'import { encodeWav, liveApi } from "../lib/liveDictation";\nimport { openPilotMicrophone } from "../lib/isonCapture";');
    source = replace(source, "open: openMicrophone, ready: () => {}, problem:",
      `open: openPilotMicrophone, ready: () => {},
        sourceLost: () => { if (mounted.current) setProblem("Microphone capture ended early. Recorded audio is kept."); stop(); },
        problem:`);
    return replace(source,
      `    // Flush/cut synchronously before telling the socket that recording ended.
    void c.buffer.stop(false, false);
    if (c.live) c.live.stop();
    else void finish(c).then(() => c.remote ? liveApi.cancel(c.id).catch(() => {}) : undefined);`,
      `    if (c.live) void c.buffer.stop(false, false, () => c.live!.stop());
    else void finish(c).then(() => c.remote ? liveApi.cancel(c.id).catch(() => {}) : undefined);`);
  },
  "lib/callAudio.ts": source => {
    source = replace(source, 'import { readAudioStream } from "./liveDictation";',
      'import { readPilotAudioStream } from "./isonCapture";');
    source = replace(source, "private readonly tap = readAudioStream", "private readonly tap = readPilotAudioStream");
    return replace(source, "open: (frame) => this.tap(new MediaStream([track]), frame),",
      `open: (frame, lost) => this.tap(new MediaStream([track]), frame, lost),
      sourceLost: () => { void buffer.stop(); this.problem("Call audio capture ended early. Recorded audio is kept."); },`);
  },
};

export function recordedPilot(web, fixtures = false) {
  const webSrc = resolve(web, "src").replaceAll("\\", "/");
  const adapter = `${webSrc}/lib/isonCapture.ts`;
  const adapterSource = new URL("./isonCapture.ts", import.meta.url);
  return {
    name: "ison-recorded-pilot",
    enforce: "pre",
    resolveId(source, importer) {
      if (source === "ison-capture-pilot") return adapter;
      if (importer?.startsWith(`${webSrc}/`) && /(?:^|\/)isonCapture$/.test(source)) return adapter;
    },
    async load(id) {
      if (id === adapter) return readFile(adapterSource, "utf8");
    },
    async transform(code, id) {
      if (!id.startsWith(`${webSrc}/`)) return;
      const relative = id.slice(webSrc.length + 1);
      if (edits[relative]) return edits[relative](code.replaceAll("\r\n", "\n"));
      if (fixtures && relative === "components/DictationBar.test.tsx") {
        code = replace(code, "closed: false }));", "closed: false, drain: undefined as undefined | (() => Promise<void>) }));");
        code = replace(code, "    return () => { mic.closed = true; };",
          "    return Object.assign(() => { mic.closed = true; }, { drain: mic.drain });");
        return `${code}\n${await readFile(new URL("./dictation.test.inc.tsx", import.meta.url), "utf8")}`;
      }
      const extraFixture = relative === "lib/bufferedAudio.test.ts" ? "drain.test.inc.ts"
        : relative === "lib/microphoneLifecycle.test.ts" ? "ownership.test.inc.ts" : undefined;
      if (fixtures && extraFixture) {
        const extra = await readFile(new URL(extraFixture, import.meta.url), "utf8");
        return `${code}\n${extra}`;
      }
    },
  };
}

export async function pilotFiles(web) {
  const mapped = new Map();
  for (const [relative, edit] of Object.entries(edits)) {
    const source = (await readFile(join(web, "src", relative), "utf8")).replaceAll("\r\n", "\n");
    mapped.set(relative, edit(source));
  }
  mapped.set("lib/isonCapture.ts", await readFile(new URL("./isonCapture.ts", import.meta.url), "utf8"));
  return mapped;
}

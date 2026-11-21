it("drains the Ison tail before cut and wire stop, and keeps the same PCM in encrypted recovery", async () => {
  const queue = new AudioOutbox();
  let receive!: (samples: Float32Array) => void;
  let allowTail!: () => void;
  const waiting = new Promise<void>(resolve => { allowTail = resolve; });
  const order: string[] = [], streamed: number[] = [];
  const abort = vi.fn();
  const drain = vi.fn(async () => {
    order.push("drain");
    await waiting;
    receive(Float32Array.from({ length: 43 }, (_, i) => (i - 20) / 100));
  });
  const buffer = new BufferedAudio({ queue, captureId: "ison-stop-proof", ready: () => {}, problem: vi.fn(),
    open: async frame => { receive = frame; return Object.assign(abort, { drain }); },
    part: (id, at, seq) => ({ at, url: "", note: { id: "fictional-note", captureId: "ison-stop-proof", partId: id, seq, language: "en", href: "" } }),
    frame: frame => { order.push(`pcm:${frame.length}`); streamed.push(...frame); },
    cut: () => { order.push("cut"); },
  });
  await buffer.start();
  receive(new Float32Array(320).fill(0.3));
  const stopped = buffer.stop(false, false, () => { order.push("socket-stop"); });
  const repeated = buffer.stop(false, false);
  await Promise.resolve();
  expect(order).toEqual(["pcm:320", "drain"]);
  allowTail();
  await Promise.all([stopped, repeated]);
  expect(order).toEqual(["pcm:320", "drain", "pcm:43", "cut", "socket-stop"]);
  expect(drain).toHaveBeenCalledOnce();
  expect(abort).not.toHaveBeenCalled();
  const sealed = await queue.captureParts("ison-stop-proof");
  expect(sealed).toHaveLength(1);
  const audio = await sealed[0]!.part.audio.arrayBuffer();
  expect(audio.byteLength).toBe(44 + (320 + 43) * 2);
  expect(new Uint8Array(audio)).toEqual(new Uint8Array(await encodeWav(Float32Array.from(streamed)).arrayBuffer()));
  buffer.release();
});

it("discards a tail arriving during drain after capture is discarded", async () => {
  const queue = new AudioOutbox();
  let receive!: (samples: Float32Array) => void;
  let allowTail!: () => void;
  const waiting = new Promise<void>(resolve => { allowTail = resolve; });
  const frame = vi.fn(), cut = vi.fn();
  const buffer = new BufferedAudio({ queue, captureId: "ison-discard-proof", ready: () => {}, problem: vi.fn(), frame, cut,
    open: async callback => {
      receive = callback;
      return Object.assign(() => {}, { drain: async () => { await waiting; receive(new Float32Array(43)); } });
    },
    part: (id, at, seq) => ({ at, url: "", note: { id: "fictional-note", captureId: "ison-discard-proof", partId: id, seq, language: "en", href: "" } }),
  });
  await buffer.start();
  receive(new Float32Array(320));
  const stopped = buffer.stop(false, false);
  await Promise.resolve();
  const discard = buffer.stop(true);
  allowTail();
  await Promise.all([stopped, discard]);
  expect(frame).toHaveBeenCalledOnce();
  expect(cut).not.toHaveBeenCalled();
  expect(await queue.captureParts("ison-discard-proof")).toHaveLength(0);
});

it("drains the call capture through the recorded call owner and leaves the borrowed track live", async () => {
  const { CallAudioCapture } = await import("./callAudio");
  const track = { id: "fictional-call-track", readyState: "live", stop: vi.fn() };
  class Stream {
    constructor(private tracks: (typeof track)[]) {}
    getAudioTracks() { return this.tracks; }
  }
  vi.stubGlobal("MediaStream", Stream);
  const drain = vi.fn(async () => {});
  const attach = vi.fn(async () => Object.assign(() => {}, { drain }));
  const problem = vi.fn();
  const capture = new CallAudioCapture("fictional-call", "fictional-session", vi.fn(), problem, attach);
  await capture.stream("doctor", new MediaStream([track as unknown as MediaStreamTrack]));
  await capture.stop();
  expect(attach).toHaveBeenCalledOnce();
  expect(drain).toHaveBeenCalledOnce();
  expect(track.stop).not.toHaveBeenCalled();
  expect(track.readyState).toBe("live");
  expect(problem).not.toHaveBeenCalled();
});

it("drives the real recorded prescription editor and projects English and Bengali edits", async () => {
  const { openEditorWorkload } = await import("ison-editor-workload");
  const { Editor } = await import("@tiptap/core");
  const element = document.createElement("section");
  document.body.append(element);
  const workload = openEditorWorkload(element, Editor);
  try {
    for (let i = 0; i < 8; i++) workload.edit();
    expect(workload.edits).toBe(8);
    expect(element.textContent).toContain("Follow-up note 8.");
    expect(element.textContent).toContain("Fixture item 40");
  } finally {
    workload.close();
    element.remove();
  }
});

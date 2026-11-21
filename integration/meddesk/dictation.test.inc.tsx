it("sends the final Ison frame on recorded's real WebSocket adapter before Cut and Stop", async () => {
  const sent: (string | ArrayBuffer)[] = [];
  let release!: () => void;
  const pause = new Promise<void>(resolve => { release = resolve; });
  mic.drain = async () => {
    await pause;
    mic.onFrame!(new Float32Array(43).fill(0.25));
    mic.closed = true;
  };
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    send(data: string | ArrayBuffer) {
      sent.push(typeof data === "string" ? JSON.parse(data).type : data);
      if (typeof data === "string" && JSON.parse(data).type === "start") {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: "ready", session: "ison-pilot", preview: true }) }));
      }
      if (typeof data === "string" && JSON.parse(data).type === "stop") queueMicrotask(() => this.onclose?.());
    }
    close() {}
  }
  try {
    localStorage.setItem("recorded.rx.consent.v1", "yes");
    vi.stubGlobal("WebSocket", Socket);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    render(<Harness onDraft={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /Dictate/ }));
    await screen.findByRole("button", { name: /Stop dictation/ });
    speak(true, 20);
    fireEvent.click(screen.getByRole("button", { name: /Stop dictation/ }));
    expect(sent.map(message => typeof message === "string" ? message : message.byteLength)).toEqual(["start", 640]);
    release();
    await waitFor(() => expect(sent.map(message => typeof message === "string" ? message : message.byteLength))
      .toEqual(["start", 640, 86, "cut", "stop"]));
    expect(mic.closed).toBe(true);
    expect(new DataView(sent[2] as ArrayBuffer).getInt16(0, true)).toBe(8191);
  } finally {
    release();
    mic.drain = undefined;
  }
});

it("keeps the microphone alive until the final frame has drained", async () => {
  const f = fixture(), lost = vi.fn(), frame = vi.fn();
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => { resume = resolve; });
  const close = await openMicrophone(frame, lost, async (_stream, onFrame) => Object.assign(() => {}, {
    drain: async () => { await waiting; onFrame(Float32Array.of(0.25)); },
  }));
  const stop = close.drain!();
  expect(f.track.stop).not.toHaveBeenCalled();
  resume();
  await stop;
  expect(frame).toHaveBeenCalledWith(Float32Array.of(0.25));
  expect(f.track.stop).toHaveBeenCalledOnce();
  expect(lost).not.toHaveBeenCalled();
});

it("stops the owned microphone when the drain fails", async () => {
  const f = fixture();
  const error = new Error("Ison worker stalled");
  const close = await openMicrophone(vi.fn(), vi.fn(), async () => Object.assign(() => {}, {
    drain: async () => { throw error; },
  }));
  await expect(close.drain!()).rejects.toBe(error);
  expect(f.track.stop).toHaveBeenCalledOnce();
});

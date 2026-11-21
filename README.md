# Ison PCM

Ison captures a caller-owned browser audio track as 16 kHz mono signed 16-bit little-endian PCM. The AudioWorklet sends pooled buffers directly to a dedicated Worker for PCM framing and, when needed, stateful resampling. Capture uses 20 ms frames by default. Set `frameMs: 10` to compare finer frames.

## Use the package

```ts
import { startCapture } from "ison-pcm";
import workerUrl from "ison-pcm/worker.js?worker&url";
import workletUrl from "ison-pcm/worklet.js?url";

const capture = await startCapture(track, {
  workerUrl,
  workletUrl,
  onEvent(event) {
    if (event.type === "frame") {
      const bytes = new Uint8Array(event.pcm, 0, event.samples * 2);
      handleFrame(bytes, event.sampleOffset);
    }
  },
});

await capture.stop();
```

Start capture from the application's user gesture. The example uses Vite asset imports. Configure the bundler to emit a same-origin worklet file for a strict content security policy. As an alternative, host the package's `dist` files together and pass their URLs.

Read frame buffers synchronously. Copy the valid prefix if retaining bytes after the callback. For a sink on another Worker, pass its `MessagePort` as `sink` in place of `onEvent` and call `consumeCapture(port, handler)` on that Worker. Use `capture.done` to observe a fatal error before Stop. A stalled receiver exhausts a bounded buffer and gets a terminal error with the first undelivered output offset. Stop drains the partial frame and waits for the sink to acknowledge it. The caller continues to own the track.

## recorded integration

The local Vite lab compares the packed Ison package with recorded's existing `readAudioStream` and `pcm-tap.js`, instrumented for timestamps. It serves the production build using recorded's current content security policy. It feeds both paths from the same browser audio track. The lab uses the six original WAV files in `.\voices\data\voice-benchmark`.

The [recorded pilot patch](./output/recorded-pilot/ison-recorded.patch) wires the library into prescription dictation and borrowed call audio. The pilot selects Ison when built with `VITE_ISON_CAPTURE=1` and otherwise selects the existing recorder. Its tests apply the same edits in a Vite overlay of the working recorded source. Run `node test/verify-recorded-pilot.mjs` to exercise the pilot. The package dependency must be available to the recorded Vite build before applying the patch to the actual checkout.

recorded already consumes Float32 for phrase detection and writes PCM16 into the recovery WAV. `pcm16ToFloat32(pcm, samples)` preserves every PCM16 value when re-encoded by recorded. Keep stream and recovery data on the same capture path. Wire Stop to await the Ison drain before sealing the phrase and sending the existing socket Stop control. Transfer the library's frame port to a Worker sink to keep a network path independent of main-thread stalls.

For ElevenLabs, keep the capture frame size independent of the network message size. Start a provider comparison at 100 ms per socket send, which groups five 20 ms Ison frames. Measure first partial and final commit separately. [ElevenLabs chunk and commit guidance](https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/transcripts-and-commit-strategies).

## Reproduce the checks

Install dependencies with npm and run `npm test`. Run `npm pack --pack-destination output` to build the tarball. Install that tarball into `output/recorded-lab` and run `node test/serve-comparison.mjs` with the recorded toolchain available in `.\voices`. A different checkout or fixture directory can be selected with `SYMLAB_SOURCE` and `ISON_VOICES`. Open the printed loopback address and run the comparison. Results are written under `output/recorded-lab`.

Run `node test/compare-threads.mjs` for the timed Node replay. It exercises the packed Worklet implementation through a simulated render callback and the production Worker on Node threads. Set `ISON_REPLAY_SECONDS=all` to use all six complete recordings. Use `ISON_REPLAY_HZ=44100` or `48000` for the simulated device rate and `ISON_REPLAY_FRAME_MS=10` or `20` for the Ison frame size. The browser lab exercises Web Audio, Vite assets, and browser scheduling.

### Remote browser benchmark

The [portable benchmark archive](./output/ison-browser-benchmark.tgz) contains the built comparison site, loopback server, and instrumented recorded worklet. Supply the original WAVs separately at a private path on the benchmark machine.

```bash
mkdir -p ison-benchmark
tar -xzf ison-browser-benchmark.tgz -C ison-benchmark
cd ison-benchmark
ISON_VOICES=/path/to/voice-benchmark node benchmark-server.mjs
```

Use the browser on the benchmark machine to open the printed loopback URL and select **Run capture comparison**. The page offers 48 kHz or 44.1 kHz explicit resampling, full recordings or four-second excerpts, repeat-start timings, a prescription editing workload using recorded's editor, a live microphone check, and a 30-minute continuity run. Results are saved under `results/`. Running the browser on a different machine measures that browser's audio scheduling.

From the Ison checkout, run `node test/read-browser-evidence.mjs [report.json ...]` to check completed reports against the six reference recordings and calculate the measured p95 gain. With no arguments it reads reports already saved by the local benchmark. Record the physical device model separately because the browser identifier alone can also describe an emulated device.

[Implementation plan](./ison_plan.md) · [Measured replay results](./benchmark-results.md)

<p align="center">
  <img src="assets/logo.png" alt="Symlab Ison" width="240" />
</p>

<h1 align="center">Symlab Ison</h1>

<p align="center">
  <strong>Low-latency browser PCM capture for speech streams.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@fhr-den/symlab-ison"><img src="https://img.shields.io/npm/v/@fhr-den/symlab-ison?style=for-the-badge&color=0bb5e0" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/audio-16%20kHz%20PCM16-0f2f56?style=for-the-badge" alt="16 kHz PCM16" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
</p>

Ison captures a caller-owned browser audio track as 16 kHz mono signed 16-bit little-endian PCM. The AudioWorklet sends pooled buffers directly to a dedicated Worker for PCM framing and, when needed, stateful resampling. Capture uses 20 ms frames by default. Set `frameMs: 10` to compare finer frames.

## Quick start

### 1. Install

```sh
npm install @fhr-den/symlab-ison
```

### 2. Capture and stop a track

```ts
import { startCapture } from "@fhr-den/symlab-ison";
import workerUrl from "@fhr-den/symlab-ison/worker.js?worker&url";
import workletUrl from "@fhr-den/symlab-ison/worklet.js?url";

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

For a page that is likely to record, call `prepareCapture({ workerUrl, workletUrl })` on entry. It starts loading the two modules before the microphone is requested. Call the returned `start(track, { onEvent })` once from the normal Start flow, or call `dispose()` when the page leaves without recording. The first-choice graph is 16 kHz. Ison falls back to device-rate conversion if the browser rejects the default source graph.

Read frame buffers synchronously. Copy the valid prefix if retaining bytes after the callback. For a sink on another Worker, pass its `MessagePort` as `sink` in place of `onEvent` and call `consumeCapture(port, handler)` on that Worker. Use `capture.done` to observe a fatal error before Stop. A stalled receiver exhausts a bounded buffer and gets a terminal error with the first undelivered output offset. A fatal error settles the session once the terminal error event reaches the sink; an external `sink` port does not need to reply, and the session still settles within a short bounded grace if it never does. Stop drains the partial frame and waits for the sink to acknowledge it. The caller continues to own the track.

## recorded integration

The local Vite lab compares the packed Ison package with recorded's existing `readAudioStream` and `pcm-tap.js`, instrumented for timestamps. It serves the production build using recorded's current content security policy. It feeds both paths from the same browser audio track. The lab uses the six original WAV files in `.\voices\data\voice-benchmark`.

The [recorded pilot patch](./output/recorded-pilot/ison-recorded.patch) wires the library into prescription dictation and borrowed call audio. The pilot selects Ison when built with `VITE_ISON_CAPTURE=1` and otherwise selects the existing recorder. Its tests apply the same edits in a Vite overlay of the working recorded source. Run `node test/verify-recorded-pilot.mjs` to exercise the pilot. The package dependency must be available to the recorded Vite build before applying the patch to the actual checkout.

recorded already consumes Float32 for phrase detection and writes PCM16 into the recovery WAV. `pcm16ToFloat32(pcm, samples)` preserves every PCM16 value when re-encoded by recorded. Keep stream and recovery data on the same capture path. Wire Stop to await the Ison drain before sealing the phrase and sending the existing socket Stop control. Transfer the library's frame port to a Worker sink to keep a network path independent of main-thread stalls.

For ElevenLabs, keep the capture frame size independent of the network message size. Start a provider comparison at 100 ms per socket send, which groups five 20 ms Ison frames. Measure first partial and final commit separately. [ElevenLabs chunk and commit guidance](https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/transcripts-and-commit-strategies).

## Example pipeline

[`example/`](./example/README.md) is a complete capture-to-transcript pipeline: the browser page prepares Ison on load, captures at the native 16 kHz graph, and streams 20 ms PCM16 frames to a local server that checks continuity, runs faster-whisper locally (Silero VAD, offline), and optionally compares ElevenLabs, Alibaba, and OpenRouter ASR. Every run scores WER/CER against reference scripts and reports latency and real-time factors. Cloud providers are opt-in (`--cloud`); local-only is the default.

## Reproduce the checks

Install dependencies with npm and run `npm test`. Run `npm pack --pack-destination output` to build the tarball. `node test/serve-comparison.mjs` compares the legacy checkout at `.\voices` with the integrated snapshot at `output/recorded-integration`. The candidate needs its vendored Ison dependency installed. Use `SYMLAB_SOURCE` for a different legacy checkout, `ISON_CANDIDATE` for a different integrated checkout, or `ISON_VOICES` for a different recording directory. Open the printed loopback address and run the comparison. Results are written under `output/recorded-lab`.

For the timed Node replay, install the tarball into `output/recorded-lab` and run `node test/compare-threads.mjs`. It exercises the packed Worklet implementation through a simulated render callback and the production Worker on Node threads. Set `ISON_REPLAY_SECONDS=all` to use all six complete recordings. Use `ISON_REPLAY_HZ=44100` or `48000` for the simulated device rate and `ISON_REPLAY_FRAME_MS=10` or `20` for the Ison frame size. The browser lab exercises Web Audio, Vite assets, and browser scheduling.

### Remote browser benchmark

The [portable benchmark archive](./output/ison-browser-benchmark.tgz) contains the built comparison site, loopback server, and instrumented recorded worklet. Supply the original WAVs separately at a private path on the benchmark machine.

```bash
mkdir -p ison-benchmark
tar -xzf ison-browser-benchmark.tgz -C ison-benchmark
cd ison-benchmark
ISON_VOICES=/path/to/voice-benchmark node benchmark-server.mjs
```

Use the browser on the benchmark machine to open the printed loopback URL and select **Run capture comparison**. The comparison defaults to all six complete recordings. The rate selector sets the replay source and Ison's explicit resampler input. The report includes each capture graph's actual rate, including the rate recorded selects on the device. Repeat-start timings include both API setup and time to the first frame. The page also offers four-second excerpts, a prescription editing workload using recorded's editor, a live microphone check, and a 30-minute continuity run. Results are saved under `results/`. Running the browser on a different machine measures that browser's audio scheduling.

Run `node read-browser-evidence.mjs` from the unpacked bundle to check saved reports against the six reference recording fingerprints and calculate the measured p95 gain. From the Ison checkout, use `node test/read-browser-evidence.mjs [report.json ...]`. The 30-minute report includes a byte-for-byte comparison of the Ison PCM stream and the PCM written by recorded's WAV encoder, including the final partial frame. The report keeps the target, source audio clock and received PCM counts even on failure, with the first observed timing shortfall or frame offset gap. Record the physical device model separately because the browser identifier alone can also describe an emulated device.

[Implementation plan](./ison_plan.md) · [Measured replay results](./benchmark-results.md)

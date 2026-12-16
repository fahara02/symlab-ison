<p align="center">
  <img src="assets/logo.png" alt="Symlab Ison" width="240" />
</p>

<h1 align="center">Symlab Ison</h1>

<p align="center">
  <strong>Low-latency browser PCM capture for speech streams.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@fhr-den/symlab-ison"><img src="https://img.shields.io/npm/v/@fhr-den/symlab-ison?style=for-the-badge&color=0bb5e0" alt="npm version" /></a>
  <a href="https://fahara02.github.io/symlab-ison/"><img src="https://img.shields.io/badge/lab-live-0f2f56?style=for-the-badge&logo=githubpages&logoColor=white" alt="Live Ison lab" /></a>
  <img src="https://img.shields.io/badge/audio-16%20kHz%20PCM16-0f2f56?style=for-the-badge" alt="16 kHz PCM16" />
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-0bb5e0?style=for-the-badge" alt="Zero runtime dependencies" />
  <img src="https://img.shields.io/badge/node-%E2%89%A522-0f2f56?style=for-the-badge&logo=node.js&logoColor=white" alt="Node 22+" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-0f2f56?style=for-the-badge" alt="MIT license" /></a>
</p>

> **Hear the pipeline, frame by frame.** Ison captures a caller-owned browser audio track as 16 kHz mono signed
> 16-bit little-endian PCM. The AudioWorklet sends pooled buffers directly to a dedicated Worker for PCM framing and,
> when needed, stateful resampling. Capture uses 20 ms frames by default. Set `frameMs: 10` to compare finer frames.

## 🎧 See it live

<a href="https://fahara02.github.io/symlab-ison/">
  <img src="assets/lab-preview.jpg" alt="Ison Lab — live 16 kHz PCM capture pipeline with waveform, frames and guarantees" width="100%" />
</a>

<p align="center"><sub><strong><a href="https://fahara02.github.io/symlab-ison/">Open the Ison Lab ↗</a></strong> — runs the real AudioWorklet + Worker pipeline. No microphone permission needed: press <em>Start test tone</em> and watch every frame arrive.</sub></p>

### At a glance

- 🎯 **Native 16 kHz first.** No resampling on the hot path when the browser accepts the preferred graph; device-rate fallback is visible, not silent.
- 🧵 **Off the main thread.** AudioWorklet captures 128-sample quanta, a dedicated Worker frames PCM16 and resamples when needed.
- ♻️ **Pooled buffers.** Output buffers are recycled through the sink port; copy the valid prefix if you keep bytes past the callback.
- 🛑 **Stop drains.** The final partial frame is delivered before the single `end` event, with exact sample offsets.
- 🔒 **Clear ownership.** The caller owns the track; Ison owns its graph, nodes, ports and buffers.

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

> [!IMPORTANT]
> Start capture from the application's user gesture. The example uses Vite asset imports. Configure the bundler to
> emit a same-origin worklet file for a strict content security policy. As an alternative, host the package's `dist`
> files together and pass their URLs.

For a page that is likely to record, call `prepareCapture({ workerUrl, workletUrl })` on entry. It starts loading the two modules before the microphone is requested. Call the returned `start(track, { onEvent })` once from the normal Start flow, or call `dispose()` when the page leaves without recording. The first-choice graph is 16 kHz. Ison falls back to device-rate conversion if the browser rejects the default source graph.

> [!TIP]
> **Buffer ownership in one sentence:** read frame buffers synchronously, and copy the valid prefix if you keep bytes
> after the callback. For a sink on another Worker, pass its `MessagePort` as `sink` in place of `onEvent` and call
> `consumeCapture(port, handler)` on that Worker.

Use `capture.done` to observe a fatal error before Stop. A stalled receiver exhausts a bounded buffer and gets a terminal error with the first undelivered output offset. A fatal error settles the session once the terminal error event reaches the sink; an external `sink` port does not need to reply, and the session still settles within a short bounded grace if it never does. Stop drains the partial frame and waits for the sink to acknowledge it. The caller continues to own the track.

## 🛡️ The six guarantees

Every Symlab library keeps the same six guarantees. Each guarantee has its own attack-test file in
[test/guarantees/](test/guarantees).

| Guarantee                    | Promise                                                                                                                         | How Ison keeps it                                                                                                                                     | Tests                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| **Nothing throws**           | A failure is reported through the library's typed error/result channel; an unexpected fault never escapes as an uncaught crash. | setup/start failures reject with branded `IsonError`; protocol guards turn malformed messages into typed failures; sink callback faults are contained | `nothing-throws.test.mjs`          |
| **Always keeps working**     | After any contained fault the next operation runs normally; pending work is not stranded and nothing waits for ever.            | a failed session settles and releases only its own resources; a later capture starts normally; timeouts bound startup and drain                       | `keeps-working.test.mjs`           |
| **Action faults don't halt** | A failing action, listener or callback is reported, and the surrounding step, stream or cleanup still completes.                | sink, worker and worklet faults are reported, frame buffers recycled, and cleanup/ownership drain still completes                                     | `action-faults-dont-halt.test.mjs` |
| **Atomic**                   | Refused or failed work changes nothing shared and never exposes a half-finished result.                                         | failed setup/stop closes only that session's resources and never ends a borrowed track; frames carry whole samples with exact offsets                 | `atomic.test.mjs`                  |
| **Idempotent**               | Repeating a request, flush, stop or cleanup has the same effect as doing it once; safe-to-repeat work runs once.                | repeated `stop()` returns the same promise; `dispose()`, cleanup and buffer recycling are safe to repeat and settle once                              | `idempotent.test.mjs`              |
| **One step at a time**       | Operations run in order and complete before the next starts; snapshots never show half a step.                                  | frames are sequenced with contiguous offsets; an input gap is refused as a protocol failure; stop drains exactly one final tail                       | `one-step-at-a-time.test.mjs`      |

## 🏗️ Architecture

```mermaid
flowchart LR
  T["Caller track<br/>16 kHz default"] --> W["AudioWorklet<br/>128-sample quanta"]
  W -->|"MessagePort"| K["Worker<br/>frame · resample · pool"]
  K -->|"transferred frames"| S["Sink<br/>onEvent or consumeCapture"]
  S -.->|"recycled buffers"| K
```

The source is divided into small layers in `src/`. Imports go downwards only:

| Module                     | Responsibility                                                       |
| -------------------------- | -------------------------------------------------------------------- |
| `errors.ts`                | `IsonError`, stable error codes, `isIsonError`, `toIsonError`        |
| `protocol.ts`              | wire message types, constants, protocol version, runtime guards      |
| `contracts.ts`             | `CaptureOptions`, `CaptureSession`, `PreparedCapture`                |
| `pcm.ts`                   | `pcm16`, `pcm16ToFloat32`                                            |
| `frame-pool.ts`            | fixed-size output buffer pool recycled through the sink port         |
| `resampler.ts`             | stateful polyphase windowed-sinc resampler                           |
| `settings.ts`              | validation and normalization of capture options                      |
| `sink.ts`                  | `consumeCapture`: synchronous sink helper with recycling             |
| `resources.ts`             | audio context, worklet module, worker readiness and cleanup          |
| `session.ts`               | one capture session: source fallback, handshake, stop/drain, cleanup |
| `capture.ts`               | public `prepareCapture` and `startCapture` entry points              |
| `worker-capture.ts`        | worker-side framing, resampling, buffering and drain protocol        |
| `worker.ts` / `worklet.ts` | browser worker and AudioWorklet entry points                         |
| `index.ts`                 | public API barrel                                                    |

### Failure and ownership model

- **Typed failures:** `IsonError` carries a stable `code`, optional `stage`, optional `sampleOffset` and `cause`; `isIsonError` recognises Ison's own errors.
- **Consistent async setup:** both `prepareCapture` and `startCapture` report invalid options through rejection instead of mixing synchronous throws with rejected promises.
- **Contained cleanup:** `settle` releases track listeners, nodes, ports, sink cleanup and the audio context exactly once; cleanup steps are best-effort and idempotent.
- **Track ownership:** the caller owns the supplied track and releases it; Ison only attaches capture nodes and listeners, and stopping leaves a borrowed call track live.
- **Validated protocol:** worker, worklet and sink messages are checked at runtime and carry an optional protocol version; malformed messages become typed protocol failures instead of crashes.
- **Protocol shape:** the worklet sends pooled input buffers to the worker, the worker frames PCM16 and transfers recycled buffers through the sink port. `capture.done` settles on drain or fatal failure; external sinks get a short bounded grace to receive terminal error events.

## 🎙️ Example pipeline

[`example/`](./example/README.md) is a complete capture-to-transcript pipeline: the browser page prepares Ison on load, captures at the native 16 kHz graph, and streams 20 ms PCM16 frames to a local server that checks continuity, runs faster-whisper locally (Silero VAD, offline), and optionally compares ElevenLabs, Alibaba, and OpenRouter ASR. Every run scores WER/CER against reference scripts and reports latency and real-time factors. Cloud providers are opt-in (`--cloud`); local-only is the default.

## 🛠️ Development

```sh
npm install
npm run build
npm test
npm run check
npm run bench
```

`npm run check` runs build, typecheck, lint, import-layer check, format check and the full test suite. `npm run bench` runs the portable micro-benchmarks in `benchmarks/` for PCM16 conversion, resampling, frame-pool recycling and protocol guards. `npm pack --dry-run` verifies the published tarball.

## ⚡ Benchmarks

Measured on Node `v24.14.0` (`win32 x64`) with `npm run bench`:

| Benchmark                               |              Result |         Approx. |
| --------------------------------------- | ------------------: | --------------: |
| `pcm16ToFloat32` (1 s @ 16 kHz)         |      9,001 frames/s | ~144M samples/s |
| PCM16 quantize (1M samples)             |         56 passes/s |   ~18 ns/sample |
| Resample 48 kHz → 16 kHz (1 s audio)    |       127 seconds/s |  ~127× realtime |
| Frame pool acquire + release            |  7,301,679 cycles/s |   ~137 ns/cycle |
| Protocol guards (frame + input + reply) | 16,404,469 checks/s |    ~61 ns/check |
| Memory: 10,000 frame pools              |   1.8 MB heap delta |     ~180 B/pool |

These measure pure processing paths (PCM, resampling, pooling and guards), not browser AudioWorklet/Worker messaging. Single-run numbers vary with host load.

## 📄 License

MIT © fahara02. See [LICENSE](./LICENSE).

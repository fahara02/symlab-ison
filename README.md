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

## Architecture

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

## Example pipeline

[`example/`](./example/README.md) is a complete capture-to-transcript pipeline: the browser page prepares Ison on load, captures at the native 16 kHz graph, and streams 20 ms PCM16 frames to a local server that checks continuity, runs faster-whisper locally (Silero VAD, offline), and optionally compares ElevenLabs, Alibaba, and OpenRouter ASR. Every run scores WER/CER against reference scripts and reports latency and real-time factors. Cloud providers are opt-in (`--cloud`); local-only is the default.

## Development

```sh
npm install
npm run build
npm test
npm run check
```

`npm run check` runs build, typecheck, lint, import-layer check, format check and the full test suite. `npm pack --dry-run` verifies the published tarball.

## Internal notes

- [recorded integration and internal benchmark notes](./docs/internal/recorded-integration.md)
- [Implementation plan](./ison_plan.md)
- [Measured replay results](./benchmark-results.md)
- [Remote STT PCM research](./remote-stt-pcm-research.md)

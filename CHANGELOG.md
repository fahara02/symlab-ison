# Changelog

All notable changes to `@fhr-den/symlab-ison` are documented here. The project follows
[Semantic Versioning](https://semver.org/).

## Unreleased

## [1.4.0] - 2026-12-31

### Added

- **Sankshep**, an optional compressed path for weak links. It uses the Opus codec through WebCodecs' `AudioEncoder`.
  **Off by default and gated:** it stays off until it passes its quality gate (word error rate may rise by at most
  0.5 percentage points on the benchmark clips, key-term recall unchanged).
  - Option `sankshep: boolean | { bitrate }` (24000 to 32000, default 24000). The old reserved `encoding: "opus"` now
    means `sankshep: true`; `NOT_YET` is no longer raised (the code stays in the list).
  - The `sankshep` mark: at the start, whether this browser can encode (`available` or `unsupported`, feature-detected,
    falling back to PCM); `switched` at a part whose codec differs from the last; `failed` when the encoder fails.
  - `requestSankshep(port, request)` and the `encoded` event: the worker encodes one finished part as one fresh stream
    (20 ms packets, mono, 16 kHz) with its pre-skip, in order, on the sink port.
  - `chooseCodec({ linkWeak, backlogMs })`, the default policy; the Rust port's `ison_core::choose_codec` decides the
    same. Native capture does not encode (it would need libopus).
- Frames say `codec: "pcm"`. Protocol version 4.
- `docs/requirements.md` and `npm run check:requirements`: every requirement covered by a test.
- Subpath exports `@fhr-den/symlab-ison/worker` and `@fhr-den/symlab-ison/worklet`: the worker and the worklet, each one
  file with no imports (`dist/assets/`), for hosts that copy or serve them. `./worker.js` and `./worklet.js` now point at
  the same files.
- README: "Bundlers and Content-Security-Policy", the directives Ison needs (`script-src 'self'; worker-src 'self'`),
  Vite and webpack notes, and how to serve the two files yourself.

### Fixed

- Bundlers: the default worklet URL is now written inside `audioWorklet.addModule(new URL(…, import.meta.url))`, and
  the worker and worklet it points at load alone. Before, Vite and webpack emitted `worklet.js` as a file of its own,
  and its imports of its neighbours did not resolve in the production build. `workerUrl` and `workletUrl` work as
  before; nothing on the default path is inline, `blob:` or `data:`.

## [1.4.0-rc.1] - 2026-12-30

A release candidate, for npm's `next` tag. Whatever happens to the microphone now arrives as a **mark**: a
typed event at the exact sample, on the same channel as the frames, so nothing is padded or spliced quietly.

### Added

- Marks, with their types exported (`CaptureMark` and one type per mark):
  - `deviceChange{atSample, segment, from, to, sampleRate}` for `switchTrack`, a default device that moved under the
    track, or a new sample rate.
  - `micLost{atSample, segment, why}` when the track is muted or ends, its device vanishes, or the system suspends or
    interrupts the audio.
  - `gap{atSample, segment, samples, why}` for render quanta that never reached the worklet (`dropped`) and an audio
    clock more than 0.5 % behind real time (`drift`).
  - `processing{atSample, echoCancellation, noiseSuppression, autoGainControl}` from `getSettings()`, and
    `processingForced{atSample, which}` when the browser turns on what the profile turned off.
  - `hint{atSample, kind}`: `clipping` (3 full-scale samples in a row), `tooQuiet` (under `quietDb` for 10 s) and
    `noWakeLock`. Hints are rate-limited and never cut.
- Segments. Each `deviceChange`, `micLost` and `gap` starts one, and every frame carries its `segment`. A frame never
  spans two, so the frame before a mark may be short.
- `capture.switchTrack(track)`: carry on from another microphone. The old track's last sample ends a segment.
- Options `processing`, `quietDb`, `wakeLock` (on by default: a screen wake lock while recording, released at stop) and
  `whenTrackEnds: "wait"`.
- `encoding: "pcm" | "opus"`. Only PCM exists: Opus is reserved until it passes a quality gate, and asking for it fails
  with the new code `NOT_YET`.
- `benchmarks/worklet.bench.mjs` times the worklet's work per render quantum; `npm run bench` runs it.

### Changed

- The audio context runs at the track's own rate when the track reports one, so the browser converts nothing, and the
  worklet resamples to 16 kHz. A track that reports no rate gets the 16 kHz context of before; `contextRate: 16000`
  asks for it.
- Resampling is deterministic: the taps come from arithmetic IEEE 754 defines to the bit, and each output is one sum in
  a fixed order. The same input gives the same bytes in every browser, in Node and in `ison-core`, which writes
  `crates/ison-core/tests/vectors.json` for the JavaScript tests to check. The filter itself is unchanged.
- The worklet's work per quantum is fixed and allocates nothing (besides the message that hands a full buffer on).
- The protocol version is 3: a worker or worklet from 1.3 left in a cache is refused at setup.

## [1.3.0] - 2026-12-17

Serve `worker.js` and `worklet.js` from the same version as the rest. A stale copy in a cache is now refused when the
capture starts, with the code `PROTOCOL`.

### Added

- A `context` event says when the system pauses the audio (`suspended` or `interrupted`) and when it is `running` again.
  Ison asks once for it to resume.
- Each frame has `buffered`: how many frame buffers were out, this one included. 1 means you are keeping up.
- `consumeCapture(port, onEvent, onFailure)` hands you the error your handler threw.
- `error` events carry a `code`. Rejections carry `sampleOffset`, and `cause` holds the error your own `onEvent` threw.

### Fixed

- Failures keep their own code. A throwing or async `onEvent` is `SINK_FAILED`, and a malformed message is `PROTOCOL`;
  both used to be `CAPTURE_FAILED`.
- A sink that returns a wrong buffer, or one it was never given, ends the capture with `PROTOCOL`. It could break a later
  frame, or grow the pool past `bufferMs`.
- Timestamps rise steadily, whatever happens to the computer's clock.
- A bad worklet setup is reported at once, not as `START_TIMEOUT` five seconds later.

### Improved

- Resampling is flat to 7 kHz (it was 4 dB down) and about twice as fast from 48 kHz. It adds about 0.9 ms of delay.
- Samples are rounded to PCM16, not cut off, for about 4 dB less error. `pcm16ToFloat32` gives the value itself, and
  still converts back to the same bytes.

## [1.2.0] - 2026-12-16

- Prepared captures, typed errors, the six guarantees and their attack tests.

# Changelog

All notable changes to `@fhr-den/symlab-ison` are documented here. The project follows
[Semantic Versioning](https://semver.org/).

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

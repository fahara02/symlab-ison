/// The Rust core's functions as the Dart side calls them: `dart:ffi` natively, the
/// WebAssembly module on the web.
library;

import 'dart:typed_data';

/// What one push or stop wrote.
final class CorePushed {
  /// A result.
  const CorePushed(this.code, this.samples, this.firstOffset);

  /// 0 done, otherwise the error code.
  final int code;

  /// The 16 kHz samples written.
  final Int16List samples;

  /// The 16 kHz offset of the first one.
  final int firstOffset;
}

/// One capture in the Rust core.
abstract interface class IsonCore {
  /// Pushes normalized samples.
  CorePushed pushF32(Float32List samples, int offset);

  /// Pushes PCM16 samples.
  CorePushed pushI16(Int16List samples, int offset);

  /// Stops; [CorePushed.firstOffset] holds the total, or −1 on an error.
  CorePushed stop();

  /// The last error: code, sentence, first affected sample (−1 when unknown).
  (int, String, int) error();

  /// Frees the capture.
  void free();
}

/// The names of the core's error codes.
const errorNames = {
  1: 'INVALID_OPTIONS',
  2: 'UNSUPPORTED_CONTEXT_RATE',
  3: 'INPUT_GAP',
  4: 'BUFFER_EXHAUSTED',
  5: 'RESAMPLER_CLOSED',
  6: 'PROTOCOL',
  7: 'RESOURCES_CLOSED',
  8: 'OUTPUT_TOO_SMALL',
  -1: 'NULL_POINTER',
};

import 'dart:typed_data';

import 'core.dart';
import 'open_core.dart';

/// Frame duration.
enum IsonFrameMs {
  /// 10 ms, 160 samples.
  ten(10),

  /// 20 ms, 320 samples.
  twenty(20);

  const IsonFrameMs(this.ms);

  /// Milliseconds.
  final int ms;

  /// Samples per frame at 16 kHz.
  int get samples => ms * 16;
}

/// A failure of Ison, with the code the browser package and the Rust crates also use.
final class IsonException implements Exception {
  /// An error.
  const IsonException(this.code, this.message, this.sampleOffset);

  /// The code, for example `INPUT_GAP`.
  final String code;

  /// A sentence for a person.
  final String message;

  /// The first affected 16 kHz sample, or null when unknown.
  final int? sampleOffset;

  @override
  String toString() =>
      'IsonException($code: $message${sampleOffset == null ? '' : ' at sample $sampleOffset'})';
}

/// 16 kHz PCM16 written by one push: frames follow each other, so where they start and how many
/// samples there are says everything.
final class IsonChunk {
  /// A chunk.
  const IsonChunk(this.pcm, this.sampleOffset, this.frameSamples);

  /// The samples.
  final Int16List pcm;

  /// The 16 kHz offset of the first sample.
  final int sampleOffset;

  /// Samples per frame.
  final int frameSamples;

  /// The samples cut into frames (the last may be partial, only at the end of a capture).
  Iterable<Int16List> get frames sync* {
    for (var at = 0; at < pcm.length; at += frameSamples) {
      yield Int16List.sublistView(pcm, at, at + frameSamples > pcm.length ? pcm.length : at + frameSamples);
    }
  }
}

/// One capture: blocks at the input rate in, 16 kHz PCM16 frames out, every sample accounted for.
/// A block that does not start where the last ended is a gap: the capture ends with
/// `INPUT_GAP` naming the sample.
final class IsonCapture {
  /// A capture from [inputRate] Hz (8000 to 192000).
  factory IsonCapture(
      {required int inputRate, IsonFrameMs frameMs = IsonFrameMs.twenty, int bufferMs = 300}) {
    final (core, code) = openCore(inputRate, frameMs.ms, bufferMs);
    if (core == null) {
      throw IsonException(
          errorNames[code] ?? 'CAPTURE_FAILED', 'settings refused: $inputRate Hz, $bufferMs ms', null);
    }
    return IsonCapture._(core, frameMs);
  }

  IsonCapture._(this._core, this.frameMs);

  /// Loads the core on the web, from [bytes] you hold or from [wasm] (your own URL; by default the
  /// package's asset); nothing is fetched from anywhere else. Does nothing elsewhere.
  static Future<void> load({Uri? wasm, Uint8List? bytes}) => loadCore(wasm: wasm, bytes: bytes);

  /// Converts a whole buffer of PCM16 at [inputRate] to 16 kHz, sample-exact:
  /// `floor(length × 16000 / inputRate)` samples.
  static Int16List convert(Int16List pcm, int inputRate) {
    final converted = convertCore(pcm, inputRate);
    if (converted == null) {
      throw IsonException('UNSUPPORTED_CONTEXT_RATE', '$inputRate Hz is outside 8000 to 192000 Hz', null);
    }
    return converted;
  }

  /// The frame duration.
  final IsonFrameMs frameMs;
  final IsonCore _core;
  int _received = 0;
  bool _closed = false;

  /// Input samples taken so far: the offset the next block gets by default.
  int get received => _received;

  /// Takes normalized samples (−1 to 1); [offset] defaults to [received].
  IsonChunk push(Float32List samples, {int? offset}) =>
      _take(_core.pushF32(samples, offset ?? _received), samples.length);

  /// Takes PCM16 samples; [offset] defaults to [received].
  IsonChunk pushPcm16(Int16List samples, {int? offset}) =>
      _take(_core.pushI16(samples, offset ?? _received), samples.length);

  /// Stops: the last (partial) frame. [IsonChunk.sampleOffset] of the result is where it starts.
  IsonChunk stop() {
    final pushed = _core.stop();
    if (pushed.code != 0) throw _error();
    final total = pushed.firstOffset;
    return IsonChunk(pushed.samples, total - pushed.samples.length, frameMs.samples);
  }

  /// Frees the capture; it takes nothing more.
  void dispose() {
    if (_closed) return;
    _closed = true;
    _core.free();
  }

  IsonChunk _take(CorePushed pushed, int length) {
    if (pushed.code != 0) throw _error();
    _received += length;
    return IsonChunk(pushed.samples, pushed.firstOffset, frameMs.samples);
  }

  IsonException _error() {
    final (code, message, offset) = _core.error();
    return IsonException(errorNames[code] ?? 'CAPTURE_FAILED', message, offset < 0 ? null : offset);
  }
}

/// A 16-bit mono WAV file of [pcm] at [sampleRate].
Uint8List wavBytes(Int16List pcm, {int sampleRate = 16000}) {
  final data = pcm.length * 2;
  final bytes = ByteData(44 + data);
  void text(int at, String value) {
    for (var i = 0; i < value.length; i++) {
      bytes.setUint8(at + i, value.codeUnitAt(i));
    }
  }

  text(0, 'RIFF');
  bytes.setUint32(4, 36 + data, Endian.little);
  text(8, 'WAVEfmt ');
  bytes.setUint32(16, 16, Endian.little);
  bytes.setUint16(20, 1, Endian.little);
  bytes.setUint16(22, 1, Endian.little);
  bytes.setUint32(24, sampleRate, Endian.little);
  bytes.setUint32(28, sampleRate * 2, Endian.little);
  bytes.setUint16(32, 2, Endian.little);
  bytes.setUint16(34, 16, Endian.little);
  text(36, 'data');
  bytes.setUint32(40, data, Endian.little);
  for (var i = 0; i < pcm.length; i++) {
    bytes.setInt16(44 + i * 2, pcm[i], Endian.little);
  }
  return bytes.buffer.asUint8List();
}

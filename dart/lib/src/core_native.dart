/// The Rust core through `dart:ffi`; the library comes with the package's build hook.
@DefaultAsset('package:symlab_ison/src/core_native.dart')
library;

import 'dart:ffi';
import 'dart:typed_data';

import 'core.dart';

@Native<Pointer<Void> Function(Uint32, Uint32, Uint32, Pointer<Int32>)>(symbol: 'ison_capture_new')
external Pointer<Void> _new(int rate, int frameMs, int bufferMs, Pointer<Int32> code);
@Native<Void Function(Pointer<Void>)>(symbol: 'ison_capture_free')
external void _free(Pointer<Void> handle);
@Native<Size Function(Pointer<Void>, Size)>(symbol: 'ison_capture_max_output', isLeaf: true)
external int _maxOutput(Pointer<Void> handle, int length);
@Native<
    Int32 Function(Pointer<Void>, Pointer<Float>, Size, Double, Pointer<Int16>, Size, Pointer<Size>,
        Pointer<Double>)>(symbol: 'ison_capture_push_f32', isLeaf: true)
external int _pushF32(Pointer<Void> handle, Pointer<Float> samples, int length, double offset,
    Pointer<Int16> out, int capacity, Pointer<Size> written, Pointer<Double> first);
@Native<
    Int32 Function(Pointer<Void>, Pointer<Int16>, Size, Double, Pointer<Int16>, Size, Pointer<Size>,
        Pointer<Double>)>(symbol: 'ison_capture_push_i16', isLeaf: true)
external int _pushI16(Pointer<Void> handle, Pointer<Int16> samples, int length, double offset,
    Pointer<Int16> out, int capacity, Pointer<Size> written, Pointer<Double> first);
@Native<Double Function(Pointer<Void>, Pointer<Int16>, Size, Pointer<Size>)>(
    symbol: 'ison_capture_stop', isLeaf: true)
external double _stop(Pointer<Void> handle, Pointer<Int16> out, int capacity, Pointer<Size> written);
@Native<Int32 Function(Pointer<Void>, Pointer<Uint8>, Size, Pointer<Double>)>(
    symbol: 'ison_capture_error', isLeaf: true)
external int _error(Pointer<Void> handle, Pointer<Uint8> message, int capacity, Pointer<Double> offset);
@Native<Double Function(Pointer<Int16>, Size, Uint32, Pointer<Int16>, Size)>(
    symbol: 'ison_convert_i16', isLeaf: true)
external double _convert(Pointer<Int16> samples, int length, int rate, Pointer<Int16> out, int capacity);
@Native<Pointer<Uint8> Function(Size)>(symbol: 'ison_alloc', isLeaf: true)
external Pointer<Uint8> _alloc(int length);
@Native<Void Function(Pointer<Uint8>, Size)>(symbol: 'ison_dealloc', isLeaf: true)
external void _dealloc(Pointer<Uint8> pointer, int length);

/// Nothing to load natively: the library is bundled by the build hook.
Future<void> loadCore({Uri? wasm, Uint8List? bytes}) async {}

/// Memory owned by the library, grown as needed.
final class _Buffer {
  Pointer<Uint8> pointer = nullptr;
  int bytes = 0;

  Pointer<Uint8> room(int wanted) {
    if (wanted > bytes) {
      if (pointer != nullptr) _dealloc(pointer, bytes);
      bytes = wanted < 4096 ? 4096 : wanted;
      pointer = _alloc(bytes);
    }
    return pointer;
  }

  void free() {
    if (pointer != nullptr) _dealloc(pointer, bytes);
    pointer = nullptr;
  }
}

final _scratch = (_Buffer(), _Buffer(), _Buffer());

/// A capture through `dart:ffi`; returns the error code instead when the settings are refused.
(IsonCore?, int) openCore(int rate, int frameMs, int bufferMs) {
  final code = _scratch.$3.room(16).cast<Int32>();
  final handle = _new(rate, frameMs, bufferMs, code);
  if (handle == nullptr) return (null, code.value);
  return (_NativeCore(handle), 0);
}

/// Converts a whole buffer; null when the rate is unsupported.
Int16List? convertCore(Int16List samples, int rate) {
  final input = _Buffer();
  final output = _Buffer();
  try {
    final inPointer = input.room(samples.length * 2).cast<Int16>();
    inPointer.asTypedList(samples.length).setAll(0, samples);
    final capacity = samples.length * 16000 ~/ rate + 2;
    final outPointer = output.room(capacity * 2).cast<Int16>();
    final count = _convert(inPointer, samples.length, rate, outPointer, capacity);
    if (count < 0) return null;
    return Int16List.fromList(outPointer.asTypedList(count.toInt()));
  } finally {
    input.free();
    output.free();
  }
}

final class _NativeCore implements IsonCore {
  _NativeCore(this._handle);

  Pointer<Void> _handle;
  final _input = _Buffer();
  final _output = _Buffer();
  final _numbers = _Buffer();

  CorePushed _push(int length, int Function(Pointer<Int16>, int, Pointer<Size>, Pointer<Double>) call) {
    final capacity = _maxOutput(_handle, length);
    final out = _output.room(capacity * 2).cast<Int16>();
    final numbers = _numbers.room(16);
    final written = numbers.cast<Size>();
    final first = (numbers + 8).cast<Double>();
    final code = call(out, capacity, written, first);
    return CorePushed(code, Int16List.fromList(out.asTypedList(written.value)), first.value.toInt());
  }

  @override
  CorePushed pushF32(Float32List samples, int offset) {
    final input = _input.room(samples.length * 4).cast<Float>();
    input.asTypedList(samples.length).setAll(0, samples);
    return _push(
        samples.length,
        (out, capacity, written, first) =>
            _pushF32(_handle, input, samples.length, offset.toDouble(), out, capacity, written, first));
  }

  @override
  CorePushed pushI16(Int16List samples, int offset) {
    final input = _input.room(samples.length * 2).cast<Int16>();
    input.asTypedList(samples.length).setAll(0, samples);
    return _push(
        samples.length,
        (out, capacity, written, first) =>
            _pushI16(_handle, input, samples.length, offset.toDouble(), out, capacity, written, first));
  }

  @override
  CorePushed stop() {
    const capacity = 4096;
    final out = _output.room(capacity * 2).cast<Int16>();
    final written = _numbers.room(16).cast<Size>();
    final total = _stop(_handle, out, capacity, written);
    return CorePushed(total < 0 ? 1 : 0, Int16List.fromList(out.asTypedList(written.value)), total.toInt());
  }

  @override
  (int, String, int) error() {
    const capacity = 512;
    final message = _input.room(capacity);
    final offset = (_numbers.room(16) + 8).cast<Double>();
    final code = _error(_handle, message, capacity, offset);
    final bytes = message.asTypedList(capacity);
    final end = bytes.indexOf(0);
    return (code, String.fromCharCodes(bytes.sublist(0, end < 0 ? capacity : end)), offset.value.toInt());
  }

  @override
  void free() {
    if (_handle == nullptr) return;
    _free(_handle);
    _handle = nullptr;
    _input.free();
    _output.free();
    _numbers.free();
  }
}

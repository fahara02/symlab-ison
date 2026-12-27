/// The Rust core as a WebAssembly module, through `dart:js_interop`. Call [loadCore] once
/// before the first capture (it fetches `ison_ffi.wasm`).
library;

import 'dart:js_interop';
import 'dart:js_interop_unsafe';
import 'dart:typed_data';

import 'core.dart';

@JS('fetch')
external JSPromise<JSObject> _fetch(JSString url);

@JS('WebAssembly.instantiate')
external JSPromise<JSObject> _instantiate(JSArrayBuffer bytes, JSObject imports);

extension type _Response(JSObject _) implements JSObject {
  external JSPromise<JSArrayBuffer> arrayBuffer();
  external bool get ok;
  external int get status;
}

JSObject? _exports;

/// Loads the module from [bytes] you hold, or fetches it from [wasm] (default: the package's
/// asset path in a Flutter web build). Nothing is downloaded from anywhere else. Needs only
/// `'wasm-unsafe-eval'` in a content security policy (and the URL allowed by `connect-src`).
Future<void> loadCore({Uri? wasm, Uint8List? bytes}) async {
  if (_exports != null) return;
  JSArrayBuffer buffer;
  if (bytes != null) {
    buffer = bytes.buffer.toJS;
  } else {
    final url = (wasm ?? Uri.parse('assets/packages/symlab_ison/web/ison_ffi.wasm')).toString();
    final response = _Response(await _fetch(url.toJS).toDart);
    if (!response.ok) throw StateError('could not fetch $url (${response.status})');
    buffer = await response.arrayBuffer().toDart;
  }
  final result = await _instantiate(buffer, JSObject()).toDart;
  _exports = (result['instance'] as JSObject)['exports'] as JSObject;
}

JSObject get _x {
  final exports = _exports;
  if (exports == null) {
    throw StateError('call `await IsonCapture.load()` before the first capture on the web');
  }
  return exports;
}

double _call(String name, List<JSAny?> arguments) =>
    _x.callMethodVarArgs<JSNumber>(name.toJS, arguments).toDartDouble;

void _void(String name, List<JSAny?> arguments) => _x.callMethodVarArgs<JSAny?>(name.toJS, arguments);

ByteData get _memory => ((_x['memory'] as JSObject)['buffer'] as JSArrayBuffer).toDart.asByteData();

Uint8List get _bytes => ((_x['memory'] as JSObject)['buffer'] as JSArrayBuffer).toDart.asUint8List();

int _alloc(int bytes) => _call('ison_alloc', [bytes.toJS]).toInt();

void _dealloc(int pointer, int bytes) => _void('ison_dealloc', [pointer.toJS, bytes.toJS]);

final class _Buffer {
  int pointer = 0;
  int bytes = 0;

  int room(int wanted) {
    if (wanted > bytes) {
      if (pointer != 0) _dealloc(pointer, bytes);
      bytes = wanted < 4096 ? 4096 : wanted;
      pointer = _alloc(bytes);
    }
    return pointer;
  }

  void free() {
    if (pointer != 0) _dealloc(pointer, bytes);
    pointer = 0;
  }
}

Int16List _readI16(int pointer, int count) {
  final memory = _memory;
  return Int16List.fromList(
      [for (var i = 0; i < count; i++) memory.getInt16(pointer + i * 2, Endian.little)]);
}

void _writeI16(int pointer, Int16List samples) {
  final memory = _memory;
  for (var i = 0; i < samples.length; i++) {
    memory.setInt16(pointer + i * 2, samples[i], Endian.little);
  }
}

/// A capture in the WebAssembly module; returns the error code instead when refused.
(IsonCore?, int) openCore(int rate, int frameMs, int bufferMs) {
  final code = _alloc(8);
  final handle = _call('ison_capture_new', [rate.toJS, frameMs.toJS, bufferMs.toJS, code.toJS]).toInt();
  final refused = _memory.getInt32(code, Endian.little);
  _dealloc(code, 8);
  if (handle == 0) return (null, refused);
  return (_WebCore(handle), 0);
}

/// Converts a whole buffer; null when the rate is unsupported.
Int16List? convertCore(Int16List samples, int rate) {
  final input = _Buffer();
  final output = _Buffer();
  try {
    final inPointer = input.room(samples.length * 2);
    _writeI16(inPointer, samples);
    final capacity = samples.length * 16000 ~/ rate + 2;
    final outPointer = output.room(capacity * 2);
    final count = _call(
        'ison_convert_i16', [inPointer.toJS, samples.length.toJS, rate.toJS, outPointer.toJS, capacity.toJS]);
    if (count < 0) return null;
    return _readI16(outPointer, count.toInt());
  } finally {
    input.free();
    output.free();
  }
}

final class _WebCore implements IsonCore {
  _WebCore(this._handle);

  int _handle;
  final _input = _Buffer();
  final _output = _Buffer();
  final _numbers = _Buffer();

  CorePushed _push(String function, int input, int length, int offset) {
    final capacity = _call('ison_capture_max_output', [_handle.toJS, length.toJS]).toInt();
    final out = _output.room(capacity * 2);
    final numbers = _numbers.room(16);
    final code = _call(function, [
      _handle.toJS,
      input.toJS,
      length.toJS,
      offset.toDouble().toJS,
      out.toJS,
      capacity.toJS,
      numbers.toJS,
      (numbers + 8).toJS,
    ]).toInt();
    final memory = _memory;
    final written = memory.getUint32(numbers, Endian.little);
    final first = memory.getFloat64(numbers + 8, Endian.little).toInt();
    return CorePushed(code, _readI16(out, written), first);
  }

  @override
  CorePushed pushF32(Float32List samples, int offset) {
    final input = _input.room(samples.length * 4);
    final memory = _memory;
    for (var i = 0; i < samples.length; i++) {
      memory.setFloat32(input + i * 4, samples[i], Endian.little);
    }
    return _push('ison_capture_push_f32', input, samples.length, offset);
  }

  @override
  CorePushed pushI16(Int16List samples, int offset) {
    final input = _input.room(samples.length * 2);
    _writeI16(input, samples);
    return _push('ison_capture_push_i16', input, samples.length, offset);
  }

  @override
  CorePushed stop() {
    const capacity = 4096;
    final out = _output.room(capacity * 2);
    final numbers = _numbers.room(16);
    final total = _call('ison_capture_stop', [_handle.toJS, out.toJS, capacity.toJS, numbers.toJS]);
    final written = _memory.getUint32(numbers, Endian.little);
    return CorePushed(total < 0 ? 1 : 0, _readI16(out, written), total.toInt());
  }

  @override
  (int, String, int) error() {
    const capacity = 512;
    final message = _input.room(capacity);
    final numbers = _numbers.room(16);
    final code =
        _call('ison_capture_error', [_handle.toJS, message.toJS, capacity.toJS, (numbers + 8).toJS]).toInt();
    final bytes = _bytes.sublist(message, message + capacity);
    final end = bytes.indexOf(0);
    final offset = _memory.getFloat64(numbers + 8, Endian.little).toInt();
    return (code, String.fromCharCodes(bytes.sublist(0, end < 0 ? capacity : end)), offset);
  }

  @override
  void free() {
    if (_handle == 0) return;
    _void('ison_capture_free', [_handle.toJS]);
    _handle = 0;
    _input.free();
    _output.free();
    _numbers.free();
  }
}

import 'dart:math';
import 'dart:typed_data';

import 'package:symlab_ison/symlab_ison.dart';
import 'package:test/test.dart';

Float32List tone(int count, int rate) =>
    Float32List.fromList([for (var n = 0; n < count; n++) 0.3 * sin(2 * pi * 440 * n / rate)]);

void main() {
  test('a minute at 48 kHz keeps exact, contiguous offsets', () {
    final capture = IsonCapture(inputRate: 48000);
    final block = tone(480, 48000);
    var expected = 0;
    for (var n = 0; n < 6000; n++) {
      final chunk = capture.push(block);
      expect(chunk.sampleOffset, expected);
      expected += chunk.pcm.length;
      expect(chunk.pcm.length % 320, 0, reason: 'only whole frames before the stop');
    }
    final tail = capture.stop();
    expect(tail.sampleOffset, expected);
    expect(expected + tail.pcm.length, 60 * 16000);
    capture.dispose();
  });

  test('a gap ends the capture and names the sample', () {
    final capture = IsonCapture(inputRate: 16000);
    capture.pushPcm16(Int16List(640));
    expect(
      () => capture.pushPcm16(Int16List(320), offset: 700),
      throwsA(isA<IsonException>()
          .having((e) => e.code, 'code', 'INPUT_GAP')
          .having((e) => e.sampleOffset, 'at', 640)),
    );
    capture.dispose();
  });

  test('a whole buffer converts to the exact length', () {
    final input = Int16List.fromList(List.filled(44100, 1000));
    expect(IsonCapture.convert(input, 44100).length, 16000);
    expect(() => IsonCapture.convert(input, 4000), throwsA(isA<IsonException>()));
  });

  test('a rate out of range is refused', () {
    expect(() => IsonCapture(inputRate: 7000), throwsA(isA<IsonException>()));
  });

  test('frames and WAV bytes', () {
    final capture = IsonCapture(inputRate: 16000, frameMs: IsonFrameMs.ten);
    final chunk = capture.pushPcm16(Int16List.fromList(List.filled(480, 7)));
    expect(chunk.frames.map((f) => f.length), [160, 160, 160]);
    final wav = wavBytes(chunk.pcm);
    expect(wav.length, 44 + 960);
    expect(String.fromCharCodes(wav.sublist(0, 4)), 'RIFF');
    capture.dispose();
  });
}

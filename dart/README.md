# symlab_ison

Sound at any rate in, 16 kHz mono PCM16 out, with every sample accounted for. The core is
Ison's Rust crate, the same converter as the browser package (sample for sample): through
`dart:ffi` on Android, iOS, macOS, Windows and Linux, and as WebAssembly on the web.

```dart
import 'package:symlab_ison/symlab_ison.dart';

final capture = IsonCapture(inputRate: 48000); // 20 ms frames
microphone.onBlock = (Float32List block) {
  final chunk = capture.push(block); // throws IsonException('INPUT_GAP') if sound was lost
  for (final frame in chunk.frames) socket.add(frame); // 320 samples each
};
final last = capture.stop(); // the partial last frame
capture.dispose();

// A whole recording at once, sample-exact:
final pcm16k = IsonCapture.convert(recording44k, 44100);
final file = wavBytes(pcm16k);
```

- Each chunk says the 16 kHz offset of its first sample; chunks follow each other without gaps.
- A block that does not start where the last ended ends the capture with `INPUT_GAP`, naming
  the first lost sample. Errors use the same codes as the browser package and the crates.
- The microphone stays yours: Ison takes the blocks you get from it.

On the web, `await IsonCapture.load()` once before the first capture. `SYMLAB_ISON_LIB` points
the build hook at a library you built yourself.

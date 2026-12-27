<p align="center">
  <img src="assets/logo.png" alt="Symlab Ison" width="200" />
</p>

<h1 align="center">Symlab Ison</h1>

<p align="center"><strong>The microphone, as 16 kHz PCM, with every sample accounted for.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@fhr-den/symlab-ison"><img src="https://img.shields.io/npm/v/@fhr-den/symlab-ison?color=f26a42" alt="npm version" /></a>
  <a href="https://fahara02.github.io/symlab-ison/"><img src="https://img.shields.io/badge/lab-Cut%20a%20Record-f26a42" alt="Live lab: Cut a Record" /></a>
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-16100f" alt="No runtime dependencies" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-16100f" alt="MIT license" /></a>
</p>

Speech recognisers want raw 16 kHz, 16-bit, mono sound in small steady pieces. Browsers offer compressed files from
`MediaRecorder`, or floating-point samples on a real-time thread where one slow line of code makes a click.

Ison is the part in between. Give it an audio track; it gives you a 20 ms frame of PCM, fifty times a second, each
stamped with the sample it starts at. The work happens on the audio thread and in a worker, so a busy page does not
break the recording. And if sound is ever lost, Ison stops and tells you the exact sample where.

## Cut a Record

<a href="https://fahara02.github.io/symlab-ison/">
  <img src="assets/lab-preview.jpg" alt="Cut a Record: a black disc on an orange page, its groove drawn from captured audio frames" width="100%" />
</a>

**[Open the lab](https://fahara02.github.io/symlab-ison/)** and cut a record from a house band or your own voice. At
33⅓ turns a minute, one turn lasts 1.8 seconds, which is 90 frames: each frame is exactly 4° of groove. Then:

- **Freeze the page for a tenth of a second** while it cuts. The groove does not skip a sample.
- **Freeze it for a whole second.** The buffer runs out, and the disc is scratched at the sample Ison reports.
- **Click the groove** to read the bytes of the frame under your finger.
- **Play it back.** You hear the bytes your code would have sent.

## Use it

```sh
npm install @fhr-den/symlab-ison
```

```ts
import { prepareCapture } from "@fhr-den/symlab-ison";
import workerUrl from "@fhr-den/symlab-ison/worker.js?worker&url"; // Vite syntax
import workletUrl from "@fhr-den/symlab-ison/worklet.js?url";

// When the page opens. Loads the code; does not touch the microphone.
const prepared = prepareCapture({ workerUrl, workletUrl });

recordButton.onclick = async () => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const [track] = stream.getAudioTracks();

  const capture = await prepared.start(track, {
    onEvent(event) {
      if (event.type === "frame") socket.send(event.pcm.slice(0, event.samples * 2));
    },
  });
  capture.done.catch((error) => showProblem(error.code));

  stopButton.onclick = async () => {
    await capture.stop(); // the last, short frame arrives before this resolves
    track.stop(); // the track is yours, so you stop it
  };
};
```

A prepared capture starts once. To record again, prepare again. If you do not need the head start,
`startCapture(track, options)` does both steps.

> [!IMPORTANT]
> `event.pcm` is only yours until `onEvent` returns. Then Ison reuses it. Copy what you keep, as `slice` does above, and
> do not make `onEvent` async: that ends the capture.

Not using Vite? Serve the whole `dist/` folder from your own origin and pass the URLs of `worker.js` and `worklet.js`;
they import their neighbours. Put the version in the path, so an update never meets an old copy.

## Rust and Dart

The same capture outside the browser, from one Rust core:

| Package                             | What it is                                                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [`ison-core`](crates/ison-core)     | Framing, the converter (the browser package's, sample for sample), the bounded pool, typed errors. No dependencies.       |
| [`ison-native`](crates/ison-native) | The system microphone on Windows, macOS, iOS, Linux and Android (cpal).                                                   |
| [`ison-shruti`](crates/ison-shruti) | Frames as a [Shruti](https://github.com/fahara02/symlab-shruti) dictation's parts, cut where the host says or at silence. |
| [`ison-ffi`](crates/ison-ffi)       | The C ABI, also exported from WebAssembly.                                                                                |
| [`symlab_ison`](dart)               | The Dart package over it: Flutter on every platform, web included.                                                        |

## What you receive

| Event     | Carries                                                 | Means                                                             |
| --------- | ------------------------------------------------------- | ----------------------------------------------------------------- |
| `frame`   | `pcm`, `samples`, `sampleOffset`, `sequence`, `partial` | 320 samples of little-endian PCM16. Offsets never skip or repeat. |
| `track`   | `state`: `muted`, `unmuted` or `ended`                  | The browser or the user did something to the microphone.          |
| `context` | `state`: `suspended`, `interrupted` or `running`        | The system paused the audio, or it came back.                     |
| `end`     | `samples`                                               | You called `stop()` and this is the total.                        |
| `error`   | `code`, `message`, `sampleOffset`                       | The capture is over. `sampleOffset` is the first sample you lack. |

Frames also carry `firstSampleAtMs`, `captureReadyAtMs` and `workerAtMs`, for measuring latency, and `buffered`: how many
frame buffers are out, this one included. When it climbs towards `bufferMs / frameMs`, your code is falling behind:
shed some work before the capture ends.

Offsets count samples, not time. If the system pauses the audio, the offsets carry on where they stopped, and the
`context` events tell you there was a gap.

## How it stays steady

```mermaid
flowchart LR
  T["Your track"] --> W["Audio thread<br/>collects samples"]
  W -->|"hands over the buffer"| K["Worker<br/>resamples if needed<br/>cuts 20 ms frames"]
  K -->|"hands over the frame"| S["Your onEvent"]
  S -.->|"empty buffer goes back"| K
```

Buffers are handed from thread to thread, never copied, and come back to be filled again. There are only so many:
`bufferMs` worth. If your code stops taking frames, they run out, and the capture ends with `BUFFER_EXHAUSTED` instead
of eating memory or dropping sound quietly.

Ison first asks the browser to run the audio at 16 kHz, so nothing needs converting. If the browser refuses, it takes
the device's own rate and resamples. `capture.contextRate` tells you which you got.

## Options

| Option                    | Default            | What it does                                                                     |
| ------------------------- | ------------------ | -------------------------------------------------------------------------------- |
| `frameMs`                 | `20`               | `10` halves the wait for each frame and doubles their number                     |
| `bufferMs`                | `300`              | How long your code may stall before the capture ends. Up to 5000                 |
| `timeoutMs`               | `5000`             | The longest that starting, and stopping, may take                                |
| `contextRate`             | 16 kHz             | `"device"` forces resampling, to test it                                         |
| `sink`                    | none               | A `MessagePort` in place of `onEvent`; read it with `consumeCapture` in a worker |
| `workerUrl`, `workletUrl` | beside the package | Where your server keeps the two files                                            |

Sending frames from the worker that owns your socket? Pass `sink` and the page's thread never touches the sound.

## When something breaks

Every rejection is an `IsonError` with a `code` you can switch on, such as `INVALID_TRACK`, `WORKLET_UNAVAILABLE` (the
page is not served over HTTPS), `START_TIMEOUT` or `BUFFER_EXHAUSTED`. Failures before you stop reach `capture.done`,
with the `sampleOffset` where the sound ends. If your own `onEvent` threw, the code is `SINK_FAILED` and `cause` is your
error.

Ison cleans up its own audio context, worker and ports each time, once. It never stops your track, so a capture that
fails during a call does not hang up the call.

<details>
<summary><b>The six Symlab guarantees, and the test file that attacks each one</b></summary>

| Guarantee                | What Ison does                                                                 | Attacked in                                                                   |
| ------------------------ | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Nothing throws           | Bad options, bad messages and throwing sinks all end as a rejected `IsonError` | [`nothing-throws`](test/guarantees/nothing-throws.test.mjs)                   |
| Always keeps working     | A failed capture releases only its own things; the next one starts normally    | [`keeps-working`](test/guarantees/keeps-working.test.mjs)                     |
| Action faults don't halt | Cleanup finishes even when your callback throws                                | [`action-faults-dont-halt`](test/guarantees/action-faults-dont-halt.test.mjs) |
| Atomic                   | Frames hold whole samples; a failed start never ends your track                | [`atomic`](test/guarantees/atomic.test.mjs)                                   |
| Idempotent               | `stop()` twice is one stop, with one promise                                   | [`idempotent`](test/guarantees/idempotent.test.mjs)                           |
| One step at a time       | A gap in the input ends the capture; it is never papered over                  | [`one-step-at-a-time`](test/guarantees/one-step-at-a-time.test.mjs)           |

</details>

## What it will not do

- **Keep recording through a phone call.** When the system takes the audio away, Ison tells you, and asks once to have it
  back. The sound in between is gone.
- **Resample like a mastering studio.** From 48 kHz it is flat to 7 kHz, 2 dB down at 7.5 kHz, and more than 70 dB down
  by 9 kHz. That suits speech, not music.
- **Detect speech, transcribe, remove noise or write files.** It ends at the bytes.

## From microphone to transcript

[`example/`](./example/README.md) is a complete pipeline. A page streams frames to a local server, faster-whisper writes
down what it heard without leaving your computer, and the result is scored against a script you read aloud. With
`--cloud` it compares ElevenLabs, Alibaba and OpenRouter too.

## How fast is Ison itself?

Node 24.14 on Windows, one run of `npm run bench`. Processing only: no browser audio or messaging.

| Work                              | Speed                                 |
| --------------------------------- | ------------------------------------- |
| Resampling 48 kHz to 16 kHz       | 220 times faster than the sound plays |
| Checking one message of each kind | 62 ns                                 |
| Taking and returning a buffer     | 192 ns                                |

## Good to know

- ES modules only, with types. Needs `AudioWorklet`, which browsers allow only on HTTPS and on `localhost`.
- Start from a click or a key press; browsers keep audio off until then.
- Versions follow Semantic Versioning; [CHANGELOG.md](./CHANGELOG.md) says what changed.
- The source is sixteen small files in [`src/`](src). Follow a sound through [`worklet.ts`](src/worklet.ts),
  [`worker-capture.ts`](src/worker-capture.ts) and [`session.ts`](src/session.ts).

To work on it: `npm install`, then `npm run check` for everything CI runs. `npm run lab:build` puts the lab in `site/`,
ready to serve. See [CONTRIBUTING.md](./CONTRIBUTING.md), and [SECURITY.md](./SECURITY.md) to report a vulnerability.

Part of [Symlab](https://github.com/fahara02/Symlab). MIT © fahara02, see [LICENSE](./LICENSE).

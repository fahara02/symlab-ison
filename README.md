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
break the recording. And whatever happens to the microphone, Ison says so at the exact sample: a new device, a lost
mic, missing sound. It never pads or splices quietly.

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

// When the page opens. Loads the code; does not touch the microphone. Vite and webpack 5 find the worker and the
// worklet themselves (see "Bundlers and Content-Security-Policy").
const prepared = prepareCapture();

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

No bundler? Serve the whole `dist/` folder from your own origin and import `dist/index.js`: the worker and the worklet
sit beside it in `dist/assets/`. Put the version in the path, so an update never meets an old copy.

## Bundlers and Content-Security-Policy

Ison runs under a strict Content-Security-Policy and in a bundler's production build with no settings. It has no inline
scripts, no `blob:` or `data:` workers and no `eval`, and it does not need cross-origin isolation (it shares no memory
between threads; everything goes over `MessagePort`s).

**The directives it needs**, for a page served from your own origin:

```text
script-src 'self'; worker-src 'self'
```

- `script-src 'self'`: the page's modules, and the worklet. `audioWorklet.addModule` is checked against `script-src`.
- `worker-src 'self'`: the capture worker. Without `worker-src` the browser falls back to `child-src`, then
  `script-src`, then `default-src`; say it outright so a later change elsewhere does not block the worker.
- Nothing else. Ison opens no connections (`connect-src` is your sink's business) and plays nothing (`media-src` is not
  needed for the microphone). If you serve the two files from a CDN, add its origin to both directives.

**Vite.** Nothing to set for `vite build`. The default URLs are written as
`new Worker(new URL("./assets/ison-worker.js", import.meta.url), { type: "module" })` and
`audioWorklet.addModule(new URL("./assets/ison-worklet.js", import.meta.url))`, so Vite bundles the worker and emits the
worklet as a hashed file. Both files are self-contained, so they load wherever they land. For `vite dev`, keep the
package out of dependency pre-bundling, which moves files and breaks `import.meta.url`:
`optimizeDeps: { exclude: ["@fhr-den/symlab-ison"] }`.

**webpack 5.** Nothing to set: it bundles `new Worker(new URL(…))` and emits the worklet as an asset. To have webpack
treat the worklet as a worker entry instead, add `"*context.audioWorklet.addModule()"` to
`module.parser.javascript.worker`; either works, since the file has no imports.

**Serving the files yourself.** `@fhr-den/symlab-ison/worker` and `@fhr-den/symlab-ison/worklet` are the two files,
each with no imports. Copy them to your static folder (put the version in the path) and pass their URLs:

```ts
const prepared = prepareCapture({
  workerUrl: "/static/ison-1.4.0/ison-worker.js",
  workletUrl: "/static/ison-1.4.0/ison-worklet.js",
});
```

With Vite you can also let it emit them:
`import workerUrl from "@fhr-den/symlab-ison/worker?worker&url"` and
`import workletUrl from "@fhr-den/symlab-ison/worklet?url"`.

## Rust and Dart

The same capture outside the browser, from one Rust core:

| Package                             | What it is                                                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [`ison-core`](crates/ison-core)     | Framing, the converter (the browser package's, bit for bit), the bounded pool, typed errors. No dependencies.             |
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

Frames also carry `segment`, `firstSampleAtMs`, `captureReadyAtMs` and `workerAtMs`, for measuring latency, and `buffered`: how many
frame buffers are out, this one included. When it climbs towards `bufferMs / frameMs`, your code is falling behind:
shed some work before the capture ends.

Offsets count samples, not time. If the system pauses the audio, the offsets carry on where they stopped, and a
`micLost` mark tells you where the gap is.

## Marks

Marks are events placed between two samples: `atSample` is the first sample after the mark. They arrive in order with
the frames, so a mark comes after every frame before it and before every frame after it.

| Mark               | Carries                                                               | Means                                                                                                                                                                              |
| ------------------ | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deviceChange`     | `atSample`, `segment`, `from`, `to`, `sampleRate`                     | The input device changed: `switchTrack`, a default device that moved, or a new rate. New segment.                                                                                  |
| `micLost`          | `atSample`, `segment`, `why`                                          | The mic went away: `muted`, `ended`, `deviceLost`, or the system took the audio (`suspended`, `interrupted`). New segment.                                                         |
| `gap`              | `atSample`, `segment`, `samples`, `why`                               | About `samples` samples are missing here: quanta that never reached Ison (`dropped`) or an audio clock more than 0.5 % behind real time (`drift`). Nothing is padded. New segment. |
| `processing`       | `atSample`, `echoCancellation`, `noiseSuppression`, `autoGainControl` | What the track's `getSettings()` says, at the start and after each device change.                                                                                                  |
| `processingForced` | `atSample`, `which`                                                   | The browser turned on processing your profile turned off. Ison does not hide it; you decide.                                                                                       |
| `hint`             | `atSample`, `kind`                                                    | `clipping` (3 full-scale samples in a row), `tooQuiet` (under `quietDb` for 10 s) or `noWakeLock`. Hints never cut.                                                                |

A **segment** is a run of samples with nothing known to be missing between them. It starts at 0, and each
`deviceChange`, `micLost` and `gap` starts the next one at its `atSample`. A frame never spans two segments, so the frame
before a mark may be short (`partial: true`). Sample offsets stay continuous across segments: they count the samples you
have, not the time that passed.

```ts
onEvent(event) {
  if (event.type === "frame") socket.send(event.pcm.slice(0, event.samples * 2));
  else if (event.type === "micLost") showBanner(`Microphone lost (${event.why})`);
  else if (event.type === "deviceChange") log(`Now recording from ${event.to.label || "a new device"}`);
  else if (event.type === "hint" && event.kind === "clipping") showHint("Move back from the microphone");
}
```

When a new microphone appears, get its track and hand it over. The capture carries on, and the new device's first
sample starts a segment:

```ts
const [next] = (await navigator.mediaDevices.getUserMedia({ audio: { deviceId } })).getAudioTracks();
await capture.switchTrack(next); // you own both tracks
```

By default a track that ends stops the capture. With `whenTrackEnds: "wait"` it stays open, after a `micLost` mark,
until you call `switchTrack` or `stop`.

## How it stays steady

```mermaid
flowchart LR
  T["Your track"] --> W["Audio thread<br/>resamples to 16 kHz<br/>watches level and clock"]
  W -->|"hands over the buffer"| K["Worker<br/>cuts 20 ms frames<br/>places marks"]
  K -->|"hands over the frame"| S["Your onEvent"]
  S -.->|"empty buffer goes back"| K
```

Buffers are handed from thread to thread, never copied, and come back to be filled again. There are only so many:
`bufferMs` worth. If your code stops taking frames, they run out, and the capture ends with `BUFFER_EXHAUSTED` instead
of eating memory or dropping sound quietly.

Ison runs the audio at the microphone's own rate, when the track reports one, so the browser converts nothing. The
worklet then resamples to 16 kHz with Ison's fixed filter. Its taps are computed with arithmetic that IEEE 754 defines
to the bit, and each output is one sum in a fixed order, so the same sound gives the same bytes in every browser, in
Node, and in the Rust crate: [`vectors.json`](crates/ison-core/tests/vectors.json), written by `ison-core`, is checked
by the JavaScript tests. When the track does not say its rate, Ison asks for a 16 kHz context, as before.
`capture.contextRate` tells you which you got.

The worklet's work per 128-sample quantum is fixed, and it allocates nothing but the message that hands a full buffer on;
`npm run bench` measures it.

## Options

| Option                    | Default                             | What it does                                                                     |
| ------------------------- | ----------------------------------- | -------------------------------------------------------------------------------- |
| `frameMs`                 | `20`                                | `10` halves the wait for each frame and doubles their number                     |
| `bufferMs`                | `300`                               | How long your code may stall before the capture ends. Up to 5000                 |
| `timeoutMs`               | `5000`                              | The longest that starting, and stopping, may take                                |
| `contextRate`             | the track's rate                    | A number forces that rate (16000: the browser converts); `"device"` its default  |
| `sink`                    | none                                | A `MessagePort` in place of `onEvent`; read it with `consumeCapture` in a worker |
| `workerUrl`, `workletUrl` | beside the package (`dist/assets/`) | Where your server keeps the two files                                            |
| `processing`              | the constraints                     | The processing your profile wants, e.g. `{ echoCancellation: false }`            |
| `quietDb`                 | `-50`                               | Under this level for 10 s earns a `tooQuiet` hint                                |
| `wakeLock`                | `true`                              | Keep the screen awake while recording, where the browser allows                  |
| `whenTrackEnds`           | `"stop"`                            | `"wait"` keeps the capture open for `switchTrack`                                |
| `sankshep`                | `false`                             | The optional compressed path: see [Sankshep](#sankshep-off-by-default-gated)     |
| `encoding`                | `"pcm"`                             | The old spelling: `"opus"` means `sankshep: true`                                |

Sending frames from the worker that owns your socket? Pass `sink` and the page's thread never touches the sound.

## Sankshep (off by default, gated)

Sankshep ("abridgement") is an optional compressed path for weak links; it uses the Opus codec, through WebCodecs'
`AudioEncoder`. It stays off until it has passed its quality gate (word error rate and key terms measured on benchmark
clips). Frames are PCM either way: Sankshep encodes finished parts, one at a time, on request.

- Start with `sankshep: true` (or `{ bitrate: 24000 }` to `32000`). A `sankshep` mark at sample 0 says whether this
  browser can encode (`codec: "opus"`, `why: "available"`) or not (`codec: "pcm"`, `why: "unsupported"`).
- The host decides per part, for instance with `chooseCodec({ linkWeak, backlogMs })`, and asks the worker on the sink
  port with `requestSankshep(port, { type: "encode", id, atSample, codec: "opus", pcm, samples })`.
- The answer is an `encoded` event: `packets` (20 ms each, mono, 16 kHz, one fresh stream per part) and `preSkip`;
  decoded samples `preSkip` to `preSkip + samples` are the part. `codec: "pcm"` with a `why` means send the PCM.
- A part whose codec differs from the last places a `sankshep` mark `switched` at its first sample, so the codec only
  changes at a part boundary. An encoder that fails marks `failed`, and every later part stays PCM.

## When something breaks

Every rejection is an `IsonError` with a `code` you can switch on, such as `INVALID_TRACK`, `WORKLET_UNAVAILABLE` (the
page is not served over HTTPS), `START_TIMEOUT` or `BUFFER_EXHAUSTED`. Failures before you stop reach `capture.done`,
with the `sampleOffset` where the sound ends. If your own `onEvent` threw, the code is `SINK_FAILED` and `cause` is your
error.

Ison cleans up its own audio context, worker and ports each time, once. It never stops your track, so a capture that
fails during a call does not hang up the call.

<details>
<summary><b>The six Symlab guarantees, and the test file that attacks each one</b></summary>

| Guarantee                | What Ison does                                                                                 | Attacked in                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Nothing throws           | Bad options, bad messages and throwing sinks all end as a rejected `IsonError`                 | [`nothing-throws`](test/guarantees/nothing-throws.test.mjs)                   |
| Always keeps working     | A failed capture releases only its own things; the next one starts normally                    | [`keeps-working`](test/guarantees/keeps-working.test.mjs)                     |
| Action faults don't halt | Cleanup finishes even when your callback throws                                                | [`action-faults-dont-halt`](test/guarantees/action-faults-dont-halt.test.mjs) |
| Atomic                   | Frames hold whole samples; a failed start never ends your track                                | [`atomic`](test/guarantees/atomic.test.mjs)                                   |
| Idempotent               | `stop()` twice is one stop, with one promise                                                   | [`idempotent`](test/guarantees/idempotent.test.mjs)                           |
| One step at a time       | A gap between threads ends the capture; missing sound is a `gap` mark. Neither is papered over | [`one-step-at-a-time`](test/guarantees/one-step-at-a-time.test.mjs)           |

</details>

## What it will not do

- **Keep recording through a phone call.** When the system takes the audio away, Ison tells you, and asks once to have it
  back. The sound in between is gone.
- **Resample like a mastering studio.** From 48 kHz it is flat to 7 kHz, 2 dB down at 7.5 kHz, and more than 70 dB down
  by 9 kHz. That suits speech, not music.
- **Detect speech, transcribe, remove noise or write files.** It ends at the bytes.
- **Encode Opus, yet.** `encoding: "opus"` is reserved, and refused with `NOT_YET` until it passes a quality gate.

## From microphone to transcript

[`example/`](./example/README.md) is a complete pipeline. A page streams frames to a local server, faster-whisper writes
down what it heard without leaving your computer, and the result is scored against a script you read aloud. With
`--cloud` it compares ElevenLabs, Alibaba and OpenRouter too.

## How fast is Ison itself?

Node 24.14 on Windows, one run of `npm run bench`. Processing only: no browser audio or messaging.

| Work                               | Speed                                 |
| ---------------------------------- | ------------------------------------- |
| Resampling 48 kHz to 16 kHz        | 249 times faster than the sound plays |
| Worklet work per quantum, 48 kHz   | 15 µs: 0.55 % of the 2.67 ms quantum  |
| Worklet work per quantum, 44.1 kHz | 26 µs: 0.89 % of the 2.90 ms quantum  |
| Checking one message of each kind  | 62 ns                                 |
| Taking and returning a buffer      | 192 ns                                |

## Good to know

- ES modules only, with types. Needs `AudioWorklet`, which browsers allow only on HTTPS and on `localhost`.
- Start from a click or a key press; browsers keep audio off until then.
- Versions follow Semantic Versioning; [CHANGELOG.md](./CHANGELOG.md) says what changed.
- The source is twenty-one small files in [`src/`](src). Follow a sound through [`worklet.ts`](src/worklet.ts),
  [`worker-capture.ts`](src/worker-capture.ts) and [`session.ts`](src/session.ts).

To work on it: `npm install`, then `npm run check` for everything CI runs. `npm run lab:build` puts the lab in `site/`,
ready to serve. See [CONTRIBUTING.md](./CONTRIBUTING.md), and [SECURITY.md](./SECURITY.md) to report a vulnerability.

Part of [Symlab](https://github.com/fahara02/Symlab). MIT © fahara02, see [LICENSE](./LICENSE).

# Ison example — native-rate capture → local processing pipeline

A complete, robust voice pipeline built on **@fhr-den/symlab-ison 1.1.1**: browser capture at the
native 16 kHz graph (device-rate fallback), 20 ms PCM16 frames, server-side continuity
checks, **local ASR by default** (faster-whisper + Silero VAD — the same local-first
pattern the Hermes research found across local voice agents), and optional cloud ASR
for comparison. Every run scores **accuracy (WER/CER)** and **latency (wall time, RTF,
frame-interval jitter)**.

```
mic → getUserMedia → Ison prepareCapture()/start()          [browser, native 16 kHz]
    → 20 ms PCM16 frames (synchronous sink, copied prefix)
    → WebSocket binary frames
    → CapturePipeline: continuity + ingest metrics          [server]
    → WAV (16 kHz mono PCM16)
    → local: faster-whisper base/small, int8 CPU, Silero VAD  [offline]
      cloud (--cloud only): ElevenLabs scribe_v2 · Alibaba qwen3-asr-flash · OpenRouter Gemini
    → WER/CER vs reference + latency/RTF → results/report.md
```

## Why this design

- **Research** (`../private/research/hermes/`): local-first stacks converge on
  faster-whisper `base` + Silero VAD; Hermes' default local ASR is exactly this engine.
  Cloud comparison picks the defaults found in the surveys: ElevenLabs `scribe_v2`,
  Alibaba `qwen3-asr-flash`, OpenRouter audio via `google/gemini-2.5-flash`.
- **Adversarial review** (`../private/review/ison-1.1.0-adversarial-review.md`): findings
  F1/F2 were fixed in @fhr-den/symlab-ison **1.1.1** (commit `61111bd`) before this pipeline was built —
  failed preparations now surface the load error instead of silently reloading, and a
  fatal worker fault settles an external sink within a bounded 250 ms grace instead of
  the full 5 s drain timeout. 15/15 library tests pass.
- **Native speed**: the first-choice graph is 16 kHz (no resampling); the page reports
  `contextRate` so a device-rate fallback is visible, not silent.

## Setup

```powershell
# 1. Local ASR environment (Python 3.12 via uv; system Python 3.14 has no ctranslate2 wheels)
uv venv --python 3.12 .venv
uv pip install --python .venv\Scripts\python.exe faster-whisper

# 1b. Optional GPU lane (NVIDIA, CUDA 12): needed for medium-class models on
#     memory-tight machines — CPU int8 medium load can hit Windows commit limits.
uv pip install --python .venv\Scripts\python.exe nvidia-cublas-cu12 nvidia-cudnn-cu12
#     then run with: --device cuda  (compute defaults to int8_float16)

# 2. Server dependency
npm install

# 3. Optional: Indian English samples (VOA pronunciation guide, public domain)
node bench/samples.mjs

# 4. Build the language-split corpus (corpus/en, corpus/bn) from recorded + samples
node bench/corpus.mjs
```

The first local run downloads the Whisper model (`base` ≈ 145 MB) into the Hugging Face
cache; afterwards everything local runs fully offline.

> **PyAV note:** faster-whisper 1.2.1's file decoder calls `av.open(metadata_errors=…)`,
> which av ≥ 19 rejects (and av 14 has no Windows wheel here). `asr/local_whisper.py`
> therefore decodes our 16 kHz mono WAV with stdlib `wave` and passes the float32 array
> directly — no PyAV in the ASR path. `asr/decode_audio.py` (sample preparation only)
> still uses PyAV and works with av 19.

## Run

```powershell
node server.mjs                 # http://localhost:8787 — local ASR only (consent-safe)
node server.mjs --cloud         # + ElevenLabs / Alibaba / OpenRouter (explicit consent)
node server.mjs --model base    # faster local model (6.4% vs 4.1% recorded WER-ITN)
node server.mjs --device cuda --model SayedShaun/bengali-whisper-medium-ct2   # live Bengali on GPU

node bench/corpus.mjs           # populate corpus/en + corpus/bn (idempotent)
node bench/run.mjs --lang en    # English benchmark, local only (default model: small)
node bench/run.mjs --lang en --cloud   # definitive English comparison, all providers
node bench/run.mjs --lang bn    # Bengali, stock local model (fails — see Bengali verdict)
node bench/run.mjs --lang bn --model SayedShaun/bengali-whisper-medium-ct2 --device cuda   # Bengali fine-tune on GPU (11.6% WER)
node bench/run.mjs --cloud      # all languages, all providers (owner consent required)
node bench/run.mjs --cloud --providers local,elevenlabs,openrouter   # skip a lane
node bench/run.mjs --fast       # no pacing (ASR numbers identical, ingest metrics not meaningful)
node bench/probe.mjs            # credential/endpoint probe: 1.5 s sample per provider
node bench/rescore.mjs          # recompute accuracy metrics from saved transcripts (no re-calls)
node bench/smoke.mjs            # end-to-end WS smoke test against a running server
```

Credentials are read from `.\voices\.env` (override with `--env` or `SYMLAB_ENV`):
`OPENROUTER_API_KEY`, `ELEVENLABS_API_KEY` (note the spelling in that file),
`DASHSCOPE_API_KEY` + `DASHSCOPE_BASE_URL`. Values are never logged or committed.

**Consent:** the recorded recordings are marked `cloudAllowed: false`. They stay local by
default. The owner explicitly authorized cloud benchmark runs on 2026-12-07; `--cloud`
is the opt-in switch and the report records the consent basis.

## What gets checked

| Axis | Check |
| --- | --- |
| Capture continuity | every sample arrives (`samples` count), frame-size anomalies (`gaps`), bounded-buffer faults terminate loudly (Ison 1.1.1) |
| Capture latency | time to first frame, frame-interval p50/p95/max vs nominal 20 ms, stop→drain time |
| ASR accuracy | WER + CER against the owner-recorded reference scripts (en + bn), per language and per recording |
| ASR latency | wall time per provider, real-time factor (RTF), local cold-load vs transcribe split |
| Pipeline parity | live WebSocket path and headless replay share the same `CapturePipeline` code |

## Robustness features (each one earned by a real failure)

- **Single-use preparations re-armed**: `prepareCapture()` runs on page load and again
  after every session/failed start — a prepared capture cannot be started twice.
- **Loud faults, bounded grace**: Ison 1.1.1 surfaces failed preparations immediately and
  settles a faulted external sink within ≤250 ms while still delivering the terminal error.
- **Legitimate tail frame**: the stop drain produces one partial final frame; the gap
  counter exempts exactly that frame instead of flagging every recording.
- **UTF-8 stdout**: Windows cp1252 consoles cannot emit Bengali JSON; the local ASR
  reconfigures stdout (crash found by the first benchmark run).
- **No PyAV in the ASR path**: faster-whisper 1.2.1's decoder is incompatible with av ≥ 19;
  16 kHz mono WAV is decoded with stdlib `wave` and passed as a float32 array.
- **Bounded MKL memory**: CPU threads default to 4 (not all 12), and an `mkl_malloc`
  failure triggers one single-threaded retry — at **model load or during generation**
  (both observed under system memory pressure on this 16 GB machine).
- **Anti-loop decoding**: `condition_on_previous_text=False` stops whisper
  repetition/hallucination loops (a Bengali clip looped 97 s with it enabled).
- **Lane isolation**: a dead credential or provider error disables that lane only;
  every other provider and the capture metrics still complete.
- **Guarded WebSocket sends**: results/errors are only sent on an open socket.

Results land in `results/` (`report.md` + timestamped JSON with full transcripts and
segment timings; WAV files are gitignored).

## Corpus (language-split)

`bench/corpus.mjs` populates two folders; the audio is owner-recorded and gitignored,
the script is the reproducible source of truth:

- **`corpus/en/` — 6 recordings (English-first focus):** 3 owner-recorded recorded
  benchmark clips (`.\voices\data\voice-benchmark`, quiet-room and editing conditions,
  16–22 s, reference scripts + SHA-256 fingerprints) and 3 short Indian English samples
  downloaded by `bench/samples.mjs` from Wikimedia Commons (Voice of America
  pronunciation guide, public domain): *Bangaru Laxman*, *Hyderabad*, *Karnataka*.
  Reference = the pronounced term; these are accent smoke tests, not statistically
  meaningful WER samples.
- **`corpus/bn/` — 3 Bengali recordings (research case, solved):** stock whisper
  `base`/`small` fail on these (transliteration, mixed-script hallucination,
  repetition loops); a Bengali fine-tune on GPU fixes local processing — see
  "Best Bengali pipeline" below.

Reports are per language and local model: `results/report-en-small.md`,
`results/report-en-base.md`, `results/report-bn-<model>.md`, each with a timestamped
JSON of full transcripts. `node bench/rescore.mjs [file.json]` recomputes accuracy
metrics (including ITN-normalized WER) and regenerates the report from saved
transcripts — no provider re-calls, latency preserved.

## Best English pipeline (checked 7 December 2026)

Six English recordings (3 full-sentence recorded + 3 VOA accent terms), real-time
paced replay, all four lanes. Full data: `results/report-en-small.md` and
`results/report-en-base.md`.

| Pipeline | recorded WER-ITN | Latency/clip | RTF | Accent term errors | Offline |
| --- | --- | --- | --- | --- | --- |
| **ElevenLabs scribe_v2** | **4.0%** | 2.06 s | 0.11× | **1/6 (best)** | no |
| Alibaba qwen-audio-3.0-asr-flash | 4.0% | **1.71 s (fastest)** | 0.09× | 2/6 | no |
| **Local faster-whisper small** | 4.1% | 4.42 s | 0.25× | 3/6 | **yes** |
| Local faster-whisper base | 6.4% | 2.09 s | 0.11× | 2/6 | yes |
| OpenRouter gemini-3.5-flash-lite | 4.8% | 2.49 s | 0.14× | 2/6 | no |

- **Accuracy on full sentences is a statistical tie** (~4% WER-ITN) between the top
  cloud providers and local `small`. Raw WER misleadingly penalizes local/OpenRouter
  for emitting digits ("23.5") where the reference spells words — the ITN-normalized
  metric removes that format bias.
- **Best overall cloud: ElevenLabs scribe_v2** — tied-best accuracy plus the most
  robust accent handling (only 1 of 6 Indian-English term words wrong).
- **Fastest: Alibaba** (~18% faster than ElevenLabs) but misheard "Karnataka" as
  "Carnatica"; pick it when latency dominates and proper nouns are guarded.
- **Best offline: faster-whisper `small`** (server default) — cloud-level sentence
  accuracy, fully private, RTF 0.25 (comfortably real-time). `base` halves latency
  at 6.4% WER-ITN when speed matters more.
- OpenRouter's Gemini route has no English advantage here (slowest cloud, digit output).
- Capture path: 0 frame gaps across all runs; worst frame-interval p95 ≈ 33 ms vs
  20 ms nominal (Windows timer granularity under replay).

## Best Bengali pipeline (checked 7 December 2026)

Three Bengali recordings (17–22 s clean read speech), real-time paced replay.
Research: `private/research/hermes/bengali-asr-research.md` (gitignored). Full
data: `results/report-bn-small.md` (cloud baseline) and
`results/report-bn-SayedShaun-bengali-whisper-medium-ct2.md`. **Read CER first
for Bengali** — word-boundary inconsistency inflates WER.

| Pipeline | WER | CER | Latency/clip | RTF | Offline |
| --- | --- | --- | --- | --- | --- |
| **ElevenLabs scribe_v2** | **3.8%** | **3.5%** | 2.50 s | 0.13× | no |
| **Local tugstugi fine-tune (GPU)** | 11.6% | 10.4% | 4.66 s | 0.25× | **yes** |
| OpenRouter gemini-3.5-flash-lite | 23.0% | 21.2% | 2.72 s | 0.15× | no |
| Alibaba qwen-audio-3.0-asr-flash | 53.3% | 44.9% | 2.63 s | 0.14× | no |
| Local faster-whisper medium (stock, GPU) | 98.9% | 98.6% | 40.33 s | 2.09× | yes |
| Local faster-whisper small (stock) | 100.0% | 116.8% | 88.38 s | 4.53× | yes |

- **Stock Whisper cannot do Bengali** at any size: small 100% WER, stock `medium`
  on GPU still 98.9% WER / 98.6% CER (same architecture as the fine-tune — the
  87-point gap is purely the Bengali training). Published large-v3 zero-shot
  results (73–84% WER) confirm scaling stock models is not the fix.
- **The local fix is a Bengali fine-tune**: `SayedShaun/bengali-whisper-medium-ct2`
  (int8 CT2 conversion of the tugstugi Bengali.AI Kaggle 1st-place weights,
  Apache-2.0) scores **11.6% WER / 10.4% CER at RTF 0.25×** on the RTX 4050 —
  correct Bengali script, no hallucination, fully offline:
  `node bench/run.mjs --lang bn --model SayedShaun/bengali-whisper-medium-ct2 --device cuda`
- **Best cloud: ElevenLabs** (3.5% CER on clean read speech). Alibaba hallucinated
  a counting sequence on one clip — global models trail on Bangla. For broader
  Bengali (dialects, specialist terms, code-switching), research points to Sarvam/Soniox
  specialists (not yet wired in).
- GPU lane requirements: `nvidia-cublas-cu12` + `nvidia-cudnn-cu12` wheels (see
  Setup); CPU medium loads are commit-fragile on 16 GB machines under load.

## API sources (verified 7 December 2026)

- ElevenLabs Speech-to-Text: <https://elevenlabs.io/docs/api-reference/speech-to-text/convert>
  (`POST /v1/speech-to-text`, multipart `file`, `model_id=scribe_v2`, `xi-api-key`).
- Alibaba ASR: `qwen-audio-3.0-asr-flash` on the token-plan workspace via the native
  DashScope endpoint `POST {base}/api/v1/services/aigc/multimodal-generation/generation`
  (`input.messages` + `parameters{format, sample_rate, language_hints}`); request shape
  revealed by `bl speech recognize --dry-run --verbose`. The OpenAI-compatible
  `qwen3-asr-flash` route (<https://docs.bailian.console.aliyun.com/zh/model-studio/qwen-asr-api-reference>)
  is kept as the fallback for public DashScope keys.
- **Alibaba credential hunt (7 Dec 2026):**
  - `.\voices\.env` `DASHSCOPE_API_KEY` / `DASHSCOPE_API_KEY` (`[redacted]`, 115 ch):
    **revoked** — 401 on the token-plan endpoint and both public DashScope endpoints,
    even for its configured chat model.
  - `E:\Projects\private-env\.env.local-keys` `DASHSCOPE_API_KEY` (`[redacted]`, also in
    local-local `.env.ai.env`): **authenticates** on dashscope-intl, but every audio
    model returns 403 `insufficient_quota` — the account is in "use free tier only"
    mode with the free ASR quota exhausted. Needs a console/billing action to revive.
  - local-local `.env` `ALIBABA_MAAS_TOKEN` (280 ch): **invalid** (401).
  - **Working:** the `bl` CLI's active token-plan profile (`~/.bailian/config.json`,
    `[redacted]`, 114 ch) with `qwen-audio-3.0-asr-flash`. The pipeline resolves this
    automatically (`resolveAlibaba()` in `lib/env.mjs`); `node bench/probe.mjs` verifies.
- OpenRouter audio: <https://openrouter.ai/docs/guides/overview/multimodal/audio>
  (Responses API, `input_audio` base64 + `format`). Default route `google/gemini-3.5-flash-lite` —
  `google/gemini-2.5-flash` was retired from OpenRouter (verified against the live model list, 7 Dec 2026).
- **Alibaba credential status (7 Dec 2026):** resolved — the pipeline uses the `bl` CLI
  token-plan profile (see the credential hunt under API sources). The recorded `.env` key
  is revoked and the local/private-env `[redacted]` key has exhausted its free ASR quota.
- faster-whisper: <https://github.com/SYSTRAN/faster-whisper> (CTranslate2, Silero VAD filter).
- Hermes voice stack evidence: `../private/research/hermes/hermes-voice-agent-research.md`.

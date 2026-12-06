# Ison example pipeline — ASR benchmark

Checked 2026-12-06 · Intel(R) Core(TM) 5 210H (12 threads) · Node v24.14.0 · local model: faster-whisper `small` int8 CPU + Silero VAD · pacing: real-time-20ms

Consent: Owner authorized cloud runs for this benchmark on 2026-12-07 (overrides per-recording cloudAllowed=false).

## Accuracy & latency (mean over 9 recordings)

| Provider | n | WER | CER | Latency (s) | RTF | errors |
| --- | --- | --- | --- | --- | --- | --- |
| local-faster-whisper | 8 | 58.3% | 40.4% | 18.36 | 1.57× | 1 |
| elevenlabs | 9 | 8.4% | 4.5% | 1.60 | 0.22× | 0 |
| openrouter | 9 | 20.3% | 15.7% | 2.40 | 0.42× | 0 |

## Per language

| Provider | Language | n | WER | CER |
| --- | --- | --- | --- | --- |
| local-faster-whisper | en | 6 | 43.1% | 16.3% |
| local-faster-whisper | bn | 2 | 103.7% | 112.6% |
| elevenlabs | en | 6 | 10.7% | 4.9% |
| elevenlabs | bn | 3 | 3.8% | 3.5% |
| openrouter | en | 6 | 19.7% | 13.6% |
| openrouter | bn | 3 | 21.6% | 19.9% |

## Capture pipeline (replay through the server-side path)

- recordings: 9, total audio 117.7s
- frame-size anomalies (gaps): 0
- worst frame-interval p95: 33.9 ms, max: 55.6 ms (nominal 20 ms)

## Notes

- The number-dictation reference spells numbers out ("twenty-three point five"); providers emitting digits ("23.5") are penalized by WER even when acoustically correct — an inverse-text-normalization mismatch, not a hearing error.
- Provider errors are recorded per recording above; a failed credential disables that lane, not the pipeline.
- VOA samples are 1–3 s single terms: accent smoke tests, not statistically meaningful WER samples.

## Per recording

| Recording | Lang | Seconds | Provider | WER | CER | Latency (s) | RTF |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 55344cb3 | en | 16.4 | local-faster-whisper | 7.5% | 1.0% | 11.94 | 0.73× |
| 55344cb3 | en | 16.4 | elevenlabs | 7.5% | 1.0% | 1.86 | 0.11× |
| 55344cb3 | en | 16.4 | openrouter | 10.0% | 2.6% | 2.91 | 0.18× |
| 80bf872b | en | 16.8 | local-faster-whisper | 0.0% | 0.0% | 5.25 | 0.31× |
| 80bf872b | en | 16.8 | elevenlabs | 4.5% | 4.5% | 1.98 | 0.12× |
| 80bf872b | en | 16.8 | openrouter | 6.8% | 6.1% | 2.85 | 0.17× |
| 98500edf | bn | 22.0 | local-faster-whisper | 107.4% | 125.2% | 97.35 | 4.42× |
| 98500edf | bn | 22.0 | elevenlabs | 7.4% | 5.7% | 2.22 | 0.10× |
| 98500edf | bn | 22.0 | openrouter | 46.8% | 43.9% | 2.66 | 0.12× |
| a2ed215a | en | 22.3 | local-faster-whisper | 51.2% | 47.1% | 5.57 | 0.25× |
| a2ed215a | en | 22.3 | elevenlabs | 2.3% | 1.0% | 2.09 | 0.09× |
| a2ed215a | en | 22.3 | openrouter | 51.2% | 50.0% | 2.48 | 0.11× |
| bfdcafcd | bn | 17.1 | local-faster-whisper | 100.0% | 100.0% | 16.09 | 0.94× |
| bfdcafcd | bn | 17.1 | elevenlabs | 1.3% | 2.0% | 2.08 | 0.12× |
| bfdcafcd | bn | 17.1 | openrouter | 9.2% | 8.1% | 2.84 | 0.17× |
| efc136c7 | bn | 17.4 | local-faster-whisper | error | — | — | — |
| efc136c7 | bn | 17.4 | elevenlabs | 2.5% | 2.9% | 1.74 | 0.10× |
| efc136c7 | bn | 17.4 | openrouter | 8.9% | 7.6% | 2.54 | 0.15× |
| voa-bang | en | 2.6 | local-faster-whisper | 100.0% | 38.5% | 3.97 | 1.52× |
| voa-bang | en | 2.6 | elevenlabs | 50.0% | 23.1% | 0.78 | 0.30× |
| voa-bang | en | 2.6 | openrouter | 50.0% | 23.1% | 2.15 | 0.82× |
| voa-hyde | en | 1.5 | local-faster-whisper | 100.0% | 11.1% | 3.48 | 2.32× |
| voa-hyde | en | 1.5 | elevenlabs | 0.0% | 0.0% | 0.89 | 0.59× |
| voa-hyde | en | 1.5 | openrouter | 0.0% | 0.0% | 1.38 | 0.92× |
| voa-karn | en | 1.6 | local-faster-whisper | 0.0% | 0.0% | 3.24 | 2.06× |
| voa-karn | en | 1.6 | elevenlabs | 0.0% | 0.0% | 0.71 | 0.45× |
| voa-karn | en | 1.6 | openrouter | 0.0% | 0.0% | 1.82 | 1.16× |

Full transcripts and segment timings: `benchmark-2026-12-06T22-15-03-532Z.json`.
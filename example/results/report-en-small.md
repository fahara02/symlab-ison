# Ison example pipeline — ASR benchmark (en, local: small)

Checked 2026-12-06 · Intel(R) Core(TM) 5 210H (12 threads) · Node v24.14.0 · local model: faster-whisper `small` int8 CPU + Silero VAD · pacing: real-time-20ms

Consent: Owner authorized cloud runs for this benchmark on 2026-12-07 (overrides per-recording cloudAllowed=false).

## Accuracy & latency (mean over 6 recordings)

WER-ITN scores after digit→word normalization (fair to providers that emit "23.5" vs "twenty-three point five").

| Provider | n | WER | WER-ITN | CER | Latency (s) | RTF | errors |
| --- | --- | --- | --- | --- | --- | --- | --- |
| local-faster-whisper | 6 | 43.1% | 35.4% | 16.3% | 4.01 | 1.16× | 0 |
| elevenlabs | 6 | 10.7% | 10.3% | 4.9% | 1.47 | 0.30× | 0 |
| alibaba-dashscope | 6 | 27.4% | 27.0% | 10.5% | 1.19 | 0.23× | 0 |
| openrouter | 6 | 27.6% | 19.1% | 14.6% | 2.09 | 0.55× | 0 |

## Recorded subset (full-sentence recordings — the meaningful accuracy signal)

| Provider | n | WER | WER-ITN | Latency (s) | RTF |
| --- | --- | --- | --- | --- | --- |
| local-faster-whisper | 3 | 19.6% | 4.1% | 4.42 | 0.25× |
| elevenlabs | 3 | 4.8% | 4.0% | 2.06 | 0.11× |
| alibaba-dashscope | 3 | 4.8% | 4.0% | 1.71 | 0.09× |
| openrouter | 3 | 21.9% | 4.8% | 2.49 | 0.14× |

## Per language

| Provider | Language | n | WER | WER-ITN | CER |
| --- | --- | --- | --- | --- | --- |
| local-faster-whisper | en | 6 | 43.1% | 35.4% | 16.3% |
| elevenlabs | en | 6 | 10.7% | 10.3% | 4.9% |
| alibaba-dashscope | en | 6 | 27.4% | 27.0% | 10.5% |
| openrouter | en | 6 | 27.6% | 19.1% | 14.6% |

## Capture pipeline (replay through the server-side path)

- recordings: 6, total audio 61.2s
- frame-size anomalies (gaps): 0
- worst frame-interval p95: 32.6 ms, max: 49.5 ms (nominal 20 ms)

## Notes

- Raw WER penalizes inverse-text-normalization style: the number-dictation reference spells numbers out ("twenty-three point five") while some providers emit digits ("23.5"). WER-ITN normalizes digits to words on both sides; the residual gap there is genuine acoustic ambiguity (e.g. "230" vs "two thirty").
- Provider errors are recorded per recording above; a failed credential disables that lane, not the pipeline.
- VOA samples are 1–3 s single terms: accent smoke tests, not statistically meaningful WER samples — one wrong word swings them 50–100%.

## Per recording

| Recording | Lang | Seconds | Provider | WER | WER-ITN | CER | Latency (s) | RTF |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 55344cb3 | en | 16.4 | local-faster-whisper | 7.5% | 7.5% | 1.0% | 5.10 | 0.31× |
| 55344cb3 | en | 16.4 | elevenlabs | 7.5% | 7.5% | 1.0% | 1.91 | 0.12× |
| 55344cb3 | en | 16.4 | alibaba-dashscope | 7.5% | 7.5% | 1.0% | 1.61 | 0.10× |
| 55344cb3 | en | 16.4 | openrouter | 10.0% | 10.0% | 2.6% | 2.72 | 0.17× |
| 80bf872b | en | 16.8 | local-faster-whisper | 0.0% | 0.0% | 0.0% | 4.34 | 0.26× |
| 80bf872b | en | 16.8 | elevenlabs | 4.5% | 4.5% | 4.5% | 1.98 | 0.12× |
| 80bf872b | en | 16.8 | alibaba-dashscope | 4.5% | 4.5% | 4.5% | 1.78 | 0.11× |
| 80bf872b | en | 16.8 | openrouter | 4.5% | 4.5% | 4.5% | 2.14 | 0.13× |
| a2ed215a | en | 22.3 | local-faster-whisper | 51.2% | 4.7% | 47.1% | 3.83 | 0.17× |
| a2ed215a | en | 22.3 | elevenlabs | 2.3% | 0.0% | 1.0% | 2.29 | 0.10× |
| a2ed215a | en | 22.3 | alibaba-dashscope | 2.3% | 0.0% | 1.0% | 1.73 | 0.08× |
| a2ed215a | en | 22.3 | openrouter | 51.2% | 0.0% | 50.0% | 2.62 | 0.12× |
| voa-bang | en | 2.6 | local-faster-whisper | 100.0% | 100.0% | 38.5% | 2.96 | 1.13× |
| voa-bang | en | 2.6 | elevenlabs | 50.0% | 50.0% | 23.1% | 0.97 | 0.37× |
| voa-bang | en | 2.6 | alibaba-dashscope | 50.0% | 50.0% | 23.1% | 0.78 | 0.30× |
| voa-bang | en | 2.6 | openrouter | 100.0% | 100.0% | 30.8% | 1.44 | 0.55× |
| voa-hyde | en | 1.5 | local-faster-whisper | 100.0% | 100.0% | 11.1% | 2.95 | 1.96× |
| voa-hyde | en | 1.5 | elevenlabs | 0.0% | 0.0% | 0.0% | 0.82 | 0.55× |
| voa-hyde | en | 1.5 | alibaba-dashscope | 0.0% | 0.0% | 0.0% | 0.75 | 0.50× |
| voa-hyde | en | 1.5 | openrouter | 0.0% | 0.0% | 0.0% | 1.66 | 1.11× |
| voa-karn | en | 1.6 | local-faster-whisper | 0.0% | 0.0% | 0.0% | 4.89 | 3.10× |
| voa-karn | en | 1.6 | elevenlabs | 0.0% | 0.0% | 0.0% | 0.87 | 0.55× |
| voa-karn | en | 1.6 | alibaba-dashscope | 100.0% | 100.0% | 33.3% | 0.50 | 0.32× |
| voa-karn | en | 1.6 | openrouter | 0.0% | 0.0% | 0.0% | 1.96 | 1.24× |

Full transcripts and segment timings: `benchmark-en-2026-12-06T22-27-32-801Z.json`.
# Ison example pipeline — ASR benchmark (en, local: base)

Checked 2026-12-06 · Intel(R) Core(TM) 5 210H (12 threads) · Node v24.14.0 · local model: faster-whisper `base` int8 CPU + Silero VAD · pacing: real-time-20ms

Consent: Local only; no audio left the machine.

## Accuracy & latency (mean over 6 recordings)

WER-ITN scores after digit→word normalization (fair to providers that emit "23.5" vs "twenty-three point five").

| Provider | n | WER | WER-ITN | CER | Latency (s) | RTF | errors |
| --- | --- | --- | --- | --- | --- | --- | --- |
| local-faster-whisper | 6 | 27.6% | 19.9% | 14.0% | 1.87 | 0.52× | 0 |

## Recorded subset (full-sentence recordings — the meaningful accuracy signal)

| Provider | n | WER | WER-ITN | Latency (s) | RTF |
| --- | --- | --- | --- | --- | --- |
| local-faster-whisper | 3 | 21.9% | 6.4% | 2.09 | 0.11× |

## Per language

| Provider | Language | n | WER | WER-ITN | CER |
| --- | --- | --- | --- | --- | --- |
| local-faster-whisper | en | 6 | 27.6% | 19.9% | 14.0% |

## Capture pipeline (replay through the server-side path)

- recordings: 6, total audio 61.2s
- frame-size anomalies (gaps): 0
- worst frame-interval p95: 32.8 ms, max: 35.8 ms (nominal 20 ms)

## Notes

- Raw WER penalizes inverse-text-normalization style: the number-dictation reference spells numbers out ("twenty-three point five") while some providers emit digits ("23.5"). WER-ITN normalizes digits to words on both sides; the residual gap there is genuine acoustic ambiguity (e.g. "230" vs "two thirty").
- Provider errors are recorded per recording above; a failed credential disables that lane, not the pipeline.
- VOA samples are 1–3 s single terms: accent smoke tests, not statistically meaningful WER samples — one wrong word swings them 50–100%.

## Per recording

| Recording | Lang | Seconds | Provider | WER | WER-ITN | CER | Latency (s) | RTF |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 55344cb3 | en | 16.4 | local-faster-whisper | 10.0% | 10.0% | 4.6% | 2.10 | 0.13× |
| 80bf872b | en | 16.8 | local-faster-whisper | 4.5% | 4.5% | 1.7% | 2.02 | 0.12× |
| a2ed215a | en | 22.3 | local-faster-whisper | 51.2% | 4.7% | 47.1% | 2.13 | 0.10× |
| voa-bang | en | 2.6 | local-faster-whisper | 100.0% | 100.0% | 30.8% | 1.68 | 0.64× |
| voa-hyde | en | 1.5 | local-faster-whisper | 0.0% | 0.0% | 0.0% | 1.61 | 1.07× |
| voa-karn | en | 1.6 | local-faster-whisper | 0.0% | 0.0% | 0.0% | 1.68 | 1.07× |

Full transcripts and segment timings: `benchmark-en-2026-12-06T22-31-31-843Z.json`.
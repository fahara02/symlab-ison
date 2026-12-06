# Ison example pipeline — ASR benchmark (bn, local: small)

Checked 2026-12-06 · Intel(R) Core(TM) 5 210H (12 threads) · Node v24.14.0 · local model: faster-whisper `small` int8 CPU + Silero VAD · pacing: real-time-20ms

Consent: Owner authorized cloud runs for this benchmark on 2026-12-07 (overrides per-recording cloudAllowed=false).

## Accuracy & latency (mean over 3 recordings)

WER-ITN scores after digit→word normalization (fair to providers that emit "23.5" vs "twenty-three point five").

| Provider | n | WER | WER-ITN | CER | Latency (s) | RTF | errors |
| --- | --- | --- | --- | --- | --- | --- | --- |
| local-faster-whisper | 3 | 100.0% | 100.0% | 116.8% | 88.38 | 4.53× | 0 |
| elevenlabs | 3 | 3.8% | 3.8% | 3.5% | 2.50 | 0.13× | 0 |
| alibaba-dashscope | 3 | 53.3% | 53.3% | 44.9% | 2.63 | 0.14× | 0 |
| openrouter | 3 | 23.0% | 23.0% | 21.2% | 2.72 | 0.15× | 0 |

## recorded subset (full-sentence recordings — the meaningful accuracy signal)

| Provider | n | WER | WER-ITN | Latency (s) | RTF |
| --- | --- | --- | --- | --- | --- |
| local-faster-whisper | 3 | 100.0% | 100.0% | 88.38 | 4.53× |
| elevenlabs | 3 | 3.8% | 3.8% | 2.50 | 0.13× |
| alibaba-dashscope | 3 | 53.3% | 53.3% | 2.63 | 0.14× |
| openrouter | 3 | 23.0% | 23.0% | 2.72 | 0.15× |

## Per language

| Provider | Language | n | WER | WER-ITN | CER |
| --- | --- | --- | --- | --- | --- |
| local-faster-whisper | bn | 3 | 100.0% | 100.0% | 116.8% |
| elevenlabs | bn | 3 | 3.8% | 3.8% | 3.5% |
| alibaba-dashscope | bn | 3 | 53.3% | 53.3% | 44.9% |
| openrouter | bn | 3 | 23.0% | 23.0% | 21.2% |

## Capture pipeline (replay through the server-side path)

- recordings: 3, total audio 56.6s
- frame-size anomalies (gaps): 0
- worst frame-interval p95: 34.4 ms, max: 76.5 ms (nominal 20 ms)

## Notes

- Raw WER penalizes inverse-text-normalization style: the number-dictation reference spells numbers out ("twenty-three point five") while some providers emit digits ("23.5"). WER-ITN normalizes digits to words on both sides; the residual gap there is genuine acoustic ambiguity (e.g. "230" vs "two thirty").
- Provider errors are recorded per recording above; a failed credential disables that lane, not the pipeline.
- VOA samples are 1–3 s single terms: accent smoke tests, not statistically meaningful WER samples — one wrong word swings them 50–100%.

## Per recording

| Recording | Lang | Seconds | Provider | WER | WER-ITN | CER | Latency (s) | RTF |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 98500edf | bn | 22.0 | local-faster-whisper | 100.0% | 100.0% | 100.0% | 138.48 | 6.29× |
| 98500edf | bn | 22.0 | elevenlabs | 7.4% | 7.4% | 5.7% | 2.68 | 0.12× |
| 98500edf | bn | 22.0 | alibaba-dashscope | 95.7% | 95.7% | 92.7% | 3.18 | 0.14× |
| 98500edf | bn | 22.0 | openrouter | 52.1% | 52.1% | 48.8% | 2.51 | 0.11× |
| bfdcafcd | bn | 17.1 | local-faster-whisper | 100.0% | 100.0% | 100.0% | 16.08 | 0.94× |
| bfdcafcd | bn | 17.1 | elevenlabs | 1.3% | 1.3% | 2.0% | 2.45 | 0.14× |
| bfdcafcd | bn | 17.1 | alibaba-dashscope | 22.4% | 22.4% | 19.2% | 2.58 | 0.15× |
| bfdcafcd | bn | 17.1 | openrouter | 10.5% | 10.5% | 9.1% | 2.91 | 0.17× |
| efc136c7 | bn | 17.4 | local-faster-whisper | 100.0% | 100.0% | 150.5% | 110.58 | 6.35× |
| efc136c7 | bn | 17.4 | elevenlabs | 2.5% | 2.5% | 2.9% | 2.36 | 0.14× |
| efc136c7 | bn | 17.4 | alibaba-dashscope | 41.8% | 41.8% | 22.9% | 2.12 | 0.12× |
| efc136c7 | bn | 17.4 | openrouter | 6.3% | 6.3% | 5.7% | 2.74 | 0.16× |

Full transcripts and segment timings: `benchmark-bn-2026-12-06T22-40-30-780Z.json`.
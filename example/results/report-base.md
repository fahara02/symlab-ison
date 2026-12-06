# Ison example pipeline — ASR benchmark

Checked 2026-12-06 · Intel(R) Core(TM) 5 210H (12 threads) · Node v24.14.0 · local model: faster-whisper `base` int8 CPU + Silero VAD · pacing: real-time-20ms

Consent: Owner authorized cloud runs for this benchmark on 2026-12-07 (overrides per-recording cloudAllowed=false).

## Accuracy & latency (mean over 9 recordings)

| Provider | n | WER | CER | Latency (s) | RTF | errors |
| --- | --- | --- | --- | --- | --- | --- |
| local-faster-whisper | 8 | 45.7% | 52.4% | 3.40 | 0.46× | 1 |
| elevenlabs | 9 | 8.4% | 4.5% | 1.58 | 0.24× | 0 |
| alibaba-dashscope | 0 | — | — | — | —× | 9 |
| openrouter | 0 | — | — | — | —× | 9 |

## Per language

| Provider | Language | n | WER | CER |
| --- | --- | --- | --- | --- |
| local-faster-whisper | en | 6 | 27.6% | 14.0% |
| local-faster-whisper | bn | 2 | 100.0% | 167.3% |
| elevenlabs | en | 6 | 10.7% | 4.9% |
| elevenlabs | bn | 3 | 3.8% | 3.5% |
| alibaba-dashscope | en | 0 | — | — |
| alibaba-dashscope | bn | 0 | — | — |
| openrouter | en | 0 | — | — |
| openrouter | bn | 0 | — | — |

## Capture pipeline (replay through the server-side path)

- recordings: 9, total audio 117.7s
- frame-size anomalies (gaps): 8
- worst frame-interval p95: 32.7 ms, max: 47.5 ms (nominal 20 ms)

## Per recording

| Recording | Lang | Seconds | Provider | WER | CER | Latency (s) | RTF |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 55344cb3 | en | 16.4 | local-faster-whisper | 10.0% | 4.6% | 2.25 | 0.14× |
| 55344cb3 | en | 16.4 | elevenlabs | 7.5% | 1.0% | 1.86 | 0.11× |
| 55344cb3 | en | 16.4 | alibaba-dashscope | error | — | — | — |
| 55344cb3 | en | 16.4 | openrouter | error | — | — | — |
| 80bf872b | en | 16.8 | local-faster-whisper | 4.5% | 1.7% | 2.01 | 0.12× |
| 80bf872b | en | 16.8 | elevenlabs | 4.5% | 4.5% | 1.77 | 0.11× |
| 80bf872b | en | 16.8 | alibaba-dashscope | error | — | — | — |
| 80bf872b | en | 16.8 | openrouter | error | — | — | — |
| 98500edf | bn | 22.0 | local-faster-whisper | 100.0% | 169.9% | 14.02 | 0.64× |
| 98500edf | bn | 22.0 | elevenlabs | 7.4% | 5.7% | 2.24 | 0.10× |
| 98500edf | bn | 22.0 | alibaba-dashscope | error | — | — | — |
| 98500edf | bn | 22.0 | openrouter | error | — | — | — |
| a2ed215a | en | 22.3 | local-faster-whisper | 51.2% | 47.1% | 1.96 | 0.09× |
| a2ed215a | en | 22.3 | elevenlabs | 2.3% | 1.0% | 1.46 | 0.07× |
| a2ed215a | en | 22.3 | alibaba-dashscope | error | — | — | — |
| a2ed215a | en | 22.3 | openrouter | error | — | — | — |
| bfdcafcd | bn | 17.1 | local-faster-whisper | error | — | — | — |
| bfdcafcd | bn | 17.1 | elevenlabs | 1.3% | 2.0% | 2.03 | 0.12× |
| bfdcafcd | bn | 17.1 | alibaba-dashscope | error | — | — | — |
| bfdcafcd | bn | 17.1 | openrouter | error | — | — | — |
| efc136c7 | bn | 17.4 | local-faster-whisper | 100.0% | 164.8% | 2.41 | 0.14× |
| efc136c7 | bn | 17.4 | elevenlabs | 2.5% | 2.9% | 2.21 | 0.13× |
| efc136c7 | bn | 17.4 | alibaba-dashscope | error | — | — | — |
| efc136c7 | bn | 17.4 | openrouter | error | — | — | — |
| voa-bang | en | 2.6 | local-faster-whisper | 100.0% | 30.8% | 1.52 | 0.58× |
| voa-bang | en | 2.6 | elevenlabs | 50.0% | 23.1% | 0.85 | 0.32× |
| voa-bang | en | 2.6 | alibaba-dashscope | error | — | — | — |
| voa-bang | en | 2.6 | openrouter | error | — | — | — |
| voa-hyde | en | 1.5 | local-faster-whisper | 0.0% | 0.0% | 1.49 | 0.99× |
| voa-hyde | en | 1.5 | elevenlabs | 0.0% | 0.0% | 0.94 | 0.63× |
| voa-hyde | en | 1.5 | alibaba-dashscope | error | — | — | — |
| voa-hyde | en | 1.5 | openrouter | error | — | — | — |
| voa-karn | en | 1.6 | local-faster-whisper | 0.0% | 0.0% | 1.51 | 0.96× |
| voa-karn | en | 1.6 | elevenlabs | 0.0% | 0.0% | 0.90 | 0.57× |
| voa-karn | en | 1.6 | alibaba-dashscope | error | — | — | — |
| voa-karn | en | 1.6 | openrouter | error | — | — | — |

Full transcripts and segment timings: `benchmark-2026-12-06T22-05-36-038Z.json`.
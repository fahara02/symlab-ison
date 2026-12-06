# Ison example pipeline — ASR benchmark (bn, local: medium)

Checked 2026-12-06 · Intel(R) Core(TM) 5 210H (12 threads) · Node v24.14.0 · local model: faster-whisper `medium` int8_float16 CUDA + Silero VAD · pacing: real-time-20ms

Consent: Local only; no audio left the machine.

## Accuracy & latency (mean over 3 recordings)

WER-ITN scores after digit→word normalization (fair to providers that emit "23.5" vs "twenty-three point five").

| Provider | n | WER | WER-ITN | CER | Latency (s) | RTF | errors |
| --- | --- | --- | --- | --- | --- | --- | --- |
| local-faster-whisper | 3 | 98.9% | 98.9% | 98.6% | 40.33 | 2.09× | 0 |

## recorded subset (full-sentence recordings — the meaningful accuracy signal)

| Provider | n | WER | WER-ITN | Latency (s) | RTF |
| --- | --- | --- | --- | --- | --- |
| local-faster-whisper | 3 | 98.9% | 98.9% | 40.33 | 2.09× |

## Per language

| Provider | Language | n | WER | WER-ITN | CER |
| --- | --- | --- | --- | --- | --- |
| local-faster-whisper | bn | 3 | 98.9% | 98.9% | 98.6% |

## Capture pipeline (replay through the server-side path)

- recordings: 3, total audio 56.6s
- frame-size anomalies (gaps): 0
- worst frame-interval p95: 55.0 ms, max: 182.7 ms (nominal 20 ms)

## Notes

- Raw WER penalizes inverse-text-normalization style: the number-dictation reference spells numbers out ("twenty-three point five") while some providers emit digits ("23.5"). WER-ITN normalizes digits to words on both sides; the residual gap there is genuine acoustic ambiguity (e.g. "230" vs "two thirty").
- Provider errors are recorded per recording above; a failed credential disables that lane, not the pipeline.
- VOA samples are 1–3 s single terms: accent smoke tests, not statistically meaningful WER samples — one wrong word swings them 50–100%.

## Per recording

| Recording | Lang | Seconds | Provider | WER | WER-ITN | CER | Latency (s) | RTF |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 98500edf | bn | 22.0 | local-faster-whisper | 96.8% | 96.8% | 95.9% | 59.24 | 2.69× |
| bfdcafcd | bn | 17.1 | local-faster-whisper | 100.0% | 100.0% | 100.0% | 38.81 | 2.27× |
| efc136c7 | bn | 17.4 | local-faster-whisper | 100.0% | 100.0% | 100.0% | 22.94 | 1.32× |

Full transcripts and segment timings: `benchmark-bn-2026-12-06T23-05-40-003Z.json`.
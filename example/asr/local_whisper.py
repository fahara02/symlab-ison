import argparse
import json
import os
import sys
import time
import wave

# CTranslate2's CUDA lane delay-loads cuBLAS/cuDNN. The pip NVIDIA wheels ship
# those DLLs under site-packages/nvidia/*/bin, which is not on the DLL search
# path by default — prepend them to PATH (CT2's loader uses the classic
# LoadLibrary search; os.add_dll_directory alone is not honored).
if sys.platform == "win32":
    import site
    for sp in site.getsitepackages():
        nvidia = os.path.join(sp, "nvidia")
        if os.path.isdir(nvidia):
            for sub in os.listdir(nvidia):
                bin_dir = os.path.join(nvidia, sub, "bin")
                if os.path.isdir(bin_dir):
                    os.environ["PATH"] = bin_dir + os.pathsep + os.environ.get("PATH", "")
                    os.add_dll_directory(bin_dir)

import numpy as np
from faster_whisper import WhisperModel


def load_wav(path):
    """Decode 16 kHz mono PCM16 WAV with the stdlib. Passing the array directly
    avoids faster-whisper's PyAV decode path (av>=19 dropped metadata_errors)."""
    with wave.open(path, "rb") as wav:
        if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or wav.getframerate() != 16000:
            raise ValueError("Expected 16 kHz mono PCM16 WAV")
        pcm = wav.readframes(wav.getnframes())
    return np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0


def run_transcribe(model, audio, language):
    # condition_on_previous_text=False prevents repetition/hallucination loops on
    # difficult audio (observed: Bengali clip looped for 97 s with it enabled).
    segments, info = model.transcribe(
        audio, language=language, beam_size=5, vad_filter=True,
        condition_on_previous_text=False,
    )
    parts, segs = [], []
    for segment in segments:
        parts.append(segment.text)
        segs.append({"start": round(segment.start, 3), "end": round(segment.end, 3), "text": segment.text.strip()})
    return parts, segs, info


def main():
    # Windows consoles default to cp1252; Bengali transcripts need UTF-8 stdout.
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Local faster-whisper ASR for the Ison example pipeline")
    parser.add_argument("wav", help="16 kHz mono PCM16 WAV path")
    parser.add_argument("--model", default="base", help="faster-whisper model size or path (default: base, Hermes' default)")
    parser.add_argument("--language", default=None, help="force language (default: auto-detect)")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--compute", default="int8")
    parser.add_argument("--threads", type=int, default=4, help="CPU threads (0 = library default; bounded to limit MKL scratch memory)")
    args = parser.parse_args()

    audio = load_wav(args.wav)
    t0 = time.perf_counter()
    threads = args.threads
    try:
        model = WhisperModel(args.model, device=args.device, compute_type=args.compute, cpu_threads=threads)
    except RuntimeError as error:
        # MKL can fail to allocate even at load under system memory pressure.
        if "mkl_malloc" not in str(error) or threads == 1:
            raise
        threads = 1
        model = WhisperModel(args.model, device=args.device, compute_type=args.compute, cpu_threads=threads)
    t1 = time.perf_counter()
    try:
        parts, segs, info = run_transcribe(model, audio, args.language)
    except RuntimeError as error:
        # MKL scratch allocation can fail under system memory pressure on long
        # fallback generations. Retry once single-threaded (bounded scratch).
        if "mkl_malloc" not in str(error) or threads == 1:
            raise
        del model
        threads = 1
        model = WhisperModel(args.model, device=args.device, compute_type=args.compute, cpu_threads=threads)
        parts, segs, info = run_transcribe(model, audio, args.language)
    t2 = time.perf_counter()

    json.dump({
        "provider": "local-faster-whisper",
        "model": args.model,
        "text": "".join(parts).strip(),
        "language": info.language,
        "languageProbability": round(info.language_probability, 4),
        "audioSeconds": round(info.duration, 3),
        "loadSeconds": round(t1 - t0, 3),
        "transcribeSeconds": round(t2 - t1, 3),
        "totalSeconds": round(t2 - t0, 3),
        "segments": segs,
    }, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()

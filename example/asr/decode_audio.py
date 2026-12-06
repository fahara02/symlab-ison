"""Decode any audio file to 16 kHz mono PCM16 WAV using PyAV (no ffmpeg binary needed)."""
import argparse
import wave

import av
import numpy as np


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("input")
    parser.add_argument("output")
    args = parser.parse_args()

    chunks = []
    with av.open(args.input) as container:
        stream = container.streams.audio[0]
        resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
        for frame in container.decode(stream):
            for resampled in resampler.resample(frame):
                chunks.append(resampled.to_ndarray().tobytes())
        for resampled in resampler.resample(None):  # flush
            chunks.append(resampled.to_ndarray().tobytes())
    pcm = b"".join(chunks)
    with wave.open(args.output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(pcm)
    print(f"{len(pcm) / 2 / 16000:.3f}s -> {args.output}")


if __name__ == "__main__":
    main()

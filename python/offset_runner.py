"""Estimate the global timing offset between a user-supplied karaoke track
and the original song audio.

We compute amplitude envelopes (downsampled RMS) for both files and run a
scipy.signal.correlate to find the lag that best aligns them.

Output (one JSON line):
  {"type":"done","offsetMs":<int>,"confidence":<0..1>}
A *positive* offsetMs means the karaoke track is delayed relative to the
original (i.e. add offsetMs to alignment timecodes when playing the karaoke).
"""
from __future__ import annotations

import argparse
import json
import sys

import numpy as np


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def load_envelope(path: str, sr: int = 4000, hop: int = 200) -> np.ndarray:
    """Load mono audio and return an RMS envelope sampled at sr/hop Hz."""
    import librosa  # heavy import; do it lazily

    y, _ = librosa.load(path, sr=sr, mono=True)
    if y.size == 0:
        return np.zeros(0, dtype=np.float32)
    n = (len(y) // hop) * hop
    if n == 0:
        return np.zeros(0, dtype=np.float32)
    frames = y[:n].reshape(-1, hop)
    env = np.sqrt((frames.astype(np.float32) ** 2).mean(axis=1))
    env = env - env.mean()
    return env


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--original", required=True)
    ap.add_argument("--karaoke", required=True)
    ap.add_argument("--max-offset-ms", type=int, default=4000)
    args = ap.parse_args()

    try:
        emit({"type": "progress", "percent": 10, "message": "loading audio"})
        sr = 4000
        hop = 200
        env_a = load_envelope(args.original, sr=sr, hop=hop)
        env_b = load_envelope(args.karaoke, sr=sr, hop=hop)
        if env_a.size == 0 or env_b.size == 0:
            raise RuntimeError("one of the audio files is empty or unreadable")

        emit({"type": "progress", "percent": 60, "message": "cross-correlating"})
        from scipy.signal import correlate

        # Limit envelope length so correlation isn't O(N^2) huge.
        max_len = sr // hop * 90  # 90 seconds of envelope
        a = env_a[:max_len]
        b = env_b[:max_len]
        corr = correlate(a, b, mode="full")
        lags = np.arange(-len(b) + 1, len(a))
        # Restrict to plausible lag window (env hop = hop/sr = 50ms per sample at sr=4k/hop=200).
        ms_per_sample = (hop / sr) * 1000
        max_samples = int(args.max_offset_ms / ms_per_sample)
        mid = np.argmax(np.abs(lags) <= max_samples)
        end = mid + np.sum(np.abs(lags) <= max_samples)
        sub = corr[mid:end]
        sub_lags = lags[mid:end]
        peak_idx = int(np.argmax(sub))
        peak_val = float(sub[peak_idx])
        denom = float(np.sqrt((a**2).sum() * (b**2).sum())) or 1.0
        confidence = max(0.0, min(1.0, peak_val / denom))
        offset_samples = int(sub_lags[peak_idx])
        offset_ms = int(round(offset_samples * ms_per_sample))

        emit({"type": "progress", "percent": 100, "message": "done"})
        emit({"type": "done", "offsetMs": offset_ms, "confidence": confidence})
        return 0
    except Exception as exc:
        emit({"type": "error", "message": str(exc)})
        return 1


if __name__ == "__main__":
    sys.exit(main())

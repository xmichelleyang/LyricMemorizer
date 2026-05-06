"""Demucs sidecar runner.

Separates vocals from a song and writes the instrumental mix to --output.
Emits JSON-lines progress to stdout for the Electron main process to consume.

Protocol:
  {"type":"progress","percent":<0..100>,"message":"..."}
  {"type":"done","outputPath":"..."}
  {"type":"error","message":"..."}
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
from pathlib import Path


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--output", required=True)
    ap.add_argument("--model", default="htdemucs")
    args = ap.parse_args()

    try:
        emit({"type": "progress", "percent": 1, "message": "loading demucs"})
        # Lazy imports so startup errors are reportable.
        import torch  # noqa: F401  (ensures torch is installed)
        import numpy as np
        import soundfile as sf
        from demucs.apply import apply_model
        from demucs.audio import AudioFile
        from demucs.pretrained import get_model
    except Exception as exc:  # pragma: no cover - environment-specific
        emit({"type": "error", "message": f"failed to import demucs: {exc}"})
        return 2

    try:
        model = get_model(args.model)
        model.cpu()
        model.eval()
        emit({"type": "progress", "percent": 10, "message": "model loaded"})

        wav = AudioFile(args.input).read(streams=0, samplerate=model.samplerate, channels=model.audio_channels)
        ref = wav.mean(0)
        wav = (wav - ref.mean()) / ref.std()
        wav = wav.unsqueeze(0)

        emit({"type": "progress", "percent": 25, "message": "separating sources"})
        sources = apply_model(model, wav, split=True, overlap=0.25, progress=False)[0]
        sources = sources * ref.std() + ref.mean()

        # `model.sources` is something like ["drums","bass","other","vocals"].
        # Sum non-vocal stems for the instrumental; keep the vocals stem
        # so we can use it as the alignment audio (true silence during
        # instrumental intros, which aeneas's head-detect handles cleanly).
        names = list(model.sources)
        instrumental = None
        vocals = None
        for i, name in enumerate(names):
            if name == "vocals":
                vocals = sources[i]
                continue
            instrumental = sources[i] if instrumental is None else instrumental + sources[i]
        if instrumental is None:
            raise RuntimeError("model produced no non-vocal stems")

        emit({"type": "progress", "percent": 90, "message": "writing instrumental"})
        out_path = Path(args.output)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        # Write directly with soundfile to avoid torchaudio's newer
        # `save_with_torchcodec` path that requires FFmpeg shared DLLs.
        # demucs returns shape (channels, samples) as a torch tensor.
        audio_np = instrumental.detach().cpu().numpy().T  # (samples, channels)
        sf.write(str(out_path), audio_np.astype(np.float32), int(model.samplerate))

        vocals_path: Path | None = None
        if vocals is not None:
            vocals_path = out_path.parent / "vocals.wav"
            vocals_np = vocals.detach().cpu().numpy().T
            sf.write(str(vocals_path), vocals_np.astype(np.float32), int(model.samplerate))

        emit({"type": "progress", "percent": 100, "message": "done"})
        emit(
            {
                "type": "done",
                "outputPath": str(out_path),
                "vocalsPath": str(vocals_path) if vocals_path else None,
            }
        )
        return 0
    except Exception as exc:
        emit({"type": "error", "message": str(exc)})
        return 1


if __name__ == "__main__":
    sys.exit(main())

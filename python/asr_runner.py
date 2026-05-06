"""
Vosk ASR sidecar for Lyric Memorizer's CLI practice mode.

Reads 16 kHz mono signed-16-bit-LE PCM from stdin (chunks of any size).
Emits JSONL on stdout, one event per line:

    {"ready": true}
    {"word": "hello", "startMs": 1234, "endMs": 1450}
    {"info": "..."}                  # diagnostic, ignored by the consumer
    {"error": "..."}

If the Vosk model is missing under ~/.lyric-memorizer/vosk-model-small-en-us-0.15
this script downloads + unzips it from the official URL on first run.
Progress messages are printed to stderr (so they don't pollute the JSONL stream).
"""

from __future__ import annotations

import io
import json
import os
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path

MODEL_NAME = "vosk-model-small-en-us-0.15"
MODEL_URL = f"https://alphacephei.com/vosk/models/{MODEL_NAME}.zip"


def model_root() -> Path:
    return Path.home() / ".lyric-memorizer" / MODEL_NAME


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def ensure_model() -> Path:
    root = model_root()
    if root.exists() and (root / "conf").exists():
        return root
    log(f"[asr] Vosk model not found, downloading {MODEL_URL} ...")
    parent = root.parent
    parent.mkdir(parents=True, exist_ok=True)
    tmp_zip = parent / f"{MODEL_NAME}.zip.part"
    if tmp_zip.exists():
        tmp_zip.unlink()
    with urllib.request.urlopen(MODEL_URL) as resp, open(tmp_zip, "wb") as out:
        total = int(resp.headers.get("Content-Length", "0") or 0)
        read = 0
        last_pct = -1
        while True:
            chunk = resp.read(64 * 1024)
            if not chunk:
                break
            out.write(chunk)
            read += len(chunk)
            if total:
                pct = int(read * 100 / total)
                if pct != last_pct and pct % 5 == 0:
                    log(f"[asr] download {pct}%")
                    last_pct = pct
    log("[asr] unzipping...")
    with zipfile.ZipFile(tmp_zip) as zf:
        zf.extractall(parent)
    tmp_zip.unlink(missing_ok=True)
    if not (root / "conf").exists():
        # Some mirrors nest the model differently; try to find it.
        for child in parent.iterdir():
            if child.is_dir() and (child / "conf").exists() and child != root:
                if root.exists():
                    shutil.rmtree(root)
                child.rename(root)
                break
    log(f"[asr] model ready at {root}")
    return root


def main() -> int:
    try:
        from vosk import KaldiRecognizer, Model, SetLogLevel
    except Exception as e:  # noqa: BLE001
        emit({"error": f"failed to import vosk: {e}. pip install vosk"})
        return 2

    SetLogLevel(-1)
    try:
        root = ensure_model()
    except Exception as e:  # noqa: BLE001
        emit({"error": f"failed to obtain vosk model: {e}"})
        return 3

    try:
        model = Model(str(root))
    except Exception as e:  # noqa: BLE001
        emit({"error": f"failed to load vosk model: {e}"})
        return 4

    rec = KaldiRecognizer(model, 16000)
    rec.SetWords(True)
    emit({"ready": True})

    stream = sys.stdin.buffer
    chunk = 4000  # ~125 ms at 16 kHz mono s16le
    while True:
        data = stream.read(chunk)
        if not data:
            break
        if rec.AcceptWaveform(data):
            try:
                res = json.loads(rec.Result())
            except Exception:  # noqa: BLE001
                continue
            for w in res.get("result", []) or []:
                emit({
                    "word": w.get("word", ""),
                    "startMs": int(round(float(w.get("start", 0.0)) * 1000)),
                    "endMs": int(round(float(w.get("end", 0.0)) * 1000)),
                })
    # Flush final hypothesis.
    try:
        res = json.loads(rec.FinalResult())
        for w in res.get("result", []) or []:
            emit({
                "word": w.get("word", ""),
                "startMs": int(round(float(w.get("start", 0.0)) * 1000)),
                "endMs": int(round(float(w.get("end", 0.0)) * 1000)),
            })
    except Exception:  # noqa: BLE001
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())

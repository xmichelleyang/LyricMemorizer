"""Forced alignment sidecar using aeneas.

aeneas natively aligns at the *fragment* level (a fragment = one line of text).
We pass each line as a fragment, get a (start, end) per line, then distribute
the line's duration across its words proportional to character count to
approximate per-word timecodes. This is good enough for triggering green/red
flashes within a few hundred ms.

Protocol:
  {"type":"progress","percent":N,"message":"..."}
  {"type":"done","words":[{"word":"hi","startMs":0,"endMs":120,"lineIdx":0}, ...]}
  {"type":"error","message":"..."}
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
from pathlib import Path
from typing import List


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


WORD_RE = re.compile(r"[A-Za-z0-9']+")


def tokenize_line(line: str) -> List[str]:
    return WORD_RE.findall(line)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", required=True)
    ap.add_argument("--lyrics", required=True)
    ap.add_argument("--language", default="eng")
    args = ap.parse_args()

    try:
        emit({"type": "progress", "percent": 5, "message": "loading aeneas"})
        from aeneas.executetask import ExecuteTask
        from aeneas.task import Task
        from aeneas.runtimeconfiguration import RuntimeConfiguration
    except Exception as exc:  # pragma: no cover
        emit({"type": "error", "message": f"failed to import aeneas: {exc}"})
        return 2

    try:
        lyrics_path = Path(args.lyrics)
        raw_lines = [ln.rstrip() for ln in lyrics_path.read_text(encoding="utf-8").splitlines()]
        lines = [ln for ln in raw_lines if ln.strip()]
        if not lines:
            raise RuntimeError("lyrics file is empty")

        # aeneas wants a plain text file, one fragment per line.
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, encoding="utf-8") as tf:
            tf.write("\n".join(lines))
            text_path = tf.name

        config = (
            f"task_language={args.language}|"
            "is_text_type=plain|"
            "os_task_file_format=json|"
            # Auto-detect leading/trailing silence so the first lyric line
            # doesn't get squashed into the intro. Bounds are generous
            # (30s) but realistic for songs with long intros/outros.
            "is_audio_file_detect_head_min=0.0|"
            "is_audio_file_detect_head_max=30.0|"
            "is_audio_file_detect_tail_min=0.0|"
            "is_audio_file_detect_tail_max=30.0"
        )
        task = Task(config_string=config)
        task.audio_file_path_absolute = str(Path(args.audio).resolve())
        task.text_file_path_absolute = str(Path(text_path).resolve())

        # Use espeak-ng (the modern fork) via subprocess. On Windows we point
        # at the installed binary explicitly because the eSpeak NG installer
        # doesn't always prepend itself to PATH for child processes.
        rconf_parts = ["tts=espeak-ng"]
        tts_path = os.environ.get("AENEAS_TTS_PATH")
        if not tts_path:
            for cand in (
                r"C:\Program Files\eSpeak NG\espeak-ng.exe",
                r"C:\Program Files (x86)\eSpeak NG\espeak-ng.exe",
            ):
                if Path(cand).exists():
                    tts_path = cand
                    break
        if tts_path:
            rconf_parts.append(f"tts_path={tts_path}")
        rconf = RuntimeConfiguration("|".join(rconf_parts))

        emit({"type": "progress", "percent": 30, "message": "running alignment"})
        ExecuteTask(task, rconf=rconf).execute()
        emit({"type": "progress", "percent": 80, "message": "post-processing"})

        words = []
        for line_idx, fragment in enumerate(task.sync_map.fragments):
            line_text = lines[line_idx] if line_idx < len(lines) else fragment.text
            toks = tokenize_line(line_text)
            if not toks:
                continue
            start_ms = int(float(fragment.begin) * 1000)
            end_ms = int(float(fragment.end) * 1000)
            duration = max(end_ms - start_ms, len(toks))
            char_total = sum(len(t) for t in toks)
            cursor = start_ms
            for tok in toks:
                share = (len(tok) / char_total) if char_total else 1 / len(toks)
                w_dur = max(int(duration * share), 60)
                w_start = cursor
                w_end = min(cursor + w_dur, end_ms)
                cursor = w_end
                words.append(
                    {
                        "word": tok.lower(),
                        "startMs": w_start,
                        "endMs": w_end,
                        "lineIdx": line_idx,
                    }
                )

        emit({"type": "progress", "percent": 100, "message": "done"})
        emit({"type": "done", "words": words})
        return 0
    except Exception as exc:
        emit({"type": "error", "message": str(exc)})
        return 1


if __name__ == "__main__":
    sys.exit(main())

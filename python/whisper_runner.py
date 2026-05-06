"""
faster-whisper ASR sidecar for Lyric Memorizer.

Drop-in replacement for ``asr_runner.py`` (Vosk):

* Reads 16 kHz mono signed-16-bit-LE PCM from stdin.
* Emits JSONL on stdout, one event per line:

    {"ready": true}
    {"reset": true}                       # ack of a control:reset
    {"word": "hello", "startMs": 1234, "endMs": 1450}
    {"info": "..."}                       # diagnostic, ignored by consumers
    {"error": "..."}

Why a separate runner from Vosk: faster-whisper is **not streaming**, so we
buffer audio into rolling windows (default 2.5 s window, 1.0 s step), gate
each window with a simple energy threshold, and run Whisper on the window
with ``word_timestamps=True``. Per-word timestamps come back chunk-relative;
we translate them to stream-absolute ms using the chunk's
``chunk_start_sample`` (NOT total samples received — overlapping windows
must point to their actual first sample).

The recognizer's stream clock can be reset by sending a single-line JSON
control message on stdin terminated by ``\\n``::

    {"control": "reset"}
    {"control": "reset", "initialPrompt": "<song lyrics>"}

The reset (a) zeros the stream clock, (b) drains all buffered audio (the
StdinReader's input ring, the main loop's pending bytes, and the dedupe
queue), (c) optionally swaps the runtime ``initial_prompt`` used to bias
decoding, and (d) emits ``{"reset": true}`` once cleanup is fully done so
the caller can wait for the ack before pushing fresh PCM (eliminates
cross-song audio contamination).

CLI flags:

    --model        tiny.en | base.en | small.en | medium.en (default base.en)
    --compute      int8 | int8_float16 | float16 | float32  (default int8)
    --window-ms    rolling window size in ms (default 2500)
    --step-ms      hop size between windows in ms (default 1000)
    --rms-gate     skip windows below this RMS [0..1] (default 0.01)
    --model-dir    override download_root
                   (default ~/.lyric-memorizer/whisper-models)

Note: ``--initial-prompt`` is NOT a CLI flag. It is set per-song via the
control protocol so the sidecar can stay warm across songs without
respawning when a new lyric prompt is needed.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import threading
from collections import deque
from pathlib import Path

import numpy as np

SAMPLE_RATE = 16000
BYTES_PER_SAMPLE = 2  # s16le mono


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def default_model_dir() -> Path:
    return Path.home() / ".lyric-memorizer" / "whisper-models"


_WORD_RE = re.compile(r"[A-Za-z']+")


def normalize_token(s: str) -> str:
    s = s.strip().lower()
    m = _WORD_RE.search(s)
    return m.group(0) if m else ""


class StdinReader(threading.Thread):
    """
    Reads PCM bytes (and inline JSON control messages) from stdin into a
    bounded ring buffer.

    Control messages are single-line JSON objects ending in ``\\n``. We
    detect them by checking whether a fresh read starts with ``{`` and
    contains a newline before any non-printable byte. Any bytes that aren't
    valid JSON are treated as audio. Callers must send control messages
    **as a separate write** that does not straddle PCM bytes (which is true
    of the Electron and CLI bridges).

    Resets are routed through a thread-safe queue of pending control payloads
    so the main loop can apply them in order — including any per-song
    ``initialPrompt`` carried alongside the reset.
    """

    def __init__(self, max_buffer_seconds: float = 30.0) -> None:
        super().__init__(daemon=True)
        self.max_bytes = int(max_buffer_seconds * SAMPLE_RATE * BYTES_PER_SAMPLE)
        self._buf = bytearray()
        self._lock = threading.Lock()
        self._closed = False
        self._pending_controls: deque[dict] = deque()
        self._controls_lock = threading.Lock()
        self.data_available = threading.Event()
        self.control_available = threading.Event()

    def run(self) -> None:
        stream = sys.stdin.buffer
        leftover = b""
        while True:
            # read1() returns as soon as ANY bytes are available (up to
            # 4096), so small control messages don't get stuck waiting
            # for a full buffer's worth of audio. Plain read(4096)
            # blocks until 4096 bytes OR EOF, which would hang the
            # reset-ack handshake when the caller sends only a JSON
            # line and waits for the ack before streaming PCM.
            chunk = stream.read1(4096)
            if not chunk:
                self._closed = True
                self.data_available.set()
                self.control_available.set()
                return
            data = leftover + chunk
            leftover = b""
            # Try to peel off JSON control messages from the front.
            while data and data[:1] == b"{":
                nl = data.find(b"\n")
                if nl < 0:
                    leftover = data
                    data = b""
                    break
                line = data[:nl].decode("utf-8", errors="replace")
                try:
                    msg = json.loads(line)
                except Exception:  # noqa: BLE001
                    # Not JSON; treat as audio after all.
                    break
                if isinstance(msg, dict) and msg.get("control"):
                    with self._controls_lock:
                        self._pending_controls.append(msg)
                    self.control_available.set()
                else:
                    log(f"[whisper] unknown control message: {msg}")
                data = data[nl + 1 :]
            if not data:
                continue
            with self._lock:
                self._buf.extend(data)
                if len(self._buf) > self.max_bytes:
                    drop = len(self._buf) - self.max_bytes
                    del self._buf[:drop]
            self.data_available.set()

    def take(self) -> bytes:
        """Atomically swap the buffer out and return its contents."""
        with self._lock:
            out = bytes(self._buf)
            self._buf.clear()
        self.data_available.clear()
        return out

    def clear_audio(self) -> None:
        """Drop all buffered audio. Called as part of reset cleanup so
        pre-reset PCM that already reached our ring buffer doesn't leak
        into the post-reset stream."""
        with self._lock:
            self._buf.clear()
        self.data_available.clear()

    def pop_control(self) -> dict | None:
        with self._controls_lock:
            if not self._pending_controls:
                self.control_available.clear()
                return None
            msg = self._pending_controls.popleft()
            if not self._pending_controls:
                self.control_available.clear()
            return msg

    def closed(self) -> bool:
        return self._closed and not self._buf


class StreamClock:
    """Tracks how many PCM samples have been consumed (not just received)."""

    def __init__(self) -> None:
        self.total_samples = 0

    def add_samples(self, n: int) -> None:
        self.total_samples += n

    def reset(self) -> None:
        self.total_samples = 0


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser()
    p.add_argument("--model", default="base.en")
    p.add_argument("--compute", default="int8")
    p.add_argument("--window-ms", type=int, default=2500)
    p.add_argument("--step-ms", type=int, default=1000)
    p.add_argument("--rms-gate", type=float, default=0.002)
    p.add_argument(
        "--vad",
        action="store_true",
        help="Enable Silero VAD pre-filter. Off by default — Silero is "
        "trained on speech and routinely drops sustained singing as "
        "non-speech, which is fatal for a karaoke recognizer.",
    )
    p.add_argument("--model-dir", default="")
    return p.parse_args()


def load_model(model_name: str, compute: str, model_dir: Path):
    """Load a faster-whisper model, preferring local files only.

    On a clean install we hit the network once. On every subsequent launch
    the local snapshot is used directly — no HuggingFace Hub etag round
    trip — so the recognizer becomes ready in <1s instead of 3–5s.

    We catch only narrow cache-miss exception types here so corrupt-cache,
    invalid-compute, or permission errors fail fast with a clear message
    instead of being silently masked by an automatic re-download.
    """
    from faster_whisper import WhisperModel

    cache_miss_excs: tuple[type[BaseException], ...]
    try:
        from huggingface_hub.errors import LocalEntryNotFoundError

        cache_miss_excs = (LocalEntryNotFoundError, FileNotFoundError, OSError)
    except Exception:  # noqa: BLE001
        cache_miss_excs = (FileNotFoundError, OSError)

    try:
        return WhisperModel(
            model_name,
            device="cpu",
            compute_type=compute,
            download_root=str(model_dir),
            local_files_only=True,
        )
    except cache_miss_excs as e:
        log(f"[whisper] local-only load missed ({e!s}); falling back to network")
        return WhisperModel(
            model_name,
            device="cpu",
            compute_type=compute,
            download_root=str(model_dir),
            local_files_only=False,
        )


def main() -> int:
    args = parse_args()

    try:
        # Imported lazily so we can route the import error through emit().
        import faster_whisper  # noqa: F401
    except Exception as e:  # noqa: BLE001
        emit({"error": f"failed to import faster_whisper: {e}. pip install faster-whisper"})
        return 2

    model_dir = Path(args.model_dir) if args.model_dir else default_model_dir()
    model_dir.mkdir(parents=True, exist_ok=True)
    log(f"[whisper] loading model {args.model} ({args.compute}) from {model_dir}")
    try:
        model = load_model(args.model, args.compute, model_dir)
    except Exception as e:  # noqa: BLE001
        emit({"error": f"failed to load whisper model: {e}"})
        return 4

    window_samples = int(SAMPLE_RATE * args.window_ms / 1000)
    step_samples = int(SAMPLE_RATE * args.step_ms / 1000)
    if step_samples <= 0 or step_samples > window_samples:
        step_samples = window_samples
    log(f"[whisper] window={args.window_ms}ms step={args.step_ms}ms gate_rms={args.rms_gate}")

    reader = StdinReader()
    reader.start()
    clock = StreamClock()

    pending = bytearray()
    pending_anchor_sample = 0

    # Mutable; updated by control:reset { initialPrompt: ... } per-song.
    initial_prompt: str | None = None

    emitted: deque[tuple[int, int, str]] = deque(maxlen=128)

    def already_emitted(start_ms: int, end_ms: int, norm: str) -> bool:
        if not norm:
            return False
        center = (start_ms + end_ms) / 2
        for s, e, w in emitted:
            if w != norm:
                continue
            prev_center = (s + e) / 2
            if abs(prev_center - center) <= 400:
                return True
        return False

    emit({"ready": True})

    # Periodic stderr stats so silent failures are diagnosable.
    import time as _time
    stats = {
        "windows": 0,
        "transcribed": 0,
        "gated": 0,
        "words": 0,
        "max_rms": 0.0,
        "last_log": _time.monotonic(),
    }

    def maybe_log_stats(force: bool = False) -> None:
        now = _time.monotonic()
        if not force and now - stats["last_log"] < 3.0:
            return
        if not force and stats["windows"] == 0:
            return
        log(
            f"[whisper] last {now - stats['last_log']:.1f}s: "
            f"{stats['windows']} windows, {stats['transcribed']} transcribed, "
            f"{stats['gated']} gated, {stats['words']} words, "
            f"max_rms={stats['max_rms']:.4f} (gate={args.rms_gate})"
        )
        stats["last_log"] = now
        stats["windows"] = 0
        stats["transcribed"] = 0
        stats["gated"] = 0
        stats["words"] = 0
        stats["max_rms"] = 0.0

    def apply_control(msg: dict) -> None:
        nonlocal pending, pending_anchor_sample, initial_prompt
        ctrl = msg.get("control")
        if ctrl != "reset":
            log(f"[whisper] unsupported control: {msg}")
            return
        # Drain ALL buffers so pre-reset PCM cannot bleed into the new song.
        reader.clear_audio()
        pending = bytearray()
        pending_anchor_sample = 0
        clock.reset()
        emitted.clear()
        if "initialPrompt" in msg:
            ip = msg.get("initialPrompt")
            if isinstance(ip, str) and ip.strip():
                initial_prompt = ip.strip()
                log(f"[whisper] reset; new initial_prompt set ({len(initial_prompt)} chars)")
            else:
                initial_prompt = None
                log("[whisper] reset; initial_prompt cleared")
        else:
            log("[whisper] reset; initial_prompt unchanged")
        # Ack so the caller can safely begin streaming new PCM.
        emit({"reset": True})

    def drain_controls() -> None:
        while True:
            msg = reader.pop_control()
            if msg is None:
                return
            apply_control(msg)

    def transcribe_window(samples_int16: np.ndarray, chunk_start_sample: int) -> None:
        if samples_int16.size == 0:
            return
        f32 = samples_int16.astype(np.float32) / 32768.0
        rms = float(np.sqrt(np.mean(f32 * f32))) if f32.size else 0.0
        stats["windows"] += 1
        if rms > stats["max_rms"]:
            stats["max_rms"] = rms
        if rms < args.rms_gate:
            stats["gated"] += 1
            return
        stats["transcribed"] += 1
        chunk_offset_ms = int(round(chunk_start_sample * 1000.0 / SAMPLE_RATE))
        try:
            transcribe_kwargs = dict(
                language="en",
                beam_size=1,
                word_timestamps=True,
                condition_on_previous_text=False,
                initial_prompt=initial_prompt,
            )
            if args.vad:
                transcribe_kwargs["vad_filter"] = True
                transcribe_kwargs["vad_parameters"] = {"min_silence_duration_ms": 250}
            segments, _info = model.transcribe(f32, **transcribe_kwargs)
        except Exception as e:  # noqa: BLE001
            emit({"error": f"whisper transcribe failed: {e}"})
            return
        raw_texts: list[str] = []
        emitted_this_window: list[str] = []
        for seg in segments:
            seg_text = (getattr(seg, "text", "") or "").strip()
            if seg_text:
                raw_texts.append(seg_text)
            no_speech = float(getattr(seg, "no_speech_prob", 0.0) or 0.0)
            avg_logprob = float(getattr(seg, "avg_logprob", 0.0) or 0.0)
            # Looser than the speech defaults — sung words confuse Whisper's
            # speech/no-speech and avg-logprob heads, so we keep almost
            # everything and let the lyric matcher do the filtering.
            if no_speech > 0.85:
                continue
            if avg_logprob < -1.5:
                continue
            words = getattr(seg, "words", None) or []
            for w in words:
                raw = (w.word or "").strip()
                norm = normalize_token(raw)
                if not norm:
                    continue
                start_ms = int(round((w.start or 0.0) * 1000.0)) + chunk_offset_ms
                end_ms = int(round((w.end or 0.0) * 1000.0)) + chunk_offset_ms
                if end_ms <= start_ms:
                    end_ms = start_ms + 50
                if already_emitted(start_ms, end_ms, norm):
                    continue
                wprob = getattr(w, "probability", None)
                if wprob is not None and float(wprob) < 0.2:
                    continue
                emitted.append((start_ms, end_ms, norm))
                emitted_this_window.append(norm)
                stats["words"] += 1
                emit({"word": norm, "startMs": start_ms, "endMs": end_ms})
        if raw_texts:
            log(f"[whisper-raw] {' '.join(raw_texts)}")
        if emitted_this_window:
            log(f"[transcribed] {' '.join(emitted_this_window)}")

    try:
        while True:
            drain_controls()
            woke = (
                reader.data_available.wait(timeout=0.1)
                or reader.control_available.is_set()
            )
            if not woke:
                if reader.closed():
                    break
                continue
            drain_controls()
            audio_bytes = reader.take()
            if audio_bytes:
                pending.extend(audio_bytes)
                clock.add_samples(len(audio_bytes) // BYTES_PER_SAMPLE)
            while True:
                pending_samples = len(pending) // BYTES_PER_SAMPLE
                if pending_samples < window_samples:
                    break
                window_bytes = bytes(pending[: window_samples * BYTES_PER_SAMPLE])
                samples = np.frombuffer(window_bytes, dtype=np.int16)
                transcribe_window(samples, pending_anchor_sample)
                advance = step_samples * BYTES_PER_SAMPLE
                del pending[:advance]
                pending_anchor_sample += step_samples
            maybe_log_stats()
            if reader.closed():
                break
        # Final flush for short trailing utterances.
        if len(pending) >= int(0.5 * SAMPLE_RATE) * BYTES_PER_SAMPLE:
            samples = np.frombuffer(bytes(pending), dtype=np.int16)
            transcribe_window(samples, pending_anchor_sample)
        maybe_log_stats(force=True)
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())

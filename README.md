# Lyric Memorizer

A desktop app to help you memorize song lyrics by singing along to an instrumental track. The app listens to your microphone and flashes the screen green when you're singing the right word at the right time, red otherwise. Mistakes are logged to a side panel and exported to a file.

## Stack

- Electron + TypeScript + React (Vite)
- Python sidecars: Demucs (vocal removal) + aeneas (forced alignment)
- Vosk for real-time word-level speech recognition of **spoken** practice runs
- faster-whisper (Whisper) for word-level recognition of **sung** practice runs (default)

## Quick start (dev)

### 1. Install system dependencies

- **Python 3.12** (3.13 won't work because `aeneas` needs `numpy.distutils`,
  which numpy dropped on Python 3.12+ — we work around it but still need
  3.12 specifically).
- **ffmpeg** on your PATH.
- **eSpeak NG** (used by aeneas for forced alignment):
  ```powershell
  winget install eSpeak-NG.eSpeak-NG
  ```
  Default install location `C:\Program Files\eSpeak NG\` is auto-detected
  by the Electron sidecars; no PATH change needed.
- **Microsoft C++ Build Tools** if `aeneas` fails to compile its C
  extensions during setup.

### 2. Install JS deps and Python sidecars

```powershell
npm install
# One-shot Python venv setup (creates python\.venv with torch, demucs, aeneas):
powershell -ExecutionPolicy Bypass -File scripts\setup-python.ps1
```

### 3. Activating the Python venv manually (optional)

The Electron app auto-detects and uses `python\.venv` for all Python sidecars, but if you need to run Python scripts directly or install additional packages, activate the venv:

```powershell
python\.venv\Scripts\activate
```

Or use the Python executable directly without activating:

```powershell
python\.venv\Scripts\python.exe <script.py>
```

### 4. Run

```powershell
# Renderer dev server (hot reload):
npm run dev
# In another terminal, after `npm run build:electron`:
npm run dev:electron
```

Production build:

```powershell
npm run build
npm start
```

### 5. Allow microphone access (Windows)

The Record button uses `getUserMedia` to listen to your singing. If clicking
Record shows `microphone: NotAllowedError` or `The user aborted a request`,
toggle the OS-level setting:

1. Open **Settings → Privacy & security → Microphone**.
2. Turn ON **"Microphone access"**.
3. Turn ON **"Let desktop apps access your microphone"**.

Then click **Settings → Test mic** in the app to confirm capture works
before hitting Record.

## Project layout

```
electron/           # Electron main + preload (Node side)
src/                # React renderer (UI + audio + matching)
shared/             # Types shared between main + renderer
python/             # Python sidecar scripts (demucs, aeneas)
```

## Status

Working scaffold. See `plan.md` (in the session workspace) for the full implementation plan and todo list.

## Required helpers

The app shows a startup **Setup check** dialog if any of these are missing. You can hit **Continue anyway** to use the parts that don't depend on missing pieces.

- **Python 3.10+** on PATH (or set the `LYRIC_PYTHON` environment variable)
- **PyTorch** (required by demucs). Install the CPU-only build first to avoid a multi-GB CUDA download:
  ```
  pip install torch --index-url https://download.pytorch.org/whl/cpu
  ```
- Remaining Python deps: `pip install -r python/requirements.txt`
- **ffmpeg** on PATH (Windows: `winget install Gyan.FFmpeg`; macOS: `brew install ffmpeg`)
- **espeak** on PATH — required by aeneas (Windows: install eSpeak NG and add to PATH; macOS: `brew install espeak`)
- A **Vosk model** (optional). Used only when Settings → Recognizer is set to *Vosk*. Vosk is great at conversational speech but tends to mis-hear sung vowels; we keep it as a low-latency alternative. Download a small English model from [alphacephei.com/vosk/models](https://alphacephei.com/vosk/models) and paste the URL (or local `file:///…/model.zip` path) into Settings → Vosk model URL. Without one, the Vosk path runs in **VAD-only mode** (timing-only matching).
- **Whisper (faster-whisper)** is the default recognizer for **sung** practice. The first practice run downloads the model (~140 MB for `base.en`, ~470 MB for `small.en`) to `~/.lyric-memorizer/whisper-models/`. Switch model size or compute precision in Settings → Whisper. **The model stays resident** for the lifetime of the desktop app — Whisper is prewarmed at app launch (when selected) and the Python sidecar is reused across practice sessions, so only the first session pays the model-load cost. Subsequent songs start instantly. Switching model/compute mid-session is deferred until the current song ends. Resident cost: ≈300–500 MB RAM depending on model.

## Practice flow

1. Click **+ New song**, pick the MP3, choose whether you have a karaoke version, then **search LRCLIB** for synced lyrics (track + artist, prefilled from the filename). If a `✓ synced` result matches, pick it and the app uses the line-level timestamps directly — no forced alignment needed. If LRCLIB only has a `plain only` hit, picking it prefills the paste step and forced alignment runs. You can also skip the search and paste lyrics manually. Either way Demucs runs once (or your karaoke track is offset-aligned).
   - Matching is **line-level**: when the line ends, if at least 80% of its words were heard (in any order, fuzzy) the line flashes green; otherwise red and the miss is logged. The threshold is configurable as **Line pass threshold** in Settings.
2. Pick the song from the dropdown and click **● Record**.
3. A 3-2-1 countdown plays, then the instrumental starts.
4. Sing — the screen flashes green when the right word is sung at the right time, red when not. Misses appear in the side panel.
5. Click **❚❚ Pause** any time; mic + recognizer stay hot, so resume is instant. **■ Stop** saves the session JSON + a human-readable `.txt` report under your userData folder.
6. **History** in the topbar shows past sessions for the current song with accuracy summaries.
7. **🎯 Alignment** opens an editor where you can play the original audio, watch the playhead, and adjust each line's start time (e.g. nudge a line forward by 200 ms or set it to the playhead). Use **Shift all by N ms** for a uniform offset. Click **🔁 Re-fetch from LRCLIB** to search again and replace the alignment with a different synced result. Save persists the new timestamps so the next practice run uses them.
8. **🗑 Delete** removes the currently selected song along with its instrumental, alignment, and all saved sessions for it. This is permanent.

## CLI mode (terminal-only practice)

A pure terminal version is also included for distraction-free practice. It reuses the songs you've already added in the GUI (alignment + instrumental). After **each line ends**, it prints two rows: `HEARD: …` (each word green if it matched, red otherwise) and `LINE : …` (the correct line, whole-line green for pass / red for miss). Nothing is shown for a line until that line's window closes — no spoilers.

Build + run:

```powershell
npm run build:cli
npm run cli                       # interactive song picker
npm run cli -- --song "Bohemian"  # pick by title substring
node dist-cli/cli/practice.js --help
```

Notable flags:

- `--song "<substring>"` — pick a song without the interactive prompt.
- `--mic "<name>"` — override the input device (Windows DirectShow audio name).
- `--engine vosk|whisper` — pick the recognizer (default **whisper**, much better at sung lyrics).
- `--whisper-model <name>` — `tiny.en` | `base.en` (default) | `small.en` | `medium.en`.
- `--whisper-compute <type>` — `int8` (default) | `int8_float16` | `float16` | `float32`.
- `--whisper-prompt` — pass the song lyrics to Whisper as `initial_prompt` to bias decoding.
- `--latency-ms <n>` — compensate for `ffplay` startup delay (default 200).
- `--threshold <0..1>` — override the line-pass threshold (default from settings, 0.8).
- `--no-play` — assume audio is playing on another device; CLI just listens.

The CLI defaults to **Whisper** (`base.en` int8) because Vosk is poor at sung
lyrics. The model is downloaded automatically to
`~/.lyric-memorizer/whisper-models/` on first run. Pass `--engine vosk` to
fall back to Vosk's small English model. Both engines require `ffmpeg` +
`ffplay` on PATH. The CLI is ephemeral — no session JSON is saved.
Press **Ctrl+C** to stop early.

## Diagnose a saved recording

When you record a practice session in the GUI, the mic capture is saved to
`recordings/<slug>-<sessionId>.wav` at the **mic's native sample rate**
(typically 44.1/48 kHz mono, 16-bit PCM) so playback sounds crisp. The
`diagnose:latest` script replays the **most recent** recording through
the production Whisper sidecar + `LineScheduler` and prints a per-line
PASS/MISS report — useful for telling whether a low-scoring practice was
caused by the matching algorithm or by the live mic dropping audio.

```powershell
npm run diagnose:latest                              # newest recording, auto-detect project
npm run diagnose:latest -- --recording <path.wav>    # pick a specific file
npm run diagnose:latest -- --project <songId>        # override project lookup
npm run diagnose:latest -- --tolerance 600 --asr-latency 10000
```

The report shows, for each lyric line: expected text, what Whisper heard,
matched/missing words, and a final `Total: X/Y lines passed`. The full
Whisper word list (with timestamps) and the sidecar stderr tail are
printed too. The project is auto-detected by matching the recording's
filename slug against your saved projects in `%APPDATA%/lyric-memorizer/`
(or the OS equivalent).

The Whisper sidecar requires 16 kHz mono s16le PCM input, so the CLI
auto-resamples non-16k recordings on the fly via `ffmpeg` (already a
documented system dependency) before feeding the sidecar.



#!/usr/bin/env node
"use strict";
/* eslint-disable no-console */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
// Polyfill rAF for Node so LineScheduler.start() works headless.
const _g = globalThis;
if (!_g.requestAnimationFrame) {
    _g.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
    _g.cancelAnimationFrame = (id) => clearTimeout(id);
}
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const readline = __importStar(require("readline"));
const types_1 = require("../shared/types");
const paths_1 = require("../shared/paths");
const LineScheduler_1 = require("../src/matching/LineScheduler");
const playback_1 = require("./playback");
const asr_1 = require("./asr");
const render_1 = require("./render");
const types_2 = require("../shared/types");
function parseArgs(argv) {
    const out = { latencyMs: 200, noPlay: false, help: false, whisperPrompt: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--song')
            out.song = argv[++i];
        else if (a === '--mic')
            out.mic = argv[++i];
        else if (a === '--latency-ms')
            out.latencyMs = Number(argv[++i]) || 200;
        else if (a === '--threshold')
            out.threshold = Number(argv[++i]);
        else if (a === '--no-play')
            out.noPlay = true;
        else if (a === '--engine') {
            const v = argv[++i];
            if (v === 'vosk' || v === 'whisper')
                out.engine = v;
        }
        else if (a === '--whisper-model')
            out.whisperModel = argv[++i];
        else if (a === '--whisper-compute')
            out.whisperCompute = argv[++i];
        else if (a === '--whisper-prompt')
            out.whisperPrompt = true;
        else if (a === '--help' || a === '-h')
            out.help = true;
    }
    return out;
}
function helpText() {
    return `lyric-cli — terminal practice mode

USAGE
  lyric-cli [--song "<title substring>"] [--mic "<name>"]
            [--engine vosk|whisper] [--whisper-model <name>]
            [--whisper-compute <type>] [--whisper-prompt]
            [--latency-ms <n>] [--threshold <0..1>] [--no-play]

FLAGS
  --song              Pick a song by title substring (case-insensitive). If omitted, an interactive picker is shown.
  --mic               Override the input device name (Windows: DirectShow audio device name).
  --engine            ASR engine: vosk (low-latency, poor at singing) or whisper (default; better at sung lyrics).
  --whisper-model     faster-whisper model: tiny.en | base.en | small.en | medium.en (default base.en).
  --whisper-compute   Compute precision: int8 | int8_float16 | float16 | float32 (default int8).
  --whisper-prompt    Pass the song's lyrics to Whisper as initial_prompt to bias decoding (off by default).
  --latency-ms        Compensation for ffplay startup delay. Default 200.
  --threshold         Override the line-pass threshold (0..1). Default from settings (0.8).
  --no-play           Don't play the instrumental — assume it's playing somewhere else.
  -h, --help          Show this help.

After each line ends, two rows print:
  HEARD: <words>     (each word green if it matched, red if not)
  LINE : <correct>   (whole line green for pass, red for miss)

Press Ctrl+C to stop early.
`;
}
function loadSongs() {
    const root = (0, paths_1.projectsDir)();
    if (!fs.existsSync(root))
        return [];
    const out = [];
    for (const id of fs.readdirSync(root)) {
        const mfPath = path.join(root, id, 'project.json');
        if (!fs.existsSync(mfPath))
            continue;
        try {
            const m = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
            m.id = m.id ?? id;
            out.push({ id, manifest: m });
        }
        catch {
            /* skip */
        }
    }
    return out.sort((a, b) => (a.manifest.title || '').localeCompare(b.manifest.title || ''));
}
function loadSettings() {
    try {
        const raw = fs.readFileSync((0, paths_1.settingsPath)(), 'utf8');
        return { ...types_1.DEFAULT_SETTINGS, ...JSON.parse(raw) };
    }
    catch {
        return { ...types_1.DEFAULT_SETTINGS };
    }
}
function prompt(question) {
    return new Promise((resolve) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        rl.question(question, (ans) => {
            rl.close();
            resolve(ans);
        });
    });
}
async function pickSong(songs, flag) {
    if (songs.length === 0) {
        console.error('No songs found in', (0, paths_1.projectsDir)());
        console.error('Add one via the GUI first (npm run start).');
        return null;
    }
    if (flag) {
        const needle = flag.toLowerCase();
        const hit = songs.find((s) => (s.manifest.title || '').toLowerCase().includes(needle));
        if (!hit) {
            console.error(`No song matched "${flag}". Available:`);
            songs.forEach((s) => console.error(`  - ${s.manifest.title}`));
            return null;
        }
        return hit;
    }
    console.log('Songs:');
    songs.forEach((s, i) => {
        const aligned = s.manifest.alignment && s.manifest.alignment.length > 0;
        console.log(`  ${(i + 1).toString().padStart(2, ' ')}. ${s.manifest.title}${aligned ? '' : ' (no alignment)'}`);
    });
    const ans = await prompt('Pick a song [number]: ');
    const idx = parseInt(ans.trim(), 10) - 1;
    if (!Number.isFinite(idx) || idx < 0 || idx >= songs.length) {
        console.error('Invalid selection.');
        return null;
    }
    return songs[idx];
}
async function main() {
    const flags = parseArgs(process.argv.slice(2));
    if (flags.help) {
        process.stdout.write(helpText());
        return 0;
    }
    const settings = loadSettings();
    const lineThreshold = flags.threshold ?? settings.lineMatchThreshold;
    const songs = loadSongs();
    const picked = await pickSong(songs, flags.song);
    if (!picked)
        return 1;
    const m = picked.manifest;
    if (!m.alignment || m.alignment.length === 0) {
        console.error(`"${m.title}" has no alignment yet. Open it in the GUI to align lyrics first.`);
        return 1;
    }
    const audioPath = m.instrumentalPath ?? m.originalMp3Path;
    if (!audioPath || !fs.existsSync(audioPath)) {
        console.error(`Audio file not found: ${audioPath}`);
        return 1;
    }
    const tolerance = m.timingMode === 'userKaraoke' ? settings.toleranceMsKaraoke : settings.toleranceMsAuto;
    const lines = (0, LineScheduler_1.buildLines)(m.alignment);
    const engine = flags.engine ?? 'whisper';
    const asrLatencyMs = types_2.ASR_MAX_LATENCY_MS[engine];
    console.log(`\n▶  ${m.title}`);
    console.log(`   ${lines.length} lines • engine ${engine} • threshold ${(lineThreshold * 100).toFixed(0)}% • tolerance ${tolerance}ms${asrLatencyMs ? ` (+${asrLatencyMs}ms ASR grace)` : ''}`);
    console.log('   Lines reveal AFTER each one ends. Ctrl+C to stop.\n');
    const heardByLine = new Map();
    let resolvedCount = 0;
    let passCount = 0;
    const playback = new playback_1.Playback({
        filePath: audioPath,
        startupLatencyMs: flags.latencyMs,
        onExit: () => {
            // ffplay finished, song's done. Allow scheduler to drain then exit.
        }
    });
    const scheduler = new LineScheduler_1.LineScheduler({
        words: m.alignment,
        toleranceMs: tolerance,
        fuzzyThreshold: settings.fuzzyThreshold,
        lineMatchThreshold: lineThreshold,
        asrMaxLatencyMs: asrLatencyMs,
        getNowMs: () => playback.nowMs(),
        onLineEnter: () => {
            /* no-op: don't reveal anything mid-line */
        },
        onWordMatch: () => {
            /* silent */
        },
        onLineHeard: (line, heard) => {
            heardByLine.set(line.lineIdx, heard.slice());
        },
        onLinePass: (line, _matched, heard) => {
            printLineResult(line, heard, true);
            resolvedCount++;
            passCount++;
        },
        onLineMiss: (line, _missing, _miss, heard) => {
            printLineResult(line, heard, false);
            resolvedCount++;
        }
    });
    function printLineResult(line, heard, passed) {
        const result = {
            lineNumber: line.lineIdx + 1,
            heardWords: heard,
            expectedWords: line.words,
            expectedText: line.text,
            passed
        };
        process.stdout.write((0, render_1.renderLineResult)(result) + '\n');
    }
    // Sidecar emits timestamps in **stream time** (relative to the first
    // audio sample it ingested). We anchor that to the playback clock at
    // the moment the recognizer reports ready (which is also when ffmpeg
    // begins streaming mic PCM into the sidecar — see AsrPipeline.startMic).
    // For Whisper this matters: words arrive a chunk later than they were
    // sung, but their startMs/endMs are still accurate audio timestamps —
    // we must NOT overwrite them with playback.nowMs() at event time.
    let asrAnchorPlaybackMs = null;
    const asrPrompt = flags.whisperPrompt
        ? lines
            .map((l) => l.text)
            .filter(Boolean)
            .slice(0, 40)
            .join(' ')
            .slice(0, 800)
        : undefined;
    const asr = new asr_1.AsrPipeline({
        engine,
        whisperModel: flags.whisperModel,
        whisperCompute: flags.whisperCompute,
        whisperPrompt: asrPrompt,
        micName: flags.mic,
        onWord: (w) => {
            const anchor = asrAnchorPlaybackMs ?? 0;
            scheduler.pushHeard({
                word: w.word,
                startMs: anchor + w.startMs,
                endMs: anchor + w.endMs
            });
        },
        onReady: () => {
            console.error('[asr] recognizer ready, starting playback...');
            if (!flags.noPlay)
                playback.start();
            else
                playback.startedPerf = performance.now();
            // Capture playback clock at the moment the sidecar starts receiving
            // PCM so we can translate stream-time ms → playback-time ms.
            asrAnchorPlaybackMs = playback.nowMs();
            scheduler.start();
        },
        onError: (msg) => {
            console.error('[asr] error:', msg);
        }
    });
    let stopping = false;
    const cleanup = () => {
        if (stopping)
            return;
        stopping = true;
        scheduler.stop();
        asr.stop();
        playback.stop();
        const total = lines.length;
        const passPct = total ? Math.round((passCount / total) * 100) : 0;
        console.log(`\n— Session ended — ${passCount}/${total} lines passed (${passPct}%)\n`);
    };
    process.on('SIGINT', () => {
        cleanup();
        process.exit(0);
    });
    asr.start();
    // Auto-exit when all lines resolved or audio finished + a small drain window.
    await new Promise((resolve) => {
        const iv = setInterval(() => {
            const allDone = resolvedCount >= lines.length;
            const audioDone = playback.isExited() && resolvedCount >= lines.length;
            if (allDone || audioDone) {
                clearInterval(iv);
                // small grace period for any final line print
                setTimeout(() => resolve(), 250);
            }
        }, 200);
    });
    cleanup();
    return 0;
}
main().then((code) => process.exit(code), (err) => {
    console.error(err);
    process.exit(1);
});

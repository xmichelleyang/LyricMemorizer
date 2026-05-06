#!/usr/bin/env tsx
/**
 * Diagnose the latest saved recording in `<repo>/recordings/`.
 *
 * Replays the WAV through the production whisper sidecar +
 * `LineScheduler` and prints a per-line PASS/MISS report. Used to
 * isolate live-mic issues from algorithm/matching issues.
 *
 * Usage:
 *   npm run diagnose:latest
 *   npx tsx scripts/diagnoseLatestRecording.ts --recording <path>
 *   npx tsx scripts/diagnoseLatestRecording.ts --project <songId>
 *
 * Optional flags:
 *   --asr-latency <ms>   default 8000  (ASR_MAX_LATENCY_MS)
 *   --tolerance <ms>     default 400   (TOLERANCE_MS)
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  resolveEnv,
  WhisperSidecarTestDriver,
  WhisperWord
} from '../tests/integration/helpers/whisperSidecar';
import {
  LineScheduler,
  buildLines,
  LineSchedulerLine
} from '../src/matching/LineScheduler';
import { AlignedWord, ProjectManifest } from '../shared/types';
import { slugifyTitle } from '../shared/slug';

const REPO_ROOT = path.resolve(__dirname, '..');

// Production-default matching tuning. Mirrors PracticeView.tsx.
const DEFAULT_TOLERANCE_MS = 400;
const DEFAULT_FUZZY_THRESHOLD = 0.8;
const DEFAULT_LINE_MATCH_THRESHOLD = 0.8;
const DEFAULT_ASR_MAX_LATENCY_MS = 8000;

// Match the integration test's pacing: no real-time delay, 60 s drain
// gives the runner time to chew through pending audio + trailing flush.
const CHUNK_BYTES = (16000 * 320) / 1000 * 2; // 320 ms @ 16 kHz mono int16
const CHUNK_DELAY_MS = 50;
const DRAIN_QUIESCENCE_MS = 60_000;

interface CliArgs {
  recording: string | null;
  projectSongId: string | null;
  asrLatencyMs: number;
  toleranceMs: number;
  outPath: string | null;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    recording: null,
    projectSongId: null,
    asrLatencyMs: DEFAULT_ASR_MAX_LATENCY_MS,
    toleranceMs: DEFAULT_TOLERANCE_MS,
    outPath: null
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    switch (a) {
      case '--recording':
        args.recording = next;
        i++;
        break;
      case '--project':
        args.projectSongId = next;
        i++;
        break;
      case '--asr-latency':
        args.asrLatencyMs = Number(next);
        i++;
        break;
      case '--tolerance':
        args.toleranceMs = Number(next);
        i++;
        break;
      case '--out':
        args.outPath = next;
        i++;
        break;
      case '--help':
      case '-h':
        printUsage();
        process.exit(0);
        break;
      default:
        if (a.startsWith('--')) {
          console.error(`unknown flag: ${a}`);
          printUsage();
          process.exit(2);
        }
    }
  }
  return args;
}

function printUsage(): void {
  console.log(
    [
      'Usage: npm run diagnose:latest [-- options]',
      '       npx tsx scripts/diagnoseLatestRecording.ts [options]',
      '',
      'Options:',
      '  --recording <path>      WAV file (default: newest in <repo>/recordings/)',
      '  --project <songId>      Override project lookup',
      `  --asr-latency <ms>      ASR_MAX_LATENCY_MS (default ${DEFAULT_ASR_MAX_LATENCY_MS})`,
      `  --tolerance <ms>        TOLERANCE_MS (default ${DEFAULT_TOLERANCE_MS})`,
      '  --out <path>            Write diff report to <path>',
      '                          (default: <recording-stem>.diff.md next to the wav)',
      '  --help                  Show this message'
    ].join('\n')
  );
}

/** Locate Electron's userData dir for `lyric-memorizer`. */
function userDataDir(): string {
  // Electron uses `app.getPath('userData')` which on Windows is
  // `%APPDATA%\<appName>`. Outside an Electron process we replicate
  // that lookup for our app name `lyric-memorizer`.
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(base, 'lyric-memorizer');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'lyric-memorizer');
  }
  return path.join(
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
    'lyric-memorizer'
  );
}

interface RecordingInfo {
  filePath: string;
  fileName: string;
  slug: string; // slug portion before -<sessionId>.wav
}

/** Find the newest .wav under `<repo>/recordings/`. */
function findLatestRecording(): RecordingInfo | null {
  const dir = path.join(REPO_ROOT, 'recordings');
  if (!fs.existsSync(dir)) return null;
  const wavs = fs
    .readdirSync(dir)
    .filter((n) => n.toLowerCase().endsWith('.wav'))
    .map((n) => {
      const p = path.join(dir, n);
      return { name: n, path: p, mtime: fs.statSync(p).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  if (!wavs.length) return null;
  const top = wavs[0];
  // Filename is `<slug>-<sessionId>.wav`. Slugs may contain `-`, so we
  // can't naively split on the last `-`. The slug part is determined
  // by matching against project slugs in `findProjectBySlugPrefix`.
  return {
    filePath: top.path,
    fileName: top.name,
    slug: '' // resolved later
  };
}

interface ResolvedProject {
  songId: string;
  projectDir: string;
  manifest: ProjectManifest;
  slug: string;
}

/**
 * Walk userData/projects/* and return all projects with their slug
 * derived from the manifest title.
 */
function listProjects(): ResolvedProject[] {
  const base = path.join(userDataDir(), 'projects');
  if (!fs.existsSync(base)) return [];
  const out: ResolvedProject[] = [];
  for (const entry of fs.readdirSync(base)) {
    const projectDir = path.join(base, entry);
    const manifestPath = path.join(projectDir, 'project.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const m = JSON.parse(
        fs.readFileSync(manifestPath, 'utf8')
      ) as ProjectManifest;
      out.push({
        songId: m.id || entry,
        projectDir,
        manifest: m,
        slug: slugifyTitle(m.title)
      });
    } catch {
      // skip unreadable manifests
    }
  }
  return out;
}

/**
 * Match `<slug>-<sessionId>.wav` against known project slugs. Picks the
 * project whose slug is the longest prefix match of the filename
 * before `-<sessionId>.wav`. Returns null if no match.
 */
function findProjectForFilename(
  filename: string,
  projects: ResolvedProject[]
): ResolvedProject | null {
  const stem = filename.replace(/\.wav$/i, '');
  const candidates = projects
    .filter((p) => stem === p.slug || stem.startsWith(`${p.slug}-`))
    .sort((a, b) => b.slug.length - a.slug.length);
  return candidates[0] ?? null;
}

interface WavMeta {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  audioFormat: number;
  durationMs: number;
  fileSizeBytes: number;
  dataOffset: number;
  dataSize: number;
}

/**
 * Read a WAV header and return metadata. Validates RIFF/WAVE/PCM-16
 * but accepts ANY sample rate / channel count — the caller should
 * resample via {@link loadPcmAt16k} when feeding the Whisper sidecar.
 */
function inspectWav(filePath: string): WavMeta {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 44) throw new Error(`WAV too short: ${filePath}`);
  if (buf.toString('ascii', 0, 4) !== 'RIFF')
    throw new Error('not a RIFF file');
  if (buf.toString('ascii', 8, 12) !== 'WAVE')
    throw new Error('not a WAVE file');
  let offset = 12;
  let fmtFound = false;
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let audioFormat = 0;
  let dataOffset = -1;
  let dataSize = -1;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (chunkId === 'fmt ') {
      audioFormat = buf.readUInt16LE(bodyStart);
      channels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
      fmtFound = true;
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataSize = chunkSize;
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }
  if (!fmtFound) throw new Error('WAV missing fmt chunk');
  if (dataOffset < 0) throw new Error('WAV missing data chunk');
  if (audioFormat !== 1)
    throw new Error(
      `unsupported WAV audio format ${audioFormat} (need 1=PCM-16)`
    );
  if (bitsPerSample !== 16)
    throw new Error(
      `unsupported WAV bitsPerSample ${bitsPerSample} (need 16)`
    );
  const durationMs =
    (dataSize / (channels * (bitsPerSample / 8) * sampleRate)) * 1000;
  return {
    sampleRate,
    channels,
    bitsPerSample,
    audioFormat,
    durationMs,
    fileSizeBytes: buf.length,
    dataOffset,
    dataSize
  };
}

/**
 * Return 16 kHz mono s16le PCM bytes for the given WAV. If the file is
 * already 16 kHz mono, the data chunk is read directly. Otherwise
 * `ffmpeg` is spawned to resample on the fly. `ffmpeg` is a documented
 * system dependency of this project (see README).
 */
async function loadPcmAt16k(filePath: string, meta: WavMeta): Promise<Buffer> {
  if (meta.sampleRate === 16000 && meta.channels === 1) {
    const buf = fs.readFileSync(filePath);
    return buf.subarray(meta.dataOffset, meta.dataOffset + meta.dataSize);
  }
  const { spawn } = await import('node:child_process');
  return new Promise<Buffer>((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-nostdin',
        '-loglevel',
        'error',
        '-i',
        filePath,
        '-ar',
        '16000',
        '-ac',
        '1',
        '-f',
        's16le',
        '-'
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    proc.stdout.on('data', (c: Buffer) => stdoutChunks.push(c));
    proc.stderr.on('data', (c: Buffer) => stderrChunks.push(c));
    proc.on('error', (err) => {
      reject(
        new Error(
          `failed to spawn ffmpeg: ${err.message}. Install ffmpeg or place a 16 kHz mono WAV.`
        )
      );
    });
    proc.on('close', (code) => {
      if (code !== 0) {
        const tail = Buffer.concat(stderrChunks).toString('utf-8').trim();
        reject(
          new Error(`ffmpeg exited with code ${code}: ${tail || '(no stderr)'}`)
        );
        return;
      }
      resolve(Buffer.concat(stdoutChunks));
    });
  });
}

interface RunResult {
  words: WhisperWord[];
  stderrTail: string[];
  feedTimeMs: number;
  drainTimeMs: number;
}

/** Run whisper sidecar over the PCM and collect every emitted word. */
async function runWhisper(
  pcm: Buffer,
  initialPrompt: string
): Promise<RunResult> {
  const env = resolveEnv(REPO_ROOT);
  if (!env.ok) {
    throw new Error(
      `cannot run whisper sidecar — missing prerequisites:\n  - ${env.reasonsMissing.join('\n  - ')}`
    );
  }
  const sidecar = new WhisperSidecarTestDriver({
    pythonPath: env.pythonPath,
    scriptPath: env.scriptPath,
    model: 'base.en',
    compute: 'int8'
  });
  const stderrTail: string[] = [];
  sidecar.on('stderr', (line: string) => {
    stderrTail.push(line);
    if (stderrTail.length > 30) stderrTail.shift();
  });
  const words: WhisperWord[] = [];
  sidecar.on('word', (w: WhisperWord) => words.push(w));

  const tFeedStart = Date.now();
  let tFeedEnd = tFeedStart;
  try {
    sidecar.start();
    await sidecar.awaitReady(240_000);
    sidecar.sendReset(initialPrompt);
    await sidecar.awaitReset(5_000);
    for (let off = 0; off < pcm.length; off += CHUNK_BYTES) {
      const end = Math.min(off + CHUNK_BYTES, pcm.length);
      await sidecar.writePcm(pcm.subarray(off, end));
      if (CHUNK_DELAY_MS > 0) {
        await new Promise((r) => setTimeout(r, CHUNK_DELAY_MS));
      }
    }
    tFeedEnd = Date.now();
    sidecar.endStdin();
    await sidecar.drain(DRAIN_QUIESCENCE_MS);
  } finally {
    sidecar.kill();
  }
  return {
    words,
    stderrTail,
    feedTimeMs: tFeedEnd - tFeedStart,
    drainTimeMs: Date.now() - tFeedEnd
  };
}

interface LineReport {
  line: LineSchedulerLine;
  status: 'PASS' | 'MISS' | 'UNRESOLVED';
  matched: number;
  missing: string[];
  heard: string[];
}

/** Run LineScheduler over recognized words, returning per-line results. */
function runScheduler(
  alignment: AlignedWord[],
  words: WhisperWord[],
  globalOffsetMs: number,
  toleranceMs: number,
  asrLatencyMs: number
): { lines: LineSchedulerLine[]; reports: LineReport[] } {
  const lines = buildLines(alignment);
  const clock = { now: 0 };
  const reports = new Map<number, LineReport>();
  for (const ln of lines) {
    reports.set(ln.lineIdx, {
      line: ln,
      status: 'UNRESOLVED',
      matched: 0,
      missing: ln.words.slice(),
      heard: []
    });
  }
  const sched = new LineScheduler({
    words: alignment,
    toleranceMs,
    fuzzyThreshold: DEFAULT_FUZZY_THRESHOLD,
    lineMatchThreshold: DEFAULT_LINE_MATCH_THRESHOLD,
    asrMaxLatencyMs: asrLatencyMs,
    getNowMs: () => clock.now,
    onLineEnter: () => {},
    onWordMatch: () => {},
    onLinePass: (line, matched, heard) => {
      const r = reports.get(line.lineIdx);
      if (!r) return;
      r.status = 'PASS';
      r.matched = matched;
      r.heard = heard.slice();
      r.missing = [];
    },
    onLineMiss: (line, missing, _miss, heard) => {
      const r = reports.get(line.lineIdx);
      if (!r) return;
      r.status = 'MISS';
      r.missing = missing.slice();
      r.heard = heard.slice();
      // matchedCount = expected - missing
      r.matched = line.words.length - missing.length;
    }
  });

  // Push every word with the project's globalOffsetMs applied (mirrors
  // PracticeView's behaviour). Pre-sort by startMs to emit in time order.
  const sorted = words.slice().sort((a, b) => a.startMs - b.startMs);
  for (const w of sorted) {
    sched.pushHeard({
      word: w.word,
      startMs: w.startMs + globalOffsetMs,
      endMs: w.endMs + globalOffsetMs
    });
  }

  // Final tick at a clock past every line's deadline so the scheduler
  // resolves each line against the accumulated heard queue.
  const maxEnd = lines.reduce((m, l) => Math.max(m, l.endMs), 0);
  clock.now = maxEnd + toleranceMs + asrLatencyMs + 500;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (sched as any).tick();

  return {
    lines,
    reports: lines.map((l) => reports.get(l.lineIdx)!)
  };
}

function fmtMs(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** Format a millisecond timestamp as `mm:ss.s` (e.g. `01:23.4`). */
function formatLineTime(ms: number): string {
  const totalSeconds = ms / 1000;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${seconds.toFixed(1).padStart(4, '0')}`;
}

interface DiffRow {
  time: string;
  recorded: string;
  correct: string;
  mismatched: boolean;
}

function buildDiffRows(reports: LineReport[]): DiffRow[] {
  return reports.map((r) => ({
    time: formatLineTime(r.line.startMs),
    recorded: r.heard.length ? r.heard.join(' ') : '',
    correct: r.line.text,
    mismatched: r.status !== 'PASS'
  }));
}

function buildMarkdownTable(rows: DiffRow[]): string {
  const headers = ['time', 'recorded', 'correct'];
  // The recorded cell is wrapped in `**…**` for mismatched rows; account
  // for the four extra characters when sizing the column.
  const cells = rows.map((r) => [
    r.time,
    r.mismatched ? `**${r.recorded}**` : r.recorded,
    r.correct
  ]);
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...cells.map((row) => row[i].length))
  );
  const pad = (s: string, w: number): string => s + ' '.repeat(w - s.length);
  const fmtRow = (row: string[]): string =>
    `| ${row.map((c, i) => pad(c, widths[i])).join(' | ')} |`;
  const sep = `| ${widths.map((w) => '-'.repeat(Math.max(3, w))).join(' | ')} |`;
  const out: string[] = [];
  out.push(fmtRow(headers));
  out.push(sep);
  for (const r of cells) out.push(fmtRow(r));
  return out.join('\n');
}

const ANSI_RED = '\x1b[31m';
const ANSI_RESET = '\x1b[0m';

function buildCliTable(rows: DiffRow[], useColor: boolean): string {
  const headers = ['time', 'recorded', 'correct'];
  // CLI cells use the *plain* recorded text — color is applied to the
  // whole row via ANSI escapes, not inline markdown bolding.
  const cells = rows.map((r) => [r.time, r.recorded, r.correct]);
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...cells.map((row) => row[i].length))
  );
  const pad = (s: string, w: number): string => s + ' '.repeat(w - s.length);
  const fmtRow = (row: string[]): string =>
    `  ${row.map((c, i) => pad(c, widths[i])).join('  |  ')}`;
  const out: string[] = [];
  out.push(fmtRow(headers));
  out.push(`  ${widths.map((w) => '-'.repeat(w)).join('--+--')}`);
  rows.forEach((r, idx) => {
    const line = fmtRow(cells[idx]);
    out.push(useColor && r.mismatched ? `${ANSI_RED}${line}${ANSI_RESET}` : line);
  });
  return out.join('\n');
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  // 1. Resolve recording.
  let recordingPath: string;
  if (args.recording) {
    recordingPath = path.resolve(args.recording);
    if (!fs.existsSync(recordingPath)) {
      console.error(`recording not found: ${recordingPath}`);
      return 2;
    }
  } else {
    const latest = findLatestRecording();
    if (!latest) {
      console.error(
        `no recordings found under ${path.join(REPO_ROOT, 'recordings')}.`
      );
      console.error(
        'Record a session in the app first, or pass --recording <path>.'
      );
      return 2;
    }
    recordingPath = latest.filePath;
  }
  const recordingName = path.basename(recordingPath);

  // 2. Resolve project.
  const allProjects = listProjects();
  let project: ResolvedProject | null = null;
  if (args.projectSongId) {
    project =
      allProjects.find((p) => p.songId === args.projectSongId) ?? null;
    if (!project) {
      console.error(`project not found by songId: ${args.projectSongId}`);
      return 2;
    }
  } else {
    project = findProjectForFilename(recordingName, allProjects);
    if (!project) {
      console.error(
        `could not match recording filename "${recordingName}" to any project.\n` +
          `Available projects (slug — title — id):`
      );
      for (const p of allProjects) {
        console.error(`  ${p.slug} — ${p.manifest.title} — ${p.songId}`);
      }
      console.error(
        '\nPass --project <songId> to override, or rename the recording.'
      );
      return 2;
    }
  }
  if (!project.manifest.alignment || project.manifest.alignment.length === 0) {
    console.error(
      `project "${project.manifest.title}" (${project.songId}) has no alignment data.`
    );
    return 2;
  }

  // 3. Inspect WAV (any sample rate; ffmpeg resamples below if needed).
  let meta: WavMeta;
  try {
    meta = inspectWav(recordingPath);
  } catch (e) {
    console.error(`failed to read WAV: ${(e as Error).message}`);
    return 2;
  }

  // 4. Build initial prompt (same as production: first 40 line texts,
  //    sliced to 800 chars).
  const lines = buildLines(project.manifest.alignment);
  const initialPrompt = lines
    .map((l) => l.text)
    .filter(Boolean)
    .slice(0, 40)
    .join(' ')
    .slice(0, 800);

  // 5. Header.
  const needsResample = meta.sampleRate !== 16000 || meta.channels !== 1;
  console.log('Diagnose Latest Recording');
  console.log('=========================');
  console.log(`recording   : ${recordingPath}`);
  console.log(
    `              ${(meta.fileSizeBytes / 1024).toFixed(0)} KiB, ${fmtMs(meta.durationMs)} @ ${meta.sampleRate} Hz ${meta.channels === 1 ? 'mono' : `${meta.channels}ch`} 16-bit PCM` +
      (needsResample ? '  (will resample to 16 kHz mono via ffmpeg)' : '')
  );
  console.log(`project     : ${project.manifest.title}`);
  console.log(`              ${project.projectDir}`);
  console.log(`              songId=${project.songId}, slug=${project.slug}`);
  console.log(`              globalOffsetMs=${project.manifest.globalOffsetMs}`);
  console.log(
    `tuning      : tolerance=${args.toleranceMs}ms asrLatency=${args.asrLatencyMs}ms ` +
      `fuzzy=${DEFAULT_FUZZY_THRESHOLD} lineMatch=${DEFAULT_LINE_MATCH_THRESHOLD}`
  );
  console.log(`alignment   : ${lines.length} lines, ${project.manifest.alignment.length} words`);
  console.log('');

  // 6. Load PCM at 16 kHz (passthrough or ffmpeg resample) and run whisper.
  let pcm16k: Buffer;
  try {
    if (needsResample) console.log('Resampling via ffmpeg to 16 kHz mono s16le...');
    pcm16k = await loadPcmAt16k(recordingPath, meta);
  } catch (e) {
    console.error(`failed to load PCM: ${(e as Error).message}`);
    return 2;
  }
  console.log('Running whisper sidecar...');
  let result: RunResult;
  try {
    result = await runWhisper(pcm16k, initialPrompt);
  } catch (e) {
    console.error(`whisper sidecar failed: ${(e as Error).message}`);
    return 1;
  }
  console.log(
    `  feed=${fmtMs(result.feedTimeMs)} drain=${fmtMs(result.drainTimeMs)} words=${result.words.length}`
  );
  console.log('');

  // 7. Run scheduler.
  const { reports } = runScheduler(
    project.manifest.alignment,
    result.words,
    project.manifest.globalOffsetMs,
    args.toleranceMs,
    args.asrLatencyMs
  );

  // 8. Per-line diff report (markdown file + CLI table).
  const rows = buildDiffRows(reports);
  let pass = 0;
  let miss = 0;
  for (const r of reports) {
    if (r.status === 'PASS') pass++;
    else miss++;
  }

  const outPath =
    args.outPath ??
    path.join(
      path.dirname(recordingPath),
      `${path.basename(recordingPath, path.extname(recordingPath))}.diff.md`
    );

  const mdHeader = [
    `# Diagnose: ${recordingName}`,
    '',
    `- recording: \`${recordingPath}\``,
    `- project: ${project.manifest.title} (\`${project.songId}\`)`,
    `- duration: ${fmtMs(decoded.durationMs)}`,
    `- tuning: tolerance=${args.toleranceMs}ms asrLatency=${args.asrLatencyMs}ms ` +
      `fuzzy=${DEFAULT_FUZZY_THRESHOLD} lineMatch=${DEFAULT_LINE_MATCH_THRESHOLD}`,
    `- result: ${pass}/${pass + miss} lines passed`,
    '',
    '## Lyrics diff',
    '',
    buildMarkdownTable(rows),
    ''
  ].join('\n');

  try {
    fs.writeFileSync(outPath, mdHeader, 'utf8');
    console.log(`Wrote diff report: ${outPath}`);
  } catch (e) {
    console.error(
      `failed to write diff report to ${outPath}: ${(e as Error).message}`
    );
  }

  console.log('');
  console.log('Lyrics diff:');
  console.log(buildCliTable(rows, !!process.stdout.isTTY));

  console.log('');
  console.log(`Total: ${pass}/${pass + miss} lines passed`);

  // 9. Whisper words list (compact).
  console.log('');
  console.log(`Whisper words (${result.words.length}):`);
  if (!result.words.length) {
    console.log('  (none)');
  } else {
    const sorted = result.words.slice().sort((a, b) => a.startMs - b.startMs);
    for (const w of sorted) {
      console.log(
        `  ${(w.startMs / 1000).toFixed(2).padStart(7)}-${(w.endMs / 1000)
          .toFixed(2)
          .padStart(7)}s  ${w.word}`
      );
    }
  }

  // 10. Sidecar stderr tail.
  if (result.stderrTail.length) {
    console.log('');
    console.log('Sidecar stderr tail:');
    for (const line of result.stderrTail) {
      console.log(`  ${line}`);
    }
  }

  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });

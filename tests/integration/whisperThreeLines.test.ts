import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  LineScheduler,
  LineSchedulerLine,
  buildLines
} from '../../src/matching/LineScheduler';
import { AlignedWord } from '../../shared/types';
import {
  decodeToPcm16,
  PCM_SAMPLE_RATE,
  PCM_BYTES_PER_SAMPLE,
  pcmDurationMs
} from './helpers/decodePcm';
import {
  resolveEnv,
  WhisperSidecarTestDriver,
  WhisperWord
} from './helpers/whisperSidecar';

interface FixtureProject {
  alignment: AlignedWord[];
  lyricsText: string;
  timingMode: 'autoStripped' | 'userKaraoke';
  globalOffsetMs: number;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

// Settings tuned for sung-lyric Whisper regression testing.
//  - TOLERANCE_MS matches production default (400 ms). Keeping it
//    narrow avoids adjacent-line windows overlapping and "eating"
//    each other's words.
//  - WORD_TIMESTAMP_OFFSET_MS compensates for the user's vocal
//    timing drift relative to the song alignment in this fixture
//    (they sang ~1 s ahead of the karaoke-style alignment grid).
//    Production exposes the same knob as `globalOffsetMs` on the
//    project. Without it, even a perfect transcription would miss.
//  - ASR_MAX_LATENCY_MS is much higher than the production whisper
//    setting (1500 ms) because faster-whisper's sliding window
//    decoder emits words with several seconds of latency on sung
//    audio. Production currently has the same issue and undercounts
//    sung lines as a result. This test pins the recognition signal,
//    not the production scheduler-latency tuning.
const TOLERANCE_MS = 400;
const FUZZY_THRESHOLD = 0.8;
const LINE_MATCH_THRESHOLD = 0.8;
const ASR_MAX_LATENCY_MS = 8000;
const WORD_TIMESTAMP_OFFSET_MS = 1600;

// PCM feed chunk size. 320 ms matches a typical MicCapture batch. We feed
// without a real-time delay between chunks so the sidecar's pending buffer
// fills quickly; what matters for this test is the recognition signal, not
// production scheduler-latency tuning. Backpressure on stdin still throttles
// us if the runner can't keep up.
const CHUNK_MS = 320;
const CHUNK_BYTES = (PCM_SAMPLE_RATE * CHUNK_MS) / 1000 * PCM_BYTES_PER_SAMPLE;
// Small inter-chunk delay so the runner gets cycles to process windows
// during the feed phase rather than ALL during drain. Empirically the
// runner needs ~50 ms / chunk to keep up on this fixture; larger delays
// (e.g. real-time 320 ms) waste wallclock without helping recognition.
const CHUNK_DELAY_MS = 50;
// Drain budget after stdin close. The runner has to chew through whatever
// pending audio remained, then run a trailing flush. The runner self-paces
// at ~1 window/s on this hardware; 60 s is enough to consume a full 36 s
// fixture and run the trailing flush.
const DRAIN_QUIESCENCE_MS = 60_000;

describe('Whisper end-to-end: first three lines pass', () => {
  const env = resolveEnv(REPO_ROOT);

  if (!env.ok) {
    it.skip(`SKIPPED — prerequisites missing: ${env.reasonsMissing.join('; ')}`, () => {
      // no-op
    });
    return;
  }

  it('recognizes lines 0, 1, 2 of the recording', async () => {
    const project = JSON.parse(
      fs.readFileSync(env.fixtureProject, 'utf8')
    ) as FixtureProject;
    expect(project.alignment.length).toBeGreaterThan(0);

    const lines: LineSchedulerLine[] = buildLines(project.alignment);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    const line0 = lines[0];
    const line1 = lines[1];
    const line2 = lines[2];

    // Build the prompt the same way PracticeView does when
    // whisperLyricPrompt is enabled: first 40 line texts joined,
    // truncated to 800 chars.
    const initialPrompt = lines
      .map((l) => l.text)
      .filter(Boolean)
      .slice(0, 40)
      .join(' ')
      .slice(0, 800);

    // 1) Decode the recording to PCM.
    const pcm = await decodeToPcm16(env.fixtureAudio);
    const audioMs = pcmDurationMs(pcm);
    // We need to have fed enough audio to cover line 2's window
    // (line2.endMs). Latency grace is satisfied by advancing the
    // manual clock past the deadline during the drain phase below.
    const line2Deadline = line2.endMs + TOLERANCE_MS + ASR_MAX_LATENCY_MS;
    expect(audioMs).toBeGreaterThan(line2.endMs);

    // 2) Spawn the sidecar.
    const sidecar = new WhisperSidecarTestDriver({
      pythonPath: env.pythonPath,
      scriptPath: env.scriptPath,
      model: 'base.en',
      compute: 'int8'
    });

    const stderrLog: string[] = [];
    sidecar.on('stderr', (line: string) => stderrLog.push(line));

    // 3) LineScheduler with manual clock + tick.
    const clock = { now: 0 };
    const passed: { lineIdx: number; matched: number; heard: string[] }[] = [];
    const missed: {
      lineIdx: number;
      missing: string[];
      heard: string[];
    }[] = [];
    const sched = new LineScheduler({
      words: project.alignment,
      toleranceMs: TOLERANCE_MS,
      fuzzyThreshold: FUZZY_THRESHOLD,
      lineMatchThreshold: LINE_MATCH_THRESHOLD,
      asrMaxLatencyMs: ASR_MAX_LATENCY_MS,
      getNowMs: () => clock.now,
      onLineEnter: () => {
        /* not asserted */
      },
      onWordMatch: () => {
        /* not asserted */
      },
      onLinePass: (line, matched, heard) =>
        passed.push({ lineIdx: line.lineIdx, matched, heard: heard.slice() }),
      onLineMiss: (line, missing, _miss, heard) =>
        missed.push({
          lineIdx: line.lineIdx,
          missing: missing.slice(),
          heard: heard.slice()
        })
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tick = (): void => (sched as any).tick();

    // Diagnostic log of every word the sidecar emits.
    const wordsHeard: (WhisperWord & { receivedAtBytesFedMs: number })[] = [];
    let bytesFed = 0;
    const bytesFedToMs = (bytes: number): number =>
      (bytes / PCM_BYTES_PER_SAMPLE / PCM_SAMPLE_RATE) * 1000;

    sidecar.on('word', (w: WhisperWord) => {
      const recordedW = { ...w, receivedAtBytesFedMs: bytesFedToMs(bytesFed) };
      wordsHeard.push(recordedW);
      sched.pushHeard({
        word: w.word,
        startMs: w.startMs + WORD_TIMESTAMP_OFFSET_MS,
        endMs: w.endMs + WORD_TIMESTAMP_OFFSET_MS
      });
      // Don't tick on word arrival. We deliberately keep the scheduler
      // clock pinned at 0 throughout the feed and drain phases so that
      // line resolution doesn't fire prematurely while the recognizer
      // catches up. A single final tick after drain (step 8 below)
      // resolves all lines based on the full word set received.
    });

    try {
      sidecar.start();

      // 4) Wait for the model to load (or download). Allow up to 240 s
      // for cold first run.
      await sidecar.awaitReady(240_000);

      // 5) Send reset+prompt and wait for ack.
      sidecar.sendReset(initialPrompt);
      await sidecar.awaitReset(5_000);

      // 6) Stream PCM in 320 ms chunks with a tiny inter-chunk delay
      // (CHUNK_DELAY_MS). We do NOT advance the scheduler clock here —
      // see the word handler comment above. We just feed bytes and
      // record how many we've shipped (for diagnostics).
      const totalBytesToFeed = pcm.byteLength;

      for (
        let offset = 0;
        offset < totalBytesToFeed;
        offset += CHUNK_BYTES
      ) {
        const end = Math.min(offset + CHUNK_BYTES, totalBytesToFeed);
        const chunk = pcm.subarray(offset, end);
        await sidecar.writePcm(chunk);
        bytesFed = end;
        if (CHUNK_DELAY_MS > 0) {
          await new Promise((r) => setTimeout(r, CHUNK_DELAY_MS));
        }
      }

      // 7) Close stdin so the sidecar finishes processing pending audio
      // and runs its trailing-flush path, then wait for it to exit (or
      // the quiescence window to elapse) before doing the final
      // scheduler flush.
      sidecar.endStdin();
      await sidecar.drain(DRAIN_QUIESCENCE_MS);

      // 8) Single final tick at a clock time past line 2's deadline
      // resolves all lines against the accumulated heard-words queue.
      clock.now = line2Deadline + 500;
      tick();
    } finally {
      sidecar.kill();
    }

    // 9) Build a diagnostic message used on failure.
    const buildDiagnostic = (): string => {
      const wordSummary = wordsHeard
        .map(
          (w) =>
            `  "${w.word}" startMs=${w.startMs} endMs=${w.endMs} recvFedMs=${w.receivedAtBytesFedMs.toFixed(0)}`
        )
        .join('\n');
      const lineSummary = (l: LineSchedulerLine): string => {
        const deadline = l.endMs + TOLERANCE_MS + ASR_MAX_LATENCY_MS;
        const passEntry = passed.find((p) => p.lineIdx === l.lineIdx);
        const missEntry = missed.find((m) => m.lineIdx === l.lineIdx);
        const status = passEntry
          ? `PASS matched=${passEntry.matched}/${l.words.length} heard=[${passEntry.heard.join(', ')}]`
          : missEntry
            ? `MISS missing=[${missEntry.missing.join(', ')}] heard=[${missEntry.heard.join(', ')}]`
            : 'UNRESOLVED';
        return `  line ${l.lineIdx} [${l.startMs}-${l.endMs}, deadline ${deadline}]: "${l.text}" → ${status}`;
      };
      return [
        'Whisper end-to-end test diagnostics:',
        lineSummary(line0),
        lineSummary(line1),
        lineSummary(line2),
        `Words received from sidecar (${wordsHeard.length}):`,
        wordSummary || '  (none)',
        `Sidecar stderr tail:`,
        stderrLog.slice(-20).map((l) => '  ' + l).join('\n') || '  (empty)'
      ].join('\n');
    };

    // 10) Assert.
    const passedSet = new Set(passed.map((p) => p.lineIdx));
    const allThree = [0, 1, 2].every((i) => passedSet.has(i));
    if (!allThree) {
      // eslint-disable-next-line no-console
      console.error(buildDiagnostic());
    }
    expect(passedSet.has(0), `line 0 ("${line0.text}") should pass`).toBe(true);
    expect(passedSet.has(1), `line 1 ("${line1.text}") should pass`).toBe(true);
    expect(passedSet.has(2), `line 2 ("${line2.text}") should pass`).toBe(true);
  });
});

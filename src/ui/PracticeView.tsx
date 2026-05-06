import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AppSettings, ASR_MAX_LATENCY_MS, MissEvent, ProjectManifest, SessionRecord } from '../../shared/types';
import { Player } from '../audio/Player';
import { MicCapture } from '../audio/MicCapture';
import { encodeWavFloat32 } from '../audio/encodeWav';
import { VoskRecognizer } from '../audio/VoskRecognizer';
import { VoskWordRecognizer } from '../audio/VoskWordRecognizer';
import { WhisperRecognizer } from '../audio/WhisperRecognizer';
import { LineScheduler, LineSchedulerLine, buildLines } from '../matching/LineScheduler';
import { useStore } from '../state/store';
import { CountdownOverlay } from './CountdownOverlay';

interface RecognizerLike {
  pushPcm: (pcm: Int16Array, rate: number) => void;
  setActive: (active: boolean) => void;
  markPlaybackStart?: (initialPrompt?: string) => void | Promise<void>;
  stop: () => void | Promise<void>;
}

interface Props {
  project: ProjectManifest;
  settings: AppSettings;
}

type LineOutcome = 'pass' | 'miss';

/**
 * Format heard words for display. The stub recognizer (no Vosk model) emits
 * `<spoken>` placeholders — render those as `•` so the user still sees that
 * audio was detected, just not transcribed.
 */
function formatHeard(words: string[] | undefined): string {
  if (!words || words.length === 0) return '(silence)';
  const allStub = words.every((w) => w === '<spoken>');
  if (allStub) return '•'.repeat(words.length);
  return words.map((w) => (w === '<spoken>' ? '•' : w)).join(' ');
}

/**
 * Format a wall-clock timestamp as a Windows-filesystem-safe variant of
 * 12-hour time (e.g. `11.25pm`). The colon separator from human-readable
 * time is replaced with a dot since `:` is illegal in Windows filenames.
 */
export function formatTimeOfDayForFilename(ms: number): string {
  const d = new Date(ms);
  const hours24 = d.getHours();
  const minutes = d.getMinutes();
  const ampm = hours24 >= 12 ? 'pm' : 'am';
  let h = hours24 % 12;
  if (h === 0) h = 12;
  const mm = String(minutes).padStart(2, '0');
  return `${h}.${mm}${ampm}`;
}

export const PracticeView: React.FC<Props> = ({ project, settings }) => {
  const {
    recording,
    flash,
    misses,
    setRecording,
    setFlash,
    setCurrent,
    pushMiss,
    removeMiss,
    resetSession
  } = useStore();

  const playerRef = useRef<Player | null>(null);
  const micRef = useRef<MicCapture | null>(null);
  const voskRef = useRef<RecognizerLike | null>(null);
  const schedulerRef = useRef<LineScheduler | null>(null);
  const startedAtRef = useRef<string>('');
  const recordingStartedAtMsRef = useRef<number | null>(null);
  const flashTimeoutRef = useRef<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showCountdown, setShowCountdown] = useState(false);
  const [realigning, setRealigning] = useState(false);
  const [loadingStep, setLoadingStep] = useState<string | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const micLevelRafRef = useRef<number | null>(null);
  const micLevelLatestRef = useRef(0);
  const [asrWordCount, setAsrWordCount] = useState(0);
  const asrWordCountRef = useRef(0);
  const [asrOverloaded, setAsrOverloaded] = useState(false);

  // Buffer of raw mic audio (Float32, native AudioContext rate, typically
  // 44.1/48 kHz mono) captured while actively recording (not during
  // countdown / pause). Persisted to `<repo>/recordings/` on
  // stop-with-save. We deliberately save the high-quality native-rate
  // stream rather than the 16 kHz Int16 stream that goes to Whisper, so
  // saved recordings sound like an OS recorder rather than band-limited
  // VoIP audio.
  const rawChunksRef = useRef<Float32Array[]>([]);
  const rawSampleRateRef = useRef<number>(48000);
  const bufferingRef = useRef<boolean>(false);

  const bumpAsrWordCount = (): void => {
    asrWordCountRef.current += 1;
    setAsrWordCount(asrWordCountRef.current);
  };

  const [activeLineIdx, setActiveLineIdx] = useState(-1);
  // Per-line, the set of expected-word indices that have been heard.
  const [matchedByLine, setMatchedByLine] = useState<Map<number, Set<number>>>(new Map());
  // Final pass/miss for completed lines.
  const [outcomeByLine, setOutcomeByLine] = useState<Map<number, LineOutcome>>(new Map());
  // Live transcript per line — what the recognizer thinks was sung. Updated
  // both progressively (onLineHeard) and snapshotted on resolve.
  const [heardByLine, setHeardByLine] = useState<Map<number, string[]>>(new Map());
  // Lines the user has overridden as "I was right" after a miss.
  const [overriddenLines, setOverriddenLines] = useState<Set<number>>(new Set());

  const handleMarkCorrect = (lineIdx: number): void => {
    removeMiss(lineIdx);
    setOutcomeByLine((prev) => {
      const next = new Map(prev);
      next.set(lineIdx, 'pass');
      return next;
    });
    setOverriddenLines((prev) => {
      const next = new Set(prev);
      next.add(lineIdx);
      return next;
    });
  };

  const handleRealign = async (): Promise<void> => {
    setRealigning(true);
    setError(null);
    try {
      let m = project;
      if (m.timingMode === 'autoStripped' && !m.vocalsPath) {
        m = await window.lyricApi.runDemucs(m.id);
        setCurrent(m);
      }
      const updated = await window.lyricApi.runAlign(m.id);
      setCurrent(updated);
    } catch (e) {
      setError(`re-align: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRealigning(false);
    }
  };

  const tolerance =
    project.timingMode === 'userKaraoke'
      ? settings.toleranceMsKaraoke
      : settings.toleranceMsAuto;

  const lines: LineSchedulerLine[] = useMemo(
    () => (project.alignment ? buildLines(project.alignment) : []),
    [project.alignment]
  );

  useEffect(() => {
    return () => {
      void teardown(/* save= */ false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const flashFor = (kind: 'good' | 'bad'): void => {
    setFlash(kind);
    if (flashTimeoutRef.current) window.clearTimeout(flashTimeoutRef.current);
    flashTimeoutRef.current = window.setTimeout(() => setFlash('neutral'), 350);
  };

  const setup = async (): Promise<boolean> => {
    if (!project.alignment || project.alignment.length === 0) {
      setError('Project has no alignment yet — re-run alignment from the upload wizard.');
      return false;
    }
    if (!project.instrumentalPath) {
      setError('Project has no instrumental track.');
      return false;
    }
    setError(null);
    resetSession(lines.length);
    setActiveLineIdx(-1);
    setMatchedByLine(new Map());
    setOutcomeByLine(new Map());
    setHeardByLine(new Map());
    setOverriddenLines(new Set());
    startedAtRef.current = new Date().toISOString();

    const fail = (step: string, e: unknown): void => {
      const name = e instanceof Error ? e.name : 'Error';
      const msg = e instanceof Error ? e.message : String(e);
      setError(`${step}: ${name}: ${msg}`);
    };

    try {
      setLoadingStep('loading instrumental…');
      const player = new Player();
      const fileUrl = `file:///${project.instrumentalPath.replace(/\\/g, '/')}`;
      try {
        await player.load(fileUrl);
      } catch (e) {
        fail('load instrumental', e);
        await teardown(false);
        return false;
      }
      playerRef.current = player;

      let recognizer: RecognizerLike;
      let whisperInitialPrompt: string | undefined;
      if (settings.asrEngine === 'whisper') {
        const api = (window as unknown as {
          lyricApi?: { whisperIsReady?: () => Promise<{ ready: boolean }> };
        }).lyricApi;
        const status = await api?.whisperIsReady?.().catch(() => undefined);
        const warm = !!status?.ready;
        setLoadingStep(
          warm
            ? 'connecting to Whisper recognizer…'
            : 'loading Whisper sidecar (first run downloads model, ~140 MB)…'
        );
        whisperInitialPrompt = settings.whisperLyricPrompt
          ? lines
              .map((l) => l.text)
              .filter(Boolean)
              .slice(0, 40)
              .join(' ')
              .slice(0, 800)
          : undefined;
        const whisper = new WhisperRecognizer({
          model: settings.whisperModel,
          compute: settings.whisperCompute,
          initialPrompt: whisperInitialPrompt,
          onWord: (w) => {
            bumpAsrWordCount();
            schedulerRef.current?.pushHeard(w);
          },
          onError: (err) => setError(err.message),
          onOverloaded: (overloaded) => {
            // Soft signal — the sidecar trims oldest audio and recovers on
            // its own when transcribe catches up. Show it as a transient
            // dot in the ASR pill instead of a sticky error.
            setAsrOverloaded(overloaded);
          }
        });
        try {
          await whisper.start();
        } catch (e) {
          fail('whisper sidecar', e);
          await teardown(false);
          return false;
        }
        recognizer = whisper;
      } else if (settings.voskModelUrl) {
        setLoadingStep('loading recognizer model (first time may take ~30s)…');
        const real = new VoskWordRecognizer({
          modelUrl: settings.voskModelUrl,
          sampleRate: 16000,
          onWord: (w) => {
            bumpAsrWordCount();
            schedulerRef.current?.pushHeard(w);
          },
          onError: (err) => setError(err.message)
        });
        try {
          await real.start();
        } catch (e) {
          fail('vosk model load', e);
          await teardown(false);
          return false;
        }
        recognizer = real;
      } else {
        const stub = new VoskRecognizer({
          onWord: (w) => {
            bumpAsrWordCount();
            schedulerRef.current?.pushHeard(w);
          }
        });
        stub.start();
        recognizer = stub;
      }
      recognizer.setActive(false);
      voskRef.current = recognizer;

      setLoadingStep('starting microphone…');
      const mic = new MicCapture();
      mic.setMuted(true);
      try {
        await mic.start({
          deviceId: settings.preferredMicDeviceId,
          echoCancellation: settings.micEchoCancellation,
          noiseSuppression: settings.micNoiseSuppression,
          autoGainControl: settings.micAutoGainControl,
          onAudio: (pcm, rate) => {
            recognizer.pushPcm(pcm, rate);
          },
          onRawAudio: (frame, rate) => {
            if (bufferingRef.current) {
              // Frame is already a fresh copy from the worklet; safe to keep.
              rawChunksRef.current.push(frame);
              rawSampleRateRef.current = rate;
            }
          },
          onLevel: (rms) => {
            micLevelLatestRef.current = rms;
            if (micLevelRafRef.current == null) {
              micLevelRafRef.current = requestAnimationFrame(() => {
                micLevelRafRef.current = null;
                setMicLevel(micLevelLatestRef.current);
              });
            }
          }
        });
      } catch (e) {
        fail('microphone', e);
        await teardown(false);
        return false;
      }
      micRef.current = mic;

      const sched = new LineScheduler({
        words: project.alignment,
        toleranceMs: tolerance,
        fuzzyThreshold: settings.fuzzyThreshold,
        lineMatchThreshold: settings.lineMatchThreshold,
        asrMaxLatencyMs: ASR_MAX_LATENCY_MS[settings.asrEngine],
        getNowMs: () => player.getCurrentMs() + project.globalOffsetMs,
        onLineEnter: (line) => setActiveLineIdx(line.lineIdx),
        onWordMatch: (line, idx) => {
          setMatchedByLine((prev) => {
            const next = new Map(prev);
            const set = new Set(next.get(line.lineIdx) ?? []);
            set.add(idx);
            next.set(line.lineIdx, set);
            return next;
          });
        },
        onLinePass: (line, _matched, heardInLine) => {
          setOutcomeByLine((prev) => {
            const next = new Map(prev);
            next.set(line.lineIdx, 'pass');
            return next;
          });
          setHeardByLine((prev) => {
            const next = new Map(prev);
            next.set(line.lineIdx, heardInLine);
            return next;
          });
          flashFor('good');
        },
        onLineMiss: (_line, _missing, miss: MissEvent, heardInLine) => {
          setOutcomeByLine((prev) => {
            const next = new Map(prev);
            next.set(miss.lineIdx, 'miss');
            return next;
          });
          setHeardByLine((prev) => {
            const next = new Map(prev);
            next.set(miss.lineIdx, heardInLine);
            return next;
          });
          pushMiss(miss);
          flashFor('bad');
        },
        onLineHeard: (line, heardInLine) => {
          setHeardByLine((prev) => {
            const next = new Map(prev);
            next.set(line.lineIdx, heardInLine);
            return next;
          });
        }
      });
      sched.pause();
      sched.start();
      schedulerRef.current = sched;
      setLoadingStep(null);
      return true;
    } catch (e) {
      setLoadingStep(null);
      fail('setup', e);
      await teardown(false);
      return false;
    }
  };

  const onCountdownDone = async (): Promise<void> => {
    setShowCountdown(false);
    try {
      await playerRef.current?.play();
      // Reset must complete BEFORE we unmute the mic; otherwise stale
      // pre-reset PCM could be conflated with the new song's audio.
      await voskRef.current?.markPlaybackStart?.();
      schedulerRef.current?.resume();
      micRef.current?.setMuted(false);
      voskRef.current?.setActive(true);
      bufferingRef.current = true;
      if (recordingStartedAtMsRef.current == null) {
        recordingStartedAtMsRef.current = Date.now();
      }
      setRecording('recording');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      await teardown(false);
    }
  };

  const handleRecord = async (): Promise<void> => {
    setLoadingStep('preparing…');
    if (!(await setup())) return;
    if (settings.countdownSeconds > 0) {
      setRecording('counting-down');
      setShowCountdown(true);
    } else {
      await onCountdownDone();
    }
  };

  const handlePause = (): void => {
    playerRef.current?.pause();
    schedulerRef.current?.pause();
    micRef.current?.setMuted(true);
    voskRef.current?.setActive(false);
    bufferingRef.current = false;
    setFlash('neutral');
    setRecording('paused');
  };

  const handleResume = async (): Promise<void> => {
    try {
      await playerRef.current?.play();
      schedulerRef.current?.resume();
      micRef.current?.setMuted(false);
      voskRef.current?.setActive(true);
      bufferingRef.current = true;
      setRecording('recording');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const teardown = async (save: boolean): Promise<void> => {
    bufferingRef.current = false;
    schedulerRef.current?.stop();
    schedulerRef.current = null;
    if (voskRef.current) {
      await voskRef.current.stop();
      voskRef.current = null;
    }
    if (micRef.current) {
      await micRef.current.stop();
      micRef.current = null;
    }
    playerRef.current?.stop();
    playerRef.current = null;
    setFlash('neutral');
    setShowCountdown(false);
    if (micLevelRafRef.current != null) {
      cancelAnimationFrame(micLevelRafRef.current);
      micLevelRafRef.current = null;
    }
    setMicLevel(0);
    micLevelLatestRef.current = 0;
    asrWordCountRef.current = 0;
    setAsrWordCount(0);
    setAsrOverloaded(false);

    // Snapshot + clear the captured raw audio buffer regardless of save
    // flag so the next session starts clean.
    const capturedChunks = rawChunksRef.current;
    const capturedSampleRate = rawSampleRateRef.current;
    rawChunksRef.current = [];

    if (save) {
      const totalLines = lines.length;
      const session: SessionRecord = {
        id: `sess-${Date.now()}`,
        songId: project.id,
        startedAt: startedAtRef.current,
        endedAt: new Date().toISOString(),
        misses,
        totalWords: totalLines,
        accuracy: totalLines ? 1 - misses.length / totalLines : 0
      };
      await window.lyricApi.saveSession(project.id, session);
      await window.lyricApi.exportSessionReport(project.id, session);

      // Persist the user's vocal take at the mic's native sample rate
      // for crisp playback. The saved file is a 16-bit PCM WAV (the
      // diagnostic CLI resamples on the fly via ffmpeg if needed for
      // the Whisper sidecar). Best-effort: surface errors but don't
      // fail the session-save flow.
      const totalSamples = capturedChunks.reduce(
        (acc, c) => acc + c.length,
        0
      );
      if (totalSamples > 0) {
        try {
          const wav = encodeWavFloat32(capturedChunks, {
            sampleRate: capturedSampleRate,
            channels: 1
          });
          const startedMs = recordingStartedAtMsRef.current;
          const suffix =
            startedMs != null ? formatTimeOfDayForFilename(startedMs) : session.id;
          await window.lyricApi.saveRecording(project.id, suffix, wav);
        } catch (e) {
          setError(
            'Failed to save recording: ' +
              (e instanceof Error ? e.message : String(e))
          );
        }
      }
    }
    recordingStartedAtMsRef.current = null;
  };

  const handleStop = async (): Promise<void> => {
    const wasActive = recording === 'recording' || recording === 'paused';
    await teardown(wasActive);
    setRecording('stopped');
  };

  const isActive =
    recording === 'recording' || recording === 'paused' || recording === 'counting-down';

  const activeLine = activeLineIdx >= 0 ? lines.find((l) => l.lineIdx === activeLineIdx) : null;
  const activeMatched = matchedByLine.get(activeLineIdx) ?? new Set<number>();

  return (
    <div>
      <div className={`flash ${flash}`}>
        <div className="muted" style={{ fontSize: 12 }}>
          {project.title} • {project.timingMode === 'userKaraoke' ? 'user karaoke' : 'auto-stripped'}
          {' • '}±{tolerance} ms • line pass {(settings.lineMatchThreshold * 100).toFixed(0)}%
          {recording === 'paused' ? ' • paused' : ''}
        </div>
        <div className="currentWord" style={{ minHeight: 64 }}>
          {activeLine ? activeLine.text : '—'}
        </div>
        {activeLine && (
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {activeLine.words.map((w, i) => (
              <span
                key={i}
                title={w}
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  background: activeMatched.has(i) ? 'var(--good)' : '#3a3f4a',
                  display: 'inline-block'
                }}
              />
            ))}
          </div>
        )}
        <div className="row">
          {!isActive && (
            <>
              <button
                className="primary"
                onClick={handleRecord}
                disabled={loadingStep !== null}
              >
                {loadingStep ? '⏳ ' + loadingStep : '● Record'}
              </button>
              <button
                onClick={() => void handleRealign()}
                disabled={realigning || loadingStep !== null}
                title="Re-run forced alignment (e.g., after fixing the lyrics or to recompute timestamps with leading-silence detection)."
              >
                {realigning ? 'Re-aligning…' : '↻ Re-align lyrics'}
              </button>
            </>
          )}
          {recording === 'recording' && (
            <>
              <button onClick={handlePause}>❚❚ Pause</button>
              <button onClick={handleStop}>■ Stop</button>
            </>
          )}
          {recording === 'paused' && (
            <>
              <button className="primary" onClick={handleResume}>
                ▶ Resume
              </button>
              <button onClick={handleStop}>■ Stop</button>
            </>
          )}
          {recording === 'counting-down' && <span className="muted">Counting down…</span>}
          {(recording === 'recording' || recording === 'paused') && (
            <span
              className="muted"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}
              title="Mic input level — if this stays at zero while you speak, your mic isn't being heard."
            >
              🎤
              <span
                style={{
                  display: 'inline-block',
                  width: 80,
                  height: 8,
                  background: '#222',
                  borderRadius: 4,
                  overflow: 'hidden'
                }}
              >
                <span
                  style={{
                    display: 'block',
                    height: '100%',
                    width: `${Math.min(100, Math.round(micLevel * 400))}%`,
                    background: micLevel > 0.02 ? 'var(--good, #4ade80)' : '#555',
                    transition: 'width 60ms linear'
                  }}
                />
              </span>
            </span>
          )}
          {(recording === 'recording' || recording === 'paused') && (
            <span
              className="muted"
              style={{ fontSize: 12 }}
              title="Words emitted by the recognizer since recording started. If this stays at 0 while the mic bar is green, the recognizer (not the mic) is the broken link."
            >
              ASR: {settings.asrEngine} · {asrWordCount} word{asrWordCount === 1 ? '' : 's'}
              {asrOverloaded && (
                <span
                  title="Recognizer is briefly behind — oldest audio is being dropped. Self-recovers."
                  style={{ color: '#facc15', marginLeft: 4 }}
                >
                  ⚠
                </span>
              )}
            </span>
          )}
          <span className="muted">
            {misses.length} line miss{misses.length === 1 ? '' : 'es'} so far
          </span>
        </div>
        {error && <div style={{ color: 'var(--bad)' }}>{error}</div>}
        {!settings.voskModelUrl && (
          <div className="muted" style={{ fontSize: 11 }}>
            Tip: configure a Vosk model URL in Settings to see transcribed
            words underneath each lyric line. Without one, audio is detected
            but not transcribed (shown as •).
          </div>
        )}
      </div>

      <div className="lyric-scroll">
        {lines.length === 0 && (
          <div className="muted">
            No alignment available. Upload the song again so we can align lyrics.
          </div>
        )}
        {lines.map((ln) => {
          const isCur = ln.lineIdx === activeLineIdx;
          const outcome = outcomeByLine.get(ln.lineIdx);
          const overridden = overriddenLines.has(ln.lineIdx);
          const cls =
            'lyric-line ' +
            (isCur ? 'active ' : '') +
            (outcome === 'pass' ? 'line-pass' : outcome === 'miss' ? 'line-miss' : '');
          const heardWords = heardByLine.get(ln.lineIdx);
          const heardDisplay = formatHeard(heardWords);
          return (
            <div key={ln.lineIdx} className={cls}>
              <div>{ln.text}</div>
              {(heardWords && heardWords.length > 0) || outcome === 'miss' ? (
                <div
                  className="muted"
                  style={{
                    fontSize: 12,
                    marginTop: 2,
                    display: 'flex',
                    gap: 8,
                    alignItems: 'center',
                    flexWrap: 'wrap'
                  }}
                >
                  <span>
                    heard: <em>{heardDisplay}</em>
                  </span>
                  {outcome === 'miss' && !overridden && (
                    <button
                      onClick={() => handleMarkCorrect(ln.lineIdx)}
                      style={{ fontSize: 11, padding: '2px 6px' }}
                      title="Mark this line as correct (removes the miss from your session report)."
                    >
                      ✓ I was right
                    </button>
                  )}
                  {overridden && <span style={{ color: 'var(--good)' }}>(overridden)</span>}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {showCountdown && (
        <CountdownOverlay
          seconds={settings.countdownSeconds}
          onDone={() => void onCountdownDone()}
        />
      )}
    </div>
  );
};

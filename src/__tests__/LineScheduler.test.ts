import { describe, it, expect } from 'vitest';
import { LineScheduler, LineSchedulerLine } from '../matching/LineScheduler';
import { AlignedWord, MissEvent } from '../../shared/types';

interface Harness {
  sched: LineScheduler;
  passed: { line: LineSchedulerLine; matched: number }[];
  missed: { line: LineSchedulerLine; missing: string[]; miss: MissEvent }[];
  matches: { lineIdx: number; wordIdx: number; heard: string }[];
  enters: number[];
  tick: () => void;
}

function makeSched(
  words: AlignedWord[],
  opts: { tol?: number; threshold?: number; clock: { now: number } }
): Harness {
  const passed: Harness['passed'] = [];
  const missed: Harness['missed'] = [];
  const matches: Harness['matches'] = [];
  const enters: number[] = [];
  const sched = new LineScheduler({
    words,
    toleranceMs: opts.tol ?? 200,
    fuzzyThreshold: 0.8,
    lineMatchThreshold: opts.threshold ?? 0.8,
    getNowMs: () => opts.clock.now,
    onLineEnter: (l) => enters.push(l.lineIdx),
    onWordMatch: (l, idx, heard) => matches.push({ lineIdx: l.lineIdx, wordIdx: idx, heard }),
    onLinePass: (l, n) => passed.push({ line: l, matched: n }),
    onLineMiss: (l, missing, miss) => missed.push({ line: l, missing, miss })
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tick = (): void => (sched as any).tick();
  return { sched, passed, missed, matches, enters, tick };
}

const W = (word: string, startMs: number, endMs: number, lineIdx: number): AlignedWord => ({
  word,
  startMs,
  endMs,
  lineIdx
});

const line0: AlignedWord[] = [W('hello', 1000, 2000, 0), W('world', 1000, 2000, 0)];
const line1: AlignedWord[] = [W('its', 3000, 4000, 1), W('me', 3000, 4000, 1)];
const twoLines = [...line0, ...line1];

describe('LineScheduler', () => {
  it('passes a line when all expected words are heard (>=80%)', () => {
    const clock = { now: 0 };
    const h = makeSched(line0, { clock });
    h.sched.pushHeard({ word: 'hello', startMs: 1100, endMs: 1300 });
    h.sched.pushHeard({ word: 'world', startMs: 1500, endMs: 1800 });
    clock.now = 1500;
    h.tick();
    clock.now = 2300; // past endMs + tol
    h.tick();
    expect(h.passed).toHaveLength(1);
    expect(h.passed[0].matched).toBe(2);
    expect(h.missed).toHaveLength(0);
    expect(h.matches.map((m) => m.wordIdx)).toEqual([0, 1]);
  });

  it('passes when exactly threshold met (1/2 with threshold 0.5)', () => {
    const clock = { now: 0 };
    const h = makeSched(line0, { clock, threshold: 0.5 });
    h.sched.pushHeard({ word: 'hello', startMs: 1100, endMs: 1300 });
    clock.now = 1500;
    h.tick();
    clock.now = 2300;
    h.tick();
    expect(h.passed).toHaveLength(1);
    expect(h.missed).toHaveLength(0);
  });

  it('fails when below threshold and lists missing words', () => {
    const clock = { now: 0 };
    const h = makeSched(line0, { clock, threshold: 0.8 });
    h.sched.pushHeard({ word: 'hello', startMs: 1100, endMs: 1300 });
    clock.now = 2300;
    h.tick();
    expect(h.passed).toHaveLength(0);
    expect(h.missed).toHaveLength(1);
    expect(h.missed[0].missing).toEqual(['world']);
    expect(h.missed[0].miss.reason).toBe('wrong');
  });

  it('reports `missing` reason when nothing was heard for the line', () => {
    const clock = { now: 0 };
    const h = makeSched(line0, { clock });
    clock.now = 2300;
    h.tick();
    expect(h.missed).toHaveLength(1);
    expect(h.missed[0].miss.reason).toBe('missing');
    expect(h.missed[0].missing).toEqual(['hello', 'world']);
  });

  it('matches words out of order within a line', () => {
    const clock = { now: 0 };
    const h = makeSched(line0, { clock });
    h.sched.pushHeard({ word: 'world', startMs: 1100, endMs: 1300 });
    h.sched.pushHeard({ word: 'hello', startMs: 1500, endMs: 1800 });
    clock.now = 1500;
    h.tick();
    clock.now = 2300;
    h.tick();
    expect(h.passed).toHaveLength(1);
  });

  it('ignores heard words outside any line window', () => {
    const clock = { now: 0 };
    const h = makeSched(twoLines, { clock });
    h.sched.pushHeard({ word: 'hello', startMs: 500, endMs: 600 }); // before line0 - tol
    clock.now = 500;
    h.tick();
    expect(h.matches).toHaveLength(0);
  });

  it('routes a heard word to the line whose window it falls in', () => {
    const clock = { now: 0 };
    const h = makeSched(twoLines, { clock });
    h.sched.pushHeard({ word: 'me', startMs: 3100, endMs: 3300 });
    clock.now = 3200;
    h.tick();
    expect(h.matches).toHaveLength(1);
    expect(h.matches[0].lineIdx).toBe(1);
  });

  it('pause/resume drops heard words received while paused', () => {
    const clock = { now: 0 };
    const h = makeSched(line0, { clock });
    h.sched.pause();
    h.sched.pushHeard({ word: 'hello', startMs: 1100, endMs: 1300 });
    h.sched.pushHeard({ word: 'world', startMs: 1500, endMs: 1800 });
    h.sched.resume();
    clock.now = 2300;
    h.tick();
    expect(h.passed).toHaveLength(0);
    expect(h.missed).toHaveLength(1);
  });

  it('asrMaxLatencyMs delays line resolution and lets late words still land', () => {
    const clock = { now: 0 };
    const passed: LineSchedulerLine[] = [];
    const missed: LineSchedulerLine[] = [];
    const sched = new LineScheduler({
      words: line0,
      toleranceMs: 200,
      fuzzyThreshold: 0.8,
      lineMatchThreshold: 0.8,
      asrMaxLatencyMs: 1500,
      getNowMs: () => clock.now,
      onLineEnter: () => {},
      onWordMatch: () => {},
      onLinePass: (l) => passed.push(l),
      onLineMiss: (l) => missed.push(l)
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tick = (): void => (sched as any).tick();

    // At endMs + tol = 2200ms: a Vosk-style scheduler would resolve here.
    // With a 1500ms grace, resolution must be deferred.
    clock.now = 2300;
    tick();
    expect(passed).toHaveLength(0);
    expect(missed).toHaveLength(0);

    // Late-arriving words (typical for Whisper batched ASR) should still
    // land into the line because the line isn't resolved yet.
    sched.pushHeard({ word: 'hello', startMs: 1100, endMs: 1300 });
    sched.pushHeard({ word: 'world', startMs: 1500, endMs: 1800 });
    tick();
    expect(passed).toHaveLength(0);

    // Past endMs + tol + grace = 2000 + 200 + 1500 = 3700: resolves now.
    clock.now = 3800;
    tick();
    expect(passed).toHaveLength(1);
    expect(missed).toHaveLength(0);
  });

  it('fires onLineEnter once per line', () => {
    const clock = { now: 0 };
    const h = makeSched(twoLines, { clock });
    clock.now = 1500;
    h.tick();
    clock.now = 1700;
    h.tick();
    clock.now = 3500;
    h.tick();
    expect(h.enters).toEqual([0, 1]);
  });
});

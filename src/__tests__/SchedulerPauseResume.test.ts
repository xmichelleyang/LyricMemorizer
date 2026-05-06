import { describe, it, expect } from 'vitest';
import { Scheduler } from '../matching/Scheduler';
import { AlignedWord, MissEvent } from '../../shared/types';

function makeScheduler(words: AlignedWord[], opts: { tol?: number; clock: { now: number } }): {
  sched: Scheduler;
  matches: { idx: number; heard: string }[];
  misses: MissEvent[];
  enters: number[];
  tick: () => void;
} {
  const matches: { idx: number; heard: string }[] = [];
  const misses: MissEvent[] = [];
  const enters: number[] = [];
  const sched = new Scheduler({
    words,
    toleranceMs: opts.tol ?? 200,
    fuzzyThreshold: 0.8,
    getNowMs: () => opts.clock.now,
    onWordEnter: (idx) => enters.push(idx),
    onMatch: (idx, _w, heard) => matches.push({ idx, heard }),
    onMiss: (m) => misses.push(m)
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tick = (): void => (sched as any).tick();
  return { sched, matches, misses, enters, tick };
}

const W = (word: string, startMs: number, endMs: number, lineIdx = 0): AlignedWord => ({
  word,
  startMs,
  endMs,
  lineIdx
});

describe('Scheduler pause/resume', () => {
  it('does not advance state while paused', () => {
    const clock = { now: 0 };
    const { sched, tick, misses, matches } = makeScheduler(
      [W('hello', 100, 300), W('world', 400, 600)],
      { clock }
    );
    sched.pause();

    // Even though clock is way past both words, paused tick is a no-op.
    clock.now = 5000;
    tick();
    expect(misses).toHaveLength(0);
    expect(matches).toHaveLength(0);
  });

  it('drops heard words received during pause', () => {
    const clock = { now: 0 };
    const { sched, tick, matches, misses } = makeScheduler([W('hello', 100, 300)], {
      clock
    });
    sched.pause();
    sched.pushHeard({ word: 'hello', startMs: 150, endMs: 280 });
    sched.resume();
    clock.now = 1000;
    tick();
    // The heard word was discarded → expected word is recorded as a miss.
    expect(matches).toHaveLength(0);
    expect(misses).toHaveLength(1);
    expect(misses[0]).toMatchObject({ expected: 'hello', heard: null, reason: 'missing' });
  });

  it('continues normally after resume', () => {
    const clock = { now: 0 };
    const { sched, tick, matches } = makeScheduler([W('hello', 100, 300)], {
      clock,
      tol: 200
    });
    sched.pause();
    clock.now = 50;
    tick();
    sched.resume();
    sched.pushHeard({ word: 'hello', startMs: 150, endMs: 280 });
    clock.now = 250;
    tick();
    expect(matches).toEqual([{ idx: 0, heard: 'hello' }]);
  });
});

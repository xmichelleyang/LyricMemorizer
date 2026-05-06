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
    toleranceMs: opts.tol ?? 400,
    fuzzyThreshold: 0.8,
    getNowMs: () => opts.clock.now,
    onWordEnter: (idx) => enters.push(idx),
    onMatch: (idx, _w, heard) => matches.push({ idx, heard }),
    onMiss: (m) => misses.push(m)
  });
  // Don't call .start() - rAF isn't available in node. Drive tick manually.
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

describe('Scheduler', () => {
  it('marks missing words after their window passes', () => {
    const clock = { now: 0 };
    const { tick, misses } = makeScheduler(
      [W('hello', 100, 300), W('world', 400, 600)],
      { clock, tol: 100 }
    );
    clock.now = 0;
    tick();
    clock.now = 800;
    tick();
    expect(misses).toHaveLength(2);
    expect(misses[0]).toMatchObject({ expected: 'hello', heard: null, reason: 'missing' });
    expect(misses[1]).toMatchObject({ expected: 'world', heard: null, reason: 'missing' });
  });

  it('matches an exact heard word inside the tolerance window', () => {
    const clock = { now: 0 };
    const { tick, sched, matches, misses } = makeScheduler(
      [W('hello', 100, 300)],
      { clock, tol: 200 }
    );
    sched.pushHeard({ word: 'hello', startMs: 150, endMs: 290 });
    clock.now = 250;
    tick();
    expect(matches).toEqual([{ idx: 0, heard: 'hello' }]);
    clock.now = 1000;
    tick();
    expect(misses).toHaveLength(0);
  });

  it('matches via fuzzy similarity', () => {
    const clock = { now: 0 };
    const { tick, sched, matches } = makeScheduler([W('tonight', 0, 200)], { clock });
    sched.pushHeard({ word: 'tonigt', startMs: 80, endMs: 200 });
    clock.now = 200;
    tick();
    expect(matches).toHaveLength(1);
  });

  it('flags a wrong word that lands inside the window', () => {
    const clock = { now: 0 };
    const { tick, sched, misses } = makeScheduler(
      [W('remember', 100, 300)],
      { clock, tol: 100 }
    );
    sched.pushHeard({ word: 'december', startMs: 150, endMs: 280 });
    clock.now = 100;
    tick();
    clock.now = 1000;
    tick();
    expect(misses).toHaveLength(1);
    expect(misses[0]).toMatchObject({ expected: 'remember', reason: 'wrong' });
  });

  it('emits onWordEnter when crossing the start boundary', () => {
    const clock = { now: 0 };
    const { tick, enters } = makeScheduler(
      [W('a', 100, 200), W('b', 300, 400)],
      { clock }
    );
    clock.now = 50;
    tick();
    clock.now = 150;
    tick();
    clock.now = 350;
    tick();
    expect(enters).toEqual([0, 1]);
  });

  it('treats <spoken> placeholder as a timing-only hit', () => {
    const clock = { now: 0 };
    const { tick, sched, matches, misses } = makeScheduler(
      [W('mystery', 100, 300)],
      { clock, tol: 100 }
    );
    sched.pushHeard({ word: '<spoken>', startMs: 150, endMs: 280 });
    clock.now = 1000;
    tick();
    expect(matches).toHaveLength(1);
    expect(misses).toHaveLength(0);
  });
});

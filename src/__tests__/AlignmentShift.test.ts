import { describe, it, expect } from 'vitest';
import { AlignedWord } from '../../shared/types';
import { shiftAll, shiftLineStart, summarizeLines } from '../matching/alignmentEdit';

const W = (word: string, startMs: number, endMs: number, lineIdx: number): AlignedWord => ({
  word,
  startMs,
  endMs,
  lineIdx
});

describe('alignmentEdit', () => {
  const words: AlignedWord[] = [
    W('hello', 1000, 1300, 0),
    W('world', 1400, 1700, 0),
    W('its', 2500, 2700, 1),
    W('me', 2800, 3000, 1)
  ];

  it('summarizeLines groups by lineIdx and computes start/end', () => {
    const lines = summarizeLines(words);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ lineIdx: 0, text: 'hello world', startMs: 1000, endMs: 1700 });
    expect(lines[1]).toMatchObject({ lineIdx: 1, text: 'its me', startMs: 2500, endMs: 3000 });
  });

  it('shiftLineStart preserves intra-line offsets', () => {
    const out = shiftLineStart(words, 0, 1500);
    expect(out[0]).toMatchObject({ word: 'hello', startMs: 1500, endMs: 1800 });
    expect(out[1]).toMatchObject({ word: 'world', startMs: 1900, endMs: 2200 });
    expect(out[2]).toMatchObject({ word: 'its', startMs: 2500, endMs: 2700 });
  });

  it('shiftLineStart with negative delta still preserves offsets', () => {
    const out = shiftLineStart(words, 1, 2300);
    expect(out[2]).toMatchObject({ startMs: 2300, endMs: 2500 });
    expect(out[3]).toMatchObject({ startMs: 2600, endMs: 2800 });
  });

  it('shiftLineStart no-op when newStart matches old start', () => {
    const out = shiftLineStart(words, 0, 1000);
    expect(out).toEqual(words);
  });

  it('shiftAll applies delta to every word', () => {
    const out = shiftAll(words, -200);
    expect(out.map((w) => w.startMs)).toEqual([800, 1200, 2300, 2600]);
    expect(out.map((w) => w.endMs)).toEqual([1100, 1500, 2500, 2800]);
  });

  it('shiftAll with 0 returns equivalent array', () => {
    const out = shiftAll(words, 0);
    expect(out).toEqual(words);
  });
});

import { describe, it, expect } from 'vitest';
import { parseLrc, lrcToAlignedWords, lrcLinesToText } from '../lyrics/lrcParse';

describe('parseLrc', () => {
  it('parses mm:ss.xx and mm:ss.xxx', () => {
    const lrc = `[00:14.50]Hello world\n[00:18.250]Its me`;
    const lines = parseLrc(lrc);
    expect(lines).toHaveLength(2);
    expect(lines[0].startMs).toBe(14_500);
    expect(lines[0].words).toEqual(['hello', 'world']);
    expect(lines[1].startMs).toBe(18_250);
    expect(lines[1].words).toEqual(['its', 'me']);
  });

  it('strips punctuation and lowercases', () => {
    const lrc = `[00:01.00]Hello, World!`;
    const [ln] = parseLrc(lrc);
    expect(ln.words).toEqual(['hello', 'world']);
  });

  it('skips metadata lines', () => {
    const lrc = `[ar: Adele]\n[ti: Hello]\n[00:01.00]Hello`;
    const lines = parseLrc(lrc);
    expect(lines).toHaveLength(1);
    expect(lines[0].words).toEqual(['hello']);
  });

  it('skips empty/timestamp-only lines', () => {
    const lrc = `[00:01.00]\n[00:02.00]Hi`;
    const lines = parseLrc(lrc);
    expect(lines).toHaveLength(1);
    expect(lines[0].startMs).toBe(2000);
  });

  it('expands multi-timestamp lines into separate entries', () => {
    const lrc = `[00:01.00][00:30.00]Chorus line`;
    const lines = parseLrc(lrc);
    expect(lines).toHaveLength(2);
    expect(lines[0].startMs).toBe(1000);
    expect(lines[1].startMs).toBe(30_000);
    expect(lines[0].words).toEqual(['chorus', 'line']);
  });

  it('sorts lines by time', () => {
    const lrc = `[00:30.00]Late\n[00:01.00]Early`;
    const lines = parseLrc(lrc);
    expect(lines.map((l) => l.startMs)).toEqual([1000, 30_000]);
    expect(lines.map((l) => l.lineIdx)).toEqual([0, 1]);
  });

  it('keeps apostrophes inside words', () => {
    const lrc = `[00:01.00]It's me`;
    const [ln] = parseLrc(lrc);
    expect(ln.words).toEqual(["it's", 'me']);
  });
});

describe('lrcToAlignedWords', () => {
  it('uses next line start as endMs', () => {
    const lines = parseLrc(`[00:01.00]hello world\n[00:05.00]goodbye`);
    const out = lrcToAlignedWords(lines);
    expect(out[0]).toMatchObject({ word: 'hello', startMs: 1000, endMs: 5000, lineIdx: 0 });
    expect(out[1]).toMatchObject({ word: 'world', startMs: 1000, endMs: 5000, lineIdx: 0 });
    expect(out[2]).toMatchObject({ word: 'goodbye', startMs: 5000, lineIdx: 1 });
  });

  it('uses totalDurationMs for last line end', () => {
    const lines = parseLrc(`[00:01.00]hello\n[00:05.00]end`);
    const out = lrcToAlignedWords(lines, 10_000);
    expect(out[1].endMs).toBe(10_000);
  });

  it('falls back to startMs+4s for last line when no duration given', () => {
    const lines = parseLrc(`[00:01.00]hello`);
    const out = lrcToAlignedWords(lines);
    expect(out[0].endMs).toBe(5000);
  });
});

describe('lrcLinesToText', () => {
  it('joins original lyric text with newlines', () => {
    const lines = parseLrc(`[00:01.00]Hello, World!\n[00:05.00]Its me`);
    expect(lrcLinesToText(lines)).toBe('Hello, World!\nIts me');
  });
});

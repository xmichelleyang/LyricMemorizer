import { describe, it, expect } from 'vitest';
import { colorWord, heardMatches, renderLineResult } from '../../cli/render';

const noColor = { color: false, fuzzyThreshold: 0.8 };

describe('heardMatches', () => {
  it('matches exact normalized word', () => {
    expect(heardMatches('Hello', ['hello', 'world'], 0.8)).toBe(true);
  });
  it('matches fuzzy', () => {
    // similarity('hello','helo') = 1 - 1/5 = 0.8 → matches at 0.8
    expect(heardMatches('helo', ['hello'], 0.8)).toBe(true);
  });
  it('rejects unrelated', () => {
    expect(heardMatches('xyz', ['hello'], 0.8)).toBe(false);
  });
  it('rejects empty heard', () => {
    expect(heardMatches('', ['hello'], 0.8)).toBe(false);
  });
});

describe('colorWord', () => {
  it('plain text when color off', () => {
    expect(colorWord('hello', ['hello'], noColor)).toBe('hello');
    expect(colorWord('xyz', ['hello'], noColor)).toBe('xyz');
  });
  it('wraps in ANSI when color on', () => {
    const ok = colorWord('hello', ['hello'], { color: true, fuzzyThreshold: 0.8 });
    const bad = colorWord('xyz', ['hello'], { color: true, fuzzyThreshold: 0.8 });
    expect(ok).toMatch(/\x1b\[32m/);
    expect(bad).toMatch(/\x1b\[31m/);
  });
});

describe('renderLineResult', () => {
  const expectedWords = ['hello', 'world'];
  const base = {
    lineNumber: 1,
    expectedWords,
    expectedText: 'Hello world',
    heardWords: ['hello', 'world'],
    passed: true
  };

  it('shows pass with HEARD + LINE rows (plain)', () => {
    const out = renderLineResult(base, noColor);
    expect(out).toContain('HEARD: hello world');
    expect(out).toContain('LINE : Hello world');
    expect(out).toContain('✓');
  });
  it('shows miss when not passed', () => {
    const out = renderLineResult({ ...base, passed: false, heardWords: ['hello', 'xyz'] }, noColor);
    expect(out).toContain('HEARD: hello xyz');
    expect(out).toContain('LINE : Hello world');
    expect(out).toContain('✗');
  });
  it('shows (silence) when nothing heard', () => {
    const out = renderLineResult({ ...base, passed: false, heardWords: [] }, noColor);
    expect(out).toContain('HEARD: (silence)');
  });
  it('colors words individually with ANSI on', () => {
    const out = renderLineResult(
      { ...base, heardWords: ['hello', 'xyz'], passed: false },
      { color: true, fuzzyThreshold: 0.8 }
    );
    expect(out).toMatch(/\x1b\[32mhello\x1b\[0m/);
    expect(out).toMatch(/\x1b\[31mxyz\x1b\[0m/);
  });
});

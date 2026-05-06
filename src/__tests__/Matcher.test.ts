import { describe, it, expect } from 'vitest';
import { compareWord, normalizeWord, similarity } from '../matching/Matcher';

describe('similarity', () => {
  it('is 1 for identical strings', () => {
    expect(similarity('hello', 'hello')).toBe(1);
  });
  it('is 0 when one is empty', () => {
    expect(similarity('', 'hello')).toBe(0);
    expect(similarity('hello', '')).toBe(0);
  });
  it('handles single-edit substitutions', () => {
    expect(similarity('cat', 'bat')).toBeCloseTo(2 / 3, 3);
  });
  it('handles insertions', () => {
    expect(similarity('night', 'nights')).toBeCloseTo(5 / 6, 3);
  });
});

describe('normalizeWord', () => {
  it('lowercases and strips punctuation', () => {
    expect(normalizeWord('Hello,')).toBe('hello');
    expect(normalizeWord("DON'T")).toBe("don't");
  });
});

describe('compareWord', () => {
  it('matches exact', () => {
    expect(compareWord('remember', 'remember', 0.8).matched).toBe(true);
  });
  it('matches case-insensitively with punctuation', () => {
    expect(compareWord('Remember,', 'REMEMBER', 0.8).matched).toBe(true);
  });
  it('matches near-misses above threshold', () => {
    expect(compareWord('tonight', 'tonigt', 0.8).matched).toBe(true);
  });
  it('rejects far-off words', () => {
    expect(compareWord('december', 'remember', 0.9).matched).toBe(false);
  });
  it('treats <spoken> as a hit (timing only)', () => {
    expect(compareWord('whatever', '<spoken>', 0.8).matched).toBe(true);
  });
  it('rejects empty heard', () => {
    expect(compareWord('hi', '', 0.8).matched).toBe(false);
  });
});

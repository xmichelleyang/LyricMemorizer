import { describe, it, expect } from 'vitest';
import { slugifyTitle } from '../../shared/slug';

describe('slugifyTitle', () => {
  it('lowercases and dashes spaces', () => {
    expect(slugifyTitle('Radiohead Creep')).toBe('radiohead-creep');
  });

  it('collapses runs of non-alphanumerics', () => {
    expect(slugifyTitle("Don't Stop Me!! 2.0")).toBe('don-t-stop-me-2-0');
  });

  it('trims leading/trailing dashes', () => {
    expect(slugifyTitle('---hello---')).toBe('hello');
  });

  it('caps length at 60 chars', () => {
    const long = 'a'.repeat(100);
    expect(slugifyTitle(long).length).toBe(60);
  });

  it('returns "untitled" for empty/whitespace/null/undefined', () => {
    expect(slugifyTitle('')).toBe('untitled');
    expect(slugifyTitle('   ')).toBe('untitled');
    expect(slugifyTitle(null)).toBe('untitled');
    expect(slugifyTitle(undefined)).toBe('untitled');
    expect(slugifyTitle('!!!')).toBe('untitled');
  });
});

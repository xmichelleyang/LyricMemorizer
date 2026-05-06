import { AlignedWord } from '../../shared/types';

export interface LineSummary {
  lineIdx: number;
  text: string;
  startMs: number;
  endMs: number;
  wordIndices: number[];
}

export function summarizeLines(words: AlignedWord[]): LineSummary[] {
  const byLine = new Map<number, LineSummary>();
  words.forEach((w, i) => {
    let s = byLine.get(w.lineIdx);
    if (!s) {
      s = { lineIdx: w.lineIdx, text: '', startMs: w.startMs, endMs: w.endMs, wordIndices: [] };
      byLine.set(w.lineIdx, s);
    }
    s.text = s.text ? `${s.text} ${w.word}` : w.word;
    s.startMs = Math.min(s.startMs, w.startMs);
    s.endMs = Math.max(s.endMs, w.endMs);
    s.wordIndices.push(i);
  });
  return Array.from(byLine.values()).sort((a, b) => a.lineIdx - b.lineIdx);
}

export function shiftLineStart(
  words: AlignedWord[],
  lineIdx: number,
  newStartMs: number
): AlignedWord[] {
  const lineWords = words.filter((w) => w.lineIdx === lineIdx);
  if (lineWords.length === 0) return words.slice();
  const oldStart = Math.min(...lineWords.map((w) => w.startMs));
  const delta = newStartMs - oldStart;
  if (delta === 0) return words.slice();
  return words.map((w) =>
    w.lineIdx === lineIdx
      ? { ...w, startMs: w.startMs + delta, endMs: w.endMs + delta }
      : w
  );
}

export function shiftAll(words: AlignedWord[], deltaMs: number): AlignedWord[] {
  if (deltaMs === 0) return words.slice();
  return words.map((w) => ({ ...w, startMs: w.startMs + deltaMs, endMs: w.endMs + deltaMs }));
}

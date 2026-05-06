import { AlignedWord } from '../../shared/types';

export interface LrcLine {
  lineIdx: number;
  startMs: number;
  text: string;
  words: string[];
}

const META_RE = /^\[(ar|ti|al|au|by|offset|length|re|tool|ve|hash):/i;
const TS_RE = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, ''))
    .filter((w) => w.length > 0);
}

export function parseLrc(text: string): LrcLine[] {
  const out: LrcLine[] = [];
  const rawLines = text.split(/\r?\n/);
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (META_RE.test(trimmed)) continue;

    const stamps: number[] = [];
    let m: RegExpExecArray | null;
    TS_RE.lastIndex = 0;
    while ((m = TS_RE.exec(trimmed))) {
      const mins = Number(m[1]);
      const secs = Number(m[2]);
      const fracStr = m[3] ?? '0';
      const frac = Number((fracStr + '000').slice(0, 3));
      stamps.push(mins * 60_000 + secs * 1_000 + frac);
    }
    if (stamps.length === 0) continue;

    const lyric = trimmed.replace(TS_RE, '').trim();
    if (!lyric) continue;
    const words = tokenize(lyric);
    if (words.length === 0) continue;

    for (const startMs of stamps) {
      out.push({ lineIdx: 0, startMs, text: lyric, words });
    }
  }
  out.sort((a, b) => a.startMs - b.startMs);
  return out.map((ln, i) => ({ ...ln, lineIdx: i }));
}

export function lrcToAlignedWords(lines: LrcLine[], totalDurationMs?: number): AlignedWord[] {
  const out: AlignedWord[] = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const next = lines[i + 1]?.startMs;
    const fallback =
      totalDurationMs && totalDurationMs > ln.startMs ? totalDurationMs : ln.startMs + 4000;
    const endMs = next ?? fallback;
    for (const w of ln.words) {
      out.push({ word: w, startMs: ln.startMs, endMs, lineIdx: ln.lineIdx });
    }
  }
  return out;
}

export function lrcLinesToText(lines: LrcLine[]): string {
  return lines.map((l) => l.text).join('\n');
}

import { AlignedWord, MissEvent } from '../../shared/types';
import { RecognizerWord } from '../audio/VoskRecognizer';
import { compareWord, normalizeWord } from './Matcher';

export interface LineSchedulerLine {
  lineIdx: number;
  startMs: number;
  endMs: number;
  words: string[];
  text: string;
}

export interface LineSchedulerOptions {
  words: AlignedWord[];
  toleranceMs: number;
  fuzzyThreshold: number;
  /** Fraction (0..1) of expected words that must match for a line to pass. */
  lineMatchThreshold: number;
  /**
   * Extra grace (ms) added to the resolution deadline of each line. Use this
   * to absorb the inherent batch latency of an asynchronous ASR engine like
   * Whisper, where word events arrive a chunk-window after the audio they
   * describe. Default 0 (matches Vosk's near-real-time streaming).
   */
  asrMaxLatencyMs?: number;
  /** Returns current playback position in milliseconds. */
  getNowMs: () => number;
  onLineEnter: (line: LineSchedulerLine) => void;
  /** Fired each time a heard word newly matches an unmatched expected word in the active line. */
  onWordMatch: (line: LineSchedulerLine, expectedIdxInLine: number, heard: string) => void;
  onLinePass: (line: LineSchedulerLine, matchedCount: number, heardInLine: string[]) => void;
  onLineMiss: (
    line: LineSchedulerLine,
    missingWords: string[],
    miss: MissEvent,
    heardInLine: string[]
  ) => void;
  /**
   * Optional. Fires whenever a heard word lands in a line's window (matched
   * or not), with the cumulative list of heard words so far for that line.
   * Used by the UI to render the live "what I heard" transcript.
   */
  onLineHeard?: (line: LineSchedulerLine, heardInLine: string[]) => void;
}

interface LineState {
  matched: boolean[];
  resolved: boolean;
  matchedCount: number;
  heard: string[];
}

/** Build LineSchedulerLine[] from a flat AlignedWord[]. */
export function buildLines(words: AlignedWord[]): LineSchedulerLine[] {
  const map = new Map<number, LineSchedulerLine>();
  for (const w of words) {
    let line = map.get(w.lineIdx);
    if (!line) {
      line = {
        lineIdx: w.lineIdx,
        startMs: w.startMs,
        endMs: w.endMs,
        words: [],
        text: ''
      };
      map.set(w.lineIdx, line);
    }
    line.startMs = Math.min(line.startMs, w.startMs);
    line.endMs = Math.max(line.endMs, w.endMs);
    line.words.push(normalizeWord(w.word));
    line.text = line.text ? `${line.text} ${w.word}` : w.word;
  }
  return Array.from(map.values()).sort((a, b) => a.lineIdx - b.lineIdx);
}

/**
 * Line-level scheduler. For each line, collects heard words during
 * [start - tol, end + tol]. At line end + tol, scores it: pass if
 * `matched / expected >= lineMatchThreshold`, else miss.
 */
export class LineScheduler {
  private opts: LineSchedulerOptions;
  private lines: LineSchedulerLine[];
  private states: LineState[];
  private nextResolveIdx = 0;
  private activeIdx = -1;
  private rafId: number | null = null;
  private heardQueue: RecognizerWord[] = [];
  private paused = false;

  constructor(opts: LineSchedulerOptions) {
    this.opts = opts;
    this.lines = buildLines(opts.words);
    this.states = this.lines.map((l) => ({
      matched: l.words.map(() => false),
      resolved: false,
      matchedCount: 0,
      heard: []
    }));
  }

  start(): void {
    const tick = (): void => {
      this.tick();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  pushHeard(w: RecognizerWord): void {
    if (this.paused) return;
    this.heardQueue.push(w);
  }

  getLines(): LineSchedulerLine[] {
    return this.lines;
  }

  private findActiveLine(now: number, tol: number): number {
    for (let i = this.nextResolveIdx; i < this.lines.length; i++) {
      const ln = this.lines[i];
      if (now < ln.startMs - tol) return -1;
      if (now <= ln.endMs + tol) return i;
    }
    return -1;
  }

  private tryMatchInLine(lineIdx: number, heard: RecognizerWord): boolean {
    const line = this.lines[lineIdx];
    const state = this.states[lineIdx];
    for (let i = 0; i < line.words.length; i++) {
      if (state.matched[i]) continue;
      const cmp = compareWord(line.words[i], heard.word, this.opts.fuzzyThreshold);
      if (cmp.matched) {
        state.matched[i] = true;
        state.matchedCount++;
        this.opts.onWordMatch(line, i, heard.word);
        return true;
      }
    }
    return false;
  }

  private tick(): void {
    if (this.paused) return;
    const now = this.opts.getNowMs();
    const tol = this.opts.toleranceMs;
    const grace = this.opts.asrMaxLatencyMs ?? 0;

    const active = this.findActiveLine(now, tol);
    if (active !== -1 && active !== this.activeIdx) {
      this.activeIdx = active;
      this.opts.onLineEnter(this.lines[active]);
    }

    if (this.heardQueue.length) {
      const remaining: RecognizerWord[] = [];
      const touched = new Set<number>();
      for (const heard of this.heardQueue) {
        const center = (heard.startMs + heard.endMs) / 2;
        let landed = false;
        // Try the active line first, then any subsequent open lines whose
        // window contains the heard centerpoint.
        for (let i = this.nextResolveIdx; i < this.lines.length; i++) {
          const ln = this.lines[i];
          if (this.states[i].resolved) continue;
          if (center < ln.startMs - tol) break;
          if (center > ln.endMs + tol) continue;
          // Record the heard word against this line, whether or not it
          // matches an expected word. This is what the UI renders below
          // the lyric line and what we use for the override flow.
          this.states[i].heard.push(heard.word);
          touched.add(i);
          this.tryMatchInLine(i, heard);
          landed = true;
          break;
        }
        if (!landed) remaining.push(heard);
      }
      this.heardQueue = remaining;
      if (this.opts.onLineHeard) {
        for (const i of touched) {
          this.opts.onLineHeard(this.lines[i], this.states[i].heard.slice());
        }
      }
    }

    // Resolve completed lines.
    while (this.nextResolveIdx < this.lines.length) {
      const ln = this.lines[this.nextResolveIdx];
      if (now <= ln.endMs + tol + grace) break;
      const st = this.states[this.nextResolveIdx];
      if (!st.resolved) {
        const ratio = ln.words.length === 0 ? 1 : st.matchedCount / ln.words.length;
        const heardSnapshot = st.heard.slice();
        if (ratio >= this.opts.lineMatchThreshold) {
          st.resolved = true;
          this.opts.onLinePass(ln, st.matchedCount, heardSnapshot);
        } else {
          const missing: string[] = [];
          for (let i = 0; i < ln.words.length; i++) {
            if (!st.matched[i]) missing.push(ln.words[i]);
          }
          const heardText = heardSnapshot.join(' ').trim();
          const miss: MissEvent = {
            atMs: ln.startMs,
            expected: ln.text,
            heard: heardText.length > 0 ? heardText : null,
            reason: st.matchedCount === 0 ? 'missing' : 'wrong',
            lineIdx: ln.lineIdx
          };
          st.resolved = true;
          this.opts.onLineMiss(ln, missing, miss, heardSnapshot);
        }
      }
      this.nextResolveIdx++;
    }
  }
}

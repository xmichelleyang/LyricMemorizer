import { AlignedWord, MissEvent } from '../../shared/types';
import { RecognizerWord } from '../audio/VoskRecognizer';
import { compareWord } from './Matcher';

export interface SchedulerOptions {
  words: AlignedWord[];
  toleranceMs: number;
  fuzzyThreshold: number;
  /** Returns current playback position in milliseconds. */
  getNowMs: () => number;
  onWordEnter: (idx: number, word: AlignedWord) => void;
  onMatch: (idx: number, word: AlignedWord, heard: string) => void;
  onMiss: (m: MissEvent) => void;
}

interface WordState {
  heard: RecognizerWord | null;
  resolved: boolean;
}

/**
 * Drives the lyrics timeline forward and pairs incoming recognizer words to
 * expected words within a tolerance window.
 *
 * Resolution rules per expected word `w`:
 *   - tolerance window: [w.startMs - tol, w.endMs + tol]
 *   - if a heard word arrives while the playback clock is inside that window
 *     and matches (exact / fuzzy / `<spoken>`), it's a HIT.
 *   - if the playback clock advances past the window with no acceptable
 *     heard word, it's a MISS (`missing` if nothing was heard, `wrong` if
 *     something was heard but didn't match).
 */
export class Scheduler {
  private opts: SchedulerOptions;
  private states: WordState[];
  private nextResolveIdx = 0;
  private lastEnteredIdx = -1;
  private rafId: number | null = null;
  private heardQueue: RecognizerWord[] = [];
  private paused = false;

  constructor(opts: SchedulerOptions) {
    this.opts = opts;
    this.states = opts.words.map(() => ({ heard: null, resolved: false }));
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

  private tick(): void {
    if (this.paused) return;
    const now = this.opts.getNowMs();
    const tol = this.opts.toleranceMs;
    const words = this.opts.words;

    // Announce "current word" entry for UI highlighting.
    let currentIdx = -1;
    for (let i = 0; i < words.length; i++) {
      if (words[i].startMs <= now && now <= words[i].endMs) {
        currentIdx = i;
        break;
      }
      if (words[i].startMs > now) break;
    }
    if (currentIdx !== -1 && currentIdx !== this.lastEnteredIdx) {
      this.lastEnteredIdx = currentIdx;
      this.opts.onWordEnter(currentIdx, words[currentIdx]);
    }

    // Try to match queued heard words to any unresolved expected word whose
    // window contains the heard word's centerpoint.
    if (this.heardQueue.length) {
      const remaining: RecognizerWord[] = [];
      for (const heard of this.heardQueue) {
        const center = (heard.startMs + heard.endMs) / 2;
        let consumed = false;
        for (let i = this.nextResolveIdx; i < words.length; i++) {
          const w = words[i];
          if (this.states[i].resolved) continue;
          if (center < w.startMs - tol) break;
          if (center > w.endMs + tol) continue;
          const cmp = compareWord(w.word, heard.word, this.opts.fuzzyThreshold);
          if (cmp.matched) {
            this.states[i].resolved = true;
            this.states[i].heard = heard;
            this.opts.onMatch(i, w, heard.word);
            consumed = true;
            break;
          }
        }
        if (!consumed) remaining.push(heard);
      }
      this.heardQueue = remaining;
    }

    // Resolve expired (passed) windows as misses.
    while (this.nextResolveIdx < words.length) {
      const w = words[this.nextResolveIdx];
      if (now <= w.endMs + tol) break;
      const st = this.states[this.nextResolveIdx];
      if (!st.resolved) {
        // Did anything land in this window?
        const heardHere = this.heardQueue.find((h) => {
          const c = (h.startMs + h.endMs) / 2;
          return c >= w.startMs - tol && c <= w.endMs + tol;
        });
        const miss: MissEvent = {
          atMs: w.startMs,
          expected: w.word,
          heard: heardHere ? heardHere.word : null,
          reason: heardHere ? 'wrong' : 'missing',
          lineIdx: w.lineIdx
        };
        st.resolved = true;
        this.opts.onMiss(miss);
      }
      this.nextResolveIdx++;
    }
  }
}

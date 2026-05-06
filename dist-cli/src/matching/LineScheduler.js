"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LineScheduler = void 0;
exports.buildLines = buildLines;
const Matcher_1 = require("./Matcher");
/** Build LineSchedulerLine[] from a flat AlignedWord[]. */
function buildLines(words) {
    const map = new Map();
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
        line.words.push((0, Matcher_1.normalizeWord)(w.word));
        line.text = line.text ? `${line.text} ${w.word}` : w.word;
    }
    return Array.from(map.values()).sort((a, b) => a.lineIdx - b.lineIdx);
}
/**
 * Line-level scheduler. For each line, collects heard words during
 * [start - tol, end + tol]. At line end + tol, scores it: pass if
 * `matched / expected >= lineMatchThreshold`, else miss.
 */
class LineScheduler {
    constructor(opts) {
        this.nextResolveIdx = 0;
        this.activeIdx = -1;
        this.rafId = null;
        this.heardQueue = [];
        this.paused = false;
        this.opts = opts;
        this.lines = buildLines(opts.words);
        this.states = this.lines.map((l) => ({
            matched: l.words.map(() => false),
            resolved: false,
            matchedCount: 0,
            heard: []
        }));
    }
    start() {
        const tick = () => {
            this.tick();
            this.rafId = requestAnimationFrame(tick);
        };
        this.rafId = requestAnimationFrame(tick);
    }
    stop() {
        if (this.rafId !== null)
            cancelAnimationFrame(this.rafId);
        this.rafId = null;
    }
    pause() {
        this.paused = true;
    }
    resume() {
        this.paused = false;
    }
    pushHeard(w) {
        if (this.paused)
            return;
        this.heardQueue.push(w);
    }
    getLines() {
        return this.lines;
    }
    findActiveLine(now, tol) {
        for (let i = this.nextResolveIdx; i < this.lines.length; i++) {
            const ln = this.lines[i];
            if (now < ln.startMs - tol)
                return -1;
            if (now <= ln.endMs + tol)
                return i;
        }
        return -1;
    }
    tryMatchInLine(lineIdx, heard) {
        const line = this.lines[lineIdx];
        const state = this.states[lineIdx];
        for (let i = 0; i < line.words.length; i++) {
            if (state.matched[i])
                continue;
            const cmp = (0, Matcher_1.compareWord)(line.words[i], heard.word, this.opts.fuzzyThreshold);
            if (cmp.matched) {
                state.matched[i] = true;
                state.matchedCount++;
                this.opts.onWordMatch(line, i, heard.word);
                return true;
            }
        }
        return false;
    }
    tick() {
        if (this.paused)
            return;
        const now = this.opts.getNowMs();
        const tol = this.opts.toleranceMs;
        const grace = this.opts.asrMaxLatencyMs ?? 0;
        const active = this.findActiveLine(now, tol);
        if (active !== -1 && active !== this.activeIdx) {
            this.activeIdx = active;
            this.opts.onLineEnter(this.lines[active]);
        }
        if (this.heardQueue.length) {
            const remaining = [];
            const touched = new Set();
            for (const heard of this.heardQueue) {
                const center = (heard.startMs + heard.endMs) / 2;
                let landed = false;
                // Try the active line first, then any subsequent open lines whose
                // window contains the heard centerpoint.
                for (let i = this.nextResolveIdx; i < this.lines.length; i++) {
                    const ln = this.lines[i];
                    if (this.states[i].resolved)
                        continue;
                    if (center < ln.startMs - tol)
                        break;
                    if (center > ln.endMs + tol)
                        continue;
                    // Record the heard word against this line, whether or not it
                    // matches an expected word. This is what the UI renders below
                    // the lyric line and what we use for the override flow.
                    this.states[i].heard.push(heard.word);
                    touched.add(i);
                    this.tryMatchInLine(i, heard);
                    landed = true;
                    break;
                }
                if (!landed)
                    remaining.push(heard);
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
            if (now <= ln.endMs + tol + grace)
                break;
            const st = this.states[this.nextResolveIdx];
            if (!st.resolved) {
                const ratio = ln.words.length === 0 ? 1 : st.matchedCount / ln.words.length;
                const heardSnapshot = st.heard.slice();
                if (ratio >= this.opts.lineMatchThreshold) {
                    st.resolved = true;
                    this.opts.onLinePass(ln, st.matchedCount, heardSnapshot);
                }
                else {
                    const missing = [];
                    for (let i = 0; i < ln.words.length; i++) {
                        if (!st.matched[i])
                            missing.push(ln.words[i]);
                    }
                    const heardText = heardSnapshot.join(' ').trim();
                    const miss = {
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
exports.LineScheduler = LineScheduler;

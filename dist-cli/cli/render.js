"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.heardMatches = heardMatches;
exports.colorWord = colorWord;
exports.renderLineResult = renderLineResult;
const Matcher_1 = require("../src/matching/Matcher");
const RESET = '\x1b[0m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const DIM = '\x1b[2m';
const BOLD = '\x1b[1m';
function paint(text, code, color) {
    return color ? `${code}${text}${RESET}` : text;
}
/** True if the heard word matches any of the expected words (fuzzy). */
function heardMatches(heard, expectedWords, fuzzyThreshold) {
    const h = (0, Matcher_1.normalizeWord)(heard);
    if (!h)
        return false;
    for (const exp of expectedWords) {
        const cmp = (0, Matcher_1.compareWord)(exp, heard, fuzzyThreshold);
        if (cmp.matched)
            return true;
    }
    return false;
}
/** Color a single heard word green (matches an expected word) or red. */
function colorWord(heard, expectedWords, opts = {}) {
    const color = opts.color ?? !!process.stdout.isTTY;
    const fuzzy = opts.fuzzyThreshold ?? 0.8;
    const ok = heardMatches(heard, expectedWords, fuzzy);
    return paint(heard, ok ? GREEN : RED, color);
}
/** Build the two-row "HEARD / LINE" output for a finished line. */
function renderLineResult(r, opts = {}) {
    const color = opts.color ?? !!process.stdout.isTTY;
    const fuzzy = opts.fuzzyThreshold ?? 0.8;
    const heardPainted = r.heardWords.length === 0
        ? paint('(silence)', RED, color)
        : r.heardWords
            .map((w) => colorWord(w, r.expectedWords, { color, fuzzyThreshold: fuzzy }))
            .join(' ');
    const lineColor = r.passed ? GREEN : RED;
    const linePainted = paint(r.expectedText, lineColor, color);
    const num = paint(`${r.lineNumber.toString().padStart(3, ' ')}.`, DIM, color);
    const tag = paint(r.passed ? '✓' : '✗', lineColor + BOLD, color);
    return `${num} ${tag} HEARD: ${heardPainted}\n      LINE : ${linePainted}`;
}

"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.similarity = similarity;
exports.normalizeWord = normalizeWord;
exports.compareWord = compareWord;
/**
 * Compute a normalized similarity (0..1) between two words using the
 * Levenshtein distance over their longer length.
 */
function similarity(a, b) {
    if (a === b)
        return 1;
    if (!a.length || !b.length)
        return 0;
    const m = a.length;
    const n = b.length;
    const prev = new Array(n + 1);
    const curr = new Array(n + 1);
    for (let j = 0; j <= n; j++)
        prev[j] = j;
    for (let i = 1; i <= m; i++) {
        curr[0] = i;
        for (let j = 1; j <= n; j++) {
            const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
            curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
        }
        for (let j = 0; j <= n; j++)
            prev[j] = curr[j];
    }
    const dist = prev[n];
    return 1 - dist / Math.max(m, n);
}
const NORMALIZE_RE = /[^a-z0-9']/g;
function normalizeWord(w) {
    return w.toLowerCase().replace(NORMALIZE_RE, '');
}
/**
 * Decide whether a heard word counts as the expected word given a fuzzy
 * similarity threshold. If the recognizer emits the placeholder `<spoken>`
 * (because we don't have full ASR yet, or because Vosk returned `[unk]`),
 * we treat it as a hit if the timing is correct.
 */
function compareWord(expected, heard, fuzzyThreshold) {
    const e = normalizeWord(expected);
    const h = normalizeWord(heard);
    if (heard === '<spoken>')
        return { matched: true, reason: 'spoken-unknown' };
    if (!h)
        return { matched: false, reason: 'mismatch' };
    if (e === h)
        return { matched: true, reason: 'exact' };
    if (similarity(e, h) >= fuzzyThreshold)
        return { matched: true, reason: 'fuzzy' };
    return { matched: false, reason: 'mismatch' };
}

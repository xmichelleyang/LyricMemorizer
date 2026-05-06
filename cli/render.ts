import { compareWord, normalizeWord } from '../src/matching/Matcher';

const RESET = '\x1b[0m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const DIM = '\x1b[2m';
const BOLD = '\x1b[1m';

export interface RenderOptions {
  /** Override TTY detection. Defaults to process.stdout.isTTY. */
  color?: boolean;
  fuzzyThreshold?: number;
}

function paint(text: string, code: string, color: boolean): string {
  return color ? `${code}${text}${RESET}` : text;
}

/** True if the heard word matches any of the expected words (fuzzy). */
export function heardMatches(
  heard: string,
  expectedWords: string[],
  fuzzyThreshold: number
): boolean {
  const h = normalizeWord(heard);
  if (!h) return false;
  for (const exp of expectedWords) {
    const cmp = compareWord(exp, heard, fuzzyThreshold);
    if (cmp.matched) return true;
  }
  return false;
}

/** Color a single heard word green (matches an expected word) or red. */
export function colorWord(
  heard: string,
  expectedWords: string[],
  opts: RenderOptions = {}
): string {
  const color = opts.color ?? !!process.stdout.isTTY;
  const fuzzy = opts.fuzzyThreshold ?? 0.8;
  const ok = heardMatches(heard, expectedWords, fuzzy);
  return paint(heard, ok ? GREEN : RED, color);
}

export interface LineResult {
  /** 1-based line number for display. */
  lineNumber: number;
  heardWords: string[];
  expectedWords: string[];
  expectedText: string;
  passed: boolean;
}

/** Build the two-row "HEARD / LINE" output for a finished line. */
export function renderLineResult(r: LineResult, opts: RenderOptions = {}): string {
  const color = opts.color ?? !!process.stdout.isTTY;
  const fuzzy = opts.fuzzyThreshold ?? 0.8;
  const heardPainted =
    r.heardWords.length === 0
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

// Build a ProjectManifest for the Lyric Memorizer Electron app and write it
// to %APPDATA%\lyric-memorizer\projects\<id>\project.json. Pure data; no app
// code is touched.
//
// Mirrors src/lyrics/lrcParse.ts so we don't need a TS toolchain at runtime.

const fs = require('fs');
const path = require('path');

const ORIGINAL_MP3 = 'C:\\Users\\micy\\Downloads\\The Runaways - Cherry Bomb.mp3';
const INSTRUMENTAL = 'C:\\Repos\\Personal\\LyricMemorizer\\songs\\Cherry Bomb Isolated.wav';
const TITLE = 'Cherry Bomb';
const LRCLIB_PATH = 'C:\\Repos\\Personal\\LyricMemorizer\\songs\\.lrclib-1004307.json';

const META_RE = /^\[(ar|ti|al|au|by|offset|length|re|tool|ve|hash):/i;
const TS_RE = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

function tokenize(text) {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, ''))
    .filter((w) => w.length > 0);
}

function parseLrc(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || META_RE.test(trimmed)) continue;
    const stamps = [];
    let m;
    TS_RE.lastIndex = 0;
    while ((m = TS_RE.exec(trimmed))) {
      const mins = Number(m[1]);
      const secs = Number(m[2]);
      const fracStr = m[3] ?? '0';
      const frac = Number((fracStr + '000').slice(0, 3));
      stamps.push(mins * 60_000 + secs * 1_000 + frac);
    }
    if (!stamps.length) continue;
    const lyric = trimmed.replace(TS_RE, '').trim();
    if (!lyric) continue;
    const words = tokenize(lyric);
    if (!words.length) continue;
    for (const startMs of stamps) out.push({ lineIdx: 0, startMs, text: lyric, words });
  }
  out.sort((a, b) => a.startMs - b.startMs);
  return out.map((ln, i) => ({ ...ln, lineIdx: i }));
}

function lrcToAlignedWords(lines, totalDurationMs) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const next = lines[i + 1]?.startMs;
    const fallback =
      totalDurationMs && totalDurationMs > ln.startMs ? totalDurationMs : ln.startMs + 4000;
    const endMs = next ?? fallback;
    for (const w of ln.words) out.push({ word: w, startMs: ln.startMs, endMs, lineIdx: ln.lineIdx });
  }
  return out;
}

function main() {
  const lrclib = JSON.parse(fs.readFileSync(LRCLIB_PATH, 'utf8'));
  const synced = lrclib.syncedLyrics;
  if (!synced) throw new Error('LRCLIB record has no syncedLyrics');

  const lines = parseLrc(synced);
  const lyricsText = lines.map((l) => l.text).join('\n');
  const totalMs = Math.round((lrclib.duration ?? 0) * 1000);
  const alignment = lrcToAlignedWords(lines, totalMs);

  if (!fs.existsSync(INSTRUMENTAL)) throw new Error('Instrumental wav missing: ' + INSTRUMENTAL);
  if (!fs.existsSync(ORIGINAL_MP3)) throw new Error('Original mp3 missing: ' + ORIGINAL_MP3);

  const id = 'song-' + Date.now();
  const manifest = {
    id,
    title: TITLE,
    createdAt: new Date().toISOString(),
    originalMp3Path: ORIGINAL_MP3,
    instrumentalPath: INSTRUMENTAL,
    vocalsPath: null,
    timingMode: 'userKaraoke',
    lyricsText,
    alignment,
    globalOffsetMs: 0,
  };

  const userData = path.join(process.env.APPDATA, 'lyric-memorizer', 'projects', id);
  fs.mkdirSync(userData, { recursive: true });
  const out = path.join(userData, 'project.json');
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2), 'utf8');
  console.log('Wrote', out);
  console.log('lines:', lines.length, 'words:', alignment.length);
}

main();

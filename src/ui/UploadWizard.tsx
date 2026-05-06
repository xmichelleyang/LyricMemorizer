import React, { useEffect, useState } from 'react';
import { LrcHit, ProjectManifest } from '../../shared/types';
import { parseLrc, lrcLinesToText, lrcToAlignedWords } from '../lyrics/lrcParse';

interface Props {
  onClose: () => void;
  onCreated: (m: ProjectManifest) => void;
}

type Step = 'pick-mp3' | 'karaoke-q' | 'pick-karaoke' | 'find-lyrics' | 'lyrics' | 'processing';

function deriveTrackTitle(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? '';
  return base.replace(/\.[^.]+$/, '').replace(/[_\-.]+/g, ' ').trim();
}

export const UploadWizard: React.FC<Props> = ({ onClose, onCreated }) => {
  const [step, setStep] = useState<Step>('pick-mp3');
  const [title, setTitle] = useState('');
  const [mp3Path, setMp3Path] = useState<string | null>(null);
  const [karaokePath, setKaraokePath] = useState<string | null>(null);
  const [hasKaraoke, setHasKaraoke] = useState<boolean | null>(null);
  const [lyrics, setLyrics] = useState('');
  const [progress, setProgress] = useState({ percent: 0, message: '' });
  const [error, setError] = useState<string | null>(null);

  // LRCLIB search state
  const [searchTrack, setSearchTrack] = useState('');
  const [searchArtist, setSearchArtist] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hits, setHits] = useState<LrcHit[]>([]);
  const [pickedHit, setPickedHit] = useState<LrcHit | null>(null);

  useEffect(() => {
    return window.lyricApi.onSidecarProgress((p) => {
      setProgress({ percent: p.percent, message: p.message ?? '' });
    });
  }, []);

  const pickMp3 = async (): Promise<void> => {
    const p = await window.lyricApi.pickMp3();
    if (p) {
      setMp3Path(p);
      const guessed = deriveTrackTitle(p) || 'Untitled';
      if (!title) setTitle(guessed);
      if (!searchTrack) setSearchTrack(guessed);
      setStep('karaoke-q');
    }
  };

  const pickKaraoke = async (): Promise<void> => {
    const p = await window.lyricApi.pickKaraoke();
    if (p) {
      setKaraokePath(p);
      setStep('find-lyrics');
    }
  };

  const runSearch = async (): Promise<void> => {
    if (!searchTrack.trim()) return;
    setSearching(true);
    setSearchError(null);
    setHits([]);
    try {
      const results = await window.lyricApi.searchLyrics({
        track: searchTrack.trim(),
        artist: searchArtist.trim() || undefined
      });
      setHits(results);
      if (results.length === 0) setSearchError('No matches on LRCLIB.');
    } catch (e) {
      setSearchError(e instanceof Error ? e.message : String(e));
    } finally {
      setSearching(false);
    }
  };

  const useSyncedHit = async (hit: LrcHit): Promise<void> => {
    setPickedHit(hit);
    // Pre-fetch full record if synced is missing here.
    let full = hit;
    if (!hit.syncedLyrics && hit.hasSynced) {
      try {
        full = await window.lyricApi.fetchLyrics(hit.id);
      } catch (e) {
        setSearchError(e instanceof Error ? e.message : String(e));
        return;
      }
    }
    if (!full.syncedLyrics) {
      setSearchError('That result has no synced lyrics.');
      return;
    }
    await finalizeWithSyncedLrc(full);
  };

  const usePlainHit = (hit: LrcHit): void => {
    setLyrics(hit.plainLyrics ?? hit.syncedLyrics?.replace(/\[\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?\]/g, '').trim() ?? '');
    setPickedHit(hit);
    setStep('lyrics');
  };

  const finalizeWithSyncedLrc = async (hit: LrcHit): Promise<void> => {
    if (!mp3Path) return;
    setStep('processing');
    setError(null);
    const id = `song-${Date.now()}`;
    const lrcLines = parseLrc(hit.syncedLyrics ?? '');
    const alignment = lrcToAlignedWords(lrcLines, hit.duration ? hit.duration * 1000 : undefined);
    const lyricsText = lrcLinesToText(lrcLines);
    let manifest: ProjectManifest = {
      id,
      title: title.trim() || hit.trackName || 'Untitled',
      createdAt: new Date().toISOString(),
      originalMp3Path: mp3Path,
      instrumentalPath: karaokePath ?? null,
      vocalsPath: null,
      timingMode: karaokePath ? 'userKaraoke' : 'autoStripped',
      lyricsText,
      alignment,
      globalOffsetMs: 0
    };
    try {
      manifest = await window.lyricApi.createProject(manifest);
      if (!karaokePath) {
        setProgress({ percent: 0, message: 'Removing vocals (Demucs)…' });
        manifest = await window.lyricApi.runDemucs(id);
      } else {
        setProgress({ percent: 0, message: 'Estimating timing offset…' });
        try {
          manifest = await window.lyricApi.runOffset(id);
        } catch (e) {
          console.warn('offset detection failed', e);
        }
      }
      // Re-attach LRC alignment after demucs/offset (they may have rewritten manifest).
      manifest = await window.lyricApi.saveAlignment(id, alignment);
      onCreated(manifest);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const finalize = async (): Promise<void> => {
    if (!mp3Path || !lyrics.trim()) return;
    setStep('processing');
    setError(null);
    const id = `song-${Date.now()}`;
    let manifest: ProjectManifest = {
      id,
      title: title.trim() || 'Untitled',
      createdAt: new Date().toISOString(),
      originalMp3Path: mp3Path,
      instrumentalPath: karaokePath ?? null,
      vocalsPath: null,
      timingMode: karaokePath ? 'userKaraoke' : 'autoStripped',
      lyricsText: lyrics,
      alignment: null,
      globalOffsetMs: 0
    };
    try {
      manifest = await window.lyricApi.createProject(manifest);
      if (!karaokePath) {
        setProgress({ percent: 0, message: 'Removing vocals (Demucs)…' });
        manifest = await window.lyricApi.runDemucs(id);
      } else {
        setProgress({ percent: 0, message: 'Estimating timing offset…' });
        try {
          manifest = await window.lyricApi.runOffset(id);
        } catch (e) {
          console.warn('offset detection failed', e);
        }
      }
      setProgress({ percent: 0, message: 'Aligning lyrics…' });
      manifest = await window.lyricApi.runAlign(id);
      onCreated(manifest);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Add a song</h2>
        {step === 'pick-mp3' && (
          <div>
            <p className="muted">Step 1 — pick the song's MP3.</p>
            <div className="row">
              <label>Title</label>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Song title" />
            </div>
            <div className="row">
              <label>MP3</label>
              <button onClick={pickMp3}>{mp3Path ? mp3Path : 'Choose file…'}</button>
            </div>
          </div>
        )}
        {step === 'karaoke-q' && (
          <div>
            <p>Do you have a karaoke (no-vocals) version of this track?</p>
            <p className="muted">
              If not, we'll run Demucs locally to strip the vocals out for you. That takes a
              minute or two and only happens once per song.
            </p>
            <div className="row">
              <button
                className="primary"
                onClick={() => {
                  setHasKaraoke(true);
                  setStep('pick-karaoke');
                }}
              >
                Yes, I have one
              </button>
              <button
                onClick={() => {
                  setHasKaraoke(false);
                  setKaraokePath(null);
                  setStep('find-lyrics');
                }}
              >
                No, strip vocals for me
              </button>
            </div>
          </div>
        )}
        {step === 'pick-karaoke' && (
          <div>
            <p className="muted">Pick the karaoke / instrumental track.</p>
            <div className="row">
              <label>Karaoke track</label>
              <button onClick={pickKaraoke}>{karaokePath ? karaokePath : 'Choose file…'}</button>
            </div>
            <p className="muted" style={{ fontSize: 12 }}>
              We'll widen the timing tolerance a bit because user-supplied tracks often drift
              slightly from the original.
            </p>
          </div>
        )}
        {step === 'find-lyrics' && (
          <div>
            <p className="muted">
              Try to find synced lyrics on <strong>LRCLIB</strong> first — line-level
              timestamps with no manual aligning. Skip to paste lyrics by hand if it doesn't
              find your song.
            </p>
            <div className="row">
              <label>Track</label>
              <input
                value={searchTrack}
                onChange={(e) => setSearchTrack(e.target.value)}
                placeholder="Song title"
                style={{ flex: 1 }}
              />
            </div>
            <div className="row">
              <label>Artist</label>
              <input
                value={searchArtist}
                onChange={(e) => setSearchArtist(e.target.value)}
                placeholder="(optional but helps)"
                style={{ flex: 1 }}
              />
              <button onClick={() => void runSearch()} disabled={searching || !searchTrack.trim()}>
                {searching ? 'Searching…' : 'Search'}
              </button>
            </div>
            {searchError && (
              <p className="muted" style={{ color: 'var(--bad)' }}>
                {searchError}
              </p>
            )}
            <div style={{ maxHeight: 280, overflow: 'auto', marginTop: 8 }}>
              {hits.map((h) => (
                <div
                  key={h.id}
                  style={{
                    display: 'flex',
                    gap: 10,
                    alignItems: 'center',
                    padding: '6px 4px',
                    borderBottom: '1px solid #23262e'
                  }}
                >
                  <div style={{ flex: 1 }}>
                    <div>
                      {h.trackName} — <span className="muted">{h.artistName}</span>
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {h.albumName ? `${h.albumName} • ` : ''}
                      {h.duration ? `${Math.floor(h.duration / 60)}:${(h.duration % 60).toString().padStart(2, '0')}` : ''}
                      {h.hasSynced ? ' • ✓ synced' : ' • plain only'}
                    </div>
                  </div>
                  {h.hasSynced ? (
                    <button className="primary" onClick={() => void useSyncedHit(h)}>
                      Use synced
                    </button>
                  ) : (
                    <button onClick={() => usePlainHit(h)} disabled={!h.plainLyrics}>
                      Use plain
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <button onClick={() => setStep(hasKaraoke ? 'pick-karaoke' : 'karaoke-q')}>Back</button>
              <div style={{ flex: 1 }} />
              <button onClick={() => setStep('lyrics')}>Skip — paste lyrics manually</button>
            </div>
          </div>
        )}
        {step === 'lyrics' && (
          <div>
            <p className="muted">Paste the full lyrics, one line per line.</p>
            {pickedHit && !pickedHit.hasSynced && (
              <p className="muted" style={{ fontSize: 12 }}>
                Pre-filled from LRCLIB plain-lyrics result for{' '}
                <em>
                  {pickedHit.trackName} — {pickedHit.artistName}
                </em>
                . We'll run forced alignment to time them.
              </p>
            )}
            <div className="row">
              <button
                onClick={async () => {
                  try {
                    const text = await navigator.clipboard.readText();
                    if (text) setLyrics((prev) => (prev ? prev + '\n' + text : text));
                  } catch (err) {
                    console.warn('clipboard read failed', err);
                  }
                }}
              >
                Paste from clipboard
              </button>
              <button onClick={() => setLyrics('')} disabled={!lyrics}>
                Clear
              </button>
            </div>
            <textarea
              placeholder="Paste lyrics here (Ctrl+V) or use the button above…"
              value={lyrics}
              onChange={(e) => setLyrics(e.target.value)}
            />
            <div className="row">
              <button onClick={() => setStep('find-lyrics')}>Back</button>
              <div className="spacer" style={{ flex: 1 }} />
              <button className="primary" onClick={finalize} disabled={!lyrics.trim()}>
                Process song
              </button>
            </div>
          </div>
        )}
        {step === 'processing' && (
          <div>
            <p>{progress.message || 'Working…'}</p>
            <div className="progress">
              <div style={{ width: `${progress.percent}%` }} />
            </div>
            {error && (
              <div style={{ marginTop: 12 }}>
                <p style={{ color: 'var(--bad)' }}>Error: {error}</p>
                {/no module named|failed to import|ENOENT|exited 9009|exited 1\b/i.test(error) && (
                  <p className="muted" style={{ fontSize: 13 }}>
                    Looks like the Python sidecars aren&apos;t set up. From the
                    repo root, run:
                    <br />
                    <code>
                      powershell -ExecutionPolicy Bypass -File
                      scripts\setup-python.ps1
                    </code>
                    <br />
                    See <code>README.md</code> for prerequisites
                    (Python 3.12, ffmpeg, eSpeak NG).
                  </p>
                )}
              </div>
            )}
            {error && (
              <div className="row">
                <button onClick={() => setStep('find-lyrics')}>Back</button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

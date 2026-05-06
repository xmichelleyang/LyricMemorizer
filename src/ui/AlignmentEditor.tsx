import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlignedWord, LrcHit, ProjectManifest } from '../../shared/types';
import {
  LineSummary,
  shiftAll,
  shiftLineStart,
  summarizeLines
} from '../matching/alignmentEdit';
import { lrcToAlignedWords, parseLrc } from '../lyrics/lrcParse';

function fmtMs(ms: number): string {
  if (!Number.isFinite(ms)) return '--:--';
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  const cs = Math.floor((ms % 1000) / 10);
  return `${m.toString().padStart(2, '0')}:${r.toString().padStart(2, '0')}.${cs
    .toString()
    .padStart(2, '0')}`;
}

interface Props {
  project: ProjectManifest;
  onClose: () => void;
  onSaved: (updated: ProjectManifest) => void;
}

export const AlignmentEditor: React.FC<Props> = ({ project, onClose, onSaved }) => {
  const [words, setWords] = useState<AlignedWord[]>(() => project.alignment ?? []);
  const [bulkShift, setBulkShift] = useState(0);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [saving, setSaving] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);

  // LRCLIB refetch popover
  const [showRefetch, setShowRefetch] = useState(false);
  const [searchTrack, setSearchTrack] = useState(project.title);
  const [searchArtist, setSearchArtist] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hits, setHits] = useState<LrcHit[]>([]);

  const runSearch = async (): Promise<void> => {
    if (!searchTrack.trim()) return;
    setSearching(true);
    setSearchError(null);
    setHits([]);
    try {
      setHits(
        await window.lyricApi.searchLyrics({
          track: searchTrack.trim(),
          artist: searchArtist.trim() || undefined
        })
      );
    } catch (e) {
      setSearchError(e instanceof Error ? e.message : String(e));
    } finally {
      setSearching(false);
    }
  };

  const useHit = async (hit: LrcHit): Promise<void> => {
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
    const lines = parseLrc(full.syncedLyrics);
    const aligned = lrcToAlignedWords(
      lines,
      full.duration ? full.duration * 1000 : undefined
    );
    setWords(aligned);
    setShowRefetch(false);
  };

  const lines: LineSummary[] = useMemo(() => summarizeLines(words), [words]);

  const audioSrc = useMemo(() => {
    const p = project.originalMp3Path.replace(/\\/g, '/');
    return p.startsWith('file://') ? p : `file:///${p}`;
  }, [project.originalMp3Path]);

  useEffect(() => {
    const tick = (): void => {
      const a = audioRef.current;
      if (a) setPlayheadMs(a.currentTime * 1000);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const activeLineIdx = useMemo(() => {
    for (let i = 0; i < lines.length; i++) {
      const next = lines[i + 1]?.startMs ?? Number.POSITIVE_INFINITY;
      if (playheadMs >= lines[i].startMs && playheadMs < next) return lines[i].lineIdx;
    }
    return -1;
  }, [lines, playheadMs]);

  const dirty = useMemo(() => {
    const orig = project.alignment ?? [];
    if (orig.length !== words.length) return true;
    for (let i = 0; i < orig.length; i++) {
      if (orig[i].startMs !== words[i].startMs || orig[i].endMs !== words[i].endMs) return true;
    }
    return false;
  }, [project.alignment, words]);

  const seekTo = (ms: number): void => {
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = Math.max(0, ms / 1000);
  };

  const playFrom = (ms: number): void => {
    seekTo(ms);
    void audioRef.current?.play();
  };

  const onChangeLineStart = (lineIdx: number, value: string): void => {
    const newStart = Number(value);
    if (!Number.isFinite(newStart)) return;
    setWords((w) => shiftLineStart(w, lineIdx, Math.max(0, newStart)));
  };

  const onSetToPlayhead = (lineIdx: number): void => {
    setWords((w) => shiftLineStart(w, lineIdx, Math.max(0, Math.round(playheadMs))));
  };

  const onApplyBulkShift = (): void => {
    if (bulkShift === 0) return;
    setWords((w) => shiftAll(w, bulkShift));
    setBulkShift(0);
  };

  const onReset = (): void => {
    setWords(project.alignment ?? []);
    setBulkShift(0);
  };

  const onSave = async (): Promise<void> => {
    setSaving(true);
    try {
      const updated = await window.lyricApi.saveAlignment(project.id, words);
      onSaved(updated);
      onClose();
    } catch (err) {
      window.alert(`Failed to save: ${(err as Error).message ?? err}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        style={{ width: 880, maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2>Alignment — {project.title}</h2>

        {words.length === 0 ? (
          <div className="muted">
            No alignment available for this song. Process it first from the upload wizard.
          </div>
        ) : (
          <>
            <div className="row" style={{ gap: 10, alignItems: 'center' }}>
              <audio ref={audioRef} src={audioSrc} controls preload="auto" style={{ flex: 1 }} />
            </div>
            <div
              className="row"
              style={{ gap: 10, alignItems: 'center', marginTop: 8, fontSize: 13 }}
            >
              <span className="muted">Playhead:</span>
              <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtMs(playheadMs)}</strong>
              <div style={{ flex: 1 }} />
              <span className="muted">Shift all by</span>
              <input
                type="number"
                step={50}
                value={bulkShift}
                onChange={(e) => setBulkShift(Number(e.target.value) || 0)}
                style={{ width: 90 }}
              />
              <span className="muted">ms</span>
              <button onClick={onApplyBulkShift} disabled={bulkShift === 0}>
                Apply
              </button>
            </div>

            <div
              style={{
                marginTop: 12,
                overflow: 'auto',
                flex: 1,
                border: '1px solid #23262e',
                borderRadius: 4
              }}
            >
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead style={{ position: 'sticky', top: 0, background: '#181a20' }}>
                  <tr>
                    <th style={th}>#</th>
                    <th style={{ ...th, textAlign: 'left' }}>Line</th>
                    <th style={th}>Start (ms)</th>
                    <th style={th}>Time</th>
                    <th style={th}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((ln, prevIdx) => {
                    const isActive = ln.lineIdx === activeLineIdx;
                    const prev = lines[prevIdx - 1];
                    const warn = prev ? ln.startMs <= prev.startMs : false;
                    return (
                      <tr
                        key={ln.lineIdx}
                        style={{
                          background: isActive ? '#1f2a1f' : 'transparent',
                          borderTop: '1px solid #23262e'
                        }}
                      >
                        <td style={tdCenter}>{ln.lineIdx + 1}</td>
                        <td style={td}>
                          {warn && <span title="Starts before the previous line">⚠ </span>}
                          {ln.text}
                        </td>
                        <td style={tdCenter}>
                          <input
                            type="number"
                            step={50}
                            value={ln.startMs}
                            onChange={(e) => onChangeLineStart(ln.lineIdx, e.target.value)}
                            style={{ width: 90, fontVariantNumeric: 'tabular-nums' }}
                          />
                        </td>
                        <td style={{ ...tdCenter, fontVariantNumeric: 'tabular-nums' }}>
                          {fmtMs(ln.startMs)}
                        </td>
                        <td style={tdCenter}>
                          <button onClick={() => onSetToPlayhead(ln.lineIdx)} title="Set this line's start to the current playhead position">
                            ↧ Playhead
                          </button>{' '}
                          <button onClick={() => playFrom(ln.startMs)} title="Play from this line's start">
                            ▶
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        <div className="row" style={{ marginTop: 14, gap: 8 }}>
          <button onClick={() => setShowRefetch((v) => !v)} disabled={saving}>
            🔁 Re-fetch from LRCLIB
          </button>
          <button onClick={onReset} disabled={!dirty || saving}>
            Reset
          </button>
          <div style={{ flex: 1 }} />
          <button onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="primary" onClick={() => void onSave()} disabled={!dirty || saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>

        {showRefetch && (
          <div
            style={{
              marginTop: 12,
              padding: 10,
              border: '1px solid #23262e',
              borderRadius: 4,
              background: '#181a20'
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Search LRCLIB</div>
            <div className="row">
              <input
                value={searchTrack}
                onChange={(e) => setSearchTrack(e.target.value)}
                placeholder="Track"
                style={{ flex: 1 }}
              />
              <input
                value={searchArtist}
                onChange={(e) => setSearchArtist(e.target.value)}
                placeholder="Artist (optional)"
                style={{ flex: 1 }}
              />
              <button onClick={() => void runSearch()} disabled={searching || !searchTrack.trim()}>
                {searching ? 'Searching…' : 'Search'}
              </button>
              <button onClick={() => setShowRefetch(false)}>Close</button>
            </div>
            {searchError && (
              <p className="muted" style={{ color: 'var(--bad)' }}>
                {searchError}
              </p>
            )}
            <div style={{ maxHeight: 220, overflow: 'auto', marginTop: 6 }}>
              {hits.map((h) => (
                <div
                  key={h.id}
                  style={{
                    display: 'flex',
                    gap: 10,
                    alignItems: 'center',
                    padding: '4px 0',
                    borderBottom: '1px solid #23262e'
                  }}
                >
                  <div style={{ flex: 1 }}>
                    <div>
                      {h.trackName} — <span className="muted">{h.artistName}</span>
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {h.albumName ? `${h.albumName} • ` : ''}
                      {h.hasSynced ? '✓ synced' : 'plain only'}
                    </div>
                  </div>
                  <button
                    className={h.hasSynced ? 'primary' : ''}
                    onClick={() => void useHit(h)}
                    disabled={!h.hasSynced}
                    title={h.hasSynced ? 'Replace alignment with these synced lyrics' : 'Plain-text only'}
                  >
                    Use
                  </button>
                </div>
              ))}
            </div>
            <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
              Picking a synced result replaces the current alignment in the editor. Hit{' '}
              <strong>Save</strong> to persist it to the project.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};

const th: React.CSSProperties = { padding: '6px 8px', textAlign: 'center', fontWeight: 600 };
const td: React.CSSProperties = { padding: '6px 8px' };
const tdCenter: React.CSSProperties = { padding: '6px 8px', textAlign: 'center' };

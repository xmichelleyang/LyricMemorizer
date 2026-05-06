import React, { useEffect, useState } from 'react';
import { ProjectManifest, SessionRecord, SessionSummary } from '../../shared/types';

function fmtMs(ms: number): string {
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
}

export const SessionsPanel: React.FC<Props> = ({ project, onClose }) => {
  const [list, setList] = useState<SessionSummary[]>([]);
  const [open, setOpen] = useState<SessionRecord | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      try {
        setList(await window.lyricApi.listSessions(project.id));
      } finally {
        setLoading(false);
      }
    })();
  }, [project.id]);

  const openOne = async (id: string): Promise<void> => {
    const s = await window.lyricApi.readSession(project.id, id);
    setOpen(s);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ width: 760 }} onClick={(e) => e.stopPropagation()}>
        <h2>History — {project.title}</h2>
        {!open && (
          <>
            {loading && <div className="muted">Loading…</div>}
            {!loading && list.length === 0 && (
              <div className="muted">No past sessions for this song yet.</div>
            )}
            {list.map((s) => (
              <div
                key={s.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 4px',
                  borderBottom: '1px solid #23262e',
                  cursor: 'pointer'
                }}
                onClick={() => void openOne(s.id)}
              >
                <div style={{ flex: 1 }}>
                  <div>{new Date(s.startedAt).toLocaleString()}</div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {s.missCount} miss{s.missCount === 1 ? '' : 'es'} / {s.totalWords} words
                  </div>
                </div>
                <div
                  style={{
                    fontSize: 18,
                    fontWeight: 700,
                    color: s.accuracy >= 0.9 ? 'var(--good)' : s.accuracy >= 0.6 ? 'var(--warn)' : 'var(--bad)'
                  }}
                >
                  {(s.accuracy * 100).toFixed(0)}%
                </div>
              </div>
            ))}
          </>
        )}
        {open && (
          <div>
            <div className="row">
              <button onClick={() => setOpen(null)}>← Back</button>
              <div className="muted">{new Date(open.startedAt).toLocaleString()}</div>
              <div style={{ flex: 1 }} />
              <div style={{ fontWeight: 700 }}>
                {(open.accuracy * 100).toFixed(1)}% accuracy
              </div>
            </div>
            <div style={{ maxHeight: '50vh', overflow: 'auto', marginTop: 10 }}>
              {open.misses.length === 0 && (
                <div className="muted">No misses — perfect run!</div>
              )}
              {open.misses.map((m, i) => (
                <div key={i} className="miss-row">
                  <span className="ts">{fmtMs(m.atMs)}</span>
                  <span className="exp">{m.expected}</span>
                  <span className="heard">→ {m.heard ?? '<silence>'} ({m.reason})</span>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="row" style={{ marginTop: 14 }}>
          <div style={{ flex: 1 }} />
          <button onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
};

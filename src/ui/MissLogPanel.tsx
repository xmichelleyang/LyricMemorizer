import React from 'react';
import { useStore } from '../state/store';

function fmtMs(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  const cs = Math.floor((ms % 1000) / 10);
  return `${m.toString().padStart(2, '0')}:${r.toString().padStart(2, '0')}.${cs
    .toString()
    .padStart(2, '0')}`;
}

export const MissLogPanel: React.FC = () => {
  const misses = useStore((s) => s.misses);
  return (
    <div>
      <h3 style={{ margin: '4px 0 10px 0' }}>Misses</h3>
      {misses.length === 0 && <div className="muted">No misses yet.</div>}
      {misses.map((m, i) => (
        <div key={i} className="miss-row">
          <span className="ts">{fmtMs(m.atMs)}</span>
          <span className="exp">{m.expected}</span>
          <span className="heard">→ {m.heard ?? '<silence>'} ({m.reason})</span>
        </div>
      ))}
    </div>
  );
};

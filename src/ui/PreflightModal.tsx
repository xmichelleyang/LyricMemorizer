import React, { useState } from 'react';
import { PreflightReport } from '../../shared/types';

interface Props {
  report: PreflightReport;
  onContinue: () => void;
  onRecheck: (next: PreflightReport) => void;
}

export const PreflightModal: React.FC<Props> = ({ report, onContinue, onRecheck }) => {
  const [busy, setBusy] = useState(false);

  const recheck = async (): Promise<void> => {
    setBusy(true);
    try {
      const next = await window.lyricApi.preflight();
      onRecheck(next);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal" style={{ width: 720 }}>
        <h2>Setup check</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Lyric Memorizer needs a few helpers installed for full functionality. The app
          will still load with missing pieces, but features that depend on them won't work.
        </p>
        <div style={{ borderTop: '1px solid #2e323c' }}>
          {report.items.map((item: PreflightReport['items'][number]) => (
            <div
              key={item.name}
              style={{
                display: 'grid',
                gridTemplateColumns: '24px 180px 1fr',
                alignItems: 'start',
                padding: '10px 0',
                borderBottom: '1px solid #23262e',
                gap: 10
              }}
            >
              <span style={{ color: item.ok ? 'var(--good)' : 'var(--bad)', fontWeight: 700 }}>
                {item.ok ? '✓' : '✕'}
              </span>
              <span>{item.name}</span>
              <div>
                <div className="muted" style={{ fontSize: 13 }}>{item.message}</div>
                {!item.ok && item.fixHint && (
                  <div style={{ fontSize: 12, marginTop: 4, color: 'var(--warn)' }}>
                    {item.fixHint}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
        <div className="row" style={{ marginTop: 14 }}>
          <button onClick={recheck} disabled={busy}>
            {busy ? 'Checking…' : 'Re-check'}
          </button>
          <div style={{ flex: 1 }} />
          <button onClick={onContinue}>
            {report.ok ? 'Continue' : 'Continue anyway'}
          </button>
        </div>
      </div>
    </div>
  );
};

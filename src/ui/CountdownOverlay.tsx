import React, { useEffect, useState } from 'react';

interface Props {
  seconds: number;
  onDone: () => void;
}

/**
 * Full-bleed semi-transparent overlay that counts down N → 1 → "Sing!" then
 * calls onDone. The user can press Escape to abort (parent handles cancellation).
 */
export const CountdownOverlay: React.FC<Props> = ({ seconds, onDone }) => {
  const [remaining, setRemaining] = useState(seconds);

  useEffect(() => {
    if (remaining <= 0) {
      const t = window.setTimeout(onDone, 350);
      return () => window.clearTimeout(t);
    }
    const t = window.setTimeout(() => setRemaining((r) => r - 1), 1000);
    return () => window.clearTimeout(t);
  }, [remaining, onDone]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.78)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 200,
        flexDirection: 'column',
        gap: 12
      }}
    >
      <div style={{ fontSize: 180, fontWeight: 800, color: 'white', lineHeight: 1 }}>
        {remaining > 0 ? remaining : 'Sing!'}
      </div>
      <div style={{ color: 'rgba(255,255,255,0.7)', fontSize: 14 }}>Get ready…</div>
    </div>
  );
};

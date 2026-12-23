'use client';
// Magic UI — Confetti (CSS pieces)
import { useMemo } from 'react';

export function Confetti({ count = 70 }) {
  const colors = ['#c9ff3d', '#5eead4', '#a78bfa', '#ffb020', '#4ade80', '#ff5d6c'];
  const pieces = useMemo(() => Array.from({ length: count }, (_, i) => ({
    id: i,
    left: `${Math.random() * 100}%`,
    dx: `${Math.round((Math.random() - 0.5) * 260)}px`,
    rot: `${Math.round(360 + Math.random() * 900)}deg`,
    delay: `${(Math.random() * 0.6).toFixed(2)}s`,
    color: colors[i % colors.length],
    w: 5 + Math.round(Math.random() * 5),
    h: 9 + Math.round(Math.random() * 8),
  })), [count]);
  return (
    <div className="confetti-layer" aria-hidden>
      {pieces.map((p) => (
        <span
          key={p.id}
          className="confetti-piece"
          style={{
            left: p.left, background: p.color, width: p.w, height: p.h,
            animationDelay: p.delay, '--dx': p.dx, '--rot': p.rot,
          }}
        />
      ))}
    </div>
  );
}

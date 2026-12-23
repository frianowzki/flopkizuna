'use client';
// Magic UI — Meteors
export function Meteors({ number = 14, className = '' }) {
  const items = Array.from({ length: number }, (_, i) => ({
    left: `${Math.round((i * 97 + 7) % 100)}%`,
    delay: `${(i * 0.63) % 5}s`,
    dur: `${3.6 + (i % 4) * 0.9}s`,
  }));
  return (
    <div className={`meteor-field ${className}`} aria-hidden>
      {items.map((m, i) => (
        <span key={i} className="meteor" style={{ left: m.left, animationDelay: m.delay, '--dur': m.dur }} />
      ))}
    </div>
  );
}

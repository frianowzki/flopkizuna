'use client';
// Magic UI — BorderBeam
export function BorderBeam({ duration = 9, delay = 0, className = '' }) {
  return (
    <span
      aria-hidden
      className={`border-beam ${className}`}
      style={{ '--dur': `${duration}s`, '--delay': `${delay}s` }}
    />
  );
}

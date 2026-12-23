'use client';
// Aceternity UI — Spotlight (follows cursor)
import { useEffect } from 'react';

export function Spotlight() {
  useEffect(() => {
    const onMove = (e) => {
      document.documentElement.style.setProperty('--sx', `${e.clientX}px`);
      document.documentElement.style.setProperty('--sy', `${e.clientY}px`);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);
  return <div className="spotlight-layer" aria-hidden />;
}

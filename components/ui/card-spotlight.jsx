'use client';
// Aceternity UI — CardSpotlight
import { useRef } from 'react';

export function CardSpotlight({ children, className = '', ...props }) {
  const ref = useRef(null);
  return (
    <div
      ref={ref}
      className={`card-spot ${className}`}
      onMouseMove={(e) => {
        const r = ref.current.getBoundingClientRect();
        ref.current.style.setProperty('--mx', `${e.clientX - r.left}px`);
        ref.current.style.setProperty('--my', `${e.clientY - r.top}px`);
      }}
      {...props}
    >
      {children}
    </div>
  );
}

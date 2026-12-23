'use client';
// Magic UI — MagicCard (mouse spotlight)
import { useRef, useState } from 'react';

export function MagicCard({ children, className = '', gradient = 'rgba(201,255,61,0.14)', ...props }) {
  const ref = useRef(null);
  const [pos, setPos] = useState({ x: -9999, y: -9999, on: false });
  return (
    <div
      ref={ref}
      className={`magic-card ${className}`}
      onMouseMove={(e) => {
        const r = ref.current.getBoundingClientRect();
        setPos({ x: e.clientX - r.left, y: e.clientY - r.top, on: true });
      }}
      onMouseLeave={() => setPos((p) => ({ ...p, on: false }))}
      {...props}
    >
      <div
        className="magic-card-glow"
        style={{
          opacity: pos.on ? 1 : 0,
          background: `radial-gradient(380px circle at ${pos.x}px ${pos.y}px, ${gradient}, transparent 62%)`,
        }}
      />
      {children}
    </div>
  );
}

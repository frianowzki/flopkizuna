'use client';
// Magic UI — NumberTicker
import { useEffect, useRef, useState } from 'react';
import { useInView, useMotionValue, useSpring } from 'motion/react';

export function NumberTicker({ value, decimals = 0, delay = 0, className = '' }) {
  const ref = useRef(null);
  const inView = useInView(ref, { once: true, margin: '0px' });
  const mv = useMotionValue(0);
  const spring = useSpring(mv, { damping: 60, stiffness: 110 });
  const [display, setDisplay] = useState(() =>
    Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(0));

  useEffect(() => {
    if (!inView) return undefined;
    const t = setTimeout(() => mv.set(Number(value) || 0), delay * 1000);
    return () => clearTimeout(t);
  }, [inView, value, delay, mv]);

  useEffect(() => {
    const unsub = spring.on('change', (latest) => {
      setDisplay(Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(latest));
    });
    return () => unsub();
  }, [spring, decimals]);

  return <span ref={ref} className={className}>{display}</span>;
}

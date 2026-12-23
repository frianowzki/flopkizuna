'use client';
// Aceternity UI — TextGenerateEffect
import { motion } from 'motion/react';

export function TextGenerateEffect({ text, className = '' }) {
  const words = String(text).split(' ');
  return (
    <div className={className}>
      {words.map((w, i) => (
        <motion.span
          key={i}
          initial={{ opacity: 0, filter: 'blur(6px)', y: 4 }}
          animate={{ opacity: 1, filter: 'blur(0px)', y: 0 }}
          transition={{ duration: 0.4, delay: i * 0.045 }}
          className="inline-block"
        >
          {w}&nbsp;
        </motion.span>
      ))}
    </div>
  );
}

'use client';
// Magic UI — BlurFade
import { motion } from 'motion/react';

export function BlurFade({ children, delay = 0, duration = 0.45, className = '', yOffset = 8, ...props }) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: yOffset, filter: 'blur(6px)' }}
      animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
      transition={{ delay, duration, ease: [0.25, 0.4, 0.25, 1] }}
      {...props}
    >
      {children}
    </motion.div>
  );
}

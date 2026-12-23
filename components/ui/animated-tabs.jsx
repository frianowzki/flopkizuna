'use client';
// Aceternity UI — Tabs (animated pill indicator)
import { motion } from 'motion/react';

export function AnimatedTabs({ tabs, value, onChange, layoutId = 'tab-pill' }) {
  return (
    <div className="flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--panel)]/80 p-1 backdrop-blur">
      {tabs.map((t) => {
        const active = t.value === value;
        return (
          <button
            key={t.value}
            disabled={t.disabled}
            onClick={() => onChange(t.value)}
            className={`relative rounded-full px-3.5 py-1.5 text-[12.5px] font-medium tracking-wide whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
              active ? 'text-[var(--acc-ink)]' : 'text-[var(--mut)] hover:text-[var(--txt)]'
            }`}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                className="absolute inset-0 rounded-full bg-[var(--acc)]"
                transition={{ type: 'spring', stiffness: 400, damping: 32 }}
              />
            )}
            <span className="relative z-10 flex items-center gap-1.5">
              {t.icon}
              {t.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

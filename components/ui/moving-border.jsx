'use client';
// Aceternity UI — Moving Border button
export function MovingBorderButton({ children, active = false, className = '', ...props }) {
  return (
    <button className={`moving-border ${active ? 'on' : ''} ${className}`} {...props}>
      <span className="moving-border-spin" aria-hidden />
      <span className="moving-border-inner">{children}</span>
    </button>
  );
}

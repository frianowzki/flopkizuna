'use client';
// Magic UI — ShimmerButton
export function ShimmerButton({ children, className = '', ghost = false, ...props }) {
  return (
    <button className={`shimmer-btn ${ghost ? 'ghost' : ''} ${className}`} {...props}>
      <span className="shimmer-btn-spin" aria-hidden />
      <span className="shimmer-btn-inner">{children}</span>
    </button>
  );
}

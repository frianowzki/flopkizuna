'use client';
// Aceternity UI — Background Beams
export function BackgroundBeams({ className = '' }) {
  const paths = [
    'M-380 -189C-380 -189 -312 216 96 404C504 592 702 637 702 637',
    'M-500 -100C-500 -100 -200 300 200 420C600 540 800 500 800 500',
    'M-200 -300C-200 -300 100 250 500 380C900 510 1100 420 1100 420',
    'M-100 100C-100 100 150 400 450 480C750 560 950 460 950 460',
    'M-300 -250C-300 -250 -50 100 350 260C750 420 900 360 900 360',
  ];
  return (
    <div className={`beams-bg ${className}`} aria-hidden>
      <svg viewBox="0 0 700 500" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="beamGrad" x1="1" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--acc)" stopOpacity="0" />
            <stop offset="40%" stopColor="var(--acc)" stopOpacity="0.75" />
            <stop offset="70%" stopColor="var(--info)" stopOpacity="0.45" />
            <stop offset="100%" stopColor="var(--acc)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {paths.map((d, i) => (
          <path
            key={i}
            d={d}
            stroke="url(#beamGrad)"
            strokeWidth={i % 2 ? 0.9 : 1.4}
            style={{ '--dur': `${7 + i * 2.2}s`, '--delay': `${i * 1.3}s` }}
          />
        ))}
      </svg>
    </div>
  );
}

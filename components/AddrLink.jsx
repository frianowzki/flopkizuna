'use client';

export default function AddrLink({ addr, label, className = '', style, title }) {
  if (!addr) return <span className="mut2">—</span>;
  return (
    <a
      className={`addr-link ${className}`}
      href={`https://testnet.flopscan.io/account/${addr}`}
      target="_blank"
      rel="noopener noreferrer"
      title={title || `${addr} — track on FLOP explorer`}
      style={style}
      onClick={(e) => e.stopPropagation()}
    >
      {label || addr}
    </a>
  );
}

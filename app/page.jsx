'use client';
import { useEffect } from 'react';

// Root sends visitors to the flooping interface (static /flooping.html in public).
// The bulk FLOP Desk (import → compare → plan → review → execute) lives at /desk.
export default function Page() {
  useEffect(() => {
    try {
      if (sessionStorage.getItem('flash_bulk_redirect')) {
        sessionStorage.removeItem('flash_bulk_redirect');
        window.location.replace('/desk');
        return;
      }
    } catch { /* ignore */ }
    window.location.replace('/flooping.html');
  }, []);
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#0c0d0a', color: '#f2f3ec', fontFamily: 'system-ui, sans-serif' }}>
      <div style={{ textAlign: 'center' }}>
        <div style={{ marginBottom: 12 }}>Opening Flooping…</div>
        <a href="/flooping.html" style={{ color: '#a0d040' }}>Continue →</a>
        <div style={{ marginTop: 8, fontSize: 12 }}>
          <a href="/desk" style={{ color: '#9aa08d' }}>Bulk desk</a>
        </div>
      </div>
    </div>
  );
}

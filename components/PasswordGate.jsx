'use client';
import { useEffect, useRef, useState } from 'react';

const HASH = '8c95dfe87e29f20eb330f690d6f843d45065d6d6b4bafc6621ab37fec07c6c3d';
const KEY = 'fk_unlock_v1';

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export default function PasswordGate({ onUnlock }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const inp = useRef(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
    try { if (sessionStorage.getItem(KEY) === 'ok') onUnlock(); } catch { /* ignore */ }
    inp.current && inp.current.focus();
  }, [onUnlock]);

  async function submit(e) {
    e.preventDefault();
    if (busy || !pw) return;
    setBusy(true);
    setErr('');
    const h = await sha256(pw);
    if (h === HASH) {
      try { sessionStorage.setItem(KEY, 'ok'); } catch { /* ignore */ }
      onUnlock();
    } else {
      setErr('Wrong password');
      setPw('');
      inp.current && inp.current.focus();
    }
    setBusy(false);
  }

  return (
    <div className="grid" style={{ minHeight: '100vh', placeItems: 'center', padding: 20 }}>
      <form onSubmit={submit} className="card" style={{ width: '100%', maxWidth: 360, padding: 26 }}>
        <div className="label" style={{ marginBottom: 6 }}>Restricted access</div>
        <h1 style={{ margin: '0 0 6px', fontSize: 20, fontWeight: 600, letterSpacing: '-0.01em' }}>Enter password</h1>
        <p className="mut" style={{ margin: '0 0 18px', fontSize: 13 }}>
          Everything runs in your browser — keys are never uploaded.
        </p>
        <div className="field">
          <label className="label" htmlFor="gate-pw">Password</label>
          <input
            id="gate-pw"
            ref={inp}
            type="password"
            autoComplete="off"
            className="input"
            placeholder="••••••"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
          />
        </div>
        <div style={{ minHeight: 18, margin: '8px 0', fontSize: 12, color: 'var(--bad)' }}>{err}</div>
        <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={busy || !pw}>
          {busy ? 'Checking…' : 'Unlock'}
        </button>
      </form>
    </div>
  );
}

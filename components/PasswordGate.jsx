'use client';
import { useEffect, useRef, useState } from 'react';
import { MagicCard } from './ui/magic-card';
import { Meteors } from './ui/meteors';
import { ShimmerButton } from './ui/shimmer-button';
import { TextGenerateEffect } from './ui/text-generate-effect';
import { BorderBeam } from './ui/border-beam';

const HASH = '8c95dfe87e29f20eb330f690d6f843d45065d6d6b4bafc6621ab37fec07c6c3d'; // sha256("jikuna")
const KEY = 'fk_unlock_v1';

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export default function PasswordGate({ onUnlock }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(false);
  const inp = useRef(null);

  useEffect(() => {
    try { if (sessionStorage.getItem(KEY) === 'ok') onUnlock(); } catch { /* ignore */ }
    setTimeout(() => inp.current && inp.current.focus(), 120);
  }, [onUnlock]);

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr('');
    const h = await sha256(pw);
    if (h === HASH) {
      try { sessionStorage.setItem(KEY, 'ok'); } catch { /* ignore */ }
      onUnlock();
    } else {
      setErr('Wrong password');
      setShake(true);
      setTimeout(() => setShake(false), 420);
      setPw('');
      setTimeout(() => inp.current && inp.current.focus(), 40);
    }
    setBusy(false);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg)] p-4">
      <div className="dot-bg pointer-events-none absolute inset-0 opacity-40" aria-hidden />
      <MagicCard
        className={`relative w-full max-w-[400px] border border-[var(--line2)] bg-[var(--panel)] p-7 shadow-2xl ${shake ? 'gate-shake' : ''}`}
        gradient="rgba(201,255,61,0.18)"
      >
        <BorderBeam duration={7} />
        <Meteors number={9} />
        <div className="relative z-10">
          <div className="mb-1 text-[11px] uppercase tracking-[0.2em] text-[var(--mut2)]">Restricted</div>
          <TextGenerateEffect text="This desk is locked." className="mb-1 text-[22px] font-semibold leading-tight" />
          <p className="mb-5 text-[13px] text-[var(--mut)]">Enter the access password to continue. Everything runs in your browser — no keys are ever uploaded.</p>
          <form onSubmit={submit} className="flex flex-col gap-3">
            <label className="sr-only" htmlFor="gate-pw">Password</label>
            <input
              id="gate-pw"
              ref={inp}
              type="password"
              autoComplete="off"
              className="input h-[42px] w-full px-3 text-[14px]"
              placeholder="Password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
            />
            <ShimmerButton type="submit" disabled={busy || !pw}>
              {busy ? 'Checking…' : 'Unlock'}
            </ShimmerButton>
            <div className="h-4 text-[12px] text-[var(--bad)]">{err}</div>
          </form>
        </div>
      </MagicCard>
    </div>
  );
}

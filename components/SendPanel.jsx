'use client';
import { useEffect, useMemo, useState } from 'react';
import AddrLink from './AddrLink';
import { fmt, short, toPlanck, isValidAddress } from '@/lib/flop';
import * as chain from '@/lib/chain';

const FEE_FALLBACK = 220632000000000000n; // transferKeepAlive base fee
const BUF = 200000000000000n; // 0.0002 FLOP headroom
const ED_FALLBACK = 10000000000000000n; // 0.01 FLOP
const TIPS = ['0', '0.2', '0.5', '1'];

export default function SendPanel({ wallets, bal, names, onRename, feeInfo, conn, onRefresh }) {
  const [q, setQ] = useState('');
  const [selAddr, setSelAddr] = useState('');
  const [to, setTo] = useState('');
  const [amt, setAmt] = useState('');
  const [tip, setTip] = useState('0.2');
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hash, setHash] = useState('');
  const [err, setErr] = useState('');
  const [est, setEst] = useState({ fee: '', err: '' });

  const idxByAddr = useMemo(() => {
    const m = new Map();
    wallets.forEach((w, i) => m.set(w.addr, i));
    return m;
  }, [wallets]);

  const len = wallets.length;
  const srcCounts = useMemo(() => {
    const m = new Map();
    for (const w of wallets) if (w.src) m.set(w.src, (m.get(w.src) || 0) + 1);
    return m;
  }, [wallets]);
  const nameOf = (w) => {
    if (names[w.addr]) return names[w.addr];
    const i = idxByAddr.get(w.addr) ?? 0;
    if (len <= 40 && w.src) {
      const base = String(w.src).replace(/\.[a-z0-9]+$/i, '');
      if ((srcCounts.get(w.src) || 1) > 1) {
        let k = 1;
        for (let j = 0; j < i; j++) if (wallets[j].src === w.src) k++;
        return `${base} #${k}`;
      }
      return base;
    }
    return `Wallet #${i + 1}`;
  };

  // auto-select the first signable wallet once wallets are imported
  useEffect(() => {
    if (!wallets.length) { setSelAddr(''); return; }
    if (selAddr && wallets.some((w) => w.addr === selAddr)) return;
    const first = wallets.find((w) => w.hasSeed) || wallets[0];
    setSelAddr(first.addr);
  }, [wallets, selAddr]);

  const w = useMemo(() => wallets.find((x) => x.addr === selAddr) || null, [wallets, selAddr]);
  const b = w ? bal[w.addr] : null;
  const free = b ? BigInt(b.free || '0') : 0n;
  const ed = BigInt(feeInfo?.ed || '0') > 0n ? BigInt(feeInfo.ed) : ED_FALLBACK;
  const feeGuess = BigInt(feeInfo?.fee || '0') > 0n ? BigInt(feeInfo.fee) : FEE_FALLBACK;

  const tipP = toPlanck(tip || '0');
  const amtP = toPlanck(amt || '0');
  const feeP = est.fee ? BigInt(est.fee) : feeGuess;
  const totalP = amtP + feeP + tipP;

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    const out = [];
    for (let i = 0; i < wallets.length && out.length < 200; i++) {
      const x = wallets[i];
      if (!s || nameOf(x).toLowerCase().includes(s) || x.addr.toLowerCase().includes(s)) out.push(x);
    }
    return out;
  }, [wallets, q, names, idxByAddr, len]);

  // live fee estimate (paymentInfo) with debounce
  useEffect(() => {
    let alive = true;
    setEst({ fee: '', err: '' });
    if (!w || !to.trim() || !(amtP > 0n)) return undefined;
    const t = setTimeout(async () => {
      try {
        if (!(await isValidAddress(to.trim()))) { if (alive) setEst({ fee: '', err: 'Invalid recipient address' }); return; }
        const f = await chain.estimateFee(w.addr, to.trim(), amtP);
        if (alive) setEst({ fee: f.toString(), err: '' });
      } catch (e) {
        if (alive) setEst({ fee: '', err: String(e.message || e).slice(0, 90) });
      }
    }, 450);
    return () => { alive = false; clearTimeout(t); };
  }, [w?.addr, to, amt]); // eslint-disable-line react-hooks/exhaustive-deps

  function setMax() {
    const m = free - feeP - tipP - ed - BUF;
    if (m > 0n) setAmt(fmt(m, 6).replace(/,/g, ''));
    else setAmt('');
  }

  async function onReview() {
    setErr('');
    setHash('');
    if (!w) return;
    if (!w.hasSeed) { setErr('This wallet has no signing key (watch-only)'); return; }
    if (!b) { setErr('Balance not loaded for this wallet — hit Refresh balance'); return; }
    if (!to.trim()) { setErr('Recipient address is required'); return; }
    if (!(await isValidAddress(to.trim()))) { setErr('Recipient address is not a valid SS58 address'); return; }
    if (!(amtP > 0n)) { setErr('Amount must be greater than 0'); return; }
    const remain = free - amtP - feeP - tipP;
    if (remain < ed) { setErr(`Amount leaves ${fmt(remain < 0n ? 0n : remain, 4)} FLOP — below the existential deposit (${fmt(ed, 2)} FLOP). Lower the amount.`); return; }
    setReviewing(true);
  }

  async function onSignSend() {
    if (!w || busy) return;
    setBusy(true);
    setErr('');
    try {
      const h = await chain.submitTransfer({
        seed: w.seed, mnemonic: w.mnemonic, to: to.trim(), amountPlanck: amtP,
        nonce: b?.nonce ?? 0, tip: tipP,
      });
      setHash(h);
      setReviewing(false);
      setAmt('');
      setTo('');
      if (onRefresh) onRefresh(w.addr);
    } catch (e) {
      setErr(String(e.message || e).slice(0, 180));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid">
      <div className="card">
        <div className="card-title">
          Send FLOP <span className="tag">single wallet · client-side · keys stay in this tab</span>
        </div>

        <div className="field" style={{ marginBottom: 14 }}>
          <div className="label">Wallet selector</div>
          <input
            className="input"
            placeholder={`Search ${wallets.length.toLocaleString()} wallets — name or address`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="stack" style={{ maxHeight: 260, overflowY: 'auto', marginTop: 8, border: '1px solid var(--line)', borderRadius: 12, padding: 6 }}>
            {!filtered.length && <div className="note">No wallets yet — import a wallet JSON in the Import tab.</div>}
            {filtered.map((x) => {
              const xb = bal[x.addr];
              const on = x.addr === selAddr;
              return (
                <button
                  key={x.addr}
                  type="button"
                  onClick={() => { setSelAddr(x.addr); setReviewing(false); setErr(''); setHash(''); }}
                  className="row"
                  style={{
                    width: '100%', justifyContent: 'flex-start', gap: 10, padding: '8px 10px', textAlign: 'left',
                    borderRadius: 9, border: '1px solid ' + (on ? 'var(--acc)' : 'transparent'),
                    background: on ? 'var(--panel2)' : 'transparent', cursor: 'pointer',
                  }}
                >
                  <span style={{ fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{nameOf(x)}</span>
                  <span className="mono mut">{short(x.addr)}</span>
                  <span className="spacer" />
                  <span className="mono">{xb ? fmt(xb.free, 4) : '—'}</span>
                  <span className="mut2 mono">FLOP</span>
                </button>
              );
            })}
          </div>
          {q.trim() && filtered.length >= 200 && (
            <div className="mut" style={{ fontSize: 12 }}>Showing first 200 matches — type to narrow it down.</div>
          )}
        </div>

        {w && (
          <>
            <div className="field" style={{ marginBottom: 14 }}>
              <div className="label">Selected wallet</div>
              <div className="row" style={{ gap: 8 }}>
                <input
                  className="input"
                  style={{ flex: '1 1 220px' }}
                  placeholder={nameOf(w)}
                  value={names[w.addr] || ''}
                  onChange={(e) => onRename(w.addr, e.target.value)}
                />
                <button className="btn btn-sm" type="button" title="Refresh live balance + nonce" onClick={() => onRefresh && onRefresh(w.addr)}>Refresh balance</button>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <AddrLink addr={w.addr} className="mono" style={{ fontSize: 12, overflowWrap: 'anywhere' }} />
                <span className="mut2 mono">·</span>
                <span className="mono">{fmt(free, 6)} FLOP</span>
                <span className="mut2 mono">·</span>
                <span className="mono mut">nonce {b ? b.nonce : '—'}</span>
                {!w.hasSeed && <span className="badge info">watch-only</span>}
              </div>
              <div className="mut" style={{ fontSize: 12 }}>Edit the name above to rename this wallet (saved in this browser).</div>
            </div>

            <div className="field" style={{ marginBottom: 14 }}>
              <div className="label">Recipient address</div>
              <textarea
                className="area"
                rows={2}
                placeholder="5…"
                autoCapitalize="off"
                spellCheck="false"
                autoComplete="off"
                value={to}
                onChange={(e) => { setTo(e.target.value); setReviewing(false); }}
              />
            </div>

            <div className="field" style={{ marginBottom: 14 }}>
              <div className="label">Amount (FLOP)</div>
              <div className="row" style={{ gap: 8 }}>
                <input
                  className="input"
                  style={{ flex: '1 1 200px' }}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  value={amt}
                  onChange={(e) => { setAmt(e.target.value); setReviewing(false); }}
                />
                <button className="btn" type="button" onClick={setMax}>Max</button>
              </div>
              <div className="mut" style={{ fontSize: 12 }}>Max = balance − fee − tip − ED − 0.0002 buffer</div>
            </div>

            <div className="field" style={{ marginBottom: 14 }}>
              <div className="label">Priority tip (FLOP)</div>
              <div className="row" style={{ gap: 8 }}>
                <div className="seg">
                  {TIPS.map((t) => (
                    <button key={t} type="button" className={tip === t ? 'on' : ''} onClick={() => { setTip(t); setReviewing(false); }}>
                      {t === '0' ? 'none' : t}
                    </button>
                  ))}
                </div>
                <input
                  className="input"
                  style={{ width: 110 }}
                  inputMode="decimal"
                  value={tip}
                  onChange={(e) => { setTip(e.target.value); setReviewing(false); }}
                />
              </div>
              <div className="mut" style={{ fontSize: 12 }}>Market tip on this testnet is ~0.2 FLOP for a balances transfer to land.</div>
            </div>

            {est.err && <div className="note" style={{ marginBottom: 10 }}>{est.err}</div>}
            {err && <div className="note" style={{ marginBottom: 10, color: 'var(--bad)' }}>{err}</div>}

            {!reviewing && (
              <div className="row">
                <button className="btn btn-primary" type="button" disabled={!w.hasSeed || busy} onClick={onReview}>
                  Review transfer
                </button>
                {!w.hasSeed && <span className="badge info">no signing key in this wallet</span>}
              </div>
            )}
          </>
        )}

        {w && reviewing && (
          <div className="card" style={{ marginTop: 14 }}>
            <div className="card-title">Review transfer</div>
            <div className="kv"><span>From</span><span>{nameOf(w)} · {short(w.addr)}</span></div>
            <div className="kv"><span>To</span><span>{short(to.trim(), 10)}</span></div>
            <div className="kv"><span>Amount</span><span>{fmt(amtP, 6)} FLOP</span></div>
            <div className="kv"><span>Estimated fee</span><span>{fmt(feeP, 6)} FLOP</span></div>
            <div className="kv"><span>Priority tip</span><span>{fmt(tipP, 6)} FLOP</span></div>
            <div className="kv"><span>Total with fee</span><span>{fmt(totalP, 6)} FLOP</span></div>
            <div className="kv"><span>Remaining balance</span><span>{fmt(free - totalP, 6)} FLOP</span></div>
            <div className="row" style={{ marginTop: 14 }}>
              <button className="btn" type="button" disabled={busy} onClick={() => setReviewing(false)}>Edit</button>
              <button className="btn btn-primary" type="button" disabled={busy} onClick={onSignSend}>
                {busy ? 'Signing…' : 'Sign & send'}
              </button>
              <div className="spacer" />
              <span className="mut" style={{ fontSize: 12 }}>nonce {b ? b.nonce : '—'} · transferKeepAlive</span>
            </div>
          </div>
        )}

        {hash && (
          <div className="note" style={{ marginTop: 14 }}>
            Transaction submitted: <a className="mono" href={`https://testnet.flopscan.io/transactions/${encodeURIComponent(hash)}`} target="_blank" rel="noopener noreferrer">{short(hash, 10)} ↗</a>
          </div>
        )}
      </div>
    </div>
  );
}

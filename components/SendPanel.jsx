'use client';
import { useEffect, useMemo, useState } from 'react';
import { fmt, short, toPlanck, isValidAddress } from '@/lib/flop';
import * as chain from '@/lib/chain';

const FEE_FALLBACK = 220632000000000000n; // transferKeepAlive base fee
const BUF = 200000000000000n; // 0.0002 FLOP headroom
const ED_FALLBACK = 10000000000000000n; // 0.01 FLOP
const TIPS = ['0', '0.2', '0.5', '1'];

// Flooping-style single-wallet send: "Saved wallets" directory (pick + rename the
// active wallet) and the "Send FLOP" dialog (form → review → sign & send).
export default function SendPanel({ wallets, bal, names, onRename, feeInfo, conn, onRefresh, onClose }) {
  const [q, setQ] = useState('');
  const [selAddr, setSelAddr] = useState('');
  const [label, setLabel] = useState('');
  const [to, setTo] = useState('');
  const [amt, setAmt] = useState('');
  const [tip, setTip] = useState('0.2');
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hash, setHash] = useState('');
  const [msg, setMsg] = useState({ kind: '', text: '' });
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

  // keep the rename input in sync with the active wallet
  useEffect(() => {
    if (w) setLabel(names[w.addr] || '');
  }, [w?.addr, names]); // eslint-disable-line react-hooks/exhaustive-deps

  // pull a live balance/nonce when a wallet has none loaded yet
  useEffect(() => {
    if (w && !bal[w.addr] && onRefresh) onRefresh(w.addr);
  }, [w?.addr, bal, onRefresh]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    const out = [];
    for (let i = 0; i < wallets.length && out.length < 200; i++) {
      const x = wallets[i];
      if (!s || nameOf(x).toLowerCase().includes(s) || x.addr.toLowerCase().includes(s)) out.push(x);
    }
    return out;
  }, [wallets, q, names, idxByAddr, len, srcCounts]);

  // live fee estimate (paymentInfo) with debounce
  useEffect(() => {
    let alive = true;
    setEst({ fee: '', err: '' });
    if (!w || !to.trim() || !(amtP > 0n)) return undefined;
    const t = setTimeout(async () => {
      try {
        if (!(await isValidAddress(to.trim()))) { if (alive) setEst({ fee: '', err: 'Use a FLOP Testnet address.' }); return; }
        const f = await chain.estimateFee(w.addr, to.trim(), amtP);
        if (alive) setEst({ fee: f.toString(), err: '' });
      } catch (e) {
        if (alive) setEst({ fee: '', err: String(e.message || e).slice(0, 90) });
      }
    }, 450);
    return () => { alive = false; clearTimeout(t); };
  }, [w?.addr, to, amt]); // eslint-disable-line react-hooks/exhaustive-deps

  function pickWallet(addr) {
    setSelAddr(addr);
    setReviewing(false);
    setHash('');
    setMsg({ kind: '', text: '' });
  }

  function applyRename() {
    if (!w) return;
    const next = label.trim();
    onRename(w.addr, next);
    setMsg({ kind: 'ok', text: next ? `Wallet renamed to “${next}”.` : 'Wallet name reset.' });
  }

  function setMax() {
    const m = free - feeP - tipP - ed - BUF;
    if (m > 0n) setAmt(fmt(m, 6).replace(/,/g, ''));
    else setAmt('');
  }

  async function onReview() {
    setMsg({ kind: '', text: '' });
    setHash('');
    if (!w) return;
    if (!w.hasSeed) { setMsg({ kind: 'err', text: 'Unlock a signing wallet to send FLOP.' }); return; }
    if (!b) { setMsg({ kind: 'info', text: 'Loading balance…' }); if (onRefresh) onRefresh(w.addr); return; }
    if (!to.trim()) { setMsg({ kind: 'err', text: 'Enter a recipient address.' }); return; }
    if (!(await isValidAddress(to.trim()))) { setMsg({ kind: 'err', text: 'Use a FLOP Testnet address.' }); return; }
    if (to.trim() === w.addr) { setMsg({ kind: 'err', text: 'Choose a different wallet as the recipient.' }); return; }
    if (!(amtP > 0n)) { setMsg({ kind: 'err', text: 'Enter a FLOP amount greater than 0.' }); return; }
    const remain = free - amtP - feeP - tipP;
    if (remain < ed) { setMsg({ kind: 'err', text: `Insufficient transferable FLOP after fees and the wallet minimum.` }); return; }
    setReviewing(true);
  }

  async function onSignSend() {
    if (!w || busy) return;
    setBusy(true);
    setMsg({ kind: 'info', text: 'Checking fee again…' });
    try {
      const h = await chain.submitTransfer({
        seed: w.seed, mnemonic: w.mnemonic, to: to.trim(), amountPlanck: amtP,
        nonce: b?.nonce ?? 0, tip: tipP,
      });
      setHash(h);
      setReviewing(false);
      setAmt('');
      setTo('');
      setMsg({ kind: 'ok', text: 'Transfer submitted to FLOP Testnet.' });
      if (onRefresh) onRefresh(w.addr);
    } catch (e) {
      setMsg({ kind: 'err', text: String(e.message || e).slice(0, 180) });
    } finally {
      setBusy(false);
    }
  }

  const rows = len <= 200 ? wallets : filtered;
  const recipientChoices = len <= 200 ? wallets.filter((x) => x.addr !== selAddr) : [];

  return (
    <div className="flp">
      <div className="flp-col">
        {/* Saved wallets directory — switch active wallet + rename it */}
        <details className="flp-card flp-expand" open>
          <summary>Saved wallets <span className="flp-count">{wallets.length.toLocaleString()}</span></summary>

          {len > 200 && (
            <>
              <label className="flp-f" htmlFor="flp-search">Search wallets</label>
              <input id="flp-search" type="text" placeholder="Name or address" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" spellCheck="false" />
            </>
          )}

          <div style={{ marginTop: len > 200 ? 10 : 0 }}>
            {!rows.length && <div className="flp-empty">No wallets yet. Import a wallet JSON in the Import tab.</div>}
            {rows.map((x) => {
              const active = x.addr === selAddr;
              return (
                <div key={x.addr} className={`flp-wallet-row${active ? ' active' : ''}`}>
                  <button type="button" className="flp-wallet-main" onClick={() => pickWallet(x.addr)} disabled={active}>
                    <span className="flp-wallet-label">{nameOf(x)}</span>
                    <span className="flp-wallet-addr">{short(x.addr)}</span>
                    <span className="flp-wallet-pills">
                      {active && <span className="flp-pill ok">Active · default</span>}
                      {!x.hasSeed && <span className="flp-pill">watch only</span>}
                      {bal[x.addr] && <span className="flp-pill">{fmt(bal[x.addr].free, 4)} FLOP</span>}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
          {len > 200 && rows.length >= 200 && (
            <div className="flp-src">Showing first 200 matches — type to narrow it down.</div>
          )}

          {w && (
            <div style={{ marginTop: 14 }}>
              <label className="flp-f" htmlFor="flp-rename">Rename active wallet</label>
              <div className="flp-btnrow nowrap" style={{ marginTop: 0 }}>
                <input id="flp-rename" type="text" placeholder="New label" autoComplete="off" value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') applyRename(); }} />
                <button className="flp-btn" type="button" onClick={applyRename}>Rename</button>
              </div>
            </div>
          )}
        </details>

        {/* Send FLOP — flooping payment dialog */}
        <section className="flp-card">
          <div className="flp-card-head">
            <h2>Send FLOP</h2>
            {onClose && <button type="button" className="flp-iconbtn" aria-label="Close transfer" onClick={onClose}>×</button>}
          </div>
          <div className="flp-src">
            {w ? `FLOP Testnet · ${nameOf(w)} · ${short(w.addr)}` : 'FLOP Testnet · no wallet selected'}
          </div>

          {!reviewing && (
            <div>
              {recipientChoices.length > 0 && (
                <>
                  <label className="flp-f" htmlFor="flp-saved">My wallets</label>
                  <select id="flp-saved" value={recipientChoices.some((x) => x.addr === to.trim()) ? to.trim() : ''} onChange={(e) => { setTo(e.target.value); setReviewing(false); }}>
                    <option value="">Choose a wallet</option>
                    {recipientChoices.map((x) => (
                      <option key={x.addr} value={x.addr}>{nameOf(x)} · {short(x.addr)}</option>
                    ))}
                  </select>
                </>
              )}

              <label className="flp-f" htmlFor="flp-to">Recipient address</label>
              <textarea
                id="flp-to"
                rows={2}
                placeholder="5…"
                autoCapitalize="off"
                spellCheck="false"
                autoComplete="off"
                value={to}
                onChange={(e) => { setTo(e.target.value); setMsg({ kind: '', text: '' }); }}
              />

              <label className="flp-f" htmlFor="flp-amt">Amount (FLOP)</label>
              <div className="flp-amount">
                <input
                  id="flp-amt"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  value={amt}
                  onChange={(e) => { setAmt(e.target.value); setMsg({ kind: '', text: '' }); }}
                />
                <button type="button" className="flp-btn" onClick={setMax}>Max</button>
              </div>

              <label className="flp-f">Priority tip (FLOP)</label>
              <div className="flp-chips">
                {TIPS.map((t) => (
                  <button key={t} type="button" className={`flp-chip${tip === t ? ' on' : ''}`} onClick={() => setTip(t)}>
                    {t === '0' ? 'none' : t}
                  </button>
                ))}
                <input
                  type="text"
                  inputMode="decimal"
                  style={{ width: 90, minHeight: 36, padding: '6px 10px', borderRadius: 999 }}
                  value={tip}
                  onChange={(e) => setTip(e.target.value)}
                />
              </div>
              <div className="flp-src">Tip 0.2 FLOP is what balances transfers need to land on this testnet right now.</div>

              {est.err && <div className={`flp-status show err`}>{est.err}</div>}

              <div className="flp-btnrow">
                <button type="button" className="flp-btn primary" onClick={onReview} disabled={!w}>
                  Review transfer
                </button>
              </div>
            </div>
          )}

          {reviewing && w && (
            <div>
              <dl>
                <dt>From</dt>
                <dd className="mono">{nameOf(w)} · {w.addr}</dd>
                <dt>To</dt>
                <dd className="mono">{to.trim()}</dd>
                <dt>Amount</dt>
                <dd>{fmt(amtP, 6)} FLOP</dd>
                <dt>Estimated fee</dt>
                <dd>{fmt(feeP, 6)} FLOP</dd>
                <dt>Priority tip</dt>
                <dd>{fmt(tipP, 6)} FLOP</dd>
                <dt>Total with fee</dt>
                <dd className="flp-total">{fmt(totalP, 6)} FLOP</dd>
                <dt>Remaining balance</dt>
                <dd>{fmt(free - totalP, 6)} FLOP</dd>
              </dl>
              <div className="flp-btnrow nowrap">
                <button type="button" className="flp-btn" disabled={busy} onClick={() => setReviewing(false)}>Edit</button>
                <button type="button" className="flp-btn primary" disabled={busy} onClick={onSignSend}>
                  {busy ? 'Signing…' : 'Sign & send'}
                </button>
              </div>
            </div>
          )}

          {msg.text && <div className={`flp-status show ${msg.kind || 'info'}`} role="status">{msg.text}</div>}

          {hash && (
            <a className="flp-btn" style={{ display: 'flex', marginTop: 12 }} href={`https://testnet.flopscan.io/transactions/${encodeURIComponent(hash)}`} target="_blank" rel="noopener noreferrer">
              View on Flopscan
            </a>
          )}
        </section>
      </div>
    </div>
  );
}

'use client';
import { useEffect, useMemo, useState } from 'react';
import { fmt, short, toPlanck, isValidAddress } from '@/lib/flop';
import * as chain from '@/lib/chain';
import Select from './Select';

const FEE_FALLBACK = 220632000000000000n; // transferKeepAlive base fee
const BUF = 200000000000000n; // 0.0002 FLOP headroom
const ED_FALLBACK = 10000000000000000n; // 0.01 FLOP
const TIPS = ['0', '0.2', '0.5', '1'];
const ORACLE_URL = 'https://flop-miner-doctor.vercel.app/api/v1/oracle';
const AUTO_FALLBACK = '0.2';
const MAX_OPTIONS = 400;

// Flooping-style single-wallet send, tuned for mobile + desktop:
//  • left (desktop) / top (mobile): balance card for the selected wallet + live refresh
//  • right (desktop) / bottom (mobile): Send FLOP form (from-wallet selector, recipient, amount,
//    priority tip incl. oracle-driven "auto", review → sign & send)
export default function SendPanel({ wallets, bal, names, onRename, feeInfo, conn, onRefresh, onClose }) {
  const [q, setQ] = useState('');
  const [selAddr, setSelAddr] = useState('');
  const [to, setTo] = useState('');
  const [amt, setAmt] = useState('');
  const [tipMode, setTipMode] = useState('auto'); // 'auto' | '0' | '0.2' | '0.5' | '1'
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hash, setHash] = useState('');
  const [msg, setMsg] = useState({ kind: '', text: '' });
  const [est, setEst] = useState({ fee: '', err: '' });
  const [refreshing, setRefreshing] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState('');
  const [label, setLabel] = useState('');
  const [oracle, setOracle] = useState({ ready: false, tip: AUTO_FALLBACK, p50: '', rec: '', at: '', err: '' });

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
  const reserved = b ? BigInt(b.reserved || '0') : 0n;
  const ed = BigInt(feeInfo?.ed || '0') > 0n ? BigInt(feeInfo.ed) : ED_FALLBACK;
  const feeGuess = BigInt(feeInfo?.fee || '0') > 0n ? BigInt(feeInfo.fee) : FEE_FALLBACK;

  const tipStr = tipMode === 'auto' ? (oracle.tip || AUTO_FALLBACK) : tipMode;
  const tipP = toPlanck(tipStr || '0');
  const amtP = toPlanck(amt || '0');
  const feeP = est.fee ? BigInt(est.fee) : feeGuess;
  const totalP = amtP + feeP + tipP;

  // keep the rename input in sync with the active wallet
  useEffect(() => {
    if (w) setLabel(names[w.addr] || '');
  }, [w?.addr, names]); // eslint-disable-line react-hooks/exhaustive-deps

  // pull a live balance/nonce when a wallet has none loaded yet
  useEffect(() => {
    if (w && !bal[w.addr] && onRefresh) onRefresh(w.addr).catch(() => {});
  }, [w?.addr, bal, onRefresh]);

  // oracle: priority tip that lands on this testnet right now (auto)
  async function loadOracle() {
    try {
      const r = await fetch(ORACLE_URL, { cache: 'no-store' });
      if (!r.ok) throw new Error('oracle ' + r.status);
      const j = await r.json();
      const p50 = Number(j?.liveTips?.p50TipFlop);
      const rec = Number(j?.gas?.recommendedTipFlop);
      let v = AUTO_FALLBACK;
      if (Number.isFinite(p50) && p50 > 0) v = String(p50);
      else if (Number.isFinite(rec) && rec > 0) v = String(rec);
      v = String(Number(Number(v).toFixed(6)));
      setOracle({
        ready: true, tip: v,
        p50: Number.isFinite(p50) ? String(p50) : '',
        rec: Number.isFinite(rec) ? String(rec) : '',
        at: new Date().toTimeString().slice(0, 8), err: '',
      });
    } catch (e) {
      setOracle((o) => ({ ...o, ready: true, err: String(e.message || e).slice(0, 80) }));
    }
  }
  useEffect(() => {
    loadOracle();
    const id = setInterval(loadOracle, 60000);
    return () => clearInterval(id);
  }, []);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    const out = [];
    for (let i = 0; i < wallets.length && out.length < 200; i++) {
      const x = wallets[i];
      if (!s || nameOf(x).toLowerCase().includes(s) || x.addr.toLowerCase().includes(s)) out.push(x);
    }
    return out;
  }, [wallets, q, names, idxByAddr, len, srcCounts]); // eslint-disable-line react-hooks/exhaustive-deps

  const fromOptions = len <= MAX_OPTIONS ? wallets : filtered;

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

  // refresh balance + nonce (and the oracle tip) straight from chain — no page reload
  async function refreshNow() {
    if (!w || refreshing) return;
    setRefreshing(true);
    setMsg({ kind: '', text: '' });
    try {
      if (onRefresh) await onRefresh(w.addr);
      setRefreshedAt(new Date().toTimeString().slice(0, 8));
      await loadOracle();
    } catch (e) {
      setMsg({ kind: 'err', text: 'Refresh failed: ' + String(e.message || e).slice(0, 120) });
    } finally {
      setRefreshing(false);
    }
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
    if (!b) { setMsg({ kind: 'info', text: 'Loading balance…' }); if (onRefresh) onRefresh(w.addr).catch(() => {}); return; }
    if (!to.trim()) { setMsg({ kind: 'err', text: 'Enter a recipient address.' }); return; }
    if (!(await isValidAddress(to.trim()))) { setMsg({ kind: 'err', text: 'Use a FLOP Testnet address.' }); return; }
    if (to.trim() === w.addr) { setMsg({ kind: 'err', text: 'Choose a different wallet as the recipient.' }); return; }
    if (!(amtP > 0n)) { setMsg({ kind: 'err', text: 'Enter a FLOP amount greater than 0.' }); return; }
    const remain = free - amtP - feeP - tipP;
    if (remain < ed) { setMsg({ kind: 'err', text: 'Insufficient transferable FLOP after fees and the wallet minimum.' }); return; }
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
      if (onRefresh) onRefresh(w.addr).catch(() => {});
    } catch (e) {
      setMsg({ kind: 'err', text: String(e.message || e).slice(0, 180) });
    } finally {
      setBusy(false);
    }
  }

  const recipientChoices = len <= 200 ? wallets.filter((x) => x.addr !== selAddr) : [];

  const fromOpts = useMemo(() => {
    const arr = fromOptions.map((x) => ({ value: x.addr, label: `${nameOf(x)} · ${short(x.addr)}` }));
    if (w && !fromOptions.some((x) => x.addr === w.addr)) {
      arr.unshift({ value: w.addr, label: `${nameOf(w)} · ${short(w.addr)}` });
    }
    return arr;
  }, [fromOptions, w]); // eslint-disable-line react-hooks/exhaustive-deps

  const recipientOpts = useMemo(
    () => [{ value: '', label: 'Choose a wallet' }].concat(
      recipientChoices.map((x) => ({ value: x.addr, label: `${nameOf(x)} · ${short(x.addr)}` })),
    ),
    [recipientChoices], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const tipChips = [{ id: 'auto', label: `auto${oracle.ready && !oracle.err ? ' · ' + oracle.tip : ''}` }]
    .concat(TIPS.map((t) => ({ id: t, label: t === '0' ? 'none' : t })));

  return (
    <div className="flp sendgrid">
      {/* Balance card — flooping wallet card: name, address, big balance, stats, live refresh */}
      <aside className="flp-card flp-balance">
        <div className="flp-card-head">
          <h2>{w ? nameOf(w) : 'Wallet'}</h2>
        </div>
        <div className="flp-src mono">{w ? w.addr : 'no wallet selected'}</div>

        <div className="flp-balrow">
          <span className="flp-bal">{fmt(free, 4)}</span>
          <span className="flp-balunit">FLOP</span>
        </div>
        <div className="flp-src">
          {refreshedAt ? `Updated ${refreshedAt}` : (b ? 'On-chain balance' : 'Loading balance…')}
          {' · '}block #{conn?.block ? conn.block.toLocaleString() : '—'}
        </div>

        <div className="flp-stats">
          <div><div className="k">Transferable</div><div className="v">{fmt(free, 4)}</div></div>
          <div><div className="k">Reserved</div><div className="v">{fmt(reserved, 4)}</div></div>
          <div><div className="k">Nonce</div><div className="v">{b ? b.nonce : '—'}</div></div>
          <div><div className="k">Network fee</div><div className="v">{fmt(feeGuess, 6)}</div></div>
        </div>

        <div className="flp-btnrow">
          <button type="button" className="flp-btn" onClick={refreshNow} disabled={!w || refreshing}>
            {refreshing ? 'Refreshing…' : 'Refresh balance'}
          </button>
        </div>

        {w && (
          <details className="flp-expand flp-rename-box">
            <summary>Rename wallet</summary>
            <div className="flp-btnrow flp-rename-row" style={{ marginTop: 0 }}>
              <input
                id="flp-rename"
                type="text"
                placeholder="New label"
                autoComplete="off"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') applyRename(); }}
              />
              <button className="flp-btn" type="button" onClick={applyRename}>Rename</button>
            </div>
          </details>
        )}
      </aside>

      {/* Send FLOP — flooping payment dialog */}
      <section className="flp-card flp-sendcard">
        <div className="flp-card-head">
          <h2>Send FLOP</h2>
          {onClose && <button type="button" className="flp-iconbtn" aria-label="Close transfer" onClick={onClose}>×</button>}
        </div>
        <div className="flp-src">
          {w ? `FLOP Testnet · ${nameOf(w)} · ${short(w.addr)}` : 'FLOP Testnet · no wallet selected'}
        </div>

        {!reviewing && (
          <div>
            <label className="flp-f" htmlFor="flp-from">From wallet</label>
            {len > MAX_OPTIONS && (
              <input
                type="text"
                className="flp-search"
                placeholder={`Search ${len.toLocaleString()} wallets (name or address)`}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                autoComplete="off"
                spellCheck="false"
                aria-label="Search wallets"
              />
            )}
            <Select
              id="flp-from"
              value={selAddr}
              onChange={pickWallet}
              placeholder="Choose a wallet"
              ariaLabel="From wallet"
              options={fromOpts}
              searchable={len <= MAX_OPTIONS ? undefined : false}
              emptyText="No wallet matches"
            />

            {recipientChoices.length > 0 && (
              <>
                <label className="flp-f" htmlFor="flp-saved">My wallets</label>
                <Select
                  id="flp-saved"
                  value={recipientChoices.some((x) => x.addr === to.trim()) ? to.trim() : ''}
                  onChange={(v) => { setTo(v); setReviewing(false); }}
                  placeholder="Choose a wallet"
                  ariaLabel="Recipient from my wallets"
                  options={recipientOpts}
                />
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
              {tipChips.map((c) => (
                <button key={c.id} type="button" className={`flp-chip${tipMode === c.id ? ' on' : ''}`} onClick={() => setTipMode(c.id)}>
                  {c.label}
                </button>
              ))}
            </div>
            <div className="flp-src">
              {tipMode === 'auto'
                ? (oracle.err
                  ? `Oracle unreachable (${oracle.err}) — using fallback ${oracle.tip} FLOP.`
                  : `Auto follows the oracle: live p50 tip${oracle.p50 ? ' ' + oracle.p50 : ''}${oracle.rec ? ' · min ' + oracle.rec : ''}${oracle.at ? ' · ' + oracle.at : ''} → ${oracle.tip} FLOP.`)
                : 'Tip 0.2 FLOP is what balances transfers need to land on this testnet right now.'}
            </div>

            {est.err && <div className="flp-status show err">{est.err}</div>}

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
              <dt>Priority tip{tipMode === 'auto' ? ' (auto · oracle)' : ''}</dt>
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
  );
}

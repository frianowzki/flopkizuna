'use client';
import { useRef, useState } from 'react';
import WalletTable from './WalletTable';
import { fmt } from '@/lib/flop';

const ED = 10000000000000000n;
const FEE_FALLBACK = 220632000000000000n;

export default function ImportPanel({
  wallets, bal, balInfo, sel, setSel, errors, onFiles, onLoadBal,
  onExportWallets, onClear, doneLoad, totalFree, vouchers, voucherPolicy, voucherInfo, onScanVouchers, feePlanck,
}) {
  const inp = useRef(null);
  const [over, setOver] = useState(false);
  const [customN, setCustomN] = useState('');
  const [minBal, setMinBal] = useState('');
  const [note, setNote] = useState('');

  const total = wallets.length;
  const selArr = Array.from(sel);
  let selFree = 0n;
  for (const a of selArr) if (bal[a]) selFree += BigInt(bal[a].free || '0');
  const withBal = wallets.filter(w => bal[w.addr] && BigInt(bal[w.addr].free || '0') > 0n).length;

  // only wallets that can actually afford a transfer (fee + existential deposit + a little left to send)
  const fee = BigInt(feePlanck || 0) > 0n ? BigInt(feePlanck) : FEE_FALLBACK;
  const minSend = fee + ED;
  const eligibleAddrs = wallets.filter(w => bal[w.addr] && BigInt(bal[w.addr].free || '0') > minSend).map(w => w.addr);
  const eligibleSet = new Set(eligibleAddrs);

  function pickCount(n, label) {
    const k = Math.min(n, eligibleAddrs.length);
    if (k <= 0) { setSel(new Set()); setNote('No wallet has enough FLOP for a transfer yet (need more than fee + ED).'); return; }
    const pool = eligibleAddrs.slice();
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    setSel(new Set(pool.slice(0, k)));
    setNote(label && k < n ? `Only ${eligibleAddrs.length.toLocaleString()} wallets have enough FLOP — selected those.` : '');
  }
  function pickShard(pct) {
    pickCount(Math.max(1, Math.round(total * pct / 100)), true);
  }
  function pickCustom() {
    const n = Math.max(0, Math.floor(Number(customN) || 0));
    if (!n) return;
    pickCount(n, true);
  }
  function pickAll() {
    setSel(new Set(wallets.map(w => w.addr)));
    setNote('');
  }
  function pickMin() {
    const thr = BigInt(Math.round((Number(minBal) || 0) * 1e6)) * 10n ** 12n;
    setSel(new Set(wallets.filter(w => bal[w.addr] && BigInt(bal[w.addr].free || '0') >= thr).map(w => w.addr)));
    setNote('');
  }
  function toggle(addr) {
    const s = new Set(sel);
    if (s.has(addr)) s.delete(addr); else s.add(addr);
    setSel(s);
  }

  return (
    <div className="grid">
      <div className="card">
        <div className="card-title">01 / Import wallet JSON <span className="tag">client-side · keys are never sent to a server</span></div>
        <div
          className={`drop ${over ? 'over' : ''}`}
          onClick={() => inp.current && inp.current.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files?.length) onFiles(e.dataTransfer.files); }}
        >
          <div className="drop-title">Drop JSON files here — or click to choose</div>
          <div className="drop-sub">Single wallet, array, object map, or NDJSON. Multiple files at once are fine. Auto-detects seed / mnemonic / ss58 address.</div>
          <input ref={inp} type="file" accept=".json,.txt,.ndjson,application/json" multiple hidden
            onChange={(e) => { if (e.target.files?.length) onFiles(e.target.files); e.target.value = ''; }} />
        </div>
        {errors && errors.length > 0 && (
          <div className="note" style={{ marginTop: 12 }}>
            {errors.slice(0, 6).map((e, i) => <div key={i}>{e}</div>)}
            {errors.length > 6 && <div>+{errors.length - 6} more</div>}
          </div>
        )}
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn" disabled={!wallets.length} onClick={onExportWallets}>Export wallets JSON</button>
          <button className="btn btn-ghost" disabled={!wallets.length} onClick={onClear}>Clear all</button>
          <div className="spacer" />
          <span className="mut" style={{ fontSize: 12 }}>Keys live only in this tab memory</span>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
        <div className="stat" style={{ '--sc': 'var(--p1)' }}>
          <div className="stat-k">Wallets loaded</div>
          <div className="stat-v">{total.toLocaleString()}</div>
          <div className="stat-s">{wallets.filter(w => w.hasSeed).length.toLocaleString()} with signing key</div>
        </div>
        <div className="stat" style={{ '--sc': 'var(--p5)' }}>
          <div className="stat-k">Total FLOP in file</div>
          <div className="stat-v">{fmt(totalFree || 0n, 2)}</div>
          <div className="stat-s">live · {withBal.toLocaleString()} wallets funded</div>
        </div>
        <div className="stat" style={{ '--sc': 'var(--p2)' }} title="On-chain voucher asset (0x9eeb…76ee) balance held by the wallets in this file, read straight from the chain — same number the FLOP explorer /vouchers endpoint returns.">
          <div className="stat-k">Voucher (on-chain)</div>
          {voucherInfo && voucherInfo.on && voucherInfo.phase === 'chain' ? (
            <>
              <div className="stat-v">…</div>
              <div className="stat-s">reading chain {voucherInfo.done.toLocaleString()} / {voucherInfo.total.toLocaleString()}</div>
            </>
          ) : (
            <>
              <div className="stat-v voucher-cell">{vouchers ? fmt(BigInt(vouchers.total), 2) : '—'}</div>
              <div className="stat-s">{vouchers ? `${vouchers.holders.toLocaleString()} wallets hold vouchers` : 'voucher read not run yet'}</div>
            </>
          )}
        </div>
        <div className="stat" style={{ '--sc': 'var(--p7)' }} title="Secondary estimate under the G_n policy: sum of min(paid FLOP, G_n × 2e-8) over settled compute channels from the FLOP explorer. Computed on the first 1,500 wallets only (1+ explorer request per wallet).">
          <div className="stat-k">G_n policy est.</div>
          {voucherInfo && voucherInfo.on && voucherInfo.phase === 'gn' ? (
            <>
              <div className="stat-v">…</div>
              <div className="stat-s">scanning {voucherInfo.done.toLocaleString()} / {voucherInfo.total.toLocaleString()}</div>
            </>
          ) : voucherPolicy ? (
            <>
              <div className="stat-v voucher-cell">{voucherPolicy.totalVoucher.toLocaleString(undefined, { maximumFractionDigits: 4 })}</div>
              <div className="stat-s">FLOP est. · {Math.round(voucherPolicy.totalGn).toLocaleString()} G_n · {voucherPolicy.wallets.toLocaleString()} wallets · first {voucherPolicy.scanned.toLocaleString()}</div>
            </>
          ) : (
            <>
              <div className="stat-v">—</div>
              <div className="stat-s">estimate not run yet</div>
            </>
          )}
        </div>
        <div className="stat" style={{ '--sc': 'var(--p6)' }}>
          <div className="stat-k">Selected</div>
          <div className="stat-v">{sel.size.toLocaleString()}</div>
          <div className="stat-s">{total ? Math.round(sel.size / total * 100) + '% of total' : '—'}</div>
        </div>
        <div className="stat" style={{ '--sc': 'var(--p7)' }}>
          <div className="stat-k">Selected balance</div>
          <div className="stat-v">{fmt(selFree, 2)}</div>
          <div className="stat-s">FLOP (live)</div>
        </div>
        <div className="stat" style={{ '--sc': 'var(--p3)' }}>
          <div className="stat-k">Completed</div>
          <div className="stat-v">{(doneLoad ? Object.keys(doneLoad).length : 0).toLocaleString()}</div>
          <div className="stat-s">tx already confirmed</div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">Balance + selection <span className="tag">{balInfo.on ? `${balInfo.done.toLocaleString()} / ${balInfo.total.toLocaleString()}` : (total ? 'balances not loaded yet' : '')}</span></div>
        {balInfo.on && <div className="bar" style={{ marginBottom: 12 }}><i style={{ width: Math.round(balInfo.done / Math.max(1, balInfo.total) * 100) + '%' }} /></div>}
        {voucherInfo && voucherInfo.on && <div className="bar" style={{ marginBottom: 12 }}><i style={{ width: Math.round(voucherInfo.done / Math.max(1, voucherInfo.total) * 100) + '%' }} /></div>}
        {voucherInfo && voucherInfo.on && voucherInfo.phase === 'gn' && (
          <div className="mut" style={{ fontSize: 12, marginBottom: 10 }}>
            On-chain vouchers done. Now scanning G_n estimate {voucherInfo.done.toLocaleString()} / {voucherInfo.total.toLocaleString()} wallets{voucherInfo.policyTotal > voucherInfo.total ? ` (first ${voucherInfo.total.toLocaleString()} of ${voucherInfo.policyTotal.toLocaleString()})` : ''} — 1+ explorer request per wallet, this can take a few minutes.
          </div>
        )}
        <div className="row" style={{ marginBottom: 12 }}>
          <button className="btn btn-primary" disabled={!total || balInfo.on} onClick={onLoadBal}>{balInfo.on ? 'Loading…' : 'Load live balances'}</button>
          {onScanVouchers && (
            <button className="btn" disabled={!total || (voucherInfo && voucherInfo.on)} onClick={onScanVouchers}>
              {voucherInfo && voucherInfo.on ? 'Scanning vouchers…' : 'Rescan vouchers'}
            </button>
          )}
          <div className="spacer" />
          <div className="seg">
            <button onClick={pickAll} disabled={!total}>All</button>
            <button onClick={() => { setSel(new Set()); setNote(''); }} disabled={!total}>None</button>
            <button onClick={() => { const s = new Set(sel); setSel(new Set(wallets.filter(w => !s.has(w.addr)).map(w => w.addr))); }} disabled={!total}>Invert</button>
            <button onClick={() => pickShard(25)} disabled={!total}>25%</button>
            <button onClick={() => pickShard(50)} disabled={!total}>50%</button>
            <button onClick={() => pickShard(75)} disabled={!total}>75%</button>
          </div>
          <input className="input" style={{ width: 110 }} placeholder="Wallet count" value={customN} onChange={(e) => setCustomN(e.target.value)} />
          <button className="btn btn-sm" disabled={!total || !customN} onClick={pickCustom}>Pick random</button>
          <input className="input" style={{ width: 130 }} placeholder="min FLOP" value={minBal} onChange={(e) => setMinBal(e.target.value)} />
          <button className="btn btn-sm" disabled={!total} onClick={pickMin}>≥ balance</button>
        </div>
        <div className="row" style={{ marginBottom: 10 }}>
          <span className="mut" style={{ fontSize: 12 }} title={`A wallet is eligible when its live balance is greater than the tx fee (${fmt(fee, 6)} FLOP) + ED (0.01 FLOP) + a little to send`}>
            Eligible to send: <b style={{ color: 'var(--txt)' }}>{eligibleAddrs.length.toLocaleString()}</b> of {total.toLocaleString()} wallets (balance &gt; fee + ED)
            {sel.size > 0 && (() => { let n = 0; for (const a of selArr) if (eligibleSet.has(a)) n++; return <> · <b style={{ color: 'var(--txt)' }}>{n.toLocaleString()}</b> selected are eligible</>; })()}
          </span>
          {note && <span className="badge warn">{note}</span>}
        </div>
        {voucherPolicy && (voucherPolicy.capped > 0 || voucherPolicy.failed > 0) && (
          <div className="row" style={{ marginBottom: 10 }}>
            <span className="badge warn">
              G_n est.: {voucherPolicy.scanned.toLocaleString()} wallets scanned{voucherPolicy.capped ? ` · ${voucherPolicy.capped} hit the channel page cap` : ''}{voucherPolicy.failed ? ` · ${voucherPolicy.failed} could not be read` : ''}
            </span>
          </div>
        )}
        <WalletTable wallets={wallets} bal={bal} sel={sel} onToggle={toggle} vouchers={vouchers} voucherPolicy={voucherPolicy} minSend={minSend} />
      </div>
    </div>
  );
}

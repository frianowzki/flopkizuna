'use client';
import { useRef, useState } from 'react';
import WalletTable from './WalletTable';
import { MagicCard } from './ui/magic-card';
import { BorderBeam } from './ui/border-beam';
import { Meteors } from './ui/meteors';
import { ShimmerButton } from './ui/shimmer-button';
import { MovingBorderButton } from './ui/moving-border';
import { NumberTicker } from './ui/number-ticker';
import { fmt, short } from '@/lib/flop';

export default function ImportPanel({
  wallets, bal, balInfo, sel, setSel, errors, onFiles, onLoadBal,
  onExportWallets, onClear, doneLoad, totalFree,
}) {
  const inp = useRef(null);
  const [over, setOver] = useState(false);
  const [customN, setCustomN] = useState('');
  const [minBal, setMinBal] = useState('');

  const total = wallets.length;
  const selArr = Array.from(sel);
  let selFree = 0n;
  for (const a of selArr) if (bal[a]) selFree += BigInt(bal[a].free || '0');
  const withBal = wallets.filter(w => bal[w.addr] && BigInt(bal[w.addr].free || '0') > 0n).length;

  function pickShard(pct) {
    const n = Math.max(1, Math.round(total * pct / 100));
    const idx = wallets.map((_, i) => i);
    for (let i = idx.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    setSel(new Set(idx.slice(0, n).map(i => wallets[i].addr)));
  }
  function pickCustom() {
    const n = Math.min(total, Math.max(0, Math.floor(Number(customN) || 0)));
    if (!n) return;
    const idx = wallets.map((_, i) => i);
    for (let i = idx.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    setSel(new Set(idx.slice(0, n).map(i => wallets[i].addr)));
  }
  function pickMin() {
    const thr = BigInt(Math.round((Number(minBal) || 0) * 1e6)) * 10n ** 12n;
    setSel(new Set(wallets.filter(w => bal[w.addr] && BigInt(bal[w.addr].free || '0') >= thr).map(w => w.addr)));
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
          style={{ position: 'relative', overflow: 'hidden' }}
          onClick={() => inp.current && inp.current.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files?.length) onFiles(e.dataTransfer.files); }}
        >
          <Meteors number={10} />
          <div className="drop-title" style={{ position: 'relative', zIndex: 1 }}>Drop JSON files here — or click to choose</div>
          <div className="drop-sub" style={{ position: 'relative', zIndex: 1 }}>Single wallet, array, object map, or NDJSON. Multiple files at once are fine. Auto-detects seed / mnemonic / ss58 address.</div>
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
          <MovingBorderButton disabled={!wallets.length} onClick={onExportWallets}>Export wallets JSON</MovingBorderButton>
          <button className="btn btn-ghost" disabled={!wallets.length} onClick={onClear}>Clear all</button>
          <div className="spacer" />
          <span className="mut" style={{ fontSize: 12 }}>Keys live only in this tab memory</span>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(196px, 1fr))' }}>
        <MagicCard className="stat relative overflow-hidden">
          <BorderBeam duration={11} />
          <div className="stat-k">Wallets loaded</div>
          <div className="stat-v"><NumberTicker value={total} /></div>
          <div className="stat-s">{wallets.filter(w => w.hasSeed).length.toLocaleString()} with signing key</div>
        </MagicCard>
        <MagicCard className="stat relative overflow-hidden">
          <div className="stat-k">Total FLOP in file</div>
          <div className="stat-v">{fmt(totalFree || 0n, 2)}</div>
          <div className="stat-s">live · {withBal.toLocaleString()} wallets funded</div>
        </MagicCard>
        <MagicCard className="stat relative overflow-hidden">
          <div className="stat-k">Selected</div>
          <div className="stat-v"><NumberTicker value={sel.size} /></div>
          <div className="stat-s">{total ? Math.round(sel.size / total * 100) + '% of total' : '—'}</div>
        </MagicCard>
        <MagicCard className="stat relative overflow-hidden">
          <div className="stat-k">Selected balance</div>
          <div className="stat-v">{fmt(selFree, 2)}</div>
          <div className="stat-s">FLOP (live)</div>
        </MagicCard>
        <MagicCard className="stat relative overflow-hidden">
          <div className="stat-k">Completed</div>
          <div className="stat-v"><NumberTicker value={doneLoad ? Object.keys(doneLoad).length : 0} /></div>
          <div className="stat-s">tx already confirmed</div>
        </MagicCard>
      </div>

      <div className="card">
        <div className="card-title">Balance + selection <span className="tag">{balInfo.on ? `${balInfo.done.toLocaleString()} / ${balInfo.total.toLocaleString()}` : (total ? 'balances not loaded yet' : '')}</span></div>
        {balInfo.on && <div className="bar" style={{ marginBottom: 12 }}><i style={{ width: Math.round(balInfo.done / Math.max(1, balInfo.total) * 100) + '%' }} /></div>}
        <div className="row" style={{ marginBottom: 12 }}>
          <ShimmerButton disabled={!total || balInfo.on} onClick={onLoadBal}>{balInfo.on ? 'Loading…' : 'Load live balances'}</ShimmerButton>
          <div className="spacer" />
          <div className="seg">
            <button onClick={() => setSel(new Set(wallets.map(w => w.addr)))} disabled={!total}>All</button>
            <button onClick={() => setSel(new Set())} disabled={!total}>None</button>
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
        <WalletTable wallets={wallets} bal={bal} sel={sel} onToggle={toggle} />
      </div>
    </div>
  );
}

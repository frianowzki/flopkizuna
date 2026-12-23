'use client';
import VirtualTable from './VirtualTable';
import { fmt, short } from '@/lib/flop';

const COLS = '26px 46px 1.5fr 0.8fr 0.6fr 0.7fr';

export default function WalletTable({ wallets, bal, sel, onToggle, height = 340 }) {
  return (
    <VirtualTable
      cols={COLS}
      head={['', '#', 'address', 'flop', 'nonce', 'key']}
      rows={wallets}
      height={height}
      renderRow={(w, i) => {
        const b = bal[w.addr];
        const isSel = sel.has(w.addr);
        return (
          <>
            <input className="chk" type="checkbox" checked={isSel} onChange={() => onToggle(w.addr)} />
            <span className="mut2 mono">{i + 1}</span>
            <span className="mono cell-clip" title={w.addr}>{w.addr}</span>
            <span className="mono cell-clip">{b ? fmt(b.free, 4) : <span className="mut2">—</span>}</span>
            <span className="mono cell-clip mut">{b ? b.nonce : '—'}</span>
            <span>{w.hasSeed ? <span className="badge ok">seed</span> : <span className="badge">read</span>}</span>
          </>
        );
      }}
      empty="No wallets yet — import a JSON file first"
    />
  );
}

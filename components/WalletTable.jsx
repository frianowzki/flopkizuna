'use client';
import VirtualTable from './VirtualTable';
import AddrLink from './AddrLink';
import { fmt, short } from '@/lib/flop';

const COLS = '26px 46px 1.5fr 0.8fr 0.8fr 0.55fr 0.62fr';

export default function WalletTable({ wallets, bal, sel, onToggle, height = 340, voucherPolicy, minSend }) {
  return (
    <VirtualTable
      cols={COLS}
      head={['', '#', 'address', 'flop', 'voucher', 'nonce', 'key']}
      rows={wallets}
      height={height}
      renderRow={(w, i) => {
        const b = bal[w.addr];
        const isSel = sel.has(w.addr);
        return (
          <>
            <input className="chk" type="checkbox" checked={isSel} onChange={() => onToggle(w.addr)} />
            <span className="mut2 mono">{i + 1}</span>
            <AddrLink addr={w.addr} className="mono cell-clip" style={{ display: 'block' }} />
            <span className="mono cell-clip" style={b && minSend && BigInt(b.free || '0') > minSend ? undefined : { color: 'var(--mut2)' }} title={b ? (minSend && BigInt(b.free || '0') > minSend ? 'enough to send' : 'below fee + ED') : ''}>{b ? fmt(b.free, 4) : <span className="mut2">—</span>}</span>
            <span className="mono cell-clip">{voucherPolicy && voucherPolicy.byAddr[w.addr] ? <span style={{ color: 'var(--p2)' }} title={`G_n ${Math.round(voucherPolicy.byAddr[w.addr].gn).toLocaleString()} · paid ${voucherPolicy.byAddr[w.addr].paid.toFixed(4)} FLOP · ${voucherPolicy.byAddr[w.addr].settled} settled channels`}>{voucherPolicy.byAddr[w.addr].voucher.toFixed(4)}</span> : <span className="mut2">—</span>}</span>
            <span className="mono cell-clip mut">{b ? b.nonce : '—'}</span>
            <span>{w.hasSeed ? <span className="badge ok">seed</span> : <span className="badge info">read</span>}</span>
          </>
        );
      }}
      empty="No wallets yet — import a JSON file first"
    />
  );
}

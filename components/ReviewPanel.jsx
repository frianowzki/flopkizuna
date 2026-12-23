'use client';
import { useMemo, useState } from 'react';
import VirtualTable from './VirtualTable';
import { fmt, short } from '@/lib/flop';
import { ShimmerButton } from './ui/shimmer-button';
import { MagicCard } from './ui/magic-card';
import { BorderBeam } from './ui/border-beam';

export default function ReviewPanel({ plan, feeInfo, onBack, onApprove }) {
  const [confirm, setConfirm] = useState(false);
  const [filter, setFilter] = useState('all');

  const rows = plan?.rows || [];
  const errCounts = useMemo(() => {
    const m = {};
    for (const r of rows) if (r.err) m[r.err] = (m[r.err] || 0) + 1;
    return m;
  }, [rows]);

  const shown = useMemo(() => {
    if (filter === 'ok') return rows.filter(r => !r.err);
    if (filter === 'bad') return rows.filter(r => r.err);
    return rows;
  }, [rows, filter]);

  if (!plan) return <div className="card mut">No plan yet — go back to the Plan step.</div>;

  const totalDebit = plan.totalAmt + plan.totalFee;

  return (
    <div className="grid">
      <div className="grid g4">
        <MagicCard className="stat relative overflow-hidden"><BorderBeam duration={10} /><div className="stat-k">Transactions</div><div className="stat-v">{plan.okCount.toLocaleString()}</div><div className="stat-s">{plan.badCount.toLocaleString()} skipped (error)</div></MagicCard>
        <MagicCard className="stat relative overflow-hidden"><div className="stat-k">Total amount</div><div className="stat-v">{fmt(plan.totalAmt, 2)}</div><div className="stat-s">FLOP delivered to destination</div></MagicCard>
        <MagicCard className="stat relative overflow-hidden"><div className="stat-k">Est. fee</div><div className="stat-v">{fmt(plan.totalFee, 2)}</div><div className="stat-s">{fmt(feeInfo.fee, 6)} / tx (live)</div></MagicCard>
        <MagicCard className="stat relative overflow-hidden"><div className="stat-k">Total debit</div><div className="stat-v">{fmt(totalDebit, 2)}</div><div className="stat-s">amount + fee</div></MagicCard>
      </div>

      {Object.keys(errCounts).length > 0 && (
        <div className="note">
          <b>Skipped:</b>{' '}
          {Object.entries(errCounts).map(([k, v]) => `${k} ×${v}`).join(' · ')}
        </div>
      )}

      <div className="card">
        <div className="card-title">
          Review per wallet
          <span className="tag">{plan.rows.length.toLocaleString()} rows · ED {fmt(feeInfo.ed, 4)} · buffer {fmt(feeInfo.buf, 4)}</span>
        </div>
        <div className="row" style={{ marginBottom: 10 }}>
          <div className="seg">
            {[['all', 'All'], ['ok', 'Valid only'], ['bad', 'Errors only']].map(([k, l]) => (
              <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>
            ))}
          </div>
          <div className="spacer" />
          <button className="btn btn-sm" onClick={() => {
            const lines = ['from,to,amount_flop,fee_flop,session,status'];
            for (const r of shown) lines.push(`${r.addr},${r.to},${fmt(r.amt, 6)},${fmt(r.fee, 6)},${r.session ?? ''},${r.err || 'ok'}`);
            const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
            const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'flopkizuna-plan.csv'; a.click();
          }}>Export plan CSV</button>
        </div>
        <VirtualTable
          cols="40px 1.35fr 1.35fr 0.75fr 0.55fr 0.65fr"
          head={['#', 'from', 'to', 'amount', 'fee', 'status']}
          rows={shown}
          height={400}
          renderRow={(r, i) => {
            const post = r.free - r.amt - r.fee;
            return (
              <>
                <span className="mono mut2">{i + 1}</span>
                <span className="mono cell-clip" title={r.addr}>{short(r.addr, 8)}</span>
                <span className="mono cell-clip" title={r.to}>{r.to ? short(r.to, 8) : <span className="mut2">—</span>}</span>
                <span className="mono">{fmt(r.amt, 4)}</span>
                <span className="mono mut">{fmt(r.fee, 4)}</span>
                <span>{r.err ? <span className="badge bad">{r.err}</span> : <span className="badge ok">sisa {fmt(post, 4)}</span>}</span>
              </>
            );
          }}
        />
      </div>

      <div className="card">
        <div className="card-title">Confirmation</div>
        <div className="stack">
          <label className="row" style={{ cursor: 'pointer' }}>
            <input className="chk" type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
            <span>I have checked destinations, amounts, and totals — <b>send {plan.okCount.toLocaleString()} tx</b> from {plan.okCount.toLocaleString()} wallets.</span>
          </label>
          <div className="row">
            <button className="btn" onClick={onBack}>← Back to plan</button>
            <div className="spacer" />
            <ShimmerButton disabled={!confirm || plan.okCount === 0} onClick={onApprove}>Approve & open Execute →</ShimmerButton>
          </div>
        </div>
      </div>
    </div>
  );
}

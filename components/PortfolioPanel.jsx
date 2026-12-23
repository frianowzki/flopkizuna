'use client';
// Portfolio tab — plain cards + static recharts (no motion)
import { useEffect, useMemo, useState } from 'react';
import { AreaChart, Area, ResponsiveContainer, Tooltip, XAxis, YAxis, PieChart, Pie, Cell, BarChart, Bar, CartesianGrid } from 'recharts';
import { fmt, short } from '@/lib/flop';
import AddrLink from './AddrLink';

const PALETTE = ['var(--p1)', 'var(--p2)', 'var(--p3)', 'var(--p4)', 'var(--p5)', 'var(--p6)', 'var(--p7)', 'var(--p8)', 'var(--p9)'];
const PIE_PALETTE = ['var(--q1)', 'var(--q2)', 'var(--q3)', 'var(--q4)', 'var(--q5)', 'var(--q6)', 'var(--q7)', 'var(--q8)', 'var(--q9)'];
const BUCKETS = [
  [0, 0], [1e15, 0.1], [1e17, 1], [1e18, 5], [5e18, 10], [1e19, 50], [5e19, 100], [1e20, 1000], [1e21, Infinity],
];
const TIP = { contentStyle: { background: 'var(--panel)', border: '1px solid var(--line2)', borderRadius: 10, fontSize: 12 }, labelStyle: { color: 'var(--txt)' } };

export default function PortfolioPanel({ wallets, bal, sel }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  const stats = useMemo(() => {
    let total = 0n, funded = 0, selected = 0n;
    const rows = [];
    for (const w of wallets) {
      const b = bal[w.addr];
      if (!b) continue;
      const f = BigInt(b.free || '0');
      total += f;
      if (f > 0n) funded++;
      if (sel && sel.has(w.addr)) selected += f;
      rows.push({ addr: w.addr, free: f });
    }
    rows.sort((a, b) => (b.free > a.free ? 1 : b.free < a.free ? -1 : 0));
    const top10 = rows.slice(0, 10).reduce((a, r) => a + r.free, 0n);
    const buckets = BUCKETS.map(([min, max], i) => ({
      name: i === 0 ? '0' : max === Infinity ? '1000+' : min === 1e15 ? '≤0.1' : max > 1 ? `${fmt(BigInt(min), 0)}–${max}` : `0.1–${max}`,
      wallets: 0,
      value: 0,
    }));
    for (const r of rows) {
      if (r.free === 0n) { buckets[0].wallets++; continue; }
      let idx = 1;
      for (let i = 1; i < BUCKETS.length; i++) if (Number(r.free) >= BUCKETS[i][0]) idx = i;
      buckets[idx].wallets++;
      buckets[idx].value += Number(r.free) / 1e18;
    }
    return {
      total, funded, selected, rows, top10,
      top10Pct: total > 0n ? Number((top10 * 10000n) / total) / 100 : 0,
      buckets,
    };
  }, [wallets, bal, sel]);

  if (!wallets.length) {
    return <div className="card"><div className="card-title">Portfolio</div><div className="note">Import a wallet JSON and load live balances to see the portfolio breakdown.</div></div>;
  }
  if (!stats.rows.length) {
    return <div className="card"><div className="card-title">Portfolio</div><div className="note">No live balances loaded yet — import a JSON or click load live balances in the Import tab.</div></div>;
  }

  const totalNum = Number(stats.total) / 1e18;
  const top = stats.rows.slice(0, 7);
  const rest = stats.rows.slice(7).reduce((a, r) => a + r.free, 0n);
  const pie = [
    ...top.map((r) => ({ name: short(r.addr, 5), value: Number(r.free) / 1e18 })),
    ...(rest > 0n ? [{ name: 'others', value: Number(rest) / 1e18 }] : []),
  ].filter((p) => p.value > 0);
  const sharePct = stats.total > 0n ? Number((stats.selected * 10000n) / stats.total) / 100 : 0;
  const fundedPct = Math.round((stats.funded / Math.max(1, stats.rows.length)) * 100);

  return (
    <div className="grid">
      <div className="grid g4">
        <div className="stat" style={{ '--sc': 'var(--p5)' }}><div className="stat-k">Total portfolio</div><div className="stat-v">{fmt(stats.total, 2)}</div><div className="stat-s">FLOP across {stats.rows.length.toLocaleString()} loaded wallets</div></div>
        <div className="stat" style={{ '--sc': 'var(--p1)' }}><div className="stat-k">Funded wallets</div><div className="stat-v">{stats.funded.toLocaleString()}</div><div className="stat-s">{fundedPct}% of loaded wallets</div></div>
        <div className="stat" style={{ '--sc': 'var(--p6)' }}><div className="stat-k">Selected share</div><div className="stat-v">{sharePct.toFixed(2)}%</div><div className="stat-s">{fmt(stats.selected, 2)} FLOP selected</div></div>
        <div className="stat" style={{ '--sc': 'var(--p3)' }}><div className="stat-k">Top 10 concentration</div><div className="stat-v">{stats.top10Pct.toFixed(2)}%</div><div className="stat-s">{fmt(stats.top10, 2)} FLOP in top 10 wallets</div></div>
      </div>

      {mounted && (
        <div className="grid g2">
          <div className="card">
            <div className="card-title">Balance distribution <span className="tag">wallets per bucket</span></div>
            <div style={{ height: 260 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={stats.buckets} margin={{ top: 8, right: 8, left: 0, bottom: 4 }} accessibilityLayer={false}>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="name" tick={{ fill: 'var(--mut)', fontSize: 11 }} stroke="var(--line2)" />
                  <YAxis tick={{ fill: 'var(--mut)', fontSize: 11 }} stroke="var(--line2)" allowDecimals={false} />
                  <Tooltip {...TIP} cursor={{ fill: 'transparent', stroke: 'none' }} itemStyle={{ color: 'var(--p1)' }} wrapperStyle={{ outline: 'none' }} />
                  <Bar dataKey="wallets" radius={[5, 5, 0, 0]} isAnimationActive={false} activeBar={false}>
                    {stats.buckets.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="card">
            <div className="card-title">Top holders <span className="tag">share of total</span></div>
            <div style={{ height: 260 }}>
              <ResponsiveContainer width="100%" height="100%">
                <PieChart accessibilityLayer={false}>
                  <Pie data={pie} dataKey="value" nameKey="name" innerRadius="56%" outerRadius="86%" paddingAngle={3} cornerRadius={4} stroke="var(--bg)" strokeWidth={2} isAnimationActive={false} activeShape={null}>
                    {pie.map((_, i) => <Cell key={i} fill={PIE_PALETTE[i % PIE_PALETTE.length]} />)}
                  </Pie>
                  <Tooltip {...TIP} wrapperStyle={{ outline: 'none' }} formatter={(v) => `${Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 })} FLOP`} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="row tight" style={{ marginTop: 8 }}>
              {pie.slice(0, 6).map((p, i) => (
                <span key={p.name} className="chart-legend" style={{ background: PIE_PALETTE[i % PIE_PALETTE.length] }}>
                  <span style={{ width: 6, height: 6, borderRadius: 99, background: 'rgba(0,0,0,.45)', display: 'inline-block' }} />
                  {p.name} · {(totalNum > 0 ? (p.value / totalNum) * 100 : 0).toFixed(1)}%
                </span>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="card-title">Value across buckets <span className="tag">FLOP</span></div>
            <div style={{ height: 240 }}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={stats.buckets} margin={{ top: 8, right: 8, left: 0, bottom: 4 }} accessibilityLayer={false}>
                  <defs>
                    <linearGradient id="pfArea" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--p1)" stopOpacity={0.42} />
                      <stop offset="55%" stopColor="var(--p2)" stopOpacity={0.18} />
                      <stop offset="100%" stopColor="var(--p7)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="name" tick={{ fill: 'var(--mut)', fontSize: 11 }} stroke="var(--line2)" />
                  <YAxis tick={{ fill: 'var(--mut)', fontSize: 11 }} stroke="var(--line2)" tickFormatter={(v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : v)} />
                  <Tooltip {...TIP} cursor={{ stroke: 'var(--line2)', strokeWidth: 1 }} wrapperStyle={{ outline: 'none' }} formatter={(v) => `${Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 })} FLOP`} />
                  <Area type="monotone" dataKey="value" stroke="var(--p1)" strokeWidth={2} fill="url(#pfArea)" isAnimationActive={false} activeDot={{ r: 0, strokeWidth: 0 }} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="card">
            <div className="card-title">Top wallets <span className="tag">largest balances</span></div>
            <div className="stack">
              {top.map((r, i) => {
                const pct = totalNum > 0 ? (Number(r.free) / 1e18 / totalNum) * 100 : 0;
                return (
                  <div key={r.addr} className="row" style={{ gap: 10 }}>
                    <span className="mono mut2" style={{ width: 18 }}>{i + 1}</span>
                    <span className="mono cell-clip" style={{ flex: 1 }}><AddrLink addr={r.addr} label={short(r.addr, 10)} /></span>
                    <div className="bar" style={{ width: 110 }}><i style={{ width: `${Math.max(2, pct)}%` }} /></div>
                    <span className="mono" style={{ width: 88, textAlign: 'right' }}>{fmt(r.free, 2)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

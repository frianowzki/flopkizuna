'use client';
import { useState } from 'react';
import VirtualTable from './VirtualTable';
import AddrLink from './AddrLink';
import Select from './Select';
import { fmt, short, downloadText } from '@/lib/flop';

export default function ExecutePanel({
  plan, runner, logs, doneMap, onStart, onPause, onResume, onStop, onRetry, onReset,
}) {
  const [conc, setConc] = useState(runner.conc || 8);
  const [sess, setSess] = useState('all');

  if (!plan) return <div className="card mut">No plan yet — go back to the Review step.</div>;

  const rows = plan.rows || [];
  const sessions = Array.from(new Set(rows.filter(r => r.session !== null && r.session !== undefined).map(r => r.session))).sort((a, b) => a - b);
  const sessLabel = (i) => {
    const s = (plan.cfg && plan.cfg.sessions && plan.cfg.sessions[i]) || null;
    return s && s.label ? s.label : `Session ${i + 1}`;
  };

  const totalRows = sess === 'all'
    ? rows.filter(r => !r.err).length
    : rows.filter(r => !r.err && r.session === Number(sess)).length;

  const pct = runner.total ? Math.round(runner.processed / runner.total * 100) : 0;

  function exportLog() {
    const lines = ['time,wallet,to,amount_flop,status,hash_or_error'];
    for (const l of logs) lines.push(`${l.t},${l.addr},${l.to || ''},${l.amt ? fmt(l.amt, 6) : ''},${l.status},${(l.hash || l.err || '').replace(/,/g, ';')}`);
    downloadText('flopkizuna-execute-log.csv', lines.join('\n'), 'text/csv');
  }

  return (
    <div className="grid">
      <div className="grid g4">
        <div className="stat" style={{ '--sc': 'var(--p1)' }}><div className="stat-k">Progress</div><div className="stat-v">{runner.processed.toLocaleString()} / {runner.total.toLocaleString()}</div><div className="stat-s">{pct}%</div></div>
        <div className="stat" style={{ '--sc': 'var(--p5)' }}><div className="stat-k">Success</div><div className="stat-v">{runner.ok.toLocaleString()}</div><div className="stat-s">{fmt(runner.sent || 0n, 2)} FLOP sent</div></div>
        <div className="stat" style={{ '--sc': 'var(--p8)' }}><div className="stat-k">Failed</div><div className="stat-v">{runner.fail.toLocaleString()}</div><div className="stat-s">retryable</div></div>
        <div className="stat" style={{ '--sc': 'var(--p7)' }}><div className="stat-k">Rate</div><div className="stat-v">{runner.rate ? runner.rate.toFixed(1) : '0'} /s</div><div className="stat-s">{runner.eta ? 'ETA ~' + Math.max(0, Math.ceil(runner.eta)) + 's' : '—'}</div></div>
      </div>

      <div className="card">
        <div className="card-title">Execute <span className="tag">{runner.status}</span></div>
        <div className="bar" style={{ marginBottom: 14 }}><i style={{ width: pct + '%' }} /></div>
        <div className="row" style={{ marginBottom: 12 }}>
          <div className="field" style={{ width: 130 }}>
            <div className="label">Concurrency</div>
            <Select
              value={conc}
              disabled={runner.status === 'running'}
              onChange={(v) => setConc(Number(v))}
              options={[1, 2, 4, 6, 8, 10, 12, 16, 24, 32].map((n) => ({ value: String(n), label: String(n) }))}
              ariaLabel="Concurrency"
            />
          </div>
          {sessions.length > 0 && (
            <div className="field" style={{ width: 170 }}>
              <div className="label">Session filter</div>
              <Select
                value={sess}
                disabled={runner.status === 'running'}
                onChange={(v) => setSess(v)}
                options={[{ value: 'all', label: 'All sessions' }].concat(sessions.map((i) => ({ value: String(i), label: sessLabel(i) })))}
                ariaLabel="Session filter"
              />
            </div>
          )}
          <div className="spacer" />
          {runner.status !== 'running' && (
            <button className="btn btn-primary" disabled={!totalRows && runner.status !== 'paused'}
              onClick={() => onStart({ conc, session: sess === 'all' ? null : Number(sess), onlyFailed: runner.status === 'paused' })}>
              {runner.status === 'paused' ? '▸ Resume' : '▸ Start / run'}
            </button>
          )}
          {runner.status === 'running' && (
            <>
              <button className="btn" onClick={onPause}>Pause</button>
              <button className="btn btn-danger" onClick={onStop}>Stop</button>
            </>
          )}
        </div>
        {runner.msg && <div className="note" style={{ marginBottom: 12 }}>{runner.msg}</div>}
        {sessions.length > 0 && (
          <div className="row tight" style={{ marginBottom: 12 }}>
            {sessions.map(i => (
              <button key={i} className="btn btn-sm" disabled={runner.status === 'running'}
                onClick={() => onStart({ conc, session: i, onlyFailed: false })}>
                Run {sessLabel(i)}
              </button>
            ))}
          </div>
        )}
        <div className="row">
          <button className="btn" disabled={runner.status === 'running' || !logs.length} onClick={exportLog}>Export log CSV</button>
          <button className="btn" disabled={runner.status === 'running' || runner.fail === 0} onClick={onRetry}>Retry failed</button>
          <button className="btn btn-ghost" disabled={runner.status === 'running'} onClick={onReset}>Reset progress</button>
        </div>
        {(runner.fail > 0 || runner.status === 'paused') && runner.msg === '' && (
          <div className="note" style={{ marginTop: 12 }}>
            {runner.status === 'paused' ? 'Paused — click Resume to continue from the last row (already-succeeded txs are not re-sent).' : `${runner.fail} tx failed — check the log, then click Retry failed.`}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-title">Log <span className="tag">{logs.length.toLocaleString()} entries</span></div>
        <VirtualTable
          cols="80px 1.3fr 1.3fr 0.7fr 0.9fr"
          head={['time', 'from', 'to', 'amount', 'status']}
          rows={logs.slice(-2000)}
          height={320}
          renderRow={(l) => (
            <>
              <span className="mono mut2">{l.t}</span>
              <span className="mono cell-clip"><AddrLink addr={l.addr} label={short(l.addr, 7)} /></span>
              <span className="mono cell-clip">{l.to ? <AddrLink addr={l.to} label={short(l.to, 7)} /> : '—'}</span>
              <span className="mono">{l.amt ? fmt(l.amt, 4) : '—'}</span>
              <span>{l.status === 'ok'
                ? <span className="badge ok" title={l.hash || ''}>{short(l.hash || 'ok', 5)}</span>
                : <span className="badge bad" title={l.err || ''}>{String(l.err || 'fail').slice(0, 34)}</span>}</span>
            </>
          )}
          empty="No transactions yet"
        />
      </div>
    </div>
  );
}

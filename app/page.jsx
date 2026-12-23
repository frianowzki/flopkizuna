'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './globals.css';
import ImportPanel from '@/components/ImportPanel';
import PlanPanel from '@/components/PlanPanel';
import ReviewPanel from '@/components/ReviewPanel';
import ExecutePanel from '@/components/ExecutePanel';
import * as chain from '@/lib/chain';
import { parseWalletJson, downloadText, isValidAddress, fmt } from '@/lib/flop';
import { buildPlan } from '@/lib/plan';
import { kvGet, kvSet, kvDel } from '@/lib/store';

const DEFAULT_RPC = 'wss://testnet.flop.network';
const BUF = 200000000000000n; // 0.0002 FLOP headroom

const EMPTY_CFG = {
  mode: 'one',
  amountMode: 'all',
  pct: 50,
  fixed: '1',
  destinations: [''],
  splitAssign: 'rr',
  sessions: [],
  manual: {},
};

export default function Page() {
  const [theme, setTheme] = useState('dark');
  const [step, setStep] = useState(1);
  const [rpc, setRpc] = useState(DEFAULT_RPC);
  const [conn, setConn] = useState({ status: 'idle', block: 0, err: '' });
  const [wallets, setWallets] = useState([]);
  const [errors, setErrors] = useState([]);
  const [bal, setBal] = useState({});
  const [balInfo, setBalInfo] = useState({ on: false, done: 0, total: 0 });
  const [sel, setSel] = useState(new Set());
  const [cfg, setCfg] = useState(EMPTY_CFG);
  const [feeInfo, setFeeInfo] = useState({ fee: '0', ed: '0', buf: BUF.toString() });
  const [planRes, setPlanRes] = useState(null);
  const [reviewing, setReviewing] = useState(false);
  const [logs, setLogs] = useState([]);
  const [doneCount, setDoneCount] = useState(0);
  const [toast, setToast] = useState('');
  const [runner, setRunner] = useState({
    status: 'idle', conc: 8, total: 0, processed: 0, ok: 0, fail: 0,
    sent: 0n, rate: 0, eta: 0, msg: '',
  });

  const doneRef = useRef({});
  const logRef = useRef([]);
  const failedRef = useRef(new Set());
  const flags = useRef({ stop: false, pause: false });
  const persistAt = useRef(0);

  // ── theme ─────────────────────────────
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // ── persistence of finished txs ───────
  useEffect(() => {
    (async () => {
      const saved = await kvGet('done_v1');
      if (saved && typeof saved === 'object') {
        doneRef.current = saved;
        setDoneCount(Object.keys(saved).length);
      }
      const savedLog = await kvGet('log_v1');
      if (Array.isArray(savedLog) && savedLog.length) {
        logRef.current = savedLog;
        setLogs(savedLog.slice(-300));
      }
    })();
  }, []);

  // ── connect on mount ──────────────────
  const doConnect = useCallback(async (url) => {
    setConn({ status: 'connecting', block: 0, err: '' });
    try {
      const api = await chain.connect(url, (b) => setConn(c => (c.status === 'on' ? { ...c, block: b } : c)));
      const h = await api.rpc.chain.getHeader();
      const block = h.number.toNumber();
      setConn({ status: 'on', block, err: '' });
      return true;
    } catch (e) {
      setConn({ status: 'err', block: 0, err: String(e.message || e).slice(0, 120) });
      return false;
    }
  }, []);

  useEffect(() => { doConnect(DEFAULT_RPC); }, [doConnect]);

  const flash = (m) => { setToast(m); setTimeout(() => setToast(t => (t === m ? '' : t)), 4500); };

  // ── import ────────────────────────────
  async function onFiles(fileList) {
    const errs = [];
    const incoming = [];
    for (const f of Array.from(fileList)) {
      try {
        const text = await f.text();
        const res = await parseWalletJson(text, f.name);
        incoming.push(...res.items);
        errs.push(...res.errors);
      } catch (e) {
        errs.push(`${f.name}: failed to read`);
      }
    }
    if (!incoming.length) { setErrors(errs); flash('No valid wallets found in that file'); return; }
    setWallets(prev => {
      const map = new Map(prev.map(w => [w.addr, w]));
      for (const w of incoming) {
        const old = map.get(w.addr);
        if (!old) map.set(w.addr, w);
        else if (!old.hasSeed && w.hasSeed) map.set(w.addr, { ...old, ...w });
      }
      const merged = Array.from(map.values()).map((w, i) => ({ ...w, idx: i }));
      return merged;
    });
    setErrors(errs.slice(0, 12));
    flash(`${incoming.length.toLocaleString()} entries parsed from ${fileList.length} file(s)`);
  }

  function onClear() {
    setWallets([]); setSel(new Set()); setBal({}); setErrors([]); setPlanRes(null); setStep(1);
  }

  function onExportWallets() {
    const out = wallets.map(w => ({
      index: (w.idx ?? 0) + 1,
      flop_ss58_address: w.addr,
      ...(w.seed ? { ed25519_seed_hex: w.seed } : {}),
      ...(w.mnemonic ? { mnemonic: w.mnemonic } : {}),
    }));
    downloadText(`flopkizuna-wallets-${out.length}.json`, JSON.stringify(out, null, 1));
  }

  // ── balances ──────────────────────────
  async function onLoadBal() {
    if (!wallets.length) return;
    if (conn.status !== 'on') { const ok = await doConnect(rpc); if (!ok) { flash('RPC not connected'); return; } }
    setBalInfo({ on: true, done: 0, total: wallets.length });
    try {
      const addrs = wallets.map(w => w.addr);
      const res = await chain.fetchAccounts(addrs, (d, t) => {
        if (d === t || d % 2000 === 0) setBalInfo({ on: true, done: d, total: t });
      });
      setBal(res);
      setBalInfo({ on: false, done: addrs.length, total: addrs.length });
      flash(`Balances loaded for ${addrs.length.toLocaleString()} wallets`);
    } catch (e) {
      setBalInfo({ on: false, done: 0, total: 0 });
      flash('Failed to load balances: ' + String(e.message || e).slice(0, 80));
    }
  }

  // ── build plan / review ───────────────
  async function goReview() {
    if (!sel.size) { flash('No wallets selected'); return; }
    if (conn.status !== 'on') { const ok = await doConnect(rpc); if (!ok) { flash('RPC not connected'); return; } }
    setReviewing(true);
    try {
      const { ed } = await chain.getConstants();
      const sampleAddr = wallets.find(w => sel.has(w.addr) && bal[w.addr] && BigInt(bal[w.addr].free || '0') > 0n)?.addr || Array.from(sel)[0];
      let destSample = '';
      if (cfg.mode === 'one' || cfg.mode === 'split') destSample = (cfg.destinations || []).find(Boolean) || '';
      else if (cfg.mode === 'sessions') destSample = (cfg.sessions || []).map(s => String(s.dest || '').trim()).find(Boolean) || '';
      else if (cfg.mode === 'manual') destSample = Object.values(cfg.manual || {}).map(m => String(m.to || '').trim()).find(Boolean) || '';
      if (!destSample) { flash('Set a destination address in the Plan step first'); setReviewing(false); return; }
      let fee = 0n;
      try { fee = await chain.estimateFee(sampleAddr, destSample, 10n ** 18n); } catch { /* fallback */ }
      if (!fee || fee <= 0n) fee = 220632000000000000n;

      const plan = buildPlan({ wallets, selected: sel, bal, cfg, fee, ed, buf: BUF });
      // validate destinations (async ss58 check)
      const dests = Array.from(new Set(plan.rows.map(r => r.to).filter(Boolean)));
      const bad = new Set();
      for (const d of dests) {
        if (!(await isValidAddress(d))) bad.add(d);
      }
      let okCount = 0, badCount = 0, totalAmt = 0n;
      for (const r of plan.rows) {
        if (!r.err && bad.has(r.to)) r.err = 'invalid address';
        if (r.err) badCount++; else { okCount++; totalAmt += r.amt; }
      }
      plan.okCount = okCount;
      plan.badCount = badCount;
      plan.totalAmt = totalAmt;
      plan.totalFee = fee * BigInt(okCount);
      plan.cfg = cfg;
      setFeeInfo({ fee: fee.toString(), ed: ed.toString(), buf: BUF.toString() });
      setPlanRes(plan);
      setStep(3);
    } catch (e) {
      flash('Failed to build plan: ' + String(e.message || e).slice(0, 90));
    } finally {
      setReviewing(false);
    }
  }

  // ── execution ─────────────────────────
  const publish = (c, t0, total) => {
    const el = (Date.now() - t0) / 1000;
    const rate = el > 0 ? c.processed / el : 0;
    setRunner(r => ({
      ...r, processed: c.processed, ok: c.ok, fail: c.fail, sent: c.sent,
      rate, eta: rate > 0 ? (total - c.processed) / rate : 0,
    }));
  };

  async function runAll({ conc, session, onlyFailed }) {
    if (!planRes) return;
    if (runner.status === 'running') return;
    const rows = planRes.rows.filter(r => !r.err && (session === null || r.session === session));
    let todo;
    if (onlyFailed) todo = rows.filter(r => failedRef.current.has(r.addr));
    else todo = rows.filter(r => !doneRef.current[r.addr]);
    if (!todo.length) { flash('Nothing to send'); return; }

    flags.current.stop = false;
    flags.current.pause = false;
    const c = { processed: 0, ok: 0, fail: 0, sent: 0n };
    const t0 = Date.now();
    setRunner(r => ({ ...r, status: 'running', conc, total: todo.length, processed: 0, ok: 0, fail: 0, sent: 0n, rate: 0, eta: 0, msg: '' }));

    let idx = 0;
    let lastPub = 0;
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    async function worker() {
      while (true) {
        if (flags.current.stop || flags.current.pause) return;
        const my = idx++;
        if (my >= todo.length) return;
        const r = todo[my];
        let res = { ok: false, err: '' };
        for (let at = 0; at < 5; at++) {
          try {
            const hash = await chain.submitTransfer({
              seed: r.seed, mnemonic: r.mnemonic, to: r.to, amountPlanck: r.amt, nonce: r.nonce,
            });
            res = { ok: true, hash };
            break;
          } catch (e) {
            const m = String(e.message || e).replace(/\s+/g, ' ').slice(0, 140);
            res = { ok: false, err: m };
            if (chain.isTransient(m)) { await sleep(800 + 700 * at); continue; }
            break;
          }
        }
        c.processed++;
        const ts = new Date().toTimeString().slice(0, 8);
        if (res.ok) {
          c.ok++; c.sent += r.amt;
          doneRef.current[r.addr] = { hash: res.hash, to: r.to, amt: r.amt.toString(), ts: Date.now() };
          failedRef.current.delete(r.addr);
          logRef.current.push({ t: ts, status: 'ok', addr: r.addr, to: r.to, amt: r.amt, hash: res.hash });
        } else {
          c.fail++;
          failedRef.current.add(r.addr);
          logRef.current.push({ t: ts, status: 'fail', addr: r.addr, to: r.to, amt: r.amt, err: res.err });
        }
        if (logRef.current.length > 60000) logRef.current = logRef.current.slice(-40000);
        const now = Date.now();
        if (now - lastPub > 350 || c.processed === todo.length) {
          lastPub = now;
          publish(c, t0, todo.length);
          setLogs(logRef.current.slice(-300));
          setDoneCount(Object.keys(doneRef.current).length);
          if (now - persistAt.current > 5000) {
            persistAt.current = now;
            kvSet('done_v1', doneRef.current);
            kvSet('log_v1', logRef.current.slice(-20000));
          }
        }
      }
    }

    await Promise.all(Array.from({ length: Math.max(1, conc) }, () => worker()));

    const pausedNow = flags.current.pause && !flags.current.stop;
    publish(c, t0, todo.length);
    setLogs(logRef.current.slice(-300));
    setDoneCount(Object.keys(doneRef.current).length);
    kvSet('done_v1', doneRef.current);
    kvSet('log_v1', logRef.current.slice(-20000));
    setRunner(r => ({
      ...r,
      status: pausedNow ? 'paused' : 'done',
      processed: c.processed, ok: c.ok, fail: c.fail, sent: c.sent,
      msg: pausedNow ? 'Paused — click Resume to continue.' : `Done: ${c.ok} succeeded, ${c.fail} failed.`,
    }));
  }

  function onPause() { flags.current.pause = true; }
  function onStop() { flags.current.stop = true; flags.current.pause = false; }
  function onRetry() { runAll({ conc: runner.conc || 8, session: null, onlyFailed: true }); }
  async function onReset() {
    doneRef.current = {};
    failedRef.current = new Set();
    logRef.current = [];
    setLogs([]); setDoneCount(0);
    await kvDel('done_v1'); await kvDel('log_v1');
    setRunner(r => ({ ...r, status: 'idle', processed: 0, ok: 0, fail: 0, sent: 0n, total: 0, rate: 0, eta: 0, msg: '' }));
  }

  function wipeKeys() {
    setWallets([]); setSel(new Set()); setBal({}); setPlanRes(null); setStep(1);
    logRef.current = []; setLogs([]);
    flash('All keys wiped from this tab memory');
  }

  const selectedWallets = useMemo(() => wallets.filter(w => sel.has(w.addr)), [wallets, sel]);

  const steps = [
    [1, 'Import'],
    [2, 'Plan'],
    [3, 'Review'],
    [4, 'Execute'],
  ];

  return (
    <div className="app">
      <div className="topbar">
        <div className="brand">
          <span className="brand-mark">FLOPKIZUNA</span>
          <span className="brand-sub">Bulk Transfer Desk</span>
        </div>
        <div className="topbar-mid">
          <span className="net-pill" title={conn.err || rpc}>
            <span className={`dot ${conn.status === 'on' ? 'on' : conn.status === 'err' ? 'err' : ''}`} />
            {conn.status === 'on' ? `${rpc.replace('wss://', '')} · #${conn.block.toLocaleString()}` : conn.status === 'connecting' ? 'connecting…' : conn.status === 'err' ? 'RPC error' : 'offline'}
          </span>
          <button className="icon-btn" title="Toggle theme" onClick={() => setTheme(t => (t === 'dark' ? 'light' : 'dark'))}>
            {theme === 'dark' ? '☾' : '☀'}
          </button>
          <button className="icon-btn" title="Wipe keys" onClick={wipeKeys}>⌫</button>
        </div>
      </div>

      <div className="rail">
        {steps.map(([n, label]) => (
          <button key={n} className={`rail-step ${step === n ? 'active' : ''}`}
            disabled={(n === 2 && !wallets.length) || (n >= 3 && !planRes)}
            onClick={() => setStep(n)}>
            <span className="rail-num">0{n}</span>
            <span className="rail-label">{label}</span>
          </button>
        ))}
        <div className="spacer" />
        {toast && <span className="badge info" style={{ alignSelf: 'center' }}>{toast}</span>}
      </div>

      <div className="main">
        {step === 1 && (
          <ImportPanel
            wallets={wallets} bal={bal} balInfo={balInfo} sel={sel} setSel={setSel}
            errors={errors} onFiles={onFiles} onLoadBal={onLoadBal}
            onExportWallets={onExportWallets} onClear={onClear} doneLoad={doneRef.current}
          />
        )}
        {step === 2 && (
          <PlanPanel
            cfg={cfg} setCfg={setCfg} selCount={sel.size} selectedWallets={selectedWallets}
            onReview={goReview} reviewing={reviewing} connected={conn.status === 'on'}
          />
        )}
        {step === 3 && (
          <ReviewPanel
            plan={planRes} feeInfo={feeInfo}
            onBack={() => setStep(2)}
            onApprove={() => setStep(4)}
          />
        )}
        {step === 4 && (
          <ExecutePanel
            plan={planRes} runner={runner} logs={logs} doneMap={doneRef.current}
            onStart={runAll} onPause={onPause} onResume={() => runAll({ conc: runner.conc, session: null, onlyFailed: true })}
            onStop={onStop} onRetry={onRetry} onReset={onReset}
          />
        )}

        {step === 2 && (
          <div className="row" style={{ marginTop: 14 }}>
            <button className="btn btn-ghost" onClick={() => setStep(1)}>← Import</button>
            <div className="spacer" />
          </div>
        )}
      </div>

      <div className="footer">
        <span>wallets {wallets.length.toLocaleString()}</span>
        <span>selected {sel.size.toLocaleString()}</span>
        <span>done {doneCount.toLocaleString()}</span>
        <span>fee {fmt(BigInt(feeInfo.fee || '0'), 6)} FLOP</span>
        <span className="spacer" />
        <span className="mut2">100% client-side · keys never leave this tab · connect RPC:</span>
        <input className="input mono" style={{ width: 250, height: 28, padding: '2px 8px' }}
          value={rpc} onChange={(e) => setRpc(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') doConnect(rpc); }} />
        <button className="btn btn-sm" onClick={() => doConnect(rpc)}>Connect</button>
      </div>
    </div>
  );
}

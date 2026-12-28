'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './globals.css';
import { Upload, SlidersHorizontal, ShieldCheck, Rocket, ChartPie, Sun, Moon, Trash2, GitCompareArrows, Send } from 'lucide-react';
import ImportPanel from '@/components/ImportPanel';
import SendPanel from '@/components/SendPanel';
import ComparePanel from '@/components/ComparePanel';
import PlanPanel from '@/components/PlanPanel';
import ReviewPanel from '@/components/ReviewPanel';
import ExecutePanel from '@/components/ExecutePanel';
import PortfolioPanel from '@/components/PortfolioPanel';
import PasswordGate from '@/components/PasswordGate';
import * as chain from '@/lib/chain';
import { scanVoucherPolicy } from '@/lib/vouchers';
import { parseWalletJson, downloadText, isValidAddress, fmt } from '@/lib/flop';
import { buildPlan } from '@/lib/plan';
import { kvGet, kvSet, kvDel } from '@/lib/store';

const RPC = 'wss://testnet.flop.network';
const BUF = 200000000000000n; // 0.0002 FLOP headroom
const FEE_SAMPLE = '5DxNVMpNW7VvrJy8MLt5eTgokpsvGHDvUsCB7FUsEZSBGc8Y';

const EMPTY_CFG = {
  mode: 'one', amountMode: 'all', pct: 50, fixed: '1',
  destinations: [''], splitAssign: 'rr', sessions: [], manual: {},
};

export default function Page() {
  const [unlocked, setUnlocked] = useState(false);
  if (!unlocked) return <PasswordGate onUnlock={() => setUnlocked(true)} />;
  return <Desk />;
}

function Desk() {
  const [theme, setTheme] = useState('dark');
  const [step, setStep] = useState('import');
  const [conn, setConn] = useState({ status: 'idle', block: 0, err: '' });
  const [wallets, setWallets] = useState([]);
  const [names, setNames] = useState({});
  const [errors, setErrors] = useState([]);
  const [bal, setBal] = useState({});
  const [balInfo, setBalInfo] = useState({ on: false, done: 0, total: 0 });
  const [balDone, setBalDone] = useState(false);
  const [vouchers, setVouchers] = useState(null);
  const [voucherPolicy, setVoucherPolicy] = useState(null);
  const [voucherInfo, setVoucherInfo] = useState({ on: false, done: 0, total: 0 });
  const [scanNonce, setScanNonce] = useState(0);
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
  const voucherDone = useRef(false);
  const voucherTries = useRef(0);
  const policyDone = useRef(false);

  useEffect(() => { document.documentElement.setAttribute('data-theme', theme); }, [theme]);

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
      const savedNames = await kvGet('names_v1');
      if (savedNames && typeof savedNames === 'object') setNames(savedNames);
    })();
  }, []);

  // ── auto connect (no manual RPC controls) ─
  const doConnect = useCallback(async () => {
    setConn((c) => (c.status === 'on' ? c : { status: 'connecting', block: c.block, err: '' }));
    try {
      const api = await chain.connect(RPC, (b) => setConn((c) => ({ ...c, status: 'on', block: b, err: '' })));
      const h = await api.rpc.chain.getHeader();
      setConn({ status: 'on', block: h.number.toNumber(), err: '' });
      try {
        const c = await chain.getConstants();
        if (c && c.ed) setFeeInfo((x) => ({ ...x, ed: c.ed.toString() }));
      } catch { /* keep fallback ed */ }
      try {
        const f = await chain.estimateFee(FEE_SAMPLE, FEE_SAMPLE, 10n ** 18n);
        if (f > 0n) setFeeInfo((x) => ({ ...x, fee: f.toString() }));
      } catch { /* keep fallback fee */ }
      return true;
    } catch (e) {
      setConn((c) => ({ status: 'err', block: c.block, err: String(e.message || e).slice(0, 120) }));
      return false;
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const boot = async () => {
      const ok = await doConnect();
      if (!ok && alive) setTimeout(boot, 5000);
    };
    boot();
    return () => { alive = false; };
  }, [doConnect]);

  const flash = (m) => { setToast(m); setTimeout(() => setToast((t) => (t === m ? '' : t)), 4500); };

  function renameWallet(addr, name) {
    setNames((prev) => {
      const next = { ...prev, [addr]: name };
      kvSet('names_v1', next);
      return next;
    });
  }

  const refreshOne = useCallback(async (addr) => {
    const one = await chain.fetchAccounts([addr]);
    setBal((prev) => ({ ...prev, ...one }));
    return one[addr] || null;
  }, []);

  // ── balances ──────────────────────────
  const loadBal = useCallback(async (list) => {
    if (!list.length) return;
    if (conn.status !== 'on') { const ok = await doConnect(); if (!ok) { flash('RPC not connected — retrying…'); return; } }
    setBalInfo({ on: true, done: 0, total: list.length });
    try {
      const addrs = list.map((w) => w.addr);
      const prog = (d, t) => { if (d === t || d % 2000 === 0) setBalInfo({ on: true, done: d, total: t }); };
      let res;
      try {
        res = await chain.fetchAccounts(addrs, prog);
      } catch {
        // connection probably dropped — reconnect once and retry the whole read
        await doConnect();
        res = await chain.fetchAccounts(addrs, prog);
      }
      setBal(res);
      setBalInfo({ on: false, done: addrs.length, total: addrs.length });
      setBalDone(true);
      flash(`Balances loaded for ${addrs.length.toLocaleString()} wallets`);
    } catch (e) {
      setBalInfo({ on: false, done: 0, total: 0 });
      flash('Failed to load balances: ' + String(e.message || e).slice(0, 80));
    }
  }, [conn.status, doConnect]);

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
      } catch {
        errs.push(`${f.name}: failed to read`);
      }
    }
    if (!incoming.length) { setErrors(errs); flash('No valid wallets found in that file'); return; }
    const map = new Map(wallets.map((w) => [w.addr, w]));
    for (const w of incoming) {
      const old = map.get(w.addr);
      if (!old) map.set(w.addr, w);
      else if (!old.hasSeed && w.hasSeed) map.set(w.addr, { ...old, ...w });
    }
    const merged = Array.from(map.values()).map((w, i) => ({ ...w, idx: i }));
    setWallets(merged);
    voucherDone.current = false;
    voucherTries.current = 0;
    policyDone.current = false;
    setVouchers(null);
    setVoucherPolicy(null);
    setVoucherInfo({ on: false, phase: '', done: 0, total: 0 });
    setErrors(errs.slice(0, 12));
    flash(`${incoming.length.toLocaleString()} entries parsed from ${fileList.length} file(s)`);
    await loadBal(merged);
  }

  function onClear() {
    setWallets([]); setSel(new Set()); setBal({}); setErrors([]); setPlanRes(null); setStep('import');
    setBalDone(false); setVouchers(null); setVoucherPolicy(null); setVoucherInfo({ on: false, phase: '', done: 0, total: 0 });
    voucherDone.current = false; voucherTries.current = 0;
  }

  // ── vouchers: (1) on-chain voucher asset balance (authoritative, fast RPC batch)
  //             (2) G_n policy estimate from explorer settled channels (secondary, slow) ──
  useEffect(() => {
    if (!balDone || !wallets.length || conn.status !== 'on') return undefined;
    if (voucherDone.current || vouchers || voucherTries.current >= 2) return undefined;
    let alive = true;
    (async () => {
      voucherDone.current = true;
      voucherTries.current += 1;
      const addrs = wallets.map((w) => w.addr);
      setVoucherInfo({ on: true, phase: 'chain', done: 0, total: addrs.length });
      try {
        let byAddr;
        const prog = (d, t) => {
          if (alive && (d === t || d % 2000 === 0)) setVoucherInfo({ on: true, phase: 'chain', done: d, total: t });
        };
        try {
          byAddr = await chain.fetchVouchers(addrs, prog);
        } catch {
          await doConnect();
          byAddr = await chain.fetchVouchers(addrs, prog);
        }
        let total = 0n;
        let holders = 0;
        for (const a of addrs) {
          const v = byAddr[a];
          if (v) { total += BigInt(v); holders++; }
        }
        if (!alive) return;
        setVouchers({ byAddr, total: total.toString(), holders, scanned: addrs.length });
        setVoucherInfo({ on: false, phase: '', done: addrs.length, total: addrs.length });
      } catch (e) {
        voucherDone.current = false;
        if (alive) {
          setVoucherInfo({ on: false, phase: '', done: 0, total: 0 });
          flash('Voucher read failed: ' + String(e.message || e).slice(0, 70));
          if (voucherTries.current < 2) { try { await chain.connect(RPC); } catch { /* ignore */ } setScanNonce((n) => n + 1); }
        }
      }
    })();
    return () => { alive = false; };
  }, [balDone, wallets, conn.status, vouchers, scanNonce]);

  // G_n policy estimate — separate effect so the chain result landing can't cancel it
  useEffect(() => {
    if (!vouchers || !wallets.length || voucherPolicy || policyDone.current) return undefined;
    let alive = true;
    policyDone.current = true;
    const addrs = wallets.map((w) => w.addr);
    (async () => {
      setVoucherInfo({ on: true, phase: 'gn', done: 0, total: addrs.length });
      try {
        const pol = await scanVoucherPolicy(addrs, (d, t) => {
          if (alive && (d === t || d % 5 === 0)) setVoucherInfo({ on: true, phase: 'gn', done: d, total: t });
        });
        if (alive) { setVoucherPolicy(pol); setVoucherInfo({ on: false, phase: '', done: addrs.length, total: addrs.length }); }
      } catch {
        policyDone.current = false;
        if (alive) setVoucherInfo({ on: false, phase: '', done: 0, total: 0 });
      }
    })();
    return () => { alive = false; };
  }, [vouchers, wallets]);

  function scanVouchersNow() {
    voucherDone.current = false;
    voucherTries.current = 0;
    policyDone.current = false;
    setVouchers(null);
    setVoucherPolicy(null);
    setVoucherInfo({ on: false, phase: '', done: 0, total: 0 });
    setScanNonce((n) => n + 1);
  }

  function onExportWallets() {
    const out = wallets.map((w) => ({
      index: (w.idx ?? 0) + 1,
      flop_ss58_address: w.addr,
      ...(w.seed ? { ed25519_seed_hex: w.seed } : {}),
      ...(w.mnemonic ? { mnemonic: w.mnemonic } : {}),
    }));
    downloadText(`flop-wallets-${out.length}.json`, JSON.stringify(out, null, 1));
  }

  // ── build plan / review ───────────────
  async function goReview() {
    if (!sel.size) { flash('No wallets selected'); return; }
    if (conn.status !== 'on') { const ok = await doConnect(); if (!ok) { flash('RPC not connected'); return; } }
    setReviewing(true);
    try {
      const { ed } = await chain.getConstants();
      const sampleAddr = wallets.find((w) => sel.has(w.addr) && bal[w.addr] && BigInt(bal[w.addr].free || '0') > 0n)?.addr || Array.from(sel)[0];
      let destSample = '';
      if (cfg.mode === 'one' || cfg.mode === 'split') destSample = (cfg.destinations || []).find(Boolean) || '';
      else if (cfg.mode === 'sessions') destSample = (cfg.sessions || []).map((s) => String(s.dest || '').trim()).find(Boolean) || '';
      else if (cfg.mode === 'manual') destSample = Object.values(cfg.manual || {}).map((m) => String(m.to || '').trim()).find(Boolean) || '';
      if (!destSample) { flash('Set a destination address in the Plan step first'); setReviewing(false); return; }
      let fee = 0n;
      try { fee = await chain.estimateFee(sampleAddr, destSample, 10n ** 18n); } catch { /* fallback */ }
      if (!fee || fee <= 0n) fee = 220632000000000000n;

      const plan = buildPlan({ wallets, selected: sel, bal, cfg, fee, ed, buf: BUF });
      const dests = Array.from(new Set(plan.rows.map((r) => r.to).filter(Boolean)));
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
      setStep('review');
    } catch (e) {
      flash('Failed to build plan: ' + String(e.message || e).slice(0, 90));
    } finally {
      setReviewing(false);
    }
  }

  // ── execution ─────────────────────────
  const publish = (c, t0, total) => {
    const el = (Date.now() - t0) / 1000;
    const ratio = el > 0 ? c.processed / el : 0;
    setRunner((r) => ({
      ...r, processed: c.processed, ok: c.ok, fail: c.fail, sent: c.sent,
      rate: ratio, eta: ratio > 0 ? (total - c.processed) / ratio : 0,
    }));
  };

  async function runAll({ conc, session, onlyFailed }) {
    if (!planRes) return;
    if (runner.status === 'running') return;
    const rows = planRes.rows.filter((r) => !r.err && (session === null || r.session === session));
    let todo;
    if (onlyFailed) todo = rows.filter((r) => failedRef.current.has(r.addr));
    else todo = rows.filter((r) => !doneRef.current[r.addr]);
    if (!todo.length) { flash('Nothing to send'); return; }

    flags.current.stop = false;
    flags.current.pause = false;
    const c = { processed: 0, ok: 0, fail: 0, sent: 0n };
    const t0 = Date.now();
    setRunner((r) => ({ ...r, status: 'running', conc, total: todo.length, processed: 0, ok: 0, fail: 0, sent: 0n, rate: 0, eta: 0, msg: '' }));

    let idx = 0;
    let lastPub = 0;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    async function worker() {
      // eslint-disable-next-line no-constant-condition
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
    setRunner((r) => ({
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
    setRunner((r) => ({ ...r, status: 'idle', processed: 0, ok: 0, fail: 0, sent: 0n, total: 0, rate: 0, eta: 0, msg: '' }));
  }

  function wipeKeys() {
    setWallets([]); setSel(new Set()); setBal({}); setPlanRes(null); setStep('import');
    setBalDone(false); setVouchers(null); setVoucherPolicy(null); setVoucherInfo({ on: false, phase: '', done: 0, total: 0 });
    voucherDone.current = false; voucherTries.current = 0;
    logRef.current = []; setLogs([]);
    flash('All keys wiped from this tab memory');
  }

  const selectedWallets = useMemo(() => wallets.filter((w) => sel.has(w.addr)), [wallets, sel]);
  const totalFree = useMemo(() => {
    let t = 0n;
    for (const w of wallets) { const b = bal[w.addr]; if (b) t += BigInt(b.free || '0'); }
    return t;
  }, [wallets, bal]);

  const tabs = [
    { value: 'import', label: 'Import', icon: <Upload size={14} /> },
    { value: 'send', label: 'Send', icon: <Send size={14} />, disabled: !wallets.length },
    { value: 'compare', label: 'Compare', icon: <GitCompareArrows size={14} /> },
    { value: 'plan', label: 'Plan', icon: <SlidersHorizontal size={14} />, disabled: !wallets.length },
    { value: 'review', label: 'Review', icon: <ShieldCheck size={14} />, disabled: !planRes },
    { value: 'execute', label: 'Execute', icon: <Rocket size={14} />, disabled: !planRes },
    { value: 'portfolio', label: 'Portfolio', icon: <ChartPie size={14} /> },
  ];

  return (
    <div className="app">
      <header className="topbar">
        <div className="strip">
          <span className={`dot ${conn.status === 'on' ? 'on' : conn.status === 'err' ? 'err' : ''}`} />
          <span className="brand-mark">FLOP</span>
          <span className="brand-sub">
            {conn.status === 'on' ? `Testnet · #${conn.block.toLocaleString()}` : conn.status === 'connecting' ? 'connecting…' : conn.status === 'err' ? 'reconnecting…' : 'offline'}
          </span>
          <span className="sp" />
          {toast && <span className="badge info" style={{ maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis' }}>{toast}</span>}
          <button className="icon-btn" title="Toggle theme" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}>
            {theme === 'dark' ? <Moon size={16} /> : <Sun size={16} />}
          </button>
          <button className="icon-btn" title="Wipe keys from this tab" onClick={wipeKeys}><Trash2 size={16} /></button>
        </div>
        <nav className="nav">
          {tabs.map((t) => (
            <button
              key={t.value}
              className={`nav-btn ${step === t.value ? 'active' : ''}`}
              disabled={t.disabled}
              aria-current={step === t.value ? 'page' : undefined}
              onClick={() => setStep(t.value)}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="main">
        {step !== 'send' && (<section className="card hero">
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <div style={{ minWidth: 0 }}>
              <div className="wname">FLOP Desk</div>
              <div className="src">Bulk transfer desk · keys stay in this tab</div>
            </div>
            <div className="spacer" />
            {conn.err && <span className="badge warn">{conn.err}</span>}
          </div>
          <div className="balrow">
            <span className="bal">{fmt(totalFree || 0n, 2)}</span>
            <span className="balunit">FLOP</span>
          </div>
          <div className="src">
            {wallets.length ? `${wallets.length.toLocaleString()} wallets loaded · ${wallets.filter((w) => bal[w.addr] && BigInt(bal[w.addr].free || '0') > 0n).length.toLocaleString()} funded` : 'No wallets loaded yet — import a JSON file below'}
          </div>
          <div className="stats">
            <div><div className="k">Wallets</div><div className="v">{wallets.length.toLocaleString()}</div></div>
            <div><div className="k">Selected</div><div className="v">{sel.size.toLocaleString()}</div></div>
            <div><div className="k">Confirmed</div><div className="v">{doneCount.toLocaleString()}</div></div>
            <div><div className="k">Block</div><div className="v">{conn.block ? conn.block.toLocaleString() : '—'}</div></div>
          </div>
        </section>)}
        {step === 'import' && (
          <ImportPanel
            wallets={wallets} bal={bal} balInfo={balInfo} sel={sel} setSel={setSel}
            errors={errors} onFiles={onFiles} onLoadBal={() => loadBal(wallets)}
            onExportWallets={onExportWallets} onClear={onClear} doneLoad={doneRef.current}
            totalFree={totalFree} vouchers={vouchers} voucherPolicy={voucherPolicy} voucherInfo={voucherInfo}
            onScanVouchers={scanVouchersNow} feePlanck={feeInfo.fee}
          />
        )}
        {step === 'send' && (
          <SendPanel
            wallets={wallets} bal={bal} names={names} onRename={renameWallet}
            feeInfo={feeInfo} conn={conn} onRefresh={refreshOne} onClose={() => setStep('import')}
          />
        )}
        {step === 'compare' && <ComparePanel />}
        {step === 'plan' && (
          <PlanPanel
            cfg={cfg} setCfg={setCfg} selCount={sel.size} selectedWallets={selectedWallets}
            onReview={goReview} reviewing={reviewing} connected={conn.status === 'on'}
          />
        )}
        {step === 'review' && (
          <ReviewPanel plan={planRes} feeInfo={feeInfo} onBack={() => setStep('plan')} onApprove={() => setStep('execute')} />
        )}
        {step === 'execute' && (
          <ExecutePanel
            plan={planRes} runner={runner} logs={logs} doneMap={doneRef.current}
            onStart={runAll} onPause={onPause} onResume={() => runAll({ conc: runner.conc, session: null, onlyFailed: true })}
            onStop={onStop} onRetry={onRetry} onReset={onReset}
          />
        )}
        {step === 'portfolio' && <PortfolioPanel wallets={wallets} bal={bal} sel={sel} />}
      </main>

      <footer className="footer">
        <span className="mut2">100% client-side · keys never leave this tab</span>
      </footer>
    </div>
  );
}

'use client';
import { useEffect, useState } from 'react';
import VirtualTable from './VirtualTable';
import { generateWallets, downloadText, short, isValidAddress } from '@/lib/flop';

const SPLIT_DESC = {
  rr: 'Round-robin — wallets are dealt in order: wallet #1 → address 1, wallet #2 → address 2, … wrapping back to address 1. Same number of wallets per address, and the order matches your list.',
  random: 'Random — the selected wallets are shuffled first, then dealt in turn. Same count per address as round-robin, but which wallet goes to which address is random every time the plan is built.',
  balanced: 'Balanced — each wallet is sent to whichever address currently holds the smallest total FLOP. Every address ends up with roughly the same total value (wallet counts may differ).',
};

export default function PlanPanel({ cfg, setCfg, selCount, selectedWallets, onReview, reviewing, connected }) {
  const upd = (patch) => setCfg(c => ({ ...c, ...patch }));
  const [genCount, setGenCount] = useState('5');
  const [gen, setGen] = useState([]);
  const [genBusy, setGenBusy] = useState(false);
  const [csv, setCsv] = useState('');
  const [kSess, setKSess] = useState('5');

  const destsText = (cfg.destinations || []).join('\n');
  const [badDests, setBadDests] = useState([]);

  function collectDests() {
    if (cfg.mode === 'one') return (cfg.destinations || []).map(d => String(d || '').trim()).filter(Boolean).slice(0, 1);
    if (cfg.mode === 'split') return (cfg.destinations || []).map(d => String(d || '').trim()).filter(Boolean);
    if (cfg.mode === 'sessions') return (cfg.sessions || []).map(s => String(s.dest || '').trim()).filter(Boolean);
    if (cfg.mode === 'manual') return Object.values(cfg.manual || {}).map(m => String((m && m.to) || '').trim()).filter(Boolean);
    return [];
  }
  const destsAll = collectDests();
  const destsCheck = destsAll.slice(0, 300);
  const destKey = cfg.mode + '|' + destsCheck.join(',');
  useEffect(() => {
    let alive = true;
    (async () => {
      const bad = [];
      for (const d of destsCheck) {
        if (!(await isValidAddress(d))) bad.push(d);
      }
      if (alive) setBadDests(bad);
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destKey]);
  const hasDest = destsAll.length > 0;

  function parseDests(text) {
    return text.split(/\s+/).map(s => s.trim()).filter(Boolean);
  }
  function parseAddrList(text) {
    return Array.from(new Set(text.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean)));
  }
  function fillSessionAddrs(i) {
    const ss = cfg.sessions || [];
    const used = new Set();
    ss.forEach((s, k) => { if (k !== i) (s.addrs || []).forEach(a => used.add(a)); });
    const cur = new Set((ss[i] && ss[i].addrs) || []);
    const pool = selectedWallets.map(w => w.addr).filter(a => !used.has(a) && !cur.has(a));
    const pct = Number(ss[i] && ss[i].pct) || 0;
    const want = pct > 0 ? Math.max(1, Math.round(selCount * pct / 100)) : selCount;
    const next = Array.from(cur).concat(pool.slice(0, Math.max(0, want - cur.size)));
    updSession(i, { addrs: next });
  }
  function sessionStats() {
    const ss = cfg.sessions || [];
    const pinned = new Set();
    ss.forEach(s => (s.addrs || []).forEach(a => pinned.add(a)));
    const inSel = new Set(selectedWallets.map(w => w.addr));
    let pinnedInSel = 0;
    for (const a of pinned) if (inSel.has(a)) pinnedInSel++;
    const auto = ss.filter(s => !(s.addrs || []).length).length;
    return { pinnedInSel, auto, pinnedOutside: pinned.size - pinnedInSel };
  }
  function autoSessions() {
    const k = Math.max(1, Math.min(200, Number(kSess) || 5));
    const pct = Math.floor((100 / k) * 100) / 100;
    const ss = Array.from({ length: k }, (_, i) => ({
      label: `Session ${i + 1}`,
      dest: '',
      pct: i === k - 1 ? Math.round((100 - pct * (k - 1)) * 100) / 100 : pct,
    }));
    upd({ sessions: ss });
  }
  function updSession(i, patch) {
    const ss = (cfg.sessions || []).map((s, k) => (k === i ? { ...s, ...patch } : s));
    upd({ sessions: ss });
  }
  function applyCsv() {
    const manual = { ...(cfg.manual || {}) };
    let ok = 0;
    for (const line of csv.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || /^address|^wallet/i.test(t)) continue;
      const parts = t.split(/[\s,;]+/).filter(Boolean);
      if (parts.length >= 2) {
        manual[parts[0]] = { to: parts[1], amt: parts[2] || '' };
        ok++;
      }
    }
    upd({ manual });
  }
  function updManual(addr, patch) {
    upd({ manual: { ...(cfg.manual || {}), [addr]: { ...(cfg.manual || {})[addr], ...patch } } });
  }

  async function doGenerate() {
    const n = Math.max(1, Math.min(5000, Math.floor(Number(genCount) || 1)));
    setGenBusy(true);
    try {
      const out = await generateWallets(n, 1);
      setGen(out);
    } finally { setGenBusy(false); }
  }
  function genToSessions() {
    if (!gen.length) return;
    const pct = Math.floor((100 / gen.length) * 100) / 100;
    upd({
      mode: 'sessions',
      sessions: gen.map((w, i) => ({
        label: `Target ${i + 1}`,
        dest: w.flop_ss58_address,
        pct: i === gen.length - 1 ? Math.round((100 - pct * (gen.length - 1)) * 100) / 100 : pct,
      })),
    });
  }
  function genToSplit() {
    if (!gen.length) return;
    upd({ mode: 'split', destinations: gen.map(w => w.flop_ss58_address) });
  }
  function exportGen() {
    if (!gen.length) return;
    downloadText(`flopkizuna-targets-${gen.length}.json`, JSON.stringify(gen, null, 1));
  }

  return (
    <div className="grid">
      <div className="card">
        <div className="card-title">02 / Destination mode <span className="tag">{selCount.toLocaleString()} wallets selected</span></div>
        <div className="seg" style={{ marginBottom: 14 }}>
          {[
            ['one', 'One destination'],
            ['split', 'Split across addresses'],
            ['sessions', 'Sessions'],
            ['manual', 'Manual mapping'],
          ].map(([k, label]) => (
            <button key={k} className={cfg.mode === k ? 'on' : ''} onClick={() => upd({ mode: k })}>{label}</button>
          ))}
        </div>

        {cfg.mode === 'one' && (
          <div className="stack">
            <div className="field">
              <div className="label">Destination address</div>
              <input className="input mono" placeholder="5..." value={(cfg.destinations || [''])[0]} onChange={(e) => upd({ destinations: [e.target.value.trim()] })} />
            </div>
            <div className="note"><b>One destination:</b> every selected wallet sends its amount to this single address. One transfer per wallet, all signed and submitted from the browser.</div>
          </div>
        )}

        {cfg.mode === 'split' && (
          <div className="stack">
            <div className="field">
              <div className="label">Destination addresses — one per line</div>
              <textarea className="area" placeholder={'5Addr1...\n5Addr2...\n5Addr3...'} value={destsText}
                onChange={(e) => upd({ destinations: parseDests(e.target.value) })} />
            </div>
            <div className="row">
              <span className="label">Assignment</span>
              <div className="seg">
                {[['rr', 'Round-robin'], ['random', 'Random'], ['balanced', 'Balanced']].map(([k, l]) => (
                  <button key={k} className={cfg.splitAssign === k ? 'on' : ''} onClick={() => upd({ splitAssign: k })}>{l}</button>
                ))}
              </div>
              <span className="mut" style={{ fontSize: 12 }}>
                {cfg.destinations?.length || 0} addresses · selected wallets are distributed across them
              </span>
            </div>
            <div className="note" style={{ fontSize: 12.5 }}>
              <b>{({ rr: 'Round-robin', random: 'Random', balanced: 'Balanced' })[cfg.splitAssign || 'rr']}:</b>{' '}
              {SPLIT_DESC[cfg.splitAssign || 'rr']}
            </div>
          </div>
        )}

        {cfg.mode === 'sessions' && (
          <div className="stack">
            <div className="row">
              <span className="label">Number of sessions</span>
              <input className="input" style={{ width: 90 }} value={kSess} onChange={(e) => setKSess(e.target.value)} />
              <button className="btn btn-sm" onClick={autoSessions}>Auto-split evenly</button>
              <button className="btn btn-sm" onClick={() => upd({ sessions: [...(cfg.sessions || []), { label: `Session ${(cfg.sessions || []).length + 1}`, dest: '', pct: 0 }] })}>+ Add session</button>
              <span className="mut" style={{ fontSize: 12 }}>Each session can be run separately in the Execute step</span>
            </div>
            {(cfg.sessions || []).map((s, i) => (
              <div key={i} className="stack" style={{ gap: 8, paddingBottom: 12, borderBottom: '1px solid var(--line)' }}>
                <div className="row" style={{ alignItems: 'flex-end' }}>
                  <div className="field" style={{ width: 150 }}>
                    <div className="label">Label</div>
                    <input className="input" value={s.label || ''} onChange={(e) => updSession(i, { label: e.target.value })} />
                  </div>
                  <div className="field" style={{ flex: 1, minWidth: 220 }}>
                    <div className="label">Destination for this session</div>
                    <input className="input mono" placeholder="5..." value={s.dest || ''} onChange={(e) => updSession(i, { dest: e.target.value.trim() })} />
                  </div>
                  <div className="field" style={{ width: 96 }}>
                    <div className="label">% auto</div>
                    <input className="input" value={s.pct ?? 0} onChange={(e) => updSession(i, { pct: Number(e.target.value) || 0 })} />
                  </div>
                  <button className="btn btn-danger btn-sm" onClick={() => upd({ sessions: (cfg.sessions || []).filter((_, k) => k !== i) })}>×</button>
                </div>
                <div className="field">
                  <div className="label" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    Wallets for this session {(s.addrs || []).length ? `· ${(s.addrs || []).length.toLocaleString()} pinned` : '· optional'}
                    <button className="btn btn-sm" type="button" onClick={() => fillSessionAddrs(i)}>+ fill from selected ({selCount.toLocaleString()})</button>
                    {(s.addrs || []).length > 0 && (
                      <button className="btn btn-sm btn-ghost" type="button" onClick={() => updSession(i, { addrs: [] })}>clear list</button>
                    )}
                  </div>
                  <textarea
                    className="area"
                    style={{ minHeight: 54 }}
                    placeholder="Paste wallet addresses (5...), one per line or comma separated. Leave empty to auto-slice by %."
                    value={(s.addrs || []).join('\n')}
                    onChange={(e) => updSession(i, { addrs: parseAddrList(e.target.value) })}
                  />
                </div>
              </div>
            ))}
            {(cfg.sessions || []).length === 0 && <div className="note">No sessions yet. Click <b>Auto-split evenly</b> (e.g. 5 = wallets split into 5 slices for 5 different addresses), or <b>+ Add session</b> and paste the exact wallets you want in it.</div>}
            {(cfg.sessions || []).length > 0 && (() => {
              const st = sessionStats();
              return (
                <div className="stack" style={{ gap: 6 }}>
                  <div className="mut" style={{ fontSize: 12 }}>
                    {st.pinnedInSel.toLocaleString()} selected wallets pinned to sessions · {st.auto} session(s) will auto-slice the rest by %
                    {st.pinnedOutside > 0 ? ` · ${st.pinnedOutside.toLocaleString()} pinned address(es) are not in the current selection` : ''}
                  </div>
                  <div className="note" style={{ fontSize: 12.5 }}>
                    <b>Picking wallets for a session:</b> paste the exact wallet addresses into a session&apos;s box (or press <b>+ fill from selected</b> to take {selCount.toLocaleString()} selected wallets, sized by that session&apos;s % value). Pinned wallets only ever go to that session&apos;s destination. Sessions with an empty box share whatever selected wallets are left over, split by their % weights. Wallets not pinned and not covered by an auto-slice show up as <b>not in a session</b> in Review.
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        {cfg.mode === 'manual' && (
          <div className="stack">
            <div className="field">
              <div className="label">Paste CSV: wallet, to, amount</div>
              <textarea className="area" placeholder={'5WalletA...,5DestA...,1.5\n5WalletB...,5DestB...,all'} value={csv} onChange={(e) => setCsv(e.target.value)} />
              <div className="row"><button className="btn btn-sm" onClick={applyCsv}>Apply CSV</button><span className="mut" style={{ fontSize: 12 }}>empty amount = use the amount rule below</span></div>
            </div>
            <div className="note"><b>Manual mapping:</b> each selected wallet gets its own destination (and optional amount). Rows with an empty destination are skipped in Review instead of being sent anywhere.</div>
            <VirtualTable
              cols="1.3fr 1.3fr 110px"
              head={['wallet', 'destination', 'amount (FLOP)']}
              rows={selectedWallets.slice(0, 5000)}
              height={260}
              renderRow={(w) => {
                const m = (cfg.manual || {})[w.addr] || {};
                return (
                  <>
                    <span className="mono cell-clip" title={w.addr}>{short(w.addr, 8)}</span>
                    <input className="input mono" style={{ height: 28, padding: '2px 8px' }} placeholder="5..." value={m.to || ''} onChange={(e) => updManual(w.addr, { to: e.target.value.trim() })} />
                    <input className="input mono" style={{ height: 28, padding: '2px 8px' }} placeholder="auto" value={m.amt || ''} onChange={(e) => updManual(w.addr, { amt: e.target.value })} />
                  </>
                );
              }}
              empty="Select wallets in the Import step first"
            />
            {selCount > 5000 && <div className="mut" style={{ fontSize: 12 }}>Showing the first 5,000 of {selCount.toLocaleString()} wallets — use CSV for the rest.</div>}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-title">03 / Amount per wallet <span className="tag">applies to every selected wallet</span></div>
        <div className="row">
          <div className="seg">
            {[['all', 'All (drain)'], ['p25', '25%'], ['p50', '50%'], ['p75', '75%'], ['pct', 'Custom %'], ['fixed', 'Fixed']].map(([k, l]) => (
              <button key={k} className={cfg.amountMode === k ? 'on' : ''} onClick={() => upd({ amountMode: k })}>{l}</button>
            ))}
          </div>
          {cfg.amountMode === 'pct' && (
            <div className="field" style={{ width: 130 }}>
              <div className="label">Percent</div>
              <input className="input" value={cfg.pct} onChange={(e) => upd({ pct: e.target.value })} />
            </div>
          )}
          {cfg.amountMode === 'fixed' && (
            <div className="field" style={{ width: 160 }}>
              <div className="label">Amount FLOP</div>
              <input className="input" value={cfg.fixed} onChange={(e) => upd({ fixed: e.target.value })} />
            </div>
          )}
        </div>
        <div className="note" style={{ marginTop: 12 }}>
          <b>All (drain)</b> = free − fee − ED − buffer 0.0002 (leaves the wallet at exactly the existential deposit). <b>Percent</b> is computed from the live free balance, then capped to drain so a wallet can never go below ED. <b>Fixed</b> sends exactly this amount per wallet when the balance covers amount + fee + ED. Fee &amp; ED are read live from the chain when entering Review, and every transfer is simulated/submitted on-chain with the same numbers shown here.
        </div>
      </div>

      <div className="card">
        <div className="card-title">04 / Generate receiving wallets <span className="tag">optional · ed25519 · random seed</span></div>
        <div className="row">
          <input className="input" style={{ width: 120 }} placeholder="How many?" title="How many new wallets to generate" value={genCount} onChange={(e) => setGenCount(e.target.value)} />
          <button className="btn btn-primary" disabled={genBusy} onClick={doGenerate}>{genBusy ? 'Generating…' : 'Generate'}</button>
          <button className="btn" disabled={!gen.length} onClick={exportGen}>Export JSON</button>
          <button className="btn" disabled={!gen.length} onClick={genToSessions}>Use as sessions</button>
          <button className="btn" disabled={!gen.length} onClick={genToSplit}>Use as split destinations</button>
        </div>
        {gen.length > 0 && (
          <div className="stack" style={{ marginTop: 12 }}>
            <div className="mut" style={{ fontSize: 12 }}>{gen.length} new wallets — seeds are in the export file; the dashboard never shows seeds in the table.</div>
            <VirtualTable
              cols="46px 1.6fr 1fr"
              head={['#', 'address', 'pubkey']}
              rows={gen}
              height={180}
              renderRow={(w, i) => (
                <>
                  <span className="mono mut2">{i + 1}</span>
                  <span className="mono cell-clip">{w.flop_ss58_address}</span>
                  <span className="mono cell-clip mut">{short(w.ed25519_pubkey_hex, 10)}</span>
                </>
              )}
            />
          </div>
        )}
      </div>

      <div className="row">
        <span className="label">05 / Build plan</span>
        {!hasDest && <span className="badge warn">Set at least one destination</span>}
        {badDests.length > 0 && <span className="badge bad">{badDests.length} invalid destination{badDests.length > 1 ? 's' : ''} · {short(badDests[0], 10)}</span>}
        {hasDest && badDests.length === 0 && <span className="badge ok">destinations valid</span>}
        <div className="spacer" />
        <span className="mut" style={{ fontSize: 12 }}>
          {connected ? 'Next = fee is queried live from the chain, then opens the review page' : 'Connect to RPC first'}
        </span>
        <button className="btn btn-primary" disabled={!selCount || reviewing || !connected || !hasDest || badDests.length > 0} onClick={onReview}>
          {reviewing ? 'Building plan…' : 'Review plan →'}
        </button>
      </div>
    </div>
  );
}

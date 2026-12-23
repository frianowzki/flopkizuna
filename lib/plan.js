// Plan builder: turns (wallets, selection, balances, config) into executable rows.
import { DEC, toPlanck } from './flop';

export const EMPTY_BAL = { free: '0', reserved: '0', nonce: 0 };

function amountFor(free, fee, ed, buf, cfg) {
  const drain = free - fee - ed - buf;
  let amt = 0n;
  let note = '';
  switch (cfg.amountMode) {
    case 'all': amt = drain; break;
    case 'p25': amt = free / 4n; break;
    case 'p50': amt = free / 2n; break;
    case 'p75': amt = (free * 3n) / 4n; break;
    case 'pct': amt = (free * BigInt(Math.max(0, Math.min(100, Number(cfg.pct) || 0)))) / 100n; break;
    case 'fixed': amt = toPlanck(cfg.fixed); break;
    default: amt = drain;
  }
  if (cfg.amountMode !== 'all' && cfg.amountMode !== 'fixed') {
    if (amt > drain && drain > 0n) { amt = drain; note = 'capped'; }
  }
  if (amt < 0n) amt = 0n;
  return { amt, note, drain };
}

export function buildPlan({ wallets, selected, bal, cfg, fee, ed, buf }) {
  const list = wallets.filter(w => selected.has(w.addr));
  const dests = (cfg.destinations || []).map(s => String(s || '').trim()).filter(Boolean);
  const nD = dests.length;
  let destIdx = null;
  if (cfg.mode === 'split' && cfg.splitAssign === 'random' && nD > 1) {
    destIdx = list.map((_, i) => i);
    for (let i = destIdx.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [destIdx[i], destIdx[j]] = [destIdx[j], destIdx[i]];
    }
  }
  // sessions: pinned wallet lists first, then slice the remaining wallets by pct (normalized)
  // across the sessions that have no pinned list.
  let sessionOf = null;
  if (cfg.mode === 'sessions') {
    const ss = (cfg.sessions || []);
    sessionOf = new Array(list.length).fill(-1);
    const pinned = new Map();
    ss.forEach((s, si) => {
      for (const a of (s.addrs || [])) {
        const t = String(a || '').trim();
        if (t && !pinned.has(t)) pinned.set(t, si);
      }
    });
    const rest = [];
    for (let i = 0; i < list.length; i++) {
      const si = pinned.get(list[i].addr);
      if (si !== undefined) sessionOf[i] = si;
      else rest.push(i);
    }
    const auto = ss.map((s, si) => si).filter((si) => !(ss[si].addrs || []).some((a) => String(a || '').trim()));
    if (auto.length) {
      const totalPct = auto.reduce((t, si) => t + Math.max(0, Number(ss[si].pct) || 0), 0) || 100;
      let cursor = 0;
      for (let k = 0; k < auto.length; k++) {
        const si = auto[k];
        const cnt = k === auto.length - 1
          ? rest.length - cursor
          : Math.min(rest.length - cursor, Math.round((Number(ss[si].pct) || 0) / totalPct * rest.length));
        for (let j = 0; j < cnt; j++) sessionOf[rest[cursor++]] = si;
        if (cursor >= rest.length) break;
      }
    }
  }

  const rows = [];
  const destTotals = new Array(Math.max(1, nD)).fill(0n);
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    const b = bal[w.addr] || EMPTY_BAL;
    const free = BigInt(b.free || '0');
    const res = amountFor(free, fee, ed, buf, cfg);
    let amt = res.amt;
    let to = '';
    let session = null;

    if (cfg.mode === 'one') {
      to = dests[0] || '';
    } else if (cfg.mode === 'split') {
      if (cfg.splitAssign === 'balanced' && nD > 0) {
        let k = 0;
        for (let j = 1; j < nD; j++) if (destTotals[j] < destTotals[k]) k = j;
        to = dests[k];
        destTotals[k] += amt > 0n ? amt : 0n;
      } else if (cfg.splitAssign === 'random' && destIdx && nD > 0) {
        to = dests[destIdx[i] % nD];
      } else {
        to = nD ? dests[i % nD] : '';
      }
    } else if (cfg.mode === 'sessions') {
      const si = sessionOf[i];
      session = si;
      const s = (cfg.sessions || [])[si];
      to = s ? String(s.dest || '').trim() : '';
    } else if (cfg.mode === 'manual') {
      const m = (cfg.manual || {})[w.addr];
      to = m ? String(m.to || '').trim() : '';
      if (m && String(m.amt || '').trim()) amt = toPlanck(m.amt);
    }

    if (cfg.mode === 'one' && nD === 0) to = '';
    if (to && amt > 0n) destTotals[nD ? Math.max(0, dests.indexOf(to)) : 0] += amt;

    let err = '';
    if (!w.hasSeed) err = 'no key';
    else if (cfg.mode === 'sessions' && session === -1) err = 'not in a session';
    else if (!to) err = 'no destination';
    else if (amt <= 0n) err = 'amount 0';
    else if (free < amt + fee + ed) err = 'insufficient';
    else if (fee <= 0n) err = 'no fee';

    rows.push({
      addr: w.addr,
      seed: w.seed,
      mnemonic: w.mnemonic,
      hasSeed: w.hasSeed,
      free,
      nonce: b.nonce || 0,
      to,
      amt,
      fee,
      session,
      note: res.note,
      err,
    });
  }

  let totalAmt = 0n, okCount = 0, badCount = 0;
  for (const r of rows) {
    if (r.err) badCount++; else { okCount++; totalAmt += r.amt; }
  }
  return {
    rows,
    totalAmt,
    totalFee: fee * BigInt(okCount),
    okCount,
    badCount,
    destTotals,
  };
}

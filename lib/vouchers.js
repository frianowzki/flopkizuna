// Voucher policy (new G_n model):  Vouchers = min(paid_flop, G_n × 2e-8)
// G_n (aggregateGn) is read per settled compute channel from the FLOP explorer and summed
// over the wallet's whole channel history. Requests go through the /flopscan rewrite so the
// browser can read the explorer without CORS (no keys involved — only public addresses).
export const GN_PRICE = 2e-8;
export const VOUCHER_MAX_WALLETS = 20000;

const BASE = '/flopscan/api/compute-channels';
const PAGE_LIMIT = 100;
const MAX_PAGES = 30;

async function fetchJson(url, tries = 3) {
  for (let a = 0; a < tries; a++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        const j = await r.json();
        if (j && Array.isArray(j.data)) return j;
      }
    } catch { /* retry */ }
    await new Promise((res) => setTimeout(res, 400 * (a + 1)));
  }
  return null;
}

export async function fetchAgentChannels(addr) {
  let offset = 0;
  const rows = [];
  let capped = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const j = await fetchJson(`${BASE}?agent=${encodeURIComponent(addr)}&limit=${PAGE_LIMIT}&offset=${offset}`);
    if (!j) return { ok: false, rows, capped };
    rows.push(...j.data);
    if (!j.pagination || !j.pagination.hasMore || !j.data.length) return { ok: true, rows, capped };
    offset += j.data.length;
    if (page === MAX_PAGES - 1) capped = true;
  }
  return { ok: true, rows, capped };
}

export function policyFromChannels(rows) {
  let gn = 0, paid = 0, settled = 0;
  for (const c of rows) {
    if (!String(c.status || '').toLowerCase().includes('settled')) continue;
    settled++;
    gn += Number(c.aggregateGn || 0);
    paid += Number(c.escrow || 0) / 1e18;
  }
  return { gn, paid, voucher: Math.min(paid, gn * GN_PRICE), settled };
}

export async function scanVoucherPolicy(addrs, onProgress, { conc = 8 } = {}) {
  const out = {
    byAddr: {}, totalGn: 0, totalPaid: 0, totalVoucher: 0,
    wallets: 0, settled: 0, failed: 0, capped: 0, scanned: 0,
  };
  if (!addrs.length) return out;
  let idx = 0;
  let done = 0;
  async function worker() {
    while (idx < addrs.length) {
      const a = addrs[idx++];
      const { ok, rows, capped } = await fetchAgentChannels(a);
      done++;
      if (!ok) out.failed++;
      else if (rows.length) {
        if (capped) out.capped++;
        const p = policyFromChannels(rows);
        if (p.settled > 0) {
          out.byAddr[a] = p;
          out.totalGn += p.gn;
          out.totalPaid += p.paid;
          out.totalVoucher += p.voucher;
          out.settled += p.settled;
          if (p.voucher > 0) out.wallets++;
        }
      }
      if (onProgress && (done === addrs.length || done % 5 === 0)) onProgress(done, addrs.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(conc, addrs.length) }, () => worker()));
  out.scanned = done;
  return out;
}

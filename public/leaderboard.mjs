// Live Agent / Miner leaderboards, read from the Supabase indexer tables
// (anon SELECT via PostgREST).
//
// Ranking rule (corrected 2026-12-21): rows rank and headline by TOTAL
// measured G_n from settled sessions. NEW vouchers are the backend's
// per-session sum of min(paid, gn x 2e-8) (miners x0.85) — tens, not
// millions. The old on-chain voucher balance (e.g. frio 2,293) is
// legacy only: it never ranks, never headlines, and G_n is never
// implied from it. While backfill runs frio reads partial (~97.5M
// G_n / ~1.95 new at ~1% coverage), not 2,293.
//
// Defensive against the backend migration landing in stages: prefer
// new_vouchers / total_gn fields, fall back to gn / paid_flop and
// compute new vouchers client-side, and always sort client-side by
// total G_n desc even if the backend still returns old ordering.

export const LB_TOP_N = 50
export const LB_FETCH_N = 1000
export const LB_REFRESH_MS = 30000
// Community figure for the fixed G_n price. Not confirmed by FLOP.
export const ASSUMED_GN_PRICE = 2e-8
export const AIRDROP_POOL = 1200000000
// First block with Agent vouchers (voucher system live since here).
export const VOUCHER_START_BLOCK = 448897

const TABLES = {
  agents: 'flooping_lb_agents',
  miners: 'flooping_lb_miners',
  meta: 'flooping_lb_meta',
}

// Order by total measured G_n. fetchKind falls back to gn.desc while
// the total_gn column does not exist yet (PostgREST 400).
export function leaderboardUrl(baseUrl, kind, limit = LB_FETCH_N, order = 'total_gn') {
  const table = TABLES[kind]
  if (!table || !baseUrl) return null
  const base = String(baseUrl).replace(/\/+$/, '')
  if (kind === 'meta') return `${base}/rest/v1/${table}?select=*&id=eq.1&limit=1`
  const n = Number.isSafeInteger(limit) && limit > 0 ? limit : LB_FETCH_N
  const col = ['total_gn', 'gn', 'new_vouchers'].includes(order) ? order : 'total_gn'
  return `${base}/rest/v1/${table}?select=*&order=${col}.desc&limit=${n}`
}

// Any-address lookup (own wallet may sit outside the fetched top rows).
export function lookupUrl(baseUrl) {
  if (!baseUrl) return null
  return String(baseUrl).replace(/\/+$/, '') + '/rest/v1/rpc/flooping_lb_lookup'
}

export function toFiniteNumber(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function nonNegative(value) {
  const n = toFiniteNumber(value)
  return n != null && n >= 0 ? n : null
}

// First present non-negative among alias keys.
function pick(row, keys) {
  for (const key of keys) {
    const value = nonNegative(row?.[key])
    if (value != null) return value
  }
  return null
}

// New vouchers from measured G_n, capped by what was actually paid.
export function newVouchersFromGn(totalGn, paidFlop) {
  const gn = nonNegative(totalGn)
  if (gn == null) return null
  const converted = gn * ASSUMED_GN_PRICE
  const paid = nonNegative(paidFlop)
  return paid == null ? converted : Math.min(paid, converted)
}

export function normalizeLeaderboardRow(row, kind) {
  if (!row || typeof row !== 'object') return null
  const address = typeof row.address === 'string' ? row.address.trim() : ''
  if (!address) return null
  const legacyVouchers = pick(row, ['legacy_vouchers', 'old_vouchers', 'vouchers', 'balance'])
  const paidFlop = pick(row, ['paid_flop', 'paid', 'escrow_paid', 'paid_total'])
  let totalGn = pick(row, ['total_gn', 'gn', 'measured_gn', 'aggregate_gn', 'gn_total'])
  const backendNew = pick(row, ['new_vouchers', 'converted_vouchers', 'new_voucher_balance'])
  let gnImplied = row.gn_implied === true
  if (totalGn == null && backendNew != null) {
    // Only a new-voucher figure: G_n back-derived, labelled implied.
    totalGn = backendNew / ASSUMED_GN_PRICE
    gnImplied = true
  }
  // A legacy balance alone is not a ranking row. Never imply G_n from it.
  if (totalGn == null && backendNew == null) return null
  let newVouchers = backendNew ?? newVouchersFromGn(totalGn, paidFlop)
  if (newVouchers != null && paidFlop != null) newVouchers = Math.min(newVouchers, paidFlop)
  if (newVouchers == null) return null
  const rank = nonNegative(row.rank)
  return {
    address,
    rank: rank != null && rank > 0 ? rank : null,
    // Headline/ranking values.
    newVouchers,
    vouchers: newVouchers,
    totalGn,
    gn: totalGn,
    gnImplied,
    sessions: nonNegative(row.sessions),
    paidFlop,
    legacyVouchers,
    // Backend share/airdrop are only trusted when the row carries the
    // new fields (old share_pct was against the 113.5M legacy supply).
    sharePct: backendNew != null || row.total_gn != null ? nonNegative(row.share_pct) : null,
    backendEstAirdrop: kind === 'agents' && (backendNew != null || row.total_gn != null)
      ? nonNegative(row.est_airdrop) : null,
    hasNewFields: backendNew != null || row.total_gn != null,
    coverageFrom: nonNegative(row.coverage_from),
    coverageTo: nonNegative(row.coverage_to),
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
  }
}

// Always rank by total measured G_n desc, whatever order arrived.
export function sortLeaderboardRows(rows) {
  return [...rows].sort((a, b) =>
    (b.totalGn ?? -1) - (a.totalGn ?? -1) ||
    (b.newVouchers ?? -1) - (a.newVouchers ?? -1) ||
    (b.sessions ?? -1) - (a.sessions ?? -1) ||
    a.address.localeCompare(b.address))
}

export function normalizeLeaderboardRows(rows, kind) {
  if (!Array.isArray(rows)) return null
  return sortLeaderboardRows(rows.map(row => normalizeLeaderboardRow(row, kind)).filter(Boolean))
}

export function normalizeLeaderboardMeta(row) {
  if (!row || typeof row !== 'object') return null
  const meta = {
    headBlock: pick(row, ['head_block', 'head']),
    indexedBlock: pick(row, ['indexed_block', 'indexed']),
    coverageFrom: pick(row, ['coverage_from', 'covered_from', 'coverage_start_block']),
    coverageTo: pick(row, ['coverage_to', 'covered_to']),
    // Legacy supplies: reference only, never a share denominator.
    agentSupply: nonNegative(row.agent_supply),
    minerSupply: nonNegative(row.miner_supply),
    // Ranked counts are the aggregated addresses in the covered
    // interval — agent_holders is the legacy holder count, not ranked.
    agentHolders: pick(row, ['agg_addresses_agents', 'agents_ranked', 'agent_count']),
    minerHolders: pick(row, ['agg_addresses_miners', 'miners_ranked', 'miner_count']),
    agentSessions: nonNegative(row.total_sessions_agents),
    minerSessions: nonNegative(row.total_sessions_miners),
    // New-voucher / measured-G_n totals (the share denominators).
    agentNewVouchers: pick(row, [
      'total_new_vouchers_agents', 'agent_new_vouchers_total', 'total_agent_new_vouchers',
      'agent_total_new_vouchers', 'agent_new_vouchers', 'total_new_vouchers',
      'new_vouchers_total', 'new_voucher_total',
    ]),
    minerNewVouchers: pick(row, [
      'total_new_vouchers_miners', 'miner_new_vouchers_total', 'total_miner_new_vouchers',
      'miner_total_new_vouchers', 'miner_new_vouchers',
    ]),
    agentTotalGn: pick(row, ['total_gn_agents', 'agent_total_gn', 'total_agent_gn', 'agent_gn_total', 'total_gn']),
    minerTotalGn: pick(row, ['total_gn_miners', 'miner_total_gn', 'total_miner_gn', 'miner_gn_total']),
    gnMeasured: row.gn_measured === true || row.total_gn_agents != null ||
      row.total_new_vouchers_agents != null || row.total_gn != null ||
      row.agent_total_gn != null || row.total_new_vouchers != null,
    backfillFrom: pick(row, ['coverage_from', 'backfill_from', 'covered_from', 'coverage_start_block']),
    backfillRemaining: nonNegative(row.backfill_remaining_blocks),
    backfillTarget: pick(row, ['backfill_target', 'backfill_to', 'coverage_target']) ?? VOUCHER_START_BLOCK,
    backfillProgressPct: pick(row, [
      'backfill_progress_pct', 'backfill_pct', 'coverage_pct', 'progress_pct', 'backfill_progress',
    ]),
    coverageNote: typeof row.coverage_note === 'string' ? row.coverage_note : null,
    partial: row.partial === true || row.is_partial === true || row.backfill_complete === false,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
  }
  // *_pct fields are already percent (1.10 means 1.10%); only a bare
  // backfill_progress fraction (<=1, no pct source) is scaled.
  if (meta.backfillProgressPct != null && meta.backfillProgressPct <= 1 &&
      meta.backfillProgressPct > 0 && row.backfill_progress_pct == null &&
      row.backfill_pct == null && row.coverage_pct == null && row.progress_pct == null) {
    meta.backfillProgressPct *= 100
  }
  if (meta.backfillProgressPct == null) meta.backfillProgressPct = backfillProgress(meta)
  meta.isPartial = isPartial(meta)
  return meta
}

// Share of the covered interval [target, head] already backfilled.
export function backfillProgress(meta) {
  const from = meta?.backfillFrom
  const head = meta?.headBlock ?? meta?.indexedBlock
  const target = meta?.backfillTarget ?? VOUCHER_START_BLOCK
  if (from == null) return null
  if (from <= target) return 100
  if (head == null || head <= target) return null
  return Math.max(0, Math.min(100, (head - from) / (head - target) * 100))
}

export function isPartial(meta) {
  if (!meta) return true
  if (meta.partial) return true
  if (meta.backfillFrom != null && meta.backfillFrom > (meta.backfillTarget ?? VOUCHER_START_BLOCK)) return true
  const progress = meta.backfillProgressPct ?? backfillProgress(meta)
  return progress != null && progress < 100
}

export function findRank(rows, address) {
  if (!Array.isArray(rows) || !address) return null
  const index = rows.findIndex(row => row.address === address)
  return index >= 0 ? index + 1 : null
}

export function lagBlocks(meta) {
  if (!meta || meta.headBlock == null || meta.indexedBlock == null) return null
  return meta.headBlock - meta.indexedBlock
}

export function gnIsImplied(rows, meta) {
  if (!meta?.gnMeasured && !(Array.isArray(rows) && rows.some(row => row.hasNewFields))) {
    // Rows carrying measured gn with gn_implied=false are measured even
    // before meta flips; only flag implied when rows say so.
    return Array.isArray(rows) && rows.length > 0 && rows.every(row => row.gnImplied)
  }
  return Array.isArray(rows) && rows.some(row => row.gnImplied)
}

export function gnColumnLabel(rows, meta) {
  return gnIsImplied(rows, meta) ? 'Implied G_n' : 'Total G_n'
}

// Prominent, honest coverage: interval + progress + partial label.
export function coverageText(meta, fmtBlock = n => String(n)) {
  const from = meta?.coverageFrom ?? meta?.backfillFrom
  const head = meta?.coverageTo ?? meta?.headBlock ?? meta?.indexedBlock
  const target = meta?.backfillTarget ?? VOUCHER_START_BLOCK
  if (from == null) {
    return 'Coverage unknown — indexer has not reported a backfill block yet. Totals are partial.'
  }
  const interval = head != null
    ? `blocks ${fmtBlock(from)} → ${fmtBlock(head)}`
    : `from block ${fmtBlock(from)}`
  if (from <= target) return `Full history covered (${interval}, voucher start ${fmtBlock(target)} reached)`
  const progress = meta.backfillProgressPct ?? backfillProgress(meta)
  const pct = progress == null ? '' : ` · backfill ${progress.toFixed(1)}%`
  const remaining = meta?.backfillRemaining != null
    ? ` · ${fmtBlock(meta.backfillRemaining)} blocks left` : ''
  return `Partial totals — measured G_n covered ${interval}${pct} · ` +
    `backfilling toward voucher start ${fmtBlock(target)}${remaining}`
}

export function rankText(rank, rowCount, fetchN = LB_FETCH_N) {
  if (rank != null) return '#' + rank
  if (rowCount == null) return 'Rank unavailable'
  if (rowCount === 0) return 'No indexed rows yet'
  return rowCount >= fetchN ? `Outside top ${fetchN}` : 'Not in indexed rows yet'
}

const compact = new Intl.NumberFormat(undefined, {
  notation: 'compact', maximumFractionDigits: 2,
})
export function formatCompact(value) {
  const n = toFiniteNumber(value)
  return n == null ? '—' : compact.format(n)
}

export function installLeaderboard({
  fmt, short, esc, kv, supabaseUrl, anonKey,
  isVisible = () => true, onMeta = () => {}, onOwn = () => {},
  fetchFn = (...args) => fetch(...args),
  mirrorUrl = '/api/leaderboard-mirror',
}) {
  const $ = id => document.getElementById(id)
  let tab = 'agents'
  let data = { agents: null, miners: null, meta: null }
  let error = null
  let loading = false
  let fetchedAt = null
  let mirrorAt = null // snapshot time when serving Shelby backup
  // balance/supply here are the LEGACY chain voucher balance/supply.
  let own = { address: null, balance: null, supply: null, block: null }
  // Own rows from the lookup RPC (any address, exact backend rank).
  let lookup = { address: null, agents: null, miners: null }
  let lookupSeq = 0
  let timer = null

  function totalNew(kind) {
    return kind === 'agents' ? data.meta?.agentNewVouchers : data.meta?.minerNewVouchers
  }

  // Share of NEW vouchers only — never of the legacy supply.
  function shareOf(row, kind) {
    const total = totalNew(kind)
    if (total > 0) return row.newVouchers / total * 100
    return row.sharePct
  }

  function estAirdropOf(row) {
    const share = shareOf(row, 'agents')
    if (share != null) return share / 100 * AIRDROP_POOL
    return row.backendEstAirdrop
  }

  function amount(value) {
    if (value == null) return '—'
    return fmt(value, value >= 100 ? 2 : value >= 1 ? 3 : value > 0 ? 5 : 0)
  }

  function shareText(value) {
    if (value == null) return '—'
    if (value > 0 && value < 0.0001) return '<0.0001%'
    return fmt(value, value >= 1 ? 3 : 4) + '%'
  }

  function partialTag() {
    return isPartial(data.meta) ? ' <span class="lb-partial">partial</span>' : ''
  }

  function renderMeta() {
    const box = $('lb-meta')
    if (!box) return
    const meta = data.meta
    const lag = lagBlocks(meta)
    const live = !error && meta && !mirrorAt
    const parts = []
    if (meta && meta.indexedBlock != null && meta.headBlock != null) {
      parts.push(`Indexed <b>#${fmt(meta.indexedBlock, 0)}</b> / head <b>#${fmt(meta.headBlock, 0)}</b>`)
      parts.push(lag != null && lag > 0
        ? `<b class="lb-lag">${fmt(lag, 0)} blocks behind</b>`
        : '<b class="lb-lag ok">in sync</b>')
    } else if (meta) {
      parts.push('Indexer block height unavailable')
    }
    const updated = meta?.updatedAt ? new Date(meta.updatedAt) : null
    const updatedText = updated && !Number.isNaN(updated.getTime())
      ? 'Indexer updated ' + updated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : null
    const fetchedText = fetchedAt
      ? 'fetched ' + new Date(fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : null
    const totals = meta ? [
      ['Agent new vouchers', meta.agentNewVouchers, meta.agentTotalGn, meta.agentHolders, meta.agentSessions],
      ['Miner new vouchers', meta.minerNewVouchers, meta.minerTotalGn, meta.minerHolders, meta.minerSessions],
    ].filter(([, value]) => value != null).map(([label, value, gn, holders, sessions]) =>
      `<span class="lb-total"><span class="lb-total-label">${label}${partialTag()}</span>` +
      `<b>${amount(value)}</b>` +
      (gn != null ? `<span class="lb-total-sub">${formatCompact(gn)} total G_n</span>` : '') +
      (holders != null ? `<span class="lb-total-sub">${fmt(holders, 0)} ranked` +
        (sessions != null ? ` · ${fmt(sessions, 0)} sessions` : '') + '</span>' : '') +
      '</span>').join('') : ''
    const progress = meta?.backfillProgressPct ?? backfillProgress(meta)
    const bar = meta && progress != null && progress < 100
      ? `<span class="lb-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" ` +
        `aria-valuenow="${progress.toFixed(1)}" aria-label="History backfill progress">` +
        `<span style="width:${progress.toFixed(1)}%"></span></span>`
      : ''
    const partial = isPartial(meta)
    box.innerHTML =
      (meta ? `<span class="lb-coverage-banner${partial ? ' partial' : ''}">` +
        (partial ? '<b class="lb-partial-badge">PARTIAL</b>' : '<b class="lb-partial-badge ok">FULL HISTORY</b>') +
        `<span>${esc(coverageText(meta, n => fmt(n, 0)))}</span></span>${bar}` : '') +
      `<span class="lb-dot${live ? ' on' : ''}" aria-hidden="true"></span>` +
      `<span class="lb-live-label">${loading && !fetchedAt ? 'Connecting to live indexer…'
        : mirrorAt ? 'Backup snapshot'
        : live ? 'Live'
        : error || !fetchedAt ? 'Indexer offline'
        : 'Indexer connected — waiting for first sync'}</span>` +
      (parts.length ? `<span class="lb-meta-parts">${parts.join(' · ')}</span>` : '') +
      (totals ? `<span class="lb-totals">${totals}</span>` : '') +
      ((updatedText || fetchedText)
        ? `<span class="lb-meta-time">${[updatedText, fetchedText].filter(Boolean).join(' · ')} · refreshes every 30s</span>`
        : '<span class="lb-meta-time">Refreshes every 30s while this panel is open</span>')
  }

  function ownRow(kind) {
    if (!own.address) return null
    if (lookup.address === own.address && lookup[kind]) return lookup[kind]
    if (!Array.isArray(data[kind])) return null
    return data[kind].find(row => row.address === own.address) ?? null
  }

  function ownRank(kind) {
    const row = ownRow(kind)
    if (row?.rank != null) return row.rank
    if (lookup.address === own.address && lookup[kind]) return null // looked up: unranked in covered interval
    return findRank(data[kind], own.address)
  }

  function notifyOwn() {
    onOwn({
      address: own.address,
      agent: ownRow('agents'),
      miner: ownRow('miners'),
      meta: data.meta,
    })
  }

  function renderOwn() {
    const box = $('gn-leaderboard')
    if (!box) return
    const { address, balance } = own
    if (!address) {
      box.innerHTML = '<p class="empty">Select a wallet to see its rank by total measured G_n. The leaderboards below are live for everyone.</p>'
      return
    }
    const agent = ownRow('agents')
    const miner = ownRow('miners')
    const agentRank = ownRank('agents')
    const minerRank = ownRank('miners')
    const share = agent ? shareOf(agent, 'agents') : null
    const est = agent ? estAirdropOf(agent) : null
    const legacy = balance ?? agent?.legacyVouchers ?? null
    const lookedUp = lookup.address === address && lookup.agents
    box.innerHTML =
      kv('Your Agent rank' + (isPartial(data.meta) ? ' (partial)' : ''),
        esc(agentRank != null ? '#' + agentRank
          : lookedUp ? 'Unranked in covered interval' : rankText(null, data.agents?.length ?? null)), true) +
      kv('Your Miner rank',
        esc(minerRank != null ? '#' + minerRank
          : lookup.address === address && lookup.miners ? 'Unranked in covered interval'
          : rankText(null, data.miners?.length ?? null))) +
      kv('Wallet', esc(short(address))) +
      kv('New vouchers' + (isPartial(data.meta) ? ' (partial)' : ''),
        agent ? amount(agent.newVouchers) : 'Not indexed yet') +
      kv('Total measured G_n' + (isPartial(data.meta) ? ' (partial)' : ''),
        agent ? formatCompact(agent.totalGn) + ' G_n' : '—') +
      kv('Settled sessions', agent?.sessions == null ? '—' : fmt(agent.sessions, 0)) +
      kv('Share of new Agent vouchers', share == null ? '—' : shareText(share)) +
      kv('Est. airdrop', est == null ? '—' : fmt(est, 2) + ' FLOP · share × 1.2B, tentative') +
      (legacy != null
        ? `<div class="lb-legacy">Legacy voucher balance (old, not ranking): ${fmt(legacy, 4)}</div>`
        : '') +
      '<div class="src">Ranked by total measured G_n from settled sessions. ' +
      'New vouchers = per-session sum of min(paid, G_n × 2e-8 assumed, unconfirmed); miners ×0.85.' +
      (isPartial(data.meta)
        ? ' Partial: only the covered interval above is counted — totals and rank will grow as backfill expands.'
        : '') +
      '</div>'
  }

  function renderTable() {
    const wrap = $('lb-table-wrap')
    const status = $('lb-status')
    if (!wrap) return
    const allRows = data[tab]
    const kindLabel = tab === 'agents' ? 'Agent' : 'Miner'
    if (allRows == null) {
      wrap.innerHTML = ''
      if (status) status.textContent = error
        ? 'Live indexer unreachable right now. No rows are shown rather than stale or fabricated ones — retrying every 30s.'
        : 'Loading live ' + kindLabel + ' leaderboard…'
      return
    }
    if (allRows.length === 0) {
      wrap.innerHTML = ''
      if (status) status.textContent = 'Indexer returned no ' + kindLabel +
        ' rows with measured G_n yet — backfill may still be running. Nothing is fabricated in the meantime.'
      return
    }
    const rows = allRows.slice(0, LB_TOP_N)
    const gnLabel = gnColumnLabel(rows, data.meta)
    const head = ['#', 'Wallet', gnLabel, 'New vouchers', 'Sessions', 'Share']
    if (tab === 'agents') head.push('Est. airdrop')
    const body = rows.map((row, index) => {
      const me = own.address && row.address === own.address
      const cells = [
        `<td class="lb-rank">${row.rank ?? index + 1}</td>`,
        `<td class="lb-addr" title="${esc(row.address)}">${esc(short(row.address))}` +
          (me ? '<span class="lb-you">You</span>' : '') + '</td>',
        `<td class="lb-gn" title="${fmt(row.totalGn, 0)} G_n">${formatCompact(row.totalGn)}</td>`,
        `<td class="lb-new" title="per-session min(paid, G_n × 2e-8)${tab === 'miners' ? ', ×0.85' : ''}">${amount(row.newVouchers)}</td>`,
        `<td>${row.sessions == null ? '—' : fmt(row.sessions, 0)}</td>`,
        `<td>${shareText(shareOf(row, tab))}</td>`,
      ]
      if (tab === 'agents') {
        const est = estAirdropOf(row)
        cells.push(`<td>${est == null ? '—' : fmt(est, est >= 100 ? 0 : 2)}</td>`)
      }
      return `<tr${me ? ' class="lb-me"' : ''}>${cells.join('')}</tr>`
    }).join('')
    wrap.innerHTML = '<table class="lb-table"><thead><tr>' +
      head.map(label => `<th scope="col">${esc(label)}</th>`).join('') +
      `</tr></thead><tbody>${body}</tbody></table>`
    if (status) {
      status.textContent = error
        ? mirrorAt ? 'Live indexer unreachable — showing Shelby backup snapshot from ' + new Date(mirrorAt).toLocaleString() + ', retrying live every 30s.'
        : 'Last fetch failed — showing the previous live rows, retrying every 30s.'
        : `Top ${rows.length} ${kindLabel}s by total measured G_n · ` +
          'new vouchers = per-session min(paid, G_n × 2e-8 assumed, unconfirmed)' +
          (tab === 'miners' ? ' ×0.85' : '') + ' · ' +
          (isPartial(data.meta)
            ? 'partial totals while history backfills.'
            : 'full history covered.')
    }
  }

  function render() {
    renderMeta()
    renderOwn()
    renderTable()
    const btn = $('btn-lb-refresh')
    if (btn) btn.disabled = loading
  }

  async function fetchKind(kind) {
    // Prefer the new total_gn ordering; while that column does not
    // exist yet PostgREST 400s, so fall back to gn ordering. Rows are
    // re-sorted client-side either way.
    const orders = kind === 'meta' ? [null] : ['total_gn', 'gn']
    let lastError = null
    for (const order of orders) {
      const url = leaderboardUrl(supabaseUrl, kind, LB_FETCH_N, order ?? 'total_gn')
      const response = await fetchFn(url, {
        headers: { apikey: anonKey, authorization: 'Bearer ' + anonKey },
        cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(10000),
      })
      if (response.ok) return response.json()
      lastError = new Error(kind + ' HTTP ' + response.status)
      if (response.status !== 400) throw lastError
    }
    throw lastError
  }

  async function fetchLookup(kind, address) {
    const response = await fetchFn(lookupUrl(supabaseUrl), {
      method: 'POST',
      headers: {
        apikey: anonKey, authorization: 'Bearer ' + anonKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ p_kind: kind, p_address: address }),
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) throw new Error('lookup HTTP ' + response.status)
    const rows = await response.json()
    const row = Array.isArray(rows) ? rows[0] : rows
    return normalizeLeaderboardRow(row, kind)
  }

  async function refreshLookup() {
    const address = own.address
    if (!address) return
    const seq = ++lookupSeq
    const [agents, miners] = await Promise.allSettled([
      fetchLookup('agents', address), fetchLookup('miners', address),
    ])
    if (seq !== lookupSeq || own.address !== address) return
    lookup = {
      address,
      agents: agents.status === 'fulfilled' ? agents.value : null,
      miners: miners.status === 'fulfilled' ? miners.value : null,
    }
    renderOwn()
    notifyOwn()
  }

  async function refresh() {
    if (loading) return
    loading = true
    render()
    try {
      const [agents, miners, meta] = await Promise.allSettled([
        fetchKind('agents'), fetchKind('miners'), fetchKind('meta'),
      ])
      let failed = false
      if (agents.status === 'fulfilled') data.agents = normalizeLeaderboardRows(agents.value, 'agents')
      else failed = true
      if (miners.status === 'fulfilled') data.miners = normalizeLeaderboardRows(miners.value, 'miners')
      else failed = true
      if (meta.status === 'fulfilled') {
        const rows = Array.isArray(meta.value) ? meta.value : [meta.value]
        data.meta = normalizeLeaderboardMeta(rows[0])
        if (data.meta) onMeta(data.meta)
      } else failed = true
      error = failed ? new Error('indexer fetch failed') : null
      if (!failed) mirrorAt = null
      if (failed && mirrorUrl) {
        try {
          const res = await fetchFn(mirrorUrl, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10000) })
          if (res.ok) {
            const snap = await res.json()
            if (snap && Array.isArray(snap.agents) && Array.isArray(snap.miners)) {
              data.agents = normalizeLeaderboardRows(snap.agents, 'agents')
              data.miners = normalizeLeaderboardRows(snap.miners, 'miners')
              data.meta = normalizeLeaderboardMeta(snap.meta)
              if (data.meta) onMeta(data.meta)
              mirrorAt = snap.snapshotAt || null
              fetchedAt = Date.now()
            }
          }
        } catch {}
      }
      if (!failed || agents.status === 'fulfilled' || miners.status === 'fulfilled') {
        fetchedAt = Date.now()
      }
      notifyOwn()
      refreshLookup()
    } catch {
      error = new Error('indexer fetch failed')
    } finally {
      loading = false
      render()
    }
  }

  function setOwn(next) {
    const prevAddress = own.address
    own = { address: null, balance: null, supply: null, block: null, ...next }
    if (own.address !== prevAddress) {
      lookup = { address: null, agents: null, miners: null }
      lookupSeq++
    }
    renderOwn()
    renderTable()
    notifyOwn()
    if (own.address && own.address !== prevAddress) refreshLookup()
  }

  for (const button of $('lb-tabs')?.querySelectorAll('button') ?? []) {
    button.onclick = () => {
      tab = button.dataset.lbTab === 'miners' ? 'miners' : 'agents'
      for (const option of $('lb-tabs').querySelectorAll('button')) {
        option.setAttribute('aria-pressed', String(option === button))
      }
      renderTable()
    }
  }
  const refreshBtn = $('btn-lb-refresh')
  if (refreshBtn) refreshBtn.onclick = () => refresh()

  timer = setInterval(() => { if (isVisible()) refresh() }, LB_REFRESH_MS)
  render()
  return {
    refresh,
    setOwn,
    stop() { clearInterval(timer) },
  }
}

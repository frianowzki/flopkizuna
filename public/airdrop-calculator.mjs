// Airdrop estimate + unlock simulation from the community summary
// (@MurphyBTC, 2026-12-20). Tentative rules, not confirmed by FLOP.
//
// Corrected 2026-12-21: share is based on NEW vouchers only —
// your new vouchers = per-session sum of min(paid, gn x 2e-8), divided
// by the total NEW Agent vouchers from the indexer. The old legacy
// voucher balance and its ~113.5M supply are never the denominator.
// Estimate = share x pool (default 1.2B); it starts locked, at most
// 1/4 can be freed, freeing takes AI spend of 3x the freed amount.

import { parseVoucherInput } from './voucher-calculator.mjs'

export const DEFAULT_AIRDROP_POOL = 1200000000

const invalid = {
  sharePct: null, estimate: null, locked: null, maxFree: null,
  spendToUnlockMax: null, unlocked: null, remainingLocked: null,
}

// vouchers/supply here are NEW vouchers / total NEW vouchers.
export function airdropEstimate({ vouchers, supply, pool, aiSpend } = {}) {
  if (!Number.isFinite(vouchers) || !Number.isFinite(supply) ||
      supply <= 0 || vouchers < 0 || vouchers > supply) {
    return { ...invalid }
  }
  const sharePct = vouchers / supply * 100
  if (!Number.isFinite(pool) || pool <= 0) return { ...invalid, sharePct }
  const estimate = vouchers / supply * pool
  const maxFree = estimate / 4
  const spendValid = Number.isFinite(aiSpend) && aiSpend >= 0
  const unlocked = spendValid ? Math.min(aiSpend / 3, maxFree) : null
  return {
    sharePct,
    estimate,
    locked: estimate,
    maxFree,
    spendToUnlockMax: 3 * maxFree,
    unlocked,
    remainingLocked: unlocked == null ? null : estimate - unlocked,
  }
}

export function installAirdropCalculator({ fmt, short, refresh = () => {} }) {
  const $ = id => document.getElementById(id)
  let manual = {}
  let address = null
  // Live NEW-voucher values from the indexer leaderboard.
  let live = { balance: null, supply: null, block: null, totalGn: null, partial: true }
  let metaTotal = null
  let metaPartial = true

  function liveSupply() {
    if (live.supply > 0) return { value: live.supply, source: 'indexer' }
    if (metaTotal > 0) return { value: metaTotal, source: 'indexer' }
    return { value: null, source: null }
  }

  function amount(field, liveValue) {
    const input = $('airdrop-' + field)
    const entry = manual[field]
    const text = entry ?? (liveValue == null ? '' : fmt(liveValue, 18))
    if (input.value !== text) input.value = text
    return entry == null ? liveValue : parseVoucherInput(entry)
  }

  function result(value, places) {
    if (value == null) return '—'
    if (value > 0 && value < 10 ** -places) return '<' + fmt(10 ** -places, places)
    return fmt(value, places)
  }

  function flop(value) {
    return value == null ? '—' : result(value, value >= 100 ? 2 : value >= 1 ? 4 : 6) + ' FLOP'
  }

  function render() {
    const supplyLive = liveSupply()
    const vouchers = amount('vouchers', live.balance)
    const supply = amount('supply', supplyLive.value)
    const pool = amount('pool', DEFAULT_AIRDROP_POOL)
    const spendEntry = manual.spend
    const spendInput = $('airdrop-spend')
    if (spendEntry != null && spendInput.value !== spendEntry) spendInput.value = spendEntry
    const aiSpend = spendEntry == null || spendEntry.trim() === ''
      ? 0
      : parseVoucherInput(spendEntry)

    const out = airdropEstimate({ vouchers, supply, pool, aiSpend })
    $('airdrop-estimate').textContent = flop(out.estimate)
    $('airdrop-share').textContent = out.sharePct == null ? '—' : result(out.sharePct, 7) + '%'
    $('airdrop-locked').textContent = flop(out.locked)
    $('airdrop-maxfree').textContent = flop(out.maxFree)
    $('airdrop-spend-needed').textContent = flop(out.spendToUnlockMax)
    $('airdrop-unlocked').textContent = flop(out.unlocked)
    $('airdrop-remaining').textContent = flop(out.remainingLocked)

    const tooMany = supply > 0 && vouchers > supply
    const badVouchers = tooMany || (manual.vouchers != null && vouchers == null)
    const badSupply = supply === 0 || (manual.supply != null && supply == null)
    const badPool = manual.pool != null && !(pool > 0)
    const badSpend = aiSpend == null
    $('airdrop-vouchers').setAttribute('aria-invalid', String(badVouchers))
    $('airdrop-supply').setAttribute('aria-invalid', String(badSupply))
    $('airdrop-pool').setAttribute('aria-invalid', String(badPool))
    $('airdrop-spend').setAttribute('aria-invalid', String(badSpend))

    const partial = live.partial || metaPartial
    $('airdrop-vouchers-src').textContent = tooMany ? 'New vouchers exceed the total new vouchers.'
      : badVouchers ? 'Enter zero or a positive amount.'
      : manual.vouchers != null ? 'Custom new vouchers · ' + fmt(vouchers, 18)
      : !address ? 'Select a wallet or enter your new vouchers.'
      : live.balance != null
        ? 'Your new vouchers (per-session min(paid, G_n × 2e-8)) · ' + short(address) +
          (partial ? ' · partial while backfill runs' : '')
        : 'Waiting for measured G_n from the indexer…'
    $('airdrop-supply-src').textContent = badSupply ? 'Total must be greater than zero.'
      : manual.supply != null ? 'Custom total · ' + fmt(supply, 18)
      : supplyLive.source === 'indexer'
        ? 'Total new Agent vouchers · indexer' + (partial ? ' · partial, backfill in progress' : '')
        : 'Waiting for total new vouchers from the indexer…'
    $('airdrop-pool-src').textContent = badPool ? 'Enter a positive pool size.'
      : manual.pool != null ? 'Custom pool · ' + fmt(pool, 18) + ' FLOP'
      : 'Default pool 1.2B · community summary, tentative'
    $('airdrop-spend-src').textContent = badSpend ? 'Enter zero or a positive AI spend.'
      : 'Unlocked = min(spend ÷ 3, max free). Empty counts as 0.'
    $('btn-airdrop-reset').disabled = !address && manual.vouchers == null && manual.supply == null
  }

  function reset(wallet) {
    if (wallet !== address) manual = {}
    address = wallet
    live = { balance: null, supply: null, block: null, totalGn: null, partial: true }
    render()
  }

  // next.balance = own NEW vouchers, next.supply = total NEW vouchers.
  function setLive(next) {
    live = next
      ? { balance: null, supply: null, block: null, totalGn: null, partial: true, ...next }
      : { balance: null, supply: null, block: null, totalGn: null, partial: true }
    render()
  }

  // From leaderboard onOwn: own Agent row + meta.
  function setOwnNew({ agent, meta } = {}) {
    live = {
      ...live,
      balance: agent?.newVouchers ?? null,
      totalGn: agent?.totalGn ?? null,
      supply: meta?.agentNewVouchers ?? live.supply,
      partial: meta ? meta.isPartial !== false : live.partial,
    }
    if (meta) setMeta(meta, false)
    render()
  }

  function setMeta(meta, rerender = true) {
    metaTotal = Number.isFinite(meta?.agentNewVouchers) && meta.agentNewVouchers > 0
      ? meta.agentNewVouchers : null
    metaPartial = meta ? meta.isPartial !== false : true
    if (rerender) render()
  }

  // Legacy name kept for wiring compat; value must be total NEW vouchers.
  function setMetaSupply(value) {
    metaTotal = Number.isFinite(value) && value > 0 ? value : null
    render()
  }

  for (const field of ['vouchers', 'supply', 'pool', 'spend']) {
    $('airdrop-' + field).oninput = event => {
      manual[field] = event.target.value
      render()
    }
  }
  $('btn-airdrop-reset').onclick = () => {
    delete manual.vouchers
    delete manual.supply
    delete manual.pool
    render()
    refresh()
  }
  render()
  return { reset, setLive, setMetaSupply, setMeta, setOwnNew }
}

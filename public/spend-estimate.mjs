import { promptTokenEstimate } from './runner/protocol.mjs'

// Agent vouchers = min(escrow, G_n x fixed price), only from faucet-claimed
// FLOP spent on settled inference. The fixed price is a community figure,
// assumed here and NOT confirmed by FLOP. It is not spent FLOP 1:1.
export const VOUCHER_PRICE = 2e-8
export const GN_PER_VOUCHER = 1 / VOUCHER_PRICE // 50,000,000 G_n


function positive(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

// Use one model's metering fields at the same block. Market prices are
// denominated in atoms and are pinned by the chain when a channel opens.
export async function modelMeter(api, hash) {
  if (!hash) return null
  const head = await api.rpc.chain.getHeader()
  const { query, consts } = await api.at(head.hash)
  const [model, market] = await Promise.all([
    query.modelRegistry.models(hash),
    query.modelRegistry.marketStates(hash),
  ])
  const info = model.toJSON()
  const state = market.toJSON()
  if (!info || info.status?.toLowerCase() !== 'verified') return null
  return {
    block: head.number.toNumber(),
    perToken: positive(info.gflopsPerToken),
    perGn: positive(state?.epochPricePerGflop) / 1e18 || null,
    base: Number(consts.computeChannel.basePerTurn.toString()) / 1e18,
  }
}

// Follow-ups resend the complete conversation, including prior answers.
// Only the first user prompt can have a real gateway quote before inference.
function estimateConversation(draft, quote, meter, count) {
  const turns = []
  let history = 0
  let maxHistory = 0
  let maxOutputTotal = 0
  let maxGnTotal = 0
  let maxCostTotal = 0
  let maxIncomplete = false
  for (const prompt of [draft.prompt, ...draft.followUps]) {
    const first = turns.length === 0
    const baseIn = (first && positive(quote?.estimated_input_tokens)) || promptTokenEstimate(prompt)
    const input = history + baseIn + 8
    const output = first ? Math.min(draft.tokens, positive(quote?.estimated_output_tokens) ?? draft.tokens) : draft.tokens
    const gn = meter?.perToken ? (input + output) * meter.perToken : null
    const computeOnly = gn && meter?.perGn ? gn * meter.perGn : null
    const turnBase = meter?.base || 0
    const cost = computeOnly != null ? computeOnly + turnBase : null
    turns.push({ input, output, gn, computeOnly, baseFee: turnBase, cost })
    history = input + output + 8

    const mIn = maxHistory + baseIn + 8
    const mOut = draft.tokens
    maxOutputTotal += mOut
    const mGn = meter?.perToken ? (mIn + mOut) * meter.perToken : null
    const mCost = mGn && meter?.perGn ? mGn * meter.perGn + turnBase : null
    if (mGn == null || mCost == null) maxIncomplete = true
    else { maxGnTotal += mGn; maxCostTotal += mCost }
    maxHistory = mIn + mOut + 8
  }
  function total(key) {
    return turns.some(turn => turn[key] == null) ? null : turns.reduce((sum, turn) => sum + turn[key], 0)
  }
  const cost = total('cost')
  const gnTotal = total('gn')
  const credit = gnTotal == null ? null : Math.min(draft.escrow, gnTotal * VOUCHER_PRICE)
  const baseFee = meter?.base ? meter.base * turns.length : 0
  const computeOnly = total('computeOnly')
  const maxGn = maxIncomplete ? null : maxGnTotal
  const maxCost = maxIncomplete ? null : maxCostTotal
  const maxCredit = maxGn == null ? null : Math.min(draft.escrow, maxGn * VOUCHER_PRICE)
  return {
    turns, cost, credit, input: total('input'), output: total('output'), gn: gnTotal,
    voucherPrice: VOUCHER_PRICE, gnNeeded: draft.escrow * GN_PER_VOUCHER,
    totalCredit: credit == null ? null : credit * count, atMax: true,
    baseFee, computeOnly,
    maxOutput: maxOutputTotal, maxGn, maxCost, maxCredit,
    maxTotalCredit: maxCredit == null ? null : maxCredit * count,
    escrowCapped: cost != null && cost > draft.escrow,
    escrowUnused: credit == null ? null : Math.max(0, draft.escrow - credit),
    price: meter?.perGn, block: meter?.block, miners: quote?.available_miners ?? null,
  }
}

// Pick a feasible per-turn cap, then the least escrow covering that
// conversation and a matching offer. The VM rechecks both before opening.
export function autoSpendValues(draft, limit, offers, meter, ceiling) {
  const maxEscrow = draft.autoEscrow ? ceiling : Math.min(ceiling, draft.escrow)
  const viable = offers.filter(offer => offer.floor <= maxEscrow && offer.limit > 0)
  const skip = draft.skipTopOffer && !draft.miner
  const capacities = new Map()
  for (const { address, limit } of viable) {
    capacities.set(address, Math.max(limit, capacities.get(address) ?? 0))
  }
  const capacity = [...capacities.values()].sort((a, b) => b - a)[skip ? 1 : 0] ?? limit
  let tokens = draft.autoTokens ? Math.min(limit, capacity) : draft.tokens
  const compute = tokens => {
    const estimate = estimateSpend({ ...draft, tokens }, null, meter)
    if (!estimate.turns || !draft.contextLength || estimate.cost == null) return estimate.cost
    const last = estimate.turns.at(-1)
    const extraInput = Math.max(0, draft.contextLength - last.input)
    return estimate.cost + extraInput * meter.perToken * meter.perGn
  }
  if (draft.autoTokens && meter && compute(tokens) > maxEscrow) {
    let low = 0
    let high = tokens
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (compute(middle) > maxEscrow) high = middle - 1
      else low = middle
    }
    tokens = low
  }
  const matching = viable.filter(offer => offer.limit >= tokens)
  const floors = new Map()
  for (const { address, floor } of matching) {
    floors.set(address, Math.min(floor, floors.get(address) ?? Infinity))
  }
  const floor = [...floors.values()].sort((a, b) => a - b)[skip ? 1 : 0] ?? null
  const cost = compute(tokens)
  const target = Math.max(floor ?? 0.5, cost ?? 0.5, 0.000001)
  const escrow = draft.autoEscrow ? Math.min(ceiling, Math.ceil(target * 1e6) / 1e6) : draft.escrow
  return { tokens, escrow, floor }
}

// The count field repeats whole sessions only in the estimator.
export function estimateSpend(draft, quote, meter, count = 1) {
  if (quote?.model && quote.model !== draft.model) quote = null
  if (draft.followUps?.length) return estimateConversation(draft, quote, meter, count)
  const input = positive(quote?.estimated_input_tokens) ?? promptTokenEstimate(draft.prompt)
  const output = Math.min(draft.tokens, positive(quote?.estimated_output_tokens) ?? draft.tokens)
  const gn = positive(quote?.estimated_gflops) ??
    (meter?.perToken ? (input + output) * meter.perToken : null)
  const baseFee = meter?.base || 0
  const computeOnly = gn && meter?.perGn ? gn * meter.perGn : null
  const metered = computeOnly != null ? computeOnly + baseFee : null
  const cost = metered ?? positive(quote?.estimated_cost_flop)
  const credit = gn == null ? null : Math.min(draft.escrow, gn * VOUCHER_PRICE)

  const maxOutput = draft.tokens
  const maxGn = meter?.perToken ? (input + maxOutput) * meter.perToken : gn
  const maxCost = maxGn && meter?.perGn ? maxGn * meter.perGn + baseFee : cost
  const maxCredit = maxGn == null ? null : Math.min(draft.escrow, maxGn * VOUCHER_PRICE)
  return {
    input, output, gn, cost, credit,
    voucherPrice: VOUCHER_PRICE, gnNeeded: draft.escrow * GN_PER_VOUCHER,
    totalCredit: credit == null ? null : credit * count,
    atMax: !positive(quote?.estimated_output_tokens),
    baseFee, computeOnly,
    maxOutput, maxGn, maxCost, maxCredit,
    maxTotalCredit: maxCredit == null ? null : maxCredit * count,
    escrowCapped: cost != null && cost > draft.escrow,
    escrowUnused: credit == null ? null : Math.max(0, draft.escrow - credit),
    price: metered ? meter.perGn : null,
    block: metered ? meter.block : null,
    miners: quote?.available_miners ?? null,
  }
}

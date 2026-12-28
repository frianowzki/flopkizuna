const decimal = new Intl.NumberFormat().formatToParts(1.1).find(part => part.type === 'decimal').value

// Accept pasted Indonesian and English amounts. For a single ambiguous
// separator (1.234 or 1,234), follow the browser's decimal convention.
export function parseVoucherInput(text, decimalMark = decimal) {
  let value = text.trim()
  const groups = /^[1-9]\d{0,2}([., \u00a0\u202f])\d{3}(?:\1\d{3})*(?:([.,])\d+)?$/.exec(value)
  if (groups) {
    const [, separator, fraction] = groups
    if (separator === fraction) return null
    if (fraction || separator !== decimalMark || value.indexOf(separator) !== value.lastIndexOf(separator)) {
      value = value.replaceAll(separator, '')
    }
  }
  if (!/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(value)) return null
  const number = Number(value.replace(',', '.'))
  return Number.isFinite(number) ? number : null
}

export function voucherProjection(points, total, pool) {
  if (!Number.isFinite(points) || !Number.isFinite(total) || total <= 0 || points < 0 || points > total) {
    return { share: null, tokens: null }
  }
  const fraction = points / total
  return {
    share: fraction * 100,
    tokens: Number.isFinite(pool) && pool > 0 ? fraction * pool : null,
  }
}

// The draft lists separate cohorts. Only read the Agents allocation in FLOP,
// never the total genesis supply or another column such as the unlock terms.
async function readAgentPool(url) {
  const response = await fetch(url, {
    credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    cache: 'no-store', signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) return null
  const template = document.createElement('template')
  template.innerHTML = await response.text()
  for (const table of template.content.querySelectorAll('table')) {
    const header = table.rows[0]?.cells
    if (header?.[0]?.textContent.trim() !== 'Cohort' ||
        header[1]?.textContent.trim() !== 'Allocation ($FLOP)') continue
    const agents = Array.from(table.rows).find(row => row.cells[0]?.textContent.trim() === 'Agents')
    const cell = agents?.cells[1]?.textContent.trim() || ''
    const match = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\s+\(\d+(?:\.\d+)?%\))?$/.exec(cell)
    const pool = match && Number(match[1].replaceAll(',', ''))
    if (Number.isSafeInteger(pool) && pool > 0) return pool
  }
  return null
}

export function installVoucherCalculator({ fmt, short, refresh }) {
  const $ = id => document.getElementById(id)
  const scopes = $('calc-scope').querySelectorAll('button')
  let scope = 'agent'
  let manual = { agent: {}, all: {} }
  let address, campaign, draftPool = 1200000000 // user formula pool; not confirmed by FLOP
  let loadingPool = false

  // Never parse a formatted chain value back into the calculation.
  function amount(field, live) {
    const input = $('calc-' + field)
    const entry = manual[scope][field]
    const text = entry ?? (live == null ? '' : fmt(live, 18))
    if (input.value !== text) input.value = text
    return entry == null ? live : parseVoucherInput(entry)
  }

  function result(value, places) {
    if (value == null) return '—'
    if (value > 0 && value < 10 ** -places) return '<' + fmt(10 ** -places, places)
    return fmt(value, places)
  }

  function render() {
    const agent = scope === 'agent'
    const edits = manual[scope]
    const points = amount('points', agent ? campaign?.rows[0].balance : campaign?.total)
    const total = amount('total', agent ? campaign?.rows[0].supply : campaign?.supply)
    const pool = amount('pool', agent ? draftPool : null)
    const { share, tokens } = voucherProjection(points, total, pool)
    $('calc-share').textContent = share == null ? '—' : result(share, 7) + '%'
    $('calc-tokens').textContent = result(tokens, tokens >= 100 ? 2 : tokens >= 1 ? 4 : 6)

    const waiting = campaign === null ? 'Chain unavailable. Enter a value or refresh.' : 'Reading chain…'
    const tooMany = total > 0 && points > total
    const badPoints = tooMany || (edits.points != null && points == null)
    const badTotal = total === 0 || (edits.total != null && total == null)
    const badPool = edits.pool != null && !(pool > 0)
    $('calc-points').setAttribute('aria-invalid', String(badPoints))
    $('calc-total').setAttribute('aria-invalid', String(badTotal))
    $('calc-pool').setAttribute('aria-invalid', String(badPool))
    $('calc-points-src').textContent = tooMany ? 'Balance exceeds network supply.'
      : badPoints ? 'Enter zero or a positive balance.'
      : edits.points != null ? 'Custom balance · ' + fmt(points, 18)
      : !address ? 'Select a wallet or enter a balance.'
      : campaign ? short(address) : waiting
    $('calc-total-src').textContent = badTotal ? 'Supply must be greater than zero.'
      : edits.total != null ? 'Custom supply · ' + fmt(total, 18)
      : campaign ? 'Finalized · #' + fmt(campaign.block, 0) : waiting
    $('calc-pool-note').textContent = badPool ? 'Enter a positive pool size.'
      : edits.pool != null ? 'Custom pool · ' + fmt(pool, 18) + ' FLOP'
      : !agent ? 'Custom simulation across all three voucher types.'
      : loadingPool ? 'Loading agent allocation…'
      : draftPool ? 'Pool 1.2B (user formula, not confirmed by FLOP)' : 'Default pool unavailable. Enter a pool or retry.'
    const resetPool = $('btn-calc-pool')
    resetPool.hidden = !agent || loadingPool || (edits.pool == null && !!draftPool)
    resetPool.textContent = draftPool ? 'Use default pool' : 'Retry pool'
    $('btn-calc-mine').disabled = !address
  }

  async function refreshPool() {
    if (loadingPool) return
    loadingPool = true
    if (draftPool == null) render()
    const next = await readAgentPool('https://flop.finance/airdrop/').catch(() => null)
    if (next != null || draftPool == null) draftPool = next
    loadingPool = false
    render()
  }

  function reset(wallet) {
    if (wallet !== address) manual = { agent: {}, all: {} }
    address = wallet
    campaign = undefined
    render()
  }

  function setCampaign(data) {
    campaign = data
    render()
  }

  for (const field of ['points', 'total', 'pool']) {
    $('calc-' + field).oninput = event => {
      manual[scope][field] = event.target.value
      render()
    }
  }
  for (const button of scopes) {
    button.onclick = () => {
      scope = button.dataset.scope
      for (const option of scopes) option.setAttribute('aria-pressed', String(option === button))
      render()
    }
  }
  $('btn-calc-refresh').onclick = () => {
    delete manual[scope].total
    render()
    refresh()
  }
  $('btn-calc-mine').onclick = () => {
    delete manual[scope].points
    render()
    if (!campaign) refresh()
  }
  $('btn-calc-pool').onclick = () => {
    if (!draftPool) return refreshPool()
    delete manual.agent.pool
    render()
  }
  return { reset, setCampaign, refreshPool }
}

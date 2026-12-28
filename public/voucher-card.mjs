const scale = 10n ** 18n

export function voucherValue(units) {
  if (units == null) return null
  return Number(units / scale) + Number(units % scale) / Number(scale)
}

// A block can settle several channels and issue several kinds of voucher.
// Match only a unique settlement and mint in the same extrinsic.
export function voucherSessions(channels, vouchers, address) {
  if (!address || vouchers?.address !== address) return []
  const events = new Map()
  const sessions = new Map()
  const ambiguous = new Set()
  const seen = new Set()
  function eventKey(event) {
    if (event.blockNumber == null || event.extrinsicIndex == null) return null
    return event.blockNumber + ':' + event.extrinsicIndex
  }
  for (const mint of vouchers.recent || []) {
    if (mint?.source !== 'Agent' || (mint.address && mint.address !== address)) continue
    const key = eventKey(mint)
    if (!key || !/^\d{1,48}$/.test(mint.units)) continue
    if (events.has(key)) ambiguous.add(key)
    events.set(key, Number(mint.units) / Number(scale))
  }
  for (const row of channels) {
    if (row?.agent !== address || row.status !== 'settled' || !row.settlement || !row.channelId) continue
    if (sessions.has(row.channelId)) continue
    const key = eventKey(row.settlement)
    if (seen.has(key)) ambiguous.add(key)
    seen.add(key)
    sessions.set(row.channelId, row)
  }
  return [...sessions.values()].map(row => {
    const key = eventKey(row.settlement)
    const gn = row.aggregateGn ?? row.settlement.aggregateGn
    return {
      ...(/^0x[0-9a-f]{64}$/i.test(row.modelHash) ? { modelHash: row.modelHash.toLowerCase() } : {}),
      openedAt: Number(row.openedAt) || null,
      escrow: Number(row.escrow) / Number(scale),
      gn: gn == null ? null : Number(gn),
      minted: ambiguous.has(key) ? null : events.get(key) ?? null,
    }
  }).sort((a, b) => b.openedAt - a.openedAt)
}

export function earnedVouchers(data, address) {
  if (!address || data?.address !== address || !Array.isArray(data.streams)) return null
  let units = 0n
  let mints = 0
  for (const stream of data.streams) {
    if (!/^\d{1,48}$/.test(stream?.totalUnits) || !Number.isSafeInteger(stream.mints) || stream.mints < 0) return null
    units += BigInt(stream.totalUnits)
    mints += stream.mints
  }
  // Add atom counts first, including tiny mints from different instruments.
  const amount = voucherValue(units)
  return { address, amount, mints, block: data.finalizedBlock, earned: true }
}

export function voucherAmount(amount) {
  if (amount > 0 && amount < 0.0001) return '<0.0001'
  return amount.toLocaleString('en-US', { maximumFractionDigits: 4 })
}

async function artwork(name) {
  const image = new Image()
  image.src = '/assets/' + name
  await image.decode()
  return image
}

export async function voucherImage(snapshot) {
  const [logo, infinity] = await Promise.all([
    artwork('flooping.png'), artwork('infinity.webp'),
    document.fonts.load('600 144px "DM Sans"'),
    document.fonts.load('600 50px "Bricolage Grotesque"'),
  ])
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = 1350
  const ctx = canvas.getContext('2d')
  const white = '#f3f6eb'
  const soft = '#b7c0a6'
  const lime = '#b7dc3f'
  const gradient = ctx.createRadialGradient(820, 350, 16, 820, 350, 960)
  gradient.addColorStop(0, '#35441b')
  gradient.addColorStop(1, '#0c0e0a')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.save()
  ctx.globalCompositeOperation = 'screen'
  ctx.drawImage(infinity, 38, 129, 1040, 622)
  ctx.filter = 'hue-rotate(-120deg) saturate(1.8) brightness(1.3)'
  ctx.drawImage(logo, 76, 73, 252, 72)
  ctx.restore()

  function label(text, x, y, font, color, maxWidth = 924) {
    ctx.font = font
    ctx.fillStyle = color
    ctx.fillText(text, x, y, maxWidth)
  }
  ctx.textAlign = 'right'
  label('FLOP Testnet', 1000, 120, '600 32px "DM Sans"', white)
  ctx.textAlign = 'left'
  label(snapshot.earned ? 'Vouchers earned' : 'Voucher balance', 76, 766,
    '600 54px "Bricolage Grotesque"', lime)
  label(voucherAmount(snapshot.amount), 66, 924, '600 158px "DM Sans"', white)
  const detail = snapshot.earned
    ? snapshot.mints.toLocaleString('en-US') + (snapshot.mints === 1 ? ' mint' : ' mints') + '  ·  Flopscan'
    : 'On-chain balance'
  label(detail, 78, 1004, '500 34px "DM Sans"', soft)
  if (snapshot.block != null) {
    ctx.textAlign = 'right'
    label('Block #' + snapshot.block.toLocaleString('en-US'), 1000, 1004, '500 34px "DM Sans"', soft, 410)
    ctx.textAlign = 'left'
  }
  ctx.fillStyle = '#3a412f'
  ctx.fillRect(78, 1070, 924, 2)
  label('Wallet address', 78, 1158, '500 32px "DM Sans"', soft)
  label(snapshot.address, 78, 1236, '32px monospace', white)
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('PNG unavailable')
  return new File([blob], 'flooping-' + snapshot.address.slice(-8) + '.png', { type: 'image/png' })
}

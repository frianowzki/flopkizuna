import { channelStateName } from './runner/protocol.mjs'

const validId = /^0x[0-9a-f]{64}$/i
const lockedStates = new Set(['open', 'pendingAck', 'settling'])

// Flopscan supplies IDs for discovery only. On later passes, stop when we
// reach a channel already found during a completed pass.
async function indexedChannels(address, page, previous, current) {
  const ids = new Set()
  for (let offset = 0; current(); offset += 50) {
    const result = await page(address, offset)
    if (!Array.isArray(result?.data)) throw new Error('Channel index unavailable')
    let overlap = false
    for (const row of result.data) {
      if (row?.agent !== address || !validId.test(row.channelId)) continue
      const id = row.channelId.toLowerCase()
      ids.add(id)
      if (previous.has(id)) overlap = true
    }
    if (!result.pagination?.hasMore || overlap) break
    if (!result.data.length || offset >= 1000000) throw new Error('Incomplete channel index')
  }
  return ids
}

function channelSummary(channels) {
  const sessions = Array.from(channels, ([id, ch]) => ({ id, ch }))
  sessions.sort((a, b) => Number(b.ch.openedAt) - Number(a.ch.openedAt))
  const locked = sessions.filter(({ ch }) => lockedStates.has(channelStateName(ch)))
  const atoms = locked.reduce((sum, { ch }) => sum + BigInt(ch.escrow), 0n)
  return { sessions, locked, total: Number(atoms) / 1e18 }
}

async function collectOpenings(at, address, ids) {
  for (const { event } of await at.query.system.events()) {
    if (event.section !== 'computeChannel' ||
        (event.method !== 'ChannelOpened' && event.method !== 'ForceOpenRequested')) continue
    const [channel, agent] = event.data
    if (agent.toString() === address) ids.add(channel.toHex().toLowerCase())
  }
}

// The HTTPS fallback polls every five seconds. Catch openings between polls
// without replaying a long background pause. The index backfills older gaps.
async function walletBlock(api, header, address, ids, channels, current, previous) {
  const at = await api.at(header.hash)
  const block = header.number.toNumber()
  const missed = []
  for (let n = Math.max(previous + 1, block - 5); n < block && current(); n++) {
    missed.push(api.rpc.chain.getBlockHash(n).then(hash => api.at(hash))
      .then(snapshot => collectOpenings(snapshot, address, ids)))
  }
  // Some RPC nodes prune past events. Always read current storage at this head.
  await Promise.all([collectOpenings(at, address, ids), Promise.allSettled(missed)])
  const pending = [...ids]
  const next = new Map(channels)
  for (let i = 0; i < pending.length && current(); i += 200) {
    const batch = pending.slice(i, i + 200)
    const values = await at.query.computeChannel.channels.multi(batch)
    if (values.length !== batch.length) throw new Error('Incomplete channel response')
    values.forEach((option, index) => {
      const id = batch[index]
      const channel = option.isSome ? option.unwrap() : null
      const ch = channel?.toJSON()
      if (ch?.agent !== address) next.delete(id)
      else next.set(id, { ...ch, escrow: channel.escrow.toString() })
    })
  }
  return next
}

// One feed owns one address and one RPC connection. Discovery can be slow,
// so a pending index request never delays updates for already open channels.
export function watchChannels({ api, address, page, publish, subscribe, visible }) {
  let channels = new Map()
  const indexed = new Set()
  const known = new Set()
  let last, subscription, indexing, running, queued
  let stopped = false
  let complete = false
  let indexFailed = false
  let nextIndex = 0
  const current = () => !stopped

  function discover() {
    if (indexing || Date.now() < nextIndex) return
    indexing = indexedChannels(address, page, indexed, current).then(ids => {
      for (const id of ids) indexed.add(id)
      complete = true
      indexFailed = false
    }).catch(() => {
      indexFailed = true
    }).finally(() => {
      indexing = null
      nextIndex = Date.now() + 30000
      if (current()) refresh()
    })
  }

  async function drain() {
    while (queued && current() && visible()) {
      const request = queued
      queued = null
      try {
        const header = request.header || await api.rpc.chain.getHeader()
        const block = header.number.toNumber()
        if (last && block < last.block) continue
        const fork = last && ((block === last.block && String(header.hash) !== last.hash) ||
          (block === last.block + 1 && String(header.parentHash) !== last.hash))
        const ids = new Set([...known, ...indexed, ...channels.keys()])
        for (const [id, ch] of channels) {
          if (!fork && channelStateName(ch) === 'closed') ids.delete(id)
        }
        const discovery = { complete, indexFailed }
        const next = await walletBlock(api, header, address, ids, channels, current, last?.block ?? block)
        if (!current()) return
        const summary = channelSummary(next)
        channels = next
        last = { block, hash: String(header.hash) }
        publish({ ...summary, block, ...discovery })
      } catch {
        if (current()) publish({ failed: true })
      }
    }
  }

  function refresh(header, extra = [], force = false) {
    if (stopped || !visible()) return
    for (const id of extra) if (validId.test(id)) known.add(id.toLowerCase())
    if (force) nextIndex = 0
    discover()
    if (header && last?.hash === String(header.hash) && !extra.length) return running
    queued = { header: header || queued?.header }
    if (!running) running = drain().finally(() => {
      running = null
      if (queued && current() && visible()) refresh(queued.header)
    })
    return running
  }

  if (subscribe) {
    api.rpc.chain.subscribeNewHeads(header => { refresh(header) }).then(unsubscribe => {
      if (stopped) unsubscribe()
      else subscription = unsubscribe
    }).catch(() => {}) // The dashboard's HTTPS-compatible head poll also drives refresh.
  }
  return {
    refresh,
    scanned(ids) {
      complete = true
      return refresh(null, ids)
    },
    stop() {
      stopped = true
      subscription?.()
    },
  }
}

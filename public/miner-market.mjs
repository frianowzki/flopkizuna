// Read all displayed metrics against the same block. ActiveReservationCount
// is keyed by agent, so it cannot be used as a network-wide total.
export async function readMinerPage(at, entriesPage, { search, start, pageSize }) {
  const { minerStaking, computeChannel } = at.query
  const listing = async storage => {
    if (!storage) return []
    const entries = await entriesPage(storage, 50, null)
    return entries.map(([key, value]) => ({ key: key.args.join(' · '), o: value.toJSON() }))
  }
  const page = async () => {
    if (!search) return entriesPage(minerStaking.miners, pageSize, start)
    const miner = await minerStaking.miners(search)
    return miner.isNone ? [] : [[{ args: [search] }, miner]]
  }
  const [totals, entries, listings, funded] = await Promise.all([
    at.queryMulti([minerStaking.totalMiners, minerStaking.totalStake, computeChannel.totalEscrowReserved]),
    page(),
    listing(computeChannel.forwardListings).catch(() => null),
    listing(computeChannel.fundedForwardOffers).catch(() => null),
  ])
  const addresses = entries.map(([key]) => String(key.args[0]))
  const busy = addresses.length ? await minerStaking.minerBusyCount.multi(addresses) : []
  const rows = entries.map(([, value], index) => {
    const miner = value.toJSON()
    return {
      addr: addresses[index],
      active: miner.isActive === true,
      registered: miner.registeredAt,
      stake: BigInt(miner.selfStake) + BigInt(miner.delegatedStake),
      busy: Number(busy[index].toString()),
    }
  })
  return {
    rows, listings, funded, totals,
    nextKey: !search && entries.length === pageSize ? entries.at(-1)[0] : null,
  }
}

function identityText(value) {
  const raw = value?.raw ?? value?.Raw ?? value
  if (typeof raw !== 'string') return ''
  const name = /^0x(?:[a-f\d]{2})+$/i.test(raw)
    ? new TextDecoder().decode(Uint8Array.from(raw.slice(2).match(/../g), pair => parseInt(pair, 16)))
    : raw
  return name.replace(/[\p{Cc}\p{Cf}\uFFFD]/gu, '').trim().slice(0, 64)
}

// X handles in identityOf are self-reported, never inferred from an endpoint.
export function minerIdentity(username, registration) {
  const info = (Array.isArray(registration) ? registration[0] : registration)?.info
  const display = identityText(info?.display) || identityText(username)
  const handle = identityText(info?.twitter).replace(/^@/, '')
  const twitter = /^[a-z\d_]{1,15}$/i.test(handle) ? '@' + handle : ''
  return [...new Set([display, twitter].filter(Boolean))].join(' · ')
}

export async function readMinerIdentities(at, addresses) {
  const ids = [...new Set(addresses)]
  const identity = at.query.identity
  if (!ids.length || !identity) return new Map()
  const [usernames, registrations] = await Promise.all([
    identity.usernameOf?.multi(ids).catch(() => []),
    identity.identityOf?.multi(ids).catch(() => []),
  ])
  return new Map(ids.map((address, i) =>
    [address, minerIdentity(usernames?.[i]?.toJSON(), registrations?.[i]?.toJSON())]))
}

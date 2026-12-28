export const VM_WAKE_URL = '/api/wake'

// Generate a separate credential for each explicitly approved VM copy.
// The password used to import or unlock a wallet stays on the device.
export function createVmCopy(wallet) {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const keystorePassword = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return { keystoreJson: vmProvisionKeystore(wallet, keystorePassword), keystorePassword }
}

// An imported export can have a different password from the VM copy.
export function vmProvisionKeystore(wallet, password) {
  if (!password || !wallet?.pair || wallet.pair.isLocked) throw new Error('Unlock the active wallet first.')
  const copy = wallet.pair.toJson(password)
  if (copy.address !== wallet.address || !copy.encoded || !copy.encoding?.type?.includes('xsalsa20-poly1305')) {
    throw new Error('Check the encrypted wallet copy.')
  }
  return JSON.stringify(copy)
}

// Only the linked VM can open the replacement copy. Its existing password
// never leaves the box, even when the owner no longer remembers it.
export async function createRepairCopy(wallet, repairKey) {
  const publicKey = await crypto.subtle.importKey(
    'spki', Uint8Array.from(atob(repairKey), c => c.charCodeAt(0)),
    { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']
  )
  const { keystoreJson, keystorePassword } = createVmCopy(wallet)
  const wrapped = await crypto.subtle.encrypt(
    'RSA-OAEP', publicKey, new TextEncoder().encode(keystorePassword)
  )
  return { keystoreJson, wrappedPassword: btoa(String.fromCharCode(...new Uint8Array(wrapped))) }
}

// Never retry a POST here. A lost response can follow a successful install.
export async function postInstabox(body) {
  const timeout = { provision: 150000, wake: 90000, repair: 45000 }[body.payload?.action || body.action] || 30000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  let response, data
  try {
    response = await fetch(VM_WAKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'omit', redirect: 'error', cache: 'no-store',
      body: JSON.stringify(body), signal: controller.signal,
    })
    data = await response.json()
  } catch {
    throw new Error('The VM service did not confirm the request. Check the connection before retrying.')
  } finally {
    clearTimeout(timer)
  }
  if (!data || typeof data !== 'object') throw new Error('Invalid VM response.')
  if (!response.ok) {
    const error = new Error(data.error || data.message || 'VM service returned HTTP ' + response.status)
    error.status = response.status
    error.code = data.code
    error.retryAfterSeconds = data.retryAfterSeconds
    throw error
  }
  if (response.status === 202) return { ...data, __waking: true }
  if ('__waking' in data) throw new Error('Invalid VM response.')
  return data
}

// Only an explicit 202 confirms that the server stopped before installation.
// A lost response must go through status recovery, never through this loop.
export async function continueStartup(send, waitForBox) {
  let machineId = ''
  let continuation
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await send(machineId, continuation)
    if (machineId && result.machineId != null && result.machineId !== machineId) {
      throw new Error('The selected box changed.')
    }
    if (!result.__waking || attempt === 2) return result
    if (typeof result.machineId !== 'string' || !result.machineId) throw new Error('The box did not confirm its ID.')
    machineId = result.machineId
    continuation = result.continuation
    await waitForBox(attempt)
  }
}

// Registration precedes npm install. Only a saved link or a heartbeat for
// this signed target confirms that installation reached the VM.
export function provisionResult(wallet, agentId, agents, link) {
  const agent = agents?.find(row => row.wallet_address === wallet && row.agent_id === agentId)
  const saved = link?.saved === true && link.agentId === agentId
  if (!saved && !Number.isFinite(Date.parse(agent?.last_seen))) return null
  return { agentId, machineName: agent?.name || (saved ? link.machineName : null), wakeSaved: saved }
}

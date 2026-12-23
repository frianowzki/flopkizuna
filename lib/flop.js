// Pure helpers + lazy-loaded Polkadot bits. No top-level @polkadot imports:
// everything heavy is dynamic-imported on first use so static export stays clean.

export const DEC = 10n ** 18n;

export function fmt(p, d = 4) {
  let v;
  try { v = BigInt(p); } catch { return '0'; }
  if (v === 0n) return '0';
  const neg = v < 0n;
  if (neg) v = -v;
  const whole = v / DEC;
  const frac = v % DEC;
  let f = frac.toString().padStart(18, '0').slice(0, d).replace(/0+$/, '');
  const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-' : '') + w + (f ? '.' + f : '');
}

export function fmtNum(p, d = 4) {
  const v = Number(p) / 1e18;
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function toPlanck(str) {
  const s = String(str ?? '').trim().replace(/,/g, '');
  if (!s || !/^\d*\.?\d*$/.test(s)) return 0n;
  const [a, b = ''] = s.split('.');
  const f = (b + '0'.repeat(18)).slice(0, 18);
  return BigInt(a || '0') * DEC + BigInt(f || '0');
}

export function fromPlanckToInput(p, d = 6) {
  const s = (BigInt(p) % DEC).toString().padStart(18, '0').slice(0, d);
  return (BigInt(p) / DEC).toString() + '.' + s;
}

export function short(addr, n = 6) {
  if (!addr) return '';
  if (addr.length <= n * 2 + 2) return addr;
  return addr.slice(0, n) + '…' + addr.slice(-n);
}

export function hexToU8(h) {
  const s = String(h).replace(/^0x/i, '');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}

export function u8ToHex(u) {
  let s = '';
  for (let i = 0; i < u.length; i++) s += u[i].toString(16).padStart(2, '0');
  return '0x' + s;
}

let _kr = null;
async function getKeyring() {
  if (_kr) return _kr;
  const { Keyring } = await import('@polkadot/keyring');
  _kr = new Keyring({ type: 'ed25519' });
  return _kr;
}

export async function pairFromSeed(seedHex) {
  const kr = await getKeyring();
  return kr.addFromSeed(hexToU8(seedHex));
}

export async function deriveAddress(seedHex) {
  const pair = await pairFromSeed(seedHex);
  return pair.address;
}

export async function isValidAddress(addr) {
  try {
    const vc = await import('@polkadot/util-crypto');
    vc.decodeAddress(addr);
    return true;
  } catch {
    return false;
  }
}

export async function generateWallets(n, startIndex = 1) {
  const kr = await getKeyring();
  const out = [];
  const buf = new Uint8Array(32);
  for (let i = 0; i < n; i++) {
    crypto.getRandomValues(buf);
    const pair = kr.addFromSeed(new Uint8Array(buf));
    out.push({
      index: startIndex + i,
      ed25519_seed_hex: u8ToHex(buf),
      ed25519_pubkey_hex: u8ToHex(pair.publicKey),
      flop_ss58_address: pair.address,
    });
  }
  return out;
}

// ── flexible wallet JSON parsing ─────────────────────────
const SEED_KEYS = ['ed25519_seed_hex', 'ed25519Seed', 'ed25519_seed', 'seed_hex', 'seedHex', 'seed', 'secret', 'secretHex', 'secret_hex', 'private_key', 'privateKey', 'flop_seed', 'sk'];
const MNEMONIC_KEYS = ['mnemonic', 'phrase', 'seed_phrase', 'seedPhrase', 'secretPhrase', 'secret_phrase', 'recovery'];
const ADDR_KEYS = ['flop_ss58_address', 'flop_address', 'ss58_address', 'polkadot_address', 'ss58', 'address', 'addr', 'account', 'accountId', 'publicAddress'];
const SKIP_KEYS = new Set(['index', 'id', 'name', 'label', 'did_key', 'sol_address', 'sol_secret_base58', 'evm_address', 'evm_private_key', 'target', 'comment', 'note', 'balance', 'free']);

function pick(obj, keys) {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  // case-insensitive pass
  const lower = {};
  for (const k of Object.keys(obj)) lower[k.toLowerCase()] = obj[k];
  for (const k of keys) {
    const v = lower[k.toLowerCase()];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

function normSeed(v) {
  if (typeof v === 'string') {
    const s = v.trim();
    if (/^0x[0-9a-fA-F]{64}$/.test(s)) return s.toLowerCase();
    if (/^[0-9a-fA-F]{64}$/.test(s)) return '0x' + s.toLowerCase();
    return null;
  }
  if (Array.isArray(v) && v.length === 32) return u8ToHex(Uint8Array.from(v));
  if (v && typeof v === 'object' && Array.isArray(v.data) && v.data.length === 32) return u8ToHex(Uint8Array.from(v.data));
  return null;
}

function looksLikeSs58(s) {
  return typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{46,50}$/.test(s.trim());
}

function entriesFromJson(json) {
  if (Array.isArray(json)) return json;
  if (json && typeof json === 'object') {
    if (Array.isArray(json.wallets)) return json.wallets;
    if (Array.isArray(json.accounts)) return json.accounts;
    if (Array.isArray(json.items)) return json.items;
    if (Array.isArray(json.data)) return json.data;
    // map { address: seed } or { address: { seed } }
    const ks = Object.keys(json);
    if (ks.length && ks.every(looksLikeSs58)) {
      return ks.map(k => (typeof json[k] === 'string'
        ? { address: k, seed: json[k] }
        : { address: k, ...(json[k] || {}) }));
    }
    // single wallet object
    if (pick(json, SEED_KEYS) || pick(json, MNEMONIC_KEYS) || pick(json, ADDR_KEYS)) return [json];
  }
  if (typeof json === 'string') return [json];
  return [];
}

/**
 * Parse one or more JSON texts into normalized entries.
 * Returns { items: [{addr, seed, mnemonic, hasSeed, src}], errors: [] }
 */
export async function parseWalletJson(text, src = 'file') {
  let json;
  try { json = JSON.parse(text); } catch (e) {
    // try NDJSON
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    try { json = lines.map(l => JSON.parse(l)); } catch { return { items: [], errors: [`${src}: invalid JSON`] }; }
  }
  const raw = entriesFromJson(json);
  const items = [];
  const errors = [];
  let missing = 0;
  for (const e of raw) {
    try {
      if (typeof e === 'string') {
        const s = e.trim();
        if (looksLikeSs58(s)) { items.push({ addr: s, seed: null, hasSeed: false, src }); continue; }
        const sd = normSeed(s);
        if (sd) {
          const addr = await deriveAddress(sd);
          items.push({ addr, seed: sd, hasSeed: true, src });
          continue;
        }
        missing++;
        continue;
      }
      if (!e || typeof e !== 'object') { missing++; continue; }
      const seedRaw = pick(e, SEED_KEYS);
      const seed = normSeed(seedRaw);
      const mnemonic = pick(e, MNEMONIC_KEYS);
      let addrRaw = pick(e, ADDR_KEYS);
      let addr = typeof addrRaw === 'string' && looksLikeSs58(addrRaw) ? addrRaw.trim() : null;
      if (!addr && seed) addr = await deriveAddress(seed);
      if (!addr && mnemonic) {
        const kr = await getKeyring();
        try { addr = kr.addFromMnemonic(String(mnemonic)).address; } catch { /* ignore */ }
      }
      if (!addr) { missing++; continue; }
      items.push({
        addr,
        seed: seed || null,
        mnemonic: mnemonic ? String(mnemonic) : null,
        hasSeed: !!(seed || mnemonic),
        src,
      });
    } catch {
      missing++;
    }
  }
  if (missing) errors.push(`${src}: ${missing} entri dilewati (nggak ada alamat/seed valid)`);
  return { items, errors };
}

export function downloadText(name, text, mime = 'application/json') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

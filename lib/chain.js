// Chain access. Everything is dynamic-imported so nothing runs during prerender.
import { hexToU8, pairFromSeed } from './flop';

let S = { api: null, rpc: null, block: 0 };

// settlement voucher asset (unit = 1 voucher, 1e18 base units) — authoritative on-chain number
export const VOUCHER_ASSET = '0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee';


export async function connect(rpc = 'wss://testnet.flop.network', onBlock) {
  if (S.api && S.rpc === rpc && S.api.isConnected) return S.api;
  if (S.api) { try { await S.api.disconnect(); } catch { /* ignore */ } S.api = null; }
  const { ApiPromise, WsProvider } = await import('@polkadot/api');
  const provider = new WsProvider(rpc, 2500);
  const api = await ApiPromise.create({ provider, noInitWarn: true });
  await api.isReady;
  S.api = api; S.rpc = rpc;
  try {
    const h = await api.rpc.chain.getHeader();
    S.block = h.number.toNumber();
  } catch { /* ignore */ }
  if (onBlock) {
    api.rpc.chain.subscribeNewHeads((h) => { S.block = h.number.toNumber(); onBlock(S.block); }).catch(() => {});
  }
  return api;
}

export function currentBlock() { return S.block; }

export async function getConstants() {
  const api = S.api;
  if (!api) throw new Error('not connected');
  const ed = api.consts.balances.existentialDeposit.toBigInt();
  const decimals = api.registry.chainDecimals?.[0] ?? 18;
  return { ed, decimals };
}

export async function fetchAccounts(addrs, onProgress, conc = 4) {
  const api = S.api;
  if (!api) throw new Error('not connected');
  const out = {};
  const B = 500;
  const batches = [];
  for (let i = 0; i < addrs.length; i += B) batches.push(addrs.slice(i, i + B));
  let done = 0;
  const total = addrs.length;
  async function worker() {
    while (batches.length) {
      const b = batches.shift();
      for (let at = 0; at < 4; at++) {
        try {
          const ac = await api.query.system.account.multi(b);
          ac.forEach((a, j) => {
            out[b[j]] = {
              free: a.data.free.toString(),
              reserved: a.data.reserved.toString(),
              nonce: a.nonce.toNumber(),
            };
          });
          break;
        } catch (e) {
          if (at === 3) throw e;
          await new Promise(r => setTimeout(r, 800 + at * 700));
        }
      }
      done += b.length;
      if (onProgress) onProgress(done, total);
    }
  }
  await Promise.all(Array.from({ length: Math.min(conc, batches.length) }, () => worker()));
  return out;
}

export async function fetchVouchers(addrs, onProgress, conc = 4) {
  const api = S.api;
  if (!api) throw new Error('not connected');
  const out = {};
  const B = 400;
  const batches = [];
  for (let i = 0; i < addrs.length; i += B) batches.push(addrs.slice(i, i + B));
  let done = 0;
  const total = addrs.length;
  async function worker() {
    while (batches.length) {
      const b = batches.shift();
      for (let at = 0; at < 4; at++) {
        try {
          const res = await api.query.assets.account.multi(b.map((a) => [VOUCHER_ASSET, a]));
          res.forEach((o, j) => {
            const v = o && o.isSome ? BigInt(o.unwrap().balance.toString()) : 0n;
            if (v > 0n) out[b[j]] = v.toString();
          });
          break;
        } catch (e) {
          if (at === 3) throw e;
          await new Promise((r) => setTimeout(r, 800 + at * 700));
        }
      }
      done += b.length;
      if (onProgress) onProgress(done, total);
    }
  }
  await Promise.all(Array.from({ length: Math.min(conc, batches.length) }, () => worker()));
  return out;
}

export async function estimateFee(from, to, amountPlanck) {
  const api = S.api;
  if (!api) throw new Error('not connected');
  const tx = api.tx.balances.transferKeepAlive(to, amountPlanck.toString());
  const info = await tx.paymentInfo(from);
  return BigInt(info.partialFee.toString());
}

export async function submitTransfer({ seed, mnemonic, to, amountPlanck, nonce, tip }) {
  const api = S.api;
  if (!api) throw new Error('not connected');
  let pair;
  if (seed) pair = await pairFromSeed(seed);
  else if (mnemonic) {
    const { Keyring } = await import('@polkadot/keyring');
    const kr = new Keyring({ type: 'ed25519' });
    pair = kr.addFromMnemonic(mnemonic);
  } else throw new Error('no signing key');
  const opts = { nonce };
  let t = 0n;
  try { t = BigInt(tip ?? 0); } catch { t = 0n; }
  if (t > 0n) opts.tip = t;
  const signed = await api.tx.balances.transferKeepAlive(to, amountPlanck.toString()).signAsync(pair, opts);
  const hash = await api.rpc.author.submitExtrinsic(signed);
  return hash.toString();
}

export function isTransient(msg) {
  return /rate limit|WebSocket|closed|disconnected|Timeout|ECONN|socket|1014|1010: Invalid Transaction: Transaction (is outdated|has an ancient birth)/i.test(String(msg));
}
